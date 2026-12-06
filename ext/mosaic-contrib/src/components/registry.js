import { coordinator as globalCoordinator } from '@uwdata/mosaic-core';
import { ASTNode, componentMap, OptionsNode } from '@uwdata/mosaic-spec';
import { checkStylesheet } from './styles.js';

/**
 * @typedef {object} ComponentContext
 * @property {import('@uwdata/mosaic-core').Coordinator} coordinator
 * @property {any} [api] The vgplot API context, when created from a spec.
 *
 * @typedef {(options: Record<string, any>, context: ComponentContext) => Element} ComponentFactory
 */

/** @type {Map<string, ComponentFactory>} */
const registry = new Map;

/**
 * Register a UI component. In a spec, `{ <name>: value, ...options }` creates
 * the component; `$name` option values resolve to the dashboard's Params and
 * Selections. The factory receives the options, including `<name>: value`.
 * @param {string} name The component name, also its spec key.
 * @param {ComponentFactory} factory Creates the component's DOM element.
 */
export function defineComponent(name, factory) {
  registry.set(name, factory);
}

/**
 * Create a registered component from JavaScript.
 * @param {string} name The component name.
 * @param {Record<string, any>} [options] Component options; Params and
 *  Selections are passed as instances rather than `$name` references.
 * @param {Partial<ComponentContext>} [context]
 * @returns {Element}
 */
export function createComponent(name, options = {}, context = {}) {
  const factory = registry.get(name);
  if (!factory) throw new Error(`Unknown component: ${name}`);
  checkStylesheet();
  return factory(options, { coordinator: globalCoordinator(), ...context });
}

/**
 * The spec component parsers, including registered components, to pass as
 * the `components` option of `parseSpec`.
 */
export function components() {
  return componentMap(
    [...registry.keys()].map(name => [name, (spec, ctx) => parseComponent(name, spec, ctx)])
  );
}

function parseComponent(name, spec, ctx) {
  const options = {};
  for (const key in spec) options[key] = ctx.maybeSelection(spec[key]);
  return new ComponentNode(name, new OptionsNode(options));
}

export class ComponentNode extends ASTNode {
  constructor(name, options) {
    super('component', [options]);
    this.name = name;
    this.options = options;
  }

  instantiate(ctx) {
    return createComponent(this.name, this.options.instantiate(ctx), {
      coordinator: ctx.coordinator,
      api: ctx.api
    });
  }

  codegen(ctx) {
    ctx.error(`Code generation is not supported for component "${this.name}".`);
  }

  toJSON() {
    return this.options.toJSON();
  }
}
