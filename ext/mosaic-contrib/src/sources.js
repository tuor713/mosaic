/**
 * Fetch Arrow IPC bytes from a backend source.
 * @param {object} source The source configuration.
 * @param {object} request Request fields, such as the query.
 * @param {import('./connector.js').Credentials} credentials
 * @param {AbortSignal} [signal]
 * @returns {Promise<Uint8Array>}
 */
export function fetchSource(source, request, credentials, signal) {
  const fetcher = sourceTypes.get(source.type ?? 'arrow-api');
  if (!fetcher) throw new Error(`Unknown data source type: ${source.type}`);
  return fetcher(source, request, credentials, signal);
}

/**
 * Source types, keyed by the `type` of a source configuration.
 * @type {Map<string, (source: any, request: any, credentials: any, signal?: AbortSignal) => Promise<Uint8Array>>}
 */
export const sourceTypes = new Map([
  ['arrow-api', fetchArrowAPI]
]);

/**
 * Query an Arrow API endpoint, which takes a JSON POST body with a query and
 * connection fields and returns an Arrow IPC stream.
 */
async function fetchArrowAPI(source, request, credentials = {}, signal) {
  const { type: _type, url, ...defaults } = source;
  const { token, ...login } = credentials;
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...defaults, ...login, ...request, format: 'arrow' }),
    signal
  });
  if (!res.ok) {
    throw new Error(`Arrow API query failed with HTTP status ${res.status}: ${await res.text()}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Fetch an Arrow IPC stream file from a URL.
 * @param {string} url
 * @param {AbortSignal} [signal]
 * @returns {Promise<Uint8Array>}
 */
export async function fetchArrowFile(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP status ${res.status}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}
