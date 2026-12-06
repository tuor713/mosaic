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
