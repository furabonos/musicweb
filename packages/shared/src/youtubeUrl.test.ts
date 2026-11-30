import { describe, expect, it } from 'vitest';
import { videoIdFromUrl } from './youtubeUrl.js';

/** YouTube 주소 → 영상 ID (T36) */
describe('videoIdFromUrl', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL123', 'dQw4w9WgXcQ'],
    ['http://m.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=abc', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=xyz', 'dQw4w9WgXcQ'],
    ['youtu.be/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['www.youtube.com/watch?v=a_b-c_d-e_f', 'a_b-c_d-e_f'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['  https://youtu.be/dQw4w9WgXcQ  ', 'dQw4w9WgXcQ'],
  ])('%s → %s', (url, id) => {
    expect(videoIdFromUrl(url)).toBe(id);
  });

  it.each([
    'https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG',
    'https://www.youtube.com/@CentralCee',
    'https://vimeo.com/123456789',
    'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ',
    'https://evil.example/?u=youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ<script>',
    'javascript:alert(1)',
    'https://user:pw@www.youtube.com/watch?v=dQw4w9WgXcQ',
    'songs like https://youtu.be/dQw4w9WgXcQ',
    '10 songs like Doja by Central Cee',
    '',
  ])('주소로 보지 않음: %s', (input) => {
    expect(videoIdFromUrl(input)).toBeNull();
  });
});
