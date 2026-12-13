import { describe, expect, it } from 'vitest';
import { BOM, CsvSyntaxError, joinTags, parseCsv, serializeCsv, splitTags } from '../src/csv/codec';

function syntaxError(text: string): string {
  try {
    parseCsv(text);
  } catch (err) {
    expect(err).toBeInstanceOf(CsvSyntaxError);
    return (err as Error).message;
  }
  throw new Error('parseCsv did not throw');
}

describe('parseCsv', () => {
  it('parses a header, quotes and doubled quotes', () => {
    expect(parseCsv('id,title\r\n1,"a, ""b"""\r\n')).toEqual({
      header: ['id', 'title'],
      records: [{ row: 2, cells: ['1', 'a, "b"'] }],
    });
  });

  it('accepts LF, a missing final newline, a BOM and trailing empty lines alike', () => {
    const want = parseCsv('id,title\r\n1,"a, ""b"""\r\n');
    expect(parseCsv('id,title\n1,"a, ""b"""\n')).toEqual(want);
    expect(parseCsv('id,title\n1,"a, ""b"""')).toEqual(want);
    expect(parseCsv(`${BOM}id,title\n1,"a, ""b"""\n`)).toEqual(want);
    expect(parseCsv('id,title\n1,"a, ""b"""\n\n\n')).toEqual(want);
  });

  it('counts a multi-line quoted cell as one row', () => {
    const { records } = parseCsv('id,title\n1,"x\ny"\n2,z\n');
    expect(records.map((r) => r.row)).toEqual([2, 3]);
    expect(records[0]?.cells[1]).toBe('x\ny');
  });

  it('keeps a quoted CRLF and a trailing empty cell', () => {
    const { records } = parseCsv('id,title\r\n1,"a\r\nb"\r\n2,\r\n');
    expect(records[0]?.cells).toEqual(['1', 'a\r\nb']);
    expect(records[1]?.cells).toEqual(['2', '']);
  });

  it('drops an all-empty record but counts its row', () => {
    expect(parseCsv('id,title\n,\n3,z\n').records).toEqual([{ row: 3, cells: ['3', 'z'] }]);
    expect(parseCsv('id,title\n\n3,z\n').records).toEqual([{ row: 3, cells: ['3', 'z'] }]);
  });

  it('names the row of every syntax error', () => {
    expect(syntaxError('id,title\n1,"abc')).toBe('Row 2 has an unterminated quoted cell.');
    expect(syntaxError('id,title\n1,a"b\n')).toBe('Row 2 has a quote inside an unquoted cell.');
    expect(syntaxError('id,title\n1,"a"b\n')).toBe('Row 2 has text after a closing quote.');
    expect(syntaxError('id,title\n1,a\rb\n')).toBe(
      'Row 2 has a carriage return outside a quoted cell.',
    );
    expect(syntaxError('id,title\n1,"a"\rb\n')).toBe(
      'Row 2 has a carriage return outside a quoted cell.',
    );
    expect(syntaxError('id,title\n1,a\r')).toBe(
      'Row 2 has a carriage return outside a quoted cell.',
    );
    expect(syntaxError('id,title\n1\n')).toBe('Row 2 has 1 field; the header has 2.');
    expect(syntaxError('id\n1,2,3\n')).toBe('Row 2 has 3 fields; the header has 1.');
  });

  it('refuses text without a header', () => {
    expect(syntaxError('')).toBe('The CSV has no header row.');
  });

  it('removes one formula-guard apostrophe from record cells', () => {
    expect(parseCsv("id\n'=SUM(1)\n''x\n").records.map((r) => r.cells[0])).toEqual([
      '=SUM(1)',
      "'x",
    ]);
  });

  it('keeps the header as written', () => {
    expect(parseCsv("'id\n1\n").header).toEqual(["'id"]);
  });
});

describe('serializeCsv', () => {
  it('quotes, doubles quotes and guards formulas', () => {
    expect(
      serializeCsv([['a', null, 'b,c', 'q"r', 'x\ny', ' lead', '=1+1', '-abc', "'q", '@x']]),
    ).toBe('a,,"b,c","q""r","x\ny"," lead",\'=1+1,\'-abc,\'\'q,\'@x\r\n');
  });

  it('ends every record with CRLF and adds no BOM', () => {
    expect(serializeCsv([['a'], ['b']])).toBe('a\r\nb\r\n');
    expect(serializeCsv([])).toBe('');
  });

  it('round-trips every cell through parseCsv', () => {
    for (const s of ['=cmd', "'", ',', '"', 'a\r\nb', 'é', '🔗', '+1', '@x', '\tlead', 'trail ', '', '\rx', ' ']) {
      expect(parseCsv(serializeCsv([['h', 'k'], [s, 'k']])).records[0]?.cells[0], JSON.stringify(s)).toBe(s);
    }
  });
});

describe('tags', () => {
  it('joins with | and escapes | and backslash', () => {
    const tags = ['a', 'b|c', 'd\\e'];
    expect(joinTags(tags)).toBe('a|b\\|c|d\\\\e');
    expect(splitTags(joinTags(tags))).toEqual(tags);
  });

  it('trims and drops empty parts', () => {
    expect(splitTags(' a | b ||')).toEqual(['a', 'b']);
    expect(splitTags('')).toEqual([]);
  });

  it('keeps a trailing lone backslash', () => {
    expect(splitTags('a\\')).toEqual(['a\\']);
  });
});
