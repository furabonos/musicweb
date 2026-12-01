import type { Firestore } from 'firebase-admin/firestore';
import type { VideoDetail } from '../adapters/youtube-read.js';
import { BudgetExceededError } from './budget.js';
import { songKey } from './catalog.js';
import type { EventSink } from './events.js';
import { isPlayable, linkCheckDoc } from './linkInput.js';

/**
 * 이름으로 YouTube 검색해 기준 곡 고르기 (SPEC 4.4 "이름 검색", T37, D-066).
 * 만들기가 "곡을 못 찾음"(곡 목록·MusicBrainz 어디에도 없음)으로 끝난 뒤 사용자가 눌러서 부른다.
 * 1. 곡 목록에 같은 이름의 보통 곡이 있으면 그 곡(검색 0회).
 * 2. YouTube 검색 1회(기준 곡 몫 ytSearchSeed + 사용자 하루 검색 한도) → 상위 5개를 videos.list(1단위)로 받아
 *    틀 수 있는 영상만 보여 준다. 각 확인 결과를 `linkChecks`에 하루 둬서, 고르면 주소로 넣기(T36)의 확인 창으로
 *    바로 간다(그때 주소 한도·YouTube를 다시 쓰지 않음).
 * 3. 몫이나 사용자 한도를 다 쓰면 "YouTube 주소를 붙여 넣어 주세요"(paste_link).
 * 아티스트가 비면(곡 이름만 친 경우, D-068) 곡 목록 확인 없이 곡 이름만으로 검색한다. 이름은 고른 뒤 확인 창에서 받는다.
 * 검색 문장·결과 제목은 이벤트에 남기지 않는다(결과 종류만).
 */
export const SEED_SEARCH_RESULTS = 5;

export interface SeedSearchPorts {
  db: Firestore;
  events: EventSink;
  /** YouTube 검색(기준 곡 몫·사용자 검색 한도를 쓴다). 한도면 BudgetExceededError */
  search(query: string, uid: string, maxResults: number): Promise<string[]>;
  videos(ids: string[]): Promise<VideoDetail[]>;
  now?: () => Date;
}

export interface SeedSearchItem {
  videoId: string;
  ytTitle: string;
  channelTitle: string;
}

export type SeedSearchResult =
  | { status: 'known'; songId: string }
  | { status: 'results'; items: SeedSearchItem[] }
  | { status: 'none' }
  | { status: 'paste_link' };

async function record(
  events: EventSink,
  uid: string,
  result: 'known' | 'results' | 'none' | 'quota',
) {
  await events.record({
    type: 'seed_unlisted',
    attrs: { path: 'search', result },
    outcome: result === 'quota' ? 'rejected' : 'ok',
    actorUid: uid,
  });
}

export async function seedSearch(
  ports: SeedSearchPorts,
  uid: string,
  names: { artist: string; title: string },
): Promise<SeedSearchResult> {
  const { db } = ports;
  const now = (ports.now ?? (() => new Date()))();
  const artist = names.artist.trim();
  const title = names.title.trim();

  // 1. 곡 목록(검색 없이). 아티스트를 모르면 건너뛴다
  if (artist) {
    const byKey = await db
      .collection('songs')
      .where('key', '==', songKey(artist, title))
      .limit(5)
      .get();
    const known = byKey.docs.find((d) => d.get('lowInfo') !== true && !!d.get('mbid'));
    if (known) {
      await record(ports.events, uid, 'known');
      return { status: 'known', songId: known.id };
    }
  }

  // 2. 검색 1회 + 상세
  let videos: VideoDetail[];
  try {
    const ids = (
      await ports.search(artist ? `${artist} ${title}` : title, uid, SEED_SEARCH_RESULTS)
    ).slice(0, SEED_SEARCH_RESULTS);
    const details = ids.length ? await ports.videos(ids) : [];
    // 검색 순서를 지킨다
    videos = ids.flatMap((id) => details.filter((v) => v.videoId === id && isPlayable(v)));
  } catch (err) {
    if (!(err instanceof BudgetExceededError)) throw err;
    await record(ports.events, uid, 'quota');
    return { status: 'paste_link' };
  }
  if (!videos.length) {
    await record(ports.events, uid, 'none');
    return { status: 'none' };
  }
  const batch = db.batch();
  for (const v of videos) batch.set(db.doc(`linkChecks/${v.videoId}`), linkCheckDoc(v, now));
  await batch.commit();
  await record(ports.events, uid, 'results');
  return {
    status: 'results',
    items: videos.map((v) => ({
      videoId: v.videoId,
      ytTitle: v.title,
      channelTitle: v.channelTitle,
    })),
  };
}
