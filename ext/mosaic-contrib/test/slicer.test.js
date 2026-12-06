// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Coordinator, Param, Selection } from '@uwdata/mosaic-core';
import { createAPIContext } from '@uwdata/vgplot';
import { ContribConnector, createComponent, DashboardContext, SlicerClient, slicerOptions } from '../src/index.js';

const rows = (...values) => ({ toArray: () => values });
const tick = () => new Promise(resolve => setTimeout(resolve));
const labels = el => [...el.querySelectorAll('button')].map(b => b.lastChild.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : ''));
async function click(el, text, init) {
  [...el.querySelectorAll('button')].find(b => b.lastChild.textContent === text).dispatchEvent(new MouseEvent('click', init));
  await tick();
}

const segments = {
  'IG Cash': { product: 'BOND', ratingtier: 'IG' },
  'HY Cash': { product: 'BOND', ratingtier: 'HY' },
  Rates: { product: ['IRS', 'SWAPTION'] }
};

describe('slicerOptions', () => {
  it('normalizes values, labelled values and filter maps', () => {
    expect(slicerOptions(['FX', { label: 'G10', value: ['EUR', 'USD'] }], 'ccy')).toEqual([
      { key: 'string:FX', label: 'FX', value: 'FX', conditions: [['ccy', ['FX']]] },
      { key: '[string:EUR,string:USD]', label: 'G10', value: ['EUR', 'USD'], conditions: [['ccy', ['EUR', 'USD']]] }
    ]);
    expect(slicerOptions({ 'IG Cash': segments['IG Cash'], Other: 'X' }, 'desk').map(o => o.conditions)).toEqual([
      [['product', ['BOND']], ['ratingtier', ['IG']]],
      [['desk', ['X']]]
    ]);
    expect(() => slicerOptions(['FX'])).toThrow('require a column');
  });
});

describe('slicer', () => {
  it('filters a selection with one option at a time', async () => {
    const sel = Selection.crossfilter();
    const el = createComponent('slicer', { slicer: 'book', options: ['FX', 'Rates'], as: sel });
    expect(labels(el)).toEqual(['All*', 'FX', 'Rates']);
    await click(el, 'FX');
    await click(el, 'Rates');
    expect(labels(el)).toEqual(['All', 'FX', 'Rates*']);
    expect(String(sel.predicate(null))).toBe(`("book" IN ('Rates'))`);
    await click(el, 'Rates');
    expect(labels(el)).toEqual(['All*', 'FX', 'Rates']);
    expect(sel.predicate(null)).toEqual([]);
  });

  it('combines filter options with OR, and their conditions with AND', async () => {
    const sel = Selection.crossfilter();
    const el = createComponent('slicer', { options: segments, as: sel, multiple: true, label: 'Segment' });
    await click(el, 'IG Cash');
    await click(el, 'Rates');
    expect(labels(el)).toEqual(['All', 'IG Cash*', 'HY Cash', 'Rates*']);
    expect(String(sel.predicate(null))).toBe(
      `((("product" IN ('BOND')) AND ("ratingtier" IN ('IG'))) OR ("product" IN ('IRS', 'SWAPTION')))`
    );
    expect(sel.clauses[0].fields.map(String)).toEqual(['"product"', '"ratingtier"']);
    await click(el, 'HY Cash', { ctrlKey: true });
    expect(labels(el)).toEqual(['All', 'IG Cash', 'HY Cash*', 'Rates']);
    await click(el, 'All');
    expect(sel.predicate(null)).toEqual([]);
  });

  it('merges same-column options into one IN list', async () => {
    const sel = Selection.crossfilter();
    const el = createComponent('slicer', { slicer: 'ccy', options: [{ label: 'G10', value: ['EUR', 'USD'] }, 'JPY'], as: sel, multiple: true });
    await click(el, 'G10');
    await click(el, 'JPY');
    expect(String(sel.predicate(null))).toBe(`("ccy" IN ('EUR', 'USD', 'JPY'))`);
  });

  it('parses from a spec, with the slicer value as label for filter options', async () => {
    const ctx = new DashboardContext({ api: createAPIContext({ coordinator: new Coordinator(new ContribConnector(), { logger: null }) }) })
      .load({ params: { sel: { select: 'crossfilter' } } });
    const el = await ctx.view({ slicer: 'Segment', options: segments, as: '$sel' });
    expect(el.querySelector('.mosaic-slicer-label').textContent).toBe('Segment');
    await click(el, 'Rates');
    expect(String(ctx.params.get('sel').predicate(null))).toBe(`("product" IN ('IRS', 'SWAPTION'))`);
  });

  it('reads options from a table and hides explicit options without rows', () => {
    const client = new SlicerClient({ slicer: 'book', from: 'pos' });
    expect(client.element.textContent).toBe('bookLoading…');
    expect(String(client.query())).toBe('SELECT DISTINCT "book" AS "value" FROM "pos" ORDER BY "book"');
    client.queryResult(rows({ value: 'FX' }, { value: null }));
    expect(labels(client.element)).toEqual(['All*', 'FX', '(blank)']);

    const segs = new SlicerClient({ options: segments, from: 'pos', label: false });
    expect(String(segs.query())).toContain(`count(*) FILTER (WHERE (("product" IN ('BOND')) AND ("ratingtier" IN ('IG')))) AS "o0"`);
    segs.queryResult(rows({ o0: 3n, o1: 0n, o2: 1 }));
    expect(labels(segs.element)).toEqual(['All*', 'IG Cash', 'Rates']);
  });

  it('shows query errors in place of table options', () => {
    const client = new SlicerClient({ slicer: 'book', from: 'pos', label: false });
    client.queryError(new Error('no table'));
    expect(client.element.querySelector('.mosaic-slicer-status').title).toBe('no table');
    client.queryResult(rows({ value: 'FX' }));
    expect(labels(client.element)).toEqual(['All*', 'FX']);
  });

  it('keeps hidden selected options visible so they can be cleared', () => {
    const segs = new SlicerClient({ options: segments, from: 'pos', value: 'HY Cash', as: Selection.crossfilter() });
    segs.queryResult(rows({ o0: 3, o1: 0, o2: 0 }));
    expect(labels(segs.element)).toEqual(['All', 'IG Cash', 'HY Cash*']);
  });

  it('sets a param, and follows its value', async () => {
    const books = Param.array([]);
    const el = createComponent('slicer', { slicer: 'book', options: ['FX', 'Rates', 'Credit'], as: books, multiple: true });
    await click(el, 'FX');
    await click(el, 'Credit');
    expect(books.value).toEqual(['FX', 'Credit']);
    books.update(['Rates']);
    await tick();
    expect(labels(el)).toEqual(['All', 'FX', 'Rates*', 'Credit']);

    const seg = Param.value('Rates');
    const segEl = createComponent('slicer', { options: segments, as: seg });
    expect(labels(segEl)).toEqual(['All', 'IG Cash', 'HY Cash', 'Rates*']);
    await click(segEl, 'IG Cash');
    expect(seg.value).toBe('IG Cash');
  });

  it('keeps rapid clicks while param listeners are busy', async () => {
    const books = Param.array([]);
    books.addEventListener('value', () => new Promise(resolve => setTimeout(resolve, 20)));
    const el = createComponent('slicer', { slicer: 'book', options: ['FX', 'Rates'], as: books, multiple: true });
    el.querySelectorAll('button')[1].click();
    el.querySelectorAll('button')[2].click();
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(labels(el)).toEqual(['All', 'FX*', 'Rates*']);
    expect(books.value).toEqual(['FX', 'Rates']);
  });

  it('clears when its clause is cleared elsewhere', async () => {
    const sel = Selection.crossfilter();
    const el = createComponent('slicer', { slicer: 'book', options: ['FX'], as: sel, value: 'FX' });
    expect(labels(el)).toEqual(['All', 'FX*']);
    const filters = createComponent('filters', { filters: sel });
    await tick();
    filters.querySelector('.mosaic-filter button').click();
    await tick();
    expect(labels(el)).toEqual(['All*', 'FX']);
  });
});
