import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LOCALES, TERMS_VERSION, type Locale } from '@musicweb/shared';
import { docText, LEGAL, LINKS, splitLinks, type LegalKind } from './content';

/**
 * 약관 필수 항목 (SPEC 4.12, T25, 스킬 youtube-policy "약관 문구에 반드시 들어가는 것", music-data-terms 출처 표시).
 * 언어마다 같은 항목이 다 들어 있어야 한다. 항목을 빼거나 한 언어만 고치면 여기서 실패한다.
 */
type Need = { what: string; doc: LegalKind; match: Record<Locale, RegExp> };
const esc = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
const both = (re: RegExp) => ({ en: re, ko: re });

const NEEDS: Need[] = [
  { what: 'YouTube 이용약관 링크', doc: 'terms', match: both(esc(LINKS.youtubeTerms)) },
  {
    what: 'YouTube 약관 동의 문구',
    doc: 'terms',
    match: {
      en: /By using Tunetrail, you agree to be bound by the \[YouTube Terms of Service\]/,
      ko: /Tunetrail을 쓰면 \[YouTube 이용약관\]\([^)]+\)에 동의하는 것입니다/,
    },
  },
  { what: 'Google 개인정보처리방침 링크', doc: 'privacy', match: both(esc(LINKS.googlePrivacy)) },
  { what: 'YouTube API 사용 사실', doc: 'privacy', match: both(/YouTube API Services/) },
  { what: '쿠키', doc: 'privacy', match: { en: /cookies/i, ko: /쿠키/ } },
  {
    what: '보관 기간(계정 삭제까지)',
    doc: 'privacy',
    match: { en: /until you delete your account/, ko: /계정을 지울 때까지/ },
  },
  {
    what: '보관 기간(YouTube 데이터 30일)',
    doc: 'privacy',
    match: { en: /re-checked or deleted within 30 days/, ko: /30일 안에 다시 확인하거나 삭제/ },
  },
  { what: '삭제 방법(/me)', doc: 'privacy', match: both(/\(\/me\)/) },
  {
    what: '삭제 7일 안 처리',
    doc: 'privacy',
    match: { en: /within 7 days/, ko: /7일 안에/ },
  },
  { what: '권한 철회 방법', doc: 'privacy', match: both(esc(LINKS.revoke)) },
  { what: '문의처', doc: 'privacy', match: both(esc(LINKS.contact)) },
  {
    what: '방문자 세기(4.11a): 날짜만 저장, 식별번호 없음',
    doc: 'privacy',
    match: {
      en: /date of your last visit\. No ID is created or sent/,
      ko: /마지막 방문 날짜도 저장합니다\. 식별번호는 만들지도 보내지도/,
    },
  },
  {
    what: '같이 담긴 곡 집계(4.3a): 누가·어느 재생목록인지 없음, 3개 이상, 계정 삭제 뒤 남음',
    doc: 'privacy',
    match: {
      en: /do not record who saved the set or which set it was, and a pair is used only after it appears in at least 3 different sets[\s\S]*songs-saved-together counts[^.]*stay/,
      ko: /누가 저장했는지, 어느 재생목록인지는 남기지 않으며, 서로 다른 재생목록 3개 이상[\s\S]*같이 담긴 곡 횟수[^.]*남습니다/,
    },
  },
  {
    what: 'YouTube 주소로 넣은 곡(4.4, T36): 누가 넣었는지 없음',
    doc: 'privacy',
    match: {
      en: /Songs added from a YouTube link[^']*without any record of who added them/,
      ko: /YouTube 주소로 넣은 곡[^']*누가 넣었는지는 남기지 않습니다/,
    },
  },
  {
    what: '요청 횟수 집계(4.3b)',
    doc: 'privacy',
    match: { en: /no record of who asked/, ko: /누가 요청했는지는 남기지 않습니다/ },
  },
  ...(['ListenBrainz', 'MusicBrainz', 'Wikidata', 'Last.fm'] as const).flatMap((name) =>
    (['privacy', 'terms'] as const).map((doc) => ({
      what: `데이터 출처 ${name}`,
      doc,
      match: both(new RegExp(`\\[${name.replace('.', '\\.')}\\]\\(https://`)),
    })),
  ),
  {
    what: 'MusicBrainz 태그 라이선스',
    doc: 'terms',
    match: both(/CC BY-NC-SA 3\.0/),
  },
];

describe('약관 필수 항목 (두 언어)', () => {
  for (const locale of SUPPORTED_LOCALES) {
    it.each(NEEDS)(`${locale}: $what`, ({ doc, match }) => {
      expect(docText(LEGAL[locale][doc])).toMatch(match[locale]);
    });
  }

  it('두 언어의 문서 모양이 같다(절 수·목록 위치)', () => {
    const shape = (l: Locale) =>
      (['privacy', 'terms'] as const).map((k) =>
        LEGAL[l][k].sections.map((s) => s.blocks.map((b) => (Array.isArray(b) ? b.length : 0))),
      );
    expect(shape('ko')).toEqual(shape('en'));
  });

  it('링크는 모두 http(s) 주소이고, 대괄호 표시가 글자로 남지 않는다', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const kind of ['privacy', 'terms'] as const) {
        for (const part of splitLinks(docText(LEGAL[locale][kind]))) {
          if ('href' in part) expect(part.href).toMatch(/^https?:\/\//);
          else expect(part.text).not.toMatch(/\]\(/);
        }
      }
    }
  });
});

describe('splitLinks', () => {
  it('[글자](주소)만 링크로 나누고 나머지는 글자 그대로', () => {
    expect(splitLinks('a [b](https://x.test/y) c')).toEqual([
      { text: 'a ' },
      { text: 'b', href: 'https://x.test/y' },
      { text: ' c' },
    ]);
    expect(splitLinks('[x](javascript:alert(1))')).toEqual([{ text: '[x](javascript:alert(1))' }]);
    expect(splitLinks('<b>no html</b>')).toEqual([{ text: '<b>no html</b>' }]);
  });
});

describe('약관 판 고정 (D-060)', () => {
  // 본문을 고치면 판(TERMS_VERSION)도 바꿔야 사용자에게 다시 동의를 받는다. 둘을 같이 고정해 한쪽만 바뀌면 실패한다
  const LOCK = {
    version: '2026-12-01',
    sha256: '1af9eb15d2826a5e22238dd4be0c542721a5c514f584b69a7308083e28a1ad17',
  };

  it('본문이 바뀌면 판도 바꾼다', () => {
    const sha256 = createHash('sha256').update(JSON.stringify(LEGAL)).digest('hex');
    expect(
      { version: TERMS_VERSION, sha256 },
      '약관 본문이 바뀌었습니다. packages/shared의 TERMS_VERSION을 새 시행일로 바꾸고, ' +
        '이 시험의 LOCK을 새 판과 실패 메시지의 sha256으로 고치세요(바뀐 판은 로그인한 사용자에게 다시 동의를 받습니다).',
    ).toEqual(LOCK);
  });
});
