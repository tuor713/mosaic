import { DataNode, OptionsNode, TableDataNode } from '@uwdata/mosaic-spec';
import { createTable } from '@uwdata/mosaic-sql';
import { ContribConnector, jobQuery } from './connector.js';
import { bindParams, paramRefs } from './params.js';
import { formatInterval, parseRefresh } from './refresh.js';
import { fetchArrowFile } from './sources.js';

export const TRINO_DATA = 'trino';
export const ARROW_DATA = 'arrow';
export const TABLE_DATA = 'table';

/**
 * Data format parsers to pass as the `dataFormats` option of `parseSpec`.
 * @returns {Map<string, Function>}
 */
export function dataFormats() {
  return new Map([
    [TRINO_DATA, parseTrinoData],
    [ARROW_DATA, parseArrowData],
    [TABLE_DATA, parseTableData]
  ]);
}

function parseTrinoData(name, spec, ctx) {
  const { type, query, source = 'trino', dependsOn, debounce, refresh, ...request } = spec;
  if (!query) ctx.error('Trino data definition requires a query.', spec);
  const options = { dependsOn, debounce, refresh: refreshOption(refresh, ctx), params: queryParams(query, ctx) };
  return new JobDataNode(name, type, { source, query, ...request }, options, trinoJob);
}

function parseArrowData(name, spec, ctx) {
  const { type, file, dependsOn, refresh } = spec;
  if (!file) ctx.error('Arrow data definition requires a file.', spec);
  return new JobDataNode(name, type, { file }, { dependsOn, refresh: refreshOption(refresh, ctx) }, arrowJob);
}

function parseTableData(name, spec, ctx) {
  const { type, query, dependsOn, debounce, refresh, ...options } = spec;
  const params = queryParams(query, ctx);
  if (!dependsOn && !params.length && refresh === undefined) {
    const opt = {};
    for (const key in options) opt[key] = ctx.maybeSelection(options[key]);
    return new TableDataNode(name, query, new OptionsNode(opt));
  }
  return new JobDataNode(name, type, { query, ...options }, { dependsOn, debounce, refresh: refreshOption(refresh, ctx), params }, tableJob);
}

function refreshOption(refresh, ctx) {
  try {
    return parseRefresh(refresh);
  } catch (error) {
    ctx.error(error.message);
  }
}

function queryParams(query, ctx) {
  const names = [...new Set(paramRefs(String(query ?? '')).map(ref => ref.name))];
  names.forEach(name => ctx.paramRef(name));
  return names;
}

function trinoJob(name, { source, query, ...request }, ctx, bind) {
  return async (connector, { signal }) => {
    const bytes = await connector.fetchSource(source, { ...request, query: bind(query) }, signal);
    signal?.throwIfAborted();
    await connector.insertArrow(name, bytes);
  };
}

function arrowJob(name, { file }, ctx) {
  const url = ctx.baseURL ? new URL(file, ctx.baseURL).toString() : file;
  return async (connector, { signal }) => {
    const bytes = await fetchArrowFile(url, signal);
    signal?.throwIfAborted();
    await connector.insertArrow(name, bytes);
  };
}

function tableJob(name, { query, ...options }, ctx, bind) {
  return (connector, { signal }) => {
    const sql = String(createTable(name, bind(query), { replace: true, ...options }));
    return connector.db.query({ type: 'exec', sql }, { signal });
  };
}

/**
 * A data definition that is loaded by a job of the ContribConnector.
 */
export class JobDataNode extends DataNode {
  /**
   * @param {string} name The table name.
   * @param {string} format The data format type.
   * @param {object} spec The format-specific definition.
   * @param {object} options
   * @param {string | string[]} [options.dependsOn] Tables that must be loaded first.
   * @param {string[]} [options.params] Names of params referenced by the query.
   * @param {number} [options.debounce] Milliseconds to wait for further param
   *  changes before reloading.
   * @param {number | false} [options.refresh] Milliseconds between periodic
   *  refreshes, or false to never refresh; by default the dashboard's
   *  refresh interval applies, unless the table has dependsOn.
   * @param {(name: string, spec: object, ctx: any, bind: (sql: string) => string) => import('./connector.js').Job} makeJob
   */
  constructor(name, format, spec, { dependsOn, params = [], debounce, refresh } = {}, makeJob) {
    super(name, format);
    this.spec = spec;
    this.dependsOn = dependsOn ? [dependsOn].flat() : [];
    this.params = params;
    this.debounce = debounce;
    this.refresh = refresh;
    this.makeJob = makeJob;
  }

  /**
   * Register this definition's load job and return the query that triggers
   * it. If the context has a `loaders` map, the loader is recorded there so
   * the table can be reloaded when its params change.
   */
  instantiate(ctx) {
    const connector = ctx.coordinator.databaseConnector();
    if (!(connector instanceof ContribConnector)) {
      ctx.error(`Data format "${this.format}" requires a ContribConnector.`);
    }
    const params = new Map(this.params.map(name => [name, ctx.activeParams?.get(name)]));
    const bind = sql => bindParams(sql, name => params.get(name)?.value);
    const run = this.makeJob(this.name, this.spec, ctx, bind);
    const bound = () => bind(String(this.spec.query ?? ''));
    let controller;
    let lastBound;
    const job = (connector, { signal } = {}) => {
      const current = controller = new AbortController();
      signal?.addEventListener('abort', () => current.abort(signal.reason));
      lastBound = bound();
      return run(connector, { signal: current.signal });
    };
    const query = jobQuery(this.name, connector.addJob(job), this.dependsOn);
    ctx.loaders?.set(this.name, {
      query,
      abort: () => controller?.abort(),
      changed: () => lastBound !== undefined && lastBound !== bound(),
      params: [...params.values()].filter(Boolean),
      dependsOn: this.dependsOn,
      debounce: this.debounce,
      refresh: this.refresh
    });
    return query;
  }

  codegen(ctx) {
    ctx.error(`Code generation is not supported for data format "${this.format}".`);
  }

  toJSON() {
    const { format, spec, dependsOn, debounce, refresh } = this;
    return {
      type: format,
      ...spec,
      ...(dependsOn.length ? { dependsOn } : {}),
      ...(debounce != null ? { debounce } : {}),
      ...(refresh !== undefined ? { refresh: refresh && formatInterval(refresh) } : {})
    };
  }
}

/**
 * Order data definitions so that each comes after the definitions listed in
 * its `dependsOn`, otherwise keeping the given order.
 * @param {Record<string, any>} data Data definitions by table name.
 * @returns {Record<string, any>} The reordered data definitions.
 */
export function orderData(data = {}) {
  const ordered = new Map;
  const visiting = new Set;
  const visit = (name) => {
    if (ordered.has(name) || !(name in data)) return;
    if (visiting.has(name)) {
      throw new Error(`Circular dependsOn for data definition: ${name}`);
    }
    visiting.add(name);
    for (const dep of [data[name]?.dependsOn ?? []].flat()) visit(dep);
    visiting.delete(name);
    ordered.set(name, data[name]);
  };
  Object.keys(data).forEach(visit);
  return Object.fromEntries(ordered);
}
