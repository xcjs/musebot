import { describe, expect, it } from '@jest/globals';

import { createMockServiceContainer } from '../../test-utils/mockBotServiceContainer.js';
import { IConfigurationService } from '../environment-settings/IConfigurationService.js';
import { AgentMediaStore } from './AgentMediaStore.js';

describe('AgentMediaStore channel scratchpad', () => {
  function makeStore(): AgentMediaStore {
    const config = createMockServiceContainer().configurationService as unknown as IConfigurationService;
    return new AgentMediaStore(config);
  }

  it('keeps one scratchpad map per channel across handles and turns', (): void => {
    const store = makeStore();
    store.getChannelScratchpad('channel-1').set('draft', 'hello');

    expect(store.getChannelScratchpad('channel-1').get('draft')).toBe('hello');
    expect(store.getChannelScratchpad('channel-2').size).toBe(0);
    expect(store.getChannelScratchpad('channel-1')).toBe(store.getChannelScratchpad('channel-1'));
  });

  it('accepts job events with label and originMessageId', (): void => {
    const store = makeStore();
    const event = store.appendJobEvent('channel-1', {
      jobId: 'job-1',
      kind: 'comfyui_render',
      status: 'completed',
      resultStoreIds: ['1'],
      label: 'ComfyUI render: txt2img/portrait',
      originMessageId: 'msg-1'
    });

    expect(event.label).toBe('ComfyUI render: txt2img/portrait');
    expect(event.originMessageId).toBe('msg-1');
    expect(store.drainJobEvents('channel-1')[0]).toMatchObject({ label: 'ComfyUI render: txt2img/portrait', originMessageId: 'msg-1' });
  });

  it('acknowledges only the consumed job event ids and keeps unacked events pending', (): void => {
    const store = makeStore();
    const first = store.appendJobEvent('channel-1', {
      jobId: 'job-1', kind: 'comfyui_render', status: 'completed', resultStoreIds: ['1']
    });
    const second = store.appendJobEvent('channel-1', {
      jobId: 'job-2', kind: 'llm_subagent', status: 'failed', resultStoreIds: []
    });

    expect(store.peekJobEvents('channel-1').map(event => event.id)).toEqual([first.id, second.id]);
    store.ackJobEvents('channel-1', [first.id]);

    expect(store.peekJobEvents('channel-1').map(event => event.id)).toEqual([second.id]);
    expect(store.peekJobEvents('channel-2')).toEqual([]);
  });
});
