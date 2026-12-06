import { isParam, isSelection, MosaicClient } from '@uwdata/mosaic-core';
import { and, column, count, isInDistinct, literal, or, Query } from '@uwdata/mosaic-sql';
import { injectStyles } from './styles.js';

const CSS = `
:where(.mosaic-slicer) { display: flex; flex-wrap: wrap; gap: 0.4em 0.75em; align-items: center; font-size: 0.875em; }
:where(.mosaic-slicer-label) { font-weight: 600; color: #555; }
:where(.mosaic-slicer-options) { display: flex; flex-wrap: wrap; gap: 0.4em; }
:where(.mosaic-slicer-option) { font: inherit; padding: 0.25em 0.8em; border: 1px solid #ccd3dc; border-radius: 999px; background: #fff; color: #333; cursor: pointer; }
:where(.mosaic-slicer-option:hover) { border-color: var(--mosaic-slicer-accent, #3d6fb6); }
:where(.mosaic-slicer-status) { color: #999; }
:where(.mosaic-slicer-option[aria-pressed="true"]) { background: var(--mosaic-slicer-accent, #3d6fb6); border-color: var(--mosaic-slicer-accent, #3d6fb6); color: #fff; }
`;

const isObject = v => v != null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
const asArray = v => Array.isArray(v) ? v : [v];

function valueKey(value) {
  if (Array.isArray(value)) return `[${value.map(valueKey)}]`;
  return value instanceof Date ? `date:${value.getTime()}` : `${typeof value}:${value}`;
}

function defaultFormat(value) {
  if (value == null) return '(blank)';
  if (value instanceof Date) {
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : value.toLocaleString();
  }
  return Array.isArray(value) ? value.join(', ') : String(value);
}

/**
 * @typedef {object} SlicerOption
 * @property {string} key Identifies the option across data refreshes.
 * @property {string} label
 * @property {unknown} value The value published to a param.
 * @property {[string, unknown[]][]} conditions Column values that all must match.
 */

/**
 * Normalize slicer options. Accepts a list of values, of `{ label, value }`
 * or `{ label, filter }` objects, or a map from label to value or filter.
 * A value filters the slicer column (an array value means any of its
 * values); a filter maps columns to values, which all must match.
 * @param {unknown[] | Record<string, unknown>} options
 * @param {string} [col] The slicer column.
 * @param {(value: unknown) => string} [format]
 * @returns {SlicerOption[]}
 */
export function slicerOptions(options, col, format = defaultFormat) {
  const entries = Array.isArray(options)
    ? options.map(opt => isObject(opt) ? opt : { value: opt })
    : Object.entries(options).map(([label, def]) => isObject(def) ? { label, filter: def } : { label, value: def });
  return entries.map(({ label, value, filter }) => {
    if (filter) {
      if (label == null) throw new Error('Slicer options with a filter require a label.');
      return {
        key: `label:${label}`,
        label: String(label),
        value: label,
        conditions: Object.entries(filter).map(([name, v]) => [name, asArray(v)])
      };
    }
    if (!col) throw new Error('Slicer options without a filter require a column, e.g. slicer: product.');
    return { key: valueKey(value), label: label ?? format(value), value, conditions: [[col, asArray(value)]] };
  });
}

/**
 * A horizontal set of toggle buttons that filters a selection or sets a
 * param, with one or multiple options selected at a time.
 */
export class SlicerClient extends MosaicClient {
  /**
   * @param {object} options
   * @param {string} [options.slicer] The column to slice on.
   * @param {string} [options.from] A table to read the column's distinct
   *  values from, or with explicit options, to hide options without rows.
   * @param {unknown[] | Record<string, unknown>} [options.options] Explicit options.
   * @param {import('@uwdata/mosaic-core').Param} [options.as] The output selection or param.
   * @param {import('@uwdata/mosaic-core').Selection} [options.filterBy]
   * @param {boolean} [options.multiple] Allow selecting several options.
   * @param {unknown} [options.value] Initially selected option value(s).
   * @param {string} [options.label] The slicer label.
   * @param {string | false} [options.all] The label of the clear option.
   * @param {(value: unknown) => string} [options.format] Formats value labels.
   */
  constructor({
    slicer: col, from, options, as, filterBy, multiple = false, value,
    label = col, all = 'All', format = defaultFormat
  }) {
    super(filterBy);
    if (!options && !(from && col)) throw new Error('A slicer requires options, or a "from" table and a column.');
    this.column = col;
    this.from = from;
    this.selection = as;
    this.multiple = multiple;
    this.format = format;
    this.all = all;
    this.explicit = options ? slicerOptions(options, col, format) : null;
    this.options = this.explicit ?? [];
    /** @type {Set<string> | null} Option keys with rows, if known. */
    this.available = null;
    /** @type {'loading' | Error | null} */
    this.status = this.explicit ? null : 'loading';
    /** @type {Map<string, SlicerOption>} */
    this.selected = new Map;

    const names = new Set(col && !this.explicit ? [col] : []);
    this.explicit?.forEach(opt => opt.conditions.forEach(([name]) => names.add(name)));
    // the pre-aggregator maps clause fields to columns of its views by node identity
    this.fields = new Map([...names].map(name => [name, column(name)]));

    injectStyles('mosaic-contrib-slicer', CSS);
    this.element = document.createElement('div');
    this.element.className = 'mosaic-slicer';
    if (label) {
      const labelEl = document.createElement('span');
      labelEl.className = 'mosaic-slicer-label';
      labelEl.textContent = label;
      this.element.append(labelEl);
    }
    this.buttons = document.createElement('div');
    this.buttons.className = 'mosaic-slicer-options';
    this.buttons.setAttribute('role', 'group');
    if (label) this.buttons.setAttribute('aria-label', label);
    this.element.append(this.buttons);

    if (isSelection(as)) {
      this.element.addEventListener('pointerenter', evt => { if (!evt.buttons) this.activate(); });
      this.element.addEventListener('focusin', () => this.activate());
      as.addEventListener('value', () => {
        if (this.selected.size && as.valueFor(this) == null) this.reset();
      });
    } else if (isParam(as)) {
      as.addEventListener('value', v => this.selectValues(v));
    }

    if (isParam(as) && !isSelection(as) && as.value !== undefined) {
      this.selectValues(as.value);
    } else if (value !== undefined) {
      this.selectValues(value);
      this.publish();
    }
    this.render();
  }

  get filterStable() {
    return false;
  }

  query(filter = []) {
    const { from, column: col, explicit } = this;
    if (!from) return null;
    if (!explicit) {
      return Query.from(from).select({ value: col }).distinct().where(filter).orderby(col);
    }
    return Query.from(from)
      .select(Object.fromEntries(explicit.map((opt, i) => [`o${i}`, count().where(this.predicate([opt]))])))
      .where(filter);
  }

  queryResult(data) {
    this.status = null;
    const rows = data.toArray();
    if (this.explicit) {
      const row = rows[0] ?? {};
      this.available = new Set(this.explicit.filter((_, i) => Number(row[`o${i}`]) > 0).map(opt => opt.key));
    } else {
      this.options = slicerOptions(rows.map(r => r.value), this.column, this.format);
    }
    this.render();
    return this;
  }

  queryError(error) {
    if (!this.explicit) {
      this.status = error;
      this.render();
    }
    return this;
  }

  /** @param {SlicerOption[]} opts */
  predicate(opts) {
    if (!opts.length) return null;
    const field = name => this.fields.get(name);
    const single = opts.every(opt => opt.conditions.length === 1 && opt.conditions[0][0] === opts[0].conditions[0][0]);
    if (single) {
      return isInDistinct(field(opts[0].conditions[0][0]), opts.flatMap(opt => opt.conditions[0][1]).map(literal));
    }
    return or(...opts.map(opt => and(
      ...opt.conditions.map(([name, values]) => isInDistinct(field(name), values.map(literal)))
    )));
  }

  /** @param {SlicerOption[]} opts */
  clause(opts) {
    return {
      meta: { type: 'point' },
      source: this,
      clients: new Set([this]),
      fields: [...this.fields.values()],
      value: opts.length ? opts.map(opt => opt.value) : null,
      predicate: this.predicate(opts)
    };
  }

  activate() {
    const opt = this.options[0];
    if (isSelection(this.selection) && opt) this.selection.activate(this.clause([opt]));
  }

  reset() {
    this.selected.clear();
    this.render();
  }

  /**
   * Select the options with the given value(s); a value may also be the
   * label of a filter option.
   * @param {unknown} value
   */
  selectValues(value) {
    const values = value == null ? [] : this.multiple ? asArray(value) : [value];
    this.selected.clear();
    for (const v of values) {
      const opt = this.explicit
        ? this.explicit.find(o => valueKey(o.value) === valueKey(v))
        : slicerOptions([v], this.column, this.format)[0];
      if (opt) this.selected.set(opt.key, opt);
    }
    this.render();
  }

  /**
   * Toggle an option, as on click. Without *multiple*, or with *exclusive*,
   * the option replaces the current selection.
   * @param {SlicerOption} opt
   * @param {boolean} [exclusive]
   */
  toggle(opt, exclusive = false) {
    const { selected } = this;
    if (!this.multiple || exclusive) {
      const only = selected.size === 1 && selected.has(opt.key);
      selected.clear();
      if (!only) selected.set(opt.key, opt);
    } else if (selected.has(opt.key)) {
      selected.delete(opt.key);
    } else {
      selected.set(opt.key, opt);
    }
    this.render();
    this.publish();
  }

  clear() {
    this.reset();
    this.publish();
  }

  publish() {
    const { selection, multiple } = this;
    const opts = [...this.selected.values()];
    if (isSelection(selection)) {
      selection.update(this.clause(opts));
    } else if (isParam(selection)) {
      const values = opts.map(opt => opt.value);
      selection.update(multiple ? values : (values[0] ?? null));
    }
  }

  render() {
    const { selected, available, status } = this;
    this.buttons.setAttribute('aria-busy', String(status === 'loading'));
    if (status) {
      const el = document.createElement('span');
      el.className = 'mosaic-slicer-status';
      el.textContent = status === 'loading' ? 'Loading…' : '⚠';
      if (status instanceof Error) el.title = status.message;
      this.buttons.replaceChildren(el);
      return;
    }
    const visible = this.options.filter(opt => !available || available.has(opt.key) || selected.has(opt.key));
    for (const opt of selected.values()) {
      if (!visible.some(v => v.key === opt.key)) visible.push(opt);
    }
    const buttons = visible.map(opt => this.button(opt.label, selected.has(opt.key), evt => {
      this.toggle(opt, evt.ctrlKey || evt.metaKey);
    }));
    if (this.all !== false) {
      buttons.unshift(this.button(this.all, selected.size === 0, () => this.clear()));
    }
    this.buttons.replaceChildren(...buttons);
  }

  button(text, pressed, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mosaic-slicer-option';
    button.textContent = text;
    button.setAttribute('aria-pressed', String(pressed));
    button.addEventListener('click', onClick);
    return button;
  }
}

/** @type {import('./registry.js').ComponentFactory} */
export function slicer(options, { coordinator }) {
  const client = new SlicerClient(options);
  if (client.from) coordinator.connect(client);
  return client.element;
}
