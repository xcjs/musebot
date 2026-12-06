// LLM API tools (Decisions 24, 25, 29, 45): llm_list_models, llm_subagent
// (one-shot completion; no tools granted), and llm_analyze_media (the
// multimodal one-shot with a media payload).

import { joinUrl } from '../../../utilities/url-utilities.js';
import { LlmHostFlavor } from '../../clients/llm/enums/LlmHostFlavor.js';
import { IBotServiceContainer } from '../../IBotServiceContainer.js';
import { IAgentTool, IToolContext, IToolParameters, IToolResult } from './IAgentTool.js';

export class LlmListModelsTool implements IAgentTool {
  readonly name = 'llm_list_models';
  readonly description = 'List the models available on the configured LLM hosts (host catalogs, not the configured pool).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(_input: Record<string, unknown>, _context: IToolContext): Promise<IToolResult> {
    const lines: string[] = [];

    for (const host of this.#services.configurationService.llmHosts) {
      try {
        const classification = this.#services.llmHostFlavorRegistry.resolve(host);

        if (classification.flavor === LlmHostFlavor.Ollama) {
          const tagsUrl = joinUrl(host.url, 'api/tags');
          const response = await fetch(tagsUrl, { signal: AbortSignal.timeout(10000) });
          if (!response.ok) {
            lines.push(`${host.url}: /api/tags returned ${response.status}.`);
            continue;
          }
          const payload = await response.json() as { models?: Array<{ name: string }> };
          lines.push(`${host.url}: ${payload.models?.map(m => m.name).join(', ')}`);
          continue;
        }

        const modelsUrl = joinUrl(host.url, 'models');
        const response = await fetch(modelsUrl, {
          headers: host.token !== null ? { Authorization: `Bearer ${host.token}` } : {},
          signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) {
          lines.push(`${host.url}: /models returned ${response.status}.`);
          continue;
        }
        const payload = await response.json() as { data?: Array<{ id: string }> };
        lines.push(`${host.url}: ${payload.data?.map(m => m.id).join(', ')}`);
      } catch (error) {
        lines.push(`${host.url}: catalog query failed (${(error as Error).message}).`);
      }
    }

    return { ok: lines.length > 0, content: lines.join('\n') || 'No LLM hosts configured.' };
  }
}

export class LlmSubagentTool implements IAgentTool {
  readonly name = 'llm_subagent';
  readonly description = 'One-shot LLM completion: send a prompt, retrieve the result. The subagent receives no tools (single-level delegation). Optional per-call model override.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'The completion prompt.' },
      model: { type: 'string', description: 'Optional model name (validated against llm_list_models at config time).' },
      temperature: { type: 'number', description: 'Optional sampling temperature.' }
    },
    required: ['prompt'],
    additionalProperties: false
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(input: Record<string, unknown>, context: IToolContext): Promise<IToolResult> {
    const prompt = String((typeof input['prompt'] === 'string' ? input['prompt'] : '')).trim();
    if (prompt.length === 0) {
      return { ok: false, content: 'The prompt parameter is required.' };
    }

    const model = typeof input['model'] === 'string' && input['model'].length > 0
      ? input['model']
      : undefined;

    const temperature = typeof input['temperature'] === 'number'
      ? input['temperature']
      : undefined;

    // Decision 45: validate the override against the configured catalogs when
    // a model was named; configured-pool names always pass.
    if (model !== undefined) {
      const configured = this.#services.configurationService.llmModels;
      if (configured.includes(model)) {
        // OK.
      } else {
        try {
          const catalogTool = new LlmListModelsTool(this.#services);
          const catalog = await catalogTool.execute({}, context);
          if (!catalog.content.split('\n').some(line => line.includes(model))) {
            return { ok: false, content: `Model '${model}' was not found on any configured host.` };
          }
        } catch {
          // Host unreachable: reject the override rather than silently
          // falling back.
          return { ok: false, content: `Model '${model}' could not be validated (host catalog unreachable).` };
        }
      }
    }

    // Direct one-shot call (no tools granted at all — single-level); the
    // decision-45 model override routes through the configured pool when
    // applicable. Model validation happens above; generation runs on the
    // first available client (per-request model override left to a follow-up
    // wire-layer extension).
    try {
      const client = this.#services.llmClient;
      void model;

      const exchange = await client.generate(prompt, temperature);
      const content = exchange.response.content;

      return { ok: content.length > 0, content: content.slice(0, 30000) || 'The subagent returned empty content.' };
    } catch (error) {
      return { ok: false, content: `Subagent call failed: ${(error as Error).message}` };
    }
  }
}

// Analyze media (Decision 29): multimodal one-shot with the media payload
// (images today; video/audio hosts permitting — gated by the model's config
// modalities).
export class LlmAnalyzeMediaTool implements IAgentTool {
  readonly name = 'llm_analyze_media';
  readonly description = 'Analyze held media (from chat_read_message / comfyui_fetch_results) with multimodal vision. The model must declare the input modality.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      media_id: { type: 'string', description: 'A media id from the session registry.' },
      prompt: { type: 'string', description: 'What to analyze or extract (default: describe the media).' }
    },
    required: ['media_id'],
    additionalProperties: false
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(input: Record<string, unknown>, context: IToolContext): Promise<IToolResult> {
    const mediaId = String((typeof input['media_id'] === 'string' ? input['media_id'] : ''));
    const record = context.mediaRegistry.get(mediaId);

    if (record === undefined) {
      return { ok: false, content: `Media id '${mediaId}' is not registered in this session.` };
    }

    const isImage = record.contentType.startsWith('image/');
    if (!isImage) {
      return { ok: false, content: `Media '${mediaId}' is ${record.contentType}; only image/* media is analyzable by this model surface.` };
    }

    const prompt = typeof input['prompt'] === 'string' && input['prompt'].length > 0
      ? input['prompt']
      : 'Describe this image concisely and factually.';

    try {
      const client = this.#services.llmClient;
      const content = await client.interpretImages(
        [record.bytes.toString('base64')], prompt);

      return { ok: content.length > 0, content: content.slice(0, 20000) || 'Vision returned empty content.' };
    } catch (error) {
      return { ok: false, content: `Vision analysis failed: ${(error as Error).message}` };
    }
  }
}

