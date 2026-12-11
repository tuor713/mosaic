import { progressButton, ProgressOverlay } from './components/progress.js';
import { refreshControl } from './components/refresh-control.js';
import { themeSwitcher } from './components/theme-switcher.js';
import { DashboardContext, parseSpecText } from './context.js';

// lets the module load outside browsers, e.g. in Node tests
const Base = globalThis.HTMLElement ?? class {};

const SPEC_SCRIPT = ':scope > script[type="text/yaml"], :scope > script[type="application/json"]';

/**
 * Run a callback once the document is parsed, so that page scripts have run
 * and an element's inline spec children exist. Custom elements upgrade as
 * soon as their start tag is parsed, before their children.
 * @param {() => void} callback
 */
function whenParsed(callback) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', callback, { once: true });
  } else {
    queueMicrotask(callback);
  }
}

/**
 * Read an element's spec from its `spec` attribute (YAML or JSON text), its
 * `src` attribute, or an inline script child.
 * @param {Element} element
 * @returns {Promise<object | null>}
 */
async function readSpec(element) {
  const text = element.getAttribute('spec');
  const src = element.getAttribute('src');
  const script = element.querySelector(SPEC_SCRIPT);
  if ([text, src, script].filter(x => x != null).length > 1) {
    throw new Error('Give a spec by one of the spec attribute, the src attribute, or an inline script.');
  }
  if (text != null) return parseSpecText(text);
  if (src) {
    const res = await fetch(new URL(src, document.baseURI));
    if (!res.ok) throw new Error(`Failed to load spec ${src}: HTTP status ${res.status}`);
    return parseSpecText(await res.text());
  }
  return script ? parseSpecText(script.textContent) : null;
}

function emit(element, type, detail) {
  element.dispatchEvent(new CustomEvent(type, { bubbles: true, detail }));
}

function showError(element, error) {
  console.error(error);
  const message = document.createElement('pre');
  message.className = 'mosaic-error';
  message.textContent = String(error?.message ?? error);
  element.replaceChildren(message);
  emit(element, 'mosaic-error', { error });
}

/**
 * `<mosaic-context>` holds a dashboard's data sources, params, and plot
 * defaults. It starts loading once the document is parsed, so page scripts
 * can set `credentials` first. Any content of a spec other than shared
 * definitions is ignored; use `<mosaic-view>` elements for display.
 *
 * Events: `mosaic-ready` (params exist, data loading started),
 * `mosaic-loaded` (all data loaded), `mosaic-reloading` and `mosaic-reloaded`
 * (detail: `{ tables }`), `mosaic-error`. The `reloading` attribute is set
 * while a reload runs.
 */
export class MosaicContextElement extends Base {
  constructor() {
    super();
    this.context = new DashboardContext();
    this.context.addEventListener('reloading', event => {
      this.toggleAttribute('reloading', true);
      emit(this, 'mosaic-reloading', event.detail);
    });
    this.context.addEventListener('reloaded', event => {
      this.toggleAttribute('reloading', false);
      emit(this, 'mosaic-reloaded', event.detail);
    });
    this.context.addEventListener('error', event => {
      this.toggleAttribute('reloading', false);
      emit(this, 'mosaic-error', event.detail);
    });
    this._started = false;
    this._ready = Promise.withResolvers();
    this._ready.promise.catch(() => {});
    /** @type {Promise<DashboardContext>} Resolves once definitions are loaded. */
    this.ready = this._ready.promise;
  }

  get params() { return this.context.params; }
  get coordinator() { return this.context.coordinator; }
  get connector() { return this.context.connector; }
  get api() { return this.context.api; }
  get refresher() { return this.context.refresher; }
  get loaded() { return this.ready.then(ctx => ctx.loaded); }

  /**
   * Reload tables and the tables depending on them, then refresh all views.
   * @param {...string} tables Table names; all reloadable tables if omitted.
   */
  reload(...tables) { return this.ready.then(ctx => ctx.reload(...tables)); }

  /** @param {import('./connector.js').CredentialsProvider} provider */
  set credentials(provider) { this.context.connector.credentials = provider; }
  get credentials() { return this.context.connector.credentials; }

  connectedCallback() {
    if (this._started) return;
    this._started = true;
    whenParsed(() => this.start());
  }

  async start() {
    try {
      const spec = await readSpec(this);
      if (spec) this.context.load(spec);
      this._ready.resolve(this.context);
      emit(this, 'mosaic-ready', { context: this.context });
      this.context.loaded.then(
        () => emit(this, 'mosaic-loaded', { context: this.context }),
        error => emit(this, 'mosaic-error', { error })
      );
    } catch (error) {
      this._ready.reject(error);
      showError(this, error);
    }
  }
}

/**
 * `<mosaic-view>` displays a spec fragment (a plot, input, vconcat, ...) using
 * the data and params of the enclosing `<mosaic-context>`, or of the page's
 * only `<mosaic-context>` if it is placed outside one.
 *
 * Events: `mosaic-view-ready`, `mosaic-error`.
 */
export class MosaicViewElement extends Base {
  constructor() {
    super();
    this._started = false;
    this._ready = Promise.withResolvers();
    this._ready.promise.catch(() => {});
    /** @type {Promise<Element | SVGSVGElement>} Resolves once the view is built. */
    this.ready = this._ready.promise;
  }

  connectedCallback() {
    if (this._started) return;
    this._started = true;
    whenParsed(() => this.start());
  }

  /** @returns {MosaicContextElement | null} */
  get contextElement() {
    return this.closest('mosaic-context') ?? document.querySelector('mosaic-context');
  }

  async start() {
    try {
      const host = this.contextElement;
      if (!host) throw new Error('<mosaic-view> requires a <mosaic-context> on the page.');
      await customElements.whenDefined('mosaic-context');
      const [context, spec] = await Promise.all([host.ready, readSpec(this)]);
      if (!spec) throw new Error('<mosaic-view> has no spec.');
      this.spec = spec;
      const element = await context.view(spec);
      this.replaceChildren(element);
      this._ready.resolve(element);
      emit(this, 'mosaic-view-ready', { element });
    } catch (error) {
      this._ready.reject(error);
      showError(this, error);
    }
  }
}

/**
 * `<mosaic-progress>` shows an overlay listing the data loads of the
 * enclosing `<mosaic-context>`, or of the page's only one. Attributes:
 * `hide-delay` (milliseconds to stay visible after loading, default 1000)
 * and `initial-only` (do not show reloads).
 */
export class MosaicProgressElement extends Base {
  connectedCallback() {
    if (this.overlay || this._started) return;
    this._started = true;
    whenParsed(() => this.start());
  }

  async start() {
    const host = this.closest('mosaic-context') ?? document.querySelector('mosaic-context');
    if (!host) return showError(this, new Error('<mosaic-progress> requires a <mosaic-context> on the page.'));
    await customElements.whenDefined('mosaic-context');
    const hideDelay = this.getAttribute('hide-delay');
    this.overlay = new ProgressOverlay(host.context, {
      hideDelay: hideDelay == null ? undefined : Number(hideDelay),
      reloads: !this.hasAttribute('initial-only')
    });
    this.replaceChildren(this.overlay.element);
  }
}

/**
 * `<mosaic-progress-button>` opens the `<mosaic-progress>` overlay with the
 * last batch of loads of the enclosing `<mosaic-context>`, or the page's only
 * one; see `progressButton`. Attribute: `label`.
 */
export class MosaicProgressButtonElement extends Base {
  connectedCallback() {
    if (this._started) return;
    this._started = true;
    whenParsed(() => this.start());
  }

  async start() {
    try {
      const host = this.closest('mosaic-context') ?? document.querySelector('mosaic-context');
      if (!host) throw new Error('<mosaic-progress-button> requires a <mosaic-context> on the page.');
      await customElements.whenDefined('mosaic-context');
      this.replaceChildren(progressButton(host.context, { label: this.getAttribute('label') ?? undefined }));
    } catch (error) {
      showError(this, error);
    }
  }
}

/**
 * `<mosaic-theme-switcher>` is a theme menu button for a page header; see
 * `themeSwitcher`. Attributes: `themes` (comma-separated names, default all),
 * `value` (theme if none is remembered, default Pro), `compact` (swatch
 * only) and `label`.
 */
export class MosaicThemeSwitcherElement extends Base {
  connectedCallback() {
    if (this.firstElementChild) return;
    const themes = this.getAttribute('themes')?.split(',').map(t => t.trim()).filter(Boolean);
    this.replaceChildren(themeSwitcher({
      themes,
      value: this.getAttribute('value') ?? undefined,
      compact: this.hasAttribute('compact'),
      label: this.getAttribute('label') ?? undefined
    }));
  }
}

/**
 * `<mosaic-refresh>` is a refresh control for a page header, for the
 * enclosing `<mosaic-context>`, or the page's only one; see
 * `refreshControl`. Attribute: `label`.
 */
export class MosaicRefreshElement extends Base {
  connectedCallback() {
    if (this._started) return;
    this._started = true;
    whenParsed(() => this.start());
  }

  async start() {
    try {
      const host = this.closest('mosaic-context') ?? document.querySelector('mosaic-context');
      if (!host) throw new Error('<mosaic-refresh> requires a <mosaic-context> on the page.');
      await customElements.whenDefined('mosaic-context');
      const context = await host.ready;
      this.replaceChildren(refreshControl(context, { label: this.getAttribute('label') ?? undefined }));
    } catch (error) {
      showError(this, error);
    }
  }
}

/**
 * Register the custom elements, unless already registered.
 */
export function defineElements() {
  if (!globalThis.customElements) return;
  for (const [name, type] of [
    ['mosaic-context', MosaicContextElement],
    ['mosaic-view', MosaicViewElement],
    ['mosaic-progress', MosaicProgressElement],
    ['mosaic-progress-button', MosaicProgressButtonElement],
    ['mosaic-theme-switcher', MosaicThemeSwitcherElement],
    ['mosaic-refresh', MosaicRefreshElement]
  ]) {
    if (!customElements.get(name)) customElements.define(name, type);
  }
}
