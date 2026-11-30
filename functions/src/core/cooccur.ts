import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';

/**
 * 같이 담긴 곡 (SPEC 4.3a, T40, D-041).
 * - 재생목록을 저장(saved)할 때 기준 곡과 담긴 곡의 쌍마다 횟수를 1 올린다(`cooccur/{songId}.pairs.{other}`).
 *   누가·어느 재생목록인지는 남기지 않는다. 재생목록 문서의 `cooccurCounted`로 한 번만 센다.
 * - "바꾸기"로 넣은 곡과 기준 곡의 쌍은 `swapCount`도 올린다(사람이 직접 고른 신호라 가중치를 더 둔다).
 * - 후보로는 서로 다른 재생목록 3개 이상에서 나온 쌍만 쓴다(소수 사용자 취향이 드러나지 않게). 가중치는 상한을 둔다
 *   (추천이 고른 곡이 다시 재료가 되는 순환을 줄이려고).
 */
export const COOCCUR_MIN_PLAYLISTS = 3;
export const SWAP_BONUS = 2;
export const WEIGHT_CAP = 10;
export const COOCCUR_CANDIDATES = 30;

export interface SavedSet {
  seedSongId: string;
  items: { songId: string; swapped?: boolean }[];
}

export interface PairIncrement {
  count: number;
  swapCount: number;
}

/** 곡마다 다른 곡과의 증가량. 같은 곡이 두 번 있어도 한 번만 */
export function pairIncrements(set: SavedSet): Map<string, Map<string, PairIncrement>> {
  const swapped = new Set(set.items.filter((i) => i.swapped).map((i) => i.songId));
  const ids = [...new Set([set.seedSongId, ...set.items.map((i) => i.songId)])].filter(Boolean);
  const out = new Map<string, Map<string, PairIncrement>>();
  for (const a of ids) {
    const row = new Map<string, PairIncrement>();
    for (const b of ids) {
      if (a === b) continue;
      const seedSwap =
        (a === set.seedSongId && swapped.has(b)) || (b === set.seedSongId && swapped.has(a));
      row.set(b, { count: 1, swapCount: seedSwap ? 1 : 0 });
    }
    if (row.size) out.set(a, row);
  }
  return out;
}

/** 트랜잭션 안에서 쌍 횟수를 더한다(재생목록 저장과 같은 트랜잭션) */
export function addPairsInTx(tx: Transaction, db: Firestore, set: SavedSet) {
  for (const [a, row] of pairIncrements(set)) {
    const pairs: Record<string, Record<string, FieldValue>> = {};
    for (const [b, inc] of row) {
      pairs[b] = {
        count: FieldValue.increment(inc.count),
        ...(inc.swapCount ? { swapCount: FieldValue.increment(inc.swapCount) } : {}),
      };
    }
    tx.set(
      db.doc(`cooccur/${a}`),
      { pairs, updatedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
  }
}

export interface CooccurCandidate {
  songId: string;
  weight: number;
}

/** 저장된 쌍 → 후보(3개 이상 재생목록, 가중치 상한, 큰 순) */
export function cooccurCandidates(
  pairs: Record<string, unknown> | undefined,
  limit = COOCCUR_CANDIDATES,
): CooccurCandidate[] {
  const out: CooccurCandidate[] = [];
  for (const [songId, v] of Object.entries(pairs ?? {})) {
    const p = (v ?? {}) as { count?: unknown; swapCount?: unknown };
    const count = typeof p.count === 'number' ? p.count : 0;
    const swaps = typeof p.swapCount === 'number' ? p.swapCount : 0;
    if (count < COOCCUR_MIN_PLAYLISTS) continue;
    out.push({ songId, weight: Math.min(WEIGHT_CAP, count + SWAP_BONUS * swaps) });
  }
  return out
    .sort((a, b) => b.weight - a.weight || a.songId.localeCompare(b.songId))
    .slice(0, limit);
}

export async function readCooccur(db: Firestore, songId: string): Promise<CooccurCandidate[]> {
  const snap = await db.doc(`cooccur/${songId}`).get();
  return cooccurCandidates(snap.get('pairs') as Record<string, unknown> | undefined);
}
