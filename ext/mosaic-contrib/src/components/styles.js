let checked = false;

/**
 * Warn once if mosaic-contrib.css is not loaded, as components are unstyled
 * without it. Checks after the page has loaded, so the stylesheet may be
 * added later than the script.
 */
export function checkStylesheet() {
  if (checked || typeof window === 'undefined' || typeof getComputedStyle === 'undefined') return;
  checked = true;
  const check = () => {
    if (!getComputedStyle(document.documentElement).getPropertyValue('--mosaic-contrib')) {
      console.warn('mosaic-contrib: mosaic-contrib.css is not loaded, so components are unstyled. Add <link rel="stylesheet" href="mosaic-contrib.css"> to the page.');
    }
  };
  if (document.readyState === 'complete') check();
  else window.addEventListener('load', check, { once: true });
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
