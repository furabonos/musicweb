import type { Firestore } from 'firebase-admin/firestore';

/**
 * 계정 삭제(T24, D-059) 때 그 사용자의 내보낸 재생목록 기록(ytExports)과 YouTube 연결 정보를 지운다.
 * ytExports는 adapters/youtube-write.ts만 쓰는 규칙(lint)이 있어, 지우기만 하는 이 파일만 예외로 둔다.
 * 여기에 쓰기(만들기·바꾸기)를 넣지 않는다.
 */
export async function deleteUserExports(db: Firestore, uid: string): Promise<number> {
  const exports = await db.collection('ytExports').where('ownerUid', '==', uid).get();
  const batch = db.batch();
  for (const d of exports.docs) batch.delete(d.ref);
  batch.delete(db.doc(`secrets_oauth/${uid}`));
  await batch.commit();
  return exports.size;
}
