import { clausePoints, MosaicClient } from '@uwdata/mosaic-core';
import { asTableRef, count, createTable, Query } from '@uwdata/mosaic-sql';
import { version } from '@perspective-dev/viewer/package.json';
import { getTheme } from '../theme.js';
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

// The chart plugins render in a module worker started from a blob URL, which
// Chrome refuses on file:// pages (opaque origin), leaving charts blank.
function loadCharts() {
  if (globalThis.location?.protocol === 'file:') {
    console.info('Perspective charts are unavailable on file:// pages; serve the page over HTTP to use them.');
    return null;
  }
  return import('@perspective-dev/viewer-charts');
}
const clients = new WeakMap;

// imported on first use: the packages define custom elements on import and
// are large, so the ESM build can split them into a separate chunk
function loadPerspective() {
  modules ??= (async () => {
    const [{ default: perspective }, { DuckDBHandler }, { default: viewer }] = await Promise.all([
      import('@perspective-dev/client'),
      import('@perspective-dev/client/virtual_servers/duckdb'),
      import('@perspective-dev/viewer'),
      import('@perspective-dev/viewer-datagrid'),
      loadCharts()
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
    this.onTheme = ({ detail: { theme } }) => {
      if (theme) this.restored = this.restored.then(() => this.shown && this.viewer.restore({ theme }));
    };
    globalThis.document?.addEventListener('mosaic-theme', this.onTheme);
  }

  destroy() {
    globalThis.document?.removeEventListener('mosaic-theme', this.onTheme);
    super.destroy();
  }

  // the pre-aggregator would answer with a materialized count, skipping query()
  get filterStable() {
    return false;
  }

  initialize() {
    this.stale = this.shown;
    return super.initialize();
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
    const stale = this.stale;
    this.stale = false;
    let table = this.from;
    if (filter.length) {
      table = `__mosaic_perspective_${this.id}_${generation}`;
      await mc.exec(createTable(table, Query.from(this.from).select('*').where(filter)));
    }
    const { table: _table, ...config } = this.shown
      ? await this.viewer.save()
      : { plugin: 'Datagrid', ...this.config, ...(getTheme() && { theme: getTheme() }) };
    // restore() validates the config against the previous table's columns
    await this.viewer.restore({ table: `${CATALOG}.${table}` });
    if (stale && previous === table) {
      // Perspective snapshots a table when it creates a view, and only creates
      // a view when the config changes, so pass through an empty filter first
      const [column] = Object.keys(await (await this.viewer.getTable()).schema());
      await this.viewer.restore({ filter: [[column, 'is null', null], [column, 'is not null', null]] });
    }
    await this.viewer.restore(config);
    this.shown = true;
    this.table = table;
    if (previous !== table && previous !== this.from) {
      await mc.exec(`DROP TABLE IF EXISTS ${asTableRef(previous)}`);
    }
  }

  /**
   * Update a selection when the user selects a grid row or a chart mark.
   * The datagrid emits `perspective-select` (null detail on deselect)
   * followed by `perspective-click`; charts emit `perspective-global-filter`
   * when a mark is selected (its tooltip pinned) or deselected.
   */
  selectRows(selection, selectBy) {
    const viewer = this.viewer;
    let gridSelected = false;
    this.config = {
      ...this.config,
      plugin_config: { edit_mode: 'SELECT_ROW', ...this.config.plugin_config }
    };
    const update = async (entries) => {
      if (!entries?.length) {
        selection.update(clausePoints(this.selectedFields ?? [], null, { source: this }));
        return;
      }
      const types = await (await viewer.getTable()).schema();
      this.selectedFields = entries.map(([field]) => field);
      const values = entries.map(([field, value]) => toValue(value, types[field]));
      selection.update(clausePoints(this.selectedFields, [values], { source: this }));
    };
    viewer.addEventListener('perspective-select', event => {
      gridSelected = event.detail != null;
      if (!gridSelected) update(null);
    });
    viewer.addEventListener('perspective-click', async event => {
      if (!gridSelected) return;
      const { group_by = [] } = await viewer.save();
      update(clickedValues(event.detail, group_by.length > 0, selectBy));
    });
    viewer.addEventListener('perspective-global-filter', event => {
      const { selected, insertConfigs = [] } = event.detail ?? {};
      const filter = insertConfigs.flatMap(config => config.filter ?? []);
      update(selected ? clickedValues({ config: { filter } }, true, selectBy) : null);
    });
  }

  reset() {
    this.viewer.setSelection?.(null);
    this.viewer.getPlugin?.()?.deselect?.();
  }
}

/**
 * The [field, value] pairs identifying a clicked row or chart mark.
 * @param {{ row?: Record<string, unknown>, config?: { filter?: any[] } }} detail
 * @param {boolean} grouped Whether the view groups rows, in which case `row`
 *  holds aggregates and the group values are in `config.filter`.
 * @param {string | string[]} [selectBy] Restrict to these fields.
 */
export function clickedValues({ row = {}, config } = {}, grouped, selectBy) {
  const values = new Map(grouped
    ? (config?.filter ?? []).filter(([, op]) => op === '==').map(([field, , value]) => [field, value])
    : Object.entries(row));
  const fields = selectBy ? [selectBy].flat() : [...values.keys()];
  return fields.filter(field => values.has(field)).map(field => [field, values.get(field)]);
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
