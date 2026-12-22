import { describe, expect, it } from '@jest/globals';

import { IAgentMediaStoreHandle, IMediaRecord, IToolContext } from './IAgentTool.js';
import { MustacheApplyTool, MustacheBuildTool, MustacheCheckTool } from './MustacheTools.js';

function makeContext(): IToolContext {
  const record: IMediaRecord = {
    id: '1',
    filename: 'note.txt',
    contentType: 'text/plain',
    bytes: Buffer.from('stored text'),
    sourceTool: 'media_import',
    sourceDetail: {}
  };
  const map = new Map([['1', record]]);
  const store = {
    map,
    touch: (): void => undefined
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
    comfyUiJobs: []
  };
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

    const invalid = await new MustacheCheckTool().execute({ template: '{{#items}}unclosed' }, context);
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
        entries: [{ key: 'name', value: 'Echo2' }, { key: 'count', value: 3 }]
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

    const badKey = await new MustacheBuildTool().execute({ entries: { 'a.b': 1 } }, context);
    expect(badKey.ok).toBe(false);
    expect(badKey.content).toContain('must not contain dots');

    const proto = await new MustacheBuildTool().execute(
      { entries: JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown> },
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

  it('mustache_apply renders context, reports missing/unused, and supports strict and escaping', async () => {
    const context = makeContext();
    const tool = new MustacheApplyTool();

    const rendered = await tool.execute(
      { template: 'Hi {{ name }}! {{#items}}[{{ this }}]{{/items}}', context: { name: '<Echo>', items: ['a', 'b'], extra: true } },
      context
    );
    expect(rendered.ok).toBe(true);
    expect(rendered.content).toContain('Hi <Echo>! [a][b]');
    expect(rendered.content).toContain('unused: extra');

    const escaped = await tool.execute(
      { template: '{{ name }}', context: { name: '<Echo>' }, escape_html: true },
      context
    );
    expect(escaped.content).toBe('&lt;Echo&gt;');

    const missing = await tool.execute({ template: '{{ nope }}', context: {} }, context);
    expect(missing.ok).toBe(true);
    expect(missing.content).toContain('Template notes: missing: nope');

    const strict = await tool.execute({ template: '{{ nope }}', context: {}, strict: true }, context);
    expect(strict.ok).toBe(false);
    expect(strict.content).toContain('Template variable not found: nope');

    const jsonContext = await tool.execute(
      { template: '{{ user.name }}', context: '{"user":{"name":"Echo"}}' },
      context
    );
    expect(jsonContext.content).toBe('Echo');

    const badContext = await tool.execute({ template: '{{ x }}', context: 'not json' }, context);
    expect(badContext.ok).toBe(false);
    expect(badContext.content).toContain('not valid JSON');
  });

  it('mustache_apply resolves reserved mediaStore and scratchpad references explicitly', async () => {
    const context = makeContext();
    const tool = new MustacheApplyTool();

    const media = await tool.execute(
      { template: '{{ mediaStore.1.text }} / {{ mediaStore.1.filename }}', context: {} },
      context
    );
    expect(media.ok).toBe(true);
    expect(media.content).toBe('stored text / note.txt');

    const scratch = await tool.execute({ template: '{{ scratchpad.draft }}', context: {} }, context);
    expect(scratch.content).toBe('hello scratchpad');

    const rawTemplate = await tool.execute(
      { template: 'Value: \\{{ mediaStore.1.text }}', context: {} },
      context
    );
    expect(rawTemplate.content).toBe('Value: {{ mediaStore.1.text }}');
  });
});
