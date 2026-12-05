import { coordinator as globalCoordinator } from '@uwdata/mosaic-core';
import { astToDOM, InstantiateContext, parseSpec } from '@uwdata/mosaic-spec';
import { createAPIContext, loadExtension } from '@uwdata/vgplot';
import { parse as parseYAML } from 'yaml';
import { components } from './components/index.js';
import { ContribConnector } from './connector.js';
import { dataFormats, orderData } from './data.js';

const CONTEXT_KEYS = ['meta', 'config', 'data', 'params', 'plotDefaults'];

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
export class DashboardContext {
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

    const ast = parseSpec(
      { ...shared, data: orderData(shared.data), vspace: 0 },
      { dataFormats: dataFormats(), params: Object.entries(this.paramNodes) }
    );
    const ctx = new InstantiateContext({ api: this.api, baseURL: this.baseURL, params: this.params });
    this.addParams(ast.params, ctx);

    const queries = [
      ...extensions(ast).map(name => loadExtension(name)),
      ...Object.values(ast.data).map(node => node.instantiate(ctx)).filter(Boolean)
    ];
    const loaded = Promise.all(queries.map(query => this.coordinator.exec(query)));
    loaded.catch(err => console.error('Mosaic data loading failed:', err));
    this.loaded = Promise.all([this.loaded, loaded]);
    return this;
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
