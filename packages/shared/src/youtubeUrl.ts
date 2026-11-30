/**
 * YouTube 주소에서 영상 ID만 뽑는다 (SPEC 4.4 "목록에 없는 곡", T36, D-041).
 * - 받는 모양: `youtube.com/watch?v=ID`(www·m·music 포함), `youtu.be/ID`, `youtube.com/shorts/ID`. 앞의 https:// 는 없어도 된다.
 * - 입력 전체가 주소 하나일 때만 주소로 본다(문장 속 주소는 보통 요청 문장으로 다룬다).
 * - 다른 사이트, 재생목록 주소(`/playlist?list=`), ID 모양이 아닌 값은 null.
 */
const ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);

export function videoIdFromUrl(input: string): string | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  let id: string | null = null;
  if (host === 'youtu.be') {
    id = url.pathname.split('/')[1] ?? null;
  } else if (HOSTS.has(host)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else {
      const m = /^\/shorts\/([^/]+)\/?$/.exec(url.pathname);
      id = m?.[1] ?? null;
    }
  }
  return id && ID.test(id) ? id : null;
}
