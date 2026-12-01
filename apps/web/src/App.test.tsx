import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { seoulDay, TERMS_VERSION, type MusicService, type PlayerEvents } from '@musicweb/shared';
import {
  ApiError,
  type CreateResult,
  type MusicwebApi,
  type MyAccount,
  type PlayableItem,
  type StatusData,
  type AdminOverview,
} from './api';
import { App, countChars, MAX_REQUEST_CHARS } from './App';
import { I18nProvider } from './i18n';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const item = (n: number, over: Partial<PlayableItem> = {}): PlayableItem => ({
  songId: `song-${n}`,
  artist: `Artist ${n}`,
  title: `Title ${n}`,
  reason: `Reason ${n}`,
  videoId: `vid${n}`,
  kind: 'official_audio',
  ...over,
});

const ok = (items: PlayableItem[], over: Partial<Extract<CreateResult, { ok: true }>> = {}) =>
  ({
    ok: true,
    id: 'pl1',
    seed: { artist: 'Central Cee', title: 'Doja' },
    items,
    shortfall: null,
    unsupported: [],
    locale: 'en',
    ...over,
  }) as CreateResult;

/** 가짜 재생 서비스: 플레이어 호출을 기록하고, 테스트가 곡 끝·오류를 일으킬 수 있게 한다. */
function fakeMusic() {
  const calls: string[] = [];
  let events: PlayerEvents | null = null;
  const service: MusicService<HTMLElement> = {
    name: 'youtube',
    mount: async (_el, ev) => {
      events = ev;
      return {
        cue: (id) => calls.push(`cue:${id}`),
        play: (id) => calls.push(`play:${id}`),
        destroy: () => calls.push('destroy'),
      };
    },
  };
  return { service, calls, events: () => events };
}

let music = fakeMusic();

const ME: MyAccount = {
  playlists: [
    { id: 'pl1', title: 'Doja — Central Cee', state: 'saved', songs: 10, createdAt: null },
    { id: 'pl2', title: 'Karma Police — Radiohead', state: 'draft', songs: 8, createdAt: null },
  ],
  usage: { playlists: { used: 3, limit: 10 } },
  resetAt: '2026-11-30T08:00:00.000Z',
  consented: true,
};

function fakeApi(over: Partial<MusicwebApi> = {}, signedIn = true) {
  music = fakeMusic();
  const api: MusicwebApi = {
    onUser: (cb) => {
      cb(signedIn ? { uid: 'u1' } : null);
      return () => {};
    },
    signIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    create: vi.fn(async () => ok([1, 2, 3].map((n) => item(n)))),
    update: vi.fn(async () => ({ items: [item(1), item(3)] })),
    save: vi.fn(async () => ({ id: 'pl1', state: 'saved' as const })),
    reportEmbedBlocked: vi.fn(async () => {}),
    getPlaylist: vi.fn(async () => {
      throw new ApiError('not-found');
    }),
    siteConfig: vi.fn(async () => ({ openLink: 'direct' as const })),
    visit: vi.fn(async () => ({ day: '2026-11-30', counted: true })),
    checkLink: vi.fn(async () => ({ status: 'not_music' as const })),
    addFromLink: vi.fn(async () => ({ songId: 'song-1', lowInfo: false })),
    searchSeed: vi.fn(async () => ({ status: 'none' as const })),
    status: vi.fn(async () => {
      throw new Error('not used');
    }),
    adminOverview: vi.fn(async () => {
      throw new Error('not used');
    }),
    admin: vi.fn(async () => ({})),
    me: vi.fn(async () => ME),
    consent: vi.fn(async () => {}),
    deleteAccount: vi.fn(async () => {}),
    createFromSong: vi.fn(async () => ok([1, 2, 3].map((n) => item(n)))),
    explain: vi.fn(async () => ({ 'song-1': 'Detail one', 'song-2': 'Detail <b>two</b>' })),
    suggest: vi.fn(async (q: string) =>
      q.toLowerCase().startsWith('do')
        ? [{ songId: 's-doja', artist: 'Central Cee', title: 'Doja', releaseYear: 2022 }]
        : [],
    ),
    ...over,
  };
  render(
    <I18nProvider>
      <App api={api} music={music.service} />
    </I18nProvider>,
  );
  return api;
}

async function ask(text = '10 songs like Doja by Central Cee') {
  fireEvent.change(screen.getByLabelText('Describe the music you want'), {
    target: { value: text },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Make it' }));
  });
}

describe('첫 화면', () => {
  it('기본 영어, 언어 버튼으로 한국어', () => {
    fakeApi();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Call in a song');
    fireEvent.click(screen.getByRole('button', { name: '한국어' }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('곡 하나만');
    expect(screen.getByRole('button', { name: '한국어' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('글자 수는 코드 포인트로 센다(이모지 1자), 200자를 넘으면 보내지 않음', () => {
    expect(countChars('🎵🎵 ab')).toBe(5);
    const api = fakeApi();
    const input = screen.getByLabelText('Describe the music you want');
    fireEvent.change(input, { target: { value: '🎵'.repeat(MAX_REQUEST_CHARS) } });
    expect(screen.getByText(`${MAX_REQUEST_CHARS}/${MAX_REQUEST_CHARS}`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make it' })).toHaveProperty('disabled', false);
    fireEvent.change(input, { target: { value: '🎵'.repeat(MAX_REQUEST_CHARS + 1) } });
    expect(screen.getByRole('button', { name: 'Make it' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('alert').textContent).toContain('over 200 characters');
    expect(api.create).not.toHaveBeenCalled();
  });

  it('로그인 안 했으면 서버를 부르지 않고 로그인 안내', async () => {
    const api = fakeApi({}, false);
    await ask();
    expect(api.create).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Sign in to build a playlist.');
  });
});

describe('만들기 결과', () => {
  it('곡·이유를 보여 주고, 화면 언어로 요청한다', async () => {
    const api = fakeApi();
    fireEvent.click(screen.getByRole('button', { name: '한국어' }));
    fireEvent.change(screen.getByLabelText('듣고 싶은 음악을 말로 적어 주세요'), {
      target: { value: 'Doja 같은 곡' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '만들기' }));
    });
    expect(api.create).toHaveBeenCalledWith('Doja 같은 곡', 'ko');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('Reason 2')).toBeTruthy();
  });

  it('AI가 쓴 이유는 글자로만 그린다(HTML로 해석하지 않음)', async () => {
    fakeApi({
      create: async () => ok([item(1, { reason: '<img src=x onerror=alert(1)><b>bold</b>' })]),
    });
    await ask();
    expect(screen.getByText('<img src=x onerror=alert(1)><b>bold</b>')).toBeTruthy();
    expect(document.querySelector('.song-reason img, .song-reason b')).toBeNull();
  });

  it('지원하지 않는 조건·곡 부족·재생 불가 곡을 알린다', async () => {
    fakeApi({
      create: async () =>
        ok([item(1), item(2, { videoId: null })], {
          unsupported: ['year', 'mood'],
          shortfall: { requested: 10, got: 2 },
        }),
    });
    await ask();
    const notes = screen.getAllByRole('note').map((n) => n.textContent);
    expect(notes).toContain('Not supported yet, so we ignored: years or decades, moods');
    expect(notes.some((n) => n?.includes('We found 2 playable songs out of 10'))).toBe(true);
    expect(screen.getByText('Not playable right now')).toBeTruthy();
  });

  it('기준 곡이 없으면 예시 문장과 함께 다시 묻는다', async () => {
    fakeApi({ create: async () => ({ ok: false, reason: 'no_seed' }) });
    await ask('something nice');
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('We need one song to start from');
    expect(alert.textContent).toContain('10 songs like Doja by Central Cee');
  });

  it.each([
    [new ApiError('permission-denied', { reason: 'notAdmin' }), 'only the site admin'],
    [new ApiError('unavailable', { reason: 'killSwitch' }), 'paused right now'],
    [
      new ApiError('resource-exhausted', {
        reason: 'limit',
        scope: 'user',
        resetAt: '2026-11-23T08:00:00.000Z',
      }),
      "You've reached today's limit. It resets at",
    ],
    [new ApiError('internal'), 'Something went wrong'],
  ])('서버 거부 %#은 언어별 문구로', async (err, text) => {
    fakeApi({
      create: async () => {
        throw err;
      },
    });
    await ask();
    expect(screen.getByRole('alert').textContent).toContain(text);
  });

  it('빼기 → 서버가 준 목록으로, 저장 → 공유 주소, 저장 뒤에는 고치기 버튼 잠김', async () => {
    const api = fakeApi();
    await ask();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove Title 2' }));
    });
    expect(api.update).toHaveBeenCalledWith('pl1', 'remove', 1);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save & get share link' }));
    });
    expect(api.save).toHaveBeenCalledWith('pl1');
    await waitFor(() => expect(screen.getByRole('link', { name: /\/p\/pl1$/ })).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Remove Title 1' })).toHaveProperty('disabled', true);
  });

  it('바꿀 곡이 없으면 안내', async () => {
    fakeApi({
      update: async () => {
        throw new ApiError('failed-precondition', { reason: 'noSpare' });
      },
    });
    await ask();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Swap Title 1 for another song' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('No more songs to swap in.');
  });
});

describe('재생 (가짜 플레이어)', () => {
  it('결과가 나오면 첫 곡을 올려만 두고, 곡 번호를 누르면 그 곡을 재생', async () => {
    fakeApi();
    await ask();
    await waitFor(() => expect(music.calls).toEqual(['cue:vid1']));
    fireEvent.click(screen.getByRole('button', { name: 'Play Title 2' }));
    expect(music.calls).toEqual(['cue:vid1', 'play:vid2']);
    expect(screen.getAllByRole('listitem')[1]?.getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('region', { name: 'YouTube player' })).toBeTruthy();
  });

  it('오류 150이면 기록을 보내고 다음 곡으로', async () => {
    const api = fakeApi();
    await ask();
    await waitFor(() => expect(music.calls).toEqual(['cue:vid1']));
    fireEvent.click(screen.getByRole('button', { name: 'Play Title 1' }));
    act(() => music.events()?.onError(150));
    expect(api.reportEmbedBlocked).toHaveBeenCalledWith(150);
    expect(music.calls.at(-1)).toMatch(/^(play|cue):vid2$/);
  });

  it('재생할 수 없는 곡은 재생 버튼이 잠김', async () => {
    fakeApi({ create: async () => ok([item(1), item(2, { videoId: null })]) });
    await ask();
    expect(screen.getByRole('button', { name: 'Play Title 2' })).toHaveProperty('disabled', true);
  });
});

describe('플레이어 정리', () => {
  it('새 결과가 오면 이전 플레이어를 지우고 새로 만든다, 강조도 초기화', async () => {
    let n = 0;
    fakeApi({
      create: async () => ok([item(1), item(2)], { id: `pl${++n}` }),
    });
    await ask();
    await waitFor(() => expect(music.calls).toEqual(['cue:vid1']));
    fireEvent.click(screen.getByRole('button', { name: 'Play Title 2' }));
    await ask();
    await waitFor(() =>
      expect(music.calls).toEqual(['cue:vid1', 'play:vid2', 'destroy', 'cue:vid1']),
    );
    expect(screen.getAllByRole('listitem')[1]?.getAttribute('aria-current')).toBeNull();
  });

  it('플레이어가 준비되기 전에 화면에서 빠지면, 늦게 준비돼도 바로 지운다', async () => {
    const calls: string[] = [];
    let ready: (() => void) | null = null;
    const slow: MusicService<HTMLElement> = {
      name: 'youtube',
      mount: () =>
        new Promise((resolve) => {
          ready = () =>
            resolve({
              cue: (id) => calls.push(`cue:${id}`),
              play: (id) => calls.push(`play:${id}`),
              destroy: () => calls.push('destroy'),
            });
        }),
    };
    const api = {
      onUser: (cb: (u: { uid: string }) => void) => {
        cb({ uid: 'u1' });
        return () => {};
      },
      signIn: async () => {},
      signOut: async () => {},
      create: async () => ok([item(1)]),
      update: async () => ({ items: [] }),
      save: async () => ({ id: 'pl1', state: 'saved' as const }),
      reportEmbedBlocked: async () => {},
      getPlaylist: async () => {
        throw new ApiError('not-found');
      },
      siteConfig: async () => ({ openLink: 'direct' as const }),
      visit: vi.fn(async () => ({ day: '2026-11-30', counted: true })),
      checkLink: vi.fn(async () => ({ status: 'not_music' as const })),
      addFromLink: vi.fn(async () => ({ songId: 'song-1', lowInfo: false })),
      searchSeed: vi.fn(async () => ({ status: 'none' as const })),
      status: async () => {
        throw new Error('not used');
      },
      adminOverview: async () => {
        throw new Error('not used');
      },
      admin: async () => ({}),
      me: async () => ME,
      consent: async () => {},
      deleteAccount: async () => {},
      createFromSong: async () => ok([item(1)]),
      suggest: async () => [],
      explain: async () => ({}),
    } as MusicwebApi;
    const { unmount } = render(
      <I18nProvider>
        <App api={api} music={slow} />
      </I18nProvider>,
    );
    await ask();
    unmount();
    await act(async () => {
      (ready as (() => void) | null)?.();
    });
    expect(calls).toEqual(['destroy']);
  });
});

describe('공유 주소 /p/:id (보기 전용)', () => {
  const shared = {
    id: 'abc123',
    title: 'Doja — Central Cee',
    seed: { artist: 'Central Cee', title: 'Doja' },
    items: [item(1, { videoId: 'vid00000001' }), item(2, { videoId: 'vid00000002' })],
    locale: 'en' as const,
    state: 'saved' as const,
    openLink: 'direct' as const,
  };

  function showShared(over: Partial<MusicwebApi>) {
    music = fakeMusic();
    const api = {
      onUser: (cb: (u: null) => void) => {
        cb(null);
        return () => {};
      },
      siteConfig: async () => ({ openLink: 'direct' as const }),
      visit: vi.fn(async () => ({ day: '2026-11-30', counted: true })),
      checkLink: vi.fn(async () => ({ status: 'not_music' as const })),
      addFromLink: vi.fn(async () => ({ songId: 'song-1', lowInfo: false })),
      searchSeed: vi.fn(async () => ({ status: 'none' as const })),
      reportEmbedBlocked: vi.fn(async () => {}),
      ...over,
    } as unknown as MusicwebApi;
    render(
      <I18nProvider>
        <App api={api} music={music.service} path="/p/abc123" />
      </I18nProvider>,
    );
    return api;
  }

  it('로그인 없이 곡·플레이어·YouTube 링크, 빼기·바꾸기·검색창은 없음', async () => {
    const getPlaylist = vi.fn(async () => shared);
    showShared({ getPlaylist });
    expect(await screen.findByRole('heading', { name: 'Shared set' })).toBeTruthy();
    expect(getPlaylist).toHaveBeenCalledWith('abc123');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(screen.queryByLabelText('Describe the music you want')).toBeNull();
    expect(screen.getByRole('link', { name: 'Open in YouTube' })).toBeTruthy();
    await waitFor(() => expect(music.calls).toEqual(['cue:vid00000001']));
  });

  it('없거나 공유되지 않은 재생목록이면 안내', async () => {
    showShared({
      getPlaylist: async () => {
        throw new ApiError('not-found');
      },
    });
    expect((await screen.findByRole('alert')).textContent).toContain("doesn't exist");
  });
});

describe('현황판 /status (T21)', () => {
  const data: StatusData = {
    updatedAt: '2026-11-23T13:30:00.000Z',
    service: {
      parseSuccessRate: { value: 0.9, unit: 'rate', method: 'Requests understood divided by all.' },
      removedSongRate: { value: null, unit: 'rate', method: 'Removed divided by shown.' },
    },
    catalog: { playableSongs: { value: 1500, unit: 'count', method: 'Songs with a video.' } },
    github: {
      updatedAt: null,
      metrics: { hoursToFix: { value: 32.5, unit: 'hours', method: 'Median hours to merge.' } },
      rejectReasons: [{ reason: 'wrong fix', count: 1 }],
      recent: [
        {
          number: 53,
          url: 'https://github.com/furabonos/musicweb/pull/53',
          state: 'merged',
          ci: 'success',
          openedAt: null,
          reverted: true,
          rejectReason: null,
        },
      ],
    },
    opsLog: [
      {
        at: '2026-11-23T13:00:00.000Z',
        kind: 'pr',
        message: 'Auto-fix PR merged; CI success.',
        links: ['https://github.com/furabonos/musicweb/pull/53'],
      },
    ],
  };

  function showStatus(status: MusicwebApi['status']) {
    music = fakeMusic();
    const api = {
      onUser: (cb: (u: null) => void) => {
        cb(null);
        return () => {};
      },
      siteConfig: vi.fn(async () => ({ openLink: 'direct' as const })),
      visit: vi.fn(async () => ({ day: '2026-11-30', counted: true })),
      checkLink: vi.fn(async () => ({ status: 'not_music' as const })),
      addFromLink: vi.fn(async () => ({ songId: 'song-1', lowInfo: false })),
      searchSeed: vi.fn(async () => ({ status: 'none' as const })),
      status: vi.fn(status),
    } as unknown as MusicwebApi;
    render(
      <I18nProvider>
        <App api={api} music={music.service} path="/status" />
      </I18nProvider>,
    );
    return api;
  }

  it('수치·계산 방법·없는 값·GitHub 링크·운영 일지를 보여 주고 검색창은 없다', async () => {
    const api = showStatus(async () => data);
    expect(await screen.findByRole('heading', { name: 'Station status' })).toBeTruthy();
    const metric = (name: string) =>
      document.querySelector(`[data-metric="${name}"]`)?.textContent ?? '';
    expect(metric('parseSuccessRate')).toContain('90%');
    expect(metric('parseSuccessRate')).toContain('Requests understood divided by all.');
    expect(metric('removedSongRate')).toContain('No data yet');
    expect(metric('playableSongs')).toContain('1,500');
    expect(metric('hoursToFix')).toContain('32.5 h');
    expect(screen.getByText(/wrong fix: 1/)).toBeTruthy();
    expect(
      screen
        .getAllByRole('link', { name: 'Pull request #53 (opens in a new tab)' })[0]
        ?.getAttribute('href'),
    ).toBe('https://github.com/furabonos/musicweb/pull/53');
    expect(document.querySelector('.status-list a')?.parentElement?.textContent).toContain(
      'reverted',
    );
    expect(screen.getByText('Auto-fix PR merged; CI success.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /#53/ })).toHaveLength(2);
    expect(screen.queryByLabelText('Describe the music you want')).toBeNull();
    expect(api.siteConfig).not.toHaveBeenCalled();
  });

  it('GitHub 수치가 없으면 안내, 불러오기 실패는 오류 안내', async () => {
    showStatus(async () => ({ ...data, github: { unavailable: 'no GitHub token' } }));
    expect(await screen.findByText('GitHub numbers are not available yet.')).toBeTruthy();
    cleanup();
    showStatus(async () => {
      throw new Error('down');
    });
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

describe('관리자 화면 /admin (T22)', () => {
  const overview: AdminOverview = {
    killSwitches: { create: true, ingest: true, autoIssue: false },
    savingMode: false,
    limits: { service: { ytUnits: 9000 }, user: { playlists: 10 } },
    usage: { day: '2026-11-23', used: { ytUnits: 1200 } },
    stats: {
      today: { day: '2026-11-30', visitors: 1234, playlists: 56, signups: 7 },
      month: { month: '2026-11', visitors: 9876, playlists: 321, signups: 45 },
      days: Array.from({ length: 30 }, (_, i) => ({
        day: `2026-11-${String(i + 1).padStart(2, '0')}`,
        visitors: i === 29 ? 1234 : i,
        playlists: 0,
        signups: i === 0 ? 3 : 0,
      })),
    },
    jobs: [{ job: 'ingest', at: null, outcome: 'error', processed: 5, failed: 1 }],
    artists: [
      {
        id: 'a1',
        name: 'Central Cee',
        status: 'failed',
        failCount: 3,
        channelId: null,
        lastScannedAt: null,
      },
    ],
    testers: [{ uid: 't1', email: 'tester@example.com' }],
    blocked: [],
  };

  function showAdmin(over: Partial<MusicwebApi>, signedIn = true) {
    music = fakeMusic();
    const api = {
      onUser: (cb: (u: { uid: string } | null) => void) => {
        cb(signedIn ? { uid: 'u1' } : null);
        return () => {};
      },
      siteConfig: vi.fn(async () => ({ openLink: 'direct' as const })),
      visit: vi.fn(async () => ({ day: '2026-11-30', counted: true })),
      checkLink: vi.fn(async () => ({ status: 'not_music' as const })),
      addFromLink: vi.fn(async () => ({ songId: 'song-1', lowInfo: false })),
      searchSeed: vi.fn(async () => ({ status: 'none' as const })),
      adminOverview: vi.fn(async () => overview),
      admin: vi.fn(async () => ({})),
      // 약관 동의 여부(T25)는 모든 화면에서 읽는다
      me: vi.fn(async () => ME),
      ...over,
    } as unknown as MusicwebApi;
    render(
      <I18nProvider>
        <App api={api} music={music.service} path="/admin" />
      </I18nProvider>,
    );
    return api;
  }

  it('관리자가 아니면(서버 거부) 접근 거부 화면만', async () => {
    const api = showAdmin({
      adminOverview: vi.fn(async () => {
        throw new ApiError('permission-denied', { reason: 'notAdmin' });
      }),
    });
    expect((await screen.findByRole('alert')).textContent).toContain('접근할 수 없습니다');
    expect(screen.queryByText('긴급 정지')).toBeNull();
    expect(api.admin).not.toHaveBeenCalled();
  });

  it('로그인 전에는 서버를 부르지 않고 로그인 안내', async () => {
    const api = showAdmin({}, false);
    expect((await screen.findByRole('alert')).textContent).toContain(
      '관리자 Google 계정으로 로그인',
    );
    expect(api.adminOverview).not.toHaveBeenCalled();
  });

  it('긴급 정지 끄기 → 서버에 그 값만 보내고 다시 불러온다, 거부 이유는 문구로', async () => {
    const api = showAdmin({});
    const create = await screen.findByRole('checkbox', { name: '재생목록 만들기' });
    await act(async () => {
      fireEvent.click(create);
    });
    expect(api.admin).toHaveBeenCalledWith('setKillSwitch', { feature: 'create', enabled: false });
    expect(api.adminOverview).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('저장했습니다.')).toBeTruthy();

    (api.admin as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new ApiError('resource-exhausted', { reason: 'testersFull' }),
    );
    fireEvent.change(screen.getByLabelText('테스트 사용자 이메일'), {
      target: { value: 'new@example.com' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '추가' }));
    });
    expect(await screen.findByText(/이미 100명입니다/)).toBeTruthy();
  });

  it('사용량·작업 결과·실패한 아티스트 다시 켜기·테스트 사용자 이메일', async () => {
    const api = showAdmin({});
    expect(await screen.findByText('7,800')).toBeTruthy(); // 9000 - 1200
    expect(screen.getByText('오류')).toBeTruthy();
    expect(screen.getByText('tester@example.com')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '다시 켜기' }));
    });
    expect(api.admin).toHaveBeenCalledWith('setArtistStatus', { id: 'a1', status: 'active' });
  });

  it('화면 언어가 영어여도 관리자 화면 글은 한국어, 위쪽 메뉴는 영어 그대로 (D-061)', async () => {
    showAdmin({});
    expect(await screen.findByRole('heading', { name: '방송국 조정실' })).toBeTruthy();
    expect(screen.queryByText('Station control room')).toBeNull();
    expect(screen.queryByText('Kill switches')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('통계 카드: 오늘·이번 달 숫자, 30일 그래프(고른 숫자), 날짜별 표 (T48)', async () => {
    showAdmin({});
    const card = await screen.findByTestId('admin-stats');
    const today = within(card).getByRole('region', { name: '오늘 (2026-11-30)' });
    expect(within(today).getByText('1,234')).toBeTruthy();
    expect(within(today).getByText('56')).toBeTruthy();
    expect(within(today).getByText('7')).toBeTruthy();
    const month = within(card).getByRole('region', { name: '이번 달 (2026-11)' });
    expect(within(month).getByText('9,876')).toBeTruthy();
    expect(within(month).getByText('45')).toBeTruthy();

    const chart = within(card).getByRole('img', { name: '지난 30일: 방문자' });
    expect(chart.querySelectorAll('rect')).toHaveLength(30);
    // 가장 큰 날(1,234명)이 그래프 높이를 다 쓴다
    expect(chart.querySelectorAll('rect')[29]?.getAttribute('height')).toBe('120');
    fireEvent.click(within(card).getByRole('button', { name: '새 가입자' }));
    const signups = within(card).getByRole('img', { name: '지난 30일: 새 가입자' });
    expect(signups.querySelectorAll('rect')[0]?.textContent).toBe('2026-11-01: 3');
    expect(signups.querySelectorAll('rect')[29]?.getAttribute('height')).toBe('0');
    // 표는 최근 날부터
    const rows = within(card).getAllByRole('row');
    expect(rows).toHaveLength(31);
    expect(rows[1]?.textContent).toBe('2026-11-301,23400');
  });
});

describe('방문 세기 (T48)', () => {
  it('앱을 열면 한 번 부르고 받은 날짜를 저장, 같은 날 다시 열면 부르지 않는다', async () => {
    const seoulToday = seoulDay(new Date());
    const api = fakeApi({ visit: vi.fn(async () => ({ day: seoulToday, counted: true })) });
    await waitFor(() => expect(api.visit).toHaveBeenCalledWith(null));
    await waitFor(() => expect(localStorage.getItem('tunetrail.visitDay')).toBe(seoulToday));
    cleanup();
    const again = fakeApi();
    await act(async () => {});
    expect(again.visit).not.toHaveBeenCalled();
  });

  it('어제 센 브라우저는 그 날짜를 보내고, 실패해도 화면에 안내가 없다', async () => {
    localStorage.setItem('tunetrail.visitDay', '2000-01-01');
    const api = fakeApi({
      visit: vi.fn(async () => {
        throw new Error('down');
      }),
    });
    await waitFor(() => expect(api.visit).toHaveBeenCalledWith('2000-01-01'));
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(localStorage.getItem('tunetrail.visitDay')).toBe('2000-01-01');
  });
});

describe('곡 고르기 (T33)', () => {
  it('찾은 곡이 0건이면 YouTube에서 찾아보기 안내·버튼, 곡이 나오거나 찾기에 실패하면 안내 없음', async () => {
    const suggest = vi.fn(async (q: string) => {
      if (q === 'boom') throw new Error('down');
      return q.toLowerCase().startsWith('do')
        ? [{ songId: 's-doja', artist: 'Central Cee', title: 'Doja', releaseYear: 2022 }]
        : [];
    });
    const api = fakeApi({ suggest });
    const box = screen.getByRole('combobox', { name: 'Song or artist' });
    fireEvent.change(box, { target: { value: 'zzz ' } });
    expect((await screen.findByRole('status')).textContent).toContain(
      'Not in our song list yet. You can look it up on YouTube.',
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Search YouTube' }));
    });
    expect(api.searchSeed).toHaveBeenCalledWith({ artist: '', title: 'zzz' });
    fireEvent.change(box, { target: { value: 'Doj' } });
    await screen.findByRole('option', { name: /Doja/ });
    expect(screen.queryByText(/Not in our song list yet/)).toBeNull();
    fireEvent.change(box, { target: { value: 'boom' } });
    await waitFor(() => expect(suggest).toHaveBeenCalledWith('boom'));
    await act(async () => {});
    expect(screen.queryByText(/Not in our song list yet/)).toBeNull();
  });

  it('곡 찾기 → 고르기 → 곡 수 15 → 라이브 → 만들기: 해석 없이 곡 ID로 부른다', async () => {
    const api = fakeApi();
    fireEvent.change(screen.getByRole('combobox', { name: 'Song or artist' }), {
      target: { value: 'Doj' },
    });
    const option = await screen.findByRole('option', { name: /Doja/ });
    fireEvent.mouseDown(option);
    expect(screen.getByText('Doja — Central Cee')).toBeTruthy();
    // 고른 뒤 포커스는 "바꾸기" 버튼에(사라진 요소에 남지 않게)
    expect(document.activeElement?.textContent).toBe('Change');
    fireEvent.change(screen.getByRole('combobox', { name: 'Songs' }), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    expect(screen.getByRole('button', { name: 'Live' }).getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Make the set' }));
    });
    expect(api.createFromSong).toHaveBeenCalledWith(
      { seedSongId: 's-doja', count: 15, include: { live: true, cover: false, remix: false } },
      'en',
    );
    expect(api.create).not.toHaveBeenCalled();
    expect(await screen.findByRole('heading', { name: 'Your set' })).toBeTruthy();
  });

  it('로그인 안 했으면 곡 고르기에서 눌러도 로그인 안내가 보이도록 화면을 옮긴다', async () => {
    // jsdom에는 scrollIntoView가 없어서 테스트 동안만 기록용으로 넣는다
    const scrolled: Element[] = [];
    const had = 'scrollIntoView' in Element.prototype;
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const api = fakeApi({}, false);
      fireEvent.change(screen.getByRole('combobox', { name: 'Song or artist' }), {
        target: { value: 'Doj' },
      });
      fireEvent.mouseDown(await screen.findByRole('option', { name: /Doja/ }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Make the set' }));
      });
      expect(api.createFromSong).not.toHaveBeenCalled();
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toBe('Sign in to build a playlist.');
      expect(scrolled).toContain(alert);
      // 한 번 더 눌러도 다시 옮긴다(이미 지나쳐 내려간 경우)
      scrolled.length = 0;
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Make the set' }));
      });
      expect(scrolled).toContain(screen.getByRole('alert'));
    } finally {
      if (had) Element.prototype.scrollIntoView = original;
      else delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it('곡을 고르기 전에는 만들기 버튼이 꺼져 있고, 한 글자로는 제안을 부르지 않는다', async () => {
    const api = fakeApi();
    expect(screen.getByRole('button', { name: 'Make the set' })).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByRole('combobox', { name: 'Song or artist' }), {
      target: { value: 'D' },
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(api.suggest).not.toHaveBeenCalled();
  });

  it('키보드: 아래 화살표로 옮기고 Enter로 고르고, Esc로 닫고, 바꾸기면 입력칸으로', async () => {
    fakeApi();
    const box = screen.getByRole('combobox', { name: 'Song or artist' });
    fireEvent.change(box, { target: { value: 'Doj' } });
    await screen.findByRole('option', { name: /Doja/ });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    const opt = screen.getByRole('option', { name: /Doja/ });
    expect(opt.getAttribute('aria-selected')).toBe('true');
    expect(box.getAttribute('aria-activedescendant')).toBe(opt.id);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByText('Doja — Central Cee')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    const again = screen.getByRole('combobox', { name: 'Song or artist' });
    expect(document.activeElement).toBe(again);
    fireEvent.change(again, { target: { value: 'Doj' } });
    await screen.findByRole('option', { name: /Doja/ });
    fireEvent.keyDown(again, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('자세한 이유 (T34)', () => {
  it('버튼 → 곡마다 AI 이유를 글자로 보여 주고, 이유 없는 곡이 남으면 다시 눌러 새 몫만 합친다', async () => {
    const api = fakeApi();
    await ask();
    const button = () => screen.getByRole('button', { name: 'More detail' });
    await act(async () => {
      fireEvent.click(button());
    });
    expect(api.explain).toHaveBeenCalledWith('pl1');
    expect(await screen.findByText('Detail one')).toBeTruthy();
    // HTML로 그리지 않는다
    expect(screen.getByText('Detail <b>two</b>')).toBeTruthy();
    expect(screen.getByText('Details added to each song.')).toBeTruthy();
    // 3번 곡 이유가 없으니 다시 누를 수 있다
    expect(button().getAttribute('aria-disabled')).toBe('false');
    vi.mocked(api.explain).mockResolvedValueOnce({ 'song-3': 'Detail three' });
    await act(async () => {
      fireEvent.click(button());
    });
    expect(await screen.findByText('Detail three')).toBeTruthy();
    expect(screen.getByText('Detail one')).toBeTruthy();
    // 모두 받았으면 꺼지고, 눌러도 부르지 않는다(포커스는 남는다)
    expect(button().getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button());
    expect(api.explain).toHaveBeenCalledTimes(2);
  });

  it('서버가 절약 모드로 거부하면 버튼을 끄고 안내를 보인다', async () => {
    const api = fakeApi();
    vi.mocked(api.explain).mockRejectedValueOnce(
      new ApiError('failed-precondition', { reason: 'savingMode' }),
    );
    await ask();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'More detail' }));
    });
    expect(screen.getByRole('button', { name: 'More detail' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
    expect(screen.getByText('More detail is paused in simple mode.')).toBeTruthy();
  });

  it('절약 모드면 버튼이 꺼져 있고 안내가 보인다', async () => {
    const api = fakeApi({
      siteConfig: vi.fn(async () => ({ openLink: 'direct' as const, savingMode: true })),
      visit: vi.fn(async () => ({ day: '2026-11-30', counted: true })),
      checkLink: vi.fn(async () => ({ status: 'not_music' as const })),
      addFromLink: vi.fn(async () => ({ songId: 'song-1', lowInfo: false })),
      searchSeed: vi.fn(async () => ({ status: 'none' as const })),
    });
    await ask();
    expect(screen.getByRole('button', { name: 'More detail' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
    expect(screen.getByText('More detail is paused in simple mode.')).toBeTruthy();
    expect(api.explain).not.toHaveBeenCalled();
  });
});

describe('위 메뉴 이동', () => {
  it('Status를 누르면 새로고침 없이 현황판으로 바뀌고, 뒤로 가기로 돌아온다', async () => {
    const push = vi.spyOn(window.history, 'pushState');
    fakeApi({ status: vi.fn(async () => new Promise<StatusData>(() => {})) });
    expect(screen.getByLabelText('Describe the music you want')).toBeTruthy();
    const [link] = screen.getAllByRole('link', { name: 'Status' });
    if (!link) throw new Error('Status link missing');
    const clicked = fireEvent.click(link);
    // preventDefault가 불렸다 = 브라우저가 페이지를 다시 불러오지 않는다
    expect(clicked).toBe(false);
    expect(push).toHaveBeenCalledWith(null, '', '/status');
    expect(screen.queryByLabelText('Describe the music you want')).toBeNull();
    act(() => {
      window.history.pushState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByLabelText('Describe the music you want')).toBeTruthy();
    push.mockRestore();
  });

  it('내 재생목록 메뉴는 로그인했을 때만 보인다(T24)', () => {
    fakeApi({}, false);
    expect(screen.queryByRole('link', { name: 'My sets' })).toBeNull();
    cleanup();
    fakeApi();
    expect(screen.getByRole('link', { name: 'My sets' })).toBeTruthy();
  });

  it('로그인 상태를 받기 전에는 로그인 버튼을 잠깐 보여 주지 않는다', () => {
    let emit: ((u: { uid: string } | null) => void) | null = null;
    fakeApi({
      onUser: (cb) => {
        emit = cb;
        return () => {};
      },
    });
    expect(screen.queryByRole('button', { name: 'Sign in with Google' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    act(() => emit?.({ uid: 'u1' }));
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });
});

describe('로그인과 사용자별 한도 (T24)', () => {
  it('로그인하면 첫 화면에 오늘 남은 횟수, 만들고 나면 다시 읽는다', async () => {
    const api = fakeApi();
    expect((await screen.findByTestId('limits-left')).textContent).toMatch(
      /^7 of 10 sets left today · resets at /,
    );
    await ask();
    await waitFor(() => expect(api.me).toHaveBeenCalledTimes(2));
  });

  it('로그인 안 했으면 남은 횟수를 부르지 않는다(만들기를 눌러도)', async () => {
    const api = fakeApi({}, false);
    await ask();
    expect(api.me).not.toHaveBeenCalled();
    expect(screen.queryByTestId('limits-left')).toBeNull();
  });

  it('10초 안에 다시 만들면 기다리라는 안내', async () => {
    fakeApi({
      create: vi.fn(async () => {
        throw new ApiError('resource-exhausted', { reason: 'tooFast' });
      }),
    });
    await ask();
    expect(screen.getByRole('alert').textContent).toBe(
      'One set every 10 seconds, please. Try again in a moment.',
    );
  });

  it('한도에 닿으면 초기화 시각과 함께 안내', async () => {
    fakeApi({
      create: vi.fn(async () => {
        throw new ApiError('resource-exhausted', {
          reason: 'limit',
          scope: 'user',
          resetAt: '2026-11-30T08:00:00.000Z',
        });
      }),
    });
    await ask();
    expect(screen.getByRole('alert').textContent).toMatch(
      /^You've reached today's limit\. It resets at .+\.$/,
    );
  });
});

describe('내 재생목록 /me (T24)', () => {
  function showMe(over: Partial<MusicwebApi> = {}, signedIn = true) {
    music = fakeMusic();
    const api = {
      onUser: (cb: (u: { uid: string } | null) => void) => {
        cb(signedIn ? { uid: 'u1' } : null);
        return () => {};
      },
      signIn: vi.fn(async () => {}),
      signOut: vi.fn(async () => {}),
      me: vi.fn(async () => ME),
      deleteAccount: vi.fn(async () => {}),
      // 삭제 뒤 첫 화면이 부르는 것
      siteConfig: vi.fn(async () => ({ openLink: 'direct' as const })),
      visit: vi.fn(async () => ({ day: '2026-11-30', counted: true })),
      checkLink: vi.fn(async () => ({ status: 'not_music' as const })),
      addFromLink: vi.fn(async () => ({ songId: 'song-1', lowInfo: false })),
      searchSeed: vi.fn(async () => ({ status: 'none' as const })),
      suggest: vi.fn(async () => []),
      ...over,
    } as unknown as MusicwebApi;
    render(
      <I18nProvider>
        <App api={api} music={music.service} path="/me" />
      </I18nProvider>,
    );
    return api;
  }

  it('남은 횟수·재생목록(저장된 것만 공유 링크), 검색창은 없다', async () => {
    showMe();
    expect((await screen.findByTestId('me-left')).textContent).toMatch(/^7 of 10 sets left today/);
    const link = screen.getByRole('link', { name: 'Doja — Central Cee' });
    expect(link.getAttribute('href')).toBe('/p/pl1');
    expect(screen.getByText('Karma Police — Radiohead')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Karma Police — Radiohead' })).toBeNull();
    expect(screen.queryByLabelText('Describe the music you want')).toBeNull();
  });

  it('로그인 전에는 서버를 부르지 않고 로그인 안내', () => {
    const api = showMe({}, false);
    expect(api.me).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe('Sign in to see your sets.');
  });

  it('계정 삭제는 한 번 더 확인한 뒤에만 서버를 부르고, 끝나면 첫 화면으로', async () => {
    const api = showMe();
    await screen.findByTestId('me-left');
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    expect(api.deleteAccount).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Yes, delete everything' }));
    });
    expect(api.deleteAccount).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/');
    window.history.pushState(null, '', '/');
  });

  it.each([
    [{ reason: 'deletePending' }, 'within 7 days'],
    [{}, 'please try again'],
  ])(
    '삭제 실패 안내: 서버가 지우다 멈췄으면 7일 안, 아무것도 못 지웠으면 다시 누르기 (%o)',
    async (details, text) => {
      showMe({
        deleteAccount: vi.fn(async () => {
          throw new ApiError('internal', details);
        }),
      });
      await screen.findByTestId('me-left');
      fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Yes, delete everything' }));
      });
      expect(screen.getByRole('alert').textContent).toContain(text);
    },
  );
});

describe('약관 동의 (T25, SPEC 4.12)', () => {
  it('동의 전에는 위쪽에 안내가 뜨고 만들기를 부르지 않는다(안내로 옮기고 "동의합니다"에 포커스) → 동의하면 만들 수 있다', async () => {
    // jsdom에는 scrollIntoView가 없어서 이 시험 동안만 기록용으로 넣는다(끝나면 지움)
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    onTestFinished(() => {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    });
    let consented = false;
    const api = fakeApi({
      me: vi.fn(async () => ({ ...ME, consented })),
      consent: vi.fn(async () => {
        consented = true;
      }),
    });
    const banner = await screen.findByTestId('consent');
    expect(banner.textContent).toContain('YouTube Terms of Service');
    expect(
      screen.getByRole('link', { name: 'YouTube Terms of Service' }).getAttribute('href'),
    ).toBe('https://www.youtube.com/t/terms');
    await ask();
    expect(api.create).not.toHaveBeenCalled();
    // 아래쪽 오류 안내로 옮기지 않고(그러면 동의 안내가 화면 밖), 위쪽 동의 안내로 옮긴다
    expect(screen.queryByRole('alert')).toBeNull();
    expect(scrolled.at(-1)).toBe(banner);
    expect(document.activeElement).toBe(screen.getByTestId('consent-agree'));
    // 다시 눌러도 다시 옮긴다(그사이 다른 곳으로 스크롤했을 수 있음)
    (document.activeElement as HTMLElement).blur();
    await ask();
    expect(document.activeElement).toBe(screen.getByTestId('consent-agree'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('consent-agree'));
    });
    expect(api.consent).toHaveBeenCalledWith(TERMS_VERSION);
    await waitFor(() => expect(screen.queryByTestId('consent')).toBeNull());
    await ask();
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it('이미 동의했으면 안내가 없다, 로그인 안 했으면 안내도 없다', async () => {
    fakeApi();
    await screen.findByTestId('limits-left');
    expect(screen.queryByTestId('consent')).toBeNull();
    cleanup();
    fakeApi({}, false);
    expect(screen.queryByTestId('consent')).toBeNull();
  });

  it('동의 저장이 실패하면 다시 누르라는 안내, 서버가 동의 필요로 거부하면 동의 안내 문구', async () => {
    fakeApi({
      me: vi.fn(async () => ({ ...ME, consented: false })),
      consent: vi.fn(async () => {
        throw new ApiError('internal');
      }),
    });
    const agree = await screen.findByTestId('consent-agree');
    await act(async () => {
      fireEvent.click(agree);
    });
    expect(screen.getByRole('alert').textContent).toBe(
      "Couldn't save your agreement. Please try again.",
    );
    cleanup();

    // 화면은 동의했다고 알았는데 서버가 거부(그사이 약관 판이 바뀜) → 위쪽 동의 안내가 뜬다
    let consented = true;
    fakeApi({
      me: vi.fn(async () => ({ ...ME, consented })),
      create: vi.fn(async () => {
        consented = false;
        throw new ApiError('failed-precondition', { reason: 'consentRequired' });
      }),
    });
    await screen.findByTestId('limits-left');
    expect(screen.queryByTestId('consent')).toBeNull();
    await ask();
    expect(await screen.findByTestId('consent')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('consent-agree')));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('열어 둔 화면의 약관 판이 예전 것이면(termsChanged) 새로고침 안내', async () => {
    fakeApi({
      me: vi.fn(async () => ({ ...ME, consented: false })),
      consent: vi.fn(async () => {
        throw new ApiError('failed-precondition', { reason: 'termsChanged' });
      }),
    });
    const agree = await screen.findByTestId('consent-agree');
    await act(async () => {
      fireEvent.click(agree);
    });
    expect(screen.getByRole('alert').textContent).toContain(
      'The terms were just updated. Reload the page to read the new version.',
    );
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });
});

describe('약관 화면과 하단 링크 (T25)', () => {
  function showAt(path: string) {
    music = fakeMusic();
    const api = {
      onUser: (cb: (u: null) => void) => {
        cb(null);
        return () => {};
      },
      siteConfig: vi.fn(async () => ({ openLink: 'direct' as const })),
      visit: vi.fn(async () => ({ day: '2026-11-30', counted: true })),
      checkLink: vi.fn(async () => ({ status: 'not_music' as const })),
      addFromLink: vi.fn(async () => ({ songId: 'song-1', lowInfo: false })),
      searchSeed: vi.fn(async () => ({ status: 'none' as const })),
      suggest: vi.fn(async () => []),
      status: vi.fn(() => new Promise(() => {})),
      getPlaylist: vi.fn(() => new Promise(() => {})),
    } as unknown as MusicwebApi;
    render(
      <I18nProvider>
        <App api={api} music={music.service} path={path} />
      </I18nProvider>,
    );
  }

  it.each(['/', '/status', '/me', '/admin', '/p/abc', '/privacy', '/terms'])(
    '%s 하단에 개인정보 처리방침·이용약관 링크와 음악 데이터 출처',
    (path) => {
      showAt(path);
      const footer = screen.getByRole('contentinfo');
      const links = [...footer.querySelectorAll('a')].map((a) => a.getAttribute('href'));
      expect(links).toEqual(
        expect.arrayContaining([
          '/privacy',
          '/terms',
          'https://listenbrainz.org',
          'https://musicbrainz.org',
          'https://www.wikidata.org',
          'https://www.last.fm',
        ]),
      );
      expect(footer.textContent).toContain('not YouTube');
    },
  );

  it('/privacy는 처방침, /terms는 약관을 화면 언어로 보여 주고, 하단 링크로 화면만 바뀐다', () => {
    showAt('/privacy');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Privacy Policy');
    expect(
      screen.getAllByRole('link', { name: 'Google Privacy Policy' })[0]?.getAttribute('href'),
    ).toBe('http://www.google.com/policies/privacy');
    fireEvent.click(screen.getByRole('button', { name: '한국어' }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('개인정보 처리방침');
    fireEvent.click(screen.getByRole('link', { name: '이용약관' }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('이용약관');
    expect(window.location.pathname).toBe('/terms');
    window.history.pushState(null, '', '/');
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
  });
});

describe('관리자 링크 (T49)', () => {
  function show(user: { uid: string; admin?: boolean } | null) {
    music = fakeMusic();
    const api = {
      onUser: (cb: (u: typeof user) => void) => {
        cb(user);
        return () => {};
      },
      siteConfig: vi.fn(async () => ({ openLink: 'direct' as const })),
      visit: vi.fn(async () => ({ day: '2026-11-30', counted: true })),
      checkLink: vi.fn(async () => ({ status: 'not_music' as const })),
      addFromLink: vi.fn(async () => ({ songId: 'song-1', lowInfo: false })),
      searchSeed: vi.fn(async () => ({ status: 'none' as const })),
      me: vi.fn(async () => ME),
      adminOverview: vi.fn(async () => {
        throw new ApiError('permission-denied', { reason: 'notAdmin' });
      }),
    } as unknown as MusicwebApi;
    render(
      <I18nProvider>
        <App api={api} music={music.service} path="/" />
      </I18nProvider>,
    );
  }

  it('관리자 표시가 있는 계정만 위쪽에 "관리자 페이지"(영어 설정에서도 한국어), 누르면 /admin', async () => {
    show({ uid: 'u1', admin: true });
    const link = screen.getByRole('link', { name: '관리자 페이지' });
    expect(link.getAttribute('href')).toBe('/admin');
    fireEvent.click(link);
    expect(window.location.pathname).toBe('/admin');
    expect(await screen.findByRole('alert')).toBeTruthy(); // 서버가 거부하면 거부 화면(권한은 서버가 정함)
    window.history.pushState({}, '', '/');
  });

  it.each([
    ['일반 계정', { uid: 'u2', admin: false }],
    ['표시 없는 계정', { uid: 'u3' }],
    ['로그아웃', null],
  ])('%s에는 보이지 않는다', (_name, user) => {
    show(user);
    expect(screen.queryByRole('link', { name: '관리자 페이지' })).toBeNull();
  });
});

describe('YouTube 주소로 기준 곡 (T36)', () => {
  const URL_ = 'https://youtu.be/dQw4w9WgXcQ?si=abc';
  const CONFIRM = {
    status: 'confirm' as const,
    videoId: 'dQw4w9WgXcQ',
    artist: 'Central Cee',
    title: 'Doja (Remastered)',
    ytTitle: 'Central Cee - Doja (Official Video)',
    channelTitle: 'Central Cee',
  };
  async function paste(url = URL_) {
    fireEvent.change(screen.getByLabelText('Describe the music you want'), {
      target: { value: url },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Make it' }));
    });
  }

  it('주소 → 확인 창(YouTube 제목·미리 채운 이름) → 이름을 고쳐 확인 → 그 곡으로 10곡 만들기', async () => {
    const api = fakeApi({
      checkLink: vi.fn(async () => CONFIRM),
      addFromLink: vi.fn(async () => ({ songId: 's-doja', lowInfo: false })),
    });
    await paste();
    expect(api.checkLink).toHaveBeenCalledWith('dQw4w9WgXcQ');
    expect(api.create).not.toHaveBeenCalled();
    const form = await screen.findByTestId('link-confirm');
    expect(form.textContent).toContain('YouTube video: Central Cee - Doja (Official Video)');
    expect(within(form).getByLabelText('Artist')).toHaveProperty('value', 'Central Cee');
    fireEvent.change(within(form).getByLabelText('Song'), { target: { value: ' Doja ' } });
    await act(async () => {
      fireEvent.click(within(form).getByRole('button', { name: 'Make a set from this song' }));
    });
    expect(api.addFromLink).toHaveBeenCalledWith({
      videoId: 'dQw4w9WgXcQ',
      artist: 'Central Cee',
      title: 'Doja',
    });
    expect(api.createFromSong).toHaveBeenCalledWith(
      { seedSongId: 's-doja', count: 10, include: { live: false, cover: false, remix: false } },
      'en',
    );
    expect(await screen.findByRole('heading', { name: 'Your set' })).toBeTruthy();
    expect(screen.queryByTestId('link-confirm')).toBeNull();
  });

  it('이미 아는 영상이면 확인 창 없이 바로 만들고, 음악 영상이 아니면 안내', async () => {
    const api = fakeApi({
      checkLink: vi.fn(async () => ({ status: 'known' as const, songId: 's-1', lowInfo: false })),
    });
    await paste();
    expect(api.createFromSong).toHaveBeenCalledWith(
      expect.objectContaining({ seedSongId: 's-1' }),
      'en',
    );
    cleanup();
    const other = fakeApi(); // 기본: not_music
    await paste('youtube.com/watch?v=dQw4w9WgXcQ');
    expect((await screen.findByTestId('link-note')).textContent).toMatch(/can't be played here/);
    expect(other.createFromSong).not.toHaveBeenCalled();
  });

  it('정보가 적은 곡이면(이미 있거나 새로 넣어도) 그 곡으로 만들고, 영상 제목·채널(YouTube 출처)과 정확도 안내, 자세한 이유는 막힘 (T38)', async () => {
    const lowInfoResult = ok(
      [1, 2, 3].map((n) => item(n)),
      {
        seed: {
          artist: '',
          title: '',
          lowInfo: { videoTitle: 'A.B.S.Chanel · Lil Thug', channelTitle: 'The Hustle Beats' },
        },
      },
    );
    const api = fakeApi({
      checkLink: vi.fn(async () => CONFIRM),
      addFromLink: vi.fn(async () => ({ songId: 'li-1', lowInfo: true })),
      createFromSong: vi.fn(async () => lowInfoResult),
    });
    await paste();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Make a set from this song' }));
    });
    expect(api.createFromSong).toHaveBeenCalledWith(
      expect.objectContaining({ seedSongId: 'li-1', count: 10 }),
      'en',
    );
    expect(
      await screen.findByText(/Based on video: A\.B\.S\.Chanel · Lil Thug · The Hustle Beats/),
    ).toBeTruthy();
    expect(screen.getByText('(Video title and channel: YouTube)')).toBeTruthy();
    expect(screen.getByText(/may be less accurate/)).toBeTruthy();
    // 사용자가 확인 창에 쓴 이름은 결과에 나오지 않는다
    expect(document.body.textContent).not.toMatch(/Doja \(Remastered\)/);
    const explainBtn = screen.getByRole('button', { name: 'More detail' });
    expect(explainBtn.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText(/aren't available for songs with little info/)).toBeTruthy();
    fireEvent.click(explainBtn);
    expect(api.explain).not.toHaveBeenCalled();
    cleanup();
    const known = fakeApi({
      checkLink: vi.fn(async () => ({ status: 'known' as const, songId: 'li-1', lowInfo: true })),
      createFromSong: vi.fn(async () => lowInfoResult),
    });
    await paste();
    expect(known.createFromSong).toHaveBeenCalledWith(
      expect.objectContaining({ seedSongId: 'li-1' }),
      'en',
    );
    expect(await screen.findByText(/may be less accurate/)).toBeTruthy();
  });

  it('주소 한도를 다 쓰면 주소 한도 문구, 취소하면 확인 창이 닫힌다, 로그인 전엔 서버를 부르지 않는다', async () => {
    fakeApi({
      checkLink: vi.fn(async () => {
        throw new ApiError('resource-exhausted', {
          reason: 'limit',
          scope: 'user',
          counter: 'links',
          resetAt: '2026-12-01T08:00:00Z',
        });
      }),
    });
    await paste();
    expect((await screen.findByRole('alert')).textContent).toMatch(/used today's YouTube links/);
    cleanup();
    fakeApi({ checkLink: vi.fn(async () => CONFIRM) });
    await paste();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('link-confirm')).toBeNull();
    cleanup();
    const out = fakeApi({}, false);
    await paste();
    expect(out.checkLink).not.toHaveBeenCalled();
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
  });

  it('이름으로 못 찾으면(notFound) 안내하고 확인 창은 남겨 이름을 고쳐 다시 누를 수 있다', async () => {
    let tries = 0;
    const api = fakeApi({
      checkLink: vi.fn(async () => CONFIRM),
      addFromLink: vi.fn(async () => {
        if (++tries === 1) throw new ApiError('failed-precondition', { reason: 'notFound' });
        return { songId: 's-doja', lowInfo: false };
      }),
    });
    await paste();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Make a set from this song' }));
    });
    expect((await screen.findByRole('alert')).textContent).toMatch(/couldn't find a song/);
    const form = screen.getByTestId('link-confirm');
    fireEvent.change(within(form).getByLabelText('Song'), { target: { value: 'Doja' } });
    await act(async () => {
      fireEvent.click(within(form).getByRole('button', { name: 'Make a set from this song' }));
    });
    expect(api.addFromLink).toHaveBeenLastCalledWith({
      videoId: 'dQw4w9WgXcQ',
      artist: 'Central Cee',
      title: 'Doja',
    });
    expect(api.createFromSong).toHaveBeenCalled();
  });

  it('음악 정보 서버 장애(sourceDown)면 잠시 뒤 다시 하라는 안내, 확인 창은 남는다 (D-069)', async () => {
    fakeApi({
      checkLink: vi.fn(async () => CONFIRM),
      addFromLink: vi.fn(async () => {
        throw new ApiError('failed-precondition', { reason: 'sourceDown' });
      }),
    });
    await paste();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Make a set from this song' }));
    });
    expect((await screen.findByRole('alert')).textContent).toBe(
      "We can't reach our music info service right now. Please try again in a little while.",
    );
    expect(screen.getByTestId('link-confirm')).toBeTruthy();
  });

  it('문장 속 주소는 평소처럼 문장으로 만든다', async () => {
    const api = fakeApi();
    await paste('songs like https://youtu.be/dQw4w9WgXcQ');
    expect(api.checkLink).not.toHaveBeenCalled();
    expect(api.create).toHaveBeenCalled();
  });
});

describe('곡을 못 찾으면 이름으로 YouTube 검색 (T37)', () => {
  async function ask(text = '10 songs like Hidden Track by Unlisted Singer') {
    fireEvent.change(screen.getByLabelText('Describe the music you want'), {
      target: { value: text },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Make it' }));
    });
  }
  const notFound = {
    ok: false as const,
    reason: 'seed_not_found' as const,
    seed: { artist: 'Unlisted Singer', title: 'Hidden Track' },
  };

  it('못 찾음 안내 안의 버튼으로 검색 → YouTube 출처 결과 → 고르면 주소 확인 흐름', async () => {
    const api = fakeApi({
      create: vi.fn(async () => notFound),
      searchSeed: vi.fn(async () => ({
        status: 'results' as const,
        items: [
          { videoId: 'fakeSrch001', ytTitle: 'Unlisted Singer - Hidden Track', channelTitle: 'Up' },
          { videoId: 'fakeSrch002', ytTitle: 'Hidden Track (Live)', channelTitle: 'Fan' },
        ],
      })),
      checkLink: vi.fn(async () => ({ status: 'not_music' as const })),
    });
    await ask();
    expect(api.searchSeed).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Search YouTube' }));
    });
    expect(api.searchSeed).toHaveBeenCalledWith({
      artist: 'Unlisted Singer',
      title: 'Hidden Track',
    });
    expect(screen.getByText('(Search results: YouTube)')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Hidden Track \(Live\)/ }));
    });
    expect(api.checkLink).toHaveBeenCalledWith('fakeSrch002');
  });

  it('한도를 다 쓰면 주소를 붙여 넣으라는 안내, 곡 목록에 있으면 바로 그 곡으로 만든다, 다른 실패에는 버튼이 없다', async () => {
    fakeApi({
      create: vi.fn(async () => notFound),
      searchSeed: vi.fn(async () => ({ status: 'paste_link' as const })),
    });
    await ask();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Search YouTube' }));
    });
    expect(screen.getByText(/No more searches today/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Search YouTube' })).toBeNull();
    cleanup();
    const known = fakeApi({
      create: vi.fn(async () => notFound),
      searchSeed: vi.fn(async () => ({ status: 'known' as const, songId: 's-hidden' })),
    });
    await ask();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Search YouTube' }));
    });
    expect(known.createFromSong).toHaveBeenCalledWith(
      expect.objectContaining({ seedSongId: 's-hidden' }),
      'en',
    );
    cleanup();
    fakeApi({ create: vi.fn(async () => ({ ok: false as const, reason: 'no_output' as const })) });
    await ask('something nice');
    expect(screen.queryByRole('button', { name: 'Search YouTube' })).toBeNull();
  });

  it('간단 모드에서 곡 이름만 쳐서 형식을 못 읽으면 형식 안내 대신 그 글로 찾아보기, AI가 곡이 없다고 하면 안내 + 버튼 (D-068)', async () => {
    const api = fakeApi({
      create: vi.fn(async () => ({ ok: false as const, reason: 'not_understood' as const })),
    });
    await ask('  wrapped around finger ');
    expect(screen.getByRole('status').textContent).toContain(
      '“wrapped around finger” isn’t in our song list yet. Look it up on YouTube?',
    );
    expect(screen.queryByText(/Right now we can only read/)).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Search YouTube' }));
    });
    expect(api.searchSeed).toHaveBeenCalledWith({ artist: '', title: 'wrapped around finger' });
    cleanup();
    const ai = fakeApi({
      create: vi.fn(async () => ({ ok: false as const, reason: 'no_seed' as const })),
    });
    await ask('wrapped around finger');
    expect(screen.getByRole('alert').textContent).toContain('We need one song to start from');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Search YouTube' }));
    });
    expect(ai.searchSeed).toHaveBeenCalledWith({ artist: '', title: 'wrapped around finger' });
  });
});
