import type { Auth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { TERMS_VERSION } from '@musicweb/shared';
import { nextPacificMidnight, pacificDay } from './day.js';
import { readRuntimeConfig } from './runtimeConfig.js';
import { statIncrements } from './siteStats.js';
import { deleteUserExports } from './userExports.js';

/**
 * 내 정보와 계정 삭제 (SPEC 4.7, T24).
 * - 내 정보: 내 재생목록(최근 50개, 곡 수만), 오늘 만들기 사용량·한도, 초기화 시각. 검색 문장은 주지 않는다.
 * - 계정 삭제: 재생목록(비공개 문서 포함), users/{uid}(사용량 포함), YouTube 연결 정보, 내보낸 재생목록 기록,
 *   정산 안 된 예약의 uid를 지운다. 이벤트 로그의 해시와 이름 없는 집계(4.3a·4.3b)는 남는다.
 * - 실패해도 7일 안에 끝나게 먼저 accountDeletions/{uid}(서버만)에 표시하고, 밤 정리(purge)가 남은 것을 다시 지운다.
 *   표시는 끝난 뒤에도 잠시 남겨 남은 토큰으로 다시 쓰지 못하게 한다(DELETION_HOLD_MS).
 */

export const MY_PLAYLISTS_LIMIT = 50;

export interface MyPlaylist {
  id: string;
  title: string;
  state: 'draft' | 'saved';
  songs: number;
  createdAt: string | null;
}

export interface MyAccount {
  playlists: MyPlaylist[];
  usage: { playlists: { used: number; limit: number } };
  resetAt: string;
  /** 지금 판의 약관에 동의했는지(T25). 아니면 화면이 동의를 받는다 */
  consented: boolean;
}

export async function myAccount(db: Firestore, uid: string, now = new Date()): Promise<MyAccount> {
  const [list, usage, cfg, user] = await Promise.all([
    db
      .collection('playlists')
      .where('ownerUid', '==', uid)
      .orderBy('createdAt', 'desc')
      .limit(MY_PLAYLISTS_LIMIT)
      .get(),
    db.doc(`users/${uid}/usage/${pacificDay(now)}`).get(),
    readRuntimeConfig(db),
    db.doc(`users/${uid}`).get(),
  ]);
  const used = Number(usage.get('playlists') ?? 0);
  return {
    playlists: list.docs.map((d) => {
      const created = d.get('createdAt') as Timestamp | null | undefined;
      return {
        id: d.id,
        title: String(d.get('title') ?? ''),
        state: d.get('state') === 'saved' ? 'saved' : 'draft',
        songs: ((d.get('items') as unknown[] | undefined) ?? []).length,
        createdAt: created ? created.toDate().toISOString() : null,
      };
    }),
    usage: {
      playlists: { used: Number.isFinite(used) ? used : 0, limit: cfg.limits.user.playlists },
    },
    resetAt: nextPacificMidnight(now).toISOString(),
    consented: user.get('consentVersion') === TERMS_VERSION,
  };
}

/** 동의할 수 없는 판(화면이 예전 약관을 보고 있음). 화면은 새로 불러 다시 보여 준다 */
export class ConsentVersionError extends Error {
  override name = 'ConsentVersionError';
}

/**
 * 약관 동의 기록 (SPEC 4.12, T25, D-060). 화면이 보여 준 판이 지금 판일 때만 남긴다.
 * 동의한 시각과 판만 저장하고, 계정을 지우면 users/{uid}와 함께 지워진다.
 */
export async function recordConsent(db: Firestore, uid: string, version: string, now = new Date()) {
  if (version !== TERMS_VERSION) throw new ConsentVersionError(`약관 판이 다릅니다: ${version}`);
  const ref = db.doc(`users/${uid}`);
  await db.runTransaction(async (tx) => {
    const first = (await tx.get(ref)).get('consentAt') === undefined;
    tx.set(ref, { consentAt: Timestamp.fromDate(now), consentVersion: version }, { merge: true });
    // 새 가입자 = 약관에 처음 동의한 계정 (관리자 통계, T48, D-061). 판이 바뀌어 다시 동의하면 세지 않는다
    if (first)
      for (const w of statIncrements(db, 'signups', now)) tx.set(w.ref, w.data, { merge: true });
  });
}

export interface DeletedCounts {
  playlists: number;
  ytExports: number;
  reservations: number;
}

/**
 * 계정 삭제 표시(서버만 읽음, D-059). 삭제가 끝나도 바로 지우지 않는다:
 * 로그인 계정을 지워도 이미 받은 토큰은 최대 1시간 쓸 수 있고, 그 사이 도는 만들기가 데이터를 다시 쓸 수 있다.
 * 표시가 있는 동안 쓰기 함수는 거부하고(assertNotBlocked), 밤 정리가 한 번 더 지운 뒤 이 시간이 지난 표시만 없앤다.
 */
export const DELETION_HOLD_MS = 2 * 60 * 60 * 1000;

export const deletionRef = (db: Firestore, uid: string) => db.doc(`accountDeletions/${uid}`);

export async function markForDeletion(db: Firestore, uid: string, now = new Date()) {
  await deletionRef(db, uid).set({ requestedAt: Timestamp.fromDate(now) }, { merge: true });
}

export async function markDeletionDone(db: Firestore, uid: string, now = new Date()) {
  await deletionRef(db, uid).set({ doneAt: Timestamp.fromDate(now) }, { merge: true });
}

/** 그 사용자의 데이터를 지운다. 여러 번 불러도 된다(남은 것만 지움) */
export async function deleteUserData(db: Firestore, uid: string): Promise<DeletedCounts> {
  if (!uid || uid.includes('/')) throw new Error('uid 형식이 잘못됐습니다.');
  const playlists = await db.collection('playlists').where('ownerUid', '==', uid).get();
  for (const d of playlists.docs) await db.recursiveDelete(d.ref);

  const ytExports = await deleteUserExports(db, uid);

  // 정산 안 된 예약: 사용량 기록은 남기고 uid만 지운다(정산 쪽이 문서를 찾을 수 있게)
  const reservations = await db.collectionGroup('reservations').where('uid', '==', uid).get();
  for (const d of reservations.docs) await d.ref.update({ uid: FieldValue.delete() });

  // users/{uid}와 사용량(하위 컬렉션)
  await db.recursiveDelete(db.doc(`users/${uid}`));
  return {
    playlists: playlists.size,
    ytExports,
    reservations: reservations.size,
  };
}

/** 로그인 계정 지우기. 이미 없으면 끝난 것으로 본다 */
export async function deleteAuthUser(auth: Auth, uid: string): Promise<void> {
  try {
    await auth.deleteUser(uid);
  } catch (err) {
    if ((err as { code?: unknown }).code !== 'auth/user-not-found') throw err;
  }
}
