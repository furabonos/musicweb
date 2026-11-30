import type { SeedView } from './api';
import { useI18n } from './i18n';

/**
 * 결과·공유 화면 위쪽의 기준 곡 (SPEC 4.4, T38).
 * 정보가 적은 곡이면 음악 정보가 없으므로 영상 제목·채널을 YouTube 출처와 함께 보여 주고, 정확도가 낮을 수 있다고 알린다.
 */
export function SeedLabel({ seed }: { seed: SeedView }) {
  const { t } = useI18n();
  if (!seed.lowInfo)
    return (
      <span className="based-on">
        {t('results.basedOn', { title: seed.title, artist: seed.artist })}
      </span>
    );
  const { videoTitle, channelTitle } = seed.lowInfo;
  return (
    <span className="based-on">
      {!videoTitle
        ? t('results.basedOnGone')
        : channelTitle
          ? t('results.basedOnVideo', { title: videoTitle, channel: channelTitle })
          : t('results.basedOnVideoOnly', { title: videoTitle })}{' '}
      <span className="source-note">{t('results.fromYouTube')}</span>
    </span>
  );
}

/** 정보가 적은 기준 곡일 때 결과 위에 두는 안내 */
export function LowInfoNotice({ seed }: { seed: SeedView }) {
  const { t } = useI18n();
  if (!seed.lowInfo) return null;
  return (
    <div className="notice notice-warn" role="note">
      {t('results.lowInfo')}
    </div>
  );
}
