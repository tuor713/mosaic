import { afterEach, describe, expect, it, vi } from 'vitest';
import { Coordinator } from '@uwdata/mosaic-core';
import { InstantiateContext, parseSpec, TableDataNode } from '@uwdata/mosaic-spec';
import { createAPIContext } from '@uwdata/vgplot';
import { ContribConnector, dataFormats, jobQuery, JobDataNode, orderData } from '../src/index.js';
import { withEndOfStream } from '../src/connector.js';

function deferred() {
  let resolve;
  const promise = new Promise(r => resolve = r);
  return { promise, resolve };
}

/** A stand-in for DuckDBWASMConnector that records what it is asked to do. */
class FakeDB {
  constructor() {
    this.log = [];
    this.inserts = [];
  }
  async query({ type, sql }) {
    this.log.push(sql);
    return type === 'exec' ? undefined : new Uint8Array();
  }
  async getConnection() {
    return {
      query: async sql => { this.log.push(sql); },
      insertArrowFromIPCStream: async (bytes, { name }) => {
        this.inserts.push(name);
        this.log.push(`insert ${name}`);
      }
    };
  }
}

function setup(spec) {
  const db = new FakeDB();
  const connector = new ContribConnector({ db, sources: { trino: { url: 'http://trino/' } } });
  const coordinator = new Coordinator(connector, { logger: null });
  const api = createAPIContext({ coordinator });
  const ast = parseSpec(
    { ...spec, data: orderData(spec.data), vspace: 1 },
    { dataFormats: dataFormats() }
  );
  const ctx = new InstantiateContext({ api });
  const queries = Object.values(ast.data).map(node => node.instantiate(ctx));
  return { db, connector, coordinator, ast, queries };
}

afterEach(() => vi.restoreAllMocks());

describe('dataFormats', () => {
  it('parses contrib data definitions', () => {
    const { ast } = setup({
      data: {
        a: { type: 'trino', query: 'SELECT 1', catalog: 'hive' },
        b: { type: 'arrow', file: 'b.arrows' },
        c: { type: 'table', query: 'SELECT * FROM a', dependsOn: 'a' },
        d: 'SELECT 2'
      }
    });
    expect(ast.data.a).toBeInstanceOf(JobDataNode);
    expect(ast.data.b).toBeInstanceOf(JobDataNode);
    expect(ast.data.c).toBeInstanceOf(JobDataNode);
    expect(ast.data.d).toBeInstanceOf(TableDataNode);
    expect(ast.toJSON().data).toEqual({
      a: { type: 'trino', source: 'trino', query: 'SELECT 1', catalog: 'hive' },
      b: { type: 'arrow', file: 'b.arrows' },
      c: { type: 'table', query: 'SELECT * FROM a', dependsOn: ['a'] },
      d: { type: 'table', query: 'SELECT 2' }
    });
  });

  it('builds job queries that the connector recognizes', () => {
    expect(String(jobQuery('t', 7, ['a', 'b']))).toBe(
      'CREATE OR REPLACE TABLE "t" AS SELECT 7 AS "__contrib_job" FROM "a", "b"'
    );
  });
});

describe('orderData', () => {
  it('places definitions after their dependencies', () => {
    const data = { c: { dependsOn: ['a', 'b'] }, a: {}, b: { dependsOn: 'a' }, d: {} };
    expect(Object.keys(orderData(data))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('ignores dependencies on tables defined elsewhere', () => {
    expect(Object.keys(orderData({ a: { dependsOn: 'external' } }))).toEqual(['a']);
  });

  it('rejects cycles', () => {
    expect(() => orderData({ a: { dependsOn: 'b' }, b: { dependsOn: 'a' } }))
      .toThrow('Circular dependsOn');
  });
});

describe('ContribConnector scheduling', () => {
  it('loads independent sources in parallel and respects dependsOn', async () => {
    const responses = { a: deferred(), b: deferred() };
    const requests = [];
    vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
      const { query } = JSON.parse(body);
      requests.push(query);
      await responses[query].promise;
      return new Response(new Uint8Array([1]));
    }));

    const { db, coordinator, queries } = setup({
      data: {
        joined: { type: 'table', query: 'SELECT * FROM a JOIN b USING (k)', dependsOn: ['a', 'b'] },
        a: { type: 'trino', query: 'a' },
        b: { type: 'trino', query: 'b' }
      }
    });
    const loads = queries.map(q => coordinator.exec(q));
    const read = coordinator.query('SELECT * FROM joined', { cache: false });

    await vi.waitFor(() => expect(requests).toEqual(['a', 'b']));
    expect(db.log).toEqual([]);

    responses.b.resolve();
    await vi.waitFor(() => expect(db.inserts).toEqual(['b']));
    expect(db.log.some(sql => sql.startsWith('CREATE'))).toBe(false);

    responses.a.resolve();
    await Promise.all([...loads, read]);
    expect(db.log).toEqual([
      'DROP TABLE IF EXISTS "b"', 'insert b',
      'DROP TABLE IF EXISTS "a"', 'insert a',
      'CREATE OR REPLACE TABLE "joined" AS SELECT * FROM a JOIN b USING (k)',
      'SELECT * FROM joined'
    ]);
  });
});

describe('arrow-api source', () => {
  it('posts the query with source defaults and credentials', async () => {
    const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2])));
    vi.stubGlobal('fetch', fetch);
    const credentials = vi.fn(async () => ({ user: 'u', password: 'p', token: 't' }));
    const connector = new ContribConnector({
      db: new FakeDB(),
      sources: { trino: { url: 'http://trino/', catalog: 'hive', schema: 'prod' } },
      credentials
    });

    const bytes = await connector.fetchSource('trino', { query: 'SELECT 1', schema: 'dev' });
    await connector.fetchSource('trino', { query: 'SELECT 2' });

    expect(bytes).toEqual(new Uint8Array([1, 2]));
    expect(credentials).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://trino/');
    expect(init.headers.Authorization).toBe('Bearer t');
    expect(JSON.parse(init.body)).toEqual({
      catalog: 'hive', schema: 'dev', user: 'u', password: 'p', query: 'SELECT 1', format: 'arrow'
    });
  });

  it('passes extra fields through, letting the dataset override the source', async () => {
    const fetch = vi.fn(async () => new Response(new Uint8Array([1])));
    vi.stubGlobal('fetch', fetch);
    const connector = new ContribConnector({
      db: new FakeDB(),
      sources: { trino: { url: 'http://trino/', env: 'uat', format: 'arrow-lz4', extraCredentials: { k: 'v' } } }
    });
    await connector.fetchSource('trino', { query: 'SELECT 1', env: 'prod' });
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      env: 'prod', format: 'arrow-lz4', extraCredentials: { k: 'v' }, query: 'SELECT 1'
    });
  });

  it('reports backend errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error": "boom"}', { status: 500 })));
    const connector = new ContribConnector({ db: new FakeDB(), sources: { trino: { url: 'x' } } });
    await expect(connector.fetchSource('trino', { query: 'q' })).rejects.toThrow('HTTP status 500: {"error": "boom"}');
  });
});

describe('withEndOfStream', () => {
  it('appends the end-of-stream marker only when missing', () => {
    const eos = [0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0];
    expect([...withEndOfStream(new Uint8Array([1, 2]))]).toEqual([1, 2, ...eos]);
    const complete = new Uint8Array([1, 2, ...eos]);
    expect(withEndOfStream(complete)).toBe(complete);
  });
});
