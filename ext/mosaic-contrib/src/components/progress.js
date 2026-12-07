import { checkStylesheet } from './styles.js';

const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const ICONS = { queued: '·', done: '✓', error: '✗', cancelled: '–' };
const TICK = 100;

/**
 * Format a duration: milliseconds below 5s, seconds with one decimal below
 * 20s, whole seconds below a minute, then minutes and seconds.
 * @param {number} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  if (ms < 5000) return `${Math.max(0, Math.floor(ms))}ms`;
  if (ms < 20000) return `${(Math.floor(ms / 100) / 10).toFixed(1)}s`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

/**
 * Format a byte count with decimal units, as download tools do.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (bytes < 1000) return `${bytes} B`;
  const units = ['kB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = -1;
  do { value /= 1000; ++unit; } while (value >= 1000 && unit < units.length - 1);
  return `${value.toFixed(1)} ${units[unit]}`;
}

/**
 * An overlay listing the data loads of a dashboard, one line per table with
 * its status and time, like package manager downloads. The first load shows
 * centered over the page; later reloads show in a corner. It hides once
 * loading finishes, unless a load failed.
 */
export class ProgressOverlay {
  /**
   * @param {import('../context.js').DashboardContext} context
   * @param {object} [options]
   * @param {number} [options.hideDelay] Milliseconds to stay visible after
   *  loading finishes.
   * @param {boolean} [options.reloads] Show reloads, not just the first load.
   */
  constructor(context, { hideDelay = 1000, reloads = true } = {}) {
    checkStylesheet();
    this.context = context;
    this.hideDelay = hideDelay;
    this.reloads = reloads;
    this.mode = 'initial';
    /** @type {Map<string, HTMLTableRowElement>} */
    this.rows = new Map;
    this.frame = 0;

    this.element = document.createElement('div');
    this.element.className = 'mosaic-progress';
    this.element.hidden = true;
    this.element.dataset.mode = this.mode;
    const panel = document.createElement('div');
    panel.className = 'mosaic-progress-panel';
    const header = document.createElement('div');
    header.className = 'mosaic-progress-header';
    this.title = document.createElement('span');
    this.title.className = 'mosaic-progress-title';
    this.title.setAttribute('role', 'status');
    this.elapsed = document.createElement('span');
    this.elapsed.className = 'mosaic-progress-elapsed';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'mosaic-progress-close';
    close.title = 'Dismiss';
    close.textContent = '×';
    close.addEventListener('click', () => this.hide());
    header.append(this.title, this.elapsed, close);
    this.table = document.createElement('table');
    this.table.className = 'mosaic-progress-list';
    panel.append(header, this.table);
    this.element.append(panel);

    this.onProgress = ({ detail }) => this.track(detail.name);
    context.addEventListener('progress', this.onProgress);
    const entries = [...context.progress.values()];
    if (entries.some(e => e.status === 'queued' || e.status === 'loading')) {
      this.begin();
      entries.forEach(entry => this.addRow(entry));
      this.sync();
    } else if (entries.length) {
      this.mode = 'reload';
      this.finished = 0;
    }
  }

  get entries() {
    return [...this.rows.keys()].map(name => this.context.progress.get(name));
  }

  get active() {
    return this.entries.some(e => e.status === 'queued' || e.status === 'loading');
  }

  /** Stop listening to the context. */
  destroy() {
    this.context.removeEventListener('progress', this.onProgress);
    this.stop();
    clearTimeout(this.hideTimer);
  }

  begin() {
    this.rows.clear();
    this.table.replaceChildren();
    this.finished = undefined;
    this.dismissed = false;
    this.element.dataset.mode = this.mode;
  }

  addRow(entry) {
    if (!this.rows.size) this.started = performance.now();
    const row = this.table.insertRow();
    row.className = 'mosaic-progress-row';
    for (const part of ['icon', 'name', 'type', 'detail', 'time']) {
      row.insertCell().className = `mosaic-progress-${part}`;
    }
    row.cells[1].textContent = entry.name;
    row.cells[2].textContent = entry.type ?? '';
    this.rows.set(entry.name, row);
  }

  track(name) {
    const entry = this.context.progress.get(name);
    if (!entry) return;
    const starting = entry.status === 'queued' || entry.status === 'loading';
    if (starting && this.finished !== undefined) this.begin();
    if (!this.rows.has(name)) {
      if (!starting) return;
      this.addRow(entry);
    }
    this.sync();
  }

  sync() {
    if (this.active) {
      clearTimeout(this.hideTimer);
      if (!this.dismissed && (this.mode === 'initial' || this.reloads)) this.show();
    } else if (this.finished === undefined && this.rows.size) {
      this.finish();
    }
    this.render();
  }

  finish() {
    this.finished = performance.now();
    this.stop();
    this.mode = 'reload';
    if (!this.entries.some(e => e.status === 'error')) {
      this.hideTimer = setTimeout(() => this.hide(), this.hideDelay);
    }
  }

  show() {
    this.element.hidden = false;
    this.timer ??= setInterval(() => { this.frame += 1; this.render(); }, TICK);
  }

  hide() {
    this.element.hidden = true;
    this.dismissed = this.active;
    this.stop();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  render() {
    const time = performance.now();
    const entries = this.entries;
    const done = entries.filter(e => e.status === 'done').length;
    const failed = entries.filter(e => e.status === 'error').length;
    const verb = this.element.dataset.mode === 'reload' ? 'Reloading' : 'Loading';
    this.title.textContent = this.finished === undefined
      ? `${verb} data · ${done}/${entries.length}`
      : failed ? `${failed} of ${entries.length} failed` : `Loaded ${entries.length} of ${entries.length}`;
    this.elapsed.textContent = formatDuration((this.finished ?? time) - this.started);
    this.element.toggleAttribute('data-failed', failed > 0);

    for (const entry of entries) {
      const row = this.rows.get(entry.name);
      const [icon, , , detail, duration] = row.cells;
      row.dataset.status = entry.status;
      icon.textContent = entry.status === 'loading' ? SPINNER[this.frame % SPINNER.length] : ICONS[entry.status];
      detail.textContent = this.detail(entry);
      detail.title = entry.error?.message ?? '';
      duration.textContent = entry.start === undefined || entry.status === 'queued' ? ''
        : formatDuration((entry.status === 'loading' ? time : entry.end ?? time) - entry.start);
    }
  }

  detail(entry) {
    if (entry.status === 'error') return entry.error?.message ?? 'failed';
    if (entry.status === 'cancelled') return 'cancelled';
    if (entry.status === 'queued') {
      const waiting = entry.dependsOn.filter(dep => this.context.progress.get(dep)?.status !== 'done');
      return waiting.length ? `waiting for ${waiting.join(', ')}` : 'queued';
    }
    return entry.bytes !== undefined ? formatBytes(entry.bytes) : '';
  }
}

/**
 * Create a loading progress overlay for a dashboard context. Append the
 * returned element anywhere in the page; it positions itself.
 * @param {import('../context.js').DashboardContext} context
 * @param {ConstructorParameters<typeof ProgressOverlay>[1]} [options]
 * @returns {HTMLElement}
 */
export function progressOverlay(context, options) {
  return new ProgressOverlay(context, options).element;
}
