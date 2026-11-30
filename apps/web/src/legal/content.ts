import { TERMS_VERSION, type Locale } from '@musicweb/shared';

/**
 * 개인정보 처리방침·이용약관 본문 (SPEC 4.12, T25, 스킬 youtube-policy·music-data-terms).
 * - 내용은 실제 저장 방식(SPEC 5장, 밤 정리 기간)과 맞아야 한다. 저장 방식을 바꾸면 여기와 TERMS_VERSION을 같이 바꾼다.
 * - 필수 항목은 legal.test.ts가 두 언어 모두에서 확인한다.
 * - 링크는 `[글자](주소)`로 쓴다. 화면은 이 표시만 링크로 바꾸고 나머지는 글자 그대로 보여 준다(HTML 아님).
 */

export type LegalKind = 'privacy' | 'terms';
/** 문단(글자) 또는 목록(글자 여러 개) */
export type LegalBlock = string | string[];
export interface LegalSection {
  heading: string;
  blocks: LegalBlock[];
}
export interface LegalDoc {
  title: string;
  /** 시행일 안내 한 줄 */
  effective: string;
  sections: LegalSection[];
}

export const LINKS = {
  youtubeTerms: 'https://www.youtube.com/t/terms',
  googlePrivacy: 'http://www.google.com/policies/privacy',
  revoke: 'https://security.google.com/settings/security/permissions',
  contact: 'https://github.com/furabonos/musicweb/issues',
  listenbrainz: 'https://listenbrainz.org',
  musicbrainz: 'https://musicbrainz.org',
  musicbrainzLicense: 'https://musicbrainz.org/doc/About/Data_License',
  wikidata: 'https://www.wikidata.org',
  lastfm: 'https://www.last.fm',
} as const;

const EN: Record<LegalKind, LegalDoc> = {
  privacy: {
    title: 'Privacy Policy',
    effective: `Effective ${TERMS_VERSION}. If this policy changes, we ask you to agree again before you make a set.`,
    sections: [
      {
        heading: 'Who we are',
        blocks: [
          `Tunetrail is a free, non-commercial website that builds playlists of similar songs and plays them with the YouTube embedded player. Questions or requests: [GitHub issues](${LINKS.contact}).`,
        ],
      },
      {
        heading: 'What we collect',
        blocks: [
          [
            'Google sign-in: your Google account ID, email address, name and profile picture, as provided by Google to Firebase Authentication. We use the email to check admin access and, for admins, to find an account when blocking it or adding an invited tester.',
            'Sets you make: the text you typed (kept in a private record only you can read), the songs, the title and when it was made. A set you save can be opened by anyone who has its link.',
            'Your account record: when you agreed to these terms, when you last made a set, whether the account is blocked, and how many sets, searches and explanations you used each day.',
            'YouTube account connection (only for invited testers, if you choose to connect): an encrypted access token and a list of the playlists Tunetrail created in your YouTube account.',
            'Service records: events such as "a set was made" or "a limit was reached", stored under a pseudonym (a hash made with our secret key) instead of your account ID, email or what you typed.',
            'Request counts: which songs and artists were asked for, counted by number of people only, with no record of who asked. To count each person once, a pseudonym is kept for 2 days (30 days for names we could not find).',
            'Songs saved together: when you save a set, we add 1 to a count for each pair of songs in it and use these counts to recommend songs. The counts do not record who saved the set or which set it was, and a pair is used only after it appears in at least 3 different sets.',
            'Songs added from a YouTube link: when you paste a link and confirm the artist and song name, the video and those names are added to the song list without any record of who added them.',
          ],
        ],
      },
      {
        heading: 'YouTube API Services',
        blocks: [
          `Tunetrail uses YouTube API Services to find music videos and plays them in the official YouTube embedded player. When a video plays, YouTube and Google receive information from your browser under the [Google Privacy Policy](${LINKS.googlePrivacy}).`,
          'We store YouTube data (video IDs, titles, channel IDs and embedding status) only to show and play sets. We re-check it or delete it within 30 days.',
        ],
      },
      {
        heading: 'Cookies and browser storage',
        blocks: [
          'Tunetrail itself sets no advertising or tracking cookies. Your browser stores your language choice and your sign-in session (Firebase Authentication).',
          'To count visitors, your browser also stores the date of your last visit. No ID is created or sent; we keep only daily and monthly visitor totals.',
          `The YouTube embedded player and reCAPTCHA (used by Firebase App Check to block automated abuse) are Google services and may set cookies or read device information under the [Google Privacy Policy](${LINKS.googlePrivacy}).`,
        ],
      },
      {
        heading: 'How long we keep it',
        blocks: [
          [
            'Sets, your private request text and your account record (including daily usage): until you delete your account.',
            'YouTube data: re-checked or deleted within 30 days.',
            'YouTube connection: deleted when you delete your account; records of playlists created in your YouTube account are deleted when you delete your account or after 30 days.',
            'Request counts: 30 days. Cached interpretations of a request are stored under a secret hash of the text (never the text itself) for 30 days.',
            'Pseudonymous service records are kept while the service runs, to operate and measure it. They hold no account ID, email or request text, but whoever holds our secret key could match them to an account ID.',
            'Admin action records (for example, blocking an account) keep the account ID of the affected account and are not deleted with it, so we can review what admins did.',
          ],
        ],
      },
      {
        heading: 'Deleting your data',
        blocks: [
          'Open "My sets" (/me) and choose "Delete my account". Your sets, private requests, usage, YouTube connection and sign-in account are deleted right away. If something fails, we keep retrying and finish within 7 days.',
          `You can also ask through [GitHub issues](${LINKS.contact}); we handle deletion requests within 7 days. Request counts, songs-saved-together counts, pseudonymous service records and admin action records stay, as described above.`,
        ],
      },
      {
        heading: 'Revoking access',
        blocks: [
          `If you connected your YouTube account, you can revoke Tunetrail's access at any time on the [Google security settings page](${LINKS.revoke}). If you revoke access, we stop using the stored connection and delete it within 30 days; deleting your account deletes it right away.`,
        ],
      },
      {
        heading: 'Music data',
        blocks: [
          `Song information (artist, title, year, genre) comes from [ListenBrainz](${LINKS.listenbrainz}), [MusicBrainz](${LINKS.musicbrainz}), [Wikidata](${LINKS.wikidata}) and [Last.fm](${LINKS.lastfm}), not from YouTube. We do not send your personal information to these services.`,
        ],
      },
    ],
  },
  terms: {
    title: 'Terms of Service',
    effective: `Effective ${TERMS_VERSION}.`,
    sections: [
      {
        heading: 'The service',
        blocks: [
          'Tunetrail builds playlists of similar songs from a song or a sentence you give it and plays them with the YouTube embedded player. It is free and non-commercial, made for desktop browsers, and may change or stop at any time.',
        ],
      },
      {
        heading: 'YouTube',
        blocks: [
          `Videos are played from YouTube. By using Tunetrail, you agree to be bound by the [YouTube Terms of Service](${LINKS.youtubeTerms}).`,
        ],
      },
      {
        heading: 'Your account',
        blocks: [
          'Making a set requires a Google sign-in and agreeing to these terms and the Privacy Policy. There is a daily limit per person and one set every 10 seconds.',
          'Do not automate requests, get around the limits or disrupt the service. We may block accounts that do.',
          'A set you save can be opened by anyone with its link.',
        ],
      },
      {
        heading: 'Recommendations',
        blocks: [
          'Song choices and reasons are made by rules and AI and can be wrong. Some videos may be unavailable or blocked from playing on other sites.',
        ],
      },
      {
        heading: 'Music data and credits',
        blocks: [
          [
            `[MusicBrainz](${LINKS.musicbrainz}): core data CC0; tags and genres CC BY-NC-SA 3.0 ([data license](${LINKS.musicbrainzLicense})).`,
            `[ListenBrainz](${LINKS.listenbrainz}): similar songs and artists.`,
            `[Wikidata](${LINKS.wikidata}): CC0.`,
            `[Last.fm](${LINKS.lastfm}): similar songs and tags, used non-commercially.`,
          ],
        ],
      },
      {
        heading: 'No warranty',
        blocks: [
          'Tunetrail is provided as is, without warranties. To the extent the law allows, we are not liable for losses from using it.',
        ],
      },
      {
        heading: 'Privacy and contact',
        blocks: [
          `How we handle your data is described in the Privacy Policy (/privacy). Questions: [GitHub issues](${LINKS.contact}).`,
        ],
      },
    ],
  },
};

const KO: Record<LegalKind, LegalDoc> = {
  privacy: {
    title: '개인정보 처리방침',
    effective: `시행일 ${TERMS_VERSION}. 내용이 바뀌면 재생목록을 만들기 전에 다시 동의를 받습니다.`,
    sections: [
      {
        heading: '운영자',
        blocks: [
          `Tunetrail은 비슷한 곡 재생목록을 만들어 YouTube 삽입 플레이어로 틀어 주는 무료·비상업 웹사이트입니다. 문의와 요청: [GitHub 이슈](${LINKS.contact}).`,
        ],
      },
      {
        heading: '수집하는 정보',
        blocks: [
          [
            'Google 로그인: Google이 Firebase Authentication에 주는 Google 계정 고유 번호, 이메일 주소, 이름, 프로필 사진. 이메일은 관리자 확인과, 관리자가 계정을 차단하거나 테스트 사용자로 지정할 때 계정을 찾는 데 씁니다.',
            '만든 재생목록: 입력한 문장(본인만 볼 수 있는 비공개 기록), 곡, 제목, 만든 시각. 저장한 재생목록은 링크를 가진 누구나 볼 수 있습니다.',
            '계정 기록: 약관에 동의한 시각, 마지막으로 만든 시각, 차단 여부, 하루 동안 쓴 만들기·검색·자세한 이유 횟수.',
            'YouTube 계정 연결(초대된 테스트 사용자만, 직접 연결한 경우): 암호화한 연결 정보와 Tunetrail이 내 YouTube 계정에 만든 재생목록 목록.',
            '서비스 기록: "재생목록을 만듦", "한도에 닿음" 같은 기록. 계정 번호·이메일·입력한 문장 대신 가명(운영자의 비밀 키로 만든 해시)으로 남깁니다.',
            '요청 횟수: 어떤 곡·아티스트가 요청됐는지 사람 수로만 셉니다. 누가 요청했는지는 남기지 않습니다. 한 사람을 한 번만 세려고 가명을 2일(찾지 못한 이름은 30일) 둡니다.',
            '같이 담긴 곡: 재생목록을 저장하면 그 안의 곡 두 개씩 짝지어 횟수를 1씩 올리고, 이 횟수를 추천에 씁니다. 누가 저장했는지, 어느 재생목록인지는 남기지 않으며, 서로 다른 재생목록 3개 이상에 함께 담긴 곡만 씁니다.',
            'YouTube 주소로 넣은 곡: 주소를 넣고 아티스트·곡 이름을 확인하면 그 영상과 이름이 곡 목록에 들어갑니다. 누가 넣었는지는 남기지 않습니다.',
          ],
        ],
      },
      {
        heading: 'YouTube API 서비스',
        blocks: [
          `Tunetrail은 YouTube API 서비스(YouTube API Services)를 써서 뮤직비디오를 찾고, 공식 YouTube 삽입 플레이어로 재생합니다. 영상이 재생되면 YouTube와 Google이 [Google 개인정보처리방침](${LINKS.googlePrivacy})에 따라 브라우저의 정보를 받습니다.`,
          'YouTube 데이터(영상 ID, 제목, 채널 ID, 퍼가기 가능 여부)는 재생목록을 보여 주고 재생하는 데만 저장하며, 30일 안에 다시 확인하거나 삭제합니다.',
        ],
      },
      {
        heading: '쿠키와 브라우저 저장소',
        blocks: [
          'Tunetrail은 광고·추적용 쿠키를 쓰지 않습니다. 브라우저에는 고른 화면 언어와 로그인 상태(Firebase Authentication)가 저장됩니다.',
          '방문자 수를 세려고 브라우저에 마지막 방문 날짜도 저장합니다. 식별번호는 만들지도 보내지도 않으며, 서버에는 날짜별·달별 방문자 합계만 남깁니다.',
          `YouTube 삽입 플레이어와 reCAPTCHA(Firebase App Check가 자동 남용을 막는 데 씀)는 Google 서비스로, [Google 개인정보처리방침](${LINKS.googlePrivacy})에 따라 쿠키를 쓰거나 기기 정보를 읽을 수 있습니다.`,
        ],
      },
      {
        heading: '보관 기간',
        blocks: [
          [
            '재생목록, 비공개 요청 문장, 계정 기록(하루 사용량 포함): 계정을 지울 때까지.',
            'YouTube 데이터: 30일 안에 다시 확인하거나 삭제.',
            'YouTube 연결: 계정을 지울 때 삭제. 내 YouTube 계정에 만든 재생목록 기록은 계정을 지울 때 또는 30일 뒤 삭제.',
            '요청 횟수: 30일. 요청 해석 결과는 문장 원문이 아니라 문장의 비밀 해시로 30일 저장.',
            '가명으로 남긴 서비스 기록은 서비스를 운영하는 동안 운영과 측정에 씁니다. 계정 번호·이메일·요청 문장은 없지만, 운영자의 비밀 키가 있으면 계정 번호와 맞춰 볼 수 있습니다.',
            '관리자 조치 기록(계정 차단 등)에는 대상 계정 번호가 남고, 관리자가 한 일을 확인하려고 계정을 지워도 남깁니다.',
          ],
        ],
      },
      {
        heading: '삭제 방법',
        blocks: [
          '"내 재생목록"(/me)에서 "계정 삭제"를 누르면 재생목록, 비공개 요청, 사용량, YouTube 연결, 로그인 계정이 바로 지워집니다. 중간에 실패하면 다시 시도해 7일 안에 끝냅니다.',
          `[GitHub 이슈](${LINKS.contact})로 요청해도 되며, 삭제 요청은 7일 안에 처리합니다. 요청 횟수, 같이 담긴 곡 횟수, 가명으로 남긴 서비스 기록, 관리자 조치 기록은 위에 적은 대로 남습니다.`,
        ],
      },
      {
        heading: '권한 철회',
        blocks: [
          `YouTube 계정을 연결했다면 [Google 보안 설정 페이지](${LINKS.revoke})에서 언제든 Tunetrail의 권한을 철회할 수 있습니다. 권한을 철회하면 저장된 연결 정보를 더 쓰지 않고 30일 안에 지우며, 계정을 지우면 바로 지웁니다.`,
        ],
      },
      {
        heading: '음악 데이터',
        blocks: [
          `곡 정보(아티스트, 제목, 연도, 장르)는 YouTube가 아니라 [ListenBrainz](${LINKS.listenbrainz}), [MusicBrainz](${LINKS.musicbrainz}), [Wikidata](${LINKS.wikidata}), [Last.fm](${LINKS.lastfm})에서 가져옵니다. 이 서비스들에 개인정보를 보내지 않습니다.`,
        ],
      },
    ],
  },
  terms: {
    title: '이용약관',
    effective: `시행일 ${TERMS_VERSION}.`,
    sections: [
      {
        heading: '서비스',
        blocks: [
          'Tunetrail은 곡이나 문장을 받아 비슷한 곡 재생목록을 만들고 YouTube 삽입 플레이어로 틀어 줍니다. 무료·비상업 서비스이고 PC 브라우저용이며, 언제든 바뀌거나 멈출 수 있습니다.',
        ],
      },
      {
        heading: 'YouTube',
        blocks: [
          `영상은 YouTube에서 재생됩니다. Tunetrail을 쓰면 [YouTube 이용약관](${LINKS.youtubeTerms})에 동의하는 것입니다.`,
        ],
      },
      {
        heading: '계정',
        blocks: [
          '재생목록을 만들려면 Google로 로그인하고 이 약관과 개인정보 처리방침에 동의해야 합니다. 한 사람당 하루 한도가 있고, 10초에 한 번 만들 수 있습니다.',
          '요청을 자동화하거나, 한도를 피하거나, 서비스를 방해하지 마세요. 그런 계정은 차단할 수 있습니다.',
          '저장한 재생목록은 링크를 가진 누구나 볼 수 있습니다.',
        ],
      },
      {
        heading: '추천',
        blocks: [
          '곡 선택과 이유는 규칙과 AI가 만들며 틀릴 수 있습니다. 일부 영상은 재생할 수 없거나 다른 사이트에서 재생이 막혀 있을 수 있습니다.',
        ],
      },
      {
        heading: '음악 데이터와 출처',
        blocks: [
          [
            `[MusicBrainz](${LINKS.musicbrainz}): 핵심 데이터 CC0, 태그·장르 CC BY-NC-SA 3.0 ([데이터 라이선스](${LINKS.musicbrainzLicense})).`,
            `[ListenBrainz](${LINKS.listenbrainz}): 비슷한 곡·아티스트.`,
            `[Wikidata](${LINKS.wikidata}): CC0.`,
            `[Last.fm](${LINKS.lastfm}): 비슷한 곡과 태그, 비상업으로 사용.`,
          ],
        ],
      },
      {
        heading: '보증 없음',
        blocks: [
          'Tunetrail은 있는 그대로 제공되며 어떤 보증도 하지 않습니다. 법이 허용하는 범위에서, 사용으로 생긴 손해에 책임지지 않습니다.',
        ],
      },
      {
        heading: '개인정보와 문의',
        blocks: [
          `개인정보를 다루는 방법은 개인정보 처리방침(/privacy)에 있습니다. 문의: [GitHub 이슈](${LINKS.contact}).`,
        ],
      },
    ],
  },
};

export const LEGAL: Record<Locale, Record<LegalKind, LegalDoc>> = { en: EN, ko: KO };

export type Inline = { text: string } | { text: string; href: string };

/** `[글자](주소)` 표시만 링크로 나눈다. 주소는 https·http만 받는다 */
export function splitLinks(s: string): Inline[] {
  const out: Inline[] = [];
  const re = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    out.push({ text: m[1] ?? '', href: m[2] ?? '' });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** 문서 전체 글자(링크 주소 포함). 시험에서 필수 항목을 찾는 데 쓴다 */
export function docText(doc: LegalDoc): string {
  const parts = [doc.title, doc.effective];
  for (const s of doc.sections) {
    parts.push(s.heading);
    for (const b of s.blocks) parts.push(...(Array.isArray(b) ? b : [b]));
  }
  return parts.join('\n');
}
