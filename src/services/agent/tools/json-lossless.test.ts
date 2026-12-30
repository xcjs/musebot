import { describe, expect, it } from '@jest/globals';

import {
  buildJsonObjectNode,
  buildJsonText,
  decodeJsonStringLiteral,
  encodeJsonStringLiteral,
  escapeJsonString,
  getJsonPosition,
  isPrototypePollutingKey,
  jsonNodeFromValue,
  jsonNodeType,
  LosslessJsonError,
  MAX_LOSSLESS_JSON_CHARS,
  MAX_LOSSLESS_JSON_DEPTH,
  parseJsonPath,
  parseLosslessJson,
  serializeLosslessJson,
  summarizeJsonNode,
  walkJsonPath,
} from './json-lossless.js';

function captureError(run: () => unknown): LosslessJsonError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(LosslessJsonError);
    return error as LosslessJsonError;
  }
  throw new Error('Expected a LosslessJsonError');
}

function nestedArrays(depth: number): unknown {
  let value: unknown = 1;
  for (let index = 0; index < depth; index++) {
    value = [value];
  }
  return value;
}

describe('lossless JSON parsing and serialization', () => {
  it('preserves exact numeric lexemes back to compact JSON', () => {
    const source =
      '{"big":123456789012345678901234567890,"decimal":1.2300,"exp":1e+400,"negZero":-0.0}';
    const node = parseLosslessJson(source);

    expect(jsonNodeType(node)).toBe('object');
    expect(serializeLosslessJson(node)).toBe(source);
    if (node.kind === 'object') {
      expect(node.entries.get('big')).toEqual({
        kind: 'number',
        lexeme: '123456789012345678901234567890',
      });
      expect(node.entries.get('decimal')).toEqual({
        kind: 'number',
        lexeme: '1.2300',
      });
      expect(node.entries.get('exp')).toEqual({
        kind: 'number',
        lexeme: '1e+400',
      });
      expect(node.entries.get('negZero')).toEqual({
        kind: 'number',
        lexeme: '-0.0',
      });
    }
  });

  it('parses all root types and reports summaries', () => {
    expect(summarizeJsonNode(parseLosslessJson('{"a":1,"b":2}'))).toBe(
      'object with 2 keys (a, b)'
    );
    expect(summarizeJsonNode(parseLosslessJson('[]'))).toBe(
      'array with 0 items'
    );
    expect(summarizeJsonNode(parseLosslessJson('[1,2,3]'))).toBe(
      'array with 3 items'
    );
    expect(summarizeJsonNode(parseLosslessJson('"hello"'))).toBe(
      'string with 5 characters'
    );
    expect(summarizeJsonNode(parseLosslessJson('12345678901234567890'))).toBe(
      'number (12345678901234567890)'
    );
    expect(summarizeJsonNode(parseLosslessJson('true'))).toBe('boolean (true)');
    expect(summarizeJsonNode(parseLosslessJson('false'))).toBe(
      'boolean (false)'
    );
    expect(summarizeJsonNode(parseLosslessJson('null'))).toBe('null');
    expect(summarizeJsonNode(parseLosslessJson('{}'))).toBe(
      'object with 0 keys'
    );
    expect(summarizeJsonNode(parseLosslessJson('{"title":1}'))).toBe(
      'object with 1 key (title)'
    );
  });

  it('normalizes whitespace while keeping deterministic key order', () => {
    const source = ' {\n  "b" : 2 ,\n  "a" : [ 1 , 2 ]\n } ';
    expect(serializeLosslessJson(parseLosslessJson(source))).toBe(
      '{"b":2,"a":[1,2]}'
    );
  });

  it('decodes standard string escapes and encodes them back safely', () => {
    const source = '"\\"\\\\\\/\\b\\f\\n\\r\\t\\u0041\\ud83c\\udf89"';
    const node = parseLosslessJson(source);
    expect(node).toEqual({ kind: 'string', value: '"\\/\b\f\n\r\tA🎉' });
    expect(serializeLosslessJson(node)).toBe('"\\"\\\\/\\b\\f\\n\\r\\tA🎉"');

    const withControl = parseLosslessJson('"\\u0001"');
    expect(withControl).toEqual({ kind: 'string', value: '\u0001' });
    expect(serializeLosslessJson(withControl)).toBe('"\\u0001"');
  });

  it('escapes lone surrogates so serialized output stays valid JSON', () => {
    const node = parseLosslessJson('"\\ud800 and \\udc00"');
    expect(node).toEqual({ kind: 'string', value: '\ud800 and \udc00' });
    expect(serializeLosslessJson(node)).toBe('"\\ud800 and \\udc00"');
    expect(escapeJsonString('\ud800')).toBe('"\\ud800"');
    expect(escapeJsonString('🎉')).toBe('"🎉"');
  });

  it('rejects trailing content, invalid syntax, escapes, strings, and numbers with positions', () => {
    const cases: Array<{ source: string; message: string; offset?: number }> = [
      { source: '', message: 'Unexpected end of JSON input', offset: 0 },
      {
        source: '{"a": 1} trailing',
        message: 'Unexpected trailing content',
        offset: 9,
      },
      {
        source: 'true false',
        message: 'Unexpected trailing content',
        offset: 5,
      },
      { source: '{"a":1,}', message: 'Expected a string key in JSON object' },
      { source: '[1,]', message: "Unexpected character ']'" },
      {
        source: '{"a" 1}',
        message: "Expected ':' after JSON object key",
        offset: 5,
      },
      { source: '{"a":1', message: 'Unterminated JSON object', offset: 0 },
      { source: '[1,2', message: 'Unterminated JSON array', offset: 0 },
      { source: '"abc', message: 'Unterminated JSON string', offset: 0 },
      {
        source: '"a\nb"',
        message: 'Unescaped control character in JSON string',
        offset: 2,
      },
      { source: '{"a":"\\x"}', message: 'Invalid escape sequence', offset: 6 },
      { source: '"\\u12"', message: 'Invalid \\u escape', offset: 1 },
      {
        source: 'tru',
        message: 'Unexpected token while parsing JSON',
        offset: 0,
      },
      { source: '01', message: 'leading zeros are not allowed', offset: 0 },
      {
        source: '1.',
        message: 'expected digits after the decimal point',
        offset: 2,
      },
      { source: '.5', message: "Unexpected character '.' in JSON", offset: 0 },
      { source: '+1', message: "Unexpected character '+' in JSON", offset: 0 },
      { source: '1e', message: 'expected exponent digits', offset: 2 },
      { source: '1e+', message: 'expected exponent digits', offset: 3 },
      { source: '-', message: 'expected a digit after "-"', offset: 1 },
      { source: 'NaN', message: "Unexpected character 'N' in JSON", offset: 0 },
      { source: '1abc', message: 'Invalid JSON number', offset: 0 },
      { source: '1.2.3', message: 'Invalid JSON number', offset: 0 },
      { source: '0x10', message: 'Invalid JSON number', offset: 0 },
    ];

    for (const testCase of cases) {
      const error = captureError(() => parseLosslessJson(testCase.source));
      expect(error.message).toContain(testCase.message);
      if (testCase.offset !== undefined) {
        expect(error.offset).toBe(testCase.offset);
      }
      expect(error.line).not.toBeNull();
      expect(error.column).not.toBeNull();
      if (testCase.source.length > 0) {
        expect(error.message).toMatch(
          /at line \d+, column \d+ \(offset \d+\)$/
        );
      }
    }
  });

  it('formats multiline syntax errors with line, column, and offset', () => {
    const error = captureError(() => parseLosslessJson('{\n  "a": 1,\n}'));
    expect(error.name).toBe('LosslessJsonError');
    expect(error.message).toContain('Expected a string key in JSON object');
    expect(error.message).toContain('at line 3, column 1 (offset 12)');
    expect(error.line).toBe(3);
    expect(error.column).toBe(1);
    expect(error.offset).toBe(12);

    expect(getJsonPosition('ab\ncd', 4)).toEqual({
      offset: 4,
      line: 2,
      column: 2,
    });
  });

  it('rejects prototype-polluting keys at any level with position', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const error = captureError(() =>
        parseLosslessJson(`{"outer":{"${key}":1}}`)
      );
      expect(error.message).toContain('prototype-polluting');
      expect(error.message).toContain(key);
      expect(error.offset).toBe(10);
      expect(error.line).toBe(1);
      expect(error.column).toBe(11);
    }

    expect(isPrototypePollutingKey('__proto__')).toBe(true);
    expect(isPrototypePollutingKey('constructor')).toBe(true);
    expect(isPrototypePollutingKey('prototype')).toBe(true);
    expect(isPrototypePollutingKey('toString')).toBe(false);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('uses own-property lookups only for object keys', () => {
    const node = parseLosslessJson(
      '{"toString":1,"hasOwnProperty":2,"valueOf":3}'
    );
    expect(walkJsonPath(node, 'toString')).toEqual({
      kind: 'number',
      lexeme: '1',
    });
    expect(walkJsonPath(node, 'hasOwnProperty')).toEqual({
      kind: 'number',
      lexeme: '2',
    });
    expect(walkJsonPath(node, 'valueOf')).toEqual({
      kind: 'number',
      lexeme: '3',
    });

    const error = captureError(() =>
      walkJsonPath(parseLosslessJson('{"a":1}'), 'missing')
    );
    expect(error.message).toContain('Key "missing" was not found');
    expect(error.message).toContain('Available keys: "a"');
  });

  it('treats duplicate keys as last-wins while keeping first key position', () => {
    const node = parseLosslessJson('{"a":1,"b":2,"a":3}');
    expect(summarizeJsonNode(node)).toBe('object with 2 keys (a, b)');
    expect(serializeLosslessJson(node)).toBe('{"a":3,"b":2}');
    expect(walkJsonPath(node, 'a')).toEqual({ kind: 'number', lexeme: '3' });
  });

  it('enforces the nesting depth cap of 64', () => {
    const allowed =
      '['.repeat(MAX_LOSSLESS_JSON_DEPTH) +
      '1' +
      ']'.repeat(MAX_LOSSLESS_JSON_DEPTH);
    expect(jsonNodeType(parseLosslessJson(allowed))).toBe('array');

    const tooDeep =
      '['.repeat(MAX_LOSSLESS_JSON_DEPTH + 1) +
      '1' +
      ']'.repeat(MAX_LOSSLESS_JSON_DEPTH + 1);
    const error = captureError(() => parseLosslessJson(tooDeep));
    expect(error.message).toContain(
      `nesting depth exceeds the maximum of ${MAX_LOSSLESS_JSON_DEPTH}`
    );
    expect(error.offset).toBe(MAX_LOSSLESS_JSON_DEPTH);
  });

  it('enforces the 1 MiB input and output caps', () => {
    const maxSource = `"${'a'.repeat(MAX_LOSSLESS_JSON_CHARS - 2)}"`;
    expect(maxSource.length).toBe(MAX_LOSSLESS_JSON_CHARS);
    const node = parseLosslessJson(maxSource);
    expect(serializeLosslessJson(node)).toBe(maxSource);

    const inputError = captureError(() => parseLosslessJson(`${maxSource} `));
    expect(inputError.message).toContain('input is too large');
    expect(inputError.offset).toBeNull();

    const outputError = captureError(() =>
      serializeLosslessJson(
        jsonNodeFromValue('a'.repeat(MAX_LOSSLESS_JSON_CHARS))
      )
    );
    expect(outputError.message).toContain('output is too large');
  });
});

describe('JSON path parsing and walking', () => {
  const document = parseLosslessJson(
    '{"a":{"b":[{"c":10},{"c":20}]},"list":[[1,2],[3]],"empty":[],"text":"hi"}'
  );

  it('parses dot and bracket path segments', () => {
    expect(parseJsonPath('a.b[0].c')).toEqual([
      { kind: 'key', key: 'a' },
      { kind: 'key', key: 'b' },
      { kind: 'index', index: 0 },
      { kind: 'key', key: 'c' },
    ]);
    expect(parseJsonPath('[0].name')).toEqual([
      { kind: 'index', index: 0 },
      { kind: 'key', key: 'name' },
    ]);
    expect(parseJsonPath('a[1][0]')).toEqual([
      { kind: 'key', key: 'a' },
      { kind: 'index', index: 1 },
      { kind: 'index', index: 0 },
    ]);
    expect(parseJsonPath('a-b_1')).toEqual([{ kind: 'key', key: 'a-b_1' }]);
  });

  it('walks nested keys and indexes', () => {
    expect(walkJsonPath(document, 'a.b[0].c')).toEqual({
      kind: 'number',
      lexeme: '10',
    });
    expect(walkJsonPath(document, 'a.b[1].c')).toEqual({
      kind: 'number',
      lexeme: '20',
    });
    expect(walkJsonPath(document, 'list[1][0]')).toEqual({
      kind: 'number',
      lexeme: '3',
    });
    expect(serializeLosslessJson(walkJsonPath(document, 'text'))).toBe('"hi"');
  });

  it('reports missing keys with available keys and out-of-range indexes with bounds', () => {
    const missingKey = captureError(() => walkJsonPath(document, 'a.missing'));
    expect(missingKey.message).toContain('Key "missing" was not found');
    expect(missingKey.message).toContain('Available keys: "b"');

    const missingIndex = captureError(() => walkJsonPath(document, 'a.b[5].c'));
    expect(missingIndex.message).toContain(
      'Array index 5 is out of range (array length 2)'
    );
    expect(missingIndex.message).toContain('Available indices: 0-1');

    const emptyArray = captureError(() => walkJsonPath(document, 'empty[0]'));
    expect(emptyArray.message).toContain('Available indices: (none)');

    const onPrimitive = captureError(() =>
      walkJsonPath(document, 'text.length')
    );
    expect(onPrimitive.message).toContain('Cannot read key "length"');
    expect(onPrimitive.message).toContain('JSON string');

    const keyOnArray = captureError(() => walkJsonPath(document, 'a.b.c'));
    expect(keyOnArray.message).toContain('use [index] for arrays');

    const indexOnObject = captureError(() => walkJsonPath(document, 'a[0]'));
    expect(indexOnObject.message).toContain('Cannot read index [0]');
    expect(indexOnObject.message).toContain('JSON object');
  });

  it('rejects malformed paths', () => {
    const invalidPaths = [
      '',
      '.a',
      'a.',
      'a..b',
      'a[',
      'a[]',
      'a[-1]',
      'a[01]',
      'a[0]b',
      'a b',
      'a]',
      'a.[0]',
      'a[999999999999999999999]',
    ];
    for (const path of invalidPaths) {
      const error = captureError(() => parseJsonPath(path));
      expect(error.message).toContain('Invalid JSON path');
    }
  });
});

describe('JSON building and merging', () => {
  it('builds compact JSON from plain JavaScript values', () => {
    const text = buildJsonText({
      a: 1,
      b: [true, null, 'x'],
      c: { d: -0, e: 1.5 },
      f: 'line\n"quote"',
    });
    expect(text).toBe(
      '{"a":1,"b":[true,null,"x"],"c":{"d":0,"e":1.5},"f":"line\\n\\"quote\\""}'
    );
    expect(parseLosslessJson(text)).toEqual(
      jsonNodeFromValue({
        a: 1,
        b: [true, null, 'x'],
        c: { d: 0, e: 1.5 },
        f: 'line\n"quote"',
      })
    );
  });

  it('rejects non-JSON values, cyclic data, array holes, and deep nesting', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic['self'] = cyclic;
    const sparse: unknown[] = [];
    sparse[1] = 1;

    const invalidValues: unknown[] = [
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      BigInt(1),
      Symbol('x'),
      (): number => 1,
      new Date(),
      cyclic,
      sparse,
    ];
    for (const value of invalidValues) {
      expect(() => buildJsonText({ value })).toThrow(LosslessJsonError);
    }

    expect(() =>
      jsonNodeFromValue(nestedArrays(MAX_LOSSLESS_JSON_DEPTH))
    ).not.toThrow();
    const deepError = captureError(() =>
      jsonNodeFromValue(nestedArrays(MAX_LOSSLESS_JSON_DEPTH + 1))
    );
    expect(deepError.message).toContain('nesting depth exceeds the maximum');
  });

  it('rejects prototype-polluting entry keys', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const entries = JSON.parse(`{"ok":1,"${key}":2}`) as Record<
        string,
        unknown
      >;
      const error = captureError(() => buildJsonObjectNode(entries));
      expect(error.message).toContain('prototype-polluting');
      expect(error.message).toContain(key);
    }

    const nested = { nested: JSON.parse('{"constructor":1}') as unknown };
    const nestedError = captureError(() => buildJsonText(nested));
    expect(nestedError.message).toContain('prototype-polluting');
  });

  it('merges entries over base JSON while preserving exact number lexemes', () => {
    const base =
      ' { "a": 1, "big": 123456789012345678901234567890, "nested": { "x": 1 } } ';
    const text = buildJsonText({ a: 2, c: true, nested: { y: 2 } }, base);
    expect(text).toBe(
      '{"a":2,"big":123456789012345678901234567890,"nested":{"y":2},"c":true}'
    );

    expect(buildJsonText({}, '{"z":12345678901234567890}')).toBe(
      '{"z":12345678901234567890}'
    );
    expect(buildJsonText({}, '{"a":1,"b":2}')).toBe('{"a":1,"b":2}');
  });

  it('rejects non-object or malformed merge bases', () => {
    const arrayBase = captureError(() => buildJsonObjectNode({}, '[1,2]'));
    expect(arrayBase.message).toContain('Base JSON must be an object');

    const syntaxBase = captureError(() => buildJsonObjectNode({}, '{"a":}'));
    expect(syntaxBase.message).toContain('Unexpected character');
    expect(syntaxBase.line).toBe(1);
    expect(syntaxBase.column).toBe(6);
    expect(syntaxBase.offset).toBe(5);

    const pollutingBase = captureError(() =>
      buildJsonObjectNode({}, '{"__proto__":1}')
    );
    expect(pollutingBase.message).toContain('prototype-polluting');
  });

  it('enforces the output size cap when building', () => {
    const error = captureError(() =>
      buildJsonText({ a: 'a'.repeat(MAX_LOSSLESS_JSON_CHARS) })
    );
    expect(error.message).toContain('output is too large');
  });
});

describe('JSON string literal codec', () => {
  it('encodes and decodes plain text with standard JSON escaping', () => {
    const original = 'Line 1\n"quoted" \\ \t\u0001 🎉';
    const encoded = encodeJsonStringLiteral(original);
    expect(encoded).toBe('"Line 1\\n\\"quoted\\" \\\\ \\t\\u0001 🎉"');
    expect(decodeJsonStringLiteral(encoded)).toBe(original);
  });

  it('escapes lone surrogates and decodes escaped surrogate pairs', () => {
    expect(encodeJsonStringLiteral('\ud800')).toBe('"\\ud800"');
    expect(decodeJsonStringLiteral('"\\ud800"')).toBe('\ud800');
    expect(decodeJsonStringLiteral('"\\ud83c\\udf89"')).toBe('🎉');
  });

  it('decodes non-string roots and malformed text as positioned errors', () => {
    const nonString = captureError(() => decodeJsonStringLiteral('123'));
    expect(nonString.message).toContain(
      'Expected a JSON string literal but found a JSON number'
    );

    const objectRoot = captureError(() => decodeJsonStringLiteral('{}'));
    expect(objectRoot.message).toContain('found a JSON object');

    const malformed = captureError(() =>
      decodeJsonStringLiteral('"unterminated')
    );
    expect(malformed.message).toContain('Unterminated JSON string');
    expect(malformed.message).toContain('at line 1, column 1 (offset 0)');

    const trailing = captureError(() => decodeJsonStringLiteral('"a" "b"'));
    expect(trailing.message).toContain('Unexpected trailing content');
    expect(trailing.offset).toBe(4);
  });
});
