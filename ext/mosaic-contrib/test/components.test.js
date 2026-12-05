// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { clauseInterval, clausePoints, Coordinator, Selection } from '@uwdata/mosaic-core';
import { parseSpec } from '@uwdata/mosaic-spec';
import { createAPIContext } from '@uwdata/vgplot';
import {
  CardClient, cardExpression, clickedValues, components, ContribConnector, createComponent,
  DashboardContext, defineComponent
} from '../src/index.js';

function dashboard() {
  const coordinator = new Coordinator(new ContribConnector(), { logger: null });
  return new DashboardContext({ api: createAPIContext({ coordinator }) });
}

const rows = (...values) => ({ toArray: () => values });
const tick = () => new Promise(resolve => setTimeout(resolve));

describe('component registry', () => {
  it('creates registered components from specs with shared selections', async () => {
    const seen = [];
    defineComponent('probe', (options) => {
      seen.push(options);
      return document.createElement('output');
    });
    const ctx = dashboard().load({ params: { sel: { select: 'intersect' } } });
    const el = await ctx.view({ probe: 'main', size: 3, filterBy: '$sel' });
    expect(el.tagName).toBe('OUTPUT');
    expect(seen[0]).toEqual({ probe: 'main', size: 3, filterBy: ctx.params.get('sel') });
  });

  it('round trips component specs', () => {
    const spec = { vconcat: [{ card: 'Total', from: 't', value: { sum: 'x' }, filterBy: '$sel' }] };
    expect(parseSpec(spec, { components: components() }).toJSON()).toEqual({
      params: { sel: { select: 'intersect' } },
      ...spec
    });
  });

  it('rejects unknown components', () => {
    expect(() => createComponent('nope')).toThrow('Unknown component: nope');
  });
});

describe('card', () => {
  it('builds aggregate expressions', () => {
    expect(String(cardExpression({ sum: 'amount' }))).toBe('sum("amount")');
    expect(String(cardExpression({ count: null }))).toBe('count(*)');
    expect(String(cardExpression('max(x) - min(x)'))).toBe('max(x) - min(x)');
    expect(() => cardExpression({ total: 'x' })).toThrow('Invalid card value');
  });

  it('queries and formats a filtered value', () => {
    const client = new CardClient({ card: 'Delay', from: 'flights', value: { avg: 'delay' } });
    expect(String(client.query())).toBe('SELECT avg("delay") AS "value" FROM "flights"');
    client.queryResult(rows({ value: 1234.5678 }));
    expect(client.element.textContent).toBe(`Delay${(1234.57).toLocaleString()}`);
    client.queryResult(rows({ value: 42n }));
    expect(client.element.querySelector('.mosaic-card-value').textContent).toBe('42');
    client.queryResult(rows({ value: null }));
    expect(client.element.querySelector('.mosaic-card-value').textContent).toBe('—');
  });
});

describe('filters', () => {
  it('lists active clauses and clears them', async () => {
    const sel = Selection.crossfilter();
    const el = createComponent('filters', { filters: sel });
    expect(el.textContent).toBe('FiltersNone');

    let resets = 0;
    const a = { reset: () => ++resets }, b = {};
    sel.update(clauseInterval('delay', [10.123456, 20], { source: a }));
    sel.update(clausePoints(['state'], [['WA']], { source: b }));
    await tick();
    const items = [...el.querySelectorAll('.mosaic-filter')].map(e => e.firstChild.textContent);
    expect(items).toEqual(['delay BETWEEN 10.12 AND 20', "state IN ('WA')"]);

    el.querySelector('.mosaic-filter button').click();
    await tick();
    expect(sel.clauses.filter(c => c.predicate).length).toBe(1);
    expect(resets).toBe(1);
    el.querySelector('.mosaic-filter button').click();
    await tick();
    expect(el.textContent).toBe('FiltersNone');
  });
});

describe('perspective clicks', () => {
  const chartClick = { row: { temp_max: 5.5 }, config: { filter: [['weather', '==', 'snow'], ['year', '>', 2012]] } };
  const rowClick = { row: { date: 1, weather: 'sun', temp_max: 30 }, config: { filter: [] } };

  it('uses group filters for grouped views', () => {
    expect(clickedValues(chartClick, true)).toEqual([['weather', 'snow']]);
    expect(clickedValues(chartClick, true, 'temp_max')).toEqual([]);
  });

  it('uses row values for flat views', () => {
    expect(clickedValues(rowClick, false)).toEqual([['date', 1], ['weather', 'sun'], ['temp_max', 30]]);
    expect(clickedValues(rowClick, false, ['weather'])).toEqual([['weather', 'sun']]);
  });
});
