import { injectStyles } from './styles.js';

const CSS = `
:where(.mosaic-filters) { display: flex; flex-wrap: wrap; gap: 0.5em; align-items: center; font-size: 0.875em; }
:where(.mosaic-filters-label) { font-weight: 600; color: #555; }
:where(.mosaic-filters-empty) { color: #999; }
:where(.mosaic-filter) { display: inline-flex; gap: 0.4em; align-items: center; padding: 0.2em 0.3em 0.2em 0.6em; border-radius: 999px; background: #eef2f7; }
:where(.mosaic-filter button, .mosaic-filters-clear) { border: none; background: none; cursor: pointer; color: #555; font: inherit; }
:where(.mosaic-filter button:hover, .mosaic-filters-clear:hover) { color: #000; }
`;

/**
 * Describe a selection clause for display, rounding long decimals.
 * @param {import('@uwdata/mosaic-core').SelectionClause} clause
 */
export function describeClause(clause) {
  return String(clause.predicate)
    .replace(/"([^"]+)"/g, '$1')
    .replace(/^\((.*)\)$/s, '$1')
    .replace(/-?\d+\.\d{3,}/g, n => String(Number(Number(n).toPrecision(4))));
}

/**
 * Lists the active clauses of a selection, each with a button to clear it.
 * @type {import('./registry.js').ComponentFactory}
 */
export function filters({ filters: selection, label = 'Filters', empty = 'None' }) {
  if (!selection?.clauses) throw new Error('The filters component requires a selection, e.g. filters: $brush.');
  injectStyles('mosaic-contrib-filters', CSS);
  const element = document.createElement('div');
  element.className = 'mosaic-filters';

  // interactors such as interval brushes keep drawing their extent unless reset
  const clear = (clause) => {
    clause.source?.reset?.();
    selection.update({ ...clause, value: null, predicate: null });
  };

  const render = () => {
    const active = selection.clauses.filter(c => c.predicate != null);
    const items = active.map(clause => {
      const item = document.createElement('span');
      item.className = 'mosaic-filter';
      item.textContent = describeClause(clause);
      const button = document.createElement('button');
      button.type = 'button';
      button.title = 'Clear filter';
      button.textContent = '×';
      button.addEventListener('click', () => clear(clause));
      item.append(button);
      return item;
    });
    if (label) {
      const labelEl = document.createElement('span');
      labelEl.className = 'mosaic-filters-label';
      labelEl.textContent = label;
      items.unshift(labelEl);
    }
    if (!active.length && empty) {
      const emptyEl = document.createElement('span');
      emptyEl.className = 'mosaic-filters-empty';
      emptyEl.textContent = empty;
      items.push(emptyEl);
    }
    if (active.length > 1) {
      const all = document.createElement('button');
      all.type = 'button';
      all.className = 'mosaic-filters-clear';
      all.textContent = 'Clear all';
      all.addEventListener('click', () => active.forEach(clear));
      items.push(all);
    }
    element.replaceChildren(...items);
  };

  selection.addEventListener('value', render);
  render();
  return element;
}
