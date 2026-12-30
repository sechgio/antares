import { useEffect, useState } from 'react';
import { fetchJson, searchStations, type Station } from './core';
import { resolveArtist, type IcecastStatus } from './artist';

export function useIcecastMetadata(
  endpoint: string | undefined,
  active: boolean,
): IcecastStatus | null {
  const [data, setData] = useState<IcecastStatus | null>(null);
  useEffect(() => {
    if (!active || !endpoint) return;
    const ctrl = new AbortController();
    let stopped = false;
    const load = async (attempt: number) => {
      try {
        const json = (await fetchJson(endpoint, ctrl.signal)) as IcecastStatus;
        if (!stopped) setData(json);
      } catch {
        if (ctrl.signal.aborted || stopped) return;
        if (attempt < 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 1000));
          if (!stopped) void load(attempt + 1);
        }
      }
    };
    void load(0);
    const id = window.setInterval(() => void load(0), 25000);
    return () => {
      stopped = true;
      ctrl.abort();
      window.clearInterval(id);
    };
  }, [endpoint, active]);
  return data;
}

function remember<T>(cache: Map<string, T>, key: string, value: T, limit: number) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
}

const MAX_ARTISTS = 256;
const artistCache = new Map<string, string | null>();

export function useArtistUrl(artist: string, enabled: boolean): string | null {
  const [profile, setProfile] = useState(() => ({ artist, url: artistCache.get(artist) ?? null }));
  useEffect(() => {
    if (!enabled || !artist) return;
    const cached = artistCache.get(artist);
    if (cached !== undefined) {
      remember(artistCache, artist, cached, MAX_ARTISTS);
      setProfile({ artist, url: cached });
      return;
    }
    const ctrl = new AbortController();
    let cancelled = false;
    const run = async (attempt: number) => {
      try {
        const href = await resolveArtist(artist, ctrl.signal);
        if (!cancelled) {
          remember(artistCache, artist, href, MAX_ARTISTS);
          setProfile({ artist, url: href });
        }
      } catch {
        if (ctrl.signal.aborted || cancelled) return;
        if (attempt < 1) {
          await new Promise((resolve) => window.setTimeout(resolve, 3000));
          if (!cancelled) void run(attempt + 1);
        }
      }
    };
    void run(0);
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [artist, enabled]);
  return profile.artist === artist ? profile.url : null;
}

const MAX_SEARCHES = 32;
const searchCache = new Map<string, { at: number; data: Station[] }>();

export function useStationSearch(query: string, enabled: boolean) {
  const [state, setState] = useState<{ data: Station[]; isFetching: boolean; isError: boolean }>({
    data: [],
    isFetching: false,
    isError: false,
  });
  useEffect(() => {
    if (!enabled) {
      setState({ data: [], isFetching: false, isError: false });
      return;
    }
    const hit = searchCache.get(query);
    if (hit && Date.now() - hit.at < 300000) {
      remember(searchCache, query, hit, MAX_SEARCHES);
      setState({ data: hit.data, isFetching: false, isError: false });
      return;
    }
    const ctrl = new AbortController();
    setState({ data: hit?.data ?? [], isFetching: true, isError: false });
    async function search() {
      try {
        const data = await searchStations(query, ctrl.signal);
        if (ctrl.signal.aborted) return;
        remember(searchCache, query, { at: Date.now(), data }, MAX_SEARCHES);
        setState({ data, isFetching: false, isError: false });
      } catch {
        if (!ctrl.signal.aborted) setState({ data: [], isFetching: false, isError: true });
      }
    }
    void search();
    return () => ctrl.abort();
  }, [query, enabled]);
  return state;
}
