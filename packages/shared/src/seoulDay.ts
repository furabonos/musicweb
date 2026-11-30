/**
 * 한국 시간 날짜 "YYYY-MM-DD" (관리자 통계, SPEC 4.11a, T48, D-061).
 * 서버(통계 문서 이름)와 화면(이미 센 날인지)이 같은 함수를 쓴다.
 */
const seoul = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function seoulDay(now: Date): string {
  return seoul.format(now);
}
