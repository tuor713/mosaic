import { DEFAULT_THEME, getTheme, perspectiveThemes, restoreTheme, setTheme } from '../theme.js';
import { checkStylesheet } from './styles.js';

let nextId = 0;

function swatch(theme) {
  const span = document.createElement('span');
  span.className = 'mosaic-theme-swatch';
  span.setAttribute('aria-hidden', 'true');
  span.setAttribute('data-mosaic-theme', theme);
  return span;
}

/**
 * A button that opens a menu of themes, for a page header. Choosing a theme
 * sets the page's theme (see `setTheme`), which also switches Perspective
 * grids. Creating it applies the remembered theme, or *value*.
 * @param {object} [options]
 * @param {string[]} [options.themes] Theme names to offer (default: all
 *  Perspective themes).
 * @param {string} [options.value] The theme to use if none is remembered.
 * @param {boolean} [options.compact] Show only the swatch, not the name.
 * @param {string} [options.label] Accessible label of the button.
 * @returns {HTMLElement}
 */
export function themeSwitcher({
  themes = perspectiveThemes.map(t => t.name),
  value = DEFAULT_THEME,
  compact = false,
  label = 'Theme'
} = {}) {
  checkStylesheet();
  const id = `mosaic-theme-menu-${++nextId}`;
  const root = document.createElement('div');
  root.className = 'mosaic-theme';
  root.toggleAttribute('data-compact', compact);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mosaic-theme-button';
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', id);
  const name = document.createElement('span');
  name.className = 'mosaic-theme-name';
  button.append(swatch(value), name);

  const menu = document.createElement('div');
  menu.id = id;
  menu.className = 'mosaic-theme-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', label);
  menu.hidden = true;
  const options = themes.map(theme => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'mosaic-theme-option';
    option.setAttribute('role', 'menuitemradio');
    option.tabIndex = -1;
    option.dataset.theme = theme;
    option.append(swatch(theme), theme);
    option.addEventListener('click', () => {
      setTheme(theme);
      close();
      button.focus();
    });
    return option;
  });
  menu.append(...options);
  root.append(button, menu);

  const render = () => {
    const theme = getTheme();
    name.textContent = theme ?? 'Default';
    button.title = `${label}: ${theme ?? 'Default'}`;
    button.setAttribute('aria-label', button.title);
    button.querySelector('.mosaic-theme-swatch').setAttribute('data-mosaic-theme', theme ?? '');
    for (const option of options) option.setAttribute('aria-checked', String(option.dataset.theme === theme));
  };

  const onOutside = (event) => {
    if (!root.contains(event.target)) close();
  };
  function open() {
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onOutside);
    (options.find(o => o.dataset.theme === getTheme()) ?? options[0])?.focus();
  }
  function close() {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside);
  }

  button.addEventListener('click', () => (menu.hidden ? open() : close()));
  button.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open();
    }
  });
  menu.addEventListener('keydown', event => {
    const index = options.indexOf(/** @type {any} */ (document.activeElement));
    const move = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: options.length - 1 }[event.key];
    if (move !== undefined) {
      event.preventDefault();
      options[(move + options.length) % options.length].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
      button.focus();
    } else if (event.key === 'Tab') {
      close();
    }
  });
  document.addEventListener('mosaic-theme', render);

  restoreTheme(value);
  render();
  return root;
}
