import { useState } from 'react';
import type { MusicwebApi, SeedSearchResult } from './api';
import { useI18n, type MessageKey } from './i18n';

/**
 * 이름으로 YouTube에서 기준 곡 찾기 (SPEC 4.4 "이름 검색", T37).
 * 만들기가 "곡을 못 찾음"으로 끝났을 때 실패 안내 안에 둔다. 누를 때만 검색한다(하루 검색 한도를 쓰므로).
 * - 곡 목록에 있으면 그 곡으로 바로 만든다(onKnown).
 * - 결과(최대 5개)는 영상 제목·채널을 YouTube 출처와 함께 보여 주고, 고르면 주소로 넣기의 확인 창으로 간다(onPick).
 * - 몫·한도를 다 썼거나 결과가 없으면 주소를 붙여 넣으라고 안내한다.
 */
export function SeedSearch(props: {
  api: MusicwebApi;
  names: { artist: string; title: string };
  /** 로그인·동의 확인(안 되면 안내를 띄우고 false) */
  allowed: () => boolean;
  onKnown: (songId: string) => void;
  onPick: (videoId: string) => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<SeedSearchResult | null>(null);

  async function search() {
    if (busy || !props.allowed()) return;
    setBusy(true);
    try {
      const r = await props.api.searchSeed(props.names);
      if (r.status === 'known') props.onKnown(r.songId);
      else setFound(r);
    } catch (err) {
      props.onError(err);
    } finally {
      setBusy(false);
    }
  }

  const note: MessageKey | null =
    found?.status === 'paste_link'
      ? 'seedSearch.pasteLink'
      : found?.status === 'none'
        ? 'seedSearch.none'
        : null;
  return (
    <div className="seed-search" data-testid="seed-search">
      {found?.status !== 'results' && !note && (
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => void search()}>
          {busy ? t('seedSearch.searching') : t('seedSearch.button')}
        </button>
      )}
      {note && <div role="status">{t(note)}</div>}
      {found?.status === 'results' && (
        <>
          <div className="seed-search-pick">{t('seedSearch.pick')}</div>
          <ul className="seed-search-results">
            {found.items.map((v) => (
              <li key={v.videoId}>
                <button type="button" className="btn-ghost" onClick={() => props.onPick(v.videoId)}>
                  {v.ytTitle}
                  <span className="source-note"> · {v.channelTitle}</span>
                </button>
              </li>
            ))}
          </ul>
          <span className="source-note">{t('seedSearch.fromYouTube')}</span>
        </>
      )}
    </div>
  );
}
