// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { Coordinator, Param } from '@uwdata/mosaic-core';
import { createAPIContext } from '@uwdata/vgplot';
import { ContribConnector, DashboardContext, mount } from '../src/index.js';

function dashboard() {
  const coordinator = new Coordinator(new ContribConnector(), { logger: null });
  return new DashboardContext({ api: createAPIContext({ coordinator }) });
}

const slider = (as) => ({ input: 'slider', min: 0, max: 10, step: 1, as });

describe('DashboardContext', () => {
  it('shares declared and implicit params across views', async () => {
    const ctx = dashboard().load({ params: { x: 3 } });
    const x = ctx.params.get('x');
    expect(x).toBeInstanceOf(Param);

    await ctx.view(slider('$x'));
    await ctx.view(slider('$x'));
    expect(ctx.params.get('x')).toBe(x);

    await ctx.view(slider('$y'));
    const y = ctx.params.get('y');
    await ctx.view({ hconcat: [slider('$y')] });
    expect(ctx.params.get('y')).toBe(y);
  });

  it('applies context plot defaults to views', async () => {
    const ctx = dashboard().load({ plotDefaults: { width: 123 } });
    const el = await ctx.view({ plot: [{ mark: 'frame' }] });
    await vi.waitFor(() => expect(el.querySelector('svg')?.getAttribute('width')).toBe('123'));
  });

  it('rejects data definitions in views', async () => {
    await expect(dashboard().view({ data: { t: [] }, ...slider('$x') }))
      .rejects.toThrow('Define data and config in the dashboard context');
  });

  it('mounts a complete spec', async () => {
    const { coordinator } = dashboard();
    const div = document.createElement('div');
    const { params } = await mount(div, 'params: { x: 5 }\nvconcat: [ { input: slider, min: 0, max: 10, as: $x } ]', {
      api: createAPIContext({ coordinator })
    });
    expect(params.get('x').value).toBe(5);
    expect(div.querySelector('input[type=range]').value).toBe('5');
  });
});

describe('custom elements', () => {
  it('mount views inside and outside the context with shared params', async () => {
    document.body.innerHTML = `
      <mosaic-context>
        <script type="text/yaml">params: { x: 2 }</script>
        <section><mosaic-view><script type="text/yaml">{ input: slider, min: 0, max: 10, step: 1, as: $x }</script></mosaic-view></section>
      </mosaic-context>
      <aside><mosaic-view><script type="application/json">{"input": "slider", "min": 0, "max": 10, "step": 1, "as": "$x"}</script></mosaic-view></aside>
      <mosaic-view id="attr" spec="{ input: slider, min: 0, max: 10, step: 1, as: $x, label: 'a < b &amp; c' }"></mosaic-view>
      <mosaic-view id="both" spec="{ input: slider }"><script type="text/yaml">{ input: slider }</script></mosaic-view>
      <mosaic-view id="broken"><script type="text/yaml">{ data: { t: [] }, input: slider }</script></mosaic-view>`;

    const host = document.querySelector('mosaic-context');
    const errors = [];
    document.addEventListener('mosaic-error', e => errors.push(e.target.id));
    const views = [...document.querySelectorAll('mosaic-view:not(#broken, #both)')];
    await host.ready;
    await Promise.all(views.map(v => v.ready));
    await document.getElementById('broken').ready.catch(() => {});
    await document.getElementById('both').ready.catch(() => {});

    const inputs = views.map(v => v.querySelector('input[type=range]'));
    expect(inputs.map(i => i.value)).toEqual(['2', '2', '2']);
    host.params.get('x').update(7);
    expect(inputs.map(i => i.value)).toEqual(['7', '7', '7']);
    expect(document.querySelector('#attr label').innerText).toBe('a < b & c');
    expect(errors.sort()).toEqual(['both', 'broken']);
    expect(document.querySelector('#both .mosaic-error').textContent).toContain('one of the spec attribute');
    expect(document.querySelector('#broken .mosaic-error').textContent).toContain('Define data');
  });
});
