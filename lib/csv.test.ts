import { describe, expect, it } from 'vitest';

import { generateCsv } from './csv';

describe('generateCsv', () => {
  it('writes a header row from the first object, then one row per object', () => {
    const data = [
      { name: 'John', age: 30, city: 'New York' },
      { name: 'Alice', age: 25, city: 'London' },
      { name: 'Bob', age: 35, city: 'Paris' },
    ];

    expect(generateCsv(data)).toBe(
      'name,age,city\nJohn,30,New York\nAlice,25,London\nBob,35,Paris',
    );
  });

  it('returns an empty string for no rows', () => {
    expect(generateCsv([])).toBe('');
  });

  it('writes a header and one row for a single object', () => {
    const data = [{ key: 'value' }];

    expect(generateCsv(data)).toBe('key\nvalue');
  });

  it('takes the columns from the first object only, leaving missing cells empty', () => {
    const data = [
      { a: 1, b: 2 },
      { b: 3, c: 4 },
      { a: 5, c: 6 },
    ];

    expect(generateCsv(data)).toBe('a,b\n1,2\n,3\n5,');
  });

  it('does not serialize nested objects', () => {
    const data = [
      { name: 'John', details: { age: 30, city: 'New York' } },
      { name: 'Alice', details: { age: 25, city: 'London' } },
    ];

    expect(generateCsv(data)).toBe(
      'name,details\nJohn,[object Object]\nAlice,[object Object]',
    );
  });
});
