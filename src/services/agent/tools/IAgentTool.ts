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
}
