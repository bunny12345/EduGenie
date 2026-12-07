import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';

export const StudentPageCacheContext = createContext(null);

// Owned by one mounted student dashboard, never by browser storage or a module singleton.
export function createStudentPageCache() {
  const entries = new Map();
  const listeners = new Set();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    peek: (key) => entries.get(key)?.data,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load(key, fetcher, { force = false } = {}) {
      const previous = entries.get(key);
      if (!force && previous?.pending) return previous.pending;
      const entry = { data: previous?.data };
      entries.set(key, entry);
      const currentResult = () => {
        const current = entries.get(key);
        if (current.pending) return current.pending;
        if (current.error) throw current.error;
        return current.data;
      };
      entry.pending = Promise.resolve().then(fetcher).then((data) => {
        if (entries.get(key) !== entry) return currentResult();
        if (data?.success === false) throw new Error(data.error || 'Unable to load student page.');
        entry.data = data;
        notify();
        return data;
      }).catch((error) => {
        if (entries.get(key) !== entry) return currentResult();
        entry.error = error;
        throw error;
      }).finally(() => { entry.pending = null; });
      return entry.pending;
    },
  };
}

export function useStudentPageData(key, fallback = null) {
  const shared = useContext(StudentPageCacheContext);
  const local = useMemo(createStudentPageCache, [key]);
  const cache = shared && key ? shared : local;
  const data = useSyncExternalStore(cache.subscribe, () => cache.peek(key));
  const load = useCallback((fetcher, options) => cache.load(key, fetcher, options), [cache, key]);
  return [data ?? fallback, load];
}

export async function preloadStudentPages(tasks, isActive) {
  const queue = [...tasks];
  async function worker() {
    while (isActive() && queue.length) {
      const [name, load] = queue.shift();
      try { await load(); }
      catch { console.warn(`Student page preload failed: ${name}. It will retry when opened.`); }
    }
  }
  await Promise.all([worker(), worker()]);
}
