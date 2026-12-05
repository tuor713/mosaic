import { clausePoints, MosaicClient } from '@uwdata/mosaic-core';
import { asTableRef, count, createTable, Query } from '@uwdata/mosaic-sql';
import { version } from '@perspective-dev/viewer/package.json';
import { injectStylesheet } from './styles.js';

const CATALOG = 'memory';

/**
 * Where Perspective's WebAssembly and theme stylesheet are loaded from.
 * Change before the first grid is created to serve them elsewhere.
 */
export const perspectiveAssets = {
  viewerWasm: `https://cdn.jsdelivr.net/npm/@perspective-dev/viewer@${version}/dist/wasm/perspective-viewer.wasm`,
  serverWasm: `https://cdn.jsdelivr.net/npm/@perspective-dev/server@${version}/dist/wasm/perspective-server.wasm`,
  themes: `https://cdn.jsdelivr.net/npm/@perspective-dev/viewer@${version}/dist/css/themes.css`
};

let modules;
const clients = new WeakMap;

// imported on first use: the packages define custom elements on import and
// are large, so the ESM build can split them into a separate chunk
function loadPerspective() {
  modules ??= (async () => {
    const [{ default: perspective }, { DuckDBHandler }, { default: viewer }] = await Promise.all([
      import('@perspective-dev/client'),
      import('@perspective-dev/client/virtual_servers/duckdb'),
      import('@perspective-dev/viewer'),
      import('@perspective-dev/viewer-datagrid')
    ]);
    injectStylesheet(perspectiveAssets.themes);
    await viewer.init({
      viewer: fetch(perspectiveAssets.viewerWasm),
      server: () => fetch(perspectiveAssets.serverWasm)
    });
    return { perspective, DuckDBHandler };
  })();
  return modules;
}

/**
 * Get a Perspective client that reads the coordinator's DuckDB-WASM tables.
 * @param {import('@uwdata/mosaic-core').Coordinator} coordinator
 */
function perspectiveClient(coordinator) {
  const connector = coordinator.databaseConnector();
  const db = connector?.db ?? connector;
  if (!db?.getConnection) {
    throw new Error('The perspective component requires a DuckDB-WASM connector.');
  }
  let client = clients.get(db);
  if (!client) {
    client = (async () => {
      const { perspective, DuckDBHandler } = await loadPerspective();
      const handler = new DuckDBHandler(await db.getConnection());
      return perspective.worker(perspective.createMessageHandler(handler));
    })();
    clients.set(db, client);
  }
  return client;
}

let nextId = 0;

/**
 * Keeps a `<perspective-viewer>` in sync with Mosaic. The grid shows the
 * `from` table, filtered by `filterBy`, and clicking a row updates the `as`
 * selection with the row's `selectBy` column values.
 *
 * Perspective's DuckDB server caches tables by name and requires base tables
 * (it orders by `rowid`, which views lack), so each filter state is written
 * to a new table that the viewer is switched to.
 */
export class PerspectiveClient extends MosaicClient {
  constructor(viewer, { from, filterBy, as, selectBy, viewer: config = {} }) {
    super(filterBy);
    if (!from) throw new Error('A perspective grid requires a "from" table.');
    this.viewer = viewer;
    this.from = from;
    this.config = config;
    this.id = ++nextId;
    this.generation = 0;
    this.table = from;
    this.filter = null;
    this.restored = Promise.resolve();
    if (as) this.selectRows(as, selectBy);
  }

  // the pre-aggregator would answer with a materialized count, skipping query()
  get filterStable() {
    return false;
  }

  async prepare() {
    const client = await perspectiveClient(this.coordinator);
    await customElements.whenDefined('perspective-viewer');
    this.viewer.load(client);
  }

  query(filter = []) {
    this.filter = filter;
    return Query.from(this.from).select({ count: count() }).where(filter);
  }

  queryResult(data) {
    this.rows = Number(data.toArray()[0]?.count);
    return this;
  }

  update() {
    const filter = [this.filter ?? []].flat();
    const generation = ++this.generation;
    this.restored = this.restored.then(() => this.show(filter, generation)).catch(err => {
      console.error('Perspective update failed:', err);
    });
    return this;
  }

  async show(filter, generation) {
    if (generation !== this.generation) return;
    const mc = this.coordinator;
    const previous = this.table;
    let table = this.from;
    if (filter.length) {
      table = `__mosaic_perspective_${this.id}_${generation}`;
      await mc.exec(createTable(table, Query.from(this.from).select('*').where(filter)));
    }
    const { table: _table, ...config } = this.shown
      ? await this.viewer.save()
      : { plugin: 'Datagrid', ...this.config };
    // restore() validates the config against the previous table's columns
    await this.viewer.restore({ table: `${CATALOG}.${table}` });
    await this.viewer.restore(config);
    this.shown = true;
    this.table = table;
    if (previous !== table && previous !== this.from) {
      await mc.exec(`DROP TABLE IF EXISTS ${asTableRef(previous)}`);
    }
  }

  /**
   * Update a selection when the user selects a row. Perspective emits
   * `perspective-select` (null detail on deselect) followed by
   * `perspective-click` with the row's values.
   */
  selectRows(selection, selectBy) {
    const viewer = this.viewer;
    let selected = false;
    this.config = {
      ...this.config,
      plugin_config: { edit_mode: 'SELECT_ROW', ...this.config.plugin_config }
    };
    viewer.addEventListener('perspective-select', event => {
      selected = event.detail != null;
      if (!selected) {
        selection.update(clausePoints(this.selectFields(selectBy, null), null, { source: this }));
      }
    });
    viewer.addEventListener('perspective-click', async event => {
      const { row } = event.detail ?? {};
      if (!selected || !row) return;
      const fields = this.lastFields = this.selectFields(selectBy, row);
      const types = await (await viewer.getTable()).schema();
      const values = fields.map(f => toValue(row[f], types[f]));
      selection.update(clausePoints(fields, [values], { source: this }));
    });
  }

  reset() {
    this.viewer.setSelection?.(null);
  }

  selectFields(selectBy, row) {
    if (selectBy) return [selectBy].flat();
    return row ? Object.keys(row) : this.lastFields ?? [];
  }
}

function toValue(value, type) {
  return (type === 'date' || type === 'datetime') && value != null ? new Date(value) : value;
}

/** @type {import('./registry.js').ComponentFactory} */
export function perspectiveGrid(options, { coordinator }) {
  const viewer = document.createElement('perspective-viewer');
  viewer.style.display = 'block';
  viewer.style.height = options.height ?? '400px';
  if (options.width) viewer.style.width = options.width;
  const from = options.from ?? options.perspective;
  const client = new PerspectiveClient(viewer, { ...options, from });
  coordinator.connect(client);
  viewer.mosaicClient = client;
  return viewer;
}
