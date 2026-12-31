import { StrictMode } from 'react';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RadioWidget from './RadioWidget';
import * as artists from './artist';
import * as core from './core';
import { useArtistUrl, useStationSearch } from './queries';
import { createPlayer } from './player';
import { artistProfile, resolveArtist, trackCredit } from './artist';
import { uniqueStations, validStation } from './core';

class BroadcastChannelStub {
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(public name: string) {}
  postMessage() {}
  close() {}
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {
    return false;
  }
}
vi.stubGlobal('BroadcastChannel', BroadcastChannelStub);

const json = (data: unknown) => ({ ok: true, json: async () => data });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.stubGlobal('BroadcastChannel', BroadcastChannelStub);
});

describe('radio queries', () => {
  const station = { id: 'b', name: 'B', url: 'https://b.test/stream' };

  it('keeps the 32 most recently used searches and revalidates stale results in place', async () => {
    const search = vi.spyOn(core, 'searchStations').mockResolvedValue([station]);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const { result, rerender } = renderHook(q => useStationSearch(q, true), { initialProps: 'station-0' });
    await act(async () => {});
    for (let i = 1; i < 32; i++) {
      await act(async () => rerender('station-' + i));
    }
    rerender('station-0');
    expect(search).toHaveBeenCalledTimes(32);
    await act(async () => rerender('station-32'));
    rerender('station-0');
    expect(search).toHaveBeenCalledTimes(33);
    await act(async () => rerender('station-1'));
    expect(search).toHaveBeenCalledTimes(34);
    clock.mockReturnValue(301000);
    search.mockResolvedValueOnce([]);
    rerender('station-0');
    expect(result.current).toEqual({ data: [station], isFetching: true, isError: false });
    await act(async () => {});
    expect(result.current.data).toEqual([]);
  });

  it.each(['reject', 'resolve'])('ignores late %s after a newer search succeeds', async (outcome) => {
    let finish!: () => void;
    const search = vi.spyOn(core, 'searchStations')
      .mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = () => outcome === 'reject' ? reject(new DOMException('Cancelled', 'AbortError')) : resolve([]);
      }))
      .mockResolvedValue([station]);
    const old = 'old-' + outcome;
    const { result, rerender } = renderHook(q => useStationSearch(q, true), { initialProps: old });
    rerender('new-' + outcome);
    await act(async () => {});
    expect(result.current.data).toEqual([station]);
    expect(search.mock.calls[0][1]?.aborted).toBe(true);
    await act(async () => finish());
    expect(result.current).toEqual({ data: [station], isError: false, isFetching: false });
    rerender(old);
    await act(async () => {});
    expect(search).toHaveBeenCalledTimes(3);
    expect(result.current.data).toEqual([station]);
  });

  it('reports current search failures and clears the error when disabled', async () => {
    vi.spyOn(core, 'searchStations').mockRejectedValue(new Error('offline'));
    const { result, rerender } = renderHook(enabled => useStationSearch('offline', enabled), { initialProps: true });
    await act(async () => {});
    expect(result.current).toEqual({ data: [], isFetching: false, isError: true });
    rerender(false);
    expect(result.current).toEqual({ data: [], isFetching: false, isError: false });
  });

  it('keeps the 256 most recently used artist lookups, including missing profiles', async () => {
    const resolve = vi.spyOn(artists, 'resolveArtist').mockResolvedValue(null);
    const { rerender } = renderHook(name => useArtistUrl(name, true), { initialProps: 'profile-0' });
    await act(async () => {});
    for (let i = 1; i < 256; i++) {
      await act(async () => rerender('profile-' + i));
    }
    rerender('profile-0');
    expect(resolve).toHaveBeenCalledTimes(256);
    await act(async () => rerender('profile-256'));
    rerender('profile-0');
    expect(resolve).toHaveBeenCalledTimes(257);
    await act(async () => rerender('profile-1'));
    expect(resolve).toHaveBeenCalledTimes(258);
  });

  it('hides the previous artist until the new profile resolves and reuses cached profiles', async () => {
    let finish!: (url: string) => void;
    const resolve = vi.spyOn(artists, 'resolveArtist').mockResolvedValueOnce('url-A')
      .mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const { result, rerender } = renderHook(name => useArtistUrl(name, true), { initialProps: 'Artist A' });
    await act(async () => {});
    expect(result.current).toBe('url-A');
    rerender('Artist B');
    expect(result.current).toBeNull();
    await act(async () => finish('url-B'));
    expect(result.current).toBe('url-B');
    rerender('Artist A');
    expect(result.current).toBe('url-A');
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('keeps the link empty if the current artist lookup and retry fail', async () => {
    vi.useFakeTimers();
    try {
      const resolve = vi.spyOn(artists, 'resolveArtist').mockResolvedValueOnce('url-C')
        .mockRejectedValue(new Error('offline'));
      const { result, rerender } = renderHook(name => useArtistUrl(name, true), { initialProps: 'Artist C' });
      await act(async () => {});
      expect(result.current).toBe('url-C');
      rerender('Artist D');
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(resolve).toHaveBeenCalledTimes(3);
      expect(result.current).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('RadioWidget station helpers', () => {
  it('validates https stations and deduplicates by id and url', () => {
    expect(validStation({ id: 'a', name: 'A', url: 'https://x.test/stream.mp3' })).toBe(true);
    expect(validStation({ id: 'a', name: 'A', url: 'http://x.test/stream.mp3' })).toBe(false);
    expect(validStation({ id: 'a', name: 'A', url: 'https://u:p@x.test/s' })).toBe(false);
    expect(validStation({ name: 'A', url: 'https://x.test/s' })).toBe(false);
    expect(validStation(null)).toBe(false);

    const a = { id: 'a', name: 'A', url: 'https://x.test/a' };
    const sameById = { id: 'a', name: 'A2', url: 'https://x.test/b' };
    const sameByUrl = { id: 'b', name: 'B', url: 'https://x.test/a' };
    const c = { id: 'c', name: 'C', url: 'https://x.test/c' };
    expect(uniqueStations([a, sameById, sameByUrl, c])).toEqual([a, c]);
  });
});

describe('RadioWidget artist credits', () => {
  it('separates only a credited artist and accepts direct artist destinations, never track or search links', () => {
    expect(trackCredit({ title: 'AC-DC - Thunderstruck' })).toEqual({
      artist: 'AC-DC',
      title: 'Thunderstruck',
    });
    expect(trackCredit({ artist: 'AC-DC', title: 'Live - Part Two' })).toEqual({
      artist: 'AC-DC',
      title: 'Live - Part Two',
    });
    expect(trackCredit({ title: 'Unstructured broadcast' }).artist).toBe('');
    expect(trackCredit(null).artist).toBe('');

    const spotify = 'https://open.spotify.com/artist/5V8x0GqH9GCBPl1fYeOhuB';
    const bandcamp = 'https://davdralleon.bandcamp.com/';
    const relation = (type: string, resource: string) => ({ type, url: { resource } });
    expect(artistProfile([relation('bandcamp', bandcamp), relation('free streaming', spotify)])).toBe(
      spotify,
    );
    expect(
      artistProfile([
        relation('free streaming', 'https://open.spotify.com/track/5V8x0GqH9GCBPl1fYeOhuB'),
        relation('free streaming', 'https://open.spotify.com/search/Dav'),
        relation('bandcamp', `${bandcamp}track/song`),
        relation('official homepage', 'javascript:alert(1)'),
      ]),
    ).toBeNull();
    expect(artistProfile([relation('bandcamp', bandcamp)])).toBe(bandcamp);
  });

  it('resolves exact artist profiles, rejects ambiguity, and falls back after an unavailable provider', async () => {
    localStorage.setItem('antares.radio.artistRequestAt', JSON.stringify(Date.now()));
    const apple = 'https://music.apple.com/us/artist/hello-meteor/1080606463';
    const row = { wrapperType: 'artist', artistName: 'Hello Meteor', artistLinkUrl: `${apple}?uo=4` };
    const fetch = vi.fn().mockResolvedValueOnce(json({ results: [row] }));
    vi.stubGlobal('fetch', fetch);
    expect(await resolveArtist('Hello Meteor')).toBe(apple);
    const request = new URL(fetch.mock.calls[0][0] as string);
    expect(request.searchParams.get('entity')).toBe('musicArtist');
    expect(request.searchParams.get('term')).toBe('Hello Meteor');
    expect(fetch).toHaveBeenCalledTimes(1);

    fetch.mockResolvedValueOnce(
      json({
        results: [
          row,
          { ...row, artistLinkUrl: 'https://music.apple.com/us/artist/hello-meteor/2' },
        ],
      }),
    );
    expect(await resolveArtist('Hello Meteor')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);

    const id = '08d6699f-ec17-434c-a922-3684531840d1';
    const spotify = 'https://open.spotify.com/artist/5V8x0GqH9GCBPl1fYeOhuB';
    fetch
      .mockRejectedValueOnce(new Error('Apple unavailable'))
      .mockResolvedValueOnce(json({ artists: [{ name: 'Dav Dralleon', id, score: 100 }] }))
      .mockResolvedValueOnce(
        json({ relations: [{ type: 'free streaming', url: { resource: spotify } }] }),
      );
    expect(await resolveArtist('Dav Dralleon')).toBe(spotify);
    expect(fetch.mock.calls.at(-1)?.[0]).toContain(`/artist/${id}?inc=url-rels`);
  });
});

describe('RadioWidget player lifecycle', () => {
  function mockAudio() {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.stubGlobal('AudioContext', undefined);
  }

  function mockMeter() {
    mockAudio();
    const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    const createAnalyser = vi.fn(() => ({
      ...node(),
      context: { sampleRate: 48000 },
      getFloatTimeDomainData: (data: Float32Array) => data.fill(0.25),
    }));
    const createSource = vi.fn(node);
    const createGain = vi.fn(() => ({ ...node(), gain: { value: 0 } }));
    const close = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('AudioContext', class {
      state = 'running';
      createAnalyser = createAnalyser;
      createMediaElementSource = createSource;
      createGain = createGain;
      resume = vi.fn().mockResolvedValue(undefined);
      suspend = vi.fn().mockResolvedValue(undefined);
      close = close;
    });
    return { createAnalyser, createSource, createGain, close };
  }

  it('reuses the analyser across stops while restoring the waveform and volume', async () => {
    const { createAnalyser, createGain, close } = mockMeter();
    const player = createPlayer();
    try {
      player.setVolume(37);
      await player.play();
      document.querySelector('audio')!.dispatchEvent(new Event('playing'));
      expect(player.waveform(3)).toEqual([0.5, 0.5, 0.5]);
      player.stop();
      player.stop();
      const analyser = createAnalyser.mock.results[0].value;
      expect(analyser.disconnect).toHaveBeenCalled();
      expect(player.waveform(3)).toEqual([0, 0, 0]);
      await player.play();
      document.querySelector('audio')!.dispatchEvent(new Event('playing'));
      expect(createAnalyser).toHaveBeenCalledTimes(1);
      expect(analyser.connect).toHaveBeenCalledTimes(2);
      expect(createGain.mock.results[1].value.gain.value).toBe(0.37);
      expect(player.waveform(3)).toEqual([0.5, 0.5, 0.5]);
      expect(close).not.toHaveBeenCalled();
    } finally {
      player.dispose();
    }
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('isolates station sources and leaves the analyser inactive during plain playback', async () => {
    const { createSource, createAnalyser } = mockMeter();
    const player = createPlayer();
    try {
      const pending = player.play({ id: 'a', name: 'A', url: 'https://a.test/stream' });
      const previous = document.querySelector('audio')!;
      await player.play({ id: 'b', name: 'B', url: 'https://b.test/stream' });
      await pending;
      previous.dispatchEvent(new Event('error'));
      expect(createSource.mock.results[0].value.disconnect).toHaveBeenCalledTimes(1);
      expect(createSource.mock.results[1].value.disconnect).not.toHaveBeenCalled();
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
      document.querySelector('audio')!.dispatchEvent(new Event('error'));
      expect(createSource.mock.results[1].value.disconnect).toHaveBeenCalledTimes(1);
      expect(player.meterMode.get()).toBe('activity');
      const plain = document.querySelector('audio')!;
      plain.dispatchEvent(new Event('playing'));
      expect(plain.src).toBe('https://b.test/stream');
      expect(player.status.get()).toBe('live');
      expect(player.waveform(3)).toEqual([0, 0, 0]);
      expect(createAnalyser).toHaveBeenCalledTimes(1);
    } finally {
      player.dispose();
    }
  });

  async function startLiveStream() {
    mockAudio();
    const player = createPlayer();
    await player.play();
    const media = document.querySelector('audio')!;
    media.dispatchEvent(new Event('playing'));
    expect(player.status.get()).toBe('live');
    return { player, media };
  }

  it('remembers only the 32 most recently used streams that need plain playback', async () => {
    mockAudio();
    let attempts = 0;
    vi.stubGlobal('AudioContext', class {
      constructor() {
        attempts++;
        throw new Error('Audio analysis unavailable');
      }
    });
    const player = createPlayer();
    const play = async (id: number) => {
      await player.play({ id: String(id), name: 'Test', url: `https://radio.test/${id}` });
      const media = document.querySelector('audio')!;
      media.dispatchEvent(new Event('playing'));
      expect(player.status.get()).toBe('live');
      expect(player.meterMode.get()).toBe('activity');
    };
    try {
      for (let i = 0; i < 32; i++) await play(i);
      await play(0);
      expect(attempts).toBe(32);
      await play(32);
      await play(0);
      expect(attempts).toBe(33);
      await play(1);
      expect(attempts).toBe(34);
    } finally {
      player.dispose();
    }
  });

  it('does not autoplay on mount and releases the stream on dispose, ignoring late media events', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    mockAudio();

    const player = createPlayer();
    expect(player.status.get()).toBe('paused');
    expect(document.querySelector('audio')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    await player.play();
    const media = document.querySelector('audio');
    expect(media).not.toBeNull();
    media!.dispatchEvent(new Event('playing'));
    expect(player.status.get()).toBe('live');

    player.dispose();
    expect(document.querySelector('audio')).toBeNull();
    expect(media!.hasAttribute('src')).toBe(false);
    media!.dispatchEvent(new Event('playing'));
    expect(player.status.get()).toBe('paused');
  });

  it('renders the status-bar widget without creating audio or fetching', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { container } = render(<RadioWidget />);
    expect(container.querySelector('.antares-radio-bar')).not.toBeNull();
    expect(document.querySelector('audio')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps playback working after StrictMode effect replays', async () => {
    mockAudio();
    const { getByRole, unmount } = render(
      <StrictMode>
        <RadioWidget />
      </StrictMode>,
    );
    await act(async () => {
      fireEvent.click(getByRole('button', { name: 'Reproducir radio' }));
    });
    expect(document.querySelector('audio')).not.toBeNull();
    unmount();
    expect(document.querySelector('audio')).toBeNull();
  });

  it('reconnects the same station after a stall instead of stopping', async () => {
    vi.useFakeTimers();
    try {
      const { player, media } = await startLiveStream();
      const stationUrl = media.src;

      media.dispatchEvent(new Event('waiting'));
      expect(player.status.get()).toBe('connecting');
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(3_000);

      const retried = document.querySelector('audio');
      expect(retried).not.toBeNull();
      expect(retried).not.toBe(media);
      expect(retried!.src).toBe(stationUrl);
      expect(player.status.get()).toBe('connecting');

      retried!.dispatchEvent(new Event('playing'));
      expect(player.status.get()).toBe('live');

      player.dispose();
      expect(document.querySelector('audio')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops with error once reconnect attempts are exhausted', async () => {
    vi.useFakeTimers();
    try {
      const { player } = await startLiveStream();

      for (let attempt = 0; attempt < 2; attempt++) {
        const dead = document.querySelector('audio')!;
        dead.dispatchEvent(new Event('error'));
        await vi.advanceTimersByTimeAsync(3_000);
        expect(document.querySelector('audio')).not.toBe(dead);
        expect(player.status.get()).toBe('connecting');
      }

      document.querySelector('audio')!.dispatchEvent(new Event('error'));
      expect(player.status.get()).toBe('error');
      expect(document.querySelector('audio')).toBeNull();

      player.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
