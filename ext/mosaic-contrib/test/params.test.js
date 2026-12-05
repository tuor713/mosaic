import { describe, expect, it } from 'vitest';
import { bindParams, paramRefs, sqlLiteral } from '../src/params.js';

describe('paramRefs', () => {
  it('finds references outside quotes and comments', () => {
    const sql = `SELECT "$path", '$x' AS s -- $y
      FROM t /* $z */ WHERE a = $a AND b IN ($b) AND c BETWEEN $r[0] AND $r[1]`;
    expect(paramRefs(sql).map(({ name, index }) => [name, index])).toEqual([
      ['a', undefined], ['b', undefined], ['r', 0], ['r', 1]
    ]);
  });

  it('handles escaped quotes and lone dollar signs', () => {
    expect(paramRefs(`SELECT 'it''s $x', "a""$y", $ 1, $1, $ok`).map(r => r.name)).toEqual(['ok']);
  });
});

describe('sqlLiteral', () => {
  it('formats scalars', () => {
    expect(sqlLiteral(null)).toBe('NULL');
    expect(sqlLiteral(undefined)).toBe('NULL');
    expect(sqlLiteral(42)).toBe('42');
    expect(sqlLiteral(-1.5)).toBe('-1.5');
    expect(sqlLiteral(10n)).toBe('10');
    expect(sqlLiteral(true)).toBe('TRUE');
    expect(sqlLiteral("O'Brien")).toBe("'O''Brien'");
  });

  it('formats dates as DATE or TIMESTAMP literals', () => {
    expect(sqlLiteral(new Date(Date.UTC(2026, 10, 30)))).toBe("DATE '2026-11-30'");
    expect(sqlLiteral(new Date(Date.UTC(2026, 10, 30, 13, 5, 7, 9)))).toBe("TIMESTAMP '2026-11-30 13:05:07.009'");
  });

  it('formats arrays as lists', () => {
    expect(sqlLiteral(['a', 'b'])).toBe("'a', 'b'");
    expect(sqlLiteral([])).toBe('NULL');
  });

  it('rejects values without a literal form', () => {
    expect(() => sqlLiteral(NaN)).toThrow();
    expect(() => sqlLiteral({ a: 1 })).toThrow();
    expect(() => sqlLiteral(new Date(NaN))).toThrow();
  });
});

describe('bindParams', () => {
  it('replaces references with literals', () => {
    const values = { cob: new Date(Date.UTC(2026, 10, 30)), books: ['FX', "G'10"], range: [1, 5] };
    expect(bindParams(
      "SELECT '$cob' FROM pos WHERE cob = $cob AND book IN ($books) AND x BETWEEN $range[0] AND $range[1] AND y = $range[2]",
      name => values[name]
    )).toBe(
      "SELECT '$cob' FROM pos WHERE cob = DATE '2026-11-30' AND book IN ('FX', 'G''10') AND x BETWEEN 1 AND 5 AND y = NULL"
    );
  });
});
