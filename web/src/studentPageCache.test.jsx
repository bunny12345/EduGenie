import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createStudentPageCache, preloadStudentPages, StudentPageCacheContext, useStudentPageData } from './studentPageCache';

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

test('opening during preload shares the request and a late response survives navigation', async () => {
  const cache = createStudentPageCache();
  const request = deferred();
  const fetcher = jest.fn(() => request.promise);
  const pending = cache.load('attendance', fetcher);
  expect(cache.load('attendance', fetcher)).toBe(pending);
  function Page() {
    const [data] = useStudentPageData('attendance');
    return <p>{data?.percentage ?? 'No snapshot'}</p>;
  }
  const view = render(<StudentPageCacheContext.Provider value={cache}><Page /></StudentPageCacheContext.Provider>);
  view.unmount();
  await act(async () => { request.resolve({ percentage: 95 }); await pending; });
  render(<StudentPageCacheContext.Provider value={cache}><Page /></StudentPageCacheContext.Provider>);
  expect(screen.getByText('95')).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(1);
  const nextAccount = createStudentPageCache();
  expect(nextAccount.peek('attendance')).toBeUndefined();
});

test('a post-action refresh cannot be overwritten by an older preload and failures keep the last good snapshot', async () => {
  const cache = createStudentPageCache();
  const old = deferred();
  const pending = cache.load('leave', () => old.promise);
  await cache.load('leave', async () => ({ requests: ['saved'] }), { force: true });
  old.resolve({ requests: [] });
  expect((await pending).requests).toEqual(['saved']);
  expect(cache.peek('leave').requests).toEqual(['saved']);
  await expect(cache.load('leave', async () => { throw new Error('offline'); })).rejects.toThrow('offline');
  expect(cache.peek('leave').requests).toEqual(['saved']);
  await cache.load('leave', async () => ({ requests: ['retried'] }));
  expect(cache.peek('leave').requests).toEqual(['retried']);
});

test('preloading runs at most two reads concurrently and stops scheduling after logout', async () => {
  let active = true;
  let running = 0;
  let maximum = 0;
  const gates = [deferred(), deferred(), deferred(), deferred()];
  const started = [];
  const tasks = gates.map((gate, index) => [String(index), async () => {
    started.push(index);
    maximum = Math.max(maximum, ++running);
    await gate.promise;
    running--;
  }]);
  const pending = preloadStudentPages(tasks, () => active);
  expect(started).toEqual([0, 1]);
  gates[0].resolve();
  await waitFor(() => expect(started).toEqual([0, 1, 2]));
  active = false;
  gates[1].resolve();
  gates[2].resolve();
  await pending;
  expect(started).toEqual([0, 1, 2]);
  expect(maximum).toBe(2);
});
