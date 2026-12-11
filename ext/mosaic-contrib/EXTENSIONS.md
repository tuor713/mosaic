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
| `packages/vgplot/spec/src/index.ts` | Exports `componentMap`, to extend the spec components |

After pulling from upstream, re-apply these if they conflict.

## Setup, build and test

```sh
pnpm install                      # at the repo root, as usual
cd ext && pnpm install
cd mosaic-contrib
pnpm build                        # dist/mosaic-contrib.{mjs,iife.js,css}
pnpm test
pnpm dev                          # serves examples/index.html from source
pnpm themes                       # regenerate the Perspective theme palettes
```

`examples/index.html` runs from source; the other examples load the built
bundle, so run `pnpm build` first. They can be opened from `file://`, through
`pnpm dev` (which serves `dist/` unmodified), or from any static server. All
examples expect the Arrow API on `http://localhost:8888/trino`, e.g.
`uv run --no-project --with duckdb --with pyarrow examples/mock-arrow-api.py`.

Bundles are built from the upstream TypeScript sources directly (the
`@uwdata/source` export condition), so upstream packages need not be built
first. DuckDB-WASM is loaded from jsDelivr at runtime.

| Bundle | Use |
|---|---|
| `mosaic-contrib.iife.js` | Classic `<script>`; defines `window.MosaicContrib`. Works from `file://`. |
| `mosaic-contrib.css` | Component styles; link it from every page (see [Styling](#styling)). |
| `mosaic-contrib.mjs` | ES module; needs HTTP (browsers block module scripts on `file://`). Perspective is split into chunks loaded on first use, so keep the `dist/` files together. |

From `file://`, specs must be inline in the page, since relative files can't
be fetched; backend requests work if the backend allows any origin.

## HTML elements

A dashboard is a `<mosaic-context>` holding shared definitions (`config`,
`data`, `params`, `plotDefaults`) and any number of `<mosaic-view>` elements,
each holding a spec fragment with one component (`plot`, `input`, `vconcat`,
...). Page HTML and CSS do the layout; views share params and selections by
name, so a brush in one view filters the others.

```html
<link rel="stylesheet" href="mosaic-contrib.css">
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
  or fetched from a `src` URL (HTTP only). Short specs can go in a `spec`
  attribute instead: `<mosaic-view spec="{ card: Days, from: weather }">`.
  Use double quotes around the attribute and single quotes inside, and write
  `&` as `&amp;`; the script form needs no escaping, so prefer it for SQL.
  An element takes exactly one of the three.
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
`api` (vgplot API), `credentials`, `context`, and `reload(...tables)`.
Events: `mosaic-ready`, `mosaic-loaded`, `mosaic-reloading`,
`mosaic-reloaded`, `mosaic-error`.

`<mosaic-view>` properties: `ready` (promise of the rendered element), `spec`.
Events: `mosaic-view-ready`, `mosaic-error`. All events bubble.

### Loading progress

```html
<mosaic-progress></mosaic-progress>
```

An optional overlay listing data loads, one line per table, like package
manager downloads: a spinner while loading, the table's data type, the
downloaded size or what it is waiting for (`waiting for positions`), and the
time taken. Times show in milliseconds up to 1s, then seconds with two
decimals up to 5s and one decimal up to 20s, then whole seconds, then
minutes and seconds. Tables load in parallel
unless one `dependsOn` another; a table's time counts from when it actually
starts, not while it waits.

The overlay stays hidden while a source waits for its `credentials` callback,
so it does not cover a login dialog, and shows once the login completes; the
login time is not counted. A rejected login shows as failed loads.

The first load shows centered over the page; reloads (e.g. after a param
change, and periodic refreshes if `config.refresh.progress` is set) show in
the bottom-right corner, listing only the reloaded tables,
so the page stays usable. The overlay hides one second after loading
finishes; after a failure it stays up, with the error, until dismissed with
×. Attributes: `hide-delay` (milliseconds, default 1000) and `initial-only`
(skip reloads). It belongs to the enclosing `<mosaic-context>`, or the
page's only one. With `mount()`, append
`MosaicContrib.progressOverlay(result.context, { hideDelay, reloads })`
to the page instead.

To inspect times afterwards, add `<mosaic-progress-button>` to the page
header (or `MosaicContrib.progressButton(result.context)`). It reopens the
overlay with the last batch of loads, the initial load, a reload or a
refresh, even one that was not shown, and keeps it open until closed with ×,
Escape, a click outside the panel or the button again. The overlay
must be on the page; the button does nothing without it.

The overlay reads `DashboardContext.progress`, a Map from table name to
`{ name, type, source, dependsOn, status, reason, start, end, bytes, error }` with
status `queued`, `auth` (waiting for the source's credentials), `loading`,
`done`, `error` or `cancelled`, and reason `load`, `reload` or `refresh`;
the context dispatches a `progress` event
(detail: the entry) on each change, for custom displays. While credentials
are requested, `context.authPending` holds the source names and the context
dispatches `auth` events (detail: `{ source, pending, error }`); the
connector's underlying events are `credentialsstart` and `credentialsend`.
Times are `performance.now()` values. Styled by `.mosaic-progress`
(`[data-mode="initial" | "reload" | "inspect"]`, `[data-failed]`), `-panel`, `-header`,
and `.mosaic-progress-row[data-status]`.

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

`arrow-api` sources `POST` JSON to `url` with `format: "arrow"`, then the
source's fields (except `type` and `url`), the credentials' `user`/`password`,
and the dataset's request fields with `query`; later ones win. Any other
field passes through as is, so backend options go straight into the source
or dataset:

```yaml
config:
  sources:
    trino: { type: arrow-api, url: "https://host/trino", env: uat, catalog: hive }
data:
  positions: { type: trino, env: prod, query: "SELECT ..." }   # env: prod for this one
```

Field values are sent as written, without param binding; only `query` takes
`$param` references. A source may override `format` for a backend that names
its Arrow format differently, but the response must still be an Arrow IPC
stream; on failure, the response text is reported. If the credentials include
a `token`, it is sent as `Authorization: Bearer <token>`.

The stream's end-of-stream marker may be omitted (DuckDB's writer omits it);
it is appended before inserting, since DuckDB-WASM otherwise silently creates
no table.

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

## Param-dependent data

Queries of `trino` and `table` definitions can reference Params and
Selections as `$name`; the table is reloaded when their values change, along
with every definition that lists it in `dependsOn` (transitively), and then
all views refresh. See `examples/params.html`.

```yaml
params:
  cob: 2026-11-30
  range: { select: single }          # set by an intervalX brush elsewhere
data:
  risk: { type: trino, query: "SELECT * FROM risk WHERE cob = DATE $cob" }
  totals: { type: table, dependsOn: risk, query: "SELECT book, sum(pv) AS pv FROM risk GROUP BY ALL" }
  volumes:
    type: trino
    debounce: 400                    # wait for a brush to settle
    query: >
      SELECT day, sum(qty) AS qty FROM trades
      WHERE $range[0] IS NULL OR day BETWEEN $range[0] AND $range[1]
      GROUP BY ALL
```

Values are inserted as SQL literals that DuckDB and Trino both accept:

| Value | Literal |
|---|---|
| string | `'O''Brien'` (YAML dates like `2026-11-30` are strings: write `DATE $cob`) |
| number, bigint, boolean | `42`, `TRUE` |
| Date | `DATE '2026-11-30'` at UTC midnight, else `TIMESTAMP '2026-11-30 13:05:07.009'` |
| array | comma-separated, for `IN ($books)`; `$range[0]` picks an element |
| null, undefined, missing element | `NULL` |

References inside string literals, quoted identifiers (e.g. Hive's
`"$path"`) and comments are left alone.

Reload behavior:

- Changes within `debounce` milliseconds (default 50) are reloaded together;
  param events that leave the query unchanged do not reload.
- A newer reload aborts an older one still fetching; its table is kept until
  the new data arrives. The initial load is never aborted: a reload queues
  behind it.
- Readers of a reloading table wait for it, then pre-aggregated tables and
  cached results are dropped and every client is re-initialized, so field
  extents, menu options and Perspective grids refresh too. Selections are kept.
- Only definitions loaded by mosaic-contrib reload: `trino`, `arrow`, and
  `table` with `dependsOn` or params. A plain `table` derived from a reloaded
  table needs `dependsOn` to follow it.

`<mosaic-context>` sets the `reloading` attribute while a reload runs and
emits `mosaic-reloading` and `mosaic-reloaded` (detail: `{ tables }`), or
`mosaic-error` with the error, in which case the old data stays.
`context.reload(...tables)` (or the element's `reload()`) reloads on demand;
without arguments it reloads every reloadable table. Event details also carry
a `reason`: `reload`, or `refresh` for periodic refreshes.

## Periodic refresh

```yaml
config:
  refresh:
    interval: 5m        # starting interval; default off
    intervals: [1m, 5m, 15m, 1h]   # choices offered; default 1m 2m 5m 10m 15m 30m 1h 2h 4h 24h
    progress: false     # show the loading overlay during refreshes; default false
data:
  positions: { type: trino, query: ..., refresh: 1m }      # own rate
  reference: { type: trino, query: ..., refresh: false }   # never refreshed
  risk: { type: trino, query: ... }                        # the dashboard interval
  summary: { type: table, dependsOn: [positions, risk], query: ... }   # after its sources
```

```html
<header>
  <h1>Risk</h1>
  <mosaic-refresh></mosaic-refresh>
</header>
```

Dashboards reload their data periodically, as `reload()` does. Intervals are
a number with `s`, `m`, `h` or `d`, or `off`. Each `trino`, `arrow` or
`table` definition without `dependsOn` follows the dashboard interval, unless
it sets its own `refresh` rate (or `false`, or `never`, to keep its first
load). Tables with `dependsOn` reload after the tables they depend on; a
plain `table` reading another table needs `dependsOn` to follow it.

- Each table's next refresh is timed from the end of its previous load,
  including reloads after param changes. Tables due within a tenth of their
  rate (at most a second) of each other refresh together.
- A due refresh waits until running reloads finish, and refreshes never
  overlap. A param change during a refresh supersedes that table's refresh,
  as it would an older reload.
- Off pauses all refreshes, including tables with their own rate.
- Refreshes pause while the page is hidden (another tab, a minimized
  window); overdue tables refresh once it is visible again.
- A failed refresh keeps the old data, and the next one retries. The refresh
  control shows the failure.

`<mosaic-refresh>` (or `MosaicContrib.refreshControl(context, { label })`,
e.g. with `mount()`) is a control for a page header: a button that refreshes
every table except those with `refresh: false` now, and a menu of intervals.
It spins while a refresh runs; after a failure it shows a warning and the
error, also in its tooltip, which otherwise tells when data was last
refreshed. It belongs to the enclosing `<mosaic-context>`, or the page's only
one.

The user's choice is remembered for the page (in `localStorage`) and shown
in the page URL as `?refresh=5m`, so the URL can be shared. The URL takes
precedence over the remembered choice, which takes precedence over
`config.refresh.interval`.

From JavaScript, `context.refresher` (also on `<mosaic-context>`) has
`interval` (milliseconds, or null when off), `setInterval(ms)`,
`refreshNow()`, `lastRefresh` and `error`, and emits `change`,
`refreshstart` and `refreshend` (detail: `{ tables, error }`).

## UI components

Components are available in view specs, from JavaScript via
`MosaicContrib.createComponent(name, options)`, and can be added with
`defineComponent`. Option values like `$brush` resolve to the dashboard's
Params and Selections.

### card

```yaml
{ card: Avg delay, from: flights, value: { avg: delay }, filterBy: $brush, format: { maximumFractionDigits: 1 } }
```

Shows one aggregate value. `value` is SQL text (`"count(DISTINCT date)"`) or
one of `avg count first last max median min mode stddev sum variance` with a
column (`{ count: }` counts rows). `format` takes `Intl.NumberFormat` options;
the label defaults to the `card` value.

Cards query exact values. With `preagg: true` they use Mosaic's
pre-aggregation like charts do: faster on large tables, but interval brushes
snap to pixel bins, so values are approximate (e.g. 9,779 instead of 9,480
for a delay brush on the flights example).

### filters

```yaml
{ filters: $brush, label: Flight filters, empty: None }
```

Lists a selection's active clauses, each with a button to clear it, plus
"Clear all" for several. Clearing also resets the clause's source, so brushes
and grid row highlights disappear.

### slicer

A horizontal row of toggle buttons that filters a selection or sets a param.

```yaml
slicer: book                # the column to slice on
from: positions             # its distinct values become the options
as: $filter                 # a selection to filter, or a param to set
filterBy: $filter           # optional: options narrow with other filters
multiple: true              # select several options (default: one at a time)
value: FX                   # optional initial selection
label: Book                 # defaults to the column; false for none
all: All                    # the clear-selection button; false for none
```

Options can also be listed explicitly, as values of the column, as
`{ label, value }` (an array value means any of its values) or as a map from
label to value or filter. A filter maps columns to values that all must
match, which suits segments spanning several columns:

```yaml
slicer: product
options: [BOND, IRS, { label: Swaptions, value: [SWAPTION, CAPFLOOR] }]
---
slicer: Segment             # only a label here, as no option uses the column
options:
  IG Cash: { product: BOND, ratingtier: IG }
  HY Cash: { product: BOND, ratingtier: HY }
  Rates: { product: [IRS, SWAPTION] }
multiple: true
as: $filter
```

Selecting several options combines them with OR. With `from` and explicit
options, options with no matching rows (after `filterBy`) are hidden; this
counts every option in one query on each filter change. Selected options stay
visible so they can be cleared.

Without *multiple*, clicking the selected option clears it. With *multiple*,
clicks toggle options and Ctrl/Cmd-click selects only that option. A param
gets the selected value (or an array of values with *multiple*), where a
filter option's value is its label; a param with an array value suits SQL
like `WHERE book IN ($books)`. The slicer follows later param updates.

Selected buttons have `aria-pressed="true"`, and show a ✓ when
`mosaic-contrib.css` is missing.

### perspective

```yaml
perspective: flights        # the table
filterBy: $brush            # filter the grid by a selection
as: $pick                   # update a selection when a row is selected
selectBy: [weather]         # the row columns for that selection (default: all)
height: 300px
viewer: { sort: [[delay, desc]], columns: [delay, distance] }   # Perspective viewer config
```

A Perspective 5.11 viewer on the dashboard's DuckDB-WASM tables, through
Perspective's DuckDB virtual server; it requires the DuckDB-WASM connector.
Users' settings (sort, columns, plugin, theme, ...) persist across filter
changes.

`viewer` takes any Perspective viewer config, including:

- `plugin`: `Datagrid` (default) or a chart from
  `@perspective-dev/viewer-charts`: `X Bar`, `Y Bar`, `Y Line`, `Y Scatter`,
  `Y Area`, `Scatter`, `Line`, `Density`, `Treemap`, `Sunburst`, `Heatmap`,
  `Candlestick`, `OHLC`, `Map Scatter`, `Map Line`, `Map Density`.
- `theme`: `Pro` (default, follows the page's light/dark preference),
  `Pro Light`, `Pro Dark`, `Blueprint`, `Botanical`, `Dracula`, `Eggplant`,
  `Gruvbox Light`, `Gruvbox Dark`, `Ledger`, `Monokai`, `Nord`, `Phosphor`,
  `Solarized`, `Solarized Dark`, `Vaporwave`, `Velvet`.
- `group_by`, `split_by`, `columns`, `aggregates`, `sort`, `filter`, ...

```yaml
{ perspective: weather, as: $pick, height: 300px,
  viewer: { plugin: Y Bar, group_by: [weather], columns: [temp_max], aggregates: { temp_max: avg }, theme: Pro Dark } }
```

With `as`, selecting a grid row, or a chart mark (which pins its tooltip),
sets the selection; deselecting clears it. Grouped grids and charts select by
their group values (`group_by`/`split_by`), flat grids by the row's values;
`selectBy` restricts either to the listed fields.

Charts are unavailable on `file://` pages: they render in a module worker
started from a blob URL, which Chrome refuses there, so the chart plugins are
not loaded and the plugin menu offers only the datagrid. Serve the page over
HTTP to use charts.

Perspective's DuckDB server caches tables by name and only works on base
tables (it orders by `rowid`, which views lack), so each filter change writes
the filtered rows to a new table (`__mosaic_perspective_<id>_<n>`) that the
grid switches to; the previous one is dropped. Unfiltered grids read the
source table directly. Expect a copy of the filtered rows per change.

Perspective's WebAssembly and theme CSS load from jsDelivr (the stylesheet
with CORS, since the viewer reads its rules to discover the themes); override
`MosaicContrib.perspectiveAssets` before the first grid is created to serve
them elsewhere.

### Styling

Components carry no styles of their own; `mosaic-contrib.css` (or
`import 'mosaic-contrib/style.css'` with a bundler) styles them, along with
upstream inputs (`menu`, `slider`, `search`, `table`) inside `<mosaic-view>`
and `mount()` containers (which get the `mosaic-contrib` class). Without it,
components work but are unstyled, and the console warns once.

The rules sit in the `mosaic-contrib` cascade layer, so any unlayered page
rule wins over them regardless of specificity, including over state rules:
an unlayered `.mosaic-slicer-option { background: #eee }` also replaces the
selected background. To tweak a property while keeping states, add the rule
to the layer, where normal specificity applies:

```css
@layer mosaic-contrib { .mosaic-slicer-option { background: #eee; } }
```

To theme, override the variables:

```css
:root { --mosaic-accent: #b6423d; --mosaic-radius: 4px; }
```

| Variable | Use |
|---|---|
| `--mosaic-accent`, `--mosaic-on-accent` | Selected slicer options and their text |
| `--mosaic-text`, `--mosaic-muted` | Values; labels and secondary text |
| `--mosaic-surface`, `--mosaic-border` | Card, button and table header backgrounds; borders |
| `--mosaic-chip`, `--mosaic-hover` | Filter chips; table row hover |
| `--mosaic-radius` | Card corners |

Colors follow the page's `color-scheme`: set `:root { color-scheme: light dark; }`
for dark mode with the OS setting. Unlayered variable overrides on `:root`
also win over the [themes](#themes).

Component markup is part of the API: `.mosaic-card` (`-label`, `-value`),
`.mosaic-filters` (`-label`, `-empty`, `-clear`) with `.mosaic-filter` chips,
and `.mosaic-slicer` (`-label`, `-options`, `-option[aria-pressed]`, `-status`,
with `-options[aria-busy]` while loading). Perspective grids are styled by
their theme (`viewer: { theme: ... }`, or the page's theme) and `--psp-*`
variables.

### Themes

```html
<header>
  <h1>Risk</h1>
  <mosaic-theme-switcher></mosaic-theme-switcher>
</header>
```

A menu button for a page header that switches the page between palettes
matching Perspective's themes (Pro, Pro Light, Pro Dark, Dracula, Nord,
Solarized, ...). Choosing one restyles the Mosaic components and switches
every Perspective grid on the page to the Perspective theme of the same name,
so both look alike. The choice is remembered (in `localStorage`) and applied
when a switcher is created on a later visit. Attributes: `themes`
(comma-separated names to offer, default all), `value` (theme when none is
remembered, default `Pro`, which follows the OS light/dark setting),
`compact` (show the swatch only) and `label` (accessible name). From
JavaScript: `MosaicContrib.themeSwitcher({ themes, value, compact, label })`
returns the element.

The page's theme is the `data-mosaic-theme` attribute of the root element:
it sets the `--mosaic-*` variables and `color-scheme`, and gives the page the
theme's background and text color (an unlayered page rule overrides these).
The attribute also works on any element, to theme a part of the page, though
only the page's theme switches grids. `MosaicContrib.setTheme(name)` sets the
page's theme without a switcher (`null` restores the default styles);
`getTheme()` reads it; a `mosaic-theme` event (detail: `{ theme }`) on the
document announces changes. While a page theme is set, it overrides a grid's
`viewer: { theme }`; users can still change a single grid's theme from its
own settings menu.

The palettes in `src/perspective-themes.css` are generated from Perspective's
theme stylesheet by `pnpm themes` (needs Chrome, through Playwright); rerun it
after upgrading Perspective.

### Writing components

```js
MosaicContrib.defineComponent('badge', (options, { coordinator }) => {
  const el = document.createElement('span');
  // options.filterBy etc. arrive as Selection instances; connect a
  // MosaicClient to the coordinator to query data
  return el;
});
```

A component that publishes selection clauses should pass itself (or an object
with a `reset()` method) as the clause `source`, so the filters component can
reset it.
