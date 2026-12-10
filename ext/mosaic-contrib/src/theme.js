import { perspectiveThemes } from './perspective-themes.js';

export { perspectiveThemes };

const STORAGE_KEY = 'mosaic-contrib-theme';
export const DEFAULT_THEME = 'Pro';

/**
 * The page's theme: the `data-mosaic-theme` attribute of the root element.
 * @returns {string | null}
 */
export function getTheme() {
  return globalThis.document?.documentElement.getAttribute('data-mosaic-theme') ?? null;
}

/**
 * Set the page's theme. Mosaic components take the matching palette and
 * Perspective grids switch to the Perspective theme of the same name.
 * Dispatches a `mosaic-theme` event (detail: `{ theme }`) on the document.
 * @param {string | null} theme A Perspective theme name, or null to restore
 *  the default styles.
 * @param {object} [options]
 * @param {boolean} [options.persist] Remember the theme for later visits.
 */
export function setTheme(theme, { persist = true } = {}) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme == null) root.removeAttribute('data-mosaic-theme');
  else root.setAttribute('data-mosaic-theme', theme);
  if (persist) {
    try {
      if (theme == null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // storage can be unavailable, e.g. in sandboxed iframes
    }
  }
  document.dispatchEvent(new CustomEvent('mosaic-theme', { detail: { theme } }));
}

/**
 * The theme remembered from an earlier visit, if any.
 * @returns {string | null}
 */
export function storedTheme() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Apply the remembered theme, or *fallback*, unless the page already has a
 * theme.
 * @param {string | null} [fallback]
 * @returns {string | null} The page's theme.
 */
export function restoreTheme(fallback = DEFAULT_THEME) {
  const current = getTheme();
  if (current) return current;
  const theme = storedTheme() ?? fallback;
  if (theme) setTheme(theme, { persist: false });
  return theme;
}
