// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Coordinator } from '@uwdata/mosaic-core';
import { createAPIContext } from '@uwdata/vgplot';
import {
  ContribConnector, DashboardContext, formatInterval, parseInterval, ProgressOverlay, refreshControl
} from '../src/index.js';
import { parseRefresh } from '../src/refresh.js';

class FakeDB {
  async query() {}
  async getConnection() {
    return { query: async () => {}, insertArrowFromIPCStream: async () => {} };
  }
}

/**
 * Stub fetch, counting requests per query. Queries containing "fail" fail;
 * with `hold`, queries wait until released.
 */
function stubFetch({ hold = false } = {}) {
  const calls = [];
  const pending = new Map;
  const bodies = [];
  vi.stubGlobal('fetch', vi.fn((url, { body }) => {
    const request = JSON.parse(body);
    bodies.push(request);
    calls.push(request.query);
    if (request.query.includes('fail')) return Promise.resolve(new Response('boom', { status: 500 }));
    const respond = () => new Response(new Uint8Array(10));
    if (!hold) return Promise.resolve(respond());
    return new Promise(resolve => pending.set(request.query, () => resolve(respond())));
  }));
  const count = query => calls.filter(q => q === query).length;
  const release = async query => {
    await vi.waitFor(() => expect(pending.has(query)).toBe(true));
    pending.get(query)();
    pending.delete(query);
  };
  return { calls, count, release, pending, bodies };
}

function dashboard(spec) {
  const coordinator = new Coordinator(new ContribConnector({ db: new FakeDB() }), { logger: null });
  const ctx = new DashboardContext({ api: createAPIContext({ coordinator }) });
  return ctx.load({ ...spec, config: { sources: { trino: { url: 'http://trino/' } }, ...spec.config } });
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const contexts = [];
const track = ctx => (contexts.push(ctx), ctx);

beforeEach(() => {
  history.replaceState(null, '', '/dash.html');
  localStorage.clear();
});

afterEach(() => {
  contexts.splice(0).forEach(ctx => ctx.refresher.stop());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('intervals', () => {
  it('parse and format', () => {
    expect(['30s', '5m', '1h', '24h', '1d', '0.5s'].map(parseInterval)).toEqual([30_000, 300_000, 3_600_000, 86_400_000, 86_400_000, 500]);
    expect([null, false, 'off'].map(parseInterval)).toEqual([null, null, null]);
    expect(() => parseInterval('5 minutes')).toThrow(/Invalid refresh interval/);
    expect(() => parseInterval('0m')).toThrow(/Invalid refresh interval/);
    expect([60_000, 90_000, 86_400_000, null, 500].map(formatInterval)).toEqual(['1m', '90s', '24h', 'off', '0.5s']);
    expect([undefined, false, 'never', 'off', '2m'].map(parseRefresh)).toEqual([undefined, false, false, false, 120_000]);
  });
});

describe('refresher', () => {
  it('refreshes tables on the dashboard interval, their own rate, or never', async () => {
    const { count, bodies } = stubFetch();
    const ctx = track(dashboard({
      config: { refresh: { interval: '0.1s' } },
      data: {
        a: { type: 'trino', query: 'SELECT a' },
        fast: { type: 'trino', query: 'SELECT fast', refresh: '0.04s' },
        never: { type: 'trino', query: 'SELECT never', refresh: false },
        derived: { type: 'table', dependsOn: 'a', query: 'SELECT 1' }
      }
    }));
    await ctx.loaded;
    const reasons = [];
    ctx.addEventListener('progress', e => e.detail.name === 'derived' && reasons.push(e.detail.reason));
    await sleep(350);
    expect(count('SELECT a')).toBeGreaterThanOrEqual(3);
    expect(count('SELECT fast')).toBeGreaterThan(count('SELECT a'));
    expect(count('SELECT never')).toBe(1);
    expect(reasons).toContain('refresh');
    expect(bodies.every(body => !('refresh' in body))).toBe(true);
  });

  it('pauses everything when off, and refreshes on demand', async () => {
    const { count } = stubFetch();
    const ctx = track(dashboard({
      data: {
        a: { type: 'trino', query: 'SELECT a' },
        fast: { type: 'trino', query: 'SELECT fast', refresh: '0.03s' },
        never: { type: 'trino', query: 'SELECT never', refresh: false }
      }
    }));
    await ctx.loaded;
    expect(ctx.refresher.interval).toBe(null);
    await sleep(120);
    expect(count('SELECT fast')).toBe(1);

    await ctx.refresher.refreshNow();
    expect([count('SELECT a'), count('SELECT fast'), count('SELECT never')]).toEqual([2, 2, 1]);
    expect(ctx.refresher.lastRefresh).toBeLessThanOrEqual(Date.now());

    ctx.refresher.setInterval(60_000);
    await vi.waitFor(() => expect(count('SELECT fast')).toBeGreaterThan(2));
    expect(count('SELECT a')).toBe(2);
  });

  it('waits for running reloads instead of overlapping them', async () => {
    const { count, release } = stubFetch({ hold: true });
    const ctx = track(dashboard({
      params: { v: 1 },
      data: { t: { type: 'trino', debounce: 0, query: 'SELECT $v' } }
    }));
    await release('SELECT 1');
    await ctx.loaded;
    ctx.params.get('v').update(2);
    await vi.waitFor(() => expect(count('SELECT 2')).toBe(1));
    const refreshed = ctx.refresher.refreshNow();
    await sleep(50);
    expect(count('SELECT 2')).toBe(1);
    await release('SELECT 2');
    await vi.waitFor(() => expect(count('SELECT 2')).toBe(2));
    await release('SELECT 2');
    await refreshed;
    expect(ctx.refresher.running).toBe(false);
  });

  it('pauses while the page is hidden and catches up when shown', async () => {
    const { count } = stubFetch();
    let hidden = true;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    const ctx = track(dashboard({ config: { refresh: { interval: '0.03s' } }, data: { a: { type: 'trino', query: 'SELECT a' } } }));
    await ctx.loaded;
    await sleep(120);
    expect(count('SELECT a')).toBe(1);
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(count('SELECT a')).toBeGreaterThan(1));
  });

  it('reports failed refreshes and retries on the next tick', async () => {
    const { count } = stubFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = track(dashboard({ data: { bad: { type: 'trino', query: 'SELECT fail' } } }));
    await ctx.loaded.catch(() => {});
    const ends = [];
    ctx.refresher.addEventListener('refreshend', e => ends.push(e.detail));
    await ctx.refresher.refreshNow();
    expect(ends[0].error).toMatchObject({ tables: ['bad'] });
    expect(ends[0].error.message).toContain('boom');
    expect(ctx.refresher.error).toBe(ends[0].error);
    ctx.refresher.setInterval(parseInterval('0.03s'), { persist: false });
    await vi.waitFor(() => expect(count('SELECT fail')).toBeGreaterThan(2));
  });

  it('takes the interval from the URL, else the last choice, else the config', () => {
    stubFetch();
    const config = { refresh: { interval: '1m', intervals: ['1m', '5m'] } };
    const data = { a: { type: 'trino', query: 'SELECT a' } };
    expect(track(dashboard({ config, data })).refresher.interval).toBe(60_000);

    localStorage.setItem('mosaic-contrib-refresh:/dash.html', '5m');
    expect(track(dashboard({ config, data })).refresher.interval).toBe(300_000);

    history.replaceState(null, '', '/dash.html?refresh=off');
    expect(track(dashboard({ config, data })).refresher.interval).toBe(null);

    const ctx = track(dashboard({ config, data }));
    ctx.refresher.setInterval(300_000);
    expect(location.search).toBe('?refresh=5m');
    expect(localStorage.getItem('mosaic-contrib-refresh:/dash.html')).toBe('5m');
    expect(ctx.refresher.intervals).toEqual([60_000, 300_000]);
  });

  it('rejects invalid refresh options', () => {
    stubFetch();
    expect(() => dashboard({ data: { a: { type: 'trino', query: 'SELECT a', refresh: 'soon' } } })).toThrow(/Invalid refresh interval/);
  });
});

describe('refresh progress', () => {
  it('shows refreshes in the overlay only if configured', async () => {
    stubFetch();
    for (const progress of [false, true]) {
      const ctx = track(dashboard({ config: { refresh: { progress } }, data: { a: { type: 'trino', query: 'SELECT a' } } }));
      const overlay = new ProgressOverlay(ctx, { hideDelay: 10_000 });
      await ctx.loaded;
      overlay.hide();
      const shown = [];
      ctx.addEventListener('progress', () => shown.push(!overlay.element.hidden));
      await ctx.refresher.refreshNow();
      await sleep(0);
      expect(shown.includes(true)).toBe(progress);
      overlay.destroy();
    }
  });
});

describe('refresh control', () => {
  it('picks intervals, refreshes now, and shows state', async () => {
    const { count } = stubFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = track(dashboard({
      config: { refresh: { interval: '5m', intervals: ['1m', '5m', '1h'] } },
      data: { a: { type: 'trino', query: 'SELECT a' }, bad: { type: 'trino', query: 'SELECT fail', refresh: false } }
    }));
    await ctx.loaded.catch(() => {});
    const el = refreshControl(ctx);
    document.body.append(el);
    const choice = el.querySelector('.mosaic-refresh-interval');
    const items = [...el.querySelectorAll('.mosaic-menu-item')];
    expect(items.map(i => i.textContent)).toEqual(['Off', '1m', '5m', '1h']);
    expect(choice.textContent).toBe('5m');
    expect(items.find(i => i.getAttribute('aria-checked') === 'true').textContent).toBe('5m');

    choice.click();
    items[0].click();
    expect(ctx.refresher.interval).toBe(null);
    expect(choice.textContent).toBe('Off');
    expect(location.search).toBe('?refresh=off');

    el.querySelector('.mosaic-refresh-now').click();
    expect(el.dataset.state).toBe('running');
    await vi.waitFor(() => expect(el.dataset.state).toBe('idle'));
    expect(count('SELECT a')).toBe(2);
    expect(el.querySelector('.mosaic-refresh-now').title).toMatch(/^Refresh now · last refreshed just now$/);

    ctx.loaders.get('bad').refresh = undefined;
    await ctx.refresher.refreshNow();
    expect(el.dataset.state).toBe('error');
    expect(el.querySelector('.mosaic-refresh-status').textContent).toMatch(/^Refresh failed: .*boom/);
    expect(el.querySelector('.mosaic-refresh-now').title).toContain('last refresh failed');
  });
});
