import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import { createStudentPageCache as createPageCache } from './studentPageCache';
import { listOwnerSchools } from './api';

export const OwnerPageData = createContext(null);
export const createOwnerPageData = createPageCache;

export function useOwnerSchoolDirectory(token) {
  const shared = useContext(OwnerPageData);
  const local = useMemo(createPageCache, [token]);
  const cache = shared || local;
  const schools = useSyncExternalStore(cache.subscribe, () => cache.peek('schools'));
  const refresh = useCallback(({ force = false } = {}) => cache.load('schools', async () => {
    const result = await listOwnerSchools(token);
    if (!Array.isArray(result?.schools)) throw new Error('The school directory returned an invalid response.');
    return result.schools;
  }, { force }), [cache, token]);
  return [schools, refresh];
}
