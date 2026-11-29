import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { addStarterArtists, MAX_STARTER_ARTISTS } from './adminOps.js';

/** 처음 목록 넣기의 목록 크기 검사 (T46). DB에 닿기 전에 거부한다 */
describe('addStarterArtists 목록 크기', () => {
  const db = {
    runTransaction: () => {
      throw new Error('DB에 닿으면 안 됨');
    },
  } as unknown as Firestore;
  const artist = (i: number) => ({
    mbid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    name: `A${i}`,
  });

  it('빈 목록은 거부', async () => {
    await expect(addStarterArtists(db, 'admin', [])).rejects.toThrow('1~240명');
  });

  it(`${MAX_STARTER_ARTISTS + 1}명은 거부 (한 트랜잭션 쓰기 한도)`, async () => {
    const list = Array.from({ length: MAX_STARTER_ARTISTS + 1 }, (_, i) => artist(i));
    await expect(addStarterArtists(db, 'admin', list)).rejects.toThrow('1~240명');
  });
});
