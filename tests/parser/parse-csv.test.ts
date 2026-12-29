import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseRevolutCsv, validateHeader } from '../../src/parser/parse-csv';
import { REVOLUT_HEADERS } from '../../src/domain/revolut-row';

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/${name}`, import.meta.url)).toString('utf8');
}

describe('validateHeader', () => {
  it('accepts the exact canonical header set in order', () => {
    const h = validateHeader([...REVOLUT_HEADERS]);
    expect(h.ok).toBe(true);
    expect(h.reordered).toBe(false);
    expect(h.missing).toEqual([]);
    expect(h.unknown).toEqual([]);
    expect(h.duplicates).toEqual([]);
  });

  it('accepts reordered columns when all eight occur once', () => {
    const reordered = [...REVOLUT_HEADERS].reverse();
    const h = validateHeader(reordered);
    expect(h.ok).toBe(true);
    expect(h.reordered).toBe(true);
  });

  it('rejects a missing column with an actionable error', () => {
    const h = validateHeader(REVOLUT_HEADERS.filter((x) => x !== 'Ticker'));
    expect(h.ok).toBe(false);
    expect(h.missing).toEqual(['Ticker']);
    expect(h.error).toContain('missing columns');
  });

  it('rejects an unknown column', () => {
    const h = validateHeader([...REVOLUT_HEADERS, 'Extra']);
    expect(h.ok).toBe(false);
    expect(h.unknown).toEqual(['Extra']);
    expect(h.error).toContain('unknown columns');
  });

  it('rejects duplicate columns', () => {
    const h = validateHeader([...REVOLUT_HEADERS, 'Date']);
    expect(h.ok).toBe(false);
    expect(h.duplicates).toEqual(['Date']);
    expect(h.error).toContain('duplicate columns');
  });
});

describe('parseRevolutCsv', () => {
  it('parses the all-supported-types fixture and preserves raw fields', () => {
    const parsed = parseRevolutCsv(fixture('revolut-all-supported-types.csv'));
    expect(parsed.header.ok).toBe(true);
    expect(parsed.rows.length).toBe(7);

    const buy = parsed.rows[0];
    expect(buy.type).toBe('BUY - MARKET');
    expect(buy.ticker).toBe('SYNTH');
    expect(buy.quantity).toBe('1.5');
    expect(buy.pricePerShare).toBe('USD 150.00');
    expect(buy.totalAmount).toBe('USD 225.00');
    expect(buy.currency).toBe('USD');
    expect(buy.fxRate).toBe('1.0000');
  });

  it('tolerates reordered columns while mapping fields correctly', () => {
    const reorderedHeader = [
      'Currency',
      'FX Rate',
      'Total Amount',
      'Price per share',
      'Quantity',
      'Type',
      'Ticker',
      'Date',
    ].join(',');
    const line =
      'USD,1.0000,USD 225.00,USD 150.00,1.5,BUY - MARKET,SYNTH,2024-01-01T10:00:00.000000Z';
    const parsed = parseRevolutCsv(`${reorderedHeader}\n${line}\n`);
    expect(parsed.header.ok).toBe(true);
    expect(parsed.header.reordered).toBe(true);
    expect(parsed.rows[0].ticker).toBe('SYNTH');
    expect(parsed.rows[0].currency).toBe('USD');
    expect(parsed.rows[0].type).toBe('BUY - MARKET');
  });

  it('returns no rows but an actionable header error on schema change', () => {
    const parsed = parseRevolutCsv('Wrong,Header,Set\na,b,c\n');
    expect(parsed.header.ok).toBe(false);
    expect(parsed.rows.length).toBe(0);
  });

  it('fails on an empty document', () => {
    const parsed = parseRevolutCsv('');
    expect(parsed.header.ok).toBe(false);
  });

  describe('malformed lines', () => {
    const header = REVOLUT_HEADERS.join(',');
    const good = '2024-01-01T10:00:00.000000Z,,CASH TOP-UP,,,EUR 100.00,EUR,1.0000';
    const issues = (csv: string) => parseRevolutCsv(csv).rows.map((r) => r.lineIssue?.code);

    it('flags missing and extra fields and keeps the values as written', () => {
      const parsed = parseRevolutCsv(`${header}\n${good},surplus\nonly,two\n${good}\n`);
      expect(parsed.rows.map((r) => r.lineIssue?.code)).toEqual([
        'line.extra-fields',
        'line.missing-fields',
        undefined,
      ]);
      expect(parsed.rows[0].lineIssue).toMatchObject({ fieldCount: 9, text: `${good},surplus` });
      expect(parsed.rows[1].lineIssue).toMatchObject({ fieldCount: 2, text: 'only,two' });
    });

    it('reports the line number in the file, also after blank lines and stray quotes', () => {
      const open = good.replace('CASH TOP-UP', '"CASH TOP-UP');
      const lineNumbers = (csv: string) =>
        parseRevolutCsv(csv).rows.flatMap((r) => (r.lineIssue ? [r.lineIssue.lineNumber] : []));
      expect(lineNumbers(`\n${header}\n\n${good}\nshort,line\n`)).toEqual([5]);
      expect(lineNumbers(`${header}\n\n${open}\n${good}\nshort,line\n`)).toEqual([3, 5]);
    });

    it('leaves Total Amount empty when it may be split or cut off', () => {
      const totals = (line: string) => parseRevolutCsv(`${header}\n${line}\n`).rows[0].totalAmount;
      expect(totals(good.replace('EUR 100.00', 'EUR 1,200.00'))).toBe('');
      expect(totals('2024-01-01T10:00:00.000000Z,,CASH TOP-UP,,,EUR 1')).toBe('');
      expect(totals(good.replace(',1.0000', ''))).toBe('EUR 100.00');
    });

    it('does not drop the tail of an unquoted amount in the last column', () => {
      const reordered =
        'Date,Ticker,Type,Quantity,Price per share,Currency,FX Rate,Total Amount\n' +
        '2024-01-01T10:00:00.000000Z,,CASH TOP-UP,,,EUR,1.0000,EUR 1,200.00\n';
      expect(issues(reordered)).toEqual(['line.extra-fields']);
      expect(parseRevolutCsv(reordered).rows[0].totalAmount).toBe('');
    });

    it('accepts extra empty fields and skips lines without any value', () => {
      expect(issues(`${header}\n${good},,\n\n,,,,,,,\n${good}\n`)).toEqual([undefined, undefined]);
    });

    it.each(['\n', '\r\n'])('never lets a stray quote hide the lines after it (%j)', (eol) => {
      const open = good.replace('CASH TOP-UP', '"CASH TOP-UP');
      expect(issues([header, open, good, good, ''].join(eol))).toEqual([
        'line.quotes',
        undefined,
        undefined,
      ]);
      // Two stray quotes pair up into one field without any parser error.
      const last = good.replace('1.0000', '"1.0000');
      const first = good.replace('2024', '"2024');
      const rows = issues([header, last, first, good, ''].join(eol));
      expect(rows).toHaveLength(3);
      expect(rows[0]).toBe('line.quotes');
      expect(rows[1]).toBe('line.quotes');
      expect(rows[2]).toBeUndefined();
    });

    it('still reads properly quoted fields', () => {
      const parsed = parseRevolutCsv(
        `${header}\n${good.replace('CASH TOP-UP', '"CASH TOP-UP"')}\n`,
      );
      expect(parsed.rows[0].type).toBe('CASH TOP-UP');
      expect(parsed.rows[0].lineIssue).toBeUndefined();
    });
  });
});
