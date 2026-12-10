// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTheme, perspectiveThemes, PerspectiveClient, restoreTheme, setTheme, storedTheme, themeSwitcher } from '../src/index.js';

afterEach(() => {
  document.documentElement.removeAttribute('data-mosaic-theme');
  localStorage.clear();
  document.body.replaceChildren();
});

const options = el => [...el.querySelectorAll('.mosaic-theme-option')];
const checked = el => options(el).filter(o => o.getAttribute('aria-checked') === 'true').map(o => o.dataset.theme);
const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

describe('theme', () => {
  it('lists the Perspective themes', () => {
    expect(perspectiveThemes[0]).toEqual({ name: 'Pro', colorScheme: 'light dark' });
    expect(perspectiveThemes.map(t => t.name)).toContain('Pro Dark');
  });

  it('sets the root attribute, remembers the theme, and announces it', () => {
    const seen = [];
    document.addEventListener('mosaic-theme', e => seen.push(e.detail.theme));
    setTheme('Nord');
    expect(document.documentElement.getAttribute('data-mosaic-theme')).toBe('Nord');
    expect(storedTheme()).toBe('Nord');
    setTheme('Monokai', { persist: false });
    expect(getTheme()).toBe('Monokai');
    expect(storedTheme()).toBe('Nord');
    setTheme(null);
    expect(getTheme()).toBe(null);
    expect(storedTheme()).toBe(null);
    expect(seen).toEqual(['Nord', 'Monokai', null]);
  });

  it('restores the remembered theme, else the fallback, unless one is set', () => {
    expect(restoreTheme('Pro Light')).toBe('Pro Light');
    expect(storedTheme()).toBe(null);
    document.documentElement.removeAttribute('data-mosaic-theme');
    localStorage.setItem('mosaic-contrib-theme', 'Dracula');
    expect(restoreTheme('Pro Light')).toBe('Dracula');
    setTheme('Nord', { persist: false });
    expect(restoreTheme('Pro Light')).toBe('Nord');
  });
});

describe('theme switcher', () => {
  it('applies the theme and offers the given themes', () => {
    const el = themeSwitcher({ themes: ['Pro', 'Nord', 'Dracula'], value: 'Nord' });
    document.body.append(el);
    expect(getTheme()).toBe('Nord');
    expect(options(el).map(o => o.dataset.theme)).toEqual(['Pro', 'Nord', 'Dracula']);
    expect(checked(el)).toEqual(['Nord']);
    expect(el.querySelector('.mosaic-theme-name').textContent).toBe('Nord');
    expect(el.querySelector('.mosaic-theme-button .mosaic-theme-swatch').getAttribute('data-mosaic-theme')).toBe('Nord');
  });

  it('picks a theme from the menu by mouse or keyboard', () => {
    const el = themeSwitcher({ themes: ['Pro', 'Nord', 'Dracula'], value: 'Pro' });
    document.body.append(el);
    const button = el.querySelector('.mosaic-theme-button');
    const menu = el.querySelector('.mosaic-theme-menu');
    button.click();
    expect(menu.hidden).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement.dataset.theme).toBe('Pro');
    key(menu, 'ArrowDown');
    key(menu, 'ArrowDown');
    expect(document.activeElement.dataset.theme).toBe('Dracula');
    key(menu, 'ArrowDown');
    expect(document.activeElement.dataset.theme).toBe('Pro');
    key(menu, 'End');
    document.activeElement.click();
    expect(getTheme()).toBe('Dracula');
    expect(storedTheme()).toBe('Dracula');
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(button);

    button.click();
    key(menu, 'Escape');
    expect(menu.hidden).toBe(true);
    button.click();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(menu.hidden).toBe(true);
  });

  it('follows theme changes made elsewhere', () => {
    const el = themeSwitcher({ themes: ['Pro', 'Nord'] });
    setTheme('Nord');
    expect(checked(el)).toEqual(['Nord']);
    expect(el.querySelector('.mosaic-theme-button').title).toBe('Theme: Nord');
  });

  it('is available as an element', () => {
    document.body.innerHTML = '<mosaic-theme-switcher themes="Pro, Ledger" value="Ledger" compact></mosaic-theme-switcher>';
    const el = document.querySelector('.mosaic-theme');
    expect(el.hasAttribute('data-compact')).toBe(true);
    expect(options(el).map(o => o.dataset.theme)).toEqual(['Pro', 'Ledger']);
    expect(getTheme()).toBe('Ledger');
  });
});

describe('perspective theme', () => {
  it('switches shown grids to the page theme', async () => {
    const viewer = { restore: vi.fn(async () => {}), addEventListener() {} };
    const client = new PerspectiveClient(viewer, { from: 't' });
    setTheme('Nord');
    await client.restored;
    expect(viewer.restore).not.toHaveBeenCalled();
    client.shown = true;
    setTheme('Dracula');
    await client.restored;
    expect(viewer.restore).toHaveBeenCalledWith({ theme: 'Dracula' });
    client.destroy();
    setTheme('Pro');
    await client.restored;
    expect(viewer.restore).toHaveBeenCalledTimes(1);
  });
});
