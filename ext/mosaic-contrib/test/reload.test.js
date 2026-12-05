import { afterEach, describe, expect, it, vi } from 'vitest';
import { Coordinator, MosaicClient } from '@uwdata/mosaic-core';
import { createAPIContext } from '@uwdata/vgplot';
import { ContribConnector, DashboardContext } from '../src/index.js';

class FakeDB {
  constructor() { this.log = []; }
  async query({ sql }) { this.log.push(sql); }
  async getConnection() {
    return {
      query: async sql => { this.log.push(sql); },
      insertArrowFromIPCStream: async (bytes, { name }) => { this.log.push(`insert ${name}`); }
    };
  }
}

class ProbeClient extends MosaicClient {
  inits = 0;
  initialize() {
    this.inits += 1;
    return super.initialize();
  }
}

/** Stub fetch: records queries; a query containing "slow" waits until released or aborted. */
function stubFetch() {
  const queries = [];
  const slow = [];
  vi.stubGlobal('fetch', vi.fn((url, { body, signal }) => {
    const { query } = JSON.parse(body);
    queries.push(query);
    const respond = () => new Response(new Uint8Array([1]));
    if (!query.includes('slow')) return Promise.resolve(respond());
    return new Promise((resolve, reject) => {
      slow.push(() => resolve(respond()));
      signal?.addEventListener('abort', () => reject(signal.reason));
    });
  }));
  return { queries, slow };
}

function dashboard(spec) {
  const db = new FakeDB();
  const coordinator = new Coordinator(new ContribConnector({ db }), { logger: null });
  const ctx = new DashboardContext({ api: createAPIContext({ coordinator }) }).load({
    config: { sources: { trino: { url: 'http://trino/' } } },
    ...spec
  });
  return { db, coordinator, ctx };
}

const next = (target, type) => new Promise(resolve => target.addEventListener(type, resolve, { once: true }));

afterEach(() => vi.restoreAllMocks());

describe('param-dependent data', () => {
  it('reloads a table and its dependents when a param changes', async () => {
    const { queries } = stubFetch();
    const { db, coordinator, ctx } = dashboard({
      params: { cob: '2026-11-30' },
      data: {
        pos: { type: 'trino', query: 'SELECT * FROM risk WHERE cob = DATE $cob' },
        totals: { type: 'table', dependsOn: 'pos', query: 'SELECT sum(pv) FROM pos' },
        ref: { type: 'trino', query: 'SELECT * FROM books' }
      }
    });
    await ctx.loaded;
    expect(queries).toEqual(["SELECT * FROM risk WHERE cob = DATE '2026-11-30'", 'SELECT * FROM books']);

    const client = new ProbeClient();
    coordinator.connect(client);
    const reloaded = next(ctx, 'reloaded');
    ctx.params.get('cob').update('2026-12-01');
    expect((await reloaded).detail.tables).toEqual(['pos', 'totals']);

    expect(queries.at(-1)).toBe("SELECT * FROM risk WHERE cob = DATE '2026-12-01'");
    expect(queries.length).toBe(3);
    expect(db.log.filter(sql => sql.startsWith('CREATE OR REPLACE TABLE "totals"')).length).toBe(2);
    expect(db.log).toContain('DROP SCHEMA IF EXISTS "mosaic" CASCADE');
    expect(client.inits).toBe(2);
  });

  it('coalesces param changes within the debounce delay', async () => {
    const { queries } = stubFetch();
    const { ctx } = dashboard({
      params: { lo: 1, hi: 2 },
      data: { t: { type: 'trino', debounce: 30, query: 'SELECT * FROM x WHERE v BETWEEN $lo AND $hi' } }
    });
    await ctx.loaded;
    const reloaded = next(ctx, 'reloaded');
    ctx.params.get('lo').update(5);
    ctx.params.get('hi').update(9);
    await reloaded;
    expect(queries).toEqual([
      'SELECT * FROM x WHERE v BETWEEN 1 AND 2',
      'SELECT * FROM x WHERE v BETWEEN 5 AND 9'
    ]);
  });

  it('aborts a reload superseded by a newer param value', async () => {
    const { queries, slow } = stubFetch();
    const { db, ctx } = dashboard({
      params: { v: 'fast' },
      data: { t: { type: 'trino', debounce: 0, query: 'SELECT $v' } }
    });
    await ctx.loaded;
    const events = [];
    for (const type of ['reloading', 'reloaded', 'error']) {
      ctx.addEventListener(type, e => events.push([type, e.detail?.tables]));
    }

    ctx.params.get('v').update('slow');
    await vi.waitFor(() => expect(queries.at(-1)).toBe("SELECT 'slow'"));
    const reloaded = next(ctx, 'reloaded');
    ctx.params.get('v').update('fast again');
    await reloaded;

    expect(slow.length).toBe(1);
    expect(queries.at(-1)).toBe("SELECT 'fast again'");
    expect(events).toEqual([['reloading', ['t']], ['reloading', ['t']], ['reloaded', ['t']]]);
    expect(db.log.filter(sql => sql === 'insert t').length).toBe(2);
  });

  it('ignores param events that do not change the query', async () => {
    const { queries } = stubFetch();
    const { ctx } = dashboard({
      params: { v: 1, unused: 0 },
      data: { t: { type: 'trino', debounce: 0, query: 'SELECT $v' } }
    });
    await ctx.loaded;
    const reloads = [];
    ctx.addEventListener('reloading', e => reloads.push(e.detail.tables));
    ctx.params.get('v').update(1, { force: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(reloads).toEqual([]);
    expect(queries).toEqual(['SELECT 1']);
  });

  it('does not abort the initial load when a param changes during it', async () => {
    const { queries, slow } = stubFetch();
    const { ctx, db } = dashboard({
      params: { v: 'slow' },
      data: { t: { type: 'trino', debounce: 0, query: 'SELECT $v' } }
    });
    await vi.waitFor(() => expect(queries).toEqual(["SELECT 'slow'"]));
    const reloaded = next(ctx, 'reloaded');
    ctx.params.get('v').update('fast');
    await new Promise(resolve => setTimeout(resolve, 20));
    slow.forEach(release => release());
    await Promise.all([ctx.loaded, reloaded]);
    expect(queries).toEqual(["SELECT 'slow'", "SELECT 'fast'"]);
    expect(db.log.filter(sql => sql === 'insert t').length).toBe(2);
  });

  it('reports failed reloads and keeps the existing table', async () => {
    const { ctx, db } = dashboard({
      params: { v: 1 },
      data: { t: { type: 'trino', debounce: 0, query: 'SELECT $v' } }
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1]))));
    await ctx.loaded;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error": "no data"}', { status: 500 })));
    const failed = next(ctx, 'error');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    ctx.params.get('v').update(2);
    expect((await failed).detail.error.message).toContain('no data');
    expect(db.log.filter(sql => sql.startsWith('DROP TABLE')).length).toBe(1);
  });
});
