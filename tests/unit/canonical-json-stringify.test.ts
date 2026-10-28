import { describe, expect, it } from 'vitest';
import { canonicalJsonStringify } from '../../src/modules/bookings/utils/canonical-json-stringify';

describe('canonicalJsonStringify', () => {
  it('serializes object keys in a stable sorted order', () => {
    expect(canonicalJsonStringify({ b: 2, a: 1 })).toBe(
      '{"a":1,"b":2}',
    );

    expect(canonicalJsonStringify({ a: 1, b: 2 })).toBe(
      '{"a":1,"b":2}',
    );
  });

  it('sorts nested object keys while preserving array order', () => {
    const value = {
      z: [{ y: 2, x: 1 }],
      a: [3, 1],
    };

    expect(canonicalJsonStringify(value)).toBe(
      '{"a":[3,1],"z":[{"x":1,"y":2}]}',
    );
  });

  it('serializes Date values as ISO strings', () => {
    expect(
      canonicalJsonStringify(
        new Date('2026-10-28T12:30:00.000Z'),
      ),
    ).toBe('"2026-10-28T12:30:00.000Z"');
  });

  it('rejects an invalid Date', () => {
    expect(() =>
      canonicalJsonStringify(new Date('invalid')),
    ).toThrow('Invalid Date is not JSON serializable.');
  });

  it('omits unsupported object properties and converts array values to null', () => {
    const value = {
      keep: 1,
      absent: undefined,
      callback: () => 1,
      marker: Symbol('marker'),
      entries: [undefined, () => 2, Symbol('entry')],
    };

    expect(canonicalJsonStringify(value)).toBe(
      '{"entries":[null,null,null],"keep":1}',
    );
  });

  it('rejects values that cannot be serialized at the top level', () => {
    expect(() => canonicalJsonStringify(undefined)).toThrow(
      'Value is not JSON serializable.',
    );

    expect(() => canonicalJsonStringify(() => 1)).toThrow(
      'Value is not JSON serializable.',
    );

    expect(() => canonicalJsonStringify(Symbol('value'))).toThrow(
      'Value is not JSON serializable.',
    );
  });
});