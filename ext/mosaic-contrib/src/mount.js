import { DashboardContext, parseSpecText, splitSpec } from './context.js';

/**
 * Mount a complete Mosaic spec into a DOM element.
 *
 * Unlike `astToDOM`, the returned promise resolves once the view is built,
 * not when all data has loaded: plots render as the tables they read become
 * available. Use the returned `loaded` promise to wait for all data.
 * @param {Element} element The container element.
 * @param {object | string} spec The spec, as an object or YAML/JSON text.
 * @param {ConstructorParameters<typeof DashboardContext>[0]} [options]
 */
export async function mount(element, spec, options) {
  if (typeof spec === 'string') spec = parseSpecText(spec);
  const context = new DashboardContext(options).load(spec);
  const content = await context.view(splitSpec(spec)[1]);
  element.classList.add('mosaic-contrib');
  element.replaceChildren(content);
  const { params, coordinator, connector, loaded } = context;
  return { element: content, context, params, coordinator, connector, loaded };
}
