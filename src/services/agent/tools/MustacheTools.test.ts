import { describe, expect, it } from '@jest/globals';

import {
  IAgentMediaStoreHandle,
  IMediaRecord,
  IToolContext,
} from './IAgentTool.js';
import {
  MustacheApplyTool,
  MustacheBuildTool,
  MustacheCheckTool,
} from './MustacheTools.js';

function makeContext(): IToolContext {
  const record: IMediaRecord = {
    id: '1',
    filename: 'note.txt',
    contentType: 'text/plain',
    bytes: Buffer.from('stored text'),
    sourceTool: 'media_import',
    sourceDetail: {},
  };
  const map = new Map([['1', record]]);
  let nextId = 2;
  const store = {
    map,
    allocateId: (): string => String(nextId++),
    register: (entry: IMediaRecord): string | null => {
      map.set(entry.id, entry);
      return null;
    },
    touch: (): void => undefined,
    cleanupNudge: (): string =>
      'Cleanup check: 2 entries, 32 bytes held in this channel. Release unused entries with media_release.',
  } as unknown as IAgentMediaStoreHandle;
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: map,
    mediaStore: store,
    scratchpad: new Map([['draft', 'hello scratchpad']]),
    comfyUiJobs: [],
  };
}

function storedText(
  context: IToolContext,
  result: { media?: IMediaRecord[] }
): string {
  const record = result.media?.[0];
  return context.mediaRegistry.get(record.id)?.bytes.toString('utf8') ?? '';
}

describe('mustache tools', () => {
  it('mustache_check reports valid variables and syntax errors', async () => {
    const context = makeContext();
    const valid = await new MustacheCheckTool().execute(
      { template: 'Hi {{ user.name }} {{#items}}{{ this }}{{/items}}' },
      context
    );
    expect(valid.ok).toBe(true);
    expect(valid.content).toContain('Template syntax: valid');
    expect(valid.content).toContain('user.name, items, this');

    const invalid = await new MustacheCheckTool().execute(
      { template: '{{#items}}unclosed' },
      context
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.content).toContain('Unclosed section');

    const missing = await new MustacheCheckTool().execute({}, context);
    expect(missing.ok).toBe(false);
    expect(missing.content).toBe('The template parameter is required.');
  });

  it('mustache_build merges entries over base and rejects bad keys', async () => {
    const context = makeContext();
    const result = await new MustacheBuildTool().execute(
      {
        base: { name: 'Echo', keep: true },
        entries: [
          { key: 'name', value: 'Echo2' },
          { key: 'count', value: 3 },
        ],
      },
      context
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('{"name":"Echo2","keep":true,"count":3}');
    expect(result.content).toContain('Built context object (3 keys)');

    const mapEntries = await new MustacheBuildTool().execute(
      { entries: { a: 1, b: 'two' } },
      context
    );
    expect(mapEntries.content).toContain('{"a":1,"b":"two"}');

    const badKey = await new MustacheBuildTool().execute(
      { entries: { 'a.b': 1 } },
      context
    );
    expect(badKey.ok).toBe(false);
    expect(badKey.content).toContain('must not contain dots');

    const proto = await new MustacheBuildTool().execute(
      {
        entries: JSON.parse('{"__proto__":{"polluted":true}}') as Record<
          string,
          unknown
        >,
      },
      context
    );
    expect(proto.ok).toBe(false);

    const missingValue = await new MustacheBuildTool().execute(
      { entries: [{ key: 'name' }] },
      context
    );
    expect(missingValue.ok).toBe(false);
    expect(missingValue.content).toContain('missing a value');
  });

  it('mustache_apply renders context into the media store and reports notes', async () => {
    const context = makeContext();
    const tool = new MustacheApplyTool();

    const rendered = await tool.execute(
      {
        template: 'Hi {{ name }}! {{#items}}[{{ this }}]{{/items}}',
        context: { name: '<Echo>', items: ['a', 'b'], extra: true },
      },
      context
    );
    const renderedRecord = rendered.media?.[0];
    expect(rendered.ok).toBe(true);
    expect(rendered.content).toContain(`media id: ${renderedRecord.id}`);
    expect(rendered.content).toContain(
      `reference: {{ mediaStore.${renderedRecord.id}.text }}`
    );
    expect(rendered.content).toContain('filename: mustache-output.txt');
    expect(rendered.content).toContain('contentType: text/plain');
    expect(rendered.content).toContain('unused: extra');
    expect(rendered.content).toContain('Cleanup check:');
    expect(rendered.content).not.toContain('Hi <Echo>! [a][b]');
    expect(renderedRecord.filename).toBe('mustache-output.txt');
    expect(renderedRecord.contentType).toBe('text/plain');
    expect(renderedRecord.sourceTool).toBe('mustache_apply');
    expect(renderedRecord.requestedBy).toEqual({
      userId: 'user-1',
      username: 'tester',
    });
    expect(storedText(context, rendered)).toBe('Hi <Echo>! [a][b]');

    const escaped = await tool.execute(
      {
        template: '{{ name }}',
        context: { name: '<Echo>' },
        escape_html: true,
      },
      context
    );
    expect(escaped.ok).toBe(true);
    expect(escaped.content).not.toContain('&lt;Echo&gt;');
    expect(storedText(context, escaped)).toBe('&lt;Echo&gt;');

    const jsonOutput = await tool.execute(
      {
        template: '{"name":"{{ name }}"}',
        context: { name: 'Echo' },
        filename: 'rendered.json',
      },
      context
    );
    const jsonRecord = jsonOutput.media?.[0];
    expect(jsonOutput.ok).toBe(true);
    expect(jsonOutput.content).toContain('filename: rendered.json');
    expect(jsonOutput.content).toContain('contentType: application/json');
    expect(jsonRecord.contentType).toBe('application/json');
    expect(storedText(context, jsonOutput)).toBe('{"name":"Echo"}');

    const missing = await tool.execute(
      { template: '{{ nope }}', context: {} },
      context
    );
    expect(missing.ok).toBe(true);
    expect(missing.content).toContain('Template notes: missing: nope');
    expect(storedText(context, missing)).toBe('');

    const strict = await tool.execute(
      { template: '{{ nope }}', context: {}, strict: true },
      context
    );
    expect(strict.ok).toBe(false);
    expect(strict.content).toContain('Template variable not found: nope');

    const jsonContext = await tool.execute(
      { template: '{{ user.name }}', context: '{"user":{"name":"Echo"}}' },
      context
    );
    expect(storedText(context, jsonContext)).toBe('Echo');

    const badContext = await tool.execute(
      { template: '{{ x }}', context: 'not json' },
      context
    );
    expect(badContext.ok).toBe(false);
    expect(badContext.content).toContain('not valid JSON');
  });

  it('mustache_apply resolves reserved mediaStore and scratchpad references explicitly', async () => {
    const context = makeContext();
    const tool = new MustacheApplyTool();

    const media = await tool.execute(
      {
        template: '{{ mediaStore.1.text }} / {{ mediaStore.1.filename }}',
        context: {},
      },
      context
    );
    expect(media.ok).toBe(true);
    expect(storedText(context, media)).toBe('stored text / note.txt');

    const scratch = await tool.execute(
      { template: '{{ scratchpad.draft }}', context: {} },
      context
    );
    expect(storedText(context, scratch)).toBe('hello scratchpad');

    const rawTemplate = await tool.execute(
      { template: 'Value: \\{{ mediaStore.1.text }}', context: {} },
      context
    );
    expect(storedText(context, rawTemplate)).toBe(
      'Value: {{ mediaStore.1.text }}'
    );
  });
});
