import { DuckDBWASMConnector } from '@uwdata/mosaic-core';
import { asTableRef, createTable, literal, Query } from '@uwdata/mosaic-sql';
import { fetchSource } from './sources.js';

const JOB = '__contrib_job';
const jobPattern = new RegExp(`SELECT (\\d+) AS "${JOB}"`);

/**
 * @typedef {(connector: ContribConnector, options: { signal?: AbortSignal }) => Promise<void>} Job
 * @typedef {{ user?: string, password?: string, token?: string }} Credentials
 * @typedef {(name: string, source: object) => Credentials | Promise<Credentials>} CredentialsProvider
 */

/**
 * A connector that wraps a DuckDB-WASM connector and additionally runs load
 * jobs, such as fetching Arrow data from a backend into a DuckDB table.
 *
 * Jobs are submitted through the coordinator as placeholder CREATE queries
 * (see `jobQuery`), so that the query manager schedules them with the tables
 * they write and the tables they depend on.
 */
export class ContribConnector extends EventTarget {
  /**
   * @param {object} [options]
   * @param {DuckDBWASMConnector} [options.db] The DuckDB connector to wrap.
   * @param {Record<string, object>} [options.sources] Named backend sources.
   * @param {CredentialsProvider} [options.credentials] Credentials callback.
   */
  constructor({ db = new DuckDBWASMConnector(), sources = {}, credentials } = {}) {
    super();
    this.db = db;
    /** @type {Map<number, Job>} */
    this.jobs = new Map;
    /** @type {Map<string, object>} */
    this.sources = new Map(Object.entries(sources));
    /** @type {Map<string, Promise<Credentials>>} */
    this._credentials = new Map;
    this.credentials = credentials;
  }

  /**
   * Set the callback that provides credentials for a named source. It is
   * invoked once per source, when that source is first queried.
   * @param {CredentialsProvider | undefined} provider
   */
  set credentials(provider) {
    this._provider = provider;
    this._credentials.clear();
  }

  get credentials() {
    return this._provider;
  }

  /**
   * Register a named backend source.
   * @param {string} name
   * @param {object} config
   */
  addSource(name, config) {
    this.sources.set(name, config);
    this._credentials.delete(name);
  }

  /**
   * Register a load job.
   * @param {Job} job
   * @returns {number} The job id.
   */
  addJob(job) {
    const id = this.jobs.size + 1;
    this.jobs.set(id, job);
    return id;
  }

  /**
   * Run a query. Exec requests dispatch `execstart` and `execend` events
   * (detail: `{ sql }`, plus `error` on failure) as they actually run, after
   * the query manager has released them.
   */
  async query(request, options = {}) {
    if (request.type !== 'exec') return this.db.query(request, options);
    const { sql } = request;
    this.dispatchEvent(new CustomEvent('execstart', { detail: { sql } }));
    try {
      const match = jobPattern.exec(sql);
      let result;
      if (match) {
        const job = this.jobs.get(Number(match[1]));
        if (!job) throw new Error(`Unknown load job: ${match[1]}`);
        result = await job(this, options);
      } else {
        result = await this.db.query(request, options);
      }
      this.dispatchEvent(new CustomEvent('execend', { detail: { sql } }));
      return result;
    } catch (error) {
      this.dispatchEvent(new CustomEvent('execend', { detail: { sql, error } }));
      throw error;
    }
  }

  /**
   * Run a query on a named backend source and return Arrow IPC bytes.
   * @param {string} name The source name.
   * @param {object} request Source-specific request fields, such as the query.
   * @param {AbortSignal} [signal]
   * @returns {Promise<Uint8Array>}
   */
  async fetchSource(name, request, signal) {
    const source = this.sources.get(name);
    if (!source) throw new Error(`Unknown data source: ${name}`);
    let creds = this._credentials.get(name);
    if (!creds) {
      creds = this.requestCredentials(name, source);
      this._credentials.set(name, creds);
      creds.catch(() => this._credentials.delete(name));
    }
    return fetchSource(source, request, await creds, signal);
  }

  /**
   * Ask the credentials provider for a source's credentials. Dispatches
   * `credentialsstart` and `credentialsend` events (detail: `{ source,
   * error? }`), so that progress displays can make way for a login dialog.
   * @param {string} name The source name.
   * @param {object} source The source config.
   * @returns {Promise<Credentials>}
   */
  async requestCredentials(name, source) {
    if (!this._provider) return {};
    this.dispatchEvent(new CustomEvent('credentialsstart', { detail: { source: name } }));
    try {
      const creds = await this._provider(name, source) ?? {};
      this.dispatchEvent(new CustomEvent('credentialsend', { detail: { source: name } }));
      return creds;
    } catch (error) {
      this.dispatchEvent(new CustomEvent('credentialsend', { detail: { source: name, error } }));
      throw error;
    }
  }

  /**
   * Create or replace a DuckDB table from Arrow IPC stream bytes. Dispatches
   * an `insert` event (detail: `{ table, bytes }`) with the byte count.
   * @param {string} name The table name.
   * @param {Uint8Array} bytes Arrow IPC stream bytes.
   */
  async insertArrow(name, bytes) {
    this.dispatchEvent(new CustomEvent('insert', { detail: { table: name, bytes: bytes.length } }));
    const con = await this.db.getConnection();
    await con.query(`DROP TABLE IF EXISTS ${asTableRef(name)}`);
    await con.insertArrowFromIPCStream(withEndOfStream(bytes), { name, create: true });
  }
}

const END_OF_STREAM = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]);

/**
 * Append the Arrow IPC end-of-stream marker if missing. The marker is optional
 * in the format, and some writers (e.g. DuckDB's) omit it, but DuckDB-WASM's
 * stream insert only creates the table once it reads the marker, and
 * otherwise silently creates nothing.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function withEndOfStream(bytes) {
  const tail = bytes.subarray(bytes.length - END_OF_STREAM.length);
  if (tail.length === END_OF_STREAM.length && tail.every((b, i) => b === END_OF_STREAM[i])) {
    return bytes;
  }
  const result = new Uint8Array(bytes.length + END_OF_STREAM.length);
  result.set(bytes);
  result.set(END_OF_STREAM, bytes.length);
  return result;
}

/**
 * Build the placeholder query that triggers a load job. The query manager
 * sees it as writing *name* and reading the *dependsOn* tables, so the job
 * waits for earlier queries that write those tables, and queries that read
 * *name* wait for the job.
 * @param {string} name The table the job writes.
 * @param {number} id The job id.
 * @param {string[]} [dependsOn] The tables the job depends on.
 */
export function jobQuery(name, id, dependsOn = []) {
  return createTable(
    name,
    Query.select({ [JOB]: literal(id) }).from(...dependsOn),
    { replace: true }
  );
}
