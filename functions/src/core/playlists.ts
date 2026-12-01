import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { TERMS_VERSION, type Include, type LinkKind, type Locale } from '@musicweb/shared';
import { BudgetExceededError, consume } from './budget.js';
import { recommendableLinks } from './catalog.js';
import type { EventSink } from './events.js';
import { errName } from './jobErrors.js';
import {
  MAX_REQUEST_CHARS,
  type ParsedRequest,
  type ParseFailReason,
  type ParseResult,
  type SeedFailReason,
} from './parseRequest.js';
import type { RecommendResult } from './recommend.js';
import type { RequestTally } from './requestTally.js';
import { statIncrements } from './siteStats.js';
import { addPairsInTx } from './cooccur.js';
import { KillSwitchError, type ServiceCounter, type UserCounter } from './runtimeConfig.js';

/**
 * 재생목록 만들기·빼기·바꾸기·저장 (SPEC 1.3, 4.3, 5, T14, D-031).
 *
 * - 만들기: 긴급 정지·사용자 하루 한도를 **AI를 부르기 전에** 확인한다(D-029: 사용자별 AI 한도가 따로 없음).
 *   요청 해석 → 추천(요청 수 + 바꾸기용 예비 SPARES곡) → draft 문서와 비공개 문서(검색 문장·해석 결과·예비 곡).
 * - 재생목록 문서에는 영상 ID를 저장하지 않는다(D-028·D-031: 공유 재생목록은 오래 남음).
 *   곡 ID만 두고, 돌려줄 때마다 곡 목록에서 지금 재생할 수 있는 연결을 고른다(resolveItems).
 * - 빼기·바꾸기·저장은 소유자만, draft일 때만. 빼기·바꾸기는 위치만 이벤트로 남긴다(곡 이름·검색 문장 없음).
 */

export const SPARES = 5;

export interface PlaylistItem {
  songId: string;
  artist: string;
  title: string;
  /** AI가 화면 언어로 쓴 한 줄 이유. 화면은 글자로만 그린다(HTML 아님). */
  reason: string | null;
  /** 사용자가 "바꾸기"로 넣은 곡(같이 담긴 곡 집계의 가중치, T40) */
  swapped?: boolean;
}

/** 화면에 돌려주는 곡: 지금 재생할 영상(없으면 null). */
export interface PlayableItem extends PlaylistItem {
  videoId: string | null;
  kind: LinkKind | null;
}

export type CreateOutcome =
  | {
      ok: true;
      id: string;
      seed: SeedView;
      items: PlayableItem[];
      shortfall: { requested: number; got: number } | null;
      unsupported: ParsedRequest['unsupported'];
      locale: Locale;
    }
  | {
      ok: false;
      reason: ParseFailReason | SeedFailReason;
      /** 곡을 못 찾았을 때 해석한 이름(사용자 자신의 요청). 화면이 "YouTube에서 찾아보기"(T37)에 쓴다 */
      seed?: { artist: string; title: string };
    };

/**
 * 화면에 보이는 기준 곡. 정보가 적은 곡(T38)이면 이름이 비고 영상 제목·채널(YouTube 출처)을 준다.
 * 영상 제목·채널은 재생목록 문서에 저장하지 않고 돌려줄 때마다 곡 목록의 연결에서 읽는다(30일 규칙)
 */
export interface SeedView {
  artist: string;
  title: string;
  lowInfo?: { videoTitle: string; channelTitle: string };
}

export type PlaylistErrorReason =
  | 'lowInfoSeed'
  | 'notFound'
  | 'notOwner'
  | 'alreadySaved'
  | 'badPosition'
  | 'lastSong'
  | 'noSpare'
  | 'blocked'
  | 'tooFast'
  | 'accountDeleted'
  | 'consentRequired';

/**
 * 쓰기 전 계정 확인. 사용자 데이터를 쓰는 모든 함수(만들기·바꾸기·저장·자세한 이유)가 부른다.
 * - 관리자가 차단한 계정은 막는다 (T22, D-043).
 * - 지운 계정은 막는다 (T24, D-059): 로그인 계정을 지워도 이미 받은 토큰은 최대 1시간 쓸 수 있어서,
 *   삭제 표시(accountDeletions)가 남아 있는 동안은 데이터를 다시 만들지 못하게 한다.
 */
export async function assertNotBlocked(db: Firestore, uid: string): Promise<void> {
  const [user, deletion] = await Promise.all([
    db.doc(`users/${uid}`).get(),
    db.doc(`accountDeletions/${uid}`).get(),
  ]);
  if (deletion.exists) throw new PlaylistError('accountDeleted');
  if (user.get('blocked') === true) throw new PlaylistError('blocked');
}

/**
 * 약관 동의 확인 (SPEC 4.12, T25, D-060). 지금 판(TERMS_VERSION)에 동의한 사용자만 만든다.
 * 판이 바뀌면 다시 동의해야 한다. 한도를 쓰기 전에 막는다.
 */
export async function assertConsented(db: Firestore, uid: string): Promise<void> {
  const version = (await db.doc(`users/${uid}`).get()).get('consentVersion') as unknown;
  if (version !== TERMS_VERSION) throw new PlaylistError('consentRequired');
}

/** 한 사용자의 만들기 최소 간격 (SPEC 4.7 남용 방지, T24) */
export const CREATE_INTERVAL_MS = 10_000;

/**
 * 10초에 1회 (SPEC 4.7, T24). 한도 확인(consume)과 같은 자리(AI 호출 전)에서 확인하고(D-031),
 * 한도·긴급 정지를 통과한 만들기만 시각을 남긴다(거부된 시도는 다음 시도를 막지 않는다).
 * 만들기 함수는 한 번에 하나만 돌아(maxInstances 1, concurrency 1) 확인과 기록 사이에 끼어드는 요청이 없다.
 */
export async function assertCreateInterval(db: Firestore, uid: string, now: Date): Promise<void> {
  const last = (await db.doc(`users/${uid}`).get()).get('lastCreateAt') as Timestamp | undefined;
  if (last && now.getTime() - last.toMillis() < CREATE_INTERVAL_MS) {
    throw new PlaylistError('tooFast');
  }
}

/** 마지막 만들기 시각 기록. 한도는 이미 썼으므로 기록이 실패해도 만들기는 계속하고 오류만 남긴다 */
async function recordCreateAt(db: Firestore, events: EventSink, uid: string, now: Date) {
  try {
    await db.doc(`users/${uid}`).set({ lastCreateAt: Timestamp.fromDate(now) }, { merge: true });
  } catch (err) {
    await events.record({
      type: 'error',
      attrs: { code: errName(err), where: 'playlists.create_interval' },
      outcome: 'error',
      actorUid: uid,
    });
  }
}

/**
 * 곡을 못 찾아 아무것도 만들지 않은 요청은 10초 간격에서 뺀다(T37: 바로 "YouTube에서 찾아보기"로 골라 만들 수 있게).
 * 하루 만들기 한도는 이미 썼으므로 되풀이는 그쪽에서 막힌다. 그 사이 다른 요청이 기록을 바꿨으면 두지 않는다
 */
async function undoCreateAt(db: Firestore, events: EventSink, uid: string, now: Date) {
  try {
    const ref = db.doc(`users/${uid}`);
    await db.runTransaction(async (tx) => {
      const last = (await tx.get(ref)).get('lastCreateAt') as Timestamp | undefined;
      if (last?.toMillis() === now.getTime()) tx.update(ref, { lastCreateAt: FieldValue.delete() });
    });
  } catch (err) {
    await events.record({
      type: 'error',
      attrs: { code: errName(err), where: 'playlists.create_interval' },
      outcome: 'error',
      actorUid: uid,
    });
  }
}

/** 재생목록 조작 거부. api 계층이 callable 오류 코드로 바꾼다. */
export class PlaylistError extends Error {
  override name = 'PlaylistError';
  constructor(readonly reason: PlaylistErrorReason) {
    super(`playlist: ${reason}`);
  }
}

export interface CreateDeps {
  db: Firestore;
  events: EventSink;
  parse(text: string, locale: Locale): Promise<ParseResult>;
  /**
   * AI를 못 쓸 때(절약 모드·키 없음) 규칙으로도 못 읽는 문장은 한도를 쓰기 전에 거부한다(비용 없는 다시 묻기).
   * 거부면 실패 결과, 계속하면 null.
   */
  rejectBeforeLimit?(text: string, locale: Locale): Promise<ParseResult | null>;
  /** 규칙으로 읽은 기준 곡을 음악 데이터에서 못 찾았을 때 AI로 다시 읽기(D-044). AI를 못 쓰면 없음 */
  reparseWithAi?(text: string, locale: Locale): Promise<ParseResult>;
  /** spares: 요청 수 밖의 예비 곡 수. 조회·검색은 요청 수까지만 한다(recommend opts). */
  recommend(req: ParsedRequest, spares: number): Promise<RecommendResult>;
  /** 곡·아티스트 마지막 조회 시각(하루 한 번, T29). 실패해도 만들기는 계속한다 */
  touchRequested?(ids: { songIds: string[]; artistMbids: string[] }): Promise<unknown>;
  /** 기준 곡 아티스트를 수집 대기열에 (SPEC 3.3). 실패해도 만들기는 계속한다. */
  enqueueArtist(artist: { mbid: string; name: string }): Promise<unknown>;
  /** 요청 횟수 집계(SPEC 4.3b, T42). 실패해도 만들기는 계속한다 */
  tally?: RequestTally;
  now?: () => Date;
}

export async function createPlaylist(
  deps: CreateDeps,
  uid: string,
  input: { text: string; locale: Locale },
): Promise<CreateOutcome> {
  const { db, events } = deps;
  const now = (deps.now ?? (() => new Date()))();

  // 0. 빈 문장·200자 초과는 AI를 부르지 않고 거부되므로 한도에서 빼지 않는다(해석이 이벤트를 남긴다).
  const chars = [...input.text.trim()].length;
  if (chars === 0 || chars > MAX_REQUEST_CHARS) {
    const r = await deps.parse(input.text, input.locale);
    if (!r.ok) return { ok: false, reason: r.reason };
  }

  // 0-1. 관리자가 차단한 계정은 만들 수 없다(SPEC 4.11, T22). 한도도 쓰지 않는다
  await assertNotBlocked(db, uid);

  // 0-1b. 지금 약관에 동의하지 않았으면 만들 수 없다(T25). 한도도 쓰지 않는다
  await assertConsented(db, uid);

  // 0-2. AI 없이 못 읽는 문장은 한도를 쓰지 않고 다시 묻는다(T22b)
  const early = await deps.rejectBeforeLimit?.(input.text, input.locale);
  if (early && !early.ok) return { ok: false, reason: early.reason };

  // 0-3. 사용자별 10초에 1회(T24). 한도와 같이 AI 호출 전에 막는다
  await assertCreateInterval(db, uid, now);

  // 1. 한도·긴급 정지 먼저 (AI 호출 전). AI가 해석에 실패해도 1회로 센다(AI 비용은 이미 썼으므로).
  try {
    await consume(db, { user: { uid, counters: { playlists: 1 } }, feature: 'create', now });
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      await events.record({
        type: 'limit_reached',
        attrs: { scope: err.scope, counter: err.counter as UserCounter | ServiceCounter },
        outcome: 'rejected',
        actorUid: uid,
      });
    } else if (err instanceof KillSwitchError) {
      await events.record({
        type: 'kill_switch_blocked',
        attrs: { feature: err.feature },
        outcome: 'rejected',
        actorUid: uid,
      });
    }
    throw err;
  }
  await recordCreateAt(db, events, uid, now);

  // 2. 요청 해석
  const parsed = await deps.parse(input.text, input.locale);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  let req = parsed.value;

  // 3. 추천: 바꾸기용 예비 곡까지 한 번에
  let rec = await deps.recommend(req, SPARES);
  let reparsed = false;
  // 규칙이 잘못 읽었을 수 있다("Stand by Me", 음역 이름): AI를 쓸 수 있으면 한 번 다시 읽는다(D-044)
  if (!rec.ok && rec.reason === 'seed_not_found' && parsed.via === 'rule' && deps.reparseWithAi) {
    const again = await deps.reparseWithAi(input.text, input.locale);
    reparsed = again.ok && again.via === 'ai';
    if (again.ok) {
      req = again.value;
      rec = await deps.recommend(req, SPARES);
    }
  }
  if (!rec.ok) {
    // 곡 목록·음악 데이터 어디에도 없는 이름(검색창만). 곡 고르기는 이름이 아니라 곡 ID라 세지 않는다
    if (rec.reason === 'seed_not_found' && req.seed && parsed.via !== 'pick') {
      const seed = req.seed;
      await softTally(events, () => deps.tally?.failure({ uid, ...seed }));
      await undoCreateAt(db, events, uid, now);
      // 현황판 "목록에 없던 요청"(T41): 다시 읽기까지 끝난 최종 실패만 한 번 센다(추천 단계 기록은 시도마다 남음)
      await events.record({
        type: 'seed_unlisted',
        attrs: { path: 'name', result: 'not_found' },
        outcome: 'rejected',
        actorUid: uid,
      });
      return { ok: false, reason: rec.reason, seed: { artist: seed.artist, title: seed.title } };
    }
    // 곡 이름만 친 요청(AI가 기준 곡을 못 정함)도 화면이 "YouTube에서 찾아보기"를 권하므로 간격에서 뺀다(D-068)
    if (rec.reason === 'no_seed' && parsed.via !== 'pick') await undoCreateAt(db, events, uid, now);
    return { ok: false, reason: rec.reason };
  }
  // 이번 요청에서 AI를 불렀나: 해석(저장된 해석 제외)·다시 읽기·추천 후보·고르기 (T35)
  const usedAi = parsed.via === 'ai' || reparsed || (!rec.fromCache && rec.usedAi === true);
  const toItem = (i: (typeof rec.items)[number]): PlaylistItem => ({
    songId: i.songId,
    artist: i.artist,
    title: i.title,
    reason: i.reason,
  });
  const chosen = rec.items.slice(0, req.count);
  const spares = rec.items.slice(req.count);

  if (rec.seed.artistMbid) {
    try {
      await deps.enqueueArtist({ mbid: rec.seed.artistMbid, name: rec.seed.artist });
    } catch (err) {
      await events.record({
        type: 'error',
        attrs: { code: errName(err), where: 'playlists.enqueue_artist' },
        outcome: 'error',
      });
    }
  }

  // 4. 저장 (draft)
  const ref = db.collection('playlists').doc();
  const batch = db.batch();
  batch.create(ref, {
    ownerUid: uid,
    // 정보가 적은 기준 곡은 이름이 없다: 제목은 비우고 화면이 대신 쓴다(T38)
    title: rec.seed.lowInfo ? '' : `${rec.seed.title} — ${rec.seed.artist}`,
    seed: {
      songId: rec.seed.songId,
      artist: rec.seed.artist,
      title: rec.seed.title,
      ...(rec.seed.lowInfo ? { lowInfo: true } : {}),
    },
    items: chosen.map(toItem),
    include: req.include,
    locale: req.locale,
    state: 'draft',
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  batch.create(ref.collection('private').doc('request'), {
    text: input.text,
    parsed: req,
    spares: spares.map(toItem),
  });
  // 관리자 통계(T48, D-061): 재생목록과 같은 묶음에서 센다(계정을 지워도 합계는 남음)
  for (const w of statIncrements(db, 'playlists', now)) batch.set(w.ref, w.data, { merge: true });
  await batch.commit();
  try {
    await deps.touchRequested?.({
      songIds: [rec.seed.songId, ...chosen.map((i) => i.songId)],
      artistMbids: rec.seed.artistMbid ? [rec.seed.artistMbid] : [],
    });
  } catch (err) {
    await events.record({
      type: 'error',
      attrs: { code: errName(err), where: 'playlists.touch' },
      outcome: 'error',
    });
  }
  // 정보가 적은 기준 곡은 세지 않는다(밤 미리 만들기는 이름 있는 곡만 다룬다)
  if (!rec.seed.lowInfo)
    await softTally(events, () =>
      deps.tally?.success({
        uid,
        songId: rec.seed.songId,
        artistMbid: rec.seed.artistMbid,
        locale: req.locale,
      }),
    );
  await events.record({
    type: 'playlist_created',
    attrs: {
      songs: chosen.length,
      usedAi,
      ...(rec.fromCache ? { fromCache: true } : {}),
      ...(rec.seed.lowInfo ? { lowInfoSeed: true as const } : {}),
    },
    outcome: 'ok',
    actorUid: uid,
  });

  return {
    ok: true,
    id: ref.id,
    seed: {
      artist: rec.seed.artist,
      title: rec.seed.title,
      ...(rec.seed.lowInfo ? { lowInfo: rec.seed.lowInfo } : {}),
    },
    items: chosen.map((i) => ({ ...toItem(i), videoId: i.videoId, kind: i.kind })),
    shortfall: chosen.length < req.count ? { requested: req.count, got: chosen.length } : null,
    unsupported: req.unsupported,
    locale: req.locale,
  };
}

/** 집계는 보조 기능: 실패해도 만들기를 막지 않고 오류 이벤트만 남긴다 */
async function softTally(events: EventSink, fn: () => Promise<unknown> | undefined) {
  try {
    await fn();
  } catch (err) {
    await events.record({
      type: 'error',
      attrs: { code: errName(err), where: 'playlists.tally' },
      outcome: 'error',
    });
  }
}

/** 곡마다 지금 재생할 수 있는 영상을 곡 목록에서 고른다(25일 안 확인된 active 연결, 요청 조건의 종류). */
export async function resolveItems(
  db: Firestore,
  items: PlaylistItem[],
  include: Include,
  now: Date,
): Promise<PlayableItem[]> {
  const links = await recommendableLinks(
    db,
    items.map((i) => i.songId),
    now,
    include,
  );
  return items.map((i) => {
    const link = links.get(i.songId);
    return { ...i, videoId: link?.videoId ?? null, kind: link?.kind ?? null };
  });
}

interface StoredPlaylist {
  ownerUid: string;
  state: 'draft' | 'saved';
  items: PlaylistItem[];
  include: Include;
  /** 정보가 적은 곡이 기준 곡(T38). 현황판 뺀 곡 비율 비교(T41)에 쓴다 */
  lowInfoSeed: boolean;
}

const NO_INCLUDE: Include = { live: false, cover: false, remix: false };

function readPlaylist(snap: FirebaseFirestore.DocumentSnapshot, uid: string): StoredPlaylist {
  if (!snap.exists) throw new PlaylistError('notFound');
  const d = snap.data() as Partial<StoredPlaylist> & { seed?: { lowInfo?: unknown } };
  if (d.ownerUid !== uid) throw new PlaylistError('notOwner');
  return {
    ownerUid: d.ownerUid,
    state: d.state === 'saved' ? 'saved' : 'draft',
    items: Array.isArray(d.items) ? d.items : [],
    include: d.include ?? NO_INCLUDE,
    lowInfoSeed: d.seed?.lowInfo === true,
  };
}

export interface UpdateDeps {
  db: Firestore;
  events: EventSink;
  now?: () => Date;
}

export type UpdateInput = { id: string; action: 'remove' | 'replace'; position: number };

/** 빼기·바꾸기. 소유자만, draft일 때만. 바꾸기는 예비 곡 중 지금 재생할 수 있는 첫 곡으로. */
export async function updatePlaylist(
  deps: UpdateDeps,
  uid: string,
  input: UpdateInput,
): Promise<{ items: PlayableItem[] }> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  await assertNotBlocked(db, uid);
  const ref = db.doc(`playlists/${input.id}`);
  const privRef = ref.collection('private').doc('request');

  // 바꾸기: 예비 곡 중 지금 재생할 수 있는 곡을 트랜잭션 전에 한 번에 확인한다(트랜잭션이 문서를 잡는 시간을 줄임).
  // 소유자 확인은 여기서 먼저 하고, 트랜잭션 안에서 다시 한다.
  let playable = new Set<string>();
  if (input.action === 'replace') {
    const [snap, priv] = await Promise.all([ref.get(), privRef.get()]);
    const p = readPlaylist(snap, uid);
    const spares = (priv.get('spares') as PlaylistItem[] | undefined) ?? [];
    const links = await recommendableLinks(
      db,
      spares.map((x) => x.songId),
      now,
      p.include,
    );
    playable = new Set(links.keys());
  }

  const result = await db.runTransaction(async (tx) => {
    const p = readPlaylist(await tx.get(ref), uid);
    if (p.state !== 'draft') throw new PlaylistError('alreadySaved');
    if (input.position < 0 || input.position >= p.items.length)
      throw new PlaylistError('badPosition');
    const items = [...p.items];

    if (input.action === 'remove') {
      if (items.length <= 1) throw new PlaylistError('lastSong');
      items.splice(input.position, 1);
      tx.update(ref, { items, updatedAt: FieldValue.serverTimestamp() });
      return { items, include: p.include, lowInfoSeed: p.lowInfoSeed };
    }

    const priv = await tx.get(privRef);
    const spares = [...((priv.get('spares') as PlaylistItem[] | undefined) ?? [])];
    const inList = new Set(items.map((i) => i.songId));
    let next: PlaylistItem | undefined;
    // 이미 목록에 있거나 지금 재생할 수 없는 예비 곡은 건너뛰며 버린다
    while (spares.length && !next) {
      const s = spares.shift() as PlaylistItem;
      if (!inList.has(s.songId) && playable.has(s.songId)) next = s;
    }
    if (!next) throw new PlaylistError('noSpare');
    items[input.position] = { ...next, swapped: true };
    tx.update(ref, { items, updatedAt: FieldValue.serverTimestamp() });
    tx.update(privRef, { spares });
    return { items, include: p.include, lowInfoSeed: p.lowInfoSeed };
  });

  await deps.events.record({
    type: input.action === 'remove' ? 'song_removed' : 'song_replaced',
    attrs: {
      position: input.position,
      ...(input.action === 'remove' && result.lowInfoSeed ? { lowInfoSeed: true as const } : {}),
    },
    outcome: 'ok',
    actorUid: uid,
  });
  return { items: await resolveItems(db, result.items, result.include, now) };
}

/** 저장: 공유 주소(/p/{id})로 누구나 볼 수 있게 된다(보안 규칙: state == 'saved'). 이미 저장됐으면 그대로. */
export async function savePlaylist(
  deps: { db: Firestore },
  uid: string,
  input: { id: string },
): Promise<{ id: string; state: 'saved' }> {
  await assertNotBlocked(deps.db, uid);
  const ref = deps.db.doc(`playlists/${input.id}`);
  await deps.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const p = readPlaylist(snap, uid);
    if (p.state === 'saved') return;
    // 같이 담긴 곡 집계(T40, SPEC 4.3a): 저장과 같은 트랜잭션에서 한 번만. 누가·어느 재생목록인지는 남기지 않는다
    const counted = snap.get('cooccurCounted') === true;
    if (!counted) {
      addPairsInTx(tx, deps.db, {
        seedSongId: String(snap.get('seed.songId') ?? ''),
        items: p.items,
      });
    }
    tx.update(ref, {
      state: 'saved',
      cooccurCounted: true,
      savedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  return { id: input.id, state: 'saved' };
}

export interface SharedPlaylist {
  id: string;
  title: string;
  seed: SeedView;
  items: PlayableItem[];
  locale: Locale;
  state: 'draft' | 'saved';
}

/** 저장된 기준 곡을 화면용으로. 정보가 적은 곡이면 지금 연결의 영상 제목·채널(없어졌으면 빈 값) */
async function seedView(
  db: Firestore,
  seed: { songId?: string; artist?: string; title?: string; lowInfo?: boolean } | undefined,
): Promise<SeedView> {
  const base = { artist: seed?.artist ?? '', title: seed?.title ?? '' };
  if (seed?.lowInfo !== true || typeof seed.songId !== 'string') return base;
  const gone = { ...base, lowInfo: { videoTitle: '', channelTitle: '' } };
  try {
    return (await lowInfoSeedNow(db, seed.songId)) ?? gone;
  } catch {
    // 기준 곡 표시는 보조 정보: 못 읽어도 재생목록은 연다("지금은 볼 수 없는 영상")
    return gone;
  }
}

/**
 * 정보가 적은 기준 곡의 지금 모습(공개 열기용, 비공개 이름 문서는 읽지 않음).
 * - 밤 다시 대조(T39)로 다른 곡에 합쳐졌으면(mergedInto) 그 곡, 보통 곡이 됐으면 그 이름
 * - 아직 정보가 적은 곡이면 active 연결의 영상 제목·채널. 연결이 없으면 null
 */
async function lowInfoSeedNow(db: Firestore, songId: string): Promise<SeedView | null> {
  let ref = db.doc(`songs/${songId}`);
  let song = await ref.get();
  const merged = song.get('mergedInto') as unknown;
  if (typeof merged === 'string' && merged) {
    ref = db.doc(`songs/${merged}`);
    song = await ref.get();
  }
  if (!song.exists) return null;
  const artist = song.get('artist') as unknown;
  const title = song.get('title') as unknown;
  if (
    song.get('lowInfo') !== true &&
    typeof artist === 'string' &&
    artist &&
    typeof title === 'string' &&
    title
  )
    return { artist, title };
  const links = await ref.collection('links').where('status', '==', 'active').limit(1).get();
  const link = links.docs[0];
  if (!link) return null;
  return {
    artist: '',
    title: '',
    lowInfo: {
      videoTitle: String(link.get('ytTitle') ?? ''),
      channelTitle: String(link.get('channelTitle') ?? ''),
    },
  };
}

/**
 * 재생목록 열기 (T16, `/p/:id`). 저장된 것은 누구나, draft는 소유자만(보안 규칙과 같은 기준).
 * 없거나 볼 수 없으면 똑같이 notFound(남의 draft가 있는지 드러내지 않음).
 * 검색 문장(비공개 문서)은 돌려주지 않는다. 영상은 지금 곡 목록에서 고른다(D-031).
 */
export async function getPlaylist(
  db: Firestore,
  uid: string | null,
  id: string,
  now = new Date(),
): Promise<SharedPlaylist> {
  const snap = await db.doc(`playlists/${id}`).get();
  const d = snap.data() as
    | (Partial<StoredPlaylist> & {
        title?: string;
        seed?: { songId?: string; artist?: string; title?: string; lowInfo?: boolean };
        locale?: Locale;
      })
    | undefined;
  if (!d || (d.state !== 'saved' && (!uid || d.ownerUid !== uid)))
    throw new PlaylistError('notFound');
  const items = Array.isArray(d.items) ? d.items : [];
  return {
    id,
    title: typeof d.title === 'string' ? d.title : '',
    seed: await seedView(db, d.seed),
    items: await resolveItems(db, items, d.include ?? NO_INCLUDE, now),
    locale: d.locale === 'ko' ? 'ko' : 'en',
    state: d.state === 'saved' ? 'saved' : 'draft',
  };
}
