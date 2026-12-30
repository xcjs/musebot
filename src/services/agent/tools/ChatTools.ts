// Discord chat-surface tools (Decisions 26, 28, 34, 48, 49, 57-59).
//
// chat_channel_search: author-scoped message search (asker only).
// chat_read_recent / chat_read_since: channel traffic (all participants),
//   bot's configured channels only; snowflake-derived time boundary.
// chat_read_message: sender + attachment metadata; attachment bytes in
//   memory only.
// chat_read_channel / chat_read_server: read-only metadata.
// chat_lookup_user: look up a server member or user by id, or search members.
// chat_list_emojis: list the server's custom emojis.
// chat_react: emoji reaction on a message already surfaced to the conversation.
// chat_reply: send the turn's reply; optional attachments from the media
//   registry. This is how media reaches the user in agent mode.
// chat_edit_message: edit a message the bot itself sent.

import {
  BaseGuildTextChannel,
  GuildMember,
  Message as DiscordMessage,
  SnowflakeUtil,
} from 'discord.js';

import { IBotServiceContainer } from '../../IBotServiceContainer.js';
import { breakIntoChatReplyChunks } from '../AgentReplyFormatting.js';
import { toAttachmentBuilders } from './ComfyUiTools.js';
import {
  allocateMediaId,
  getMediaRecord,
  IAgentTool,
  IMediaRecord,
  IToolContext,
  IToolParameters,
  IToolResult,
  mediaCleanupNudge,
  mediaObjectCapBytes,
  tryRegisterMedia,
} from './IAgentTool.js';

const MAX_FETCH = 100;

type MessageableChannel = {
  isTextBased(): boolean;
  isDMBased(): boolean;
  messages: {
    fetch(options: {
      limit: number;
      before?: string;
    }): Promise<Map<string, DiscordMessage>>;
  };
};

async function fetchMessagesFromChannel(
  channel: unknown,
  channelId: string,
  maxCount: number
): Promise<DiscordMessage[]> {
  const candidate = channel as Partial<MessageableChannel> | null;

  if (
    candidate === null ||
    typeof candidate.isTextBased !== 'function' ||
    !candidate.isTextBased() ||
    typeof candidate.isDMBased !== 'function' ||
    candidate.isDMBased()
  ) {
    throw new Error(
      `Channel ${channelId} is not a fetchable guild text channel.`
    );
  }

  if (!('messages' in candidate) || candidate.messages === undefined) {
    throw new Error(`Channel ${channelId} has no message paging surface.`);
  }

  const collected: DiscordMessage[] = [];
  let lastId: string | undefined;
  let remaining = Math.min(maxCount, MAX_FETCH);

  while (remaining > 0) {
    const batch = await candidate.messages.fetch({
      limit: Math.min(remaining, 100),
      before: lastId,
    });
    const values = Array.from(batch.values());

    if (values.length === 0) {
      break;
    }

    collected.push(...values);
    remaining -= values.length;
    lastId = values[values.length - 1].id;

    if (batch.size < 100) {
      break;
    }
  }

  return collected;
}

// Guards the tool to the bot's configured channels (Decision 55/57).
function isConfiguredChannel(
  services: IBotServiceContainer,
  channelId: string
): boolean {
  const configurationService = services.configurationService;

  if (configurationService.discordChannelsDisallowed.includes(channelId)) {
    return false;
  }

  if (
    configurationService.discordChannels.length > 0 &&
    !configurationService.discordChannels.includes(channelId)
  ) {
    return false;
  }

  return true;
}

// A thread's channel id differs from the parent channel id it lives under. The
// allow/disallow lists name parent channels, so a conversation running in a
// thread is configured when either its own channel or its parent workspace
// channel is allowed.
function isConfiguredConversation(context: IToolContext): boolean {
  if (isConfiguredChannel(context.services, context.channelId)) {
    return true;
  }

  const workspaceChannelId = context.workspaceChannelId;

  return (
    workspaceChannelId !== undefined &&
    workspaceChannelId !== context.channelId &&
    isConfiguredChannel(context.services, workspaceChannelId)
  );
}

interface IReadableChannelResult {
  channel?: unknown;
  error?: string;
}

// Resolves a channel the agent may read: a configured channel, a thread under
// a configured parent channel, the current conversation, or the workspace.
async function resolveReadableChannel(
  context: IToolContext,
  channelId: string
): Promise<IReadableChannelResult> {
  let channel: unknown;
  try {
    channel = await context.services.discordClient.channels.fetch(channelId);
  } catch {
    return { error: `Channel ${channelId} could not be fetched.` };
  }

  if (channel === null || channel === undefined) {
    return { error: `Channel ${channelId} not found.` };
  }

  const parentId = (channel as { parentId?: unknown }).parentId;
  const readable =
    isConfiguredChannel(context.services, channelId) ||
    (channelId === context.channelId && isConfiguredConversation(context)) ||
    (channelId === context.workspaceChannelId &&
      isConfiguredChannel(context.services, channelId)) ||
    (typeof parentId === 'string' &&
      isConfiguredChannel(context.services, parentId));

  if (!readable) {
    return { error: "This channel is outside the bot's configured channels." };
  }

  return { channel };
}

function requestedChannelId(
  input: Record<string, unknown>,
  context: IToolContext
): string | { error: string } {
  if (input['channel_id'] === undefined) {
    return context.channelId;
  }

  const channelId = safeString(input['channel_id']).trim();
  if (channelId.length === 0) {
    return { error: 'The channel_id parameter must be a non-empty string.' };
  }

  return channelId;
}

function formatMessage(message: DiscordMessage): string {
  const attachments = Array.from(message.attachments.values())
    .map(
      (attachment) =>
        `[attachment: ${attachment.name} (${attachment.contentType ?? 'unknown'}, ${attachment.size}B) ${attachment.url}]`
    )
    .join(' ');

  return (
    `${message.createdAt.toISOString()} ${message.author.username}: ${message.content}` +
    (attachments.length > 0 ? ` ${attachments}` : '')
  );
}

export class ChatChannelSearchTool implements IAgentTool {
  readonly name = 'chat_channel_search';
  readonly parallelSafe = true;
  readonly description =
    "Search a channel or thread's history for your own messages (author-scoped) by keyword. Defaults to this conversation's channel; pass channel_id to search another configured channel or thread.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Text to match (case-insensitive).',
      },
      max_results: {
        type: 'number',
        description: 'Maximum matches to return (default 20, cap 50).',
      },
      channel_id: {
        type: 'string',
        description:
          "Optional channel or thread id to search; defaults to this conversation's channel.",
      },
    },
    required: ['query'],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const query = safeString(input['query']).toLowerCase();
    if (query.length === 0) {
      return { ok: false, content: 'The query parameter is required.' };
    }

    const maxResults = Math.min(
      Math.max(Number(input['max_results'] ?? 20), 1),
      50
    );
    const channelId = requestedChannelId(input, context);
    if (typeof channelId !== 'string') {
      return { ok: false, content: channelId.error };
    }

    const resolved = await resolveReadableChannel(context, channelId);
    if (resolved.channel === undefined) {
      return {
        ok: false,
        content:
          resolved.error ??
          "This channel is outside the bot's configured channels.",
      };
    }

    const messages = await fetchMessagesFromChannel(
      resolved.channel,
      channelId,
      MAX_FETCH
    );
    const matches = messages
      .filter(
        (message) =>
          message.author.id === context.userId &&
          message.content.toLowerCase().includes(query)
      )
      .slice(0, maxResults);

    if (matches.length === 0) {
      return {
        ok: true,
        content:
          'No matching messages found in your channel history (recent window).',
      };
    }

    return {
      ok: true,
      content: matches.map((m) => `${m.id} ${formatMessage(m)}`).join('\n'),
    };
  }
}

export class ChatReadRecentTool implements IAgentTool {
  readonly name = 'chat_read_recent';
  readonly parallelSafe = true;
  readonly description =
    "Fetch a channel or thread's most recent N messages (all participants). Defaults to this conversation's channel; pass channel_id to read another configured channel or thread.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      count: {
        type: 'number',
        description: 'Number of messages (default 10, cap 50).',
      },
      channel_id: {
        type: 'string',
        description:
          "Optional channel or thread id to read; defaults to this conversation's channel.",
      },
    },
    required: [],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const count = Math.min(Math.max(Number(input['count'] ?? 10), 1), 50);
    const channelId = requestedChannelId(input, context);
    if (typeof channelId !== 'string') {
      return { ok: false, content: channelId.error };
    }

    const resolved = await resolveReadableChannel(context, channelId);
    if (resolved.channel === undefined) {
      return {
        ok: false,
        content:
          resolved.error ??
          "This channel is outside the bot's configured channels.",
      };
    }

    const messages = await fetchMessagesFromChannel(
      resolved.channel,
      channelId,
      count
    );

    return {
      ok: true,
      content: messages.map((m) => `${m.id} ${formatMessage(m)}`).join('\n'),
    };
  }
}

export class ChatReadSinceTool implements IAgentTool {
  readonly name = 'chat_read_since';
  readonly parallelSafe = true;
  readonly description =
    "Fetch a channel or thread's messages newer than a relative duration (last 5 minutes, 1 hour, 1 day, etc.). Defaults to this conversation's channel; pass channel_id to read another configured channel or thread.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      duration: {
        type: 'string',
        description: 'A relative duration, e.g. "5m", "1h", "30m", "1d".',
      },
      channel_id: {
        type: 'string',
        description:
          "Optional channel or thread id to read; defaults to this conversation's channel.",
      },
    },
    required: ['duration'],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const match = /^(\d+)([smhd])$/.exec(safeString(input['duration']).trim());
    if (match === null) {
      return {
        ok: false,
        content: 'Duration must match <N><s|m|h|d>, e.g. "5m".',
      };
    }

    const amount = Number(match[1]);
    const multiplier: Record<string, number> = {
      s: 1000,
      m: 60_000,
      h: 3_600_000,
      d: 86_400_000,
    };

    const sinceMs = amount * multiplier[match[2]];
    if (sinceMs > 7 * 86_400_000) {
      return { ok: false, content: 'Duration is capped at 7 days.' };
    }

    const channelId = requestedChannelId(input, context);
    if (typeof channelId !== 'string') {
      return { ok: false, content: channelId.error };
    }

    const resolved = await resolveReadableChannel(context, channelId);
    if (resolved.channel === undefined) {
      return {
        ok: false,
        content:
          resolved.error ??
          "This channel is outside the bot's configured channels.",
      };
    }

    // Snowflakes embed their creation time: derive the boundary snowflake.
    const boundary = SnowflakeUtil.generate({
      timestamp: new Date(Date.now() - sinceMs),
    });
    const messages = await fetchMessagesFromChannel(
      resolved.channel,
      channelId,
      MAX_FETCH
    ).then((all) => all.filter((message) => message.id > boundary.toString()));

    return {
      ok: true,
      content: messages.map((m) => `${m.id} ${formatMessage(m)}`).join('\n'),
    };
  }
}

export class ChatReadMessageTool implements IAgentTool {
  readonly name = 'chat_read_message';
  readonly description =
    'Read a message: sender/member info, attachment metadata, and the attachment contents themselves (held in memory; use media ids later for replies or workflow inputs). Reference a message id from chat_channel_search/chat_read_recent/chat_list_threads, omit message_id for the message you are replying to, or pass channel_id to read from another configured channel or thread.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      message_id: {
        type: 'string',
        description:
          "A message id; omit for the current conversation's origin message.",
      },
      channel_id: {
        type: 'string',
        description:
          "Optional channel or thread id containing the message; defaults to this conversation's channel.",
      },
    },
    required: [],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const messageId =
      input['message_id'] !== undefined
        ? safeString(input['message_id'])
        : context.originMessageId;

    if (messageId === null) {
      return {
        ok: false,
        content:
          'No message id provided and no origin message is bound to this turn.',
      };
    }

    const channelId = requestedChannelId(input, context);
    if (typeof channelId !== 'string') {
      return { ok: false, content: channelId.error };
    }

    const resolved = await resolveReadableChannel(context, channelId);
    if (resolved.channel === undefined) {
      return {
        ok: false,
        content:
          resolved.error ??
          "This channel is outside the bot's configured channels.",
      };
    }

    const candidate = resolved.channel as {
      isTextBased?: () => boolean;
      messages?: { fetch(id: string): Promise<DiscordMessage> };
    };
    if (
      typeof candidate.isTextBased !== 'function' ||
      !candidate.isTextBased() ||
      candidate.messages === undefined
    ) {
      return { ok: false, content: 'The origin channel is not fetchable.' };
    }

    let message: DiscordMessage;
    try {
      const fetched = await candidate.messages.fetch(messageId);
      message = fetched;
    } catch {
      return {
        ok: false,
        content: `Message ${messageId} could not be fetched (deleted or out of scope).`,
      };
    }

    const attachments: IMediaRecord[] = [];
    const lines = [
      `id: ${message.id}`,
      `author: ${message.author.username} (${message.author.id})`,
      `displayName: ${message.author.displayName}`,
      `member roles: ${message.member?.roles.cache.map((role) => role.name).join(', ') ?? 'none'}`,
      `created: ${message.createdAt.toISOString()}`,
      `content: ${message.content}`,
    ];

    const maxObjectBytes = mediaObjectCapBytes(context);
    let index = 0;
    for (const attachment of message.attachments.values()) {
      const metaLine = `attachment: ${attachment.name} (${attachment.contentType ?? 'unknown'}, ${attachment.size}B)`;

      // Size cap (builder call, Decision 28).
      if (attachment.size > maxObjectBytes) {
        lines.push(
          `${metaLine} — skipped: over the ${maxObjectBytes} byte in-memory cap.`
        );
        continue;
      }

      if (attachment.url.startsWith('http')) {
        try {
          const response = await fetch(attachment.url, {
            signal: AbortSignal.timeout(30000),
          });
          if (!response.ok) {
            lines.push(
              `${metaLine} — download failed (HTTP ${response.status}).`
            );
            continue;
          }

          const buffer = Buffer.from(await response.arrayBuffer());
          if (buffer.length > maxObjectBytes) {
            lines.push(
              `${metaLine} — skipped: over the ${maxObjectBytes} byte in-memory cap.`
            );
            continue;
          }
          const mediaId = allocateMediaId(context, `${message.id}-a${index++}`);

          const record: IMediaRecord = {
            id: mediaId,
            filename: attachment.name ?? `attachment-${mediaId}`,
            contentType: attachment.contentType ?? 'application/octet-stream',
            bytes: buffer,
            sourceTool: this.name,
            sourceDetail: { messageId: message.id, url: attachment.url },
            description: `Discord attachment from message ${message.id}.`,
            requestedBy: { userId: context.userId, username: context.username },
          };
          const budgetError = tryRegisterMedia(context, record);

          if (budgetError !== null) {
            lines.push(`${metaLine} — skipped: ${budgetError}`);
            continue;
          }

          attachments.push(record);
          lines.push(
            `${metaLine} — media id ${record.id} (${buffer.length} bytes held in memory).`
          );
        } catch (error) {
          lines.push(
            `${metaLine} — download error: ${(error as Error).message}`
          );
        }
      }
    }

    const nudge = mediaCleanupNudge(context);
    if (nudge.length > 0) {
      lines.push(nudge);
    }
    return {
      ok: true,
      media: attachments.length > 0 ? attachments : undefined,
      content: lines.join('\n'),
    };
  }
}

export class ChatReadChannelTool implements IAgentTool {
  readonly name = 'chat_read_channel';
  readonly parallelSafe = true;
  readonly description =
    "Read a channel or thread's metadata (name, type, topic, parent, position, slowmode). Defaults to this channel.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      channel_id: {
        type: 'string',
        description: 'A channel or thread id; omit for this channel.',
      },
    },
    required: [],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const channelId = requestedChannelId(input, context);
    if (typeof channelId !== 'string') {
      return { ok: false, content: channelId.error };
    }

    const resolved = await resolveReadableChannel(context, channelId);
    if (resolved.channel === undefined) {
      return {
        ok: false,
        content: resolved.error ?? `Channel ${channelId} not found.`,
      };
    }

    const channel = resolved.channel as {
      id: string;
      type: unknown;
      name?: string;
      topic?: string | null;
      parentId?: string | null;
      position?: number;
      rateLimitPerUser?: number;
    };
    const text =
      resolved.channel instanceof BaseGuildTextChannel
        ? {
            id: channel.id,
            name: channel.name,
            type: channel.type,
            topic: channel.topic ?? null,
            parent: channel.parentId,
            position: channel.position,
            slowmode: channel.rateLimitPerUser,
          }
        : { id: channel.id, type: channel.type };

    return { ok: true, content: JSON.stringify(text, null, 2) };
  }
}

export class ChatReadServerTool implements IAgentTool {
  readonly name = 'chat_read_server';
  readonly parallelSafe = true;
  readonly description =
    "Read the hosting server's metadata (name, id, description, member count, roles, channel tree).";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };

  async execute(
    _input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    if (context.guildId === null) {
      return { ok: false, content: 'This conversation is not in a server.' };
    }

    const guild = await context.services.discordClient.guilds.fetch(
      context.guildId
    );
    const channels = Array.from((await guild.channels.fetch()).values())
      .filter(
        (channel) =>
          channel !== null && isConfiguredChannel(context.services, channel.id)
      )
      .map((channel) => `${channel?.name ?? '?'} (${channel?.id})`);

    return {
      ok: true,
      content: JSON.stringify(
        {
          id: guild.id,
          name: guild.name,
          description: guild.description ?? null,
          memberCount: guild.memberCount,
          roles: guild.roles.cache
            .map((role) => ({ id: role.id, name: role.name }))
            .slice(0, 30),
          configuredChannels: channels,
        },
        null,
        2
      ),
    };
  }
}

export class ChatListThreadsTool implements IAgentTool {
  readonly name = 'chat_list_threads';
  readonly parallelSafe = true;
  readonly description =
    "List threads under a configured channel (active threads plus archived public/private threads). Defaults to this conversation's parent/workspace channel; pass channel_id to list another configured channel's threads.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      channel_id: {
        type: 'string',
        description:
          "Optional parent channel id; defaults to this conversation's parent or workspace channel.",
      },
      include_archived: {
        type: 'boolean',
        description:
          'Include archived public and private threads (default true).',
      },
    },
    required: [],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const includeArchived =
      input['include_archived'] === undefined
        ? true
        : input['include_archived'];
    if (typeof includeArchived !== 'boolean') {
      return {
        ok: false,
        content: 'The include_archived parameter must be a boolean.',
      };
    }

    let channelId: string;
    if (input['channel_id'] !== undefined) {
      channelId = safeString(input['channel_id']).trim();
      if (channelId.length === 0) {
        return {
          ok: false,
          content: 'The channel_id parameter must be a non-empty string.',
        };
      }
    } else {
      channelId = context.workspaceChannelId ?? context.channelId;
    }

    const resolved = await resolveReadableChannel(context, channelId);
    if (resolved.channel === undefined) {
      return {
        ok: false,
        content:
          resolved.error ??
          "This channel is outside the bot's configured channels.",
      };
    }

    const threadsSurface = (
      resolved.channel as {
        threads?: {
          fetchActive?: () => Promise<{ threads: Map<string, unknown> }>;
          fetchArchived?: (options: {
            type: 'public' | 'private';
            limit?: number;
          }) => Promise<{ threads: Map<string, unknown> }>;
        };
      }
    ).threads;
    if (
      threadsSurface === undefined ||
      typeof threadsSurface.fetchActive !== 'function'
    ) {
      return {
        ok: false,
        content: 'Threads are not available for this channel.',
      };
    }

    type ThreadSummary = {
      id: string;
      name: string | null;
      parentId: string | null;
      archived: boolean;
      locked: boolean;
    };
    const byId = new Map<string, ThreadSummary>();
    const addThread = (thread: unknown): void => {
      const record = thread as {
        id?: unknown;
        name?: unknown;
        parentId?: unknown;
        archived?: unknown;
        locked?: unknown;
      };
      if (typeof record.id !== 'string') {
        return;
      }
      byId.set(record.id, {
        id: record.id,
        name: typeof record.name === 'string' ? record.name : null,
        parentId: typeof record.parentId === 'string' ? record.parentId : null,
        archived: record.archived === true,
        locked: record.locked === true,
      });
    };

    try {
      const active = await threadsSurface.fetchActive();
      for (const thread of active.threads.values()) {
        addThread(thread);
      }

      if (
        includeArchived &&
        typeof threadsSurface.fetchArchived === 'function'
      ) {
        for (const type of ['public', 'private'] as const) {
          try {
            const archived = await threadsSurface.fetchArchived({
              type,
              limit: 100,
            });
            for (const thread of archived.threads.values()) {
              addThread(thread);
            }
          } catch {
            // A channel may have no archived threads of a given type.
          }
        }
      }
    } catch (error) {
      return {
        ok: false,
        content: `Could not list threads: ${(error as Error).message}`,
      };
    }

    return {
      ok: true,
      content: JSON.stringify(Array.from(byId.values()), null, 2),
    };
  }
}

export class ChatLookupUserTool implements IAgentTool {
  readonly name = 'chat_lookup_user';
  readonly parallelSafe = true;
  readonly description =
    'Look up a Discord user or server member by user_id (display name, username, roles, account creation, join date, avatar/banner/decoration URLs), or search server members by query. Provide one of user_id or query.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      user_id: { type: 'string', description: 'A Discord user/member id.' },
      query: {
        type: 'string',
        description:
          'A name fragment to search server members (username or display name).',
      },
    },
    required: [],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const userId = safeString(input['user_id']).trim();
    const query = safeString(input['query']).trim();

    if (userId.length === 0 && query.length === 0) {
      return { ok: false, content: 'Provide a user_id or a query.' };
    }

    const discordClient = context.services.discordClient;

    if (userId.length > 0) {
      if (context.guildId !== null) {
        try {
          const guild = await discordClient.guilds.fetch(context.guildId);
          const member = await guild.members.fetch(userId);

          return {
            ok: true,
            content: JSON.stringify(
              {
                id: member.user.id,
                username: member.user.username,
                displayName: member.displayName,
                bot: member.user.bot,
                accountCreated: new Date(
                  member.user.createdTimestamp
                ).toISOString(),
                joined:
                  member.joinedTimestamp !== null
                    ? new Date(member.joinedTimestamp).toISOString()
                    : null,
                roles: Array.from(member.roles.cache.values()).map(
                  (role) => role.name
                ),
                avatarUrl: member.user.avatarURL(),
                displayAvatarUrl: member.displayAvatarURL(),
                guildAvatarUrl: member.avatarURL(),
                defaultAvatarUrl: member.user.defaultAvatarURL,
                bannerUrl: member.user.bannerURL() ?? null,
                guildBannerUrl: member.bannerURL(),
                displayBannerUrl: member.displayBannerURL(),
                avatarDecorationUrl: member.user.avatarDecorationURL() ?? null,
                guildAvatarDecorationUrl: member.avatarDecorationURL(),
                displayAvatarDecorationUrl: member.displayAvatarDecorationURL(),
              },
              null,
              2
            ),
          };
        } catch {
          // Fall through to the global user lookup (e.g. not a server member).
        }
      }

      try {
        const user = await discordClient.users.fetch(userId);
        return {
          ok: true,
          content: JSON.stringify(
            {
              id: user.id,
              username: user.username,
              displayName: user.displayName,
              bot: user.bot,
              accountCreated: new Date(user.createdTimestamp).toISOString(),
              joined: null,
              roles: [],
              avatarUrl: user.avatarURL(),
              displayAvatarUrl: user.displayAvatarURL(),
              guildAvatarUrl: null,
              defaultAvatarUrl: user.defaultAvatarURL,
              bannerUrl: user.bannerURL() ?? null,
              guildBannerUrl: null,
              displayBannerUrl: user.bannerURL() ?? null,
              avatarDecorationUrl: user.avatarDecorationURL() ?? null,
              guildAvatarDecorationUrl: null,
              displayAvatarDecorationUrl: user.avatarDecorationURL() ?? null,
            },
            null,
            2
          ),
        };
      } catch {
        return { ok: false, content: `User ${userId} could not be fetched.` };
      }
    }

    if (context.guildId === null) {
      return { ok: false, content: 'Member search requires a server.' };
    }

    let members: GuildMember[];
    try {
      const guild = await discordClient.guilds.fetch(context.guildId);
      try {
        const fetched = await guild.members.fetch({ query, limit: 10 });
        members = Array.from(fetched.values());
      } catch {
        const needle = query.toLowerCase();
        members = Array.from(guild.members.cache.values())
          .filter(
            (member) =>
              member.user.username.toLowerCase().includes(needle) ||
              member.displayName.toLowerCase().includes(needle)
          )
          .slice(0, 10);
      }
    } catch (error) {
      return {
        ok: false,
        content: `Member search failed: ${(error as Error).message}`,
      };
    }

    if (members.length === 0) {
      return { ok: true, content: `No members matched '${query}'.` };
    }

    const lines = members.map((member) => {
      const guildAvatarUrl = member.avatarURL();
      return (
        `${member.user.id} ${member.user.username} (${member.displayName})${member.user.bot ? ' [bot]' : ''}` +
        ` avatar=${member.user.avatarURL() ?? member.user.defaultAvatarURL}` +
        (guildAvatarUrl !== null ? ` guildAvatar=${guildAvatarUrl}` : '')
      );
    });
    return { ok: true, content: lines.join('\n') };
  }
}

export class ChatListEmojisTool implements IAgentTool {
  readonly name = 'chat_list_emojis';
  readonly parallelSafe = true;
  readonly description =
    "List this server's custom emojis (name, id, animated flag, mention syntax) for use with chat_react.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };

  async execute(
    _input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    if (context.guildId === null) {
      return { ok: false, content: 'This conversation is not in a server.' };
    }

    try {
      const guild = await context.services.discordClient.guilds.fetch(
        context.guildId
      );
      const emojis = Array.from(guild.emojis.cache.values()).slice(0, 100);

      if (emojis.length === 0) {
        return {
          ok: true,
          content:
            'This server has no custom emojis; use unicode emojis with chat_react.',
        };
      }

      return {
        ok: true,
        content: JSON.stringify(
          emojis.map((emoji) => ({
            id: emoji.id,
            name: emoji.name,
            animated: emoji.animated ?? false,
            mention: `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`,
          })),
          null,
          2
        ),
      };
    } catch (error) {
      return {
        ok: false,
        content: `Could not read server emojis: ${(error as Error).message}`,
      };
    }
  }
}

export class ChatReactTool implements IAgentTool {
  readonly name = 'chat_react';
  readonly description =
    'Add an emoji reaction to a message already surfaced in this conversation (from chat_channel_search / chat_read_recent / the origin message).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      message_id: {
        type: 'string',
        description: 'A message id from this conversation.',
      },
      emoji: {
        type: 'string',
        description: 'A unicode emoji or custom emoji reference.',
      },
    },
    required: ['emoji'],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const messageId =
      input['message_id'] !== undefined
        ? safeString(input['message_id'])
        : context.originMessageId;
    const emoji = safeString(input['emoji']);

    if (messageId === null) {
      return {
        ok: false,
        content: 'No message id provided and no origin message bound.',
      };
    }
    if (emoji.length === 0 || emoji.length > 64) {
      return { ok: false, content: 'Provide a single emoji.' };
    }

    const channel = await context.services.discordClient.channels.fetch(
      context.channelId
    );
    if (channel === null || !('messages' in channel)) {
      return { ok: false, content: 'The origin channel is not fetchable.' };
    }

    try {
      const message = await channel.messages.fetch(messageId);
      await message.react(emoji);
      return { ok: true, content: `Reacted to ${messageId} with ${emoji}.` };
    } catch (error) {
      return {
        ok: false,
        content: `Reaction failed: ${(error as Error).message}`,
      };
    }
  }
}

export class ChatReplyTool implements IAgentTool {
  readonly name = 'chat_reply';
  readonly description =
    "Send a reply in this conversation and return its message id (use chat_edit_message to revise it later). Optional media_ids: media store ids (from web_fetch binary, media_import, chat_read_message, or job_event resultStoreIds after a render/subagent settles) to attach. Discord's attachment limits apply.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      text: {
        type: 'string',
        description:
          "The reply text (markdown supported). Discord's 2000-character message limit applies: longer text is auto-chunked into consecutive messages, and the result reports every message id. Markdown tables are rendered into aligned text blocks the same way streamed replies render them.",
      },
      media_ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'Media ids to attach (0-9).',
      },
    },
    required: ['text'],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const text = safeString(input['text']).slice(0, 2000);
    const mediaIdList = Array.isArray(input['media_ids'])
      ? (input['media_ids'] as unknown[])
          .map((id) => (typeof id === 'string' ? id : ''))
          .filter((id) => id.length > 0)
          .slice(0, 9)
      : [];

    const missing = mediaIdList.filter(
      (id) => getMediaRecord(context, id) === undefined
    );
    if (missing.length > 0) {
      return {
        ok: false,
        content: `Unknown media id(s): ${missing.join(', ')}.`,
      };
    }

    const channel = await context.services.discordClient.channels.fetch(
      context.channelId
    );
    if (
      channel === null ||
      !channel.isTextBased() ||
      channel.isDMBased() ||
      !('send' in channel)
    ) {
      return { ok: false, content: 'The origin channel is not replyable.' };
    }

    const attachments = mediaIdList
      .map((id) => context.mediaRegistry.get(id))
      .filter((record): record is IMediaRecord => record !== undefined);

    try {
      const chunks = await breakIntoChatReplyChunks(text);
      const finalIndex = chunks.length - 1;
      const ids: string[] = [];

      // Attachments ride the final chunk (or the attachments-only send when
      // the body is blank). A failed send leaves delivery untouched so the
      // error path below keeps the existing semantics.
      for (let index = 0; index <= finalIndex; index++) {
        const isFinal = index === finalIndex;
        const sent = await channel.send({
          content: chunks[index] ?? undefined,
          files: isFinal ? toAttachmentBuilders(attachments) : [],
          allowedMentions: { parse: [] },
        });
        if (typeof sent.id === 'string') {
          ids.push(sent.id);
        }
      }

      for (const record of attachments) {
        record.delivered = true;
      }

      const lines = attachments.map(
        (record) =>
          `attached: ${record.id} (${record.filename}, ${record.bytes.length}B)`
      );
      if (chunks.length > 1) {
        return {
          ok: true,
          content: `Reply sent as ${chunks.length} messages (message ids: ${ids.join(', ')}).${lines.length > 0 ? `\n${lines.join('\n')}` : ''}`,
        };
      }
      return {
        ok: true,
        content: `Reply sent (message id: ${ids[0]}).${lines.length > 0 ? `\n${lines.join('\n')}` : ''}`,
      };
    } catch (error) {
      return {
        ok: false,
        content: `Discord rejected the reply: ${(error as Error).message}`,
      };
    }
  }
}

export class ChatEditMessageTool implements IAgentTool {
  readonly name = 'chat_edit_message';
  readonly destructive = true;
  readonly description =
    'Edit the text of a message the bot sent in this channel. Only messages authored by the bot itself can be edited.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      message_id: {
        type: 'string',
        description: 'The id of a message the bot sent.',
      },
      text: {
        type: 'string',
        description:
          "The replacement text (markdown supported). Discord's 2000-character message limit applies: longer text edits the message with the first part and sends the remaining parts as new messages in the same channel; the result reports which message ids the continuations went to.",
      },
    },
    required: ['message_id', 'text'],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const messageId = safeString(input['message_id']).trim();
    const text = safeString(input['text']);

    if (messageId.length === 0) {
      return { ok: false, content: 'The message_id parameter is required.' };
    }
    if (text.trim().length === 0) {
      return { ok: false, content: 'The text parameter is required.' };
    }

    if (!isConfiguredConversation(context)) {
      return {
        ok: false,
        content: "This channel is outside the bot's configured channels.",
      };
    }

    try {
      const channel = await context.services.discordClient.channels.fetch(
        context.channelId
      );
      if (channel === null || !('messages' in channel)) {
        return { ok: false, content: 'The origin channel is not fetchable.' };
      }

      const message = await channel.messages.fetch(messageId);
      const botId = context.services.discordClient.user?.id;
      if (botId === undefined || message.author?.id !== botId) {
        return {
          ok: false,
          content: 'Only messages the bot sent can be edited.',
        };
      }

      const chunks = await breakIntoChatReplyChunks(text);
      if (chunks.length === 1) {
        await message.edit({
          content: chunks[0] ?? '',
          allowedMentions: { parse: [] },
        });
        return { ok: true, content: `Edited message ${messageId}.` };
      }

      // Oversized edits split: the first part edits the target message and
      // the rest go out as new sends in the same channel. Channels that
      // cannot accept sends fail before the edit applies.
      if (channel.isTextBased() && !channel.isDMBased() && 'send' in channel) {
        await message.edit({
          content: chunks[0] ?? '',
          allowedMentions: { parse: [] },
        });

        const continuationIds: string[] = [];
        try {
          for (const chunk of chunks.slice(1)) {
            const sent = await channel.send({
              content: chunk,
              allowedMentions: { parse: [] },
            });
            if (typeof (sent as { id: unknown }).id === 'string') {
              continuationIds.push((sent as { id: string }).id);
            }
          }
        } catch (error) {
          // The edit itself applied — report the partial state honestly.
          return {
            ok: false,
            content: `Edited message ${messageId}, but the continuation send failed: ${(error as Error).message}`,
          };
        }
        return {
          ok: true,
          content: `Edited message ${messageId} (first of ${chunks.length} parts); continuations sent as message ids: ${continuationIds.join(', ')}.`,
        };
      }

      return {
        ok: false,
        content:
          'This channel type does not accept sends, so oversized edits cannot split; shorten the text.',
      };
    } catch (error) {
      return { ok: false, content: `Edit failed: ${(error as Error).message}` };
    }
  }
}

function safeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
