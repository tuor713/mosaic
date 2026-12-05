const IDENT = /[A-Za-z_][A-Za-z0-9_]*/y;
const INDEX = /\[(\d+)\]/y;

/**
 * Find `$name` and `$name[index]` parameter references in SQL text, skipping
 * string literals, quoted identifiers (e.g. Hive's `"$path"`) and comments.
 * @param {string} sql
 * @returns {{ name: string, index?: number, start: number, end: number }[]}
 */
export function paramRefs(sql) {
  const refs = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'" || ch === '"') {
      i = skipQuoted(sql, i, ch);
    } else if (ch === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      i = end < 0 ? sql.length : end;
    } else if (ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? sql.length : end + 2;
    } else if (ch === '$' && (IDENT.lastIndex = i + 1, IDENT.test(sql))) {
      const name = sql.slice(i + 1, IDENT.lastIndex);
      let end = IDENT.lastIndex;
      INDEX.lastIndex = end;
      const index = INDEX.exec(sql);
      if (index) end = INDEX.lastIndex;
      refs.push({ name, index: index ? Number(index[1]) : undefined, start: i, end });
      i = end;
    } else {
      ++i;
    }
  }
  return refs;
}

function skipQuoted(sql, start, quote) {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === quote) {
      if (sql[i + 1] !== quote) return i + 1;
      i += 2;
    } else {
      ++i;
    }
  }
  return i;
}

/**
 * Replace parameter references in SQL text with SQL literals of their values.
 * @param {string} sql
 * @param {(name: string) => unknown} lookup Returns a parameter's value.
 * @returns {string}
 */
export function bindParams(sql, lookup) {
  let result = '';
  let last = 0;
  for (const { name, index, start, end } of paramRefs(sql)) {
    let value = lookup(name);
    if (index !== undefined) value = Array.isArray(value) ? value[index] : null;
    result += sql.slice(last, start) + sqlLiteral(value);
    last = end;
  }
  return result + sql.slice(last);
}

/**
 * Format a value as a SQL literal understood by both DuckDB and Trino.
 * Arrays become comma-separated lists, for use as `IN ($values)`. Dates
 * become `DATE` literals at UTC midnight and `TIMESTAMP` literals otherwise.
 * @param {unknown} value
 * @returns {string}
 */
export function sqlLiteral(value) {
  if (value == null) return 'NULL';
  if (Array.isArray(value)) return value.length ? value.map(sqlLiteral).join(', ') : 'NULL';
  if (value instanceof Date) return dateLiteral(value);
  switch (typeof value) {
    case 'number':
      if (!Number.isFinite(value)) throw new Error(`Cannot use ${value} as a SQL parameter.`);
      return String(value);
    case 'bigint':
      return String(value);
    case 'boolean':
      return value ? 'TRUE' : 'FALSE';
    case 'string':
      return `'${value.replaceAll("'", "''")}'`;
  }
  throw new Error(`Cannot use ${JSON.stringify(value)} as a SQL parameter.`);
}

function dateLiteral(date) {
  if (Number.isNaN(date.getTime())) throw new Error('Cannot use an invalid date as a SQL parameter.');
  const iso = date.toISOString();
  return iso.endsWith('T00:00:00.000Z')
    ? `DATE '${iso.slice(0, 10)}'`
    : `TIMESTAMP '${iso.slice(0, 10)} ${iso.slice(11, 23)}'`;
}
