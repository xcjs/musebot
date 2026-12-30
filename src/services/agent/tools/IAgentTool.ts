// Shared tool contracts for agent mode (Decision 55: capability-shaped,
// gated by probed features; Decision 9: no process calls, no arbitrary file RW).

import type { IAgentContextStatus } from '../AgentContextBudget.js';
import type { IContextCompactionResult } from '../AgentContextCompaction.js';
import { resolveContentType } from './MediaContentType.js';

// JSON-schema fragment describing one tool parameter.
export interface IToolParameterProperty {
  type: string;
  description?: string;
  enum?: string[];
  items?: unknown;
  properties?: Record<string, IToolParameterProperty>;
  required?: string[];
  additionalProperties?: boolean;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

export interface IToolParameters {
  type: 'object';
  properties: Record<string, IToolParameterProperty>;
  required: string[];
  additionalProperties?: boolean;
}

// Optional variation mutators on the workflow execution tool (Decision 23).
export type ExecutionMutator =
  'retry' | 'randomize_prompt' | 'expand_prompt' | 'adjust_guidance';

// Web-search pagination vocabulary (Decision 64): page number or opaque cursor.
export interface ISearchPagination {
  page?: number;
  cursor?: string;
}

// A single ranked result from a parsed web-search provider.
export interface ISearchResult {
  provider: string;
  title: string;
  url: string;
  snippet: string;
}

// Memory metadata attached to media the agent holds in memory.
export interface IMediaRecord {
  id: string;
  filename: string;
  contentType: string;
  bytes: Buffer;
  sourceTool: string;
  sourceDetail: Record<string, unknown>;
  // Model- or tool-authored description of what the record contains.
  description?: string;
  // null = delivery not attempted (or not applicable); set true only when a
  // chat_reply send actually attached the record.
  delivered?: boolean | null;
  // Who asked for this media, stamped at registration; null when no
  // requester identity applies.
  requestedBy?: { userId: string; username: string } | null;
  // Conversation (thread or inline channel) that registered this record.
  // The media store itself is workspace-scoped and shared, but per-turn
  // delivery reminders only consider records created in the active
  // conversation.
  conversationId?: string;
  // Store lifecycle metadata (Decision 112); set by the channel media store.
  createdAt?: string;
  lastAccessedAt?: string;
  // Coarse content class derived from contentType (text, image, audio, ...).
  kind?: string;
}

// Per-channel handle on the persistent in-memory media store (Decisions 107,
// 112). Present in production contexts; tests may still drive a bare Map.
export interface IAgentMediaStoreHandle {
  readonly map: Map<string, IMediaRecord>;
  allocateId(): string;
  register(record: IMediaRecord): string | null;
  registerBatch(
    records: Array<Omit<IMediaRecord, 'id'>>
  ): { records: IMediaRecord[] } | { error: string };
  touch(id: string): void;
  isPinned(id: string): boolean;
  pin(id: string, jobId: string): string | null;
  unpinByJob(jobId: string): void;
  release(id: string): { ok: boolean; error?: string };
  releaseAll(): { released: number; freed: number; blocked: string[] };
  cleanupNudge(): string;
  limitsDescription(): string;
}

// The outcome of one tool execution, returned to the model in the tool role.
export interface IToolResult {
  ok: boolean;
  // Text payload surfaced to the model (JSON-serialized structured data).
  content: string;
  // Media records the turn should hold in memory for later binding/attach.
  media?: IMediaRecord[];
  // Optional short user-facing status line for the typing indicator log.
  status?: string;
}

export interface IAgentTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: IToolParameters;
  // Parameter names that receive raw text from the automatic template pass
  // (Decision 108/110/111) instead of having store/scratchpad references expanded.
  readonly rawParameters?: readonly string[];
  // Side-effect-free read tools may execute concurrently with adjacent
  // parallel-safe calls in the same assistant turn (Decision 130).
  readonly parallelSafe?: boolean;
  // Mutating/destructive tools are role-gated when
  // bots[].agent.destructiveToolRoleIds is configured (Decision 130).
  readonly destructive?: boolean;
  // Write tools are role-gated when bots[].agent.writeToolRoleIds is configured.
  readonly write?: boolean;

  // Executes the tool. `context` carries per-call channel/user/provenance data.
  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult>;
}

// A ComfyUI render submitted by the agent during this conversation session.
export interface IAgentJobRecord {
  id: string;
  workflow: string;
  promptId: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  mediaIds: string[];
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

export interface IToolContext {
  services: import('../../IBotServiceContainer.js').IBotServiceContainer;
  channelId: string;
  // Parent channel id when the conversation runs inside a thread; the shared
  // workspace media store is keyed by it. Conversation-scoped state (events,
  // scratchpad, turn lock, job ownership) uses channelId instead.
  workspaceChannelId?: string;
  guildId: string | null;
  userId: string;
  username: string;
  // Message the current agent turn originated from (for replies / reactions).
  originMessageId: string | null;
  // Channel containing the originating message (may differ from the reply
  // thread id when agent mode created a per-response thread).
  originChannelId?: string;
  // Channel media store map (same reference as mediaStore.map when a store
  // handle is present; chat_read_message bindings, web binaries, imported
  // objects, ComfyUI outputs) — keyed by IMediaRecord.id.
  mediaRegistry: Map<string, IMediaRecord>;
  // Persistent per-channel store handle (Decision 107); optional so pure
  // tool tests can construct a bare mediaRegistry map without a store.
  mediaStore?: IAgentMediaStoreHandle;
  // Conversation-scoped scratchpad notes persisted in AgentMediaStore across
  // turns and async job follow-ups for the lifetime of this process.
  scratchpad: Map<string, string>;
  // ComfyUI render jobs submitted during this conversation session.
  comfyUiJobs: IAgentJobRecord[];
  // Job that is currently executing tool calls, if any (for store pinning).
  activeJobId?: string;
  // Media store ids referenced by this tool call's templated arguments;
  // enqueue tools pin them until the submitted job settles (Decision 112).
  referencedMediaIds?: string[];
  // Live agent-loop context inspection/compaction hooks (populated by
  // AgentLoopTask; absent in isolated tool tests).
  getContextStatus?: () => IAgentContextStatus;
  compactContext?: () => IContextCompactionResult;
}

// Per-record ingestion cap (single file; Discord attachment limits).
export const MAX_MEDIA_FILE_BYTES = 24 * 1024 * 1024;

// Combined cap for one agent session's held media (all records).
export const MAX_MEDIA_TOTAL_BYTES = 96 * 1024 * 1024;

// Registers a media record in the session registry under the total-bytes
// budget. Returns null on success or a model-facing rejection message.
// `maxBytes` exists for tests; production ingests use the shared cap.
export function tryRegisterMedia(
  context: IToolContext,
  record: IMediaRecord,
  maxBytes: number = MAX_MEDIA_TOTAL_BYTES
): string | null {
  record.conversationId ??= context.channelId;
  if (context.mediaStore !== undefined) {
    if (!/^\d+$/.test(record.id) || context.mediaStore.map.has(record.id)) {
      record.id = context.mediaStore.allocateId();
    }
    return context.mediaStore.register(record);
  }

  const held = Array.from(context.mediaRegistry.values()).reduce(
    (sum, held) => sum + held.bytes.length,
    0
  );
  const total = held + record.bytes.length;

  if (total > maxBytes) {
    return (
      `The media registry would exceed its ${maxBytes} byte total budget ` +
      `(holding ${held}, adding ${record.bytes.length}). Release records ` +
      'with the media_release tool first.'
    );
  }

  context.mediaRegistry.set(record.id, record);
  return null;
}

// Allocates the next integer media id from the channel store when available,
// otherwise returns the legacy tool-specific fallback id (unit-test maps).
export function allocateMediaId(
  context: IToolContext,
  fallback: string
): string {
  return context.mediaStore !== undefined
    ? context.mediaStore.allocateId()
    : fallback;
}

export function mediaCleanupNudge(context: IToolContext): string {
  return context.mediaStore?.cleanupNudge() ?? '';
}

export function mediaObjectCapBytes(context: IToolContext): number {
  try {
    const cap =
      context.services?.configurationService?.agentMediaStoreMaxObjectBytes;
    if (typeof cap === 'number' && Number.isFinite(cap) && cap >= 0) {
      return cap;
    }
  } catch {
    // Unit-test contexts may omit services entirely.
  }
  return MAX_MEDIA_FILE_BYTES;
}

// Extracts unescaped {{ mediaStore.<id>... }} references from raw tool
// arguments so enqueue tools can pin every referenced store object.
export function collectMediaStoreReferences(value: unknown): string[] {
  const found = new Set<string>();
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      const pattern =
        /(?<!\\)\{\{\s*mediaStore\.(\d+)(?:\.[A-Za-z0-9_]+)?\s*\}\}/g;
      for (
        let match = pattern.exec(node);
        match !== null;
        match = pattern.exec(node)
      ) {
        found.add(match[1]);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item);
      }
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const child of Object.values(node as Record<string, unknown>)) {
        walk(child);
      }
    }
  };
  walk(value);
  return Array.from(found);
}

export function getMediaRecord(
  context: IToolContext,
  id: string
): IMediaRecord | undefined {
  const record = context.mediaRegistry.get(id);
  if (record !== undefined) {
    context.mediaStore?.touch(id);
  }
  return record;
}

export interface IStoreTextMediaOptions {
  text: string;
  filename: string;
  sourceTool: string;
  description: string;
  contentType?: string;
  sourceDetail?: Record<string, unknown>;
}

export type StoreTextMediaResult =
  { record: IMediaRecord; reference: string } | { error: string };

let fallbackTextMediaCounter = 0;

// Stores UTF-8 text as a channel-store media record and returns its reference.
// Used by tools whose outputs can be large enough to pass by reference instead
// of inline in the conversation (Decision 116).
export function storeTextMedia(
  context: IToolContext,
  options: IStoreTextMediaOptions
): StoreTextMediaResult {
  const bytes = Buffer.from(options.text, 'utf8');
  const cap = mediaObjectCapBytes(context);
  if (bytes.length > cap) {
    return {
      error: `The stored object is ${bytes.length} bytes, over the ${cap} byte cap.`,
    };
  }

  const contentType = resolveContentType(
    options.contentType ?? '',
    options.filename
  );
  const id = allocateMediaId(
    context,
    `${options.sourceTool}-${Date.now()}-${fallbackTextMediaCounter++}`
  );
  const record: IMediaRecord = {
    id,
    filename: options.filename,
    contentType,
    bytes,
    sourceTool: options.sourceTool,
    sourceDetail: {
      ...(options.sourceDetail ?? {}),
      characters: options.text.length,
    },
    description: options.description,
    requestedBy: { userId: context.userId, username: context.username },
  };

  const registryError = tryRegisterMedia(context, record);
  if (registryError !== null) {
    return { error: registryError };
  }

  return { record, reference: `{{ mediaStore.${record.id}.text }}` };
}

export function formatStoredTextMediaResult(
  stored: { record: IMediaRecord; reference: string },
  context: IToolContext,
  note: string
): IToolResult {
  const lines = [
    `media id: ${stored.record.id}`,
    `reference: ${stored.reference}`,
    `filename: ${stored.record.filename}`,
    `contentType: ${stored.record.contentType}`,
    `size: ${stored.record.bytes.length} bytes (${note})`,
  ];
  const nudge = mediaCleanupNudge(context);
  if (nudge.length > 0) {
    lines.push(nudge);
  }
  return { ok: true, media: [stored.record], content: lines.join('\n') };
}

export interface ITruncatedTextResultOptions {
  inlineLimit: number;
  filename: string;
  sourceTool: string;
  description: string;
  contentType?: string;
  sourceDetail?: Record<string, unknown>;
}

// Returns text inline up to `inlineLimit`; larger outputs are stored in full in
// the channel media store and the model gets a reference plus the leading excerpt.
export function truncateTextWithMediaStore(
  context: IToolContext,
  text: string,
  options: ITruncatedTextResultOptions
): IToolResult {
  if (text.length <= options.inlineLimit) {
    return { ok: true, content: text };
  }

  const stored = storeTextMedia(context, {
    text,
    filename: options.filename,
    contentType: options.contentType,
    sourceTool: options.sourceTool,
    description: options.description,
    sourceDetail: options.sourceDetail,
  });
  if ('error' in stored) {
    return {
      ok: false,
      content: `The full result is ${text.length} characters and could not be stored in the media store: ${stored.error}`,
    };
  }

  const header = formatStoredTextMediaResult(
    stored,
    context,
    `full output was ${text.length} characters, over the ${options.inlineLimit} character inline limit; below is the first ${options.inlineLimit} characters. Use ${stored.reference} or another mediaStore accessor for the complete result`
  );
  return {
    ok: true,
    media: header.media,
    content: `${header.content}\n\n${text.slice(0, options.inlineLimit)}`,
  };
}
