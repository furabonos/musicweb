import { createHash } from 'node:crypto';
import { classify, compareKey } from '@musicweb/shared';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import type { RecordingCandidate } from '../adapters/musicbrainz.js';
import type { VideoDetail } from '../adapters/youtube-read.js';
import { consume } from './budget.js';
import { songKey } from './catalog.js';
import type { EventSink } from './events.js';
import { errName, isOutage } from './jobErrors.js';

/**
 * YouTube 주소로 기준 곡 넣기 (SPEC 4.4 "목록에 없는 곡", T36, D-041).
 * 1. checkLink: 이미 곡 목록에 연결된 영상이면 그 곡. 아니면 videos.list(1단위)로 받아 틀 수 있는 영상인지 본다
 *    (비공개·퍼가기 불가면 멈춤). 통과하면 제목 규칙으로 이름을 미리 채워 확인 창에 보낸다.
 *    YouTube 분류가 음악인지는 기록만 해 두고, 이름으로 못 찾았을 때만 본다(2단계 3번).
 * 2. addFromLink: 사용자가 확인한 이름으로 곡 목록 → MusicBrainz 순서로 찾는다. 찾으면 보통 곡 + 연결,
 *    못 찾으면 정보가 적은 곡(lowInfo, 이름은 비공개 문서 private/label에만) + 연결.
 * - 영상 설명·태그는 저장하지 않고 AI에 넘기지 않는다(이 모듈은 AI를 쓰지 않는다).
 * - 사용자별 하루 5회(`links`). 같은 영상은 하루에 한 번만 YouTube에 묻는다(`linkChecks/{videoId}`, 하루 뒤 정리).
 */
export const LINK_CHECK_TTL_MS = 24 * 60 * 60 * 1000;
export const MUSIC_CATEGORY = '10';

export interface LinkPorts {
  db: Firestore;
  videos(ids: string[]): Promise<VideoDetail[]>;
  mbSearch(artist: string, title: string, limit: number): Promise<RecordingCandidate[]>;
  events: EventSink;
  now?: () => Date;
}

export type CheckResult =
  | { status: 'known'; songId: string; lowInfo: boolean }
  | { status: 'not_music' }
  | {
      status: 'confirm';
      videoId: string;
      artist: string;
      title: string;
      /** 확인 창에 YouTube 출처와 함께 보여 줄 영상 제목·채널 */
      ytTitle: string;
      channelTitle: string;
    };

export class LinkInputError extends Error {
  override name = 'LinkInputError';
  /** sourceDown: 음악 정보(MusicBrainz)에 연결할 수 없고, 음악 분류 영상도 아니라 정보가 적은 곡으로도 못 넣음 */
  constructor(readonly reason: 'linkExpired' | 'notMusic' | 'notFound' | 'sourceDown') {
    super(reason);
  }
}

/** 사이트에서 틀 수 있나: 공개·퍼가기 가능 */
export function isPlayable(v: VideoDetail | undefined): v is VideoDetail {
  return (
    !!v &&
    v.embeddable &&
    // 재확인 작업(refresh)과 같은 기준: 공개 영상만(일부 공개는 25일 뒤 gone이 되고, 공유 재생목록으로 퍼질 수 있음)
    v.privacyStatus === 'public'
  );
}

/**
 * YouTube가 준 분류가 음악인가. 올린 사람이 분류를 다르게 고른 음악 영상이 많아서(예: 22 인물/블로그),
 * 이름으로 곡 목록·MusicBrainz에서 찾으면 분류는 보지 않고, 못 찾아 정보가 적은 곡으로 넣을 때만 요구한다(D-063 보완)
 */
export const isMusicCategory = (v: VideoDetail) => v.categoryId === MUSIC_CATEGORY;

const DECORATION =
  /\s*[([【]\s*(?:official|lyric|lyrics|audio|video|mv|m\/v|visuali[sz]er|hd|4k|hq|music video|performance video)[^)\]】]*[)\]】]/gi;

/** 확인 창에 미리 채울 이름(사용자가 고친다). 대소문자는 원래대로 둔다 */
export function prefillNames(v: Pick<VideoDetail, 'title' | 'channelTitle'>): {
  artist: string;
  title: string;
} {
  const clean = (s: string) =>
    s
      .replace(DECORATION, ' ')
      .replace(/\s+\|.*$/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200);
  const topic = /^(.*?)\s*-\s*Topic$/i.exec(v.channelTitle.trim())?.[1];
  if (topic) return { artist: clean(topic), title: clean(v.title) };
  const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(v.title);
  if (dash?.[1] && dash[2]) return { artist: clean(dash[1]), title: clean(dash[2]) };
  const channel = v.channelTitle.replace(/\s*(?:VEVO|Official)$/i, '').trim();
  return { artist: clean(channel), title: clean(v.title) };
}

/** linkChecks 문서: 확인 창과 다음 단계에 필요한 것만(설명·태그 없음). 하루 뒤 정리된다 */
export function linkCheckDoc(v: VideoDetail | undefined, now: Date) {
  const base = {
    checkedAt: Timestamp.fromDate(now),
    expiresAt: Timestamp.fromMillis(now.getTime() + LINK_CHECK_TTL_MS),
  };
  if (!isPlayable(v)) return { ok: false, ...base };
  return {
    ok: true,
    music: isMusicCategory(v),
    ytTitle: v.title,
    channelId: v.channelId,
    channelTitle: v.channelTitle,
    embeddable: v.embeddable,
    madeForKids: v.madeForKids,
    durationSec: v.durationSec,
    ...base,
  };
}

/** 정보가 적은 곡의 문서 ID: 영상 ID에서 만든 고정 값(같은 영상이면 같은 곡) */
export const lowInfoSongId = (videoId: string) =>
  `li-${createHash('sha256').update(`lowinfo:${videoId}`).digest('hex').slice(0, 24)}`;

/** 이 영상이 active로 연결된 곡. 막힘(blocked)·다른 곡 판정(rejected)·없어짐(gone) 연결은 "아는 영상"이 아니다 */
async function knownSong(db: Firestore, videoId: string) {
  const links = await db.collectionGroup('links').where('videoId', '==', videoId).limit(10).get();
  const active = links.docs.find((d) => d.get('status') === 'active');
  const songRef = active?.ref.parent.parent;
  if (!songRef?.path.startsWith('songs/')) return null;
  const song = await songRef.get();
  if (!song.exists) return null;
  return { songId: song.id, lowInfo: song.get('lowInfo') === true || !song.get('mbid') };
}

/** 그 아티스트의 공식 채널(수집 대상 문서). 공식 음원·뮤직비디오 판별에 쓴다 */
async function officialChannels(db: Firestore, artistMbid: unknown): Promise<string[]> {
  if (typeof artistMbid !== 'string' || !artistMbid) return [];
  const id = (await db.doc(`artists/${artistMbid}`).get()).get('channelId') as unknown;
  return typeof id === 'string' ? [id] : [];
}

async function seedEvent(
  events: EventSink,
  uid: string,
  result: 'known' | 'not_music' | 'catalog' | 'musicbrainz' | 'low_info' | 'not_found',
  newSong = false,
) {
  await events.record({
    type: 'seed_unlisted',
    attrs: { path: 'link', result, ...(newSong ? { newSong: true as const } : {}) },
    outcome: result === 'not_music' ? 'rejected' : 'ok',
    actorUid: uid,
  });
}

export async function checkLink(ports: LinkPorts, uid: string, videoId: string) {
  const { db } = ports;
  const now = (ports.now ?? (() => new Date()))();
  const known = await knownSong(db, videoId);
  if (known) {
    await seedEvent(ports.events, uid, 'known');
    return { status: 'known', ...known } satisfies CheckResult;
  }
  const ref = db.doc(`linkChecks/${videoId}`);
  let check = (await ref.get()).data();
  const fresh =
    check?.checkedAt instanceof Timestamp &&
    now.getTime() - check.checkedAt.toMillis() < LINK_CHECK_TTL_MS;
  if (!fresh) {
    // 새로 물을 때만 한도를 쓴다(같은 영상을 하루 안에 다시 넣으면 한도·할당량을 쓰지 않음).
    // 한도를 먼저 쓴다: YouTube 호출이 실패해도 돌려주지 않는다(만들기와 같은 방식, D-063 — 실패를 되풀이해 할당량을 쓰지 못하게)
    await consume(db, { user: { uid, counters: { links: 1 } }, feature: 'create', now });
    const [video] = await ports.videos([videoId]);
    check = linkCheckDoc(video?.videoId === videoId ? video : undefined, now);
    await ref.set(check);
  }
  if (check?.ok !== true) {
    await seedEvent(ports.events, uid, 'not_music');
    return { status: 'not_music' } satisfies CheckResult;
  }
  const ytTitle = String(check.ytTitle ?? '');
  const channelTitle = String(check.channelTitle ?? '');
  return {
    status: 'confirm',
    videoId,
    ...prefillNames({ title: ytTitle, channelTitle }),
    ytTitle,
    channelTitle,
  } satisfies CheckResult;
}

/** 연결로 저장할 영상 정보(YouTube 데이터, 설명·태그 없음) */
export interface LinkVideo {
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  durationSec: number | null;
  embeddable: boolean;
  madeForKids: boolean;
}

/** 연결 문서. 채널 이름은 정보가 적은 기준 곡의 화면 표시용(T38). 모두 30일 규칙 대상 */
export function linkDocFor(
  video: LinkVideo,
  kind: string,
  linkedBy: 'user_link' | 'channel',
  now: Date,
) {
  return {
    videoId: video.videoId,
    kind,
    status: 'active',
    linkedBy,
    ytTitle: video.title,
    channelId: video.channelId,
    channelTitle: video.channelTitle,
    embeddable: video.embeddable,
    madeForKids: video.madeForKids,
    durationSec: video.durationSec,
    verifiedAt: Timestamp.fromDate(now),
  };
}

/** MusicBrainz 후보 중 제목과 아티스트가 모두 같은 녹음(구분 설명 없는 것, 점수 순). 다른 아티스트의 같은 제목 곡·커버는 안 됨 */
export function exactRecording(
  candidates: RecordingCandidate[],
  names: { artist: string; title: string },
): RecordingCandidate | null {
  return (
    candidates
      .filter((r) => compareKey(r.title) === compareKey(names.title))
      .filter((r) => compareKey(r.artist) === compareKey(names.artist))
      .sort(
        (a, b) =>
          Number(a.disambiguation !== null) - Number(b.disambiguation !== null) ||
          b.score - a.score,
      )[0] ?? null
  );
}

/**
 * 이름으로 곡 목록 → MusicBrainz 순서로 곡을 찾아 영상을 연결한다(주소로 넣기 T36, 채널 수집 T39).
 * 1. 곡 목록에 같은 이름의 곡이 있으면 그 곡. 연결은 공식 음원·뮤직비디오로 판별될 때만 더한다
 *    (사용자가 준 영상이 다른 곡·커버여도 그 곡의 연결을 더럽히지 않게)
 * 2. MusicBrainz에서 제목과 아티스트가 모두 같은 녹음만(다른 아티스트의 같은 제목 곡·커버를 잡지 않음).
 *    없던 곡이면 만들고, 곡 연결 규칙이 빼는 영상(짧은 영상·반응·티저 등)이 아니면 연결한다.
 * 못 찾으면 null(아무것도 쓰지 않음).
 */
export async function placeByNames(
  ports: Pick<LinkPorts, 'db' | 'mbSearch'>,
  video: LinkVideo,
  names: { artist: string; title: string },
  opts: { linkedBy: 'user_link' | 'channel'; source: 'user_link' | 'channel'; now: Date },
): Promise<{
  songId: string;
  via: 'catalog' | 'musicbrainz';
  linked: boolean;
  /** 곡 목록에 없던 곡을 새로 만들었다 */
  created: boolean;
} | null> {
  const { db } = ports;
  const { artist, title } = names;
  if (!artist || !title) return null;
  const linkDoc = (kind: string) => linkDocFor(video, kind, opts.linkedBy, opts.now);
  const byKey = await db
    .collection('songs')
    .where('key', '==', songKey(artist, title))
    .limit(5)
    .get();
  const inCatalog = byKey.docs.find((d) => d.get('lowInfo') !== true && !!d.get('mbid'));
  if (inCatalog) {
    const c = classify(video, {
      artist: inCatalog.get('artist'),
      title: inCatalog.get('title'),
      officialChannelIds: await officialChannels(db, inCatalog.get('artistMbid')),
    });
    const linked = !c.excluded && (c.kind === 'official_audio' || c.kind === 'official_mv');
    if (linked) await inCatalog.ref.collection('links').doc(video.videoId).set(linkDoc(c.kind));
    return { songId: inCatalog.id, via: 'catalog', linked, created: false };
  }
  const found = exactRecording(await ports.mbSearch(artist, title, 5), names);
  if (!found) return null;
  const ref = db.doc(`songs/${found.mbid}`);
  const c = classify(video, {
    artist: found.artist,
    title: found.title,
    officialChannelIds: await officialChannels(db, found.artistMbid),
  });
  const batch = db.batch();
  // 이미 있는 곡이면 곡 정보는 그대로 둔다(수집·조회가 쓴 값을 이 경로가 덮지 않게)
  const exists = (await ref.get()).exists;
  if (!exists && found.artistMbid) {
    // 새 곡: 미리 계산에 "다시 계산 필요"를 알린다. 문서가 없으면 computedAt null로 맨 앞 차례(수집과 같은 방식)
    const vec = db.doc(`artistVectors/${found.artistMbid}`);
    const vecExists = (await vec.get()).exists;
    batch.set(
      vec,
      { songsChangedAt: FieldValue.serverTimestamp(), ...(vecExists ? {} : { computedAt: null }) },
      { merge: true },
    );
  }
  if (!exists)
    batch.set(ref, {
      mbid: found.mbid,
      artist: found.artist,
      artistMbid: found.artistMbid,
      title: found.title,
      key: songKey(found.artist, found.title),
      titleKey: compareKey(found.title),
      releaseYear: found.firstReleaseYear,
      source: opts.source,
      updatedAt: FieldValue.serverTimestamp(),
    });
  // 곡 연결 규칙이 빼는 영상은 연결하지 않는다. 곡은 기준 곡으로 쓸 수 있다
  if (!c.excluded) batch.set(ref.collection('links').doc(video.videoId), linkDoc(c.kind));
  await batch.commit();
  return { songId: found.mbid, via: 'musicbrainz', linked: !c.excluded, created: !exists };
}

export async function addFromLink(
  ports: LinkPorts,
  uid: string,
  input: { videoId: string; artist: string; title: string },
): Promise<{ songId: string; lowInfo: boolean }> {
  const { db } = ports;
  const now = (ports.now ?? (() => new Date()))();
  const check = (await db.doc(`linkChecks/${input.videoId}`).get()).data();
  const fresh =
    check?.checkedAt instanceof Timestamp &&
    now.getTime() - check.checkedAt.toMillis() < LINK_CHECK_TTL_MS;
  // 확인 단계를 거치지 않았거나 하루가 지났으면 처음부터(화면이 다시 확인한다)
  if (!fresh) throw new LinkInputError('linkExpired');
  if (check.ok !== true) throw new LinkInputError('notMusic');

  const known = await knownSong(db, input.videoId);
  if (known) {
    await seedEvent(ports.events, uid, 'known');
    return known;
  }
  const artist = input.artist.trim();
  const title = input.title.trim();
  const video: LinkVideo = {
    videoId: input.videoId,
    title: String(check.ytTitle ?? ''),
    channelId: String(check.channelId ?? ''),
    channelTitle: String(check.channelTitle ?? ''),
    durationSec: typeof check.durationSec === 'number' ? check.durationSec : null,
    embeddable: check.embeddable === true,
    madeForKids: check.madeForKids === true,
  };
  const linkDoc = (kind: string) => linkDocFor(video, kind, 'user_link', now);

  // 1·2. 곡 목록 → MusicBrainz.
  // MusicBrainz 장애면 오류로 끝내지 않고 아래 정보가 적은 곡으로 넣는다(D-069). 밤 다시 대조(T39)가
  // 연결이 돌아온 뒤 확인 이름으로 다시 찾아 보통 곡으로 옮긴다
  let placed: Awaited<ReturnType<typeof placeByNames>> = null;
  let sourceDown = false;
  try {
    placed = await placeByNames(
      { db, mbSearch: ports.mbSearch },
      video,
      { artist, title },
      { linkedBy: 'user_link', source: 'user_link', now },
    );
  } catch (err) {
    if (!isOutage(err)) throw err;
    sourceDown = true;
    await ports.events.record({
      type: 'error',
      attrs: { code: errName(err), where: 'linkInput.musicData' },
      outcome: 'error',
      actorUid: uid,
    });
  }
  if (placed) {
    await seedEvent(
      ports.events,
      uid,
      placed.via === 'catalog' ? 'catalog' : 'musicbrainz',
      placed.created,
    );
    return { songId: placed.songId, lowInfo: false };
  }

  // 3. 정보가 적은 곡: 화면에는 영상 제목·채널만(YouTube 출처), 확인한 이름은 비공개 문서에만
  // 연결 말고는 정보가 없는 곡이라, 곡 연결 규칙이 빼는 영상이면 넣지 않는다
  // 이름으로 못 찾은 영상은 YouTube 분류가 음악일 때만 넣는다(브이로그 등이 곡 목록에 섞이지 않게).
  // 확인 창을 닫지 않고 이름을 고쳐 다시 찾게 한다
  if (check.music !== true) {
    // 못 찾은 게 아니라 찾아보지 못한 것: 이름을 고치라고 하지 않고 잠시 뒤 다시 하라고 한다
    if (sourceDown) throw new LinkInputError('sourceDown');
    await seedEvent(ports.events, uid, 'not_found');
    throw new LinkInputError('notFound');
  }
  const c = classify(video, { artist, title });
  if (c.excluded) throw new LinkInputError('notMusic');
  const songId = lowInfoSongId(input.videoId);
  const ref = db.doc(`songs/${songId}`);
  const batch = db.batch();
  batch.set(
    ref,
    {
      mbid: null,
      artist: '',
      title: '',
      artistMbid: null,
      releaseYear: null,
      lowInfo: true,
      source: 'user_link',
      // 예전에 다시 대조로 합쳐졌던 같은 영상이 다시 정보가 적은 곡이 되면 옛 합친 곳을 지운다
      mergedInto: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  batch.set(ref.collection('links').doc(input.videoId), linkDoc(c.kind));
  batch.set(
    ref.collection('private').doc('label'),
    {
      artist: artist.slice(0, 200),
      title: title.slice(0, 200),
      firstSeenAt: Timestamp.fromDate(now),
      lastMatchTryAt: Timestamp.fromDate(now),
      // 밤 다시 대조(T39): 방금 찾아봤으니 내일부터. 채널 수집은 바로 다음 밤
      nextMatchAt: Timestamp.fromMillis(now.getTime() + 24 * 60 * 60 * 1000),
      nextChannelAt: Timestamp.fromDate(now),
    },
    { merge: true },
  );
  await batch.commit();
  // 같은 영상의 정보가 적은 곡은 이미 연결이 있으면 위에서 "아는 영상"으로 끝나므로 여기는 새 곡이다
  await seedEvent(ports.events, uid, 'low_info', true);
  return { songId, lowInfo: true };
}
