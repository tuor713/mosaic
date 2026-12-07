// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Coordinator } from '@uwdata/mosaic-core';
import { createAPIContext } from '@uwdata/vgplot';
import { ContribConnector, DashboardContext, formatBytes, formatDuration, ProgressOverlay } from '../src/index.js';

class FakeDB {
  async query() {}
  async getConnection() {
    return { query: async () => {}, insertArrowFromIPCStream: async () => {} };
  }
}

/** Stub fetch: each query waits until released by name, or fails if it contains "fail". */
function stubFetch() {
  const pending = new Map;
  vi.stubGlobal('fetch', vi.fn((url, { body, signal }) => {
    const { query } = JSON.parse(body);
    if (query.includes('fail')) return Promise.resolve(new Response('boom', { status: 500 }));
    return new Promise((resolve, reject) => {
      pending.set(query, () => resolve(new Response(new Uint8Array(2500))));
      signal?.addEventListener('abort', () => reject(signal.reason));
    });
  }));
  return async (query) => {
    await vi.waitFor(() => expect(pending.has(query)).toBe(true));
    pending.get(query)();
    pending.delete(query);
  };
}

function dashboard(spec) {
  const coordinator = new Coordinator(new ContribConnector({ db: new FakeDB() }), { logger: null });
  return new DashboardContext({ api: createAPIContext({ coordinator }) }).load({
    config: { sources: { trino: { url: 'http://trino/' } } },
    ...spec
  });
}

const statuses = ctx => Object.fromEntries([...ctx.progress.values()].map(e => [e.name, e.status]));
const rows = el => [...el.querySelectorAll('tr')].map(tr => [...tr.cells].slice(1, 4).map(td => td.textContent).join(' | '));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('formatDuration', () => {
  it('switches units at 5s, 20s and a minute', () => {
    expect([0, 412.7, 4999.9, 5000, 12345, 19999, 20000, 59999, 60000, 125000].map(formatDuration)).toEqual([
      '0ms', '412ms', '4999ms', '5.0s', '12.3s', '19.9s', '20s', '59s', '1m 00s', '2m 05s'
    ]);
  });
});

describe('formatBytes', () => {
  it('uses decimal units', () => {
    expect([999, 2500, 1_234_567, 5e9].map(formatBytes)).toEqual(['999 B', '2.5 kB', '1.2 MB', '5.0 GB']);
  });
});

describe('load progress', () => {
  it('tracks tables from queued through loading to done or error', async () => {
    const release = stubFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = dashboard({
      data: {
        a: { type: 'trino', query: 'SELECT a' },
        b: { type: 'table', dependsOn: 'a', query: 'SELECT 1' },
        c: { type: 'trino', query: 'SELECT fail' }
      }
    });
    await vi.waitFor(() => expect(statuses(ctx)).toEqual({ a: 'loading', b: 'queued', c: 'error' }));
    expect(ctx.progress.get('c').error.message).toContain('boom');
    expect(ctx.progress.get('b').dependsOn).toEqual(['a']);
    await release('SELECT a');
    await vi.waitFor(() => expect(statuses(ctx)).toEqual({ a: 'done', b: 'done', c: 'error' }));
    const a = ctx.progress.get('a');
    expect(a).toMatchObject({ type: 'trino', bytes: 2500 });
    expect(a.end).toBeGreaterThanOrEqual(a.start);
  });

  it('keeps a superseded reload queued until the newest load finishes', async () => {
    const release = stubFetch();
    const ctx = dashboard({ params: { v: 1 }, data: { t: { type: 'trino', debounce: 0, query: 'SELECT $v' } } });
    await release('SELECT 1');
    await ctx.loaded;
    const seen = [];
    ctx.addEventListener('progress', e => seen.push(e.detail.status));
    ctx.params.get('v').update(2);
    await vi.waitFor(() => expect(statuses(ctx).t).toBe('loading'));
    ctx.params.get('v').update(3);
    await release('SELECT 3');
    await vi.waitFor(() => expect(statuses(ctx).t).toBe('done'));
    expect(seen).not.toContain('cancelled');
    expect(seen.at(-1)).toBe('done');
  });
});

describe('progress overlay', () => {
  it('lists loads, shows dependencies, and hides once done', async () => {
    const release = stubFetch();
    const ctx = dashboard({
      data: { a: { type: 'trino', query: 'SELECT a' }, b: { type: 'table', dependsOn: 'a', query: 'SELECT 1' } }
    });
    const { element } = new ProgressOverlay(ctx, { hideDelay: 10 });
    expect(element.hidden).toBe(false);
    expect(element.dataset.mode).toBe('initial');
    await vi.waitFor(() => expect(rows(element)).toEqual(['a | trino | ', 'b | table | waiting for a']));
    await release('SELECT a');
    await ctx.loaded;
    expect(rows(element)).toEqual(['a | trino | 2.5 kB', 'b | table | ']);
    expect(element.querySelector('.mosaic-progress-title').textContent).toBe('Loaded 2 of 2');
    await vi.waitFor(() => expect(element.hidden).toBe(true));
  });

  it('shows reloads of affected tables in reload mode', async () => {
    const release = stubFetch();
    const ctx = dashboard({
      params: { v: 1 },
      data: { t: { type: 'trino', debounce: 0, query: 'SELECT $v' }, other: { type: 'trino', query: 'SELECT other' } }
    });
    const overlay = new ProgressOverlay(ctx, { hideDelay: 0 });
    await release('SELECT 1');
    await release('SELECT other');
    await ctx.loaded;
    await vi.waitFor(() => expect(overlay.element.hidden).toBe(true));

    ctx.params.get('v').update(2);
    await vi.waitFor(() => expect(overlay.element.hidden).toBe(false));
    expect(overlay.element.dataset.mode).toBe('reload');
    expect(rows(overlay.element)).toEqual(['t | trino | ']);
    expect(overlay.element.querySelector('.mosaic-progress-title').textContent).toBe('Reloading data · 0/1');
    await release('SELECT 2');
    await vi.waitFor(() => expect(overlay.element.hidden).toBe(true));
    overlay.destroy();
  });

  it('stays visible after a failure, until dismissed', async () => {
    stubFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = dashboard({ data: { c: { type: 'trino', query: 'SELECT fail' } } });
    const { element } = new ProgressOverlay(ctx, { hideDelay: 0 });
    await ctx.loaded.catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(element.hidden).toBe(false);
    expect(element.hasAttribute('data-failed')).toBe(true);
    expect(element.querySelector('.mosaic-progress-title').textContent).toBe('1 of 1 failed');
    element.querySelector('.mosaic-progress-close').click();
    expect(element.hidden).toBe(true);
  });

  it('can hide reloads', async () => {
    const release = stubFetch();
    const ctx = dashboard({ params: { v: 1 }, data: { t: { type: 'trino', debounce: 0, query: 'SELECT $v' } } });
    const overlay = new ProgressOverlay(ctx, { hideDelay: 0, reloads: false });
    await release('SELECT 1');
    await vi.waitFor(() => expect(overlay.element.hidden).toBe(true));
    ctx.params.get('v').update(2);
    await vi.waitFor(() => expect(statuses(ctx).t).toBe('loading'));
    expect(overlay.element.hidden).toBe(true);
    await release('SELECT 2');
    overlay.destroy();
  });
});
