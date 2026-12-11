import { formatInterval } from '../refresh.js';
import { radioMenu } from './menu.js';
import { checkStylesheet } from './styles.js';

/**
 * How long ago a time was, for tooltips.
 * @param {number} time A `Date.now()` value.
 * @returns {string}
 */
export function formatAgo(time) {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `on ${new Date(time).toLocaleString()}`;
}

/**
 * A refresh control for a page header: a button that refreshes now and a
 * menu of refresh intervals, like Grafana's. It shows a spinner while a
 * refresh runs, and a warning if the last refresh failed.
 * @param {import('../context.js').DashboardContext} context
 * @param {object} [options]
 * @param {string} [options.label] Accessible label of the interval menu.
 * @returns {HTMLElement}
 */
export function refreshControl(context, { label = 'Refresh interval' } = {}) {
  checkStylesheet();
  const refresher = context.refresher;
  const root = document.createElement('div');
  root.className = 'mosaic-refresh';

  const now = document.createElement('button');
  now.type = 'button';
  now.className = 'mosaic-refresh-now';
  const icon = document.createElement('span');
  icon.className = 'mosaic-refresh-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = '↻';
  const warning = document.createElement('span');
  warning.className = 'mosaic-refresh-warning';
  warning.setAttribute('aria-hidden', 'true');
  warning.textContent = '⚠';
  now.append(icon, warning);
  now.addEventListener('click', () => {
    refresher.refreshNow();
    render();
  });

  const choice = document.createElement('button');
  choice.type = 'button';
  choice.className = 'mosaic-refresh-interval';

  const status = document.createElement('span');
  status.className = 'mosaic-refresh-status';
  status.setAttribute('role', 'status');

  const intervals = [...refresher.intervals];
  if (refresher.interval != null && !intervals.includes(refresher.interval)) {
    intervals.push(refresher.interval);
    intervals.sort((a, b) => a - b);
  }
  const { menu, update } = radioMenu({
    button: choice,
    label,
    items: [null, ...intervals].map(ms => ({ key: formatInterval(ms), content: [ms == null ? 'Off' : formatInterval(ms)] })),
    onSelect: key => refresher.setInterval(intervals.find(ms => formatInterval(ms) === key) ?? null)
  });
  root.append(now, choice, menu, status);

  const describe = () => {
    const parts = ['Refresh now'];
    if (refresher.lastRefresh !== undefined) parts.push(`last refreshed ${formatAgo(refresher.lastRefresh)}`);
    if (refresher.error) parts.push(`last refresh failed: ${refresher.error.message}`);
    now.title = parts.join(' · ');
    now.setAttribute('aria-label', now.title);
  };
  const render = () => {
    const interval = refresher.interval;
    choice.textContent = interval == null ? 'Off' : formatInterval(interval);
    choice.title = `${label}: ${choice.textContent}`;
    choice.setAttribute('aria-label', choice.title);
    root.dataset.state = refresher.running ? 'running' : refresher.error ? 'error' : 'idle';
    update(formatInterval(interval));
    describe();
  };
  refresher.addEventListener('change', render);
  refresher.addEventListener('refreshstart', render);
  refresher.addEventListener('refreshend', ({ detail: { error } }) => {
    status.textContent = error ? `Refresh failed: ${error.message}` : '';
    render();
  });
  now.addEventListener('pointerenter', describe);
  now.addEventListener('focus', describe);
  render();
  return root;
}
