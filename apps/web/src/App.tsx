import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import {
  SUPPORTED_LOCALES,
  TERMS_VERSION,
  videoIdFromUrl,
  type Locale,
  type MusicService,
} from '@musicweb/shared';
import {
  ApiError,
  type CreateFailReason,
  type CreateResult,
  type LinkCheck,
  type MusicwebApi,
  type SignedInUser,
  type OpenLinkMode,
  type UnsupportedCode,
} from './api';
import { MESSAGES, useI18n, type MessageKey } from './i18n';
import { OpenInYouTube } from './OpenInYouTube';
import { Player, type PlayerHandle } from './player/Player';
import { SharedView } from './SharedView';
import { StatusView } from './StatusView';
import { Picker } from './Picker';
import { AdminView } from './AdminView';
import { MeView } from './MeView';
import { SongRow } from './SongRow';
import { LegalView } from './legal/LegalView';
import { LINKS } from './legal/content';
import { countVisit } from './visit';
import { LinkConfirm } from './LinkConfirm';
import { LowInfoNotice, SeedLabel } from './SeedLabel';
import { SeedSearch } from './SeedSearch';

/** 검색창 글자 수 상한. 서버(parseRequest)와 같게 코드 포인트로 센다. */
export const MAX_REQUEST_CHARS = 200;
/** 주소로 넣은 곡으로 만들 때의 곡 수(곡 고르기 기본값과 같음, T36) */
const LINK_COUNT = 10;
export const countChars = (s: string) => [...s.trim()].length;

const LOCALE_NAMES: Record<Locale, string> = { en: 'EN', ko: '한국어' };

type Success = Extract<CreateResult, { ok: true }>;
type Message = { key: MessageKey; vars?: Record<string, string> };

const UNSUPPORTED_MESSAGE: Record<UnsupportedCode, MessageKey> = {
  year: 'unsupported.year',
  mood: 'unsupported.mood',
  exclude_artist: 'unsupported.exclude_artist',
  genre: 'unsupported.genre',
  other: 'unsupported.other',
};

const FAIL_MESSAGE: Record<CreateFailReason, MessageKey> = {
  no_seed: 'errors.no_seed',
  seed_not_found: 'errors.seed_not_found',
  empty: 'errors.parse',
  too_long: 'errors.parse',
  no_output: 'errors.parse',
  schema_invalid: 'errors.parse',
  not_understood: 'errors.not_understood',
};

/** 이 실패에는 "YouTube에서 찾아보기"를 붙인다 */
const SEARCHABLE_FAIL = new Set<CreateFailReason>(['seed_not_found', 'not_understood', 'no_seed']);

function errorMessage(err: unknown, locale: Locale): Message {
  if (!(err instanceof ApiError)) return { key: 'errors.generic' };
  const reason = err.details.reason;
  if (err.code === 'unauthenticated') return { key: 'errors.signIn' };
  if (reason === 'notAdmin') return { key: 'errors.notAdmin' };
  if (reason === 'killSwitch') return { key: 'errors.killSwitch' };
  if (reason === 'limit') {
    const at = err.details.resetAt ? new Date(err.details.resetAt) : null;
    const time = at
      ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at)
      : '';
    return {
      key:
        err.details.scope !== 'user'
          ? 'errors.serviceLimit'
          : err.details.counter === 'links'
            ? 'errors.linkLimit'
            : 'errors.userLimit',
      vars: { time },
    };
  }
  if (reason === 'tooFast') return { key: 'errors.tooFast' };
  if (reason === 'linkExpired') return { key: 'link.expired' };
  if (reason === 'notMusic') return { key: 'link.notMusic' };
  // 확인 창은 닫지 않는다(이름을 고쳐 다시 찾게)
  if (reason === 'notFound') return { key: 'link.notFound' };
  if (reason === 'sourceDown') return { key: 'link.sourceDown' };
  if (reason === 'consentRequired') return { key: 'errors.consent' };
  if (reason === 'noSpare') return { key: 'errors.noSpare' };
  if (reason === 'blocked') return { key: 'errors.blocked' };
  if (reason === 'seedSongNotFound') return { key: 'errors.seedSongNotFound' };
  if (reason === 'savingMode') return { key: 'explain.off' };
  if (reason === 'noAi') return { key: 'explain.noAi' };
  if (reason === 'explainFailed') return { key: 'explain.failed' };
  if (reason === 'lowInfoSeed') return { key: 'explain.lowInfo' };
  if (reason === 'lastSong') return { key: 'errors.lastSong' };
  if (reason === 'alreadySaved') return { key: 'errors.alreadySaved' };
  return { key: 'errors.generic' };
}

/** `/p/{id}` 공유 주소면 그 id */
export function sharedId(path: string): string | null {
  return /^\/p\/([A-Za-z0-9]{1,64})\/?$/.exec(path)?.[1] ?? null;
}

export function App({
  api,
  music,
  path: initialPath = window.location.pathname,
}: {
  api: MusicwebApi;
  music: MusicService<HTMLElement>;
  path?: string;
}) {
  // 위 메뉴는 새로고침 없이 화면만 바꾼다. 전체를 다시 불러오면 로그인 버튼이 잠깐
  // "로그인"으로 돌아갔다 바뀌며 메뉴가 흔들려 보였다.
  const [path, setPath] = useState(initialPath);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  function go(e: MouseEvent<HTMLAnchorElement>, to: string) {
    // 새 탭 열기(Cmd·Ctrl·Shift·가운데 버튼)는 브라우저에 맡긴다
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (to !== path) window.history.pushState(null, '', to);
    setPath(to);
    window.scrollTo?.(0, 0);
  }
  const shareId = sharedId(path);
  const isStatus = /^\/status\/?$/.test(path);
  const isAdmin = /^\/admin\/?$/.test(path);
  const isMe = /^\/me\/?$/.test(path);
  const legal = /^\/privacy\/?$/.test(path)
    ? 'privacy'
    : /^\/terms\/?$/.test(path)
      ? 'terms'
      : null;
  const { locale, setLocale, t } = useI18n();
  const [user, setUser] = useState<SignedInUser | null>(null);
  // 로그인 상태를 처음 받기 전에는 버튼 자리만 둔다("로그인"이 잠깐 보였다 바뀌지 않게)
  const [authKnown, setAuthKnown] = useState(false);
  const [text, setText] = useState('');
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState<Success | null>(null);
  const [fail, setFail] = useState<CreateFailReason | null>(null);
  // 곡을 못 찾았을 때 해석한 이름: "YouTube에서 찾아보기"(T37)에 쓴다
  const [failSeed, setFailSeed] = useState<{ artist: string; title: string } | null>(null);
  const [error, setError] = useState<Message | null>(null);
  const [busyRow, setBusyRow] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(-1);
  const player = useRef<PlayerHandle>(null);
  const resultsRef = useRef<HTMLElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  // 자세한 이유(T34): 지금 결과의 곡 ID → AI 이유
  const [details, setDetails] = useState<{ id: string; reasons: Record<string, string> } | null>(
    null,
  );
  const [explaining, setExplaining] = useState(false);
  const [explainStatus, setExplainStatus] = useState<'explain.loading' | 'explain.done' | null>(
    null,
  );
  // 새 재생목록이 나오면 결과로 화면을 내린다(곡 고르기·검색창 아래에 있어 안 보일 수 있다).
  // 플레이어는 절반 이상 보일 때만 다음 곡을 자동 재생하므로(youtube-policy) 보이게 두는 것이 중요하다.
  const resultId = result?.id;
  useEffect(() => {
    if (!resultId) return;
    resultsRef.current?.scrollIntoView?.({ block: 'start' });
    // 키보드·화면 읽기 사용자도 결과로 옮긴다
    resultsRef.current
      ?.querySelector<HTMLElement>('#results-title')
      ?.focus({ preventScroll: true });
  }, [resultId]);

  // 오류 안내(로그인하세요 등)는 검색창 아래에 나온다. 위쪽 곡 고르기에서 누르면 화면 밖에 있을 수 있어
  // 안내가 화면 가운데쯤 보이도록 옮긴다(가장자리에 붙으면 잘 안 보임). 같은 안내가 다시 떠도 새 객체라 다시 옮긴다.
  useEffect(() => {
    if (!error && !fail) return;
    noticeRef.current?.scrollIntoView?.({ block: 'center' });
  }, [error, fail]);

  const [openLink, setOpenLink] = useState<OpenLinkMode>('direct');
  /** AI 없이 동작 중: 절약 모드(오늘) 또는 AI 키 없음 */
  const [aiOff, setAiOff] = useState<'saving' | 'noAi' | null>(null);

  useEffect(
    () =>
      api.onUser((u) => {
        setUser(u);
        setAuthKnown(true);
      }),
    [api],
  );
  // 방문 세기(관리자 통계, T48): 앱을 열 때 한 번. 화면을 옮겨 다녀도 다시 부르지 않는다
  useEffect(() => {
    void countVisit(api);
  }, [api]);
  useEffect(() => {
    // 공유 화면은 playlists-get 응답에 방식이 같이 온다
    if (shareId || isStatus || isAdmin || isMe || legal) return;
    let live = true;
    // 설정을 못 읽으면 기본(direct)으로 둔다. 링크가 깨졌을 때만 fallback이 저장된다.
    api
      .siteConfig()
      .then((c) => {
        if (!live) return;
        setOpenLink(c.openLink);
        setAiOff(c.savingMode ? 'saving' : c.noAi ? 'noAi' : null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api, shareId, isStatus, isAdmin, isMe, legal]);

  // 오늘 남은 만들기 횟수(T24)와 약관 동의 여부(T25). 로그인하면 읽고, 첫 화면으로 올 때·만들 때마다 다시 읽는다
  // 계정이 바뀐 뒤 늦게 온 이전 계정의 응답은 버린다(uid로 확인)
  const [left, setLeft] = useState<{
    uid: string;
    left: number;
    limit: number;
    resetAt: string;
    consented: boolean;
  } | null>(null);
  const uid = user?.uid ?? null;
  const loadLeft = useCallback(() => {
    if (!uid) return;
    api
      .me()
      .then((m) =>
        setLeft({
          uid,
          left: Math.max(0, m.usage.playlists.limit - m.usage.playlists.used),
          limit: m.usage.playlists.limit,
          resetAt: m.resetAt,
          consented: m.consented,
        }),
      )
      .catch(() => setLeft(null));
  }, [api, uid]);
  const onHome = !shareId && !isStatus && !isAdmin && !isMe && !legal;
  useEffect(() => {
    // 동의 안내는 모든 화면 위에 나오므로 어느 화면에서든 읽는다
    if (user) loadLeft();
  }, [user, onHome, loadLeft]);
  const mine = user && left?.uid === user.uid ? left : null;
  const needsConsent = mine !== null && !mine.consented;

  // 동의 전에 만들려고 하면 위쪽 동의 안내로 옮기고 "동의합니다"에 포커스를 둔다.
  // 아래 오류 안내로 옮기면 동의 안내가 화면 밖에 남아 무엇을 해야 하는지 안 보이기 때문이다
  const consentRef = useRef<HTMLElement>(null);
  const agreeRef = useRef<HTMLButtonElement>(null);
  const [consentNudge, setConsentNudge] = useState(0);
  const nudgeConsent = () => setConsentNudge((n) => n + 1);
  useEffect(() => {
    if (!consentNudge) return;
    consentRef.current?.scrollIntoView?.({ block: 'center' });
    agreeRef.current?.focus({ preventScroll: true });
  }, [consentNudge, needsConsent]);

  // 약관 동의(T25): 로그인했는데 지금 판에 동의하지 않았으면 위쪽에 안내를 띄운다
  const [agreeing, setAgreeing] = useState(false);
  // retry: 다시 누르기 / reload: 서버의 약관 판이 이 화면보다 새것(새로 불러야 새 약관이 보임)
  const [agreeFailed, setAgreeFailed] = useState<'retry' | 'reload' | null>(null);
  async function agree() {
    setAgreeing(true);
    setAgreeFailed(null);
    try {
      await api.consent(TERMS_VERSION);
      setError(null);
      loadLeft();
    } catch (err) {
      setAgreeFailed(
        err instanceof ApiError && err.details.reason === 'termsChanged' ? 'reload' : 'retry',
      );
    } finally {
      setAgreeing(false);
    }
  }

  const used = countChars(text);
  const over = used > MAX_REQUEST_CHARS;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (creating || over || used === 0) return;
    // YouTube 주소 하나만 넣었으면 그 영상의 곡을 기준 곡으로(T36)
    const videoId = videoIdFromUrl(text);
    if (videoId) await checkLink(videoId);
    else await run(() => api.create(text, locale), text);
  }

  // YouTube 주소로 기준 곡 넣기(T36): 확인 창(이름 두 칸)과 결과 안내
  const [linkCheck, setLinkCheck] = useState<Extract<LinkCheck, { status: 'confirm' }> | null>(
    null,
  );
  const [linkNote, setLinkNote] = useState<'link.notMusic' | null>(null);
  const fromSong = (songId: string) =>
    run(() =>
      api.createFromSong(
        {
          seedSongId: songId,
          count: LINK_COUNT,
          include: { live: false, cover: false, remix: false },
        },
        locale,
      ),
    );
  const titleOnly = fail === 'not_understood' && !!failSeed && !failSeed.artist;
  /** 이름 검색(T37) 버튼: 실패 안내를 지우지 않고 로그인·동의만 확인한다 */
  function searchAllowed() {
    if (!user) setError({ key: 'errors.signIn' });
    else if (needsConsent) nudgeConsent();
    return !!user && !needsConsent;
  }
  /** 로그인·동의 확인은 만들기와 같다. 통과하면 true */
  function linkAllowed() {
    setError(null);
    setFail(null);
    setLinkNote(null);
    if (!user) setError({ key: 'errors.signIn' });
    else if (needsConsent) nudgeConsent();
    return !!user && !needsConsent;
  }
  async function checkLink(videoId: string) {
    if (!linkAllowed()) return;
    setLinkCheck(null);
    setCreating(true);
    let r: LinkCheck;
    try {
      r = await api.checkLink(videoId);
    } catch (err) {
      setError(errorMessage(err, locale));
      return;
    } finally {
      setCreating(false);
    }
    if (r.status === 'not_music') setLinkNote('link.notMusic');
    else if (r.status === 'confirm') setLinkCheck(r);
    // 정보가 적은 곡도 기준 곡으로 쓴다(T38: 같은 채널·같이 담긴 곡 등으로 고름)
    else await fromSong(r.songId);
  }
  async function confirmLink(names: { artist: string; title: string }) {
    if (!linkCheck || !linkAllowed()) return;
    setCreating(true);
    let r: { songId: string; lowInfo: boolean };
    try {
      r = await api.addFromLink({ videoId: linkCheck.videoId, ...names });
    } catch (err) {
      setError(errorMessage(err, locale));
      if (err instanceof ApiError && err.details.reason === 'linkExpired') setLinkCheck(null);
      return;
    } finally {
      setCreating(false);
    }
    setLinkCheck(null);
    await fromSong(r.songId);
  }

  /** 곡 고르기와 검색창이 같이 쓰는 만들기 흐름 */
  /** typed: 검색창에 친 글. 기준 곡을 못 읽거나 못 찾으면 그 글(곡 이름)로 YouTube 검색을 권한다(D-068) */
  async function run(make: () => Promise<CreateResult>, typed?: string) {
    if (creating) return;
    setError(null);
    setFail(null);
    if (!user) {
      setError({ key: 'errors.signIn' });
      return;
    }
    if (needsConsent) {
      nudgeConsent();
      return;
    }
    setCreating(true);
    try {
      const r = await make();
      if (r.ok) {
        setResult(r);
        setPlaying(-1);
        setSavedId(null);
      } else {
        setFail(r.reason);
        const title = typed?.trim() ?? '';
        setFailSeed(
          r.seed ?? (title && SEARCHABLE_FAIL.has(r.reason) ? { artist: '', title } : null),
        );
      }
    } catch (err) {
      // 서버가 동의가 필요하다고 하면(약관 판이 바뀜 등) 위쪽 안내를 바로 띄우고 그리로 옮긴다. 아래 loadLeft가 다시 확인한다
      if (err instanceof ApiError && err.details.reason === 'consentRequired') {
        setLeft((l) => (l ? { ...l, consented: false } : l));
        nudgeConsent();
      } else setError(errorMessage(err, locale));
    } finally {
      setCreating(false);
      loadLeft();
    }
  }

  async function edit(action: 'remove' | 'replace', position: number) {
    if (!result) return;
    setError(null);
    setBusyRow(position);
    try {
      const { items } = await api.update(result.id, action, position);
      setResult({ ...result, items });
    } catch (err) {
      setError(errorMessage(err, locale));
    } finally {
      setBusyRow(null);
    }
  }

  // 바꾸기로 이유 없는 곡이 생기면 다시 누를 수 있다(저장된 이유는 서버가 다시 쓰므로 새 곡 몫만 AI에 간다)
  const explainDone =
    !!result && details?.id === result.id && result.items.every((i) => i.songId in details.reasons);
  // 정보가 적은 기준 곡은 AI에 줄 기준 곡 이름이 없어 자세한 이유를 쓰지 않는다(T38)
  const lowInfoSeed = !!result?.seed.lowInfo;
  const explainBlocked = explaining || aiOff !== null || explainDone || lowInfoSeed;

  async function explain() {
    if (!result || explainBlocked) return;
    setError(null);
    setExplaining(true);
    setExplainStatus('explain.loading');
    try {
      const reasons = await api.explain(result.id);
      setDetails((d) => ({
        id: result.id,
        reasons: { ...(d?.id === result.id ? d.reasons : {}), ...reasons },
      }));
      setExplainStatus('explain.done');
    } catch (err) {
      setExplainStatus(null);
      if (err instanceof ApiError && err.details.reason === 'savingMode') setAiOff('saving');
      else if (err instanceof ApiError && err.details.reason === 'noAi') setAiOff('noAi');
      else setError(errorMessage(err, locale));
    } finally {
      setExplaining(false);
    }
  }

  async function save() {
    if (!result) return;
    setError(null);
    setSaving(true);
    try {
      const r = await api.save(result.id);
      setSavedId(r.id);
    } catch (err) {
      setError(errorMessage(err, locale));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <header className="wrap topbar">
        <a className="brand" href="/" onClick={(e) => go(e, '/')}>
          <span className="brand-dot" aria-hidden="true" />
          <span className="brand-name">Tunetrail</span>
          <span className="brand-onair">{t('brand.onAir')}</span>
        </a>
        <nav className="nav">
          <a href="/status" onClick={(e) => go(e, '/status')}>
            {t('nav.status')}
          </a>
          {user && (
            <a href="/me" onClick={(e) => go(e, '/me')}>
              {t('nav.me')}
            </a>
          )}
          {/* 관리자에게만(서버가 붙인 관리자 표시, T49). 관리자 화면처럼 한국어 고정(D-061). 권한은 서버가 확인한다 */}
          {user?.admin && (
            <a href="/admin" lang="ko" className="nav-admin" onClick={(e) => go(e, '/admin')}>
              {MESSAGES.ko['nav.admin']}
            </a>
          )}
        </nav>
        <div className="lang" role="group" aria-label={t('lang.label')}>
          {SUPPORTED_LOCALES.map((l) => (
            <button
              key={l}
              type="button"
              lang={l}
              aria-pressed={locale === l}
              onClick={() => setLocale(l)}
            >
              {LOCALE_NAMES[l]}
            </button>
          ))}
        </div>
        {!authKnown ? (
          <span className="auth-pending" aria-hidden="true" />
        ) : user ? (
          <button type="button" className="btn-ghost" onClick={() => void api.signOut()}>
            {t('auth.signOut')}
          </button>
        ) : (
          <button type="button" className="btn-ghost" onClick={() => void api.signIn()}>
            {t('auth.signIn')}
          </button>
        )}
      </header>

      {needsConsent && (
        <section
          className="wrap consent"
          aria-labelledby="consent-title"
          data-testid="consent"
          ref={consentRef}
        >
          <div className="notice notice-info">
            <strong id="consent-title">{t('consent.title')}</strong>
            <p>{t('consent.body')}</p>
            <p className="consent-links">
              <a href="/terms" onClick={(e) => go(e, '/terms')}>
                {t('footer.terms')}
              </a>
              <a href="/privacy" onClick={(e) => go(e, '/privacy')}>
                {t('footer.privacy')}
              </a>
              <a href={LINKS.youtubeTerms} target="_blank" rel="noopener">
                {t('consent.youtube')}
              </a>
            </p>
            <div className="consent-actions">
              <button
                type="button"
                className="btn-accent"
                data-testid="consent-agree"
                ref={agreeRef}
                disabled={agreeing}
                onClick={() => void agree()}
              >
                {agreeing ? t('consent.saving') : t('consent.agree')}
              </button>
              <button type="button" className="btn-ghost" onClick={() => void api.signOut()}>
                {t('auth.signOut')}
              </button>
            </div>
            {agreeFailed && (
              <p className="consent-error" role="alert">
                {t(agreeFailed === 'reload' ? 'consent.reload' : 'consent.failed')}
                {agreeFailed === 'reload' && (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => window.location.reload()}
                    >
                      {t('consent.reloadButton')}
                    </button>
                  </>
                )}
              </p>
            )}
          </div>
        </section>
      )}

      <main>
        {legal ? (
          <LegalView kind={legal} />
        ) : shareId ? (
          <SharedView api={api} music={music} id={shareId} />
        ) : isStatus ? (
          <StatusView api={api} />
        ) : isMe ? (
          <MeView
            key={user?.uid ?? 'signed-out'}
            api={api}
            signedIn={user !== null}
            onDeleted={() => {
              window.history.pushState(null, '', '/');
              setPath('/');
            }}
          />
        ) : isAdmin ? (
          // 계정이 바뀌면 화면 상태를 새로 시작한다(이전 관리자의 조회 결과가 남지 않게)
          <AdminView key={user?.uid ?? 'signed-out'} api={api} signedIn={user !== null} />
        ) : (
          <>
            <section className="wrap hero">
              <div className="kicker">{t('hero.kicker')}</div>
              <h1>{t('hero.title')}</h1>
              <p>{t('hero.subtitle')}</p>
              <Picker
                api={api}
                busy={creating}
                onPick={(input) => void run(() => api.createFromSong(input, locale))}
                renderNoMatch={(title) => (
                  <SeedSearch
                    key={title}
                    api={api}
                    names={{ artist: '', title }}
                    allowed={searchAllowed}
                    onKnown={(songId) => void fromSong(songId)}
                    onPick={(videoId) => void checkLink(videoId)}
                    onError={(err) => setError(errorMessage(err, locale))}
                  />
                )}
              />
              <p className="picker-or">{t('picker.orType')}</p>
              <form className="search" onSubmit={(e) => void submit(e)}>
                <label htmlFor="request" className="visually-hidden">
                  {t('search.label')}
                </label>
                <input
                  id="request"
                  type="text"
                  autoComplete="off"
                  placeholder={t('search.placeholder')}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  aria-describedby="request-hints"
                  aria-invalid={over}
                />
                <button
                  type="submit"
                  className="btn-accent"
                  disabled={creating || over || used === 0}
                >
                  {t('search.submit')}
                </button>
              </form>
              <div className="hints" id="request-hints">
                <span>{t('search.hints', { max: MAX_REQUEST_CHARS })}</span>
                <span className="counter" data-over={over}>
                  {t('search.counter', { used, max: MAX_REQUEST_CHARS })}
                </span>
              </div>
              {mine && (
                <div className="limits-left" data-testid="limits-left">
                  {t('limits.left', {
                    left: String(mine.left),
                    limit: String(mine.limit),
                    time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(
                      new Date(mine.resetAt),
                    ),
                  })}
                </div>
              )}
              {aiOff && (
                <div className="notice notice-warn" role="status" data-testid="saving-mode">
                  {t(aiOff === 'saving' ? 'savingMode.notice' : 'savingMode.noAi')}
                </div>
              )}
              {over && (
                <div className="notice notice-error" role="alert">
                  {t('search.tooLong', { max: MAX_REQUEST_CHARS })}
                </div>
              )}
              {creating && (
                <div className="notice notice-info" role="status">
                  <span className="spinner" aria-hidden="true" />
                  {t('progress.working')}
                </div>
              )}
              {linkCheck && (
                <LinkConfirm
                  key={linkCheck.videoId}
                  check={linkCheck}
                  busy={creating}
                  onConfirm={(names) => void confirmLink(names)}
                  onCancel={() => setLinkCheck(null)}
                />
              )}
              {linkNote && (
                <div className="notice notice-warn" role="status" data-testid="link-note">
                  {t(linkNote)}
                </div>
              )}
              {error && (
                <div className="notice notice-error" role="alert" ref={noticeRef}>
                  {t(error.key, error.vars)}
                </div>
              )}
              {titleOnly && failSeed && (
                // 간단 모드에서 곡 이름만 친 경우: 형식 안내 대신 바로 찾아보기(D-068)
                <div className="notice notice-info" role="status" ref={noticeRef}>
                  {t('seedSearch.byTitle', { title: failSeed.title })}
                  <SeedSearch
                    key={failSeed.title}
                    api={api}
                    names={failSeed}
                    allowed={searchAllowed}
                    onKnown={(songId) => void fromSong(songId)}
                    onPick={(videoId) => void checkLink(videoId)}
                    onError={(err) => setError(errorMessage(err, locale))}
                  />
                </div>
              )}
              {fail && !titleOnly && (
                <div className="notice notice-error" role="alert" ref={noticeRef}>
                  {t(FAIL_MESSAGE[fail])}
                  <ul>
                    <li>{t('errors.example1')}</li>
                    <li>{t('errors.example2')}</li>
                    <li>{t('errors.example3')}</li>
                  </ul>
                  {(fail === 'seed_not_found' || fail === 'no_seed') && failSeed && (
                    <SeedSearch
                      key={`${failSeed.artist}|${failSeed.title}`}
                      api={api}
                      names={failSeed}
                      allowed={searchAllowed}
                      onKnown={(songId) => void fromSong(songId)}
                      onPick={(videoId) => void checkLink(videoId)}
                      onError={(err) => setError(errorMessage(err, locale))}
                    />
                  )}
                </div>
              )}
            </section>

            {result && (
              <section className="wrap results" aria-labelledby="results-title" ref={resultsRef}>
                <div className="card">
                  <div className="card-head">
                    <h2 id="results-title" tabIndex={-1}>
                      {t('results.title')}
                    </h2>
                    <SeedLabel seed={result.seed} />
                  </div>
                  <LowInfoNotice seed={result.seed} />
                  {result.unsupported.length > 0 && (
                    <div className="notice notice-warn" role="note">
                      {t('unsupported.title')}{' '}
                      {result.unsupported.map((c) => t(UNSUPPORTED_MESSAGE[c])).join(', ')}
                    </div>
                  )}
                  {result.shortfall && (
                    <div className="notice notice-warn" role="note">
                      {t('results.shortfall', {
                        got: String(result.shortfall.got),
                        requested: String(result.shortfall.requested),
                      })}
                    </div>
                  )}
                  <div className="card-body">
                    <Player
                      key={result.id}
                      ref={player}
                      items={result.items}
                      service={music}
                      onIndex={setPlaying}
                      onEmbedBlocked={(code) => void api.reportEmbedBlocked(code).catch(() => {})}
                    />
                    <ol className="songs" aria-busy={explaining}>
                      {result.items.map((item, i) => (
                        <SongRow
                          key={`${item.songId}-${i}`}
                          item={item}
                          n={i + 1}
                          playing={i === playing}
                          disabled={busyRow !== null || savedId !== null}
                          onPlay={() => player.current?.playAt(i)}
                          onRemove={() => void edit('remove', i)}
                          onReplace={() => void edit('replace', i)}
                          detail={
                            details?.id === result.id ? details.reasons[item.songId] : undefined
                          }
                        />
                      ))}
                    </ol>
                  </div>
                  <div className="card-foot">
                    {savedId ? (
                      <p className="share" role="status">
                        {t('results.saved')}{' '}
                        <a href={`/p/${savedId}`}>{`${window.location.origin}/p/${savedId}`}</a>
                      </p>
                    ) : (
                      <button
                        type="button"
                        className="btn-light"
                        disabled={saving || busyRow !== null}
                        onClick={() => void save()}
                      >
                        {saving ? t('results.saving') : t('results.save')}
                      </button>
                    )}
                    {/* 누르는 동안·끝난 뒤에도 포커스가 남도록 disabled 대신 aria-disabled */}
                    <button
                      type="button"
                      className="btn-ghost"
                      aria-disabled={explainBlocked}
                      aria-describedby={aiOff || lowInfoSeed ? 'explain-off' : undefined}
                      onClick={() => void explain()}
                    >
                      {explaining ? t('explain.loading') : t('explain.button')}
                    </button>
                    {(aiOff || lowInfoSeed) && (
                      <span id="explain-off" className="source-note">
                        {t(
                          lowInfoSeed
                            ? 'explain.lowInfo'
                            : aiOff === 'saving'
                              ? 'explain.off'
                              : 'explain.noAi',
                        )}
                      </span>
                    )}
                    <span className="sr-only" role="status">
                      {explainStatus ? t(explainStatus) : ''}
                    </span>
                    <span className="source-note">{t('results.sourceNote')}</span>
                  </div>
                  <OpenInYouTube items={result.items} mode={openLink} />
                </div>
              </section>
            )}
          </>
        )}
      </main>

      <footer className="footer">
        <div className="wrap">
          {/* 음악 데이터 출처 표시와 링크 (스킬 music-data-terms) */}
          <span className="footer-data">
            {t('footer.data')}{' '}
            {(
              [
                ['MusicBrainz', LINKS.musicbrainz],
                ['ListenBrainz', LINKS.listenbrainz],
                ['Wikidata', LINKS.wikidata],
                ['Last.fm', LINKS.lastfm],
              ] as const
            ).map(([name, href], i) => (
              <span key={name}>
                {i > 0 && ' · '}
                <a href={href} target="_blank" rel="noopener">
                  {name}
                </a>
              </span>
            ))}{' '}
            {t('footer.dataNote')}
          </span>
          <a href="/privacy" onClick={(e) => go(e, '/privacy')}>
            {t('footer.privacy')}
          </a>
          <a href="/terms" onClick={(e) => go(e, '/terms')}>
            {t('footer.terms')}
          </a>
          <a href="/status" onClick={(e) => go(e, '/status')}>
            {t('footer.status')}
          </a>
        </div>
      </footer>
    </>
  );
}
