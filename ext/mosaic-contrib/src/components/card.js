import { MosaicClient } from '@uwdata/mosaic-core';
import {
  avg, count, first, last, max, median, min, mode, Query, stddev, sum, variance, verbatim
} from '@uwdata/mosaic-sql';
import { injectStyles } from './styles.js';

const aggregates = { avg, count, first, last, max, median, min, mode, stddev, sum, variance };

const CSS = `
:where(.mosaic-card) { display: inline-flex; flex-direction: column; gap: 0.25em; padding: 0.75em 1.25em; border: 1px solid #e0e0e0; border-radius: 8px; background: #fff; min-width: 8em; }
:where(.mosaic-card-label) { font-size: 0.75em; font-weight: 600; color: #777; text-transform: uppercase; letter-spacing: 0.05em; }
:where(.mosaic-card-value) { font-size: 1.75em; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; }
`;

/**
 * Convert a card value spec to a SQL expression: a SQL string, or an object
 * with one aggregate function and its column, such as `{ sum: amount }` or
 * `{ count: }`.
 * @param {string | Record<string, string | null>} spec
 */
export function cardExpression(spec) {
  if (typeof spec === 'string') return verbatim(spec);
  const entries = Object.entries(spec ?? {});
  const fn = aggregates[entries[0]?.[0]];
  if (entries.length !== 1 || !fn) {
    throw new Error(`Invalid card value: ${JSON.stringify(spec)}. Use SQL text or one of ${Object.keys(aggregates).join(', ')}.`);
  }
  const column = entries[0][1];
  return column == null || column === '' ? fn() : fn(column);
}

export class CardClient extends MosaicClient {
  /**
   * @param {object} options
   * @param {string} options.from The table to query.
   * @param {string | object} options.value The value expression.
   * @param {string} [options.label] The card label.
   * @param {Intl.NumberFormatOptions} [options.format] Number format options.
   * @param {import('@uwdata/mosaic-core').Selection} [options.filterBy]
   * @param {boolean} [options.preagg] Allow pre-aggregation, which is faster
   *  but snaps interval selections to pixel bins, so values are approximate.
   */
  constructor({ card: title, from, value, label = title ?? '', format, filterBy, preagg = false }) {
    super(filterBy);
    this.preagg = preagg;
    if (!from) throw new Error('A card requires a "from" table.');
    this.from = from;
    this.expr = cardExpression(value ?? { count: null });
    this.formatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, ...format });

    injectStyles('mosaic-contrib-card', CSS);
    this.element = document.createElement('div');
    this.element.className = 'mosaic-card';
    const labelEl = document.createElement('div');
    labelEl.className = 'mosaic-card-label';
    labelEl.textContent = label;
    this.valueEl = document.createElement('div');
    this.valueEl.className = 'mosaic-card-value';
    this.valueEl.textContent = '…';
    this.element.append(labelEl, this.valueEl);
  }

  get filterStable() {
    return this.preagg;
  }

  query(filter = []) {
    return Query.from(this.from).select({ value: this.expr }).where(filter);
  }

  queryResult(data) {
    this.value = data.toArray()[0]?.value;
    this.valueEl.textContent = this.formatValue(this.value);
    return this;
  }

  queryError(error) {
    this.valueEl.textContent = '⚠';
    this.valueEl.title = error.message;
    return this;
  }

  formatValue(value) {
    if (value == null) return '—';
    const n = typeof value === 'bigint' ? Number(value) : value;
    return typeof n === 'number' && !Number.isNaN(n) ? this.formatter.format(n) : String(value);
  }
}

/** @type {import('./registry.js').ComponentFactory} */
export function card(options, { coordinator }) {
  const client = new CardClient(options);
  coordinator.connect(client);
  return client.element;
}
