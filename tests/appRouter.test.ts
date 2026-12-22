import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getAppRoutePath, parseAppRoute } from '../src/utils/appRouter';

describe('app route parsing', () => {
  it('defaults the root and unknown paths to Today', () => {
    assert.deepEqual(parseAppRoute('/'), { name: 'today' });
    assert.deepEqual(parseAppRoute('/not-a-route'), { name: 'today' });
  });

  it('parses all top-level destinations', () => {
    for (const [path, name] of [
      ['/today', 'today'],
      ['/diary', 'diary'],
      ['/progress', 'progress'],
      ['/rewards', 'rewards'],
      ['/more', 'more'],
    ] as const) {
      assert.deepEqual(parseAppRoute(path), { name });
    }
  });

  it('parses dated diary routes and rejects malformed dates', () => {
    assert.deepEqual(parseAppRoute('/diary/2026-12-22'), { name: 'diary', date: '2026-12-22' });
    assert.deepEqual(parseAppRoute('/diary/not-a-date'), { name: 'today' });
    assert.deepEqual(parseAppRoute('/diary/2026-02-30'), { name: 'today' });
    assert.deepEqual(parseAppRoute('/diary/2026-13-01'), { name: 'today' });
    assert.equal(getAppRoutePath({ name: 'diary', date: '2026-02-30' }), '/diary');
  });

  it('parses nested destinations', () => {
    assert.deepEqual(parseAppRoute('/progress/weekly'), { name: 'progress-weekly' });
    assert.deepEqual(parseAppRoute('/progress/benchmarks'), { name: 'progress-benchmarks' });
    assert.deepEqual(parseAppRoute('/progress/load'), { name: 'progress-load' });
    assert.deepEqual(parseAppRoute('/rewards/store'), { name: 'rewards-store' });
    assert.deepEqual(parseAppRoute('/more/equipment'), { name: 'more-equipment' });
    assert.deepEqual(parseAppRoute('/more/backup'), { name: 'more-backup' });
    assert.deepEqual(parseAppRoute('/more/guide'), { name: 'more-guide' });
    assert.deepEqual(parseAppRoute('/more/account'), { name: 'more-account' });
  });

  it('round-trips every supported route', () => {
    const routes = [
      { name: 'today' }, { name: 'diary' }, { name: 'diary', date: '2026-12-22' },
      { name: 'progress' }, { name: 'progress-weekly' }, { name: 'progress-benchmarks' },
      { name: 'progress-load' }, { name: 'rewards' }, { name: 'rewards-store' },
      { name: 'more' }, { name: 'more-equipment' }, { name: 'more-backup' },
      { name: 'more-guide' }, { name: 'more-account' },
    ] as const;
    for (const route of routes) {
      assert.deepEqual(parseAppRoute(getAppRoutePath(route)), route);
    }
  });

  it('normalizes trailing slashes', () => {
    assert.deepEqual(parseAppRoute('/progress/'), { name: 'progress' });
  });
});
