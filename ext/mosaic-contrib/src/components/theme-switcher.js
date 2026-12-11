import { DEFAULT_THEME, getTheme, perspectiveThemes, restoreTheme, setTheme } from '../theme.js';
import { radioMenu } from './menu.js';
import { checkStylesheet } from './styles.js';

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
  const root = document.createElement('div');
  root.className = 'mosaic-theme';
  root.toggleAttribute('data-compact', compact);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'mosaic-theme-button';
  const name = document.createElement('span');
  name.className = 'mosaic-theme-name';
  button.append(swatch(value), name);

  const { menu, update } = radioMenu({
    button,
    label,
    items: themes.map(theme => ({ key: theme, content: [swatch(theme), theme] })),
    onSelect: theme => setTheme(theme)
  });
  root.append(button, menu);

  const render = () => {
    const theme = getTheme();
    name.textContent = theme ?? 'Default';
    button.title = `${label}: ${theme ?? 'Default'}`;
    button.setAttribute('aria-label', button.title);
    button.querySelector('.mosaic-theme-swatch').setAttribute('data-mosaic-theme', theme ?? '');
    update(theme);
  };
  document.addEventListener('mosaic-theme', render);

  restoreTheme(value);
  render();
  return root;
}
