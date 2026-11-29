import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { onCall } from './callable.js';
import { ADMIN_EMAILS } from '../config/secrets.js';
import {
  ConsentVersionError,
  deleteAuthUser,
  deleteUserData,
  markDeletionDone,
  markForDeletion,
  myAccount,
  recordConsent,
} from '../core/account.js';
import { assertNotBlocked } from '../core/playlists.js';
import { syncAdminClaim } from '../core/auth.js';
import { handle } from './errors.js';

function requireSignedIn(auth: { uid?: string } | undefined): string {
  if (!auth?.uid) throw new HttpsError('unauthenticated', 'sign in required');
  return auth.uid;
}

const consentInput = z.strictObject({ version: z.string().max(32) });

export const account = {
  /**
   * 로그인 직후 화면이 부른다: 관리자 목록과 admin 클레임을 맞춘다 (T06, D-022).
   * 바뀌었으면(changed) 화면은 getIdToken(true)로 토큰을 새로 받는다.
   */
  syncClaims: onCall((req) =>
    handle(async () => {
      const uid = requireSignedIn(req.auth);
      return syncAdminClaim(getAuth(), uid, ADMIN_EMAILS.value());
    }),
  ),
  /** 내 재생목록·오늘 만들기 사용량·초기화 시각 (SPEC 4.7, T24) */
  me: onCall((req) => handle(async () => myAccount(getFirestore(), requireSignedIn(req.auth)))),
  /**
   * 약관 동의 (SPEC 4.12, T25, D-060). 화면이 보여 준 판(version)을 받는다.
   * 지운 계정·차단 계정은 쓰지 않는다(남은 토큰으로 users/{uid}를 다시 만들지 않게, D-059).
   */
  consent: onCall((req) =>
    handle(async () => {
      const uid = requireSignedIn(req.auth);
      const input = consentInput.safeParse(req.data);
      if (!input.success) throw new HttpsError('invalid-argument', 'bad request');
      const db = getFirestore();
      await assertNotBlocked(db, uid);
      try {
        await recordConsent(db, uid, input.data.version);
      } catch (err) {
        if (err instanceof ConsentVersionError) {
          throw new HttpsError('failed-precondition', 'terms changed', { reason: 'termsChanged' });
        }
        throw err;
      }
      return { ok: true };
    }),
  ),
  /**
   * 계정과 데이터 삭제 (SPEC 4.7, T24, D-059). 바로 지우고, 중간에 실패하면 표시가 남아 밤 정리가 다시 지운다(7일 안).
   */
  deleteAccount: onCall({ timeoutSeconds: 120 }, (req) =>
    handle(async () => {
      const uid = requireSignedIn(req.auth);
      const db = getFirestore();
      // 표시를 못 남기면 아무것도 지우지 않은 것이다(다시 누르면 된다)
      await markForDeletion(db, uid);
      try {
        const deleted = await deleteUserData(db, uid);
        await deleteAuthUser(getAuth(), uid);
        await markDeletionDone(db, uid);
        return { ok: true, deleted };
      } catch (err) {
        // 표시는 남았으므로 밤 정리가 마저 지운다(7일 안). 화면은 그렇게 안내한다
        console.error('계정 삭제 중단 (밤 정리가 다시 지움)', {
          error: err instanceof Error ? err.name : 'unknown',
        });
        throw new HttpsError('internal', 'account deletion pending', { reason: 'deletePending' });
      }
    }),
  ),
};
