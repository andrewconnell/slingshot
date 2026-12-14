// An RFC 4180 CSV codec with a formula guard that round-trips: a cell
// a spreadsheet would read as a formula gets one leading apostrophe on
// output, and parseCsv removes one leading apostrophe from every cell.

// U+FEFF, the byte order mark Excel needs to read the export as UTF-8.
export const BOM = '\ufeff';

export class CsvSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CsvSyntaxError';
  }
}

export interface ParsedCsv {
  header: string[];
  records: Array<{ row: number; cells: string[] }>;
}

const FORMULA_START = /^[=+\-@\t\r']/;
const NEEDS_QUOTES = /[,"\r\n]|^\s|\s$/;

function unguard(cell: string): string {
  return cell.startsWith("'") ? cell.slice(1) : cell;
}

// Parses CSV text. The header is the first record. A row number is the
// spreadsheet row: the header is row 1, every record counts once (blank
// ones too), and a multi-line quoted cell is one row. Blank records are
// dropped; every other record must have the header's field count.
export function parseCsv(text: string): ParsedCsv {
  const input = text.startsWith(BOM) ? text.slice(1) : text;
  const all: Array<{ row: number; cells: string[] }> = [];
  let row = 1;
  let cells: string[] = [];
  let field = '';
  // start: at a field's first character; plain: inside an unquoted
  // cell; quoted: inside quotes; closed: just after a closing quote
  let state: 'start' | 'plain' | 'quoted' | 'closed' = 'start';
  let touched = false;

  const endRecord = () => {
    cells.push(field);
    all.push({ row, cells });
    cells = [];
    field = '';
    row += 1;
    state = 'start';
    touched = false;
  };
  const bareCr = () =>
    new CsvSyntaxError(`Row ${row} has a carriage return outside a quoted cell.`);

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    touched = true;
    if (state === 'quoted') {
      if (ch === '"') {
        state = 'closed';
      } else {
        field += ch;
      }
    } else if (state === 'closed' && ch === '"') {
      field += '"';
      state = 'quoted';
    } else if (ch === ',') {
      cells.push(field);
      field = '';
      state = 'start';
    } else if (ch === '\n') {
      endRecord();
    } else if (ch === '\r') {
      if (input[i + 1] !== '\n') {
        throw bareCr();
      }
      i += 1;
      endRecord();
    } else if (state === 'closed') {
      throw new CsvSyntaxError(`Row ${row} has text after a closing quote.`);
    } else if (ch === '"') {
      if (state === 'plain') {
        throw new CsvSyntaxError(`Row ${row} has a quote inside an unquoted cell.`);
      }
      state = 'quoted';
    } else {
      field += ch;
      state = 'plain';
    }
  }
  if (state === 'quoted') {
    throw new CsvSyntaxError(`Row ${row} has an unterminated quoted cell.`);
  }
  if (touched) {
    endRecord();
  }

  const head = all.shift();
  if (head === undefined) {
    throw new CsvSyntaxError('The CSV has no header row.');
  }
  const records: ParsedCsv['records'] = [];
  for (const record of all) {
    if (record.cells.every((cell) => cell === '')) {
      continue;
    }
    if (record.cells.length !== head.cells.length) {
      const n = record.cells.length;
      throw new CsvSyntaxError(
        `Row ${record.row} has ${n} field${n === 1 ? '' : 's'}; the header has ${head.cells.length}.`,
      );
    }
    records.push({ row: record.row, cells: record.cells.map(unguard) });
  }
  return { header: head.cells, records };
}

function serializeCell(cell: string | null): string {
  if (cell === null) {
    return '';
  }
  const guarded = FORMULA_START.test(cell) ? `'${cell}` : cell;
  return NEEDS_QUOTES.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
}

// CSV text: CRLF after every record, no BOM, null as an empty cell.
export function serializeCsv(rows: ReadonlyArray<ReadonlyArray<string | null>>): string {
  return rows.map((row) => `${row.map(serializeCell).join(',')}\r\n`).join('');
}

// Tags in one cell: joined by `|`, with `|` and `\` escaped by `\`.
export function joinTags(tags: readonly string[]): string {
  return tags.map((tag) => tag.replace(/[\\|]/g, '\\$&')).join('|');
}

// The inverse of joinTags. Parts are trimmed; empty parts are dropped.
export function splitTags(cell: string): string[] {
  const parts: string[] = [];
  let current = '';
  for (let i = 0; i < cell.length; i += 1) {
    const ch = cell[i]!;
    if (ch === '\\' && i + 1 < cell.length) {
      i += 1;
      current += cell[i];
    } else if (ch === '|') {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}
