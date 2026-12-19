// Shared tool contracts for agent mode (Decision 55: capability-shaped,
// gated by probed features; Decision 9: no process calls, no arbitrary file RW).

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
  | 'retry'
  | 'randomize_prompt'
  | 'expand_prompt'
  | 'adjust_guidance';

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

  // Executes the tool. `context` carries per-call channel/user/provenance data.
  execute(input: Record<string, unknown>, context: IToolContext): Promise<IToolResult>;
}

// A ComfyUI render submitted by the agent during this conversation session.
export interface IAgentJobRecord {
  id: string;
  workflow: string;
  promptId: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed';
  mediaIds: string[];
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

export interface IToolContext {
  services: import('../../IBotServiceContainer.js').IBotServiceContainer;
  channelId: string;
  guildId: string | null;
  userId: string;
  username: string;
  // Message the current agent turn originated from (for replies / reactions).
  originMessageId: string | null;
  // Media registry for this agent session (chat_read_message bindings,
  // comfyui_fetch_results outputs) — keyed by IMediaRecord.id.
  mediaRegistry: Map<string, IMediaRecord>;
  // Per-turn scratchpad notes (cleared when the conversation task ends).
  scratchpad: Map<string, string>;
  // ComfyUI render jobs submitted during this conversation session.
  comfyUiJobs: IAgentJobRecord[];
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
  const held = Array.from(context.mediaRegistry.values())
    .reduce((sum, held) => sum + held.bytes.length, 0);
  const total = held + record.bytes.length;

  if (total > maxBytes) {
    return `The media registry would exceed its ${maxBytes} byte total budget `
      + `(holding ${held}, adding ${record.bytes.length}). Release records `
      + 'with the media_release tool first.';
  }

  context.mediaRegistry.set(record.id, record);
  return null;
}
