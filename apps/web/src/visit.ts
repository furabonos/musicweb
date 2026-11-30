import { seoulDay } from '@musicweb/shared';
import type { MusicwebApi } from './api';

/**
 * 방문 세기 (관리자 통계, SPEC 4.11a, T48, D-061).
 * - 브라우저에는 서버가 마지막으로 센 날짜(한국 시간)만 둔다. 식별번호는 만들지도 보내지도 않는다.
 * - 저장된 날짜가 브라우저 시계로 본 오늘(한국 시간)과 같으면 서버를 부르지 않는다. 날을 정하는 것은 서버다.
 * - 세기는 사이트 기능이 아니므로 실패해도 화면에 아무것도 띄우지 않는다(다음에 열 때 다시 센다).
 */
export const VISIT_STORAGE_KEY = 'tunetrail.visitDay';

function read(): string | null {
  try {
    return localStorage.getItem(VISIT_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** 세는 중인 요청. 화면이 effect를 두 번 돌려도(React 개발 모드 등) 한 번만 부른다 */
let pending: Promise<void> | null = null;

export function countVisit(api: Pick<MusicwebApi, 'visit'>, now = new Date()): Promise<void> {
  const last = read();
  if (last === seoulDay(now)) return Promise.resolve();
  pending ??= api
    .visit(last)
    .then(({ day }) => localStorage.setItem(VISIT_STORAGE_KEY, day))
    .catch(() => {
      // 못 세면 다음 방문에 센다
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}
