/**
 * 처음 아티스트 목록을 만든다 (T45, SPEC 4.4a, D-058).
 *   node --experimental-strip-types tools/build-starter-artists.ts
 *
 * - 한국: tools/starter-artists-ko.txt의 이름을 MusicBrainz에서 찾는다. 해외: ListenBrainz 전체 인기 순위(전체 기간) 위에서부터.
 * - 서버 수집(jobs/ingest.ts)이 공식 채널을 찾는 방법과 같은 기준(MusicBrainz 'youtube' URL 관계의 /channel/UC… 주소,
 *   없으면 Wikidata P2397)으로 채널이 없는 아티스트는 뺀다. 같은 기준인지는 테스트가 서버 함수와 비교한다.
 * - 결과는 functions/src/data/starter-artists.json(이름·MusicBrainz ID·구분)에 쓴다. 채널 ID 같은 YouTube 데이터는 쓰지 않는다(D-057).
 * - 무료 공개 API만 부른다. 요청 사이 1.1초 이상 쉰다(초당 1회 이하, 스킬 music-data-terms). User-Agent 연락처는 공개 저장소 주소다.
 * - 이 도구는 서버 코드가 아니라 사람이 한 번 돌리는 도구다. 서버의 외부 호출 규칙(adapters/만, budget)은 서버 실행에만 걸린다.
 * - 서버 함수(parseArtist·youtubeChannelId·artistsQuery 등)를 import하지 않고 같은 규칙을 다시 쓴다. 서버 코드는 `./x.js` 경로로
 *   서로 import하는데 `node --experimental-strip-types`는 이를 `.ts`로 바꿔 찾지 못한다. 같은지는 테스트가 서버 함수와 비교한다.
 * - `--fresh`: 임시 폴더에 저장된 응답을 쓰지 않고 모두 새로 받는다.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const UA = 'musicweb/0.1 ( https://github.com/furabonos/musicweb )';
const MB = 'https://musicbrainz.org/ws/2';
const LB = 'https://api.listenbrainz.org/1/stats/sitewide/artists';
const WD = 'https://query.wikidata.org/sparql';
const ROOT = join(import.meta.dirname, '..');
const KO_INPUT = join(ROOT, 'tools', 'starter-artists-ko.txt');
export const OUTPUT = join(ROOT, 'functions', 'src', 'data', 'starter-artists.json');
export const GLOBAL_TARGET = 100;
/** ListenBrainz는 기간마다 상위 1000명만 계산한다. 채널 없는 아티스트를 빼고도 100명을 채울 만큼 받는다. */
export const SITEWIDE_COUNT = 300;

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const YT_CHANNEL = /^UC[A-Za-z0-9_-]{22}$/;
/** 한국 아티스트로 보는 지역 이름(MusicBrainz area·begin-area). country가 KR이면 이것과 상관없이 한국이다. */
const KOREAN_AREAS = new Set([
  'South Korea',
  'Seoul',
  'Busan',
  'Incheon',
  'Daegu',
  'Daejeon',
  'Gwangju',
  'Ulsan',
  'Suwon',
  'Jeju',
]);

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export interface Artist {
  mbid: string;
  name: string;
}
export interface Resolved extends Artist {
  hasChannel: boolean;
}
export type Group = 'ko' | 'global';
export interface StarterArtist {
  name: string;
  mbid: string;
  group: Group;
}
export interface Dropped {
  name: string;
  group: Group;
  reason: 'noChannel' | 'duplicate' | 'notFound' | 'ambiguous';
}

// ── ListenBrainz 순위 ──────────────────────────────────────────

export const sitewideUrl = (count: number) =>
  `${LB}?${new URLSearchParams({ range: 'all_time', count: String(count) })}`;

/** 순위 응답 → 위에서부터 (아티스트 ID, 이름). ID가 없거나 형식이 틀린 항목은 건너뛴다. */
export function parseSitewideArtists(json: unknown): Artist[] {
  const out: Artist[] = [];
  for (const it of arr(obj(obj(json)?.payload)?.artists).map(obj)) {
    const mbid = str(it?.artist_mbid);
    const name = str(it?.artist_name);
    if (MBID.test(mbid) && name) out.push({ mbid, name });
  }
  return out;
}

// ── MusicBrainz ───────────────────────────────────────────────

/** functions/src/adapters/musicbrainz.ts의 luceneQuote와 같다(테스트로 확인). */
const quote = (v: string) => `"${v.trim().slice(0, 200).replace(/[\\"]/g, '\\$&')}"`;

/** 이름마다 이름·별칭으로 찾는 질의 */
export function artistSearchQuery(names: string[]): string {
  return names.map((n) => `artist:${quote(n)} OR alias:${quote(n)}`).join(' OR ');
}

export const artistSearchUrl = (names: string[]) =>
  `${MB}/artist/?${new URLSearchParams({ query: artistSearchQuery(names), fmt: 'json', limit: '10' })}`;

const isKorean = (a: Obj) =>
  str(a.country) === 'KR' ||
  KOREAN_AREAS.has(str(obj(a.area)?.name)) ||
  KOREAN_AREAS.has(str(obj(a['begin-area'])?.name));

/** 가수로 보는 MusicBrainz 종류. 종류가 없거나 다른 것(Character 등)은 동명이인일 때 뒤로 보낸다. */
const MUSICIAN_TYPES = new Set(['Person', 'Group']);

/**
 * 검색 결과에서 한국 아티스트 하나를 고른다.
 * 이름이나 별칭이 입력 이름 중 하나와 같고(대소문자·공백 무시) 한국 아티스트(지역)인 후보만 본다.
 * 여럿이면 검색 점수가 가장 높은 것, 그중에서도 종류가 사람·그룹인 것. 그래도 여럿이면 고르지 않는다(사람이 mbid= 로 지정).
 */
export function pickKoreanArtist(
  json: unknown,
  names: string[],
): { ok: true; mbid: string; name: string } | { ok: false; reason: 'notFound' | 'ambiguous' } {
  const wanted = new Set(names.map(norm));
  const matches = arr(obj(json)?.artists)
    .map(obj)
    .filter((a): a is Obj => !!a && MBID.test(str(a.id)) && isKorean(a))
    .filter((a) =>
      [str(a.name), ...arr(a.aliases).map((x) => str(obj(x)?.name))].some((n) =>
        wanted.has(norm(n)),
      ),
    );
  if (matches.length === 0) return { ok: false, reason: 'notFound' };
  const score = (a: Obj) => (typeof a.score === 'number' ? a.score : 0);
  const best = Math.max(...matches.map(score));
  const top = matches.filter((a) => score(a) === best);
  const musicians = top.filter((a) => MUSICIAN_TYPES.has(str(a.type)));
  const [one, ...rest] = musicians.length > 0 ? musicians : top;
  if (!one) return { ok: false, reason: 'notFound' };
  if (rest.length > 0) return { ok: false, reason: 'ambiguous' };
  return { ok: true, mbid: str(one.id), name: str(one.name) };
}

export const artistUrl = (mbid: string) =>
  `${MB}/artist/${mbid}?${new URLSearchParams({ inc: 'url-rels', fmt: 'json' })}`;

/** functions/src/adapters/music-http.ts의 youtubeChannelId와 같은 규칙(@이름 주소는 ID를 알 수 없어 뺌). */
function channelIdFromUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\.|^m\./, '');
  if (host !== 'youtube.com' && host !== 'music.youtube.com') return null;
  const m = /^\/channel\/([^/]+)\/?$/.exec(u.pathname);
  return m?.[1] && YT_CHANNEL.test(m[1]) ? m[1] : null;
}

/** MusicBrainz 아티스트의 'youtube' URL 관계 채널. 서버 parseArtist의 youtubeChannelIds와 같다(테스트로 확인). */
export function officialChannelIds(json: unknown): string[] {
  const a = obj(json);
  // 서버 parseArtist처럼 ID·이름이 잘못된 응답은 아티스트로 보지 않는다(채널 없음).
  if (!a || !MBID.test(str(a.id)) || !str(a.name)) return [];
  const out = new Set<string>();
  for (const rel of arr(a.relations).map(obj)) {
    if (rel?.type !== 'youtube') continue;
    const id = channelIdFromUrl(str(obj(rel.url)?.resource).slice(0, 500));
    if (id) out.add(id);
  }
  return [...out];
}

// ── Wikidata ──────────────────────────────────────────────────

/** functions/src/adapters/wikidata.ts의 artistsQuery와 같다(테스트로 확인). */
export function wikidataArtistsQuery(mbids: string[]): string {
  const values = [...new Set(mbids)].map((id) => `"${id}"`).join(' ');
  return `SELECT ?item ?artist ?channel WHERE { VALUES ?artist { ${values} } ?item wdt:P434 ?artist . OPTIONAL { ?item wdt:P2397 ?channel } }`;
}

/** 아티스트 ID → P2397 채널 목록 */
export function wikidataChannels(json: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const b of arr(obj(obj(json)?.results)?.bindings).map(obj)) {
    const artist = str(obj(b?.artist)?.value);
    if (!MBID.test(artist)) continue;
    const list = out.get(artist) ?? [];
    const ch = str(obj(b?.channel)?.value);
    if (YT_CHANNEL.test(ch) && !list.includes(ch)) list.push(ch);
    out.set(artist, list);
  }
  return out;
}

// ── 입력 파일 ─────────────────────────────────────────────────

/**
 * 한국 아티스트 입력: 한 줄에 한 아티스트. `이름 | 다른 이름 | …`, `mbid=<ID>`로 직접 지정. `#`로 시작하면 주석.
 */
export function parseKoInput(text: string): { names: string[]; mbid?: string }[] {
  const out: { names: string[]; mbid?: string }[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line
      .split('|')
      .map((p) => p.trim())
      .filter(Boolean);
    const names: string[] = [];
    let mbid: string | undefined;
    for (const p of parts) {
      if (p.startsWith('mbid=')) {
        mbid = p.slice(5).trim();
        if (!MBID.test(mbid)) throw new Error(`mbid 형식이 잘못됐습니다: ${line}`);
      } else names.push(p);
    }
    if (names.length === 0) throw new Error(`이름이 없습니다: ${line}`);
    out.push(mbid ? { names, mbid } : { names });
  }
  return out;
}

// ── 합치기 ────────────────────────────────────────────────────

/** 한국 → 해외 순서. 채널 없는 아티스트·이미 들어간 아티스트는 빼고 이유를 남긴다. 해외는 globalTarget명까지. */
export function buildList(input: { ko: Resolved[]; global: Resolved[]; globalTarget: number }): {
  artists: StarterArtist[];
  dropped: Dropped[];
} {
  const artists: StarterArtist[] = [];
  const dropped: Dropped[] = [];
  const seen = new Set<string>();
  const add = (a: Resolved, group: Group) => {
    if (seen.has(a.mbid)) dropped.push({ name: a.name, group, reason: 'duplicate' });
    else if (!a.hasChannel) dropped.push({ name: a.name, group, reason: 'noChannel' });
    else {
      seen.add(a.mbid);
      artists.push({ name: a.name, mbid: a.mbid, group });
      return true;
    }
    return false;
  };
  for (const a of input.ko) add(a, 'ko');
  let globals = 0;
  for (const a of input.global) {
    if (globals >= input.globalTarget) break;
    if (add(a, 'global')) globals++;
  }
  return { artists, dropped };
}

// ── 실행 ──────────────────────────────────────────────────────

/** URL → JSON 본문. 실행 때는 저장·재시도가 붙은 fetch, 테스트 때는 가짜를 넣는다. */
export type Fetcher = (url: string, accept?: string) => Promise<unknown>;

const wikidataUrl = (mbids: string[]) =>
  `${WD}?${new URLSearchParams({ query: wikidataArtistsQuery(mbids) })}`;

/**
 * MusicBrainz로 이름·채널을 얻고, 채널이 없으면 Wikidata에서 50명씩 다시 본다(서버 수집과 같은 순서).
 * 합쳐진 옛 ID는 MusicBrainz가 새 아티스트로 넘겨준다. 그때는 응답의 새 ID를 쓰고 renamed에 남긴다.
 */
export async function resolveArtists(
  get: Fetcher,
  artists: Artist[],
): Promise<{ resolved: Resolved[]; renamed: { name: string; from: string; to: string }[] }> {
  const resolved: Resolved[] = [];
  const renamed: { name: string; from: string; to: string }[] = [];
  for (const a of artists) {
    const json = obj(await get(artistUrl(a.mbid)));
    const id = str(json?.id);
    const mbid = MBID.test(id) ? id : a.mbid;
    const name = str(json?.name) || a.name;
    if (mbid !== a.mbid) renamed.push({ name, from: a.mbid, to: mbid });
    resolved.push({ mbid, name, hasChannel: officialChannelIds(json).length > 0 });
  }
  const missing = resolved.filter((a) => !a.hasChannel).map((a) => a.mbid);
  for (let i = 0; i < missing.length; i += 50) {
    const wd = wikidataChannels(
      await get(wikidataUrl(missing.slice(i, i + 50)), 'application/sparql-results+json'),
    );
    for (const a of resolved) if ((wd.get(a.mbid)?.length ?? 0) > 0) a.hasChannel = true;
  }
  return { resolved, renamed };
}

/**
 * 해외 후보: 순위 위에서부터 batch명씩 확인하고, 채널이 확인된 (한국 목록에 없는) 아티스트가 target명에 닿으면 멈춘다.
 * 한국 목록에 있는 아티스트는 요청하지 않고 순위 자리에 그대로 둔다. buildList가 한국 쪽을 먼저 넣으므로 중복으로 빠진다.
 */
export async function selectGlobalCandidates(
  get: Fetcher,
  top: Artist[],
  koIds: ReadonlySet<string>,
  target: number,
  batch = 25,
  log: (msg: string) => void = () => undefined,
): Promise<{ candidates: Resolved[]; renamed: { name: string; from: string; to: string }[] }> {
  const candidates: Resolved[] = [];
  const renamed: { name: string; from: string; to: string }[] = [];
  for (let i = 0; i < top.length; i += batch) {
    const part = top.slice(i, i + batch);
    const r = await resolveArtists(
      get,
      part.filter((a) => !koIds.has(a.mbid)),
    );
    renamed.push(...r.renamed);
    let j = 0;
    for (const a of part) {
      const next = koIds.has(a.mbid) ? undefined : r.resolved[j++];
      candidates.push(next ?? { ...a, hasChannel: false });
    }
    const ok = candidates.filter((a) => a.hasChannel && !koIds.has(a.mbid)).length;
    log(`global 후보 ${i + part.length}/${top.length}, 채널 확인 ${ok}`);
    if (ok >= target) break;
  }
  return { candidates, renamed };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 받은 응답은 임시 폴더에 저장해 두고 다시 돌릴 때 쓴다(같은 요청을 반복하지 않음). 공개 데이터라 지워져도 상관없다.
 * 저장된 응답은 최신이 아닐 수 있다. 몇 번 썼는지 끝에 출력하고, `--fresh`로 끌 수 있다.
 * MusicBrainz는 붐비면 503(Retry-After)을 준다. 안내대로 기다렸다 다시 요청한다(최대 10번, 점점 길게, 한 번에 최대 60초).
 * 그래도 안 되면 멈춘다(실패를 건너뛰지 않음).
 */
const CACHE = join(tmpdir(), 'musicweb-starter-artists-cache');
const RETRY_STATUS = new Set([429, 502, 503, 504]);
const MAX_ATTEMPTS = 10;

function cachedFetcher(fresh: boolean): {
  get: Fetcher;
  stats: { cached: number; fetched: number };
} {
  const stats = { cached: 0, fetched: 0 };
  const get: Fetcher = async (url, accept = 'application/json') => {
    const file = join(CACHE, createHash('sha256').update(url).digest('hex') + '.json');
    if (!fresh && existsSync(file)) {
      stats.cached++;
      return JSON.parse(readFileSync(file, 'utf8'));
    }
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept } });
      await sleep(1100);
      if (res.ok) {
        const body: unknown = await res.json();
        mkdirSync(CACHE, { recursive: true });
        writeFileSync(file, JSON.stringify(body));
        stats.fetched++;
        return body;
      }
      if (attempt >= MAX_ATTEMPTS || !RETRY_STATUS.has(res.status)) {
        throw new Error(`${res.status} ${url.split('?')[0]} (${attempt}번 시도)`);
      }
      const retryAfter = Number(res.headers.get('retry-after')) || 0;
      await sleep(Math.min(Math.max(retryAfter * 1000, 2000 * 2 ** attempt), 60_000));
    }
  };
  return { get, stats };
}

async function main() {
  const { get, stats } = cachedFetcher(process.argv.includes('--fresh'));
  const dropped: Dropped[] = [];

  const koInput = parseKoInput(readFileSync(KO_INPUT, 'utf8'));
  const koPicked: Artist[] = [];
  for (const line of koInput) {
    if (line.mbid) {
      koPicked.push({ mbid: line.mbid, name: line.names[0] ?? line.mbid });
      continue;
    }
    const r = pickKoreanArtist(await get(artistSearchUrl(line.names)), line.names);
    if (r.ok) koPicked.push({ mbid: r.mbid, name: r.name });
    else dropped.push({ name: line.names.join(' | '), group: 'ko', reason: r.reason });
    console.log(
      `ko ${koPicked.length}/${koInput.length} ${line.names[0]} ${r.ok ? 'ok' : r.reason}`,
    );
  }
  const ko = await resolveArtists(get, koPicked);

  const koIds = new Set(ko.resolved.map((a) => a.mbid));
  const top = parseSitewideArtists(await get(sitewideUrl(SITEWIDE_COUNT)));
  const global = await selectGlobalCandidates(get, top, koIds, GLOBAL_TARGET, 25, console.log);

  const built = buildList({
    ko: ko.resolved,
    global: global.candidates,
    globalTarget: GLOBAL_TARGET,
  });
  const file = {
    _note:
      '처음 아티스트 목록(SPEC 4.4a, D-058). tools/build-starter-artists.ts가 만든다. 이름·ID는 MusicBrainz(CC0), 해외 순서는 ListenBrainz 전체 인기 순위(CC0). YouTube 데이터 없음.',
    generatedAt: new Date().toISOString().slice(0, 10),
    artists: built.artists,
  };
  writeFileSync(OUTPUT, JSON.stringify(file, null, 2) + '\n');
  const all = [...dropped, ...built.dropped];
  const count = (g: Group) => built.artists.filter((a) => a.group === g).length;
  console.log(`\n저장: 한국 ${count('ko')}명, 해외 ${count('global')}명 → ${OUTPUT}`);
  console.log(
    `요청: 새로 받음 ${stats.fetched}번, 저장된 응답 씀 ${stats.cached}번 (--fresh로 모두 새로)`,
  );
  for (const r of [...ko.renamed, ...global.renamed])
    console.log(`  합쳐진 ID: ${r.name} ${r.from} → ${r.to}`);
  console.log(`뺀 이름 ${all.length}개:`);
  for (const d of all) console.log(`  [${d.group}] ${d.name}: ${d.reason}`);
}

// 직접 실행할 때만 요청한다(테스트에서 import할 때는 요청하지 않음).
if (process.argv[1] && import.meta.filename === process.argv[1]) await main();
