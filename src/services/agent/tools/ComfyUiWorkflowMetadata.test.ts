import { describe, expect, it } from '@jest/globals';

import { IWorkflow } from '../../clients/media/comfy-ui/models/IWorkflow.js';
import { SupportedFeature } from '../../features/enum/SupportedFeature.js';
import { ComfyUiListWorkflowsTool,describeWorkflowCapabilities } from './ComfyUiTools.js';
import { IToolContext } from './IAgentTool.js';

function makeContext(): IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: new Map(),
    scratchpad: new Map(),
    comfyUiJobs: []
  };
}

describe('workflow capability metadata', () => {
  const workflow: IWorkflow = {
    name: 'img2img/edit.json',
    type: SupportedFeature.Img2Img,
    workflowString: JSON.stringify({
      $musebotDefaults: { title: 'Photo Edit', helpText: 'Edit an existing image.' },
      '1': { inputs: { image: '{{{ image }}}', prompt: '{{{ prompt }}}' }, class_type: 'Load' }
    }),
    skillString: '---\ndescription: Edits a source image with a prompt.\n---\nDetails.'
  };

  it('describes title, help text, placeholders, and sidecar skill', (): void => {
    const description = describeWorkflowCapabilities(workflow);

    expect(description).toContain('title: Photo Edit');
    expect(description).toContain('about: Edit an existing image.');
    expect(description).toContain('placeholders: image, prompt');
    expect(description).toContain('skill: Edits a source image with a prompt.');
  });

  it('appends capability metadata to comfyui_list_workflows output', async (): Promise<void> => {
    const services = { workflowService: { workflows: [workflow] } } as never;
    const result = await new ComfyUiListWorkflowsTool(services).execute({}, makeContext());

    expect(result.ok).toBe(true);
    expect(result.content).toContain('- img2img/edit.json (img2img) — title: Photo Edit');
    expect(result.content).toContain('placeholders: image, prompt');
  });
});
