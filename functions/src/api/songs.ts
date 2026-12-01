import { compareKey } from '@musicweb/shared';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { onCall } from './callable.js';
import { z } from 'zod';
import { handle } from './errors.js';
import { createMusicBrainz } from '../adapters/musicbrainz.js';
import { firestoreCallBudget } from '../adapters/music-http.js';
import { createYouTubeRead, firestoreYtBudget } from '../adapters/youtube-read.js';
import { fakeExternalEnabled } from '../config/runtimeEnv.js';
import { MB_CONTACT, secrets } from '../config/secrets.js';
import { addFromLink, checkLink, LinkInputError, type LinkPorts } from '../core/linkInput.js';
import { seedSearch, type SeedSearchPorts } from '../core/seedSearch.js';
import { assertConsented, assertNotBlocked } from '../core/playlists.js';
import { fakeMusicAndYt, fakeSearch } from '../dev/fakeWorld.js';
import { callableEventSink } from './eventSink.js';

/**
 * 곡 고르기 제안 (`songs-suggest`, SPEC 4.2 "고르기 화면", T33, D-049). 로그인 없이 부른다(App Check는 T23).
 * - 입력 50자. 이름 비교 키 앞부분 일치: 아티스트로 시작(key = "아티스트|제목")하거나 제목으로 시작(titleKey).
 * - 최대 10개. 정보가 적은 곡(lowInfo·mbid 없음)은 제안하지 않는다.
 * - 곡 목록은 누구나 읽는 문서라 돌려주는 값도 공개 정보(곡 ID·아티스트·제목·연도)뿐이다. 입력은 저장·기록하지 않는다.
 */
export const SUGGEST_LIMIT = 10;

/** 고를 수 있는 곡: 정보가 적은 곡(lowInfo·mbid 없음)이 아니고 이름이 있다. 제안과 곡 ID 만들기가 같이 쓴다 */
export function isPickable(d: FirebaseFirestore.DocumentSnapshot): boolean {
  const artist = d.get('artist') as unknown;
  const title = d.get('title') as unknown;
  return (
    d.exists &&
    d.get('lowInfo') !== true &&
    !!d.get('mbid') &&
    typeof artist === 'string' &&
    typeof title === 'string' &&
    !!artist &&
    !!title
  );
}
const input = z.strictObject({ q: z.string().max(50) });

export interface Suggestion {
  songId: string;
  artist: string;
  title: string;
  releaseYear: number | null;
}

export async function suggestSongs(db: Firestore, q: string): Promise<Suggestion[]> {
  const p = compareKey(q);
  if (p.length < 2) return [];
  const range = (field: string) =>
    db
      .collection('songs')
      .where(field, '>=', p)
      .where(field, '<', `${p}`)
      .orderBy(field)
      .limit(SUGGEST_LIMIT * 2)
      .get();
  const [byArtist, byTitle] = await Promise.all([range('key'), range('titleKey')]);
  const out = new Map<string, Suggestion>();
  for (const d of [...byTitle.docs, ...byArtist.docs]) {
    if (out.size >= SUGGEST_LIMIT) break;
    // 걸러 낸 뒤라 정보가 적은 곡이 앞쪽에 몰리면 10개보다 적을 수 있다(받아들임, D-049)
    if (!isPickable(d)) continue;
    out.set(d.id, {
      songId: d.id,
      artist: String(d.get('artist') ?? ''),
      title: String(d.get('title') ?? ''),
      releaseYear: (d.get('releaseYear') as number | null | undefined) ?? null,
    });
  }
  return [...out.values()];
}

const videoIdInput = z.string().regex(/^[A-Za-z0-9_-]{11}$/);
const checkLinkInput = z.strictObject({ videoId: videoIdInput });
const addFromLinkInput = z.strictObject({
  videoId: videoIdInput,
  artist: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(200),
});

/** 주소로 기준 곡 넣기의 외부 연결(에뮬레이터 가짜 프로젝트에서는 가짜). 쓰는 쪽만 그때 만든다(넣기는 YouTube를 부르지 않음) */
function linkPorts(db: Firestore): LinkPorts {
  const events = callableEventSink(db);
  if (fakeExternalEnabled()) {
    const fake = fakeMusicAndYt();
    return { db, events, videos: fake.yt.videos, mbSearch: fake.music.mbSearch };
  }
  return {
    db,
    events,
    videos: (ids) =>
      createYouTubeRead({
        apiKey: secrets.YOUTUBE_API_KEY.value(),
        events,
        budget: firestoreYtBudget(db, 'create'),
      }).videos(ids),
    mbSearch: (artist, title, limit) =>
      createMusicBrainz({
        events,
        budget: firestoreCallBudget(db),
        contact: MB_CONTACT.value(),
      }).searchRecordings(artist, title, limit),
  };
}

/** 아티스트는 비어도 된다: 곡 이름만 친 사람도 검색할 수 있게(D-068) */
const searchSeedInput = z.strictObject({
  artist: z.string().trim().max(200),
  title: z.string().trim().min(1).max(200),
});

/**
 * 이름 검색(T37)의 외부 연결. 검색은 기준 곡 몫(ytSearchSeed)과 사용자 하루 검색 한도를 쓴다.
 * 가짜 모드에서도 같은 한도를 거친다(e2e가 몫 소진 안내를 확인).
 */
function seedSearchPorts(db: Firestore): SeedSearchPorts {
  const events = callableEventSink(db);
  if (fakeExternalEnabled()) {
    const fake = fakeMusicAndYt();
    const budget = firestoreYtBudget(db, 'create');
    return {
      db,
      events,
      search: async (q, uid, n) => {
        await budget.spend({ ytUnits: 0, ytSearchSeed: 1 }, { uid, searches: 1 });
        return fakeSearch(q).slice(0, n);
      },
      videos: fake.yt.videos,
    };
  }
  const yt = createYouTubeRead({
    apiKey: secrets.YOUTUBE_API_KEY.value(),
    events,
    budget: firestoreYtBudget(db, 'create'),
  });
  return {
    db,
    events,
    search: (q, uid, n) => yt.search(q, { kind: 'seed', uid }, n),
    videos: (ids) => yt.videos(ids),
  };
}

/** 로그인·차단·약관 동의를 확인한다(곡 목록에 새 곡을 넣는 쓰기라서, T36) */
async function linkCaller(auth: { uid?: string } | undefined) {
  if (!auth?.uid) throw new HttpsError('unauthenticated', 'sign in required');
  const db = getFirestore();
  await assertNotBlocked(db, auth.uid);
  await assertConsented(db, auth.uid);
  return { db, uid: auth.uid };
}

function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const parsed = schema.safeParse(data);
  if (!parsed.success)
    throw new HttpsError('invalid-argument', 'invalid input', { reason: 'input' });
  return parsed.data;
}

const linkError = (err: unknown) => {
  if (err instanceof LinkInputError) {
    throw new HttpsError('failed-precondition', err.reason, { reason: err.reason });
  }
  throw err;
};

export const songs = {
  /**
   * YouTube 주소 확인 (SPEC 4.4, T36): 이미 아는 영상이면 그 곡, 음악 영상이 아니면 not_music,
   * 아니면 확인 창에 미리 채울 이름. 새로 물을 때만 하루 5회 한도와 YouTube 1단위를 쓴다.
   * 음악 데이터를 부르지 않고 곡 목록에 쓰지도 않으므로 여러 요청을 같이 받는다(한 사람이 줄을 막지 않게)
   */
  checkLink: onCall(
    { maxInstances: 3, secrets: [secrets.YOUTUBE_API_KEY, secrets.ACTOR_HASH_KEY] },
    (req) =>
      handle(async () => {
        const { db, uid } = await linkCaller(req.auth);
        const { videoId } = parse(checkLinkInput, req.data);
        return checkLink(linkPorts(db), uid, videoId).catch(linkError);
      }),
  ),
  /**
   * 확인한 이름으로 곡 목록에 넣고 곡 ID를 돌려준다(곡 목록 → MusicBrainz → 정보가 적은 곡).
   * 인스턴스 1개·동시 1개: "이미 연결된 영상" 확인과 쓰기가 겹치지 않게(D-030). MusicBrainz 초당 1회 줄은
   * 인스턴스 안에서만 맞아서 만들기 함수와 동시에 부를 수 있다(넣기 한 번에 검색 1회라 받아들임, D-063)
   */
  addFromLink: onCall(
    {
      maxInstances: 1,
      concurrency: 1,
      timeoutSeconds: 60,
      secrets: [secrets.ACTOR_HASH_KEY],
    },
    (req) =>
      handle(async () => {
        const { db, uid } = await linkCaller(req.auth);
        const input = parse(addFromLinkInput, req.data);
        return addFromLink(linkPorts(db), uid, input).catch(linkError);
      }),
  ),
  /**
   * 이름으로 YouTube 검색해 기준 곡 고르기 (SPEC 4.4, T37): 곡 목록에 있으면 그 곡(검색 0회), 아니면 검색 1회로
   * 틀 수 있는 상위 5개. 몫·한도를 다 쓰면 주소를 붙여 넣으라고 안내(paste_link). 곡 목록에는 쓰지 않는다
   */
  searchSeed: onCall(
    { maxInstances: 3, secrets: [secrets.YOUTUBE_API_KEY, secrets.ACTOR_HASH_KEY] },
    (req) =>
      handle(async () => {
        const { db, uid } = await linkCaller(req.auth);
        const input = parse(searchSeedInput, req.data);
        return seedSearch(seedSearchPorts(db), uid, input);
      }),
  ),
  // 로그인 없이 부르므로 인스턴스·동시 처리 수를 묶는다(요청당 읽기 최대 40). App Check는 T23
  suggest: onCall({ maxInstances: 5, concurrency: 20 }, (req) =>
    handle(async () => {
      const parsed = input.safeParse(req.data);
      if (!parsed.success) {
        throw new HttpsError('invalid-argument', 'invalid input', { reason: 'input' });
      }
      return { items: await suggestSongs(getFirestore(), parsed.data.q) };
    }),
  ),
};
