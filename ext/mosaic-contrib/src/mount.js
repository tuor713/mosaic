import { coordinator as globalCoordinator } from '@uwdata/mosaic-core';
import { astToDOM, InstantiateContext, parseSpec } from '@uwdata/mosaic-spec';
import { createAPIContext, loadExtension } from '@uwdata/vgplot';
import { parse as parseYAML } from 'yaml';
import { ContribConnector } from './connector.js';
import { dataFormats, orderData } from './data.js';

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
 * Mount a Mosaic spec into a DOM element.
 *
 * Unlike `astToDOM`, the returned promise resolves once the views are built,
 * not when all data has loaded: views render as the tables they read become
 * available. Use the returned `loaded` promise to wait for all data.
 * @param {Element} element The container element.
 * @param {object | string} spec The spec, as an object or YAML/JSON text.
 * @param {object} [options]
 * @param {string} [options.baseURL] The base URL for loading data files.
 * @param {import('./connector.js').CredentialsProvider} [options.credentials]
 *  Callback providing credentials for backend sources.
 * @param {ReturnType<typeof createAPIContext>} [options.api] vgplot API context.
 */
export async function mount(element, spec, {
  baseURL = globalThis.document?.baseURI,
  credentials,
  api = createAPIContext()
} = {}) {
  if (typeof spec === 'string') spec = parseSpecText(spec);
  const { coordinator } = api.context;
  const connector = contribConnector(coordinator);
  if (credentials) connector.credentials = credentials;
  for (const [name, source] of Object.entries(spec.config?.sources ?? {})) {
    connector.addSource(name, source);
  }

  const ast = parseSpec(
    { ...spec, data: orderData(spec.data) },
    { dataFormats: dataFormats() }
  );
  const ctx = new InstantiateContext({ api, baseURL });
  const loaded = Promise.all(
    [...extensions(ast).map(name => loadExtension(name)), ...dataQueries(ast, ctx)]
      .map(query => coordinator.exec(query))
  );
  loaded.catch(err => console.error('Mosaic data loading failed:', err));

  const view = Object.assign(Object.create(Object.getPrototypeOf(ast)), ast, { data: {} });
  const { element: content, params } = await astToDOM(view, { api, baseURL });
  element.replaceChildren(content);
  return { element: content, params, coordinator, connector, loaded };
}

function dataQueries(ast, ctx) {
  return Object.values(ast.data)
    .map(node => node.instantiate(ctx))
    .filter(Boolean);
}

function extensions(ast) {
  const exts = new Set([ast.config?.extensions ?? []].flat());
  for (const node of Object.values(ast.data)) {
    if (node.format === 'spatial') exts.add('spatial');
  }
  return [...exts];
}
