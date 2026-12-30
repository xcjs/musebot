// Agent scratchpad tools: conversation-scoped in-memory notes (keyed to the
// thread or inline channel) the model can use to keep track of plans,
// intermediate results, and multi-step bookkeeping.
// The pad lives in AgentMediaStore for the process lifetime so async job
// follow-up turns see notes from the originating turn.
// `scratchpad_*` is the family prefix — add future note utilities alongside
// these.

import {
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
} from './IAgentTool.js';

export const MAX_SCRATCHPAD_ENTRIES = 20;
export const MAX_SCRATCHPAD_VALUE_CHARS = 4096;
export const MAX_SCRATCHPAD_TOTAL_CHARS = 8192;

const SCRATCHPAD_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;

interface IScratchpadLimits {
  maxValueChars: number;
  maxEntries: number;
  maxTotalChars: number;
}

function scratchpadLimits(context: IToolContext): IScratchpadLimits {
  try {
    const config = (
      context.services as {
        configurationService?: import('../../environment-settings/IConfigurationService.js').IConfigurationService;
      } | null
    )?.configurationService;
    return {
      maxValueChars:
        config?.agentScratchpadMaxValueChars ?? MAX_SCRATCHPAD_VALUE_CHARS,
      maxEntries: config?.agentScratchpadMaxEntries ?? MAX_SCRATCHPAD_ENTRIES,
      maxTotalChars:
        config?.agentScratchpadMaxTotalChars ?? MAX_SCRATCHPAD_TOTAL_CHARS,
    };
  } catch {
    return {
      maxValueChars: MAX_SCRATCHPAD_VALUE_CHARS,
      maxEntries: MAX_SCRATCHPAD_ENTRIES,
      maxTotalChars: MAX_SCRATCHPAD_TOTAL_CHARS,
    };
  }
}

function validateKey(raw: unknown): { key: string } | { error: string } {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!SCRATCHPAD_KEY_PATTERN.test(key)) {
    return {
      error:
        'The key must be 1-40 characters using letters, digits, hyphens, or underscores, starting with a letter or digit.',
    };
  }
  return { key };
}

function scratchpadTotalChars(pad: Map<string, string>): number {
  let total = 0;
  for (const value of pad.values()) {
    total += value.length;
  }
  return total;
}

function scratchpadCleanupNudge(
  pad: Map<string, string>,
  limits: IScratchpadLimits
): string {
  if (pad.size === 0) {
    return '';
  }
  const total = scratchpadTotalChars(pad);
  const oldestKey: string = Array.from(pad.keys())[0] ?? '';
  let largestKey = '';
  let largestLength = -1;
  for (const [key, value] of pad.entries()) {
    if (value.length > largestLength) {
      largestKey = key;
      largestLength = value.length;
    }
  }
  const candidates: string[] = Array.from(
    new Set([largestKey, oldestKey].filter((key: string) => key.length > 0))
  );
  const candidateText =
    candidates.length > 0 ? ` Largest/oldest: ${candidates.join(', ')}.` : '';
  return `\nCleanup check: ${pad.size}/${limits.maxEntries} notes, ${total}/${limits.maxTotalChars} chars.${candidateText} Use scratchpad_clear to remove notes you no longer need.`;
}

export class ScratchpadWriteTool implements IAgentTool {
  readonly name = 'scratchpad_write';
  readonly description =
    "Write or replace a note in this conversation thread's scratchpad (in-memory notes shared across turns and async job follow-ups until the process restarts).";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      key: {
        type: 'string',
        description:
          'Note key (1-40 chars: letters, digits, hyphens, underscores).',
      },
      value: { type: 'string', description: 'Note contents.' },
    },
    required: ['key', 'value'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const keyResult = validateKey(input['key']);
    if ('error' in keyResult) {
      return Promise.resolve({ ok: false, content: keyResult.error });
    }
    const { key } = keyResult;

    const limits = scratchpadLimits(context);
    const value = typeof input['value'] === 'string' ? input['value'] : '';
    if (value.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'The value parameter is required.',
      });
    }
    if (value.length > limits.maxValueChars) {
      return Promise.resolve({
        ok: false,
        content: `The value is too long (max ${limits.maxValueChars} characters).`,
      });
    }

    const pad = context.scratchpad;
    if (!pad.has(key) && pad.size >= limits.maxEntries) {
      return Promise.resolve({
        ok: false,
        content: `The scratchpad already holds ${limits.maxEntries} notes; clear or overwrite one first.`,
      });
    }

    const existingChars = pad.get(key)?.length ?? 0;
    if (
      scratchpadTotalChars(pad) - existingChars + value.length >
      limits.maxTotalChars
    ) {
      return Promise.resolve({
        ok: false,
        content: `The scratchpad would exceed its ${limits.maxTotalChars} character total; clear or shorten notes first.`,
      });
    }

    pad.set(key, value);
    return Promise.resolve({
      ok: true,
      content: `Wrote scratchpad note '${key}' (${value.length} chars).${scratchpadCleanupNudge(pad, limits)}`,
    });
  }
}

export class ScratchpadReadTool implements IAgentTool {
  readonly name = 'scratchpad_read';
  readonly parallelSafe = true;
  readonly description =
    "Read a note from this conversation thread's scratchpad by key, or list all notes when key is omitted.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      key: { type: 'string', description: 'Note key; omit to list all notes.' },
    },
    required: [],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const pad = context.scratchpad;
    const limits = scratchpadLimits(context);

    if (input['key'] !== undefined) {
      const keyResult = validateKey(input['key']);
      if ('error' in keyResult) {
        return Promise.resolve({ ok: false, content: keyResult.error });
      }
      const value = pad.get(keyResult.key);
      if (value === undefined) {
        return Promise.resolve({
          ok: false,
          content: `No scratchpad note named '${keyResult.key}'.`,
        });
      }
      return Promise.resolve({ ok: true, content: value });
    }

    if (pad.size === 0) {
      return Promise.resolve({ ok: true, content: 'The scratchpad is empty.' });
    }

    const lines = Array.from(pad.entries()).map(
      ([key, value]) => `${key}: ${value}`
    );
    return Promise.resolve({
      ok: true,
      content: `${lines.join('\n')}${scratchpadCleanupNudge(pad, limits)}`,
    });
  }
}

export class ScratchpadClearTool implements IAgentTool {
  readonly name = 'scratchpad_clear';
  readonly destructive = true;
  readonly description =
    'Clear one scratchpad note by key, or clear the entire scratchpad when key is omitted.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      key: {
        type: 'string',
        description: 'Note key to remove; omit to clear all notes.',
      },
    },
    required: [],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const pad = context.scratchpad;

    if (input['key'] !== undefined) {
      const keyResult = validateKey(input['key']);
      if ('error' in keyResult) {
        return Promise.resolve({ ok: false, content: keyResult.error });
      }
      if (!pad.delete(keyResult.key)) {
        return Promise.resolve({
          ok: false,
          content: `No scratchpad note named '${keyResult.key}'.`,
        });
      }
      return Promise.resolve({
        ok: true,
        content: `Cleared scratchpad note '${keyResult.key}'.`,
      });
    }

    const count = pad.size;
    pad.clear();
    return Promise.resolve({
      ok: true,
      content: `Cleared scratchpad (${count} note(s)).`,
    });
  }
}
