import { DataNode, OptionsNode, TableDataNode } from '@uwdata/mosaic-spec';
import { createTable } from '@uwdata/mosaic-sql';
import { ContribConnector, jobQuery } from './connector.js';
import { fetchArrowFile } from './sources.js';

export const TRINO_DATA = 'trino';
export const ARROW_DATA = 'arrow';
export const TABLE_DATA = 'table';

/**
 * Data format parsers to pass as the `dataFormats` option of `parseSpec`.
 * @returns {Map<string, Function>}
 */
export function dataFormats() {
  return new Map([
    [TRINO_DATA, parseTrinoData],
    [ARROW_DATA, parseArrowData],
    [TABLE_DATA, parseTableData]
  ]);
}

function parseTrinoData(name, spec, ctx) {
  const { type, query, source = 'trino', dependsOn, ...request } = spec;
  if (!query) ctx.error('Trino data definition requires a query.', spec);
  return new JobDataNode(name, type, { source, query, ...request }, dependsOn, trinoJob);
}

function parseArrowData(name, spec, ctx) {
  const { type, file, dependsOn } = spec;
  if (!file) ctx.error('Arrow data definition requires a file.', spec);
  return new JobDataNode(name, type, { file }, dependsOn, arrowJob);
}

function parseTableData(name, spec, ctx) {
  const { type, query, dependsOn, ...options } = spec;
  if (!dependsOn) {
    const opt = {};
    for (const key in options) opt[key] = ctx.maybeSelection(options[key]);
    return new TableDataNode(name, query, new OptionsNode(opt));
  }
  return new JobDataNode(name, type, { query, ...options }, dependsOn, tableJob);
}

function trinoJob(name, { source, ...request }) {
  return async (connector, { signal }) => {
    const bytes = await connector.fetchSource(source, request, signal);
    await connector.insertArrow(name, bytes);
  };
}

function arrowJob(name, { file }, ctx) {
  const url = ctx.baseURL ? new URL(file, ctx.baseURL).toString() : file;
  return async (connector, { signal }) => {
    await connector.insertArrow(name, await fetchArrowFile(url, signal));
  };
}

function tableJob(name, { query, ...options }) {
  const sql = String(createTable(name, query, options));
  return (connector, options) => connector.db.query({ type: 'exec', sql }, options);
}

/**
 * A data definition that is loaded by a job of the ContribConnector.
 */
export class JobDataNode extends DataNode {
  /**
   * @param {string} name The table name.
   * @param {string} format The data format type.
   * @param {object} spec The format-specific definition.
   * @param {string[]} [dependsOn] Tables that must be loaded first.
   * @param {(name: string, spec: object, ctx: any) => import('./connector.js').Job} makeJob
   */
  constructor(name, format, spec, dependsOn, makeJob) {
    super(name, format);
    this.spec = spec;
    this.dependsOn = dependsOn ? [dependsOn].flat() : [];
    this.makeJob = makeJob;
  }

  instantiate(ctx) {
    const connector = ctx.coordinator.databaseConnector();
    if (!(connector instanceof ContribConnector)) {
      ctx.error(`Data format "${this.format}" requires a ContribConnector.`);
    }
    const id = connector.addJob(this.makeJob(this.name, this.spec, ctx));
    return jobQuery(this.name, id, this.dependsOn);
  }

  codegen(ctx) {
    ctx.error(`Code generation is not supported for data format "${this.format}".`);
  }

  toJSON() {
    const { format, spec, dependsOn } = this;
    return { type: format, ...spec, ...(dependsOn.length ? { dependsOn } : {}) };
  }
}

/**
 * Order data definitions so that each comes after the definitions listed in
 * its `dependsOn`, otherwise keeping the given order.
 * @param {Record<string, any>} data Data definitions by table name.
 * @returns {Record<string, any>} The reordered data definitions.
 */
export function orderData(data = {}) {
  const ordered = new Map;
  const visiting = new Set;
  const visit = (name) => {
    if (ordered.has(name) || !(name in data)) return;
    if (visiting.has(name)) {
      throw new Error(`Circular dependsOn for data definition: ${name}`);
    }
    visiting.add(name);
    for (const dep of [data[name]?.dependsOn ?? []].flat()) visit(dep);
    visiting.delete(name);
    ordered.set(name, data[name]);
  };
  Object.keys(data).forEach(visit);
  return Object.fromEntries(ordered);
}
