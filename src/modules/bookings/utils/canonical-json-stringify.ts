export function canonicalJsonStringify(value: unknown): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new TypeError('Invalid Date is not JSON serializable.');
    }

    const serialized = JSON.stringify(value.toISOString());

    if (serialized === undefined) {
      throw new TypeError('Value is not JSON serializable.');
    }

    return serialized;
  }

  if (value === null || typeof value !== 'object') {
    const serialized = JSON.stringify(value);

    if (serialized === undefined) {
      throw new TypeError('Value is not JSON serializable.');
    }

    return serialized;
  }

  if (Array.isArray(value)) {
    return `[${value
      .map((item) => {
        if (
          item === undefined ||
          typeof item === 'function' ||
          typeof item === 'symbol'
        ) {
          return 'null';
        }

        return canonicalJsonStringify(item);
      })
      .join(',')}]`;
  }

  const record = value as Record<string, unknown>;

  const entries = Object.keys(record)
    .filter((key) => {
      const item = record[key];

      return (
        item !== undefined &&
        typeof item !== 'function' &&
        typeof item !== 'symbol'
      );
    })
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalJsonStringify(record[key])}`,
    );

  return `{${entries.join(',')}}`;
}