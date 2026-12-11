let nextId = 0;

/**
 * A menu of choices opened by a button, with keyboard navigation (arrows,
 * Home, End, Escape). Append the returned `menu` next to the button, inside
 * a positioned container.
 * @param {object} options
 * @param {HTMLButtonElement} options.button The button that opens the menu.
 * @param {{ key: string, content: (Node | string)[] }[]} options.items
 * @param {string} options.label Accessible label of the menu.
 * @param {(key: string) => void} options.onSelect
 * @returns {{ menu: HTMLElement, update: (checked: string | null) => void }}
 */
export function radioMenu({ button, items, label, onSelect }) {
  const menu = document.createElement('div');
  menu.id = `mosaic-menu-${++nextId}`;
  menu.className = 'mosaic-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', label);
  menu.hidden = true;
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', menu.id);

  const options = items.map(({ key, content }) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'mosaic-menu-item';
    option.setAttribute('role', 'menuitemradio');
    option.tabIndex = -1;
    option.dataset.key = key;
    option.append(...content);
    option.addEventListener('click', () => {
      onSelect(key);
      close();
      button.focus();
    });
    return option;
  });
  menu.append(...options);

  const onOutside = (event) => {
    if (!menu.contains(event.target) && !button.contains(event.target)) close();
  };
  function open() {
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onOutside);
    (options.find(o => o.getAttribute('aria-checked') === 'true') ?? options[0])?.focus();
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

  const update = (checked) => {
    for (const option of options) option.setAttribute('aria-checked', String(option.dataset.key === checked));
  };
  return { menu, update };
}
