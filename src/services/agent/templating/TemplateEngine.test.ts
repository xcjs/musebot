import { describe, expect, it } from '@jest/globals';

import { IAgentMediaStoreHandle, IMediaRecord } from '../tools/IAgentTool.js';
import {
  createContextLookup,
  createReservedLookup,
  ITemplateLookupResult,
  renderDeferredTemplate,
  renderTemplate,
  resolveTemplateArguments,
  resolveTemplateValue,
  validateTemplate,
} from './TemplateEngine.js';

function fakeStore(records: IMediaRecord[]): {
  store: IAgentMediaStoreHandle;
  touched: string[];
} {
  const touched: string[] = [];
  const map = new Map(records.map((record) => [record.id, record]));
  const store = {
    map,
    touch: (id: string): void => {
      touched.push(id);
    },
  } as unknown as IAgentMediaStoreHandle;
  return { store, touched };
}

function makeRecord(
  id: string,
  bytes: Buffer,
  filename = `${id}.bin`,
  contentType = 'application/octet-stream'
): IMediaRecord {
  return {
    id,
    filename,
    contentType,
    bytes,
    sourceTool: 'test',
    sourceDetail: {},
  };
}

function baseLookup(
  values: Record<string, unknown>
): (path: string[]) => { found: boolean; value?: unknown } {
  return (path: string[]): { found: boolean; value?: unknown } => {
    let current: unknown = values;
    for (const segment of path) {
      if (
        current === null ||
        typeof current !== 'object' ||
        !Object.prototype.hasOwnProperty.call(current, segment)
      ) {
        return { found: false };
      }
      current = (current as Record<string, unknown>)[segment];
    }
    return { found: true, value: current };
  };
}

describe('TemplateEngine', () => {
  it('renders dotted paths raw by default and escapes only when asked', () => {
    const lookup = baseLookup({ user: { name: '<Echo>' } });
    expect(renderTemplate('Hi {{ user.name }}!', lookup).output).toBe(
      'Hi <Echo>!'
    );
    expect(
      renderTemplate('Hi {{{ user.name }}}!', lookup, { escapeHtml: true })
        .output
    ).toBe('Hi <Echo>!');
    expect(
      renderTemplate('Hi {{ user.name }}!', lookup, { escapeHtml: true }).output
    ).toBe('Hi &lt;Echo&gt;!');
  });

  it('supports the \\{{ literal escape', () => {
    const lookup = baseLookup({ name: 'Echo' });
    const result = renderTemplate(
      'Keep \\{{ name }} literal, fill {{ name }}',
      lookup
    );
    expect(result.output).toBe('Keep {{ name }} literal, fill Echo');
    expect(result.used).toEqual(['name']);
  });

  it('renders sections over arrays, objects, booleans, and inverted sections', () => {
    const lookup = baseLookup({
      items: [{ n: 1 }, { n: 2 }],
      flag: true,
      empty: [],
    });
    const loops = renderTemplate('{{#items}}[{{ n }}]{{/items}}', lookup);
    expect(loops.output).toBe('[1][2]');
    expect(renderTemplate('{{#flag}}on{{/flag}}', lookup).output).toBe('on');
    expect(renderTemplate('{{^empty}}none{{/empty}}', lookup).output).toBe(
      'none'
    );
    expect(renderTemplate('{{#missing}}x{{/missing}}', lookup).missing).toEqual(
      ['missing']
    );
  });

  it('reports missing variables unless strict, and ignores inherited properties', () => {
    const lookup = baseLookup({ name: 'Echo' });
    const loose = renderTemplate('{{ name }} {{ missing }}', lookup);
    expect(loose.output).toBe('Echo ');
    expect(loose.missing).toEqual(['missing']);
    expect(() =>
      renderTemplate('{{ missing }}', lookup, { strict: true })
    ).toThrow('Template variable not found: missing');
    expect(renderTemplate('{{ toString }}', lookup).missing).toEqual([
      'toString',
    ]);
  });

  it('validates syntax and rejects blocked keys', () => {
    expect(
      validateTemplate('Hello {{ name }} {{#items}}{{ this }}{{/items}}')
    ).toEqual({
      valid: true,
      errors: [],
      variables: ['name', 'items', 'this'],
    });
    expect(validateTemplate('{{#a}}oops').valid).toBe(false);
    expect(validateTemplate('{{#a}}x{{/b}}').errors[0]).toContain(
      'Mismatched closing tag'
    );
    expect(validateTemplate('{{ __proto__ }}').errors[0]).toContain(
      'blocked key'
    );
    expect(validateTemplate('{{ name').errors[0]).toContain('Unterminated');
  });

  it('resolves typed whole-string values', () => {
    const lookup = baseLookup({
      data: { ok: true },
      bytes: [1, 2],
      label: 'x',
    });
    expect(resolveTemplateValue('{{ data }}', lookup).value).toEqual({
      ok: true,
    });
    expect(resolveTemplateValue('{{ bytes }}', lookup).value).toEqual([1, 2]);
    expect(resolveTemplateValue('pre {{ label }}', lookup).value).toBe('pre x');
    expect(() => resolveTemplateValue('{{ nope }}', lookup)).toThrow(
      'Template variable not found: nope'
    );
  });

  it('resolves nested arguments while skipping raw parameters', () => {
    const lookup = baseLookup({ id: '7', label: 'hi' });
    const result = resolveTemplateArguments(
      {
        media_id: '{{ id }}',
        ids: ['{{ id }}'],
        nested: { text: 'Say {{ label }}' },
        raw: '{{ id }}',
      },
      lookup,
      ['raw']
    );
    expect(result).toEqual({
      ok: true,
      value: {
        media_id: '7',
        ids: ['7'],
        nested: { text: 'Say hi' },
        raw: '{{ id }}',
      },
    });
    const failed = resolveTemplateArguments({ x: '{{ unknown }}' }, lookup);
    expect(failed.ok).toBe(false);
  });

  it('passes arguments verbatim and strips the reserved flag when parse_references is false', () => {
    const lookup = baseLookup({ label: 'hi' });
    const result = resolveTemplateArguments(
      {
        parse_references: false,
        text: 'keep {{ label }} and {{ mediaStore.9.text }} literal',
        nested: { deep: '{{ label }}' },
        list: ['{{ label }}'],
      },
      lookup
    );
    expect(result).toEqual({
      ok: true,
      value: {
        text: 'keep {{ label }} and {{ mediaStore.9.text }} literal',
        nested: { deep: '{{ label }}' },
        list: ['{{ label }}'],
      },
    });
  });

  it('strips the reserved flag when present and truthy', () => {
    const lookup = baseLookup({ label: 'hi' });
    const withFlag = resolveTemplateArguments(
      { parse_references: true, text: 'Say {{ label }}' },
      lookup
    );
    const withoutFlag = resolveTemplateArguments(
      { text: 'Say {{ label }}' },
      lookup
    );
    expect(withFlag).toEqual({ ok: true, value: { text: 'Say hi' } });
    expect(withoutFlag).toEqual({ ok: true, value: { text: 'Say hi' } });
  });

  it('treats a non-boolean flag value as resolution and still strips it', () => {
    const lookup = baseLookup({ label: 'hi' });
    expect(
      resolveTemplateArguments(
        { parse_references: 'false', text: 'Say {{ label }}' },
        lookup
      )
    ).toEqual({ ok: true, value: { text: 'Say hi' } });
  });

  it('skips resolution for raw parameters even when the flag is false', () => {
    const lookup = baseLookup({ label: 'hi' });
    const result = resolveTemplateArguments(
      { parse_references: false, raw: '{{ label }}', text: '{{ label }}' },
      lookup,
      ['raw']
    );
    expect(result).toEqual({
      ok: true,
      value: { raw: '{{ label }}', text: '{{ label }}' },
    });
  });

  it('resolves mediaStore accessors and scratchpad keys with model-facing errors', () => {
    const jsonBytes = Buffer.from('{"a":1}');
    const { store, touched } = fakeStore([
      makeRecord('1', Buffer.from('hello'), 'greeting.txt', 'text/plain'),
      makeRecord('2', jsonBytes, 'data.json', 'application/json'),
    ]);
    const scratchpad = new Map([['plan', 'step one']]);
    const lookup = createReservedLookup(store, scratchpad, {
      errorOnMissing: true,
    });

    expect(renderTemplate('{{ mediaStore.1.text }}', lookup).output).toBe(
      'hello'
    );
    expect(
      renderTemplate(
        '{{ mediaStore.1.filename }} {{ mediaStore.1.contentType }} {{ mediaStore.1.size }}',
        lookup
      ).output
    ).toBe('greeting.txt text/plain 5');
    expect(
      renderTemplate(
        '{{ mediaStore.1.base64 }} {{ mediaStore.1.base64url }} {{ mediaStore.1.hex }}',
        lookup
      ).output
    ).toBe('aGVsbG8= aGVsbG8 68656c6c6f');
    expect(
      resolveTemplateValue('{{ mediaStore.1.uint8array }}', lookup).value
    ).toEqual([104, 101, 108, 108, 111]);
    expect(
      resolveTemplateValue('{{ mediaStore.2.json }}', lookup).value
    ).toEqual({ a: 1 });
    expect(resolveTemplateValue('{{ mediaStore.1 }}', lookup).value).toBe('1');
    expect(renderTemplate('{{ scratchpad.plan }}', lookup).output).toBe(
      'step one'
    );
    expect(touched.length).toBeGreaterThan(0);

    expect(() => renderTemplate('{{ mediaStore.9.text }}', lookup)).toThrow(
      'Available media ids: 1, 2'
    );
    expect(() => renderTemplate('{{ scratchpad.nope }}', lookup)).toThrow(
      "Scratchpad note 'nope' does not exist"
    );
    expect(() => renderTemplate('{{ mediaStore.1.nope }}', lookup)).toThrow(
      'Unknown mediaStore accessor'
    );
    expect(() => renderTemplate('{{ unknown.key }}', lookup)).toThrow(
      'Unknown template reference'
    );
  });

  it('does not re-expand values in single-pass rendering but expands deferred nested values with a depth cap', () => {
    const lookup = baseLookup({ inner: '{{ outer }}', outer: 'done' });
    expect(renderTemplate('{{ inner }}', lookup).output).toBe('{{ outer }}');
    expect(renderDeferredTemplate('{{ inner }}', lookup).output).toBe('done');
    const cyclic = baseLookup({ a: '{{ b }}', b: '{{ a }}' });
    expect(() => renderDeferredTemplate('{{ a }}', cyclic)).toThrow(
      'maximum nesting depth'
    );
  });

  it('preserves unknown workflow placeholders verbatim while resolving reserved references', () => {
    const { store } = fakeStore([makeRecord('1', Buffer.from('HELLO'))]);
    const reserved = createReservedLookup(store, new Map(), {
      errorOnMissing: true,
    });
    const lookup = (path: string[]): ITemplateLookupResult => {
      if (path[0] === 'mediaStore' || path[0] === 'scratchpad') {
        return reserved(path);
      }
      return { found: false };
    };
    const graph =
      '{"text":"{{{ prompt }}}","image":"{{{ image }}}","load":"{{ mediaStore.1.base64 }}"}';
    const result = renderDeferredTemplate(graph, lookup, {
      strict: true,
      preserveUnknown: true,
    });
    expect(result.output).toBe(
      '{"text":"{{{ prompt }}}","image":"{{{ image }}}","load":"SEVMTE8="}'
    );
    expect(result.missing).toEqual([]);
    expect(() =>
      renderDeferredTemplate('{{ mediaStore.9.text }}', lookup, {
        strict: true,
        preserveUnknown: true,
      })
    ).toThrow('Media id 9 is not held in memory');
  });

  it('resolves context objects before reserved namespaces', () => {
    const reserved = baseLookup({ name: 'reserved' });
    const lookup = createContextLookup(
      { name: 'local', user: { a: 'b' } },
      reserved
    );
    expect(renderTemplate('{{ name }} {{ user.a }}', lookup).output).toBe(
      'local b'
    );
  });
});
