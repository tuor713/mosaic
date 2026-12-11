const UNITS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const SLACK = 1000;
const URL_PARAM = 'refresh';

export const DEFAULT_INTERVALS = ['1m', '2m', '5m', '10m', '15m', '30m', '1h', '2h', '4h', '24h'];

/**
 * Parse a refresh interval such as `30s`, `5m`, `2h` or `1d` into
 * milliseconds; `off` or false give null.
 * @param {string | false | null} value
 * @returns {number | null}
 */
export function parseInterval(value) {
  if (value === false || value == null || value === 'off') return null;
  const match = /^(\d+(?:\.\d+)?)\s*([smhd])$/.exec(String(value).trim());
  if (!match || Number(match[1]) <= 0) {
    throw new Error(`Invalid refresh interval "${value}": use a number with s, m, h or d, such as 5m, or off.`);
  }
  return Number(match[1]) * UNITS[match[2]];
}

/**
 * Parse a data definition's `refresh` option: an interval, or false (or
 * `off`, `never`) to never refresh. Undefined means the dashboard's interval.
 * @param {string | false | undefined} value
 * @returns {number | false | undefined}
 */
export function parseRefresh(value) {
  if (value === undefined) return undefined;
  if (value === 'never') return false;
  return parseInterval(value) ?? false;
}

/**
 * Format milliseconds as an interval, in the largest unit up to hours that
 * divides it, e.g. `90s`, `5m`, `24h`; null gives `off`.
 * @param {number | null} ms
 * @returns {string}
 */
export function formatInterval(ms) {
  if (ms == null) return 'off';
  for (const unit of ['h', 'm', 's']) {
    if (ms % UNITS[unit] === 0) return `${ms / UNITS[unit]}${unit}`;
  }
  return `${ms / 1000}s`;
}

const now = () => performance.now();

/**
 * Periodically reloads a dashboard's tables. Tables without their own
 * `refresh` rate follow the dashboard's interval, which users choose with
 * the refresh control; tables with `dependsOn` reload with their upstream
 * tables. Choosing off pauses all refreshes, including tables with their own
 * rate. Refreshes wait for running reloads, never overlap, and pause while
 * the page is hidden.
 *
 * The interval comes from the page URL's `refresh` parameter, else the
 * user's last choice on this page, else the dashboard's `config.refresh`.
 *
 * Events: `change` (the interval changed), `refreshstart` and `refreshend`
 * (detail: `{ tables, error }`).
 */
export class Refresher extends EventTarget {
  /** @param {import('./context.js').DashboardContext} context */
  constructor(context) {
    super();
    this.context = context;
    /** @type {number[]} Interval choices in milliseconds. */
    this.intervals = DEFAULT_INTERVALS.map(parseInterval);
    /** @type {number | null} The dashboard interval; null when off. */
    this.interval = null;
    /** Whether the load progress overlay shows refreshes. */
    this.progress = false;
    /** @type {Map<string, number>} When each table is next due. */
    this.due = new Map;
    this.pending = new Set;
    this.running = false;
    /** @type {number | undefined} When the last successful refresh finished (`Date.now()`). */
    this.lastRefresh = undefined;
    /** @type {{ tables: string[], message: string } | null} */
    this.error = null;
    this.restored = false;
    this.started = false;
    this.onVisibility = () => this.schedule();
    context.addEventListener('reloaded', ({ detail }) => {
      if (detail.reason !== 'refresh') this.postpone(detail.tables);
    });
  }

  /**
   * Apply a dashboard's `config.refresh`: `interval` (default off),
   * `intervals` (the choices offered) and `progress` (show the load overlay
   * during refreshes, default false).
   * @param {{ interval?: string | false, intervals?: string[], progress?: boolean }} [config]
   */
  configure({ interval, intervals, progress } = {}) {
    if (intervals) this.intervals = intervals.map(parseInterval).filter(ms => ms != null);
    if (progress !== undefined) this.progress = !!progress;
    if (this.restored && interval === undefined) return;
    this.restored = true;
    const configured = parseInterval(interval ?? null);
    const remembered = this.remembered();
    this.interval = remembered !== undefined ? remembered : configured;
    this.reset();
    this.dispatchEvent(new CustomEvent('change', { detail: { interval: this.interval } }));
  }

  remembered() {
    for (const read of [
      () => new URL(globalThis.location.href).searchParams.get(URL_PARAM),
      () => globalThis.localStorage.getItem(this.storageKey)
    ]) {
      let value;
      try {
        value = read();
      } catch {
        continue;
      }
      if (value == null) continue;
      try {
        return parseInterval(value);
      } catch (error) {
        console.warn(error.message);
      }
    }
    return undefined;
  }

  get storageKey() {
    return `mosaic-contrib-refresh:${globalThis.location?.pathname ?? ''}`;
  }

  /**
   * Set the dashboard interval, as the refresh control does.
   * @param {number | null} ms Milliseconds, or null for off.
   * @param {object} [options]
   * @param {boolean} [options.persist] Remember the choice for this page and
   *  show it in the page URL, so the URL can be shared.
   */
  setInterval(ms, { persist = true } = {}) {
    this.interval = ms;
    if (persist) {
      const value = formatInterval(ms);
      try {
        globalThis.localStorage.setItem(this.storageKey, value);
      } catch {
        // storage can be unavailable, e.g. in sandboxed iframes
      }
      if (globalThis.history && globalThis.location) {
        const url = new URL(globalThis.location.href);
        url.searchParams.set(URL_PARAM, value);
        globalThis.history.replaceState(globalThis.history.state, '', url);
      }
    }
    this.reset();
    this.dispatchEvent(new CustomEvent('change', { detail: { interval: ms } }));
  }

  /**
   * The refresh rate of a table in milliseconds, or null if it is not
   * refreshed on its own.
   * @param {string} name
   */
  rate(name) {
    const loader = this.context.loaders.get(name);
    if (!loader || loader.refresh === false) return null;
    if (typeof loader.refresh === 'number') return loader.refresh;
    return loader.dependsOn.length ? null : this.interval;
  }

  /** Start refreshing, once the initial load has finished. */
  start() {
    if (!this.started) {
      this.started = true;
      globalThis.document?.addEventListener('visibilitychange', this.onVisibility);
    }
    this.reset();
  }

  /** Stop refreshing. */
  stop() {
    this.started = false;
    clearTimeout(this.timer);
    globalThis.document?.removeEventListener('visibilitychange', this.onVisibility);
  }

  reset() {
    const time = now();
    for (const name of this.context.loaders.keys()) {
      const rate = this.rate(name);
      if (rate == null) this.due.delete(name);
      else if (!this.due.has(name) || this.context.loaders.get(name).refresh === undefined) this.due.set(name, time + rate);
    }
    this.schedule();
  }

  postpone(tables) {
    const time = now();
    for (const name of tables) {
      const rate = this.rate(name);
      if (rate != null && this.due.has(name)) this.due.set(name, time + rate);
    }
    this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    if (!this.started || this.interval == null || globalThis.document?.hidden) return;
    const next = Math.min(...this.due.values());
    if (next === Infinity) return;
    this.timer = setTimeout(() => this.fire(), Math.max(0, next - now()));
  }

  fire() {
    const time = now();
    for (const [name, due] of this.due) {
      if (due <= time + Math.min(SLACK, this.rate(name) / 10)) {
        this.pending.add(name);
        this.due.set(name, Infinity);
      }
    }
    this.flush();
  }

  /** Refresh all tables, except those that never refresh, now. */
  refreshNow() {
    for (const [name, loader] of this.context.loaders) {
      if (loader.refresh !== false) this.pending.add(name);
    }
    return this.flush();
  }

  async flush() {
    if (this.running || !this.pending.size) return;
    this.running = true;
    let tables = [];
    let error = null;
    try {
      await this.context.idle();
      tables = [...this.pending];
      this.pending.clear();
      this.dispatchEvent(new CustomEvent('refreshstart', { detail: { tables } }));
      const result = await this.context.reloadTables(tables, { reason: 'refresh' });
      error = result.failed.length
        ? { tables: result.failed, message: String(this.context.progress.get(result.failed[0])?.error?.message ?? 'Refresh failed') }
        : null;
    } catch (err) {
      error = { tables, message: String(err?.message ?? err) };
    }
    const time = now();
    for (const name of tables) {
      const rate = this.rate(name);
      if (rate != null) this.due.set(name, time + rate);
    }
    if (!error) this.lastRefresh = Date.now();
    this.error = error;
    this.running = false;
    this.dispatchEvent(new CustomEvent('refreshend', { detail: { tables, error } }));
    this.schedule();
    if (this.pending.size) await this.flush();
  }
}
