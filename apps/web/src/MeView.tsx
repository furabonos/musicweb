import { useEffect, useState } from 'react';
import { ApiError, type MusicwebApi, type MyAccount } from './api';
import { useI18n } from './i18n';

/**
 * 내 정보 `/me` (SPEC 4.7, T24): 오늘 남은 만들기 횟수·초기화 시각, 내 재생목록, 계정과 데이터 삭제.
 * 검색 문장은 서버가 주지 않는다.
 */
export function MeView({
  api,
  signedIn,
  onDeleted,
}: {
  api: MusicwebApi;
  signedIn: boolean;
  onDeleted: () => void;
}) {
  const { t, locale } = useI18n();
  const [state, setState] = useState<
    { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; me: MyAccount }
  >({ kind: 'loading' });
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // pending: 서버가 지우다 멈춤(밤 정리가 7일 안에 마저 지움) / retry: 아무것도 지우지 못함(다시 누르기)
  const [deleteError, setDeleteError] = useState<'pending' | 'retry' | null>(null);

  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    api
      .me()
      .then((me) => live && setState({ kind: 'ready', me }))
      .catch(() => live && setState({ kind: 'error' }));
    return () => {
      live = false;
    };
  }, [api, signedIn]);

  if (!signedIn) {
    return (
      <section className="wrap results">
        <div className="notice notice-info" role="status">
          {t('me.signIn')}
        </div>
      </section>
    );
  }
  if (state.kind !== 'ready') {
    return (
      <section className="wrap results">
        <div
          className={`notice ${state.kind === 'error' ? 'notice-error' : 'notice-info'}`}
          role={state.kind === 'error' ? 'alert' : 'status'}
        >
          {t(state.kind === 'error' ? 'me.loadError' : 'me.loading')}
        </div>
      </section>
    );
  }

  const { me } = state;
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );
  const left = Math.max(0, me.usage.playlists.limit - me.usage.playlists.used);

  async function remove() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteAccount();
      onDeleted();
    } catch (err) {
      setDeleteError(
        err instanceof ApiError && err.details.reason === 'deletePending' ? 'pending' : 'retry',
      );
      setDeleting(false);
    }
  }

  return (
    <section className="wrap results">
      <div className="card-head">
        <h2>{t('me.title')}</h2>
      </div>

      <div className="card status-card">
        <h3>{t('me.today')}</h3>
        <p className="status-intro" data-testid="me-left">
          {t('limits.left', {
            left: String(left),
            limit: String(me.usage.playlists.limit),
            time: time(me.resetAt),
          })}
        </p>
      </div>

      <div className="card status-card">
        <h3>{t('me.playlists')}</h3>
        {me.playlists.length === 0 ? (
          <p className="status-empty">{t('me.none')}</p>
        ) : (
          <ul className="me-playlists">
            {me.playlists.map((p) => (
              <li key={p.id}>
                {p.state === 'saved' ? (
                  <a href={`/p/${p.id}`}>{p.title || t('me.videoSet')}</a>
                ) : (
                  <span>{p.title || t('me.videoSet')}</span>
                )}
                <span className="me-meta">
                  {t('me.songs', { n: String(p.songs) })} ·{' '}
                  {t(p.state === 'saved' ? 'me.saved' : 'me.draft')}
                  {p.createdAt ? ` · ${time(p.createdAt)}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card status-card">
        <h3>{t('me.delete')}</h3>
        <p className="status-intro">{t('me.deleteHelp')}</p>
        {deleteError && (
          <div className="notice notice-error" role="alert">
            {t(deleteError === 'pending' ? 'me.deleteError' : 'me.deleteRetry')}
          </div>
        )}
        {confirming ? (
          <div className="admin-row">
            <button
              type="button"
              className="btn-light"
              disabled={deleting}
              onClick={() => void remove()}
            >
              {deleting ? t('me.deleting') : t('me.deleteConfirm')}
            </button>
            <button
              type="button"
              className="btn-ghost"
              disabled={deleting}
              onClick={() => setConfirming(false)}
            >
              {t('me.cancel')}
            </button>
          </div>
        ) : (
          <button type="button" className="btn-ghost" onClick={() => setConfirming(true)}>
            {t('me.delete')}
          </button>
        )}
      </div>
    </section>
  );
}
