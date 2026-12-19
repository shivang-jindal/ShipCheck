import { describe, expect, it } from 'vitest';

import { fromColumnMapping, parseCsv, toColumnMapping } from './csv.js';

describe('column mapping direction', () => {
  it('converts the UI shape (header -> column) to the API shape (column -> header) and back', () => {
    const byHeader = {
      'Tracking Number': 'tracking_number',
      'Client Email': 'customer_email',
      'Not Imported': '',
    };

    const api = toColumnMapping(byHeader);
    expect(api).toEqual({
      tracking_number: 'Tracking Number',
      customer_email: 'Client Email',
    });

    // Round-tripping restores exactly what the selects display, minus
    // columns the operator chose not to import.
    expect(fromColumnMapping(api)).toEqual({
      'Tracking Number': 'tracking_number',
      'Client Email': 'customer_email',
    });
  });

  it('never emits an empty header or column', () => {
    expect(toColumnMapping({ Header: '', '': 'tracking_number' })).toEqual({});
    expect(fromColumnMapping({ tracking_number: '' })).toEqual({});
  });
});

describe('parseCsv', () => {
  it('handles quoted fields, escaped quotes and embedded newlines', () => {
    const { header, rows } = parseCsv('a,b\n"say ""hi""","line1\nline2"');
    expect(header).toEqual(['a', 'b']);
    expect(rows).toEqual([['say "hi"', 'line1\nline2']]);
  });

  it('strips the UTF-8 BOM Excel writes', () => {
    const { header } = parseCsv('\uFEFFtracking_number,carrier');
    expect(header).toEqual(['tracking_number', 'carrier']);
  });
});
