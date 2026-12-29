import Papa from 'papaparse';
import { isCurrencyCode } from '../domain/money-value';
import {
  HEADER_COUNT,
  REVOLUT_HEADERS,
  type HeaderValidation,
  type LineIssue,
  type RevolutHeader,
  type RevolutSourceRow,
} from '../domain/revolut-row';

export interface ParsedCsv {
  readonly header: HeaderValidation;
  readonly rows: readonly RevolutSourceRow[];
}

/**
 * Validate a header cell array against the strict eight-column schema.
 *
 * Permitted: the eight known names, each exactly once, in any order. Anything
 * else (missing column, unknown column, duplicate column) yields `ok === false`
 * with an actionable, single-line `error`.
 */
export function validateHeader(cells: readonly string[]): HeaderValidation {
  const expected = REVOLUT_HEADERS;
  const expectedSet = new Set<string>(expected);

  const counts = new Map<string, number>();
  for (const c of cells) counts.set(c, (counts.get(c) ?? 0) + 1);
  const duplicates = [...counts.entries()]
    .filter(([, n]) => n > 1)
    .map(([h]) => h)
    .sort();

  const present = new Set<string>(cells);
  const missing = expected.filter((h) => !present.has(h));
  const unknown = cells
    .filter((h) => !expectedSet.has(h))
    .filter((h, i, arr) => arr.indexOf(h) === i);

  const ok = missing.length === 0 && unknown.length === 0 && duplicates.length === 0;
  const reordered =
    ok &&
    cells.length === HEADER_COUNT &&
    cells.some((h, i) => h !== (REVOLUT_HEADERS as readonly string[])[i]);

  let error: string | undefined;
  if (!ok) {
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`missing columns: ${missing.join(', ')}`);
    if (unknown.length > 0) parts.push(`unknown columns: ${unknown.join(', ')}`);
    if (duplicates.length > 0) parts.push(`duplicate columns: ${duplicates.join(', ')}`);
    error = `Revolut schema mismatch — ${parts.join('; ')}. Expected exactly: ${REVOLUT_HEADERS.join(
      ', ',
    )}`;
  }

  return { ok, missing, unknown, duplicates, reordered, error };
}

function mapRow(
  values: readonly string[],
  index: Readonly<Record<RevolutHeader, number>>,
): RevolutSourceRow {
  const get = (h: RevolutHeader): string => {
    const i = index[h];
    return i === undefined || i < 0 ? '' : (values[i] ?? '');
  };
  return {
    date: get('Date'),
    ticker: get('Ticker'),
    type: get('Type'),
    quantity: get('Quantity'),
    pricePerShare: get('Price per share'),
    totalAmount: get('Total Amount'),
    currency: get('Currency'),
    fxRate: get('FX Rate'),
  };
}

interface CsvLine {
  readonly cells: readonly string[];
  /** 1-based line number in the file, counting the header and blank lines. */
  readonly lineNumber: number;
  readonly quotesBroken: boolean;
}

/**
 * Split the document into lines of fields, without the lines that hold no value.
 *
 * A stray quote makes a CSV parser read the following lines as part of one
 * field, which would hide them. Revolut fields never contain a line break, so
 * in that case every line is parsed on its own.
 */
function readLines(text: string, physicalLines: readonly string[]): CsvLine[] {
  const whole = Papa.parse<string[]>(text);
  const swallowed =
    whole.errors.some((e) => e.type === 'Quotes') ||
    whole.data.some((cells) => cells.some((c) => /[\r\n]/.test(c)));
  const records = swallowed
    ? physicalLines.map((line) => {
        const parsed = Papa.parse<string[]>(line, { delimiter: whole.meta.delimiter });
        return {
          cells: parsed.data[0] ?? [],
          quotesBroken: parsed.errors.some((e) => e.type === 'Quotes'),
        };
      })
    : whole.data.map((cells) => ({ cells, quotesBroken: false }));
  return records
    .map((record, i) => ({ ...record, lineNumber: i + 1 }))
    .filter(({ cells }) => cells.some((c) => c.trim() !== ''));
}

/** Why a data line does not line up with the header, if it does not. */
function lineIssueCode({ cells, quotesBroken }: CsvLine): LineIssue['code'] | undefined {
  if (quotesBroken) return 'line.quotes';
  if (cells.length < HEADER_COUNT) return 'line.missing-fields';
  // Extra empty fields at the end carry no data and shift nothing.
  if (cells.slice(HEADER_COUNT).some((c) => c.trim() !== '')) return 'line.extra-fields';
  return undefined;
}

/**
 * Whether Total Amount on a malformed line can be offered as a starting value.
 * It may be split at a thousands comma or cut off at the end of the line; then
 * the reviewer has to enter it from the line shown.
 */
function isTotalAmountIntact(
  cells: readonly string[],
  index: Readonly<Record<RevolutHeader, number>>,
  code: LineIssue['code'],
): boolean {
  return (
    code !== 'line.extra-fields' &&
    index['Total Amount'] < cells.length - 1 &&
    isCurrencyCode((cells[index.Currency] ?? '').trim())
  );
}

/**
 * Parse a Revolut CSV document into a header validation plus typed raw rows.
 *
 * The header is always validated; when invalid, `rows` is empty so callers
 * fail fast on schema changes. Lines without any value are skipped. A line
 * with missing fields, extra fields or broken quotes is kept as a row with a
 * `lineIssue`, so it stays visible, counted and blocked until reviewed.
 */
export function parseRevolutCsv(text: string): ParsedCsv {
  const physicalLines = (text ?? '').split(/\r\n|\n|\r/);
  const grid = readLines(text ?? '', physicalLines);

  if (grid.length === 0) {
    return {
      header: {
        ok: false,
        missing: [...REVOLUT_HEADERS],
        unknown: [],
        duplicates: [],
        reordered: false,
        error: 'Revolut CSV is empty — expected header row and at least one data row.',
      },
      rows: [],
    };
  }

  const headerCells = grid[0].cells.map((c) => c.trim());
  const header = validateHeader(headerCells);

  if (!header.ok) {
    return { header, rows: [] };
  }

  const index = {} as Record<RevolutHeader, number>;
  headerCells.forEach((h, i) => {
    index[h as RevolutHeader] = i;
  });

  const rows: RevolutSourceRow[] = [];
  for (const line of grid.slice(1)) {
    const { cells, lineNumber } = line;
    const row = mapRow(cells, index);
    const code = lineIssueCode(line);
    if (code === undefined) {
      rows.push(row);
      continue;
    }
    rows.push({
      ...row,
      totalAmount: isTotalAmountIntact(cells, index, code) ? row.totalAmount : '',
      lineIssue: {
        code,
        lineNumber,
        fieldCount: cells.length,
        text: physicalLines[lineNumber - 1] ?? '',
      },
    });
  }

  return { header, rows };
}
