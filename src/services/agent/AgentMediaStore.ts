// Persistent in-memory media store and conversation state (Decisions 107, 112).
// Media bytes live in workspace-scoped stores keyed to the parent channel, so
// threads and users in that channel can remix each other's media. Job-event
// inboxes, dead letters, scratchpads, and turn locks are conversation-scoped:
// keyed to the thread channel id (or the plain channel id for inline turns).

import { IConfigurationService } from '../environment-settings/IConfigurationService.js';
import { ILogger } from '../ILogger.js';
import { IAgentMediaStoreHandle, IMediaRecord } from './tools/IAgentTool.js';
import { resolveMediaKind } from './tools/MediaContentType.js';

export interface IAgentStoreJobEvent {
  id: string;
  jobId: string;
  kind: string;
  label?: string;
  status: string;
  resultStoreIds: string[];
  error?: string;
  cleanupHint?: string;
  originMessageId?: string | null;
  originChannelId?: string | null;
  originThreadId?: string | null;
  requester?: {
    botId: string;
    channelId: string;
    userId?: string;
    username?: string;
  } | null;
  createdAt: string;
  deliveryAttempts?: number;
  lastAttemptAt?: string;
  deadLetteredAt?: string;
  deadLetterReason?: string;
}

interface IWorkspaceMediaState {
  readonly channelId: string;
  readonly map: Map<string, IMediaRecord>;
  readonly pins: Map<string, Set<string>>;
  nextId: number;
  handle: ChannelMediaStoreHandle | null;
}

interface IConversationState {
  readonly conversationId: string;
  readonly events: IAgentStoreJobEvent[];
  readonly deadLetters: IAgentStoreJobEvent[];
  readonly scratchpad: Map<string, string>;
}

export class AgentMediaStore {
  readonly #config: IConfigurationService;
  readonly #logger: ILogger | null;
  readonly #workspaces = new Map<string, IWorkspaceMediaState>();
  readonly #conversations = new Map<string, IConversationState>();
  readonly #conversationLocks = new Map<string, Promise<void>>();
  #eventCounter = 1;

  constructor(config: IConfigurationService, logger?: ILogger) {
    this.#config = config;
    this.#logger = logger ?? null;
  }

  // Media-store handles are workspace-scoped (parent channel id).
  getChannelHandle(channelId: string): IAgentMediaStoreHandle {
    return (
      this.#workspaceState(channelId).handle ?? this.#makeHandle(channelId)
    );
  }

  getChannelMap(channelId: string): Map<string, IMediaRecord> {
    return this.#workspaceState(channelId).map;
  }

  // Conversation-scoped scratchpad notes, shared across turns and job
  // follow-ups for the process lifetime (Decision 130).
  getConversationScratchpad(conversationId: string): Map<string, string> {
    return this.#conversationState(conversationId).scratchpad;
  }

  appendJobEvent(
    conversationId: string,
    event: Omit<IAgentStoreJobEvent, 'id' | 'createdAt'>
  ): IAgentStoreJobEvent {
    const state = this.#conversationState(conversationId);
    const record: IAgentStoreJobEvent = {
      ...event,
      id: `event-${this.#eventCounter++}`,
      createdAt: new Date().toISOString(),
    };

    state.events.push(record);

    return record;
  }

  drainJobEvents(conversationId: string): IAgentStoreJobEvent[] {
    const state = this.#conversationState(conversationId);
    const drained = state.events.slice();
    state.events.length = 0;
    return drained;
  }

  peekJobEvents(conversationId: string): IAgentStoreJobEvent[] {
    return this.#conversationState(conversationId).events.slice();
  }

  async runExclusive<T>(
    conversationId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const previous =
      this.#conversationLocks.get(conversationId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve): void => {
      release = resolve;
    });
    const chained = previous.then(
      () => gate,
      () => gate
    );
    this.#conversationLocks.set(conversationId, chained);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (this.#conversationLocks.get(conversationId) === chained) {
        this.#conversationLocks.delete(conversationId);
      }
    }
  }

  recordJobEventFailure(
    conversationId: string,
    eventIds: readonly string[],
    maxAttempts: number
  ): { retrying: IAgentStoreJobEvent[]; deadLettered: IAgentStoreJobEvent[] } {
    const state = this.#conversationState(conversationId);
    const ids = new Set(eventIds);
    const now = new Date().toISOString();
    const retrying: IAgentStoreJobEvent[] = [];
    const deadLettered: IAgentStoreJobEvent[] = [];
    for (const event of state.events) {
      if (!ids.has(event.id)) {
        continue;
      }
      event.deliveryAttempts = (event.deliveryAttempts ?? 0) + 1;
      event.lastAttemptAt = now;
      if (maxAttempts > 0 && event.deliveryAttempts >= maxAttempts) {
        event.deadLetteredAt = now;
        event.deadLetterReason = `Event delivery failed after ${event.deliveryAttempts} attempt(s).`;
        state.deadLetters.push(event);
        deadLettered.push(event);
      } else {
        retrying.push(event);
      }
    }
    if (deadLettered.length > 0) {
      const deadIds = new Set(deadLettered.map((event) => event.id));
      for (let index = state.events.length - 1; index >= 0; index--) {
        const event = state.events[index];
        if (event !== undefined && deadIds.has(event.id)) {
          state.events.splice(index, 1);
        }
      }
    }
    return { retrying, deadLettered };
  }

  getDeadLetterJobEvents(conversationId: string): IAgentStoreJobEvent[] {
    return this.#conversationState(conversationId).deadLetters.slice();
  }

  ackJobEvents(conversationId: string, eventIds: readonly string[]): void {
    if (eventIds.length === 0) {
      return;
    }
    const acknowledged = new Set(eventIds);
    const state = this.#conversationState(conversationId);
    for (let index = state.events.length - 1; index >= 0; index--) {
      const event = state.events[index];
      if (event !== undefined && acknowledged.has(event.id)) {
        state.events.splice(index, 1);
      }
    }
  }

  // Evicts entries untouched beyond agent.mediaStore.idleTtlMinutes (0
  // disables idle eviction). Pinned entries are never evicted.
  evictIdle(now: number = Date.now()): number {
    const ttlMinutes = this.#config.agentMediaStoreIdleTtlMinutes;
    if (ttlMinutes <= 0) {
      return 0;
    }

    const cutoff = now - ttlMinutes * 60_000;
    let evicted = 0;

    for (const state of this.#workspaces.values()) {
      for (const [id, record] of Array.from(state.map.entries())) {
        if (this.#isPinnedState(state, id)) {
          continue;
        }
        const accessed = Date.parse(
          record.lastAccessedAt ?? record.createdAt ?? ''
        );
        if (Number.isFinite(accessed) && accessed < cutoff) {
          state.map.delete(id);
          evicted++;
        }
      }
    }

    return evicted;
  }

  get totalBytes(): number {
    let total = 0;
    for (const state of this.#workspaces.values()) {
      for (const record of state.map.values()) {
        total += record.bytes.length;
      }
    }
    return total;
  }

  #workspaceState(channelId: string): IWorkspaceMediaState {
    const existing = this.#workspaces.get(channelId);
    if (existing !== undefined) {
      return existing;
    }

    const state: IWorkspaceMediaState = {
      channelId,
      map: new Map<string, IMediaRecord>(),
      pins: new Map<string, Set<string>>(),
      nextId: 1,
      handle: null,
    };
    this.#workspaces.set(channelId, state);
    return state;
  }

  #conversationState(conversationId: string): IConversationState {
    const existing = this.#conversations.get(conversationId);
    if (existing !== undefined) {
      return existing;
    }

    const state: IConversationState = {
      conversationId,
      events: [],
      deadLetters: [],
      scratchpad: new Map<string, string>(),
    };
    this.#conversations.set(conversationId, state);
    return state;
  }

  #makeHandle(channelId: string): ChannelMediaStoreHandle {
    const state = this.#workspaceState(channelId);
    const handle = new ChannelMediaStoreHandle(
      this,
      state,
      this.#config,
      this.#logger
    );
    state.handle = handle;
    return handle;
  }

  // Evicts least-recently-used unpinned entries across workspaces until
  // `neededBytes` fits under the bot total cap or nothing more is evictable.
  evictLruFor(neededBytes: number): void {
    const maxTotal = this.#config.agentMediaStoreMaxTotalBytes;
    let total = this.totalBytes;
    if (total + neededBytes <= maxTotal) {
      return;
    }

    const candidates: Array<{
      state: IWorkspaceMediaState;
      record: IMediaRecord;
    }> = [];
    for (const state of this.#workspaces.values()) {
      for (const [id, record] of state.map.entries()) {
        if (!this.#isPinnedState(state, id)) {
          candidates.push({ state, record });
        }
      }
    }

    candidates.sort((a, b) => {
      const aTime =
        Date.parse(a.record.lastAccessedAt ?? a.record.createdAt ?? '') || 0;
      const bTime =
        Date.parse(b.record.lastAccessedAt ?? b.record.createdAt ?? '') || 0;
      return aTime - bTime;
    });

    for (const candidate of candidates) {
      if (total + neededBytes <= maxTotal) {
        break;
      }
      candidate.state.map.delete(candidate.record.id);
      total -= candidate.record.bytes.length;
    }
  }

  #isPinnedState(state: IWorkspaceMediaState, id: string): boolean {
    return (state.pins.get(id)?.size ?? 0) > 0;
  }
}

class ChannelMediaStoreHandle implements IAgentMediaStoreHandle {
  readonly #store: AgentMediaStore;
  readonly #state: IWorkspaceMediaState;
  readonly #config: IConfigurationService;
  readonly #logger: ILogger | null;

  get map(): Map<string, IMediaRecord> {
    return this.#state.map;
  }

  constructor(
    store: AgentMediaStore,
    state: IWorkspaceMediaState,
    config: IConfigurationService,
    logger: ILogger | null
  ) {
    this.#store = store;
    this.#state = state;
    this.#config = config;
    this.#logger = logger;
  }

  allocateId(): string {
    while (this.#state.map.has(String(this.#state.nextId))) {
      this.#state.nextId++;
    }
    return String(this.#state.nextId++);
  }

  register(record: IMediaRecord): string | null {
    this.#store.evictIdle();

    const maxObject = this.#config.agentMediaStoreMaxObjectBytes;
    if (record.bytes.length > maxObject) {
      return `The stored object is ${record.bytes.length} bytes, over the ${maxObject} byte per-object cap.`;
    }

    const maxEntries = this.#config.agentMediaStoreMaxEntriesPerChannel;
    if (
      !this.#state.map.has(record.id) &&
      maxEntries > 0 &&
      this.#state.map.size >= maxEntries
    ) {
      return `The channel media store already holds ${maxEntries} entries; release unused entries with media_release first.`;
    }

    const maxChannel = this.#config.agentMediaStoreMaxChannelBytes;
    let channelBytes = 0;
    for (const held of this.#state.map.values()) {
      channelBytes += held.bytes.length;
    }
    if (channelBytes + record.bytes.length > maxChannel) {
      return (
        `The channel media store would exceed its ${maxChannel} byte budget ` +
        `(holding ${channelBytes}, adding ${record.bytes.length}). Release entries with media_release first.`
      );
    }

    const maxTotal = this.#config.agentMediaStoreMaxTotalBytes;
    if (this.#store.totalBytes + record.bytes.length > maxTotal) {
      this.#store.evictLruFor(record.bytes.length);
      if (this.#store.totalBytes + record.bytes.length > maxTotal) {
        return (
          `The bot media store would exceed its ${maxTotal} byte total across channels; ` +
          'release entries with media_release first.'
        );
      }
    }

    const now = new Date().toISOString();
    record.createdAt ??= now;
    record.lastAccessedAt = now;
    record.kind ??= resolveMediaKind(record.contentType);
    this.#state.map.set(record.id, record);
    this.#logger?.debug?.(
      `Stored media #${record.id} (${record.bytes.length} bytes) in channel ${this.#state.channelId}.`
    );
    return null;
  }

  registerBatch(
    inputs: Array<Omit<IMediaRecord, 'id'>>
  ): { records: IMediaRecord[] } | { error: string } {
    this.#store.evictIdle();
    if (inputs.length === 0) {
      return { records: [] };
    }

    const totalBytes = inputs.reduce(
      (sum, record) => sum + record.bytes.length,
      0
    );
    const maxObject = this.#config.agentMediaStoreMaxObjectBytes;
    for (const record of inputs) {
      if (record.bytes.length > maxObject) {
        return {
          error: `One output is ${record.bytes.length} bytes, over the ${maxObject} byte per-object cap.`,
        };
      }
    }

    const maxEntries = this.#config.agentMediaStoreMaxEntriesPerChannel;
    if (maxEntries > 0 && this.#state.map.size + inputs.length > maxEntries) {
      return {
        error: `The channel media store would exceed ${maxEntries} entries; release unused entries with media_release first.`,
      };
    }

    const maxChannel = this.#config.agentMediaStoreMaxChannelBytes;
    let channelBytes = 0;
    for (const held of this.#state.map.values()) {
      channelBytes += held.bytes.length;
    }
    if (channelBytes + totalBytes > maxChannel) {
      return {
        error: `The channel media store would exceed its ${maxChannel} byte budget; release entries with media_release first.`,
      };
    }

    const maxTotal = this.#config.agentMediaStoreMaxTotalBytes;
    if (this.#store.totalBytes + totalBytes > maxTotal) {
      this.#store.evictLruFor(totalBytes);
      if (this.#store.totalBytes + totalBytes > maxTotal) {
        return {
          error: `The bot media store would exceed its ${maxTotal} byte total across channels; release entries with media_release first.`,
        };
      }
    }

    const now = new Date().toISOString();
    const records: IMediaRecord[] = [];
    for (const input of inputs) {
      const record: IMediaRecord = {
        ...input,
        id: this.allocateId(),
        createdAt: now,
        lastAccessedAt: now,
        kind: input.kind ?? resolveMediaKind(input.contentType),
      };
      this.#state.map.set(record.id, record);
      records.push(record);
    }
    return { records };
  }

  touch(id: string): void {
    const record = this.#state.map.get(id);
    if (record !== undefined) {
      record.lastAccessedAt = new Date().toISOString();
    }
  }

  isPinned(id: string): boolean {
    return (this.#state.pins.get(id)?.size ?? 0) > 0;
  }

  pin(id: string, jobId: string): string | null {
    if (!this.#state.map.has(id)) {
      return `Media id ${id} is not held in memory (see media_list).`;
    }
    const set = this.#state.pins.get(id) ?? new Set<string>();
    set.add(jobId);
    this.#state.pins.set(id, set);
    return null;
  }

  unpinByJob(jobId: string): void {
    for (const [id, set] of Array.from(this.#state.pins.entries())) {
      set.delete(jobId);
      if (set.size === 0) {
        this.#state.pins.delete(id);
      }
    }
  }

  release(id: string): { ok: boolean; error?: string } {
    if (!this.#state.map.has(id)) {
      return {
        ok: false,
        error: `Media id ${id} is not held in memory (see media_list).`,
      };
    }
    const pins = this.#state.pins.get(id);
    if (pins !== undefined && pins.size > 0) {
      return {
        ok: false,
        error:
          `Media id ${id} is pinned by job(s) ${Array.from(pins).join(', ')}; ` +
          'wait for them to settle or cancel them with taskqueue_remove first.',
      };
    }
    this.#state.map.delete(id);
    return { ok: true };
  }

  releaseAll(): { released: number; freed: number; blocked: string[] } {
    let released = 0;
    let freed = 0;
    const blocked: string[] = [];
    for (const [id, record] of Array.from(this.#state.map.entries())) {
      if (this.isPinned(id)) {
        blocked.push(id);
        continue;
      }
      this.#state.map.delete(id);
      released++;
      freed += record.bytes.length;
    }
    return { released, freed, blocked };
  }

  cleanupNudge(): string {
    const records = Array.from(this.#state.map.values());
    const bytes = records.reduce((sum, record) => sum + record.bytes.length, 0);
    const limits = this.limitsDescription();
    if (records.length === 0) {
      return `Cleanup check: 0 entries, 0 bytes held in this channel (${limits}).`;
    }

    const oldest = records
      .slice()
      .sort(
        (a, b) =>
          Date.parse(a.lastAccessedAt ?? a.createdAt ?? '') -
          Date.parse(b.lastAccessedAt ?? b.createdAt ?? '')
      )[0];
    const largest = records
      .slice()
      .sort((a, b) => b.bytes.length - a.bytes.length)[0];
    const undelivered = records.find((record) => record.delivered !== true);
    const candidates = new Set<string>();
    if (oldest !== undefined) {
      candidates.add(`#${oldest.id} (oldest, ${oldest.bytes.length} bytes)`);
    }
    if (largest !== undefined) {
      candidates.add(`#${largest.id} (largest, ${largest.bytes.length} bytes)`);
    }
    if (undelivered !== undefined) {
      candidates.add(`#${undelivered.id} (undelivered)`);
    }

    return (
      `Cleanup check: ${records.length} entr${records.length === 1 ? 'y' : 'ies'}, ${bytes} bytes held in this channel ` +
      `(${limits}). Candidates: ${Array.from(candidates).join(', ')}. Release unused entries with media_release.`
    );
  }

  limitsDescription(): string {
    return (
      `per-object cap ${this.#config.agentMediaStoreMaxObjectBytes} bytes, channel cap ` +
      `${this.#config.agentMediaStoreMaxChannelBytes} bytes, max ${this.#config.agentMediaStoreMaxEntriesPerChannel} entries`
    );
  }
}
