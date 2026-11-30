import { useState, type FormEvent } from 'react';
import type { LinkCheck } from './api';
import { useI18n } from './i18n';

/**
 * YouTube 주소로 기준 곡 넣기의 확인 창 (SPEC 4.4, T36). 영상 제목에서 미리 채운 아티스트·곡 이름을 사용자가 고친다.
 * 영상 제목·채널은 YouTube에서 온 것임을 밝힌다(곡 정보가 아님).
 */
export function LinkConfirm({
  check,
  busy,
  onConfirm,
  onCancel,
}: {
  check: Extract<LinkCheck, { status: 'confirm' }>;
  busy: boolean;
  onConfirm(names: { artist: string; title: string }): void;
  onCancel(): void;
}) {
  const { t } = useI18n();
  const [artist, setArtist] = useState(check.artist);
  const [title, setTitle] = useState(check.title);
  const ready = artist.trim().length > 0 && title.trim().length > 0;
  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready && !busy) onConfirm({ artist: artist.trim(), title: title.trim() });
  }
  return (
    <form
      className="card link-confirm"
      aria-labelledby="link-confirm-title"
      onSubmit={submit}
      data-testid="link-confirm"
    >
      <h2 id="link-confirm-title">{t('link.title')}</h2>
      {/* 첫 화면 위쪽(.hero)의 p 스타일이 글을 키우므로 div를 쓴다 */}
      <div className="link-video">
        <span className="link-source">{t('link.fromYouTube')}</span> {check.ytTitle}
        {check.channelTitle ? ` · ${check.channelTitle}` : ''}
      </div>
      <div className="link-help">{t('link.help')}</div>
      <div className="link-fields">
        <label>
          {t('link.artist')}
          <input
            value={artist}
            maxLength={200}
            onChange={(e) => setArtist(e.target.value)}
            autoComplete="off"
          />
        </label>
        <label>
          {t('link.song')}
          <input
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            autoComplete="off"
          />
        </label>
      </div>
      <div className="link-actions">
        <button type="submit" className="btn-accent" disabled={!ready || busy}>
          {t('link.confirm')}
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel} disabled={busy}>
          {t('link.cancel')}
        </button>
      </div>
    </form>
  );
}
