import { internalHref } from './relayschema.mjs';

export const HYDRA_ORIGIN = 'https://hydra-olive-one.vercel.app';
export const PLAY_MOVIE = 'ent_play_movie';
export const MOVIE_PROMPT = 'For an explicit Hydra movie playback request, use hydra_ent_play_movie with the title, or current:true when asked to play the movie on the open detail page. Ask which movie if the result is ambiguous. If playback is unavailable, use hydra_ent_open_title and say where to press Play. Never send a player URL to the browser or claim the movie has started.';

const LAYOUT_TABS = new Set(['businesses', 'general', 'notifications', 'agent', 'entertainment', 'fitness', 'connections']);

export function moviePage(pathname) {
  if (typeof pathname !== 'string') return null;
  const match = /^\/(?:dev\/)?entertainment\/movie\/([1-9][0-9]{0,8})\/?$/.exec(pathname);
  return match?.[0] === pathname ? { path: pathname, id: Number(match[1]) } : null;
}

/** An official player link must never go to an OS browser launcher. */
export function isHydraPlayerUrl(link) {
  try {
    const url = new URL(link);
    if (url.origin !== HYDRA_ORIGIN && url.origin !== HYDRA_ORIGIN.replace('https:', 'http:')) return false;
    // Only ASCII route segments matter; a malformed escape in a later segment must not unblock the route.
    const path = url.pathname.replace(/%([\da-f]{2})/gi, (_, byte) => String.fromCharCode(Number.parseInt(byte, 16)));
    return /^\/+(?:dev\/+)?entertainment\/+play(?:\/|$)/i.test(path);
  } catch {
    return false;
  }
}

/** A relay plays on the originating live surface. Routines and Mac sub-turns do not present movies. */
export function relayMoviePlayback(turn, { emit, signal }) {
  if (!['web', 'phone', 'desktop'].includes(turn.surface) || turn.parentTurnId || turn.context?.moviePlayback !== 1) return undefined;
  let requested = false;
  return (ctx) => {
    const live = signal && ctx?.signal ? AbortSignal.any([signal, ctx.signal]) : signal ?? ctx?.signal;
    return {
      page: moviePage(turn.context?.path),
      signal: live,
      apply(action) {
        live?.throwIfAborted();
        if (requested) throw new Error('This turn already requested the Hydra movie player.');
        emit({ type: 'ui', action });
        requested = true;
        return 'I sent a request to open the player in your Hydra window. You may need to press Play.';
      },
    };
  };
}

/** Private sidecar-to-shell messages, never callable from the WebView bridge. */
export function createMoviePlayerBridge(send, { timeout = 1500 } = {}) {
  let nextId = 0;
  const pending = new Map();
  function request(type, signal, data) {
    signal?.throwIfAborted();
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const complete = (value, error) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        pending.delete(id);
        if (error) reject(error);
        else resolve(value);
      };
      const abort = () => complete(null, signal.reason);
      const timer = setTimeout(() => complete(null), timeout);
      pending.set(id, { type, complete });
      signal?.addEventListener('abort', abort, { once: true });
      send({ type, id, ...data });
    });
  }
  return {
    async page(signal) {
      const result = await request('movie_page', signal);
      return moviePage(result?.pathname);
    },
    async context(signal) {
      const result = await request('movie_page', signal);
      const pathname = result?.pathname;
      const path = typeof pathname === 'string' && !/[?#]/.test(pathname) && internalHref.safeParse(pathname).success ? pathname : null;
      if (path === '/settings' || path === '/settings/') {
        const tab = result.layoutTab;
        // An older shell reported only the pathname. Ask for the named tab instead of editing the wrong one.
        if (!LAYOUT_TABS.has(tab)) return { path: null, movie: null };
        return { path: tab === 'businesses' ? '/settings' : `/settings?tab=${tab}`, movie: null };
      }
      return { path, movie: moviePage(path) };
    },
    async play(action, signal, page) {
      const result = await request('movie_play', signal, {
        action, ...(action.current && { expectedPath: page?.path }), deadlineMs: Date.now() + timeout,
      });
      if (result?.status === 'requested') return 'I requested the movie player in the Hydra app. You may need to press Play.';
      if (result?.status === 'page_changed') throw new Error('That movie detail is no longer open in Hydra. Open it again or ask for the movie by name.');
      throw new Error('I could not open the movie player in Hydra.');
    },
    answer(message) {
      const request = pending.get(message.id);
      if (request?.type === message.request) request.complete(message);
    },
  };
}
