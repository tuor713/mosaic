# mosaic-contrib

Extensions to Mosaic that live outside the upstream packages, so the fork can
keep pulling from `uwdata/mosaic` with minimal conflicts.

## Layout and upstream footprint

`ext/` is its own pnpm workspace. It links to the upstream packages with
`link:` dependencies, so the upstream `pnpm-workspace.yaml` and
`pnpm-lock.yaml` are untouched. Upstream changes are limited to:

| File | Change |
|---|---|
| `packages/vgplot/spec/src/parse-spec.js` | `ParseContext` accepts a `dataFormats` option |
| `packages/vgplot/spec/src/ast/DataNode.js` | `parseData` consults `ctx.dataFormats` before the built-in formats |

After pulling from upstream, re-apply these if they conflict.

## Setup, build and test

```sh
pnpm install                      # at the repo root, as usual
cd ext && pnpm install
cd mosaic-contrib
pnpm build                        # dist/mosaic-contrib.mjs and dist/mosaic-contrib.iife.js
pnpm test
pnpm dev                          # serves examples/index.html from source
```

Bundles are built from the upstream TypeScript sources directly (the
`@uwdata/source` export condition), so upstream packages need not be built
first. DuckDB-WASM is loaded from jsDelivr at runtime.

| Bundle | Use |
|---|---|
| `mosaic-contrib.iife.js` | Classic `<script>`; defines `window.MosaicContrib`. Works from `file://`. |
| `mosaic-contrib.mjs` | ES module; needs HTTP (browsers block module scripts on `file://`). |

From `file://`, specs must be inline in the page, since relative files can't
be fetched; backend requests work if the backend allows any origin.

## HTML elements

A dashboard is a `<mosaic-context>` holding shared definitions (`config`,
`data`, `params`, `plotDefaults`) and any number of `<mosaic-view>` elements,
each holding a spec fragment with one component (`plot`, `input`, `vconcat`,
...). Page HTML and CSS do the layout; views share params and selections by
name, so a brush in one view filters the others.

```html
<script src="mosaic-contrib.iife.js"></script>

<mosaic-context id="dashboard">
  <script type="text/yaml">
    config: { sources: { trino: { url: "https://host/trino" } } }
    data: { flights: { type: trino, query: "SELECT ..." } }
    params: { brush: { select: crossfilter } }
  </script>
  <div class="grid">
    <mosaic-view>
      <script type="text/yaml">
        plot: [ { mark: rectY, data: { from: flights, filterBy: $brush }, x: { bin: delay }, y: { count: } },
                { select: intervalX, as: $brush } ]
      </script>
    </mosaic-view>
  </div>
</mosaic-context>

<mosaic-view src="views/distance.yaml"></mosaic-view>  <!-- outside the context is fine -->

<script>
  document.getElementById('dashboard').credentials = (source) => ({ user: 'me', password: '...' });
</script>
```

- Specs are inline `<script type="text/yaml">` or `application/json` children,
  or fetched from a `src` URL (HTTP only).
- A view uses its enclosing context, or the page's only `<mosaic-context>`.
  One dashboard per page.
- Views may define new params and `plotDefaults` (merged over the context's);
  `data` and `config` belong in the context.
- Elements start once the document is parsed, so page scripts can set
  `credentials` first. The callback may return a promise, e.g. resolved by a
  login form.
- Errors are shown in place of the failing element.

`<mosaic-context>` properties: `ready` (promise of the `DashboardContext`),
`loaded`, `params` (Map of Params/Selections), `coordinator`, `connector`,
`api` (vgplot API), `credentials`, `context`. Events: `mosaic-ready`,
`mosaic-loaded`, `mosaic-error`.

`<mosaic-view>` properties: `ready` (promise of the rendered element), `spec`.
Events: `mosaic-view-ready`, `mosaic-error`. All events bubble.

### JavaScript API

`new DashboardContext({ api, baseURL, credentials })` is the non-DOM core:
`load(spec)` registers sources, queues data loads and creates params;
`view(spec)` resolves to a view's DOM element.

`mount(element, spec, options)` mounts a complete single spec (shared
definitions plus a root component) into an element and resolves to
`{ element, context, params, coordinator, connector, loaded }`.

Views render as their tables finish loading rather than waiting for all data.
`MosaicContrib.vg` is the vgplot API for further scripting.

## Data sources

Backends are configured under `config.sources`; credentials never go in the
spec.

```yaml
config:
  sources:
    trino: { type: arrow-api, url: "http://localhost:8888/trino", catalog: hive, schema: prod }
data:
  orders:  { type: trino, query: "SELECT ... FROM orders" }
  regions: { type: trino, query: "SELECT ...", schema: ref }
  joined:  { type: table, dependsOn: [orders, regions], query: "SELECT ... FROM orders JOIN regions ..." }
  snapshot: { type: arrow, file: data/snapshot.arrows }
```

| Type | Fields | Loads |
|---|---|---|
| `trino` | `query`, `source` (default `trino`), plus any request field overriding the source config (e.g. `catalog`, `schema`) | Result of the query on an `arrow-api` source |
| `arrow` | `file` | An Arrow IPC stream file fetched by URL |
| `table` | `query`, optional `dependsOn`, `replace`/`temp`/`view` | A DuckDB table from SQL, as upstream |

All three accept `dependsOn` (a name or list of names).

### Arrow API contract

`arrow-api` sources `POST` JSON to `url`: the source's fields (except `type`
and `url`), the dataset's request fields, the credentials' `user`/`password`,
`query`, and `format: "arrow"`. The response must be an Arrow IPC stream; on
failure, the response text is reported. If the credentials include a `token`,
it is sent as `Authorization: Bearer <token>`.

`examples/mock-arrow-api.py` implements this contract on DuckDB for local
development (`DELAY=<seconds>` simulates a slow backend).

### Credentials

`credentials(sourceName, sourceConfig)` may return credentials or a promise of
them, so a page can show a login form and resolve when it is submitted. It is
called once per source; a rejected call is retried on the next load.

### Loading order and parallelism

Data loads are queued with the coordinator in spec order, after reordering so
each definition follows its `dependsOn`. The query manager runs a load as soon
as no earlier queued load writes a table it reads:

- `trino` and `arrow` loads read no DuckDB tables, so they all fetch in parallel.
- A `table` with `dependsOn` waits only for the listed tables.
- A `table` without `dependsOn` keeps upstream behavior: its SQL is not
  analyzed, so it waits for all earlier loads.
- Plot queries wait for the tables they read, so each view renders as soon as
  its own data is ready.

Internally, each `trino`/`arrow`/`dependsOn` load is a job registered with
`ContribConnector`, a wrapper around `DuckDBWASMConnector`. The coordinator
sees a placeholder `CREATE TABLE <name> AS SELECT <id> AS "__contrib_job" FROM
<dependsOn...>`, which gives the query manager the right table dependencies;
the connector runs the job instead of the SQL.
