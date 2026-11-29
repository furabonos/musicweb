import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { TERMS_VERSION } from '@musicweb/shared';

/** 통합 테스트 도우미 (배포 빌드에서 빠짐): 에뮬레이터 Firestore와 전체 지우기. */
export const projectId = process.env.GCLOUD_PROJECT ?? 'demo-musicweb';

export function emulatorDb() {
  if (!getApps().length) initializeApp({ projectId });
  return getFirestore();
}

export async function clearFirestore() {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!host) throw new Error('pnpm test:int로 실행하세요.');
  const res = await fetch(
    `http://${host}/emulator/v1/projects/${projectId}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  if (!res.ok) throw new Error(`에뮬레이터 지우기 실패: ${res.status}`);
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/** 지금 판의 약관에 동의한 것으로 둔다(T25). 화면의 동의 버튼(account-consent)과 같은 값을 쓴다 */
export async function agreeToTerms(uid: string, db = emulatorDb()) {
  await db
    .doc(`users/${uid}`)
    .set({ consentAt: Timestamp.now(), consentVersion: TERMS_VERSION }, { merge: true });
}

/**
 * Auth 에뮬레이터에서 Google 로그인을 흉내 내 ID 토큰을 받는다(admin.int.test.ts와 같은 방식).
 * 로그인 때 약관 동의를 받으므로 기본으로 동의까지 한다. 동의 전 상태를 시험할 때만 `agree: false`.
 */
export async function googleSignIn(
  email: string,
  { agree = true }: { agree?: boolean } = {},
): Promise<{ token: string; uid: string }> {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!host) throw new Error('pnpm test:int로 실행하세요.');
  const idToken = JSON.stringify({ sub: `google-${email}`, email, email_verified: true });
  const res = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        postBody: `id_token=${encodeURIComponent(idToken)}&providerId=google.com`,
        requestUri: 'http://localhost',
        returnSecureToken: true,
      }),
    },
  );
  if (!res.ok) throw new Error(`로그인 실패: ${res.status}`);
  const body = (await res.json()) as { idToken: string; localId: string };
  if (agree) await agreeToTerms(body.localId);
  return { token: body.idToken, uid: body.localId };
}

export async function clearAuth() {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!host) throw new Error('pnpm test:int로 실행하세요.');
  const res = await fetch(`http://${host}/emulator/v1/projects/${projectId}/accounts`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(`Auth 에뮬레이터 지우기 실패: ${res.status}`);
}

export interface CallResult {
  status: number;
  result?: unknown;
  error?: { status: string; details?: Record<string, unknown> };
}

/** 에뮬레이터의 callable을 HTTP로 부른다. 이름은 배포 이름(예: playlists-create). */
export async function callFunction(
  name: string,
  data: unknown,
  token?: string,
): Promise<CallResult> {
  const host = process.env.FUNCTIONS_EMULATOR_HOST ?? '127.0.0.1:5001';
  const res = await fetch(`http://${host}/${projectId}/us-central1/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ data }),
  });
  return { status: res.status, ...((await res.json()) as object) };
}

/**
 * 10초 간격 제한(T24)을 시험에서 건너뛴다: 모든 사용자의 마지막 만들기 시각을 지운다.
 * 한 시험에서 여러 번 만드는 경우에만 쓴다. 간격 자체는 playlists.int.test.ts가 따로 확인한다.
 */
export async function allowNextCreate(db = emulatorDb()) {
  const users = await db.collection('users').where('lastCreateAt', '!=', null).get();
  await Promise.all(users.docs.map((d) => d.ref.update({ lastCreateAt: FieldValue.delete() })));
}
