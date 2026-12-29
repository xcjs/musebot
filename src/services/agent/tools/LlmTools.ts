// LLM API tools (Decisions 24, 25, 29, 45): llm_list_models, llm_subagent
// (one-shot completion; no tools granted), and llm_analyze_media (the
// multimodal one-shot with the media payload — images, wav/mp3 audio, and
// video per the 2026-12-06 multimodal spec).

import { joinUrl } from '../../../utilities/url-utilities.js';
import { LlmHostFlavor } from '../../clients/llm/enums/LlmHostFlavor.js';
import { LlmModality } from '../../clients/llm/enums/LlmModality.js';
import type { ILlmClient } from '../../clients/llm/ILlmClient.js';
import type { ILlmMediaSegment } from '../../clients/llm/models/ILlmMediaSegment.js';
import { IBotServiceContainer } from '../../IBotServiceContainer.js';
import {
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
} from './IAgentTool.js';
import { resolveContentType } from './MediaContentType.js';

export class LlmListModelsTool implements IAgentTool {
  readonly name = 'llm_list_models';
  readonly parallelSafe = true;
  readonly description =
    'List the models available on the configured LLM hosts (host catalogs, not the configured pool).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    _input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const lines: string[] = [];

    for (const host of this.#services.configurationService.llmHosts) {
      try {
        const classification =
          this.#services.llmHostFlavorRegistry.resolve(host);

        if (classification.flavor === LlmHostFlavor.Ollama) {
          const tagsUrl = joinUrl(host.url, 'api/tags');
          const response = await fetch(tagsUrl, {
            signal: AbortSignal.timeout(10000),
          });
          if (!response.ok) {
            lines.push(`${host.url}: /api/tags returned ${response.status}.`);
            continue;
          }
          const payload = (await response.json()) as {
            models?: Array<{ name: string }>;
          };
          lines.push(
            `${host.url}: ${payload.models?.map((m) => m.name).join(', ')}`
          );
          continue;
        }

        const modelsUrl = joinUrl(host.url, 'models');
        const response = await fetch(modelsUrl, {
          headers:
            host.token !== null
              ? { Authorization: `Bearer ${host.token}` }
              : {},
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) {
          lines.push(`${host.url}: /models returned ${response.status}.`);
          continue;
        }
        const payload = (await response.json()) as {
          data?: Array<{ id: string }>;
        };
        lines.push(`${host.url}: ${payload.data?.map((m) => m.id).join(', ')}`);
      } catch (error) {
        lines.push(
          `${host.url}: catalog query failed (${(error as Error).message}).`
        );
      }
    }

    return {
      ok: lines.length > 0,
      content: lines.join('\n') || 'No LLM hosts configured.',
    };
  }
}

export class LlmSubagentTool implements IAgentTool {
  readonly name = 'llm_subagent';
  readonly description =
    'One-shot LLM completion: send a prompt, retrieve the result. The subagent receives no tools (single-level delegation). Optional per-call model override.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'The completion prompt.' },
      model: {
        type: 'string',
        description:
          'Optional model name (validated against llm_list_models at config time).',
      },
      temperature: {
        type: 'number',
        description: 'Optional sampling temperature.',
      },
    },
    required: ['prompt'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const prompt = String(
      typeof input['prompt'] === 'string' ? input['prompt'] : ''
    ).trim();
    if (prompt.length === 0) {
      return { ok: false, content: 'The prompt parameter is required.' };
    }

    const model =
      typeof input['model'] === 'string' && input['model'].length > 0
        ? input['model']
        : undefined;

    const temperature =
      typeof input['temperature'] === 'number'
        ? input['temperature']
        : undefined;

    // Decision 45: validated by the shared helper below; configured-pool
    // names always pass, other names must appear on a host catalog.
    if (model !== undefined) {
      const validationError = await validateModelOverride(
        this.#services,
        model,
        context
      );
      if (validationError !== null) {
        return { ok: false, content: validationError };
      }
    }

    // Single-level delegation (no tools granted); the validated override
    // rides the options bag to the wire (spec D1); an absent override
    // keeps the original pool-model body.
    try {
      const client = this.#services.llmClient;

      const exchange = await client.generate(prompt, temperature, { model });
      const content = exchange.response.content;

      return {
        ok: content.length > 0,
        content:
          content.slice(0, 30000) || 'The subagent returned empty content.',
      };
    } catch (error) {
      return {
        ok: false,
        content: `Subagent call failed: ${(error as Error).message}`,
      };
    }
  }
}

// Decision 45 model-override validation, shared by the LLM tools:
// configured-pool names always pass; any other name must appear on at least
// one host catalog. Returns null when the override is acceptable, otherwise
// the exact model-facing error.
async function validateModelOverride(
  services: IBotServiceContainer,
  model: string,
  context: IToolContext
): Promise<string | null> {
  const configured = services.configurationService.llmModels;
  if (configured.includes(model)) {
    return null;
  }

  try {
    const catalogTool = new LlmListModelsTool(services);
    const catalog = await catalogTool.execute({}, context);
    if (!catalog.content.split('\n').some((line) => line.includes(model))) {
      return `Model '${model}' was not found on any configured host.`;
    }
  } catch {
    // Host unreachable: reject the override rather than silently falling back.
    return `Model '${model}' could not be validated (host catalog unreachable).`;
  }

  return null;
}

// Analyze media (Decision 29; upgraded by the 2026-12-06 multimodal spec):
// a multimodal one-shot over one or more held registry records — images,
// wav/mp3 audio, and video — with an optional per-call model override. All
// accepted records ride a single interpretMedia call so the model receives
// them together.
export class LlmAnalyzeMediaTool implements IAgentTool {
  readonly name = 'llm_analyze_media';
  readonly parallelSafe = true;
  readonly description =
    'Analyze held media records (images, wav/mp3 audio, video) together in one multimodal request. The model must accept each input modality.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      media_ids: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 8,
        description: 'Up to 8 media ids from the session registry.',
      },
      media_id: {
        type: 'string',
        description: 'Legacy single-record variant of media_ids.',
      },
      prompt: {
        type: 'string',
        description:
          'What to analyze or compare (default: describe each record factually).',
      },
      model: {
        type: 'string',
        description:
          'Optional per-call model override (validated against the configured pool and host catalogs).',
      },
    },
    required: [],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    // Parameter shape: media_ids (1-8) or the legacy media_id, whichever
    // arrived; runtime checks stand in for the schema (which cannot express
    // "either").
    const rawIds = Array.isArray(input['media_ids']) ? input['media_ids'] : [];
    const ids = rawIds.filter(
      (entry): entry is string => typeof entry === 'string' && entry.length > 0
    );
    const legacyId =
      typeof input['media_id'] === 'string' && input['media_id'].length > 0
        ? input['media_id']
        : undefined;
    if (ids.length === 0 && legacyId !== undefined) {
      ids.push(legacyId);
    }

    if (ids.length > 8) {
      return {
        ok: false,
        content: `At most 8 media ids; received ${ids.length}.`,
      };
    }
    if (ids.length === 0) {
      return {
        ok: false,
        content: 'Provide media_ids (1-8) or legacy media_id.',
      };
    }

    const model =
      typeof input['model'] === 'string' && input['model'].length > 0
        ? input['model']
        : undefined;
    const prompt =
      typeof input['prompt'] === 'string' && input['prompt'].length > 0
        ? input['prompt']
        : 'Describe each media record concisely and factually, then compare them. Plain text.';

    try {
      // The override is validated before any registry work so an invalid
      // model short-circuits cheaply.
      if (model !== undefined) {
        const validationError = await validateModelOverride(
          this.#services,
          model,
          context
        );
        if (validationError !== null) {
          return { ok: false, content: validationError };
        }
      }

      const segments: ILlmMediaSegment[] = [];
      for (const id of ids) {
        const record = context.mediaRegistry.get(id);
        if (record === undefined) {
          return {
            ok: false,
            content: `Media id '${id}' is not registered in this session.`,
          };
        }

        const contentType = resolveContentType(
          record.contentType,
          record.filename
        );
        const payload = record.bytes.toString('base64');
        if (contentType.startsWith('image/')) {
          segments.push({ kind: 'image', data: payload });
        } else if (
          contentType === 'audio/wav' ||
          contentType === 'audio/x-wav' ||
          contentType === 'audio/vnd.wave'
        ) {
          segments.push({ kind: 'audio-wav', data: payload });
        } else if (
          contentType === 'audio/mpeg' ||
          contentType === 'audio/mp3'
        ) {
          segments.push({ kind: 'audio-mp3', data: payload });
        } else if (contentType.startsWith('video/')) {
          segments.push({
            kind: 'video',
            data: payload,
            mediaType: contentType,
          });
        } else {
          return {
            ok: false,
            content: `Media '${id}' (${contentType}, ${record.filename}) does not map to a model input segment; regenerate or convert it.`,
          };
        }
      }

      const client = this.#services.llmClient;
      const modelName = model ?? client.model;

      // One gate prompt per distinct modality, resolved once for the whole
      // request (an undeclared model is judged by the live capability path).
      const modalities: LlmModality[] = [];
      for (const segment of segments) {
        const modality =
          segment.kind === 'image'
            ? LlmModality.Image
            : segment.kind === 'video'
              ? LlmModality.Video
              : LlmModality.Audio;
        if (!modalities.includes(modality)) {
          modalities.push(modality);
        }
      }
      for (const modality of modalities) {
        const rejection = await this.#rejectWithoutModality(
          client,
          modelName,
          modality
        );
        if (rejection !== null) {
          return { ok: false, content: rejection };
        }
      }

      const content = await client.interpretMedia(
        segments,
        prompt,
        model !== undefined ? { model } : undefined
      );
      return {
        ok: content.length > 0,
        content:
          content.slice(0, 20000) || 'Media analysis returned empty content.',
      };
    } catch (error) {
      return {
        ok: false,
        content: `Media analysis failed: ${(error as Error).message}`,
      };
    }
  }

  // Config-first: a declared model's own config decides outright (mirroring
  // LlmClient.hasInputModality's config-wins); undeclared models go through
  // the live capability path.
  async #rejectWithoutModality(
    client: ILlmClient,
    modelName: string,
    modality: LlmModality
  ): Promise<string | null> {
    const declared = this.#services.configurationService.llmModelConfigs.find(
      (config) => config.name === modelName
    );
    const accepts =
      declared !== undefined
        ? declared.inputModalities.includes(modality)
        : await client.hasInputModality(modelName, modality);
    if (accepts) {
      return null;
    }
    const capable = await this.#capableModels(client, modality);
    return (
      `Model '${modelName}' does not accept ${modality} input. ` +
      `Models declaring ${modality} input: ${capable.join(', ') || 'none configured'}.`
    );
  }

  // Names every model accepting the modality: configuration first; a live
  // probe across the pool only when configuration declares nothing.
  async #capableModels(
    client: ILlmClient,
    modality: LlmModality
  ): Promise<string[]> {
    const capable = this.#services.configurationService.llmModelConfigs
      .filter((config) => config.inputModalities.includes(modality))
      .map((config) => config.name);
    if (capable.length > 0) {
      return capable;
    }
    const probed: string[] = [];
    for (const name of this.#services.configurationService.llmModels) {
      try {
        if (await client.hasInputModality(name, modality)) {
          probed.push(name);
        }
      } catch {
        // Unreachable host: skip that name.
      }
    }
    return probed;
  }
}
