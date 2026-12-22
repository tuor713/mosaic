import { coordinator as globalCoordinator } from '@uwdata/mosaic-core';
import { astToDOM, InstantiateContext, parseSpec } from '@uwdata/mosaic-spec';
import { createAPIContext, loadExtension } from '@uwdata/vgplot';
import { parse as parseYAML } from 'yaml';
import { components } from './components/index.js';
import { checkStylesheet } from './components/styles.js';
import { ContribConnector } from './connector.js';
import { dataFormats, JobDataNode, orderData } from './data.js';
import { Refresher } from './refresh.js';

const CONTEXT_KEYS = ['meta', 'config', 'data', 'params', 'plotDefaults'];
const RELOAD_DELAY = 50;

const isAbort = (error) => error?.name === 'AbortError';
const now = () => performance.now();

/**
 * @typedef {object} LoadProgress The load state of a data definition.
 * @property {string} name The table name.
 * @property {string} type The data type, such as trino or parquet.
 * @property {string} [source] The backend source the table is fetched from.
 * @property {string[]} dependsOn
 * @property {'queued' | 'auth' | 'loading' | 'done' | 'error' | 'cancelled'} status
 *  `auth` while waiting for the source's credentials, such as a login.
 * @property {number} [start] When loading started (`performance.now()`),
 *  after any wait for credentials.
 * @property {number} [end] When loading finished.
 * @property {number} [bytes] Bytes downloaded from a backend or file.
 * @property {Error} [error]
 * @property {'load' | 'reload' | 'refresh'} [reason] Why the table is (re)loading:
 *  the initial load, a reload (such as a param change), or a periodic refresh.
 */

/**
 * Parse spec text in YAML or JSON format.
 * @param {string} text
 * @returns {object}
 */
export function parseSpecText(text) {
  return parseYAML(text);
}

/**
 * Get the ContribConnector of a coordinator, installing a new one if the
 * coordinator uses a different connector.
 * @param {import('@uwdata/mosaic-core').Coordinator} [mc]
 * @returns {ContribConnector}
 */
export function contribConnector(mc = globalCoordinator()) {
  const db = mc.databaseConnector();
  if (db instanceof ContribConnector) return db;
  return /** @type {ContribConnector} */ (mc.databaseConnector(new ContribConnector()));
}

/**
 * Split a spec into its shared definitions (data, params, config, ...) and
 * its root component, if any.
 * @param {object} spec
 * @returns {[object, object | null]}
 */
export function splitSpec(spec) {
  const shared = {};
  const root = {};
  for (const [key, value] of Object.entries(spec)) {
    (CONTEXT_KEYS.includes(key) ? shared : root)[key] = value;
  }
  return [shared, Object.keys(root).length ? root : null];
}

/**
 * Shared state of a dashboard: data sources, params and selections, and plot
 * defaults. Any number of views can be mounted from spec fragments; they share
 * params by name, so interactions in one view update the others.
 */
export class DashboardContext extends EventTarget {
  /**
   * @param {object} [options]
   * @param {ReturnType<typeof createAPIContext>} [options.api] vgplot API context.
   * @param {string} [options.baseURL] The base URL for loading data files.
   * @param {import('./connector.js').CredentialsProvider} [options.credentials]
   *  Callback providing credentials for backend sources.
   */
  constructor({
    api = createAPIContext(),
    baseURL = globalThis.document?.baseURI,
    credentials
  } = {}) {
    super();
    this.api = api;
    this.baseURL = baseURL;
    this.coordinator = api.context.coordinator;
    this.connector = contribConnector(this.coordinator);
    if (credentials) this.connector.credentials = credentials;
    /** @type {Map<string, import('@uwdata/mosaic-core').Param>} */
    this.params = new Map;
    this.paramNodes = {};
    this.plotDefaults = {};
    /** @type {Promise<unknown>} */
    this.loaded = Promise.resolve();
    /** Loaders of tables that can be reloaded, in dependency order. */
    this.loaders = new Map;
    this._pending = new Set;
    this._generation = 0;
    /** @type {Map<string, LoadProgress>} Load state by table name. */
    this.progress = new Map;
    this._runs = new Map;
    this._sqlNames = new Map;
    /** @type {Set<string>} Sources waiting for credentials. */
    this.authPending = new Set;
    this._reloads = new Set;
    /** Periodic refresh of the tables. */
    this.refresher = new Refresher(this);
    this.connector.addEventListener('execstart', ({ detail }) => {
      const name = this._sqlNames.get(detail.sql);
      if (!name) return;
      const status = this.authPending.has(this.progress.get(name).source) ? 'auth' : 'loading';
      this.setProgress(name, { status, start: now(), end: undefined, bytes: undefined, error: undefined });
    });
    this.connector.addEventListener('credentialsstart', ({ detail: { source } }) => {
      this.authPending.add(source);
      this.updateSource(source, 'loading', { status: 'auth' });
      this.dispatchEvent(new CustomEvent('auth', { detail: { source, pending: true } }));
    });
    this.connector.addEventListener('credentialsend', ({ detail: { source, error } }) => {
      this.authPending.delete(source);
      if (!error) this.updateSource(source, 'auth', { status: 'loading', start: now() });
      this.dispatchEvent(new CustomEvent('auth', { detail: { source, pending: false, error } }));
    });
    this.connector.addEventListener('insert', ({ detail }) => {
      if (this.progress.get(detail.table)?.status === 'loading') this.setProgress(detail.table, { bytes: detail.bytes });
    });
  }

  /**
   * Load the shared definitions of a spec: register backend sources, queue
   * data loads, and create params. Returns without waiting for data; use the
   * `loaded` promise for that. Any root component in the spec is ignored.
   * @param {object | string} spec The spec, as an object or YAML/JSON text.
   * @returns {this}
   */
  load(spec) {
    if (typeof spec === 'string') spec = parseSpecText(spec);
    const [shared] = splitSpec(spec);
    for (const [name, source] of Object.entries(shared.config?.sources ?? {})) {
      this.connector.addSource(name, source);
    }
    Object.assign(this.plotDefaults, shared.plotDefaults);
    this.refresher.configure(shared.config?.refresh);

    const ast = parseSpec(
      { ...shared, data: orderData(shared.data), vspace: 0 },
      { dataFormats: dataFormats(), params: Object.entries(this.paramNodes) }
    );
    const ctx = new InstantiateContext({ api: this.api, baseURL: this.baseURL, params: this.params });
    this.addParams(ast.params, ctx);

    const loaders = new Map;
    Object.assign(ctx, { loaders });
    const datasets = Object.entries(ast.data)
      .map(([name, node]) => ({ name, node, query: node.instantiate(ctx) }))
      .filter(({ query }) => query);
    for (const [name, loader] of loaders) {
      this.loaders.set(name, loader);
      for (const param of loader.params) {
        param.addEventListener('value', () => this.scheduleReload(name, loader.debounce));
      }
    }
    for (const { name, node, query } of datasets) {
      this._sqlNames.set(String(query), name);
      const source = node instanceof JobDataNode ? node.spec.source : undefined;
      this.progress.set(name, { name, type: node.format, source, dependsOn: node.dependsOn ?? [], status: 'queued' });
    }
    const execs = [
      ...extensions(ast).map(name => this.exec(loadExtension(name))),
      ...datasets.map(({ name, query }) => {
        const exec = this.exec(query, name, 'load');
        if (loaders.has(name)) exec.finally(() => loaders.get(name).loaded = true).catch(() => {});
        return exec;
      })
    ];
    const loaded = Promise.all(execs);
    loaded.catch(err => console.error('Mosaic data loading failed:', err));
    this.loaded = Promise.all([this.loaded, loaded]);
    this.loaded.catch(() => {});
    this.loaded.finally(() => this.refresher.start()).catch(() => {});
    return this;
  }

  /**
   * Reload tables, along with the tables that depend on them, then refresh
   * all views. Without arguments, reloads every reloadable table: those of
   * trino and arrow definitions, and tables with dependsOn or params.
   *
   * Events: `reloading` and `reloaded` (detail: `{ tables, reason }`), or
   * `error`. A reload superseded by a newer one is aborted without either
   * event.
   * @param {...string} tables The table names.
   * @returns {Promise<void>}
   */
  async reload(...tables) {
    await this.reloadTables(tables);
  }

  /**
   * Reload tables, as `reload` does, for a reason.
   * @param {string[]} tables The table names; all reloadable tables if empty.
   * @param {object} [options]
   * @param {'reload' | 'refresh'} [options.reason]
   * @returns {Promise<{ tables: string[], failed: string[] }>} The reloaded
   *  tables, including dependents, and those that failed.
   */
  reloadTables(tables, { reason = 'reload' } = {}) {
    const run = this.runReload(tables, reason);
    this._reloads.add(run);
    run.finally(() => this._reloads.delete(run)).catch(() => {});
    return run;
  }

  /** Wait until no reloads are running. */
  async idle() {
    while (this._reloads.size) await Promise.allSettled([...this._reloads]);
  }

  async runReload(tables, reason) {
    const affected = this.affectedTables(tables.length ? tables : [...this.loaders.keys()]);
    const failed = () => affected.filter(name => this.progress.get(name)?.status === 'error');
    if (!affected.length) return { tables: affected, failed: [] };
    const generation = ++this._generation;
    const detail = { tables: affected, reason };
    this.dispatchEvent(new CustomEvent('reloading', { detail }));
    try {
      for (const name of affected) {
        const loader = this.loaders.get(name);
        if (loader.loaded) loader.abort();
      }
      await Promise.all(affected.map(name => this.run(this.loaders.get(name).query, name, reason)));
      if (generation !== this._generation) return { tables: affected, failed: [] };
      await this.refresh();
      this.dispatchEvent(new CustomEvent('reloaded', { detail }));
    } catch (error) {
      if (isAbort(error) || generation !== this._generation) return { tables: affected, failed: failed() };
      console.error('Mosaic data reload failed:', error);
      this.dispatchEvent(new CustomEvent('error', { detail: { error, tables: affected, reason } }));
    }
    return { tables: affected, failed: failed() };
  }

  /**
   * Reload a table after its params settle: waits *delay* milliseconds for
   * further changes, which are reloaded together.
   * @param {string} table
   * @param {number} [delay]
   */
  scheduleReload(table, delay = RELOAD_DELAY) {
    this._pending.add(table);
    clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      const tables = [...this._pending].filter(name => this.loaders.get(name)?.changed());
      this._pending.clear();
      if (tables.length) this.reload(...tables);
    }, delay);
  }

  /**
   * Re-run all clients against the current data: drop pre-aggregated tables
   * and cached results, which may be stale, and re-initialize each client so
   * it also refreshes metadata such as field extents.
   */
  async refresh() {
    const mc = this.coordinator;
    await mc.exec('DROP SCHEMA IF EXISTS "mosaic" CASCADE');
    mc.manager.invalidate();
    mc.preaggregator.reset();
    for (const client of mc.clients) client.initialize();
  }

  affectedTables(tables) {
    const affected = new Set(tables.filter(name => this.loaders.has(name)));
    for (const [name, { dependsOn }] of this.loaders) {
      if (dependsOn.some(dep => affected.has(dep))) affected.add(name);
    }
    return [...this.loaders.keys()].filter(name => affected.has(name));
  }

  exec(query, name, reason) {
    return (name ? this.run(query, name, reason) : this.coordinator.exec(query)).catch(error => {
      if (!isAbort(error)) throw error;
    });
  }

  /**
   * Run a table's load query and track it. The reason is recorded first, as
   * the connector reports the load starting while the query is submitted.
   * @param {unknown} query
   * @param {string} name
   * @param {LoadProgress['reason']} reason
   */
  run(query, name, reason) {
    const entry = this.progress.get(name);
    if (entry) entry.reason = reason;
    return this.track(name, this.coordinator.exec(query), reason);
  }

  /**
   * Track a table's load: queued until the connector starts it, then done,
   * failed or cancelled when *exec* settles, unless a newer load is pending.
   * @param {string} name
   * @param {Promise<unknown>} exec
   * @param {LoadProgress['reason']} [reason]
   */
  track(name, exec, reason) {
    this._runs.set(name, (this._runs.get(name) ?? 0) + 1);
    const status = this.progress.get(name)?.status;
    if (status !== 'loading' && status !== 'auth') this.setProgress(name, { status: 'queued', reason });
    const settle = (error) => {
      const runs = this._runs.get(name) - 1;
      this._runs.set(name, runs);
      if (runs > 0) {
        // the query manager runs writes to a table in order, so the newer load starts after this one
        this.setProgress(name, { status: 'queued' });
        return;
      }
      const status = !error ? 'done' : isAbort(error) ? 'cancelled' : 'error';
      this.setProgress(name, { status, end: now(), error });
    };
    exec.then(() => settle(), settle);
    return exec;
  }

  updateSource(source, status, update) {
    for (const entry of this.progress.values()) {
      if (entry.source === source && entry.status === status) this.setProgress(entry.name, update);
    }
  }

  /**
   * Update a table's load progress and dispatch a `progress` event (detail:
   * the table's LoadProgress).
   * @param {string} name
   * @param {Partial<LoadProgress>} update
   */
  setProgress(name, update) {
    const entry = this.progress.get(name);
    if (!entry) return;
    Object.assign(entry, update);
    this.dispatchEvent(new CustomEvent('progress', { detail: { ...entry } }));
  }

  /**
   * Create a view from a spec fragment with a root component, such as a plot
   * or vconcat. The fragment may define new params and plotDefaults; data
   * definitions belong in the context.
   * @param {object | string} spec The spec, as an object or YAML/JSON text.
   * @returns {Promise<HTMLElement | SVGSVGElement>} The view's DOM element.
   */
  async view(spec) {
    if (typeof spec === 'string') spec = parseSpecText(spec);
    const [shared, root] = splitSpec(spec);
    if (!root) throw new Error('View spec has no component to display.');
    checkStylesheet();
    if (shared.data || shared.config) {
      throw new Error('Define data and config in the dashboard context, not in a view.');
    }
    const ast = parseSpec(
      { ...root, params: shared.params, plotDefaults: { ...this.plotDefaults, ...shared.plotDefaults } },
      { components: components(), dataFormats: dataFormats(), params: Object.entries(this.paramNodes) }
    );
    for (const [name, node] of Object.entries(ast.params)) {
      if (!(name in this.paramNodes)) this.paramNodes[name] = node;
    }
    const { element } = await astToDOM(ast, {
      api: this.api,
      baseURL: this.baseURL,
      params: this.params
    });
    return element;
  }

  addParams(nodes, ctx) {
    for (const [name, node] of Object.entries(nodes)) {
      if (!this.params.has(name)) {
        this.params.set(name, node.instantiate(ctx));
        this.paramNodes[name] = node;
      }
    }
  }
}

function extensions(ast) {
  const exts = new Set([ast.config?.extensions ?? []].flat());
  for (const node of Object.values(ast.data)) {
    if (node.format === 'spatial') exts.add('spatial');
  }
  return [...exts];
}
