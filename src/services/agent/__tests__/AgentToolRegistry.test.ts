import { describe, expect, it, jest } from '@jest/globals';

import { BotMode } from '../../../enums/BotMode.js';
import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import { SupportedFeature } from '../../features/enum/SupportedFeature.js';
import { AgentToolRegistry } from '../AgentToolRegistry.js';

function withBotFunction(
  botFunction: BotMode
): ReturnType<typeof createMockServiceContainer> {
  const services = createMockServiceContainer();
  type Writable = { botFunction: BotMode };
  const configurationService =
    services.configurationService as unknown as Writable;
  configurationService.botFunction = botFunction;
  return services;
}

describe('AgentToolRegistry', () => {
  it('returns no tools for non-agent modes', () => {
    const services = withBotFunction(BotMode.Chat);
    const registry = new AgentToolRegistry(services);

    expect(registry.buildTools()).toHaveLength(0);
  });

  it('builds the always-available chat + skill + web + llm surface in agent mode', () => {
    const services = withBotFunction(BotMode.Agent);
    const registry = new AgentToolRegistry(services);
    const names = registry.buildTools().map((tool) => tool.name);

    for (const expected of [
      'chat_channel_search',
      'chat_read_recent',
      'chat_read_since',
      'chat_read_message',
      'chat_read_channel',
      'chat_read_server',
      'chat_lookup_user',
      'chat_list_emojis',
      'chat_react',
      'chat_reply',
      'chat_edit_message',
      'context_status',
      'context_compact',
      'web_fetch',
      'web_search',
      'web_search_list_providers',
      'web_index_search',
      'web_index_read',
      'web_index_list',
      'web_index_add',
      'web_index_remove',
      'media_list',
      'media_describe',
      'media_release',
      'media_import',
      'llm_list_models',
      'math_random_number',
      'math_calculate',
      'math_random_choice',
      'math_shuffle',
      'math_roll',
      'time_now',
      'encoding_base64',
      'encoding_hex',
      'encoding_url',
      'encoding_json',
      'mustache_check',
      'mustache_build',
      'mustache_apply',
      'json_check',
      'json_get',
      'json_build',
      'taskqueue_list',
      'taskqueue_enqueue',
      'taskqueue_remove',
      'scratchpad_write',
      'scratchpad_read',
      'scratchpad_clear',
      'skill_list',
      'skill_read',
      'skill_search',
      'skill_create',
      'skill_update',
      'skill_delete',
      'skill_user_preferences_read',
      'skill_user_preferences_update',
      'file_mark_readonly',
    ]) {
      expect(names).toContain(expected);
    }

    expect(names).not.toContain('memory_search');
    expect(names).not.toContain('llm_subagent');
    expect(names).not.toContain('comfyui_execute_workflow');
    expect(names).not.toContain('comfyui_interrupt');
    expect(names).not.toContain('comfyui_list_jobs');
  });

  it('registers llm_analyze_media when audio input is a probed feature', (): void => {
    const services = withBotFunction(BotMode.Agent);
    services.featureService = {
      hasFeature: jest.fn(
        (feature: SupportedFeature): boolean =>
          feature === SupportedFeature.AudioInput
      ),
    } as never;
    const registry = new AgentToolRegistry(services);

    expect(registry.buildTools().map((tool) => tool.name)).toContain(
      'llm_analyze_media'
    );
  });

  it('omits llm_analyze_media when no input feature is probed', (): void => {
    const services = withBotFunction(BotMode.Agent);
    services.featureService = {
      hasFeature: (): boolean => false,
    } as never;
    const registry = new AgentToolRegistry(services);

    expect(registry.buildTools().map((tool) => tool.name)).not.toContain(
      'llm_analyze_media'
    );
  });

  it('registers workflow metadata discovery under the ComfyUI feature gate', (): void => {
    const services = withBotFunction(BotMode.Agent);
    (
      services.configurationService as unknown as { comfyUiHosts: string[] }
    ).comfyUiHosts = ['http://host'];
    services.featureService = {
      hasFeature: (): boolean => true,
    } as never;
    const registry = new AgentToolRegistry(services);
    const names = registry.buildTools().map((tool) => tool.name);

    expect(names).toContain('comfyui_workflow_metadata');
    expect(names).toContain('comfyui_list_workflows');
    expect(names).toContain('comfyui_read_workflow');
    expect(names).toContain('comfyui_search_workflows');
    expect(names).toContain('comfyui_validate_workflow');
    expect(names).toContain('comfyui_create_workflow');
  });
});
