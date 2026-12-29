import { describe, expect, it } from '@jest/globals';

import { IWorkflow } from '../../clients/media/comfy-ui/models/IWorkflow.js';
import { SupportedFeature } from '../../features/enum/SupportedFeature.js';
import {
  ComfyUiListWorkflowsTool,
  ComfyUiValidateWorkflowTool,
  ComfyUiWorkflowMetadataTool,
  describeWorkflowCapabilities,
} from './ComfyUiTools.js';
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
    comfyUiJobs: [],
  };
}

describe('workflow capability metadata', () => {
  const workflow: IWorkflow = {
    name: 'img2img/edit.json',
    type: SupportedFeature.Img2Img,
    workflowString: JSON.stringify({
      $musebotDefaults: {
        title: 'Photo Edit',
        helpText: 'Edit an existing image.',
        metadata: {
          description: [
            'Guidance metadata for photo edits.',
            'Keep the source composition.',
          ],
          bestFor: ['photo edits', 'style transfer'],
          tags: ['img2img'],
          modelReleaseDate: '2025-01-15',
          sourceUrl: 'https://example.com/model-card',
          minCfgScale: 1,
          maxCfgScale: 10,
          minSteps: 10,
          maxSteps: 40,
          minWidth: 512,
          maxWidth: 2048,
          minHeight: 512,
          maxHeight: 2048,
          samplerSettings: [{ sampler: 'euler', scheduler: 'simple' }],
        },
      },
      '1': {
        inputs: { image: '{{{ image }}}', prompt: '{{{ prompt }}}' },
        class_type: 'Load',
      },
    }),
    skillString:
      '---\ndescription: Edits a source image with a prompt.\n---\nDetails.',
  };

  it('describes title, help text, placeholders, and sidecar skill', (): void => {
    const description = describeWorkflowCapabilities(workflow);

    expect(description).toContain('title: Photo Edit');
    expect(description).toContain('about: Edit an existing image.');
    expect(description).toContain('placeholders: image, prompt');
    expect(description).toContain('skill: Edits a source image with a prompt.');
  });

  it('describes workflow guidance metadata without using it in template placeholders', (): void => {
    const description = describeWorkflowCapabilities(workflow);

    expect(description).toContain('metadata: {');
    expect(description).toContain(
      '"description":["Guidance metadata for photo edits.","Keep the source composition."]'
    );
    expect(description).toContain('"bestFor":["photo edits","style transfer"]');
    expect(description).toContain('"tags":["img2img"]');
    expect(description).toContain('"modelReleaseDate":"2025-01-15"');
    expect(description).toContain(
      '"sourceUrl":"https://example.com/model-card"'
    );
    expect(description).toContain('"minCfgScale":1,"maxCfgScale":10');
    expect(description).toContain('"minSteps":10,"maxSteps":40');
    expect(description).toContain('"minWidth":512,"maxWidth":2048');
    expect(description).toContain('"minHeight":512,"maxHeight":2048');
    expect(description).toContain(
      '"samplerSettings":[{"sampler":"euler","scheduler":"simple"}]'
    );
  });

  it('appends capability metadata to comfyui_list_workflows output', async (): Promise<void> => {
    const services = { workflowService: { workflows: [workflow] } } as never;
    const result = await new ComfyUiListWorkflowsTool(services).execute(
      {},
      makeContext()
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain(
      '- img2img/edit.json (img2img) — title: Photo Edit'
    );
    expect(result.content).toContain('placeholders: image, prompt');
    expect(result.content).toContain('"minSteps":10,"maxSteps":40');
  });

  it('returns workflow guidance metadata and validates it', async (): Promise<void> => {
    const services = { workflowService: { workflows: [workflow] } } as never;
    const result = await new ComfyUiWorkflowMetadataTool(services).execute(
      { name: 'img2img/edit.json' },
      makeContext()
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain(
      'Workflow metadata for img2img/edit.json:'
    );
    expect(result.content).toContain('"description": [');
    expect(result.content).toContain('"Guidance metadata for photo edits."');
    expect(result.content).toContain('"Keep the source composition."');
    expect(result.content).not.toContain('Metadata issues:');
  });

  it('reports workflows without metadata and invalid metadata', async (): Promise<void> => {
    const plain: IWorkflow = {
      ...workflow,
      workflowString: JSON.stringify({
        $musebotDefaults: { title: 'No Metadata' },
        '1': { inputs: {}, class_type: 'Load' },
      }),
    };
    const invalid: IWorkflow = {
      ...workflow,
      workflowString: JSON.stringify({
        $musebotDefaults: {
          metadata: {
            minSteps: 50,
            maxSteps: 10,
            modelReleaseDate: 'not-a-date',
            sourceUrl: 'ftp://example.com/not-http',
          },
        },
        '1': { inputs: {}, class_type: 'Load' },
      }),
    };

    const missing = await new ComfyUiWorkflowMetadataTool({
      workflowService: { workflows: [plain] },
    } as never).execute({ name: 'img2img/edit.json' }, makeContext());
    expect(missing.ok).toBe(true);
    expect(missing.content).toContain(
      'has no $musebotDefaults.metadata guidance block.'
    );

    const issues = await new ComfyUiWorkflowMetadataTool({
      workflowService: { workflows: [invalid] },
    } as never).execute({ name: 'img2img/edit.json' }, makeContext());
    expect(issues.ok).toBe(false);
    expect(issues.content).toContain('Metadata issues:');
    expect(issues.content).toContain(
      'metadata.minSteps must be less than or equal to metadata.maxSteps (steps).'
    );
    expect(issues.content).toContain(
      'metadata.modelReleaseDate must be an ISO-8601 date (YYYY-MM-DD).'
    );
    expect(issues.content).toContain(
      'metadata.sourceUrl must be an http(s) URL.'
    );

    const validated = await new ComfyUiValidateWorkflowTool({
      workflowService: { workflows: [invalid] },
    } as never).execute(
      { name: 'img2img/edit.json', deep: false },
      makeContext()
    );
    expect(validated.ok).toBe(false);
    expect(validated.content).toContain(
      'Metadata: metadata.minSteps must be less than or equal to metadata.maxSteps (steps).'
    );
  });
});
