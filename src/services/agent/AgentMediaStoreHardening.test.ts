import { describe, expect, it } from '@jest/globals';

import { createMockServiceContainer } from '../../test-utils/mockBotServiceContainer.js';
import { IConfigurationService } from '../environment-settings/IConfigurationService.js';
import { AgentMediaStore } from './AgentMediaStore.js';

describe('AgentMediaStore conversation state', () => {
  function makeStore(): AgentMediaStore {
    const config = createMockServiceContainer()
      .configurationService as unknown as IConfigurationService;
    return new AgentMediaStore(config);
  }

  it('keeps one scratchpad map per conversation across handles and turns', (): void => {
    const store = makeStore();
    store.getConversationScratchpad('channel-1').set('draft', 'hello');

    expect(store.getConversationScratchpad('channel-1').get('draft')).toBe(
      'hello'
    );
    expect(store.getConversationScratchpad('channel-2').size).toBe(0);
    expect(store.getConversationScratchpad('channel-1')).toBe(
      store.getConversationScratchpad('channel-1')
    );
  });

  it('keeps conversation event inboxes isolated while media stays shared by workspace', (): void => {
    const store = makeStore();
    const threadOne = store.appendJobEvent('thread-1', {
      jobId: 'job-1',
      kind: 'txt2img',
      status: 'completed',
      resultStoreIds: [],
    });
    expect(store.peekJobEvents('thread-2')).toEqual([]);
    expect(store.peekJobEvents('thread-1').map((event) => event.id)).toEqual([
      threadOne.id,
    ]);
    expect(
      store.getChannelHandle('channel-1').register({
        id: '1',
        filename: 'a.png',
        contentType: 'image/png',
        bytes: Buffer.from('shared'),
        sourceTool: 'test',
        sourceDetail: {},
      })
    ).toBeNull();
    expect(store.getChannelHandle('channel-1').map.has('1')).toBe(true);
  });

  it('accepts job events with label and originMessageId', (): void => {
    const store = makeStore();
    const event = store.appendJobEvent('channel-1', {
      jobId: 'job-1',
      kind: 'comfyui_render',
      status: 'completed',
      resultStoreIds: ['1'],
      label: 'ComfyUI render: txt2img/portrait',
      originMessageId: 'msg-1',
    });

    expect(event.label).toBe('ComfyUI render: txt2img/portrait');
    expect(event.originMessageId).toBe('msg-1');
    expect(store.drainJobEvents('channel-1')[0]).toMatchObject({
      label: 'ComfyUI render: txt2img/portrait',
      originMessageId: 'msg-1',
    });
  });

  it('acknowledges only the consumed job event ids and keeps unacked events pending', (): void => {
    const store = makeStore();
    const first = store.appendJobEvent('channel-1', {
      jobId: 'job-1',
      kind: 'comfyui_render',
      status: 'completed',
      resultStoreIds: ['1'],
    });
    const second = store.appendJobEvent('channel-1', {
      jobId: 'job-2',
      kind: 'llm_subagent',
      status: 'failed',
      resultStoreIds: [],
    });

    expect(store.peekJobEvents('channel-1').map((event) => event.id)).toEqual([
      first.id,
      second.id,
    ]);
    store.ackJobEvents('channel-1', [first.id]);

    expect(store.peekJobEvents('channel-1').map((event) => event.id)).toEqual([
      second.id,
    ]);
    expect(store.peekJobEvents('channel-2')).toEqual([]);
  });

  it('serializes operations per channel and allows other channels independently', async (): Promise<void> => {
    const store = makeStore();
    const order: string[] = [];
    let releaseFirst: (() => void) | null = null;

    const first = store.runExclusive('channel-1', async (): Promise<void> => {
      order.push('first-start');
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      order.push('first-end');
    });
    const second = store.runExclusive('channel-1', (): Promise<void> => {
      order.push('second');
      return Promise.resolve();
    });
    const other = store.runExclusive('channel-2', (): Promise<void> => {
      order.push('other');
      return Promise.resolve();
    });

    await other;
    expect(order).toEqual(['first-start', 'other']);
    releaseFirst?.();
    await Promise.all([first, second]);
    expect(order).toEqual(['first-start', 'other', 'first-end', 'second']);
  });

  it('tracks delivery attempts and moves poison events to the dead-letter list', (): void => {
    const store = makeStore();
    const event = store.appendJobEvent('channel-1', {
      jobId: 'job-poison',
      kind: 'comfyui_render',
      status: 'completed',
      resultStoreIds: [],
    });

    const firstFailure = store.recordJobEventFailure(
      'channel-1',
      [event.id],
      2
    );
    expect(firstFailure.retrying).toHaveLength(1);
    expect(firstFailure.deadLettered).toEqual([]);
    expect(store.peekJobEvents('channel-1')[0]).toMatchObject({
      deliveryAttempts: 1,
    });

    const secondFailure = store.recordJobEventFailure(
      'channel-1',
      [event.id],
      2
    );
    expect(secondFailure.retrying).toEqual([]);
    expect(secondFailure.deadLettered).toHaveLength(1);
    expect(store.peekJobEvents('channel-1')).toEqual([]);
    expect(store.getDeadLetterJobEvents('channel-1')[0]).toMatchObject({
      jobId: 'job-poison',
      deliveryAttempts: 2,
      deadLetterReason: 'Event delivery failed after 2 attempt(s).',
    });
  });
});
