/**
 * Add a stylesheet to the document once. Rules should use `:where()` so that
 * page styles override them.
 * @param {string} id A unique id for the stylesheet.
 * @param {string} css The stylesheet text.
 */
export function injectStyles(id, css) {
  if (typeof document === 'undefined' || document.getElementById(id)) return;
  const style = document.createElement('style');
  style.id = id;
  style.textContent = css;
  document.head.prepend(style);
}

/**
 * Add a stylesheet link to the document once.
 * @param {string} href
 */
export function injectStylesheet(href) {
  if (typeof document === 'undefined') return;
  if (document.querySelector(`link[rel="stylesheet"][href="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  // without CORS, scripts can't read a cross-origin sheet's rules, which
  // Perspective needs to discover the available themes
  link.crossOrigin = 'anonymous';
  link.href = href;
  document.head.prepend(link);
}
