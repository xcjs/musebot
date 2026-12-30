import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import {
  createServer,
  IncomingMessage,
  Server,
  ServerResponse,
} from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { Message as DiscordMessage } from 'discord.js';

import { BufferEncoding } from '../../enums/BufferEncoding.js';
import { createMockServiceContainer } from '../../test-utils/mockBotServiceContainer.js';
import { LlmRole } from '../clients/llm/enums/LlmRole.js';
import { LlmHttpError } from '../clients/llm/models/LlmHttpError.js';
import { LlmMessage } from '../clients/llm/models/LlmMessage.js';
import { LlmStreamChunk } from '../clients/llm/models/LlmStreamChunk.js';
import { LlmStreamToolCall } from '../clients/llm/models/LlmStreamToolCall.js';
import type { IBotServiceContainer } from '../IBotServiceContainer.js';
import { AgentLoopTask } from './AgentLoopTask.js';
import { breakIntoFinalReplies } from './AgentReplyFormatting.js';
import type { IToolResult } from './tools/IAgentTool.js';

// The agent's final-answer transport (issue #47) shares the chat-mode
// machinery: the formatter (AgentReplyFormatting) always applies a
// fence-aware split at Discord's 2000-char limit — chunk layout is the
// formatter's authority, never the model's. Decision 67's model-proposed
// turn-break markers were removed (unenforceable on streamed finals);
// `<!-- musebot:turn-break -->` and lone `---` lines are ordinary text now.

describe('AgentReplyFormatting (chat-mode splitter reuse)', (): void => {
  it('treats turn-break markers as ordinary text (the proposal mechanism was removed)', async (): Promise<void> => {
    const markerText = 'Before.\n\n<!-- musebot:turn-break -->\n\nAfter.';
    const hrText = 'Paragraph one.\n\n---\n\nParagraph two.';

    const markerReplies = await breakIntoFinalReplies(markerText);
    const hrReplies = await breakIntoFinalReplies(hrText);

    expect(markerReplies).toHaveLength(1);
    expect(markerReplies[0]).toContain('musebot:turn-break');
    expect(hrReplies).toHaveLength(1);
    expect(hrReplies[0]).toContain('---');
  });

  it('hard-splits an oversized message to <=2000-char chunks via the chat-mode split filter', async (): Promise<void> => {
    // 4500 chars, no newline: splitText falls back to a hard cut at 2000.
    const oversized = 'x'.repeat(4500);

    const replies = await breakIntoFinalReplies(oversized);

    expect(replies.length).toBe(3);
    for (const reply of replies) {
      expect(reply.length).toBeLessThanOrEqual(2000);
    }
    expect(replies.join('')).toBe(oversized);
  });

  it('hard-splits at a fence boundary when a chunk would otherwise exceed the limit', async (): Promise<void> => {
    const fence = '```js\n' + 'y'.repeat(1900) + '\n```';
    const text =
      fence + '\n\nTrailing prose after the code fence. ' + 'z'.repeat(400);

    const replies = await breakIntoFinalReplies(text);

    expect(replies.length).toBeGreaterThan(1);
    for (const reply of replies) {
      expect(reply.length).toBeLessThanOrEqual(2000);
    }

    // The oversized fence body survives intact inside one chunk: the cut
    // lands at the newline after the code, and the code-block filter
    // re-opens/closes fences so each chunk stays well-formed.
    expect(
      replies.some(
        (reply) => reply.includes('```js') && reply.includes('y'.repeat(1900))
      )
    ).toBe(true);
    expect(replies.some((reply) => reply.includes('Trailing prose'))).toBe(
      true
    );
  });
});

describe('AgentLoopTask', () => {
  let server: Server;
  let baseUrl: string;
  let requestBodies: string[];
  let scriptedResponses: unknown[];
  let originalFetch: typeof globalThis.fetch;
  let sentReplies: string[];

  beforeEach(async () => {
    requestBodies = [];
    scriptedResponses = [];
    originalFetch = globalThis.fetch;
    sentReplies = [];

    server = createServer(
      (request: IncomingMessage, response: ServerResponse): void => {
        let body = '';
        request.on('data', (chunk: Buffer): void => {
          body += chunk.toString();
        });
        request.on('end', (): void => {
          requestBodies.push(body);
          // One tool call on every turn (default): the loop must stop at the
          // cap. Tests override with a scripted response queue. A queue entry
          // shaped like { __httpStatus: N } answers with that status instead of
          // a JSON body (retry-policy tests).
          const payload =
            scriptedResponses.length > 0
              ? scriptedResponses.shift()
              : {
                  choices: [
                    {
                      message: {
                        content: '',
                        tool_calls: [
                          {
                            id: 'call_0',
                            function: {
                              name: 'echo_tool',
                              arguments: '{"text":"hi"}',
                            },
                          },
                        ],
                      },
                    },
                  ],
                };

          const httpStatus = (payload as { __httpStatus?: number } | null)
            ?.__httpStatus;
          if (typeof httpStatus === 'number') {
            response.statusCode = httpStatus;
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({ error: `synthetic ${httpStatus}` }));
            return;
          }

          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify(payload));
        });
      }
    );

    await new Promise<void>((resolveListen): void => {
      server.listen(0, '127.0.0.1', (): void => {
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/`;
        resolveListen();
      });
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    server.close();
  });

  function makeMessage(): DiscordMessage {
    return {
      author: { id: 'user-1', username: 'tester', displayName: 'Tester' },
      channel: {
        id: 'channel-1',
        send: (): Promise<unknown> => Promise.resolve(undefined),
      },
      guildId: null,
      content: '<@bot> expand my prompt',
      id: 'msg-1',
      channelId: 'channel-1',
      attachments: new Map(),
      mentions: { users: new Map() },
    } as unknown as DiscordMessage;
  }

  function makeServices(
    overrides: Record<string, unknown> = {},
    containerOverrides: Record<string, unknown> = {}
  ): IBotServiceContainer {
    const base = createMockServiceContainer();
    return {
      ...base,
      configurationService: {
        ...base.configurationService,
        botFunction: 'agent',
        llmSystemPrompt: '',
        discordChannels: ['channel-1'],
        discordChannelsDisallowed: [],
        llmAgentMaxIterations: 8,
        ...overrides,
      },
      discordClient: {
        channels: { fetch: (): Promise<unknown> => Promise.resolve(null) },
      },
      llmClient: { host: new URL(baseUrl), hostToken: null },
      ...containerOverrides,
      getLogger: base.getLogger,
      getReplyService: () => ({
        getMessageWithoutBotMentions: (message: DiscordMessage): string =>
          message.content,
        reply: (
          _interaction: unknown,
          reply: { content?: string }
        ): Promise<void> => {
          sentReplies.push(reply.content ?? '');
          return Promise.resolve();
        },
      }),
    } as never;
  }

  it('stops at the iteration cap when the model never stops calling tools', async () => {
    const executed: Array<Record<string, unknown>> = [];
    const echoTool = {
      name: 'echo_tool',
      description: 'echoes its input',
      parameters: { type: 'object' as const, properties: {}, required: [] },
      execute: async (input: Record<string, unknown>): Promise<IToolResult> => {
        executed.push(input);
        await Promise.resolve();
        return { ok: true, content: `echo:${JSON.stringify(input.text)}` };
      },
    };

    const services = makeServices();
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    // Cap = llmAgentMaxIterations (8): one POST per iteration, then the cap notice
    // replays instead of a model answer.
    expect(requestBodies.length).toBe(8);
    expect(sentReplies.join('\n')).toContain('Iteration cap');

    void echoTool;
    void executed;
  }, 30000);

  it('dispatches a real registered tool (skill_list) and replays its result before the final answer', async () => {
    // skill_list walks the instance skills tree (workflows/<botId>/txt2txt/skills)
    // relative to the process CWD.
    // Skills installed in a developer's environment must not leak into this
    // test, so pin the CWD to an ephemeral workspace with no skills tree.
    const originalCwd = process.cwd();
    const workspace = mkdtempSync(join(tmpdir(), 'musebot-agent-loop-test-'));
    process.chdir(workspace);

    try {
      scriptedResponses = [
        {
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call_0',
                    function: { name: 'skill_list', arguments: '{}' },
                  },
                ],
              },
            },
          ],
        },
        {
          choices: [{ message: { content: 'No skill packs installed.' } }],
        },
      ];

      const services = makeServices();

      const task = new AgentLoopTask(services, makeMessage());
      await task.process();

      // Two turns: dispatch + replay + final.
      expect(requestBodies.length).toBe(2);

      const secondRequestBody = JSON.parse(requestBodies[1]) as {
        messages: LlmMessage[];
      };

      const assistantToolMessage = secondRequestBody.messages.find(
        (message) =>
          message.role === LlmRole.Assistant &&
          (message.toolCalls?.length ?? 0) > 0
      );
      expect(assistantToolMessage?.toolCalls).toEqual([
        { id: 'call_0', name: 'skill_list', arguments: {} },
      ]);

      const toolResultMessage = secondRequestBody.messages.find(
        (message) =>
          message.role === LlmRole.Tool && message.toolCallId === 'call_0'
      );
      const toolResult = JSON.parse(toolResultMessage?.content ?? '{}') as {
        tool?: string;
        ok?: boolean;
        result?: string;
      };
      expect(toolResult.tool).toBe('skill_list');
      expect(toolResult.ok).toBe(true);
      expect(toolResult.result).toContain('No skill packs');

      expect(sentReplies).toEqual(['No skill packs installed.']);
    } finally {
      process.chdir(originalCwd);
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 30000);

  it('adds an end-of-turn skill review reminder for a lasting preference and lets the agent save it', async () => {
    const originalCwd = process.cwd();
    const workspace = mkdtempSync(join(tmpdir(), 'musebot-skill-review-test-'));
    process.chdir(workspace);

    try {
      scriptedResponses = [
        {
          choices: [
            {
              message: {
                content: 'Understood — I will keep answers concise.',
              },
            },
          ],
        },
        {
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call_pref',
                    function: {
                      name: 'skill_user_preferences_update',
                      arguments: JSON.stringify({
                        preferences:
                          'Keep answers concise and use short bullet points.',
                      }),
                    },
                  },
                ],
              },
            },
          ],
        },
        {
          choices: [{ message: { content: 'Saved that preference.' } }],
        },
      ];

      const message = makeMessage();
      message.content =
        '<@bot> From now on I prefer concise bullet answers for everything.';
      const services = makeServices();
      const task = new AgentLoopTask(services, message);
      await task.process();

      expect(requestBodies.length).toBe(3);

      const secondRequest = JSON.parse(requestBodies[1]) as {
        messages: LlmMessage[];
      };
      const reminder = secondRequest.messages
        .filter((entry) => entry.role === LlmRole.User)
        .map(
          (entry) =>
            JSON.parse(entry.content) as {
              type?: string;
              instruction?: string;
              userId?: string;
            }
        )
        .find((entry) => entry.type === 'skill_review_reminder');
      expect(reminder).toBeDefined();
      expect(reminder?.userId).toBe('user-1');
      expect(reminder?.instruction).toContain('skill_user_preferences_update');
      expect(reminder?.instruction).toContain('user-preferences');
      expect(reminder?.instruction).toContain('<userId>.md');

      const thirdRequest = JSON.parse(requestBodies[2]) as {
        messages: LlmMessage[];
      };
      const skillResult = thirdRequest.messages.find(
        (entry) =>
          entry.role === LlmRole.Tool && entry.toolCallId === 'call_pref'
      );
      const parsedResult = JSON.parse(skillResult?.content ?? '{}') as {
        tool?: string;
        ok?: boolean;
        result?: string;
      };
      expect(parsedResult.tool).toBe('skill_user_preferences_update');
      expect(parsedResult.ok).toBe(true);
      expect(parsedResult.result).toContain(
        'Saved preferences for the active user'
      );
      const preferencesPath = join(
        workspace,
        'workflows',
        'bot-1',
        'txt2txt',
        'skills',
        'user-preferences',
        'user-1.md'
      );
      expect(existsSync(preferencesPath)).toBe(true);
      expect(readFileSync(preferencesPath, BufferEncoding.UTF8)).toBe(
        'Keep answers concise and use short bullet points.'
      );
      expect(
        existsSync(
          join(
            workspace,
            'workflows',
            'bot-1',
            'txt2txt',
            'skills',
            'user-preferences',
            'SKILL.md'
          )
        )
      ).toBe(true);
      expect(sentReplies).toEqual(['Saved that preference.']);
    } finally {
      process.chdir(originalCwd);
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 30000);

  it('skips the skill review reminder when the turn already updated a skill or preference', async () => {
    const originalCwd = process.cwd();
    const workspace = mkdtempSync(join(tmpdir(), 'musebot-skill-review-skip-'));
    process.chdir(workspace);

    try {
      scriptedResponses = [
        {
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call_pref',
                    function: {
                      name: 'skill_user_preferences_update',
                      arguments: JSON.stringify({
                        preferences: 'Use concise bullet points.',
                      }),
                    },
                  },
                ],
              },
            },
          ],
        },
        {
          choices: [{ message: { content: 'Saved.' } }],
        },
      ];

      const message = makeMessage();
      message.content = '<@bot> From now on I prefer concise answers.';
      const services = makeServices();
      const task = new AgentLoopTask(services, message);
      await task.process();

      expect(requestBodies.length).toBe(2);
      const secondRequest = JSON.parse(requestBodies[1]) as {
        messages: LlmMessage[];
      };
      const reminderCount = secondRequest.messages
        .filter((entry) => entry.role === LlmRole.User)
        .map((entry) => JSON.parse(entry.content) as { type?: string })
        .filter((entry) => entry.type === 'skill_review_reminder').length;
      expect(reminderCount).toBe(0);
      expect(sentReplies).toEqual(['Saved.']);
    } finally {
      process.chdir(originalCwd);
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 30000);

  type ReminderEnvelope = {
    type?: string;
    instruction?: string;
    undelivered?: Array<{ id?: string; requestedBy?: unknown }>;
  };

  // A channel stub that serves both chat_read_message (messages.fetch) and
  // chat_reply (send) with a two-attachment message.
  function makeDeliveryChannelStub(): Record<string, unknown> {
    const messageStub = {
      id: 'msg-1',
      author: { id: 'author-1', username: 'author', displayName: 'Author' },
      createdAt: { toISOString: (): string => '2026-12-16T00:00:00.000Z' },
      content: 'with attachments',
      attachments: new Map([
        [
          'a-1',
          {
            name: 'a.png',
            size: 8,
            contentType: 'image/png',
            url: 'https://example.test/a.png',
          },
        ],
        [
          'a-2',
          {
            name: 'b.png',
            size: 9,
            contentType: 'image/png',
            url: 'https://example.test/b.png',
          },
        ],
      ]),
    };
    return {
      discordClient: {
        channels: {
          fetch: (): Promise<unknown> =>
            Promise.resolve({
              isTextBased: (): boolean => true,
              isDMBased: (): boolean => false,
              send: (): Promise<unknown> => Promise.resolve({ id: 'sent-1' }),
              messages: {
                fetch: (_messageId: string): Promise<unknown> =>
                  Promise.resolve(messageStub),
              },
            }),
        },
      },
    };
  }

  // chat_read_message downloads attachment bytes through the global fetch;
  // every other request (the harness LLM server) passes through untouched.
  function spyAttachmentDownload(): void {
    jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        (input: unknown, init?: RequestInit): Promise<Response> => {
          const url =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.href
                : '';
          if (!url.includes('example.test')) {
            return (
              originalFetch as unknown as (
                url: unknown,
                requestInit?: RequestInit
              ) => Promise<Response>
            )(input, init);
          }

          return Promise.resolve({
            ok: true,
            arrayBuffer: (): Promise<ArrayBuffer> =>
              Promise.resolve(new ArrayBuffer(8)),
          } as unknown as Response);
        }
      );
  }

  // Collects every injected delivery reminder across all captured chat
  // request bodies (user-role envelopes whose content parses to
  // type: 'delivery_reminder').
  function collectReminderBodies(): ReminderEnvelope[] {
    const reminders: ReminderEnvelope[] = [];
    for (const body of requestBodies) {
      let parsed: { messages?: Array<{ role?: string; content?: string }> };
      try {
        parsed = JSON.parse(body) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
      } catch {
        continue;
      }
      for (const message of parsed.messages ?? []) {
        if (message.role !== 'user' || typeof message.content !== 'string') {
          continue;
        }
        try {
          const envelope = JSON.parse(message.content) as ReminderEnvelope;
          if (envelope.type === 'delivery_reminder') {
            reminders.push(envelope);
          }
        } catch {
          continue;
        }
      }
    }
    return reminders;
  }

  function maxRemindersPerRequestBody(): number {
    let maxCount = 0;
    for (const body of requestBodies) {
      let parsed: { messages?: Array<{ role?: string; content?: string }> };
      try {
        parsed = JSON.parse(body) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
      } catch {
        continue;
      }
      let count = 0;
      for (const message of parsed.messages ?? []) {
        if (message.role !== 'user' || typeof message.content !== 'string') {
          continue;
        }
        try {
          const envelope = JSON.parse(message.content) as ReminderEnvelope;
          if (envelope.type === 'delivery_reminder') {
            count++;
          }
        } catch {
          continue;
        }
      }
      maxCount = Math.max(maxCount, count);
    }
    return maxCount;
  }

  function seedTurn(): unknown {
    return {
      choices: [
        {
          message: {
            content: '',
            tool_calls: [
              {
                id: 'call_0',
                function: { name: 'chat_read_message', arguments: '{}' },
              },
            ],
          },
        },
      ],
    };
  }

  it('injects exactly one delivery reminder before a media-free final and delivers after the nudge', async (): Promise<void> => {
    scriptedResponses = [
      seedTurn(),
      { choices: [{ message: { content: 'here is your image' } }] },
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_1',
                  function: {
                    name: 'chat_reply',
                    arguments: '{"text":"","media_ids":["1"]}',
                  },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'all attached' } }] },
    ];

    spyAttachmentDownload();
    const services = makeServices({}, makeDeliveryChannelStub());
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    const reminders = collectReminderBodies();
    expect(reminders[0]?.undelivered).toEqual([
      { id: '1', requestedBy: { userId: 'user-1', username: 'tester' } },
      { id: '2', requestedBy: { userId: 'user-1', username: 'tester' } },
    ]);
    expect(maxRemindersPerRequestBody()).toBe(1);
    expect(reminders.length).toBeGreaterThanOrEqual(1);
    expect(
      sentReplies.filter((reply) => reply === 'all attached')
    ).toHaveLength(1);
  }, 30000);

  it('ends the turn normally when a second final still does not deliver', async (): Promise<void> => {
    scriptedResponses = [
      seedTurn(),
      { choices: [{ message: { content: 'first premature final' } }] },
      {
        choices: [
          { message: { content: 'second premature final: media dropped' } },
        ],
      },
    ];

    spyAttachmentDownload();
    const services = makeServices({}, makeDeliveryChannelStub());
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    const reminders = collectReminderBodies();
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.instruction).toContain(
      'still in the channel media store but were never sent'
    );
    expect(requestBodies).toHaveLength(3);
    expect(sentReplies.join('\n')).toContain('media dropped');
  }, 30000);

  it('does not remind when all media was delivered', async (): Promise<void> => {
    scriptedResponses = [
      seedTurn(),
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_1',
                  function: {
                    name: 'chat_reply',
                    arguments: '{"text":"here","media_ids":["1","2"]}',
                  },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'delivered and done' } }] },
    ];

    spyAttachmentDownload();
    const services = makeServices({}, makeDeliveryChannelStub());
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(collectReminderBodies()).toHaveLength(0);
    expect(sentReplies).toEqual(['delivered and done']);
  }, 30000);

  it('lists every held record in the reminder envelope', async (): Promise<void> => {
    scriptedResponses = [
      seedTurn(),
      { choices: [{ message: { content: 'kept as is' } }] },
      { choices: [{ message: { content: 'dropped on the second final' } }] },
    ];

    spyAttachmentDownload();
    const services = makeServices({}, makeDeliveryChannelStub());
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    const reminders = collectReminderBodies();
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.undelivered).toEqual([
      { id: '1', requestedBy: { userId: 'user-1', username: 'tester' } },
      { id: '2', requestedBy: { userId: 'user-1', username: 'tester' } },
    ]);
  }, 30000);

  it('keeps tool arguments verbatim when the call sets parse_references false', async (): Promise<void> => {
    scriptedResponses = [
      seedTurn(),
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_1',
                  function: {
                    name: 'scratchpad_write',
                    arguments:
                      '{"parse_references":false,"key":"note","value":"keep {{ mediaStore.9.text }} literal"}',
                  },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_2',
                  function: {
                    name: 'scratchpad_read',
                    arguments: '{"key":"note"}',
                  },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'stored verbatim' } }] },
    ];

    spyAttachmentDownload();
    const services = makeServices({}, makeDeliveryChannelStub());
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    const tailBody = JSON.parse(
      requestBodies[requestBodies.length - 1] ?? '{}'
    ) as { messages: LlmMessage[] };
    const resultMessage = tailBody.messages
      .filter((message) => message.role === LlmRole.Tool)
      .find((message) => message.content.includes('"scratchpad_read"'));
    const parsed = JSON.parse(resultMessage?.content ?? '{}') as {
      ok: boolean;
      result: string;
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.result).toContain('keep {{ mediaStore.9.text }} literal');
  }, 30000);

  it('teaches the media delivery contract in the system prompt', async (): Promise<void> => {
    scriptedResponses = [{ choices: [{ message: { content: 'all done' } }] }];

    const services = makeServices();
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    const firstBody = JSON.parse(requestBodies[0]) as {
      messages: Array<{ role: string; content: string }>;
    };
    const systemMessage = firstBody.messages.find(
      (message) => message.role === 'system'
    );
    expect(systemMessage?.content).toContain(
      'stored media persists until media_release removes it'
    );
    expect(systemMessage?.content).not.toContain('musebot:turn-break');
  }, 30000);

  it('posts the final answer instead of a cap notice when the reminder round has no iterations left', async (): Promise<void> => {
    scriptedResponses = [
      seedTurn(),
      {
        choices: [
          { message: { content: 'first premature final: media dropped' } },
        ],
      },
    ];

    spyAttachmentDownload();
    const services = makeServices(
      { llmAgentMaxIterations: 2 },
      makeDeliveryChannelStub()
    );
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(sentReplies.join('\n')).toContain('first premature final');
    expect(sentReplies.join('\n')).not.toContain('Iteration cap');
  }, 30000);

  it('delivers the final reply as one Discord message and leaves turn-break markers as ordinary text', async (): Promise<void> => {
    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content:
                'Part one content.\n\n<!-- musebot:turn-break -->\n\nPart two content.',
            },
          },
        ],
      },
    ];

    const services = makeServices();
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(requestBodies.length).toBe(1);

    // One Discord message; the marker is ordinary text (the proposal
    // mechanism was removed) — no special splitting or stripping.
    expect(sentReplies.length).toBe(1);
    expect(sentReplies[0]).toContain('Part one content.');
    expect(sentReplies[0]).toContain('Part two content.');
    expect(sentReplies[0]).toContain('musebot:turn-break');
    expect(sentReplies[0].length).toBeLessThanOrEqual(2000);
  }, 30000);

  it('hard-splits an oversized final reply (no break proposal) so every chunk fits the Discord limit', async (): Promise<void> => {
    const longLine = 'a'.repeat(900);
    const finalText = [longLine, longLine, longLine].join('\n'); // ~2702 chars

    scriptedResponses = [{ choices: [{ message: { content: finalText } }] }];

    const services = makeServices();
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(requestBodies.length).toBe(1);
    expect(sentReplies.length).toBeGreaterThan(1);

    for (const text of sentReplies) {
      expect(text.length).toBeLessThanOrEqual(2000);
    }

    // Content is preserved across chunks.
    expect(sentReplies.join('\n')).toContain(longLine);
  }, 30000);

  it('retries a turn that failed with 500 and succeeds on the next attempt', async (): Promise<void> => {
    scriptedResponses = [
      { __httpStatus: 500 },
      { choices: [{ message: { content: 'recovered on retry' } }] },
    ];

    const services = makeServices({
      llmAgentTurnRetries: 2,
      llmAgentTurnTimeoutSeconds: 0,
    });

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    // The failed POST re-issued on the same turn instead of consuming an
    // iteration: two requests, one final answer.
    expect(requestBodies.length).toBe(2);
    expect(sentReplies).toEqual(['recovered on retry']);
  }, 30000);

  it('aborts a hung turn at the configured per-turn timeout and retries to success', async (): Promise<void> => {
    const originalFetch = globalThis.fetch;

    // A fetch that never settles until aborted: exercise the AbortController
    // path deterministically (the real timer would need a 120s test).
    const hangingFetch = ((
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      return new Promise<Response>((_resolve, reject): void => {
        init?.signal?.addEventListener(
          'abort',
          (): void => {
            const abortError = new Error('This operation was aborted');
            abortError.name = 'AbortError';
            reject(abortError);
          },
          { once: true }
        );
      });
    }) as unknown as typeof fetch;

    globalThis.fetch = hangingFetch;

    scriptedResponses = [
      { choices: [{ message: { content: 'after timeout' } }] },
    ];

    try {
      const services = makeServices({
        llmAgentTurnRetries: 2,
        llmAgentTurnTimeoutSeconds: 1,
      });

      const task = new AgentLoopTask(services, makeMessage());

      // Restore the real fetch AFTER the first request is dispatched — the
      // hanging fetch consumed the scripted attempt, and the retry uses the
      // real transport against the test server.
      setTimeout((): void => {
        globalThis.fetch = originalFetch;
      }, 200);

      await task.process();

      expect(requestBodies.length).toBe(1);
      expect(sentReplies).toEqual(['after timeout']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }, 30000);

  it('notifies the user and stops typing when a turn times out with retries exhausted', async (): Promise<void> => {
    const originalFetch = globalThis.fetch;
    const hangingFetch = ((
      _input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      return new Promise<Response>((_resolve, reject): void => {
        init?.signal?.addEventListener(
          'abort',
          (): void => {
            const abortError = new Error('This operation was aborted');
            abortError.name = 'AbortError';
            reject(abortError);
          },
          { once: true }
        );
      });
    }) as unknown as typeof fetch;
    globalThis.fetch = hangingFetch;

    try {
      const stopTyping = jest.fn();
      const services = makeServices(
        { llmAgentTurnRetries: 0, llmAgentTurnTimeoutSeconds: 1 },
        {
          typingService: {
            startTyping: jest.fn(() => Promise.resolve()),
            stopTyping,
          } as never,
        }
      );

      const task = new AgentLoopTask(services, makeMessage());
      await task.process();

      expect(requestBodies).toHaveLength(0);
      expect(sentReplies).toEqual([
        '⚠️ This request took too long and was cancelled. Please try again.',
      ]);
      expect(stopTyping).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }, 30000);

  it('does not retry a 400 turn but notifies the agent internally and continues', async (): Promise<void> => {
    scriptedResponses = [
      { __httpStatus: 400 },
      { choices: [{ message: { content: 'recovered after client error' } }] },
    ];

    const services = makeServices({
      llmAgentTurnRetries: 2,
      llmAgentTurnTimeoutSeconds: 0,
    });

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    // One failed attempt (non-retryable) plus the recovery turn — no retry.
    expect(requestBodies.length).toBe(2);
    const retryBody = JSON.parse(requestBodies[1]) as {
      messages: Array<{ role: string; content: string }>;
    };
    const notification = retryBody.messages.find(
      (message) =>
        message.role === 'user' && message.content.includes('"turn_error"')
    );
    expect(notification).toBeDefined();
    expect(notification?.content).toContain('LLM host returned 400');
    expect(sentReplies).toEqual(['recovered after client error']);
  }, 30000);

  type AgentContextEnvelope = {
    type?: string;
    id?: string;
    tool?: string;
    ok?: boolean;
    result?: string;
    jobId?: string;
    kind?: string;
    status?: string;
    resultStoreIds?: string[];
    requester?: Record<string, unknown>;
    instruction?: string;
    from?: string;
    userId?: string;
    text?: string;
  };

  function requestEnvelopes(bodyIndex: number): AgentContextEnvelope[] {
    const parsed = JSON.parse(requestBodies[bodyIndex]) as {
      messages?: Array<{ role?: string; content?: string }>;
    };
    const envelopes: AgentContextEnvelope[] = [];
    for (const message of parsed.messages ?? []) {
      if (message.role !== 'user' || typeof message.content !== 'string') {
        continue;
      }
      try {
        const envelope = JSON.parse(message.content) as AgentContextEnvelope;
        if (envelope !== null && typeof envelope === 'object') {
          envelopes.push(envelope);
        }
      } catch {
        continue;
      }
    }
    return envelopes;
  }

  function toolResults(bodyIndex: number): AgentContextEnvelope[] {
    const parsed = JSON.parse(requestBodies[bodyIndex]) as {
      messages?: LlmMessage[];
    };
    const toolNames = new Map<string, string>();
    const results: AgentContextEnvelope[] = [];
    for (const message of parsed.messages ?? []) {
      if (message.role === LlmRole.Assistant) {
        for (const call of message.toolCalls ?? []) {
          toolNames.set(call.id, call.name);
        }
      }
      if (
        message.role === LlmRole.Tool &&
        typeof message.content === 'string'
      ) {
        try {
          const payload = JSON.parse(message.content) as {
            tool?: string;
            ok?: boolean;
            result?: string;
          };
          results.push({
            type: 'tool_result',
            id: message.toolCallId,
            tool: payload.tool ?? toolNames.get(message.toolCallId ?? ''),
            ok: payload.ok,
            result: payload.result,
          });
        } catch {
          continue;
        }
      }
    }
    return results;
  }

  it('resolves mediaStore and scratchpad template references in tool arguments before dispatch', async (): Promise<void> => {
    const services = makeServices();
    const store = services.agentMediaStore.getChannelHandle('channel-1');
    expect(
      store.register({
        id: '1',
        filename: 'note.txt',
        contentType: 'text/plain',
        bytes: Buffer.from('hello media'),
        sourceTool: 'test',
        sourceDetail: {},
        delivered: true,
      })
    ).toBeNull();

    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_write',
                  function: {
                    name: 'scratchpad_write',
                    arguments: JSON.stringify({
                      key: 'plan',
                      value: 'step one',
                    }),
                  },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_media_text',
                  function: {
                    name: 'encoding_base64',
                    arguments: JSON.stringify({
                      mode: 'encode',
                      text: '{{ mediaStore.1.text }}',
                    }),
                  },
                },
                {
                  id: 'call_scratchpad',
                  function: {
                    name: 'encoding_base64',
                    arguments: JSON.stringify({
                      mode: 'encode',
                      text: '{{ scratchpad.plan }}',
                    }),
                  },
                },
                {
                  id: 'call_accessors',
                  function: {
                    name: 'encoding_url',
                    arguments: JSON.stringify({
                      mode: 'encode',
                      text: '{{ mediaStore.1.filename }} {{ mediaStore.1.contentType }} {{ mediaStore.1.size }}',
                    }),
                  },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'templated done' } }] },
    ];

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(requestBodies).toHaveLength(3);
    expect(toolResults(2)).toEqual([
      {
        type: 'tool_result',
        id: 'call_write',
        tool: 'scratchpad_write',
        ok: true,
        result: expect.stringContaining(
          "Wrote scratchpad note 'plan' (8 chars)."
        ),
      },
      {
        type: 'tool_result',
        id: 'call_media_text',
        tool: 'encoding_base64',
        ok: true,
        result: Buffer.from('hello media').toString('base64'),
      },
      {
        type: 'tool_result',
        id: 'call_scratchpad',
        tool: 'encoding_base64',
        ok: true,
        result: Buffer.from('step one').toString('base64'),
      },
      {
        type: 'tool_result',
        id: 'call_accessors',
        tool: 'encoding_url',
        ok: true,
        result: 'note.txt%20text%2Fplain%2011',
      },
    ]);
    expect(sentReplies).toEqual(['templated done']);
  }, 30000);

  it('returns tool_result errors without dispatching when a template reference is missing', async (): Promise<void> => {
    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_missing_media',
                  function: {
                    name: 'encoding_base64',
                    arguments: JSON.stringify({
                      mode: 'encode',
                      text: '{{ mediaStore.99.text }}',
                    }),
                  },
                },
                {
                  id: 'call_missing_scratchpad',
                  function: {
                    name: 'scratchpad_read',
                    arguments: JSON.stringify({
                      key: '{{ scratchpad.missing }}',
                    }),
                  },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'missing refs handled' } }] },
    ];

    const services = makeServices();
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(toolResults(1)).toEqual([
      {
        type: 'tool_result',
        id: 'call_missing_media',
        tool: 'encoding_base64',
        ok: false,
        result:
          'Media id 99 is not held in memory (see media_list). No media is currently held in this channel.',
      },
      {
        type: 'tool_result',
        id: 'call_missing_scratchpad',
        tool: 'scratchpad_read',
        ok: false,
        result:
          "Scratchpad note 'missing' does not exist. The scratchpad is empty.",
      },
    ]);
  }, 30000);

  it('rejects malformed tool arguments without executing the tool', async (): Promise<void> => {
    const services = makeServices();
    const scratchpad =
      services.agentMediaStore.getConversationScratchpad('channel-1');
    scratchpad.set('plan', 'keep me');

    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_bad_json',
                  function: {
                    name: 'scratchpad_clear',
                    arguments: '{not json',
                  },
                },
                {
                  id: 'call_array_args',
                  function: { name: 'scratchpad_clear', arguments: '["plan"]' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'malformed handled' } }] },
    ];

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    const results = toolResults(1);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      type: 'tool_result',
      id: 'call_bad_json',
      tool: 'scratchpad_clear',
      ok: false,
    });
    expect(results[0]?.result).toContain(
      "Invalid arguments for tool 'scratchpad_clear'"
    );
    expect(results[0]?.result).toContain('Invalid JSON');
    expect(results[1]).toMatchObject({
      type: 'tool_result',
      id: 'call_array_args',
      tool: 'scratchpad_clear',
      ok: false,
    });
    expect(results[1]?.result).toContain(
      'Expected a JSON object, received an array'
    );
    expect(scratchpad.get('plan')).toBe('keep me');
    expect(sentReplies).toEqual(['malformed handled']);
  }, 30000);

  it('suggests the closest tool name for an unknown tool call', async (): Promise<void> => {
    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_typo',
                  function: { name: 'scratchpad_red', arguments: '{}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'typo handled' } }] },
    ];

    await new AgentLoopTask(makeServices(), makeMessage()).process();

    const results = toolResults(1);
    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe('call_typo');
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.result).toBe(
      "Unknown tool 'scratchpad_red'. Did you mean 'scratchpad_read'?"
    );
  }, 30000);

  it('skips template resolution for tool rawParameters', async (): Promise<void> => {
    const services = makeServices();
    const store = services.agentMediaStore.getChannelHandle('channel-1');
    expect(
      store.register({
        id: '1',
        filename: 'note.txt',
        contentType: 'text/plain',
        bytes: Buffer.from('expanded'),
        sourceTool: 'test',
        sourceDetail: {},
        delivered: true,
      })
    ).toBeNull();

    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_json',
                  function: {
                    name: 'encoding_json',
                    arguments: JSON.stringify({
                      mode: 'encode',
                      text: '{{ mediaStore.1.text }}',
                    }),
                  },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'raw done' } }] },
    ];

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(toolResults(1)).toEqual([
      {
        type: 'tool_result',
        id: 'call_json',
        tool: 'encoding_json',
        ok: true,
        result: '"{{ mediaStore.1.text }}"',
      },
    ]);
  }, 30000);

  it('returns early on an event turn when no job events are pending', async (): Promise<void> => {
    const services = makeServices();
    const peekSpy = jest.spyOn(services.agentMediaStore, 'peekJobEvents');

    const task = new AgentLoopTask(services, makeMessage(), {
      eventTurn: true,
    });
    await task.process();

    expect(peekSpy).toHaveBeenCalledWith('channel-1');
    expect(requestBodies).toEqual([]);
    expect(sentReplies).toEqual([]);
  }, 30000);

  it('drains pending job events into a normal turn with job_event_note context', async (): Promise<void> => {
    const services = makeServices();
    services.agentMediaStore.appendJobEvent('channel-1', {
      jobId: 'job-1',
      kind: 'txt2img',
      status: 'completed',
      resultStoreIds: ['1'],
      requester: {
        botId: 'bot-1',
        channelId: 'channel-1',
        userId: 'user-1',
        username: 'tester',
      },
    });
    services.agentMediaStore.appendJobEvent('channel-1', {
      jobId: 'job-2',
      kind: 'txt2vid',
      status: 'failed',
      resultStoreIds: [],
      error: 'render failed',
      requester: {
        botId: 'bot-1',
        channelId: 'channel-1',
        userId: 'user-1',
        username: 'tester',
      },
    });

    scriptedResponses = [
      { choices: [{ message: { content: 'job events acknowledged' } }] },
    ];

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(services.agentMediaStore.peekJobEvents('channel-1')).toEqual([]);
    expect(requestBodies).toHaveLength(1);

    const envelopes = requestEnvelopes(0);
    expect(envelopes.map((envelope) => envelope.type)).toEqual([
      'job_event',
      'job_event',
      'job_event_note',
      'user_message',
    ]);
    expect(envelopes[0]).toMatchObject({
      type: 'job_event',
      jobId: 'job-1',
      kind: 'txt2img',
      status: 'completed',
      resultStoreIds: ['1'],
      requester: {
        botId: 'bot-1',
        channelId: 'channel-1',
        userId: 'user-1',
        username: 'tester',
      },
    });
    expect(envelopes[1]).toMatchObject({
      type: 'job_event',
      jobId: 'job-2',
      kind: 'txt2vid',
      status: 'failed',
      resultStoreIds: [],
      error: 'render failed',
    });
    expect(envelopes[2]?.instruction).toContain('{{ mediaStore.<id>.* }}');
    expect(envelopes[3]).toMatchObject({
      type: 'user_message',
      from: 'tester',
      userId: 'user-1',
      text: '<@bot> expand my prompt',
    });
    expect(sentReplies).toEqual(['job events acknowledged']);
  }, 30000);

  it('executes an event turn with only the drained synthetic event context', async (): Promise<void> => {
    const services = makeServices();
    services.agentMediaStore.appendJobEvent('channel-1', {
      jobId: 'job-1',
      kind: 'txt2img',
      status: 'completed',
      resultStoreIds: ['1'],
      requester: {
        botId: 'bot-1',
        channelId: 'channel-1',
        userId: 'user-1',
        username: 'tester',
      },
    });

    scriptedResponses = [
      { choices: [{ message: { content: 'event turn complete' } }] },
    ];

    const task = new AgentLoopTask(services, makeMessage(), {
      eventTurn: true,
    });
    await task.process();

    expect(services.agentMediaStore.peekJobEvents('channel-1')).toEqual([]);
    expect(requestBodies).toHaveLength(1);

    const envelopes = requestEnvelopes(0);
    expect(envelopes.map((envelope) => envelope.type)).toEqual([
      'job_request',
      'job_event',
      'job_event_note',
    ]);
    expect(envelopes[0]).toMatchObject({
      type: 'job_request',
      from: 'tester',
      userId: 'user-1',
      text: '<@bot> expand my prompt',
    });
    expect(envelopes[1]).toMatchObject({
      type: 'job_event',
      jobId: 'job-1',
      kind: 'txt2img',
      status: 'completed',
      resultStoreIds: ['1'],
    });
    expect(envelopes[2]?.instruction).toContain(
      'Use {{ mediaStore.<id>.* }} templates'
    );
    expect(envelopes.some((envelope) => envelope.type === 'user_message')).toBe(
      false
    );
    expect(sentReplies).toEqual(['event turn complete']);
  }, 30000);

  it('rejects destructive tools when the caller lacks a configured role', async (): Promise<void> => {
    const services = makeServices(
      { agentDestructiveToolRoleIds: ['mod-role'] },
      {
        discordClient: {
          channels: { fetch: (): Promise<unknown> => Promise.resolve(null) },
          guilds: {
            fetch: (): Promise<unknown> =>
              Promise.resolve({
                members: {
                  fetch: (): Promise<unknown> =>
                    Promise.resolve({ roles: { cache: new Map() } }),
                },
              }),
          },
        },
      }
    );
    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_0',
                  function: { name: 'scratchpad_clear', arguments: '{}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'done' } }] },
    ];
    const message = {
      ...makeMessage(),
      guildId: 'guild-1',
    } as unknown as DiscordMessage;

    await new AgentLoopTask(services, message).process();

    const payload = JSON.parse(requestBodies[1] ?? '{}') as {
      messages: LlmMessage[];
    };
    const results = payload.messages
      .filter((entry) => entry.role === LlmRole.Tool)
      .map((entry) => {
        try {
          return JSON.parse(entry.content) as {
            ok?: boolean;
            result?: string;
          };
        } catch {
          return null;
        }
      })
      .filter(
        (entry): entry is { ok?: boolean; result?: string } => entry !== null
      );
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.result).toContain(
      'requires one of the configured moderator roles'
    );
  }, 30000);

  it('allows destructive tools when the caller holds a configured role', async (): Promise<void> => {
    const services = makeServices(
      { agentDestructiveToolRoleIds: ['mod-role'] },
      {
        discordClient: {
          channels: { fetch: (): Promise<unknown> => Promise.resolve(null) },
          guilds: {
            fetch: (): Promise<unknown> =>
              Promise.resolve({
                members: {
                  fetch: (): Promise<unknown> =>
                    Promise.resolve({
                      roles: {
                        cache: new Map([['mod-role', { id: 'mod-role' }]]),
                      },
                    }),
                },
              }),
          },
        },
      }
    );
    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_0',
                  function: { name: 'scratchpad_clear', arguments: '{}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'done' } }] },
    ];
    const message = {
      ...makeMessage(),
      guildId: 'guild-1',
    } as unknown as DiscordMessage;

    await new AgentLoopTask(services, message).process();

    const payload = JSON.parse(requestBodies[1] ?? '{}') as {
      messages: LlmMessage[];
    };
    const results = payload.messages
      .filter((entry) => entry.role === LlmRole.Tool)
      .map((entry) => {
        try {
          return JSON.parse(entry.content) as {
            ok?: boolean;
            result?: string;
          };
        } catch {
          return null;
        }
      })
      .filter(
        (entry): entry is { ok?: boolean; result?: string } => entry !== null
      );
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.result).toContain('Cleared scratchpad');
  }, 30000);

  it('rejects write tools when the caller lacks a configured writer role', async (): Promise<void> => {
    const services = makeServices(
      { agentWriteToolRoleIds: ['writer-role'] },
      {
        discordClient: {
          channels: { fetch: (): Promise<unknown> => Promise.resolve(null) },
          guilds: {
            fetch: (): Promise<unknown> =>
              Promise.resolve({
                members: {
                  fetch: (): Promise<unknown> =>
                    Promise.resolve({ roles: { cache: new Map() } }),
                },
              }),
          },
        },
      }
    );
    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_0',
                  function: {
                    name: 'skill_create',
                    arguments: '{"name":"x","body":"y"}',
                  },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'done' } }] },
    ];
    const message = {
      ...makeMessage(),
      guildId: 'guild-1',
    } as unknown as DiscordMessage;

    await new AgentLoopTask(services, message).process();

    const payload = JSON.parse(requestBodies[1] ?? '{}') as {
      messages: LlmMessage[];
    };
    const result = payload.messages
      .filter((entry) => entry.role === LlmRole.Tool)
      .map((entry) => {
        try {
          return JSON.parse(entry.content) as {
            ok?: boolean;
            result?: string;
          };
        } catch {
          return null;
        }
      })
      .find((entry) => entry !== null);
    expect(result?.ok).toBe(false);
    expect(result?.result).toContain(
      'requires one of the configured writer roles'
    );
  }, 30000);

  it('keeps pending job events when an event turn fails to reply', async (): Promise<void> => {
    const services = makeServices();
    services.agentMediaStore.appendJobEvent('channel-1', {
      jobId: 'job-retry',
      kind: 'comfyui_render',
      status: 'completed',
      resultStoreIds: ['1'],
    });
    (
      services as unknown as { getReplyService: () => unknown }
    ).getReplyService = (): {
      getMessageWithoutBotMentions: (message: DiscordMessage) => string;
      reply: () => Promise<void>;
    } => ({
      getMessageWithoutBotMentions: (message: DiscordMessage): string =>
        message.content,
      reply: (): Promise<void> =>
        Promise.reject(new Error('Discord unavailable')),
    });
    scriptedResponses = [
      { choices: [{ message: { content: 'event answer' } }] },
    ];

    await new AgentLoopTask(services, makeMessage(), {
      eventTurn: true,
    }).process();

    expect(services.agentMediaStore.peekJobEvents('channel-1')).toHaveLength(1);
  }, 30000);

  it('injects recent channel messages before the current user message', async (): Promise<void> => {
    const message = makeMessage() as unknown as {
      channel: Record<string, unknown>;
    };
    message.channel['messages'] = {
      fetch: (): Promise<Map<string, unknown>> =>
        Promise.resolve(
          new Map<string, unknown>([
            [
              'msg-0',
              {
                id: 'msg-0',
                author: { id: 'user-2', username: 'alice' },
                content: 'earlier message',
                createdTimestamp: 1000,
              },
            ],
            [
              'msg-1',
              {
                id: 'msg-1',
                author: { id: 'user-1', username: 'tester' },
                content: '<@bot> expand my prompt',
                createdTimestamp: 2000,
              },
            ],
          ])
        ),
    };
    scriptedResponses = [{ choices: [{ message: { content: 'done' } }] }];

    await new AgentLoopTask(
      makeServices(),
      message as unknown as DiscordMessage
    ).process();

    const payload = JSON.parse(requestBodies[0] ?? '{}') as {
      messages: LlmMessage[];
    };
    const envelopes = payload.messages
      .filter((entry) => entry.role === LlmRole.User)
      .map(
        (entry) =>
          JSON.parse(entry.content) as {
            type?: string;
            messages?: Array<{
              author?: string;
              userId?: string;
              text?: string;
            }>;
          }
      );
    const recent = envelopes.find((entry) => entry.type === 'recent_channel');
    expect(recent?.messages).toEqual([
      expect.objectContaining({
        author: 'alice',
        userId: 'user-2',
        text: 'earlier message',
      }),
    ]);
  }, 30000);

  it('executes consecutive parallel-safe calls and preserves tool result order', async (): Promise<void> => {
    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_0',
                  function: {
                    name: 'math_calculate',
                    arguments: '{"expression":"1+1"}',
                  },
                },
                {
                  id: 'call_1',
                  function: { name: 'time_now', arguments: '{}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'done' } }] },
    ];

    await new AgentLoopTask(makeServices(), makeMessage()).process();

    const payload = JSON.parse(requestBodies[1] ?? '{}') as {
      messages: LlmMessage[];
    };
    const results = payload.messages
      .filter((entry) => entry.role === LlmRole.Tool)
      .map((entry) => {
        try {
          return JSON.parse(entry.content) as {
            tool?: string;
            ok?: boolean;
            result?: string;
          };
        } catch {
          return null;
        }
      })
      .filter(
        (
          entry
        ): entry is {
          tool?: string;
          ok?: boolean;
          result?: string;
        } => entry !== null
      );
    expect(results).toHaveLength(2);
    expect(results[0]?.tool).toBe('math_calculate');
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.result).toContain('= 2');
    expect(results[1]?.tool).toBe('time_now');
    expect(results[1]?.ok).toBe(true);
  }, 30000);

  // ---- Streaming (Decision 83, bots[].llm.streamsResponse) ----------------
  //
  // Streamed turns transport through llmClient.streamChatTurn (never the raw
  // POST server), render through the streaming reply service (content
  // batches append into its accumulator, status views are display-only),
  // and a streamed final answer is not re-posted through #replyFinal.

  function contentChunk(content: string): LlmStreamChunk {
    return { content, done: false };
  }

  function toolCallChunk(toolCalls: LlmStreamToolCall[]): LlmStreamChunk {
    return { content: '', done: false, toolCalls };
  }

  function doneChunk(): LlmStreamChunk {
    return { content: '', done: true };
  }

  interface StreamedEntry {
    waitMs?: number;
    chunk: LlmStreamChunk;
  }

  function makeStreamedExchange(entries: StreamedEntry[]): unknown {
    return {
      exchange: {
        response: (async function* (): AsyncGenerator<LlmStreamChunk> {
          for (const entry of entries) {
            if (entry.waitMs !== undefined) {
              await new Promise((resolve) => setTimeout(resolve, entry.waitMs));
            }

            yield entry.chunk;
          }
        })(),
      },
      data: [],
    };
  }

  function makeStreamedExchangeFromGenerator(
    response: AsyncIterable<LlmStreamChunk>
  ): unknown {
    return { exchange: { response }, data: [] };
  }

  // Transient streaming-reply service fake: records content flushes (the
  // batch argument plus live/done) and display-only status views. Content
  // accumulation itself lives in the real service; the loop under test only
  // hands it batches, so batch-level recording captures the loop behavior
  // (holds, pacing, done flushes) exactly.
  function makeStreamingService(
    streamBatches: string[],
    statusViews: string[]
  ): Record<string, unknown> {
    return {
      reply: (
        _message: unknown,
        batch: string,
        done: boolean
      ): Promise<unknown[]> => {
        streamBatches.push(`${batch}|${done ? 'done' : 'live'}`);
        return Promise.resolve([]);
      },
      showStatus: (_message: unknown, view: string): Promise<void> => {
        statusViews.push(view);
        return Promise.resolve();
      },
      beginTurn: (): void => {
        streamBatches.push('__begin_turn__');
      },
      resetAccumulation: (): void => {
        streamBatches.push('__reset__');
      },
      clearState: (): void => {
        streamedCleared = true;
      },
    };
  }

  let streamedCleared = false;

  function makeStreamedServices(
    streamChatTurn: jest.Mock,
    streamBatches: string[],
    statusViews: string[],
    overrides: Record<string, unknown> = {}
  ): IBotServiceContainer {
    return makeServices(
      {
        llmStreamsResponse: true,
        ...overrides,
      },
      {
        llmStreamingReplyService: makeStreamingService(
          streamBatches,
          statusViews
        ),
        llmClient: {
          host: new URL(baseUrl),
          hostToken: null,
          model: 'test-model',
          streamChatTurn,
        },
      }
    );
  }

  it('streams a final tool-less turn through the pipeline without re-posting it', async (): Promise<void> => {
    // The raw POST server would answer a fallback attempt; assert it is
    // never reached: the whole turn is streamed end-to-end.
    scriptedResponses = [
      { choices: [{ message: { content: 'non-streamed fallback' } }] },
    ];

    const streamBatches: string[] = [];
    const statusViews: string[] = [];
    const streamChatTurn = jest.fn((): unknown =>
      makeStreamedExchange([
        { chunk: contentChunk('Hello ') },
        // A pacing gap wide enough for a live flush (MaxStreamingEditsPerSecond
        // is 1 → minimumEditIntervalMs is 1000ms).
        { chunk: contentChunk('streamed world.'), waitMs: 1050 },
        { chunk: doneChunk() },
      ])
    );

    const services = makeStreamedServices(
      streamChatTurn,
      streamBatches,
      statusViews
    );

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(streamChatTurn).toHaveBeenCalledTimes(1);
    // The trailing-whitespace hold pushed 'Hello ' into the next batch,
    // which then flushed live; the done flush runs with the reset batch.
    expect(streamBatches).toEqual(['Hello streamed world.|live', '|done']);
    expect(statusViews).toEqual(['🧠 *Thinking…*']);
    expect(streamedCleared).toBe(false);
    // The streamed final is delivered inline: #replyFinal does not run.
    expect(sentReplies).toEqual([]);
    expect(requestBodies).toEqual([]);
  }, 30000);

  it('assembles streamed tool_call fragments and shows the tool status while tools run', async (): Promise<void> => {
    // skill_list walks the instance skills tree relative to the process CWD —
    // pin an ephemeral workspace with no skills tree for a clean result.
    const originalCwd = process.cwd();
    const workspace = mkdtempSync(join(tmpdir(), 'musebot-agent-loop-test-'));
    process.chdir(workspace);

    const streamBatches: string[] = [];
    const statusViews: string[] = [];
    const fragments: LlmStreamToolCall[] = [
      { index: 0, id: 'call_sk', name: 'skill_list', argumentsDelta: '{"det' },
      { index: 0, argumentsDelta: 'ail": "all"}' },
    ];
    const streamChatTurn = jest
      .fn()
      .mockImplementationOnce((): unknown =>
        makeStreamedExchange([
          { chunk: toolCallChunk(fragments) },
          { chunk: doneChunk() },
        ])
      )
      .mockImplementationOnce((): unknown =>
        makeStreamedExchange([
          { chunk: contentChunk('No skill packs installed.'), waitMs: 1 },
          { chunk: doneChunk() },
        ])
      );

    try {
      const services = makeStreamedServices(
        streamChatTurn,
        streamBatches,
        statusViews
      );
      const task = new AgentLoopTask(services, makeMessage());
      await task.process();

      expect(streamChatTurn).toHaveBeenCalledTimes(2);

      // Display-only status substituted in place of the live tail after the
      // streamed tool-call turn, before the tools execute.
      expect(statusViews).toEqual([
        '🧠 *Thinking…*',
        '🛠️ *Running skill_list…*',
        '🧠 *Thinking…*',
      ]);

      // The fragments folded by index into the dispatched call (parsed args
      // replay to the model on the next streamed turn).
      const secondTurnMessages = streamChatTurn.mock
        .calls[1][0] as LlmMessage[];
      const replay = secondTurnMessages.filter(
        (message) =>
          message.toolCalls !== undefined && message.toolCalls.length > 0
      );

      expect(replay).toHaveLength(1);
      expect(replay[0]?.toolCalls).toEqual([
        { id: 'call_sk', name: 'skill_list', arguments: { detail: 'all' } },
      ]);

      // Turn 2 is the streamed final, delivered inline (single done flush
      // after the pacing hold); #replyFinal does not run. beginTurn separates
      // the second iteration from any earlier streamed content.
      expect(streamBatches).toEqual([
        '__begin_turn__',
        'No skill packs installed.|done',
      ]);
      expect(sentReplies).toEqual([]);
      expect(streamedCleared).toBe(false);
    } finally {
      process.chdir(originalCwd);
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 30000);

  it('appends streamed content across iterations into one answer without resetting the accumulator', async (): Promise<void> => {
    // skill_list walks the instance skills tree relative to the process CWD —
    // pin an ephemeral workspace with no skills tree for a clean result.
    const originalCwd = process.cwd();
    const workspace = mkdtempSync(join(tmpdir(), 'musebot-agent-loop-test-'));
    process.chdir(workspace);

    const streamBatches: string[] = [];
    const statusViews: string[] = [];
    const streamChatTurn = jest
      .fn()
      .mockImplementationOnce((): unknown =>
        makeStreamedExchange([
          { chunk: contentChunk('Part A ') },
          {
            chunk: toolCallChunk([
              {
                index: 0,
                id: 'call_sk',
                name: 'skill_list',
                argumentsDelta: '{}',
              },
            ]),
          },
          { chunk: doneChunk() },
        ])
      )
      .mockImplementationOnce((): unknown =>
        makeStreamedExchange([
          { chunk: contentChunk('Part B'), waitMs: 1050 },
          { chunk: doneChunk() },
        ])
      );

    try {
      const services = makeStreamedServices(
        streamChatTurn,
        streamBatches,
        statusViews
      );
      const task = new AgentLoopTask(services, makeMessage());
      await task.process();

      expect(streamChatTurn).toHaveBeenCalledTimes(2);
      // Turn 1: the trailing-whitespace hold delays the batch, so 'Part A '
      // flushes at done. Turn 2 runs a paced live flush of its own content,
      // then the done flush with the reset batch. No resetAccumulation ever
      // happens in between (no '__reset__' entries): the real service
      // accumulates turn 1's answer and turn 2 appends onto it.
      expect(streamBatches).toEqual([
        'Part A |done',
        '__begin_turn__',
        'Part B|live',
        '|done',
      ]);
      expect(statusViews).toEqual([
        '🧠 *Thinking…*',
        '🛠️ *Running skill_list…*',
        '🧠 *Thinking…*',
      ]);
      expect(streamedCleared).toBe(false);

      // The turn-2 replay carries turn 1's streamed text as the assistant
      // turn — the loop's answer continuity across a streamed iteration.
      const secondTurnMessages = streamChatTurn.mock
        .calls[1][0] as LlmMessage[];
      const assistantPart = secondTurnMessages
        .filter((message) => message.role === LlmRole.Assistant)
        .map((message) => message.content)
        .join('');

      expect(assistantPart).toContain('Part A ');
    } finally {
      process.chdir(originalCwd);
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 30000);

  it('does not render reasoning in agent turns; the answer streams as it arrives', async (): Promise<void> => {
    const streamBatches: string[] = [];
    const statusViews: string[] = [];
    // Pacing: MaxStreamingEditsPerSecond is 1 → minimumEditIntervalMs is
    // 1000ms. Reasoning-only chunks render nothing in agent turns (reasoning
    // views stay chat-mode-only); the answer chunk after a wide gap flushes
    // live onto the live tail.
    const streamChatTurn = jest.fn((): unknown =>
      makeStreamedExchange([
        {
          chunk: {
            content: '',
            done: false,
            reasoning: 'I should list the skills first.',
          },
        },
        {
          chunk: {
            content: '',
            done: false,
            reasoning: 'Still thinking about it.',
          },
          waitMs: 1050,
        },
        { chunk: contentChunk('Final answer text.'), waitMs: 1050 },
        { chunk: doneChunk() },
      ])
    );

    const services = makeStreamedServices(
      streamChatTurn,
      streamBatches,
      statusViews
    );
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    // Reasoning deltas are held: no status line, no reply, no pacing spend.
    expect(statusViews).toEqual(['🧠 *Thinking…*']);

    // The answer flushes live at its wide gap, then the done flush runs.
    expect(streamBatches).toEqual(['Final answer text.|live', '|done']);
  }, 30000);

  it('falls back to the non-streamed transport when the stream fails with nothing visible', async (): Promise<void> => {
    scriptedResponses = [
      { choices: [{ message: { content: 'non-streamed fallback answer' } }] },
    ];

    const streamBatches: string[] = [];
    const statusViews: string[] = [];
    const streamChatTurn = jest.fn((): unknown =>
      Promise.reject(
        new LlmHttpError(
          500,
          'The LLM API at http://x/v1/chat/completions responded with status 500'
        )
      )
    );

    // Retries: 0 — a single setup failure exhausts the budget immediately.
    const services = makeStreamedServices(
      streamChatTurn,
      streamBatches,
      statusViews,
      { llmAgentTurnRetries: 0 }
    );

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(streamChatTurn).toHaveBeenCalledTimes(1);

    // The retry loop ran against the raw POST transport and got the final.
    expect(requestBodies.length).toBe(1);
    expect(JSON.parse(requestBodies[0])).toMatchObject({ model: 'test-model' });
    expect(sentReplies).toEqual(['non-streamed fallback answer']);
    expect(streamBatches).toEqual([]);
  }, 30000);

  it('does not retry a non-retryable streamed 4xx and falls back to non-streamed transport', async (): Promise<void> => {
    scriptedResponses = [
      { choices: [{ message: { content: 'fallback after stream 400' } }] },
    ];
    const streamBatches: string[] = [];
    const statusViews: string[] = [];
    const streamChatTurn = jest.fn((): unknown =>
      Promise.reject(
        new LlmHttpError(400, 'The LLM API responded with status 400')
      )
    );

    const services = makeStreamedServices(
      streamChatTurn,
      streamBatches,
      statusViews,
      { llmAgentTurnRetries: 2, llmAgentTurnTimeoutSeconds: 0 }
    );

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(streamChatTurn).toHaveBeenCalledTimes(1);
    expect(requestBodies.length).toBe(1);
    expect(sentReplies).toEqual(['fallback after stream 400']);
  }, 30000);

  it('retries an invisible streamed turn failure and succeeds on the next attempt', async (): Promise<void> => {
    const streamBatches: string[] = [];
    const statusViews: string[] = [];
    const abortError = new Error('This operation was aborted');
    abortError.name = 'AbortError';

    const streamChatTurn = jest
      .fn()
      .mockImplementationOnce((): unknown => Promise.reject(abortError))
      .mockImplementation((): unknown =>
        makeStreamedExchange([
          { chunk: contentChunk('after abort retry') },
          { chunk: doneChunk() },
        ])
      );

    const services = makeStreamedServices(
      streamChatTurn,
      streamBatches,
      statusViews,
      { llmAgentTurnRetries: 2 }
    );

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(streamChatTurn).toHaveBeenCalledTimes(2);
    expect(streamBatches).toEqual(['after abort retry|done']);
    expect(sentReplies).toEqual([]);
  }, 30000);

  it('converts a mid-stream failure after visible content into an internal notification and continues', async (): Promise<void> => {
    const streamBatches: string[] = [];
    const statusViews: string[] = [];
    const streamChatTurn = jest
      .fn()
      .mockImplementationOnce((): unknown =>
        makeStreamedExchangeFromGenerator(
          (async function* (): AsyncGenerator<LlmStreamChunk> {
            yield contentChunk('visible part');
            // A pacing gap so the visible part actually flushed before the crash.
            await new Promise((resolve) => setTimeout(resolve, 1050));
            yield contentChunk(' and more content');
            throw new Error('stream collapsed');
          })()
        )
      )
      .mockImplementation((): unknown =>
        makeStreamedExchange([
          { chunk: contentChunk('recovered after internal notification') },
          { chunk: doneChunk() },
        ])
      );

    const services = makeStreamedServices(
      streamChatTurn,
      streamBatches,
      statusViews,
      { llmAgentTurnRetries: 2 }
    );

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(streamChatTurn).toHaveBeenCalledTimes(2);

    // The failure reached the agent as an internal envelope, never the channel.
    const secondCall = streamChatTurn.mock.calls[1]?.[0] as LlmMessage[];
    const notification = secondCall.find((message) =>
      message.content.includes('"turn_error"')
    );
    expect(notification).toBeDefined();
    expect(notification?.content).toContain('stream collapsed');

    // The streamed partial stayed on screen; the recovered final rendered
    // inline; nothing was posted through the reply transport.
    expect(streamBatches).toEqual([
      'visible part and more content|live',
      '__begin_turn__',
      'recovered after internal notification|done',
    ]);
    expect(sentReplies).toEqual([]);
  }, 30000);

  it('notifies the agent internally when a non-streamed turn fails with nothing rendered', async (): Promise<void> => {
    scriptedResponses = [
      { __httpStatus: 500 },
      {
        choices: [
          { message: { content: 'recovered after internal notification' } },
        ],
      },
    ];

    // Retries 0: the single 500 exhausts the turn budget immediately.
    const services = makeServices({ llmAgentTurnRetries: 0 });
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(requestBodies.length).toBe(2);
    const retryBody = JSON.parse(requestBodies[1]) as {
      messages: Array<{ role: string; content: string }>;
    };
    const notification = retryBody.messages.find(
      (message) =>
        message.role === 'user' && message.content.includes('turn_error')
    );
    expect(notification).toBeDefined();
    expect(notification?.content).toContain('synthetic 500');

    // The channel saw only the eventual final answer.
    expect(sentReplies).toEqual(['recovered after internal notification']);
  }, 30000);

  it('charges a failed turn against the iteration cap', async (): Promise<void> => {
    scriptedResponses = [{ __httpStatus: 500 }];

    const services = makeServices({
      llmAgentMaxIterations: 1,
      llmAgentTurnRetries: 0,
    });
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(requestBodies.length).toBe(1);
    expect(sentReplies.join('\n')).toContain('Iteration cap');
  }, 30000);

  it('posts the iteration cap notice through the reply transport under streaming', async (): Promise<void> => {
    // Every streamed turn carries tool calls; the cap (2) stops the loop and
    // the notice is a non-streamed final (#replyFinal route).
    const streamBatches: string[] = [];
    const statusViews: string[] = [];
    const streamChatTurn = jest.fn((): unknown =>
      makeStreamedExchange([
        {
          chunk: toolCallChunk([
            {
              index: 0,
              id: 'call_0',
              name: 'echo_tool',
              argumentsDelta: '{"text":"hi"}',
            },
          ]),
        },
        { chunk: doneChunk() },
      ])
    );

    const services = makeStreamedServices(
      streamChatTurn,
      streamBatches,
      statusViews,
      { llmAgentMaxIterations: 2 }
    );

    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(streamChatTurn).toHaveBeenCalledTimes(2);
    expect(statusViews).toEqual([
      '🧠 *Thinking…*',
      '🛠️ *Running echo_tool…*',
      '🧠 *Thinking…*',
      '🛠️ *Running echo_tool…*',
    ]);
    expect(sentReplies.join('\n')).toContain('Iteration cap');
    expect(streamBatches).toEqual(['__begin_turn__']);
  }, 30000);

  it('creates a thread on the user message and sends the final answer into it', async (): Promise<void> => {
    const threadSend = jest.fn(
      (_payload: { content?: string }): Promise<unknown> =>
        Promise.resolve({ id: 'thread-msg-1' })
    );
    const threadStub = { id: 'thread-1', send: threadSend };
    const startThread = jest.fn(
      (_options: { name: string }): Promise<unknown> =>
        Promise.resolve(threadStub)
    );
    const message = {
      author: { id: 'user-1', username: 'tester', displayName: 'Tester' },
      channel: {
        id: 'channel-1',
        isTextBased: () => true,
        isDMBased: () => false,
        send: jest.fn(() => Promise.resolve(undefined)),
      },
      guildId: 'guild-1',
      guild: { members: { fetch: jest.fn() } },
      content: '<@bot> expand my prompt',
      id: 'msg-1',
      channelId: 'channel-1',
      attachments: new Map(),
      mentions: { users: new Map() },
      startThread,
    } as unknown as DiscordMessage;
    scriptedResponses = [
      { choices: [{ message: { content: 'All done in the thread.' } }] },
    ];

    spyAttachmentDownload();
    const services = makeServices({}, makeDeliveryChannelStub());
    const task = new AgentLoopTask(services, message);
    await task.process();

    expect(startThread).toHaveBeenCalledTimes(1);
    const startOptions = startThread.mock.calls[0]?.[0];
    expect(typeof startOptions?.name).toBe('string');
    expect(threadSend).toHaveBeenCalledWith({
      content: 'All done in the thread.',
    });
    expect(sentReplies).toEqual([]);
  }, 30000);

  it('replies inline when thread creation fails', async (): Promise<void> => {
    const startThread = jest.fn(
      (_options: { name: string }): Promise<unknown> =>
        Promise.reject(new Error('Missing Permissions'))
    );
    const message = {
      author: { id: 'user-1', username: 'tester', displayName: 'Tester' },
      channel: {
        id: 'channel-1',
        isTextBased: () => true,
        isDMBased: () => false,
        send: jest.fn(() => Promise.resolve(undefined)),
      },
      guildId: 'guild-1',
      guild: { members: { fetch: jest.fn() } },
      content: '<@bot> expand my prompt',
      id: 'msg-1',
      channelId: 'channel-1',
      attachments: new Map(),
      mentions: { users: new Map() },
      startThread,
    } as unknown as DiscordMessage;
    scriptedResponses = [
      { choices: [{ message: { content: 'Inline answer.' } }] },
    ];

    spyAttachmentDownload();
    const services = makeServices({}, makeDeliveryChannelStub());
    const task = new AgentLoopTask(services, message);
    await task.process();

    expect(startThread).toHaveBeenCalledTimes(1);
    expect(sentReplies).toEqual(['Inline answer.']);
  }, 30000);

  it('replies inside an existing thread and keys workspace state by the parent channel', async (): Promise<void> => {
    const channelSend = jest.fn(
      (_payload: { content?: string }): Promise<unknown> =>
        Promise.resolve({ id: 'thread-msg-2' })
    );
    const message = {
      author: { id: 'user-1', username: 'tester', displayName: 'Tester' },
      channel: {
        id: 'thread-1',
        parentId: 'channel-1',
        isThread: () => true,
        isTextBased: () => true,
        isDMBased: () => false,
        send: channelSend,
      },
      guildId: 'guild-1',
      guild: { members: { fetch: jest.fn() } },
      content: '<@bot> follow up',
      id: 'msg-2',
      channelId: 'thread-1',
      attachments: new Map(),
      mentions: { users: new Map() },
    } as unknown as DiscordMessage;
    scriptedResponses = [
      { choices: [{ message: { content: 'Thread follow-up answer.' } }] },
    ];

    spyAttachmentDownload();
    const services = makeServices({}, makeDeliveryChannelStub());
    const handleSpy = jest.spyOn(services.agentMediaStore, 'getChannelHandle');
    const scratchpadSpy = jest.spyOn(
      services.agentMediaStore,
      'getConversationScratchpad'
    );
    const task = new AgentLoopTask(services, message);
    await task.process();

    expect(handleSpy).toHaveBeenCalledWith('channel-1');
    expect(scratchpadSpy).toHaveBeenCalledWith('thread-1');
    expect(channelSend).toHaveBeenCalledWith({
      content: 'Thread follow-up answer.',
    });
    expect(sentReplies).toEqual([]);
  }, 30000);

  it('locks by thread and drains only that thread’s job events while sharing the parent workspace', async (): Promise<void> => {
    const threadSend = jest.fn(
      (_payload: { content?: string }): Promise<unknown> =>
        Promise.resolve({ id: 'thread-msg-2' })
    );
    const message = {
      author: { id: 'user-1', username: 'tester', displayName: 'Tester' },
      channel: {
        id: 'thread-1',
        parentId: 'channel-1',
        isThread: () => true,
        isTextBased: () => true,
        isDMBased: () => false,
        send: threadSend,
      },
      guildId: 'guild-1',
      guild: { members: { fetch: jest.fn() } },
      content: '<@bot> follow up',
      id: 'msg-2',
      channelId: 'thread-1',
      attachments: new Map(),
      mentions: { users: new Map() },
    } as unknown as DiscordMessage;
    const services = makeServices({}, makeDeliveryChannelStub());
    const otherThreadEvent = services.agentMediaStore.appendJobEvent(
      'channel-1',
      {
        jobId: 'job-parent',
        kind: 'txt2img',
        status: 'completed',
        resultStoreIds: [],
        originMessageId: 'msg-parent',
        originChannelId: 'channel-1',
        requester: null,
      }
    );
    services.agentMediaStore.appendJobEvent('thread-1', {
      jobId: 'job-thread',
      kind: 'txt2img',
      status: 'completed',
      resultStoreIds: ['1'],
      originMessageId: 'msg-2',
      originChannelId: 'thread-1',
      originThreadId: 'thread-1',
      requester: null,
    });
    scriptedResponses = [
      { choices: [{ message: { content: 'Thread-scoped answer.' } }] },
    ];

    spyAttachmentDownload();
    const lockSpy = jest.spyOn(services.agentMediaStore, 'runExclusive');
    const task = new AgentLoopTask(services, message);
    await task.process();

    expect(lockSpy).toHaveBeenCalledWith('thread-1', expect.any(Function));
    expect(services.agentMediaStore.peekJobEvents('thread-1')).toEqual([]);
    expect(
      services.agentMediaStore.peekJobEvents('channel-1').map((e) => e.id)
    ).toEqual([otherThreadEvent.id]);
    expect(requestBodies[0]).toContain('job-thread');
    expect(requestBodies[0]).not.toContain('job-parent');
    expect(threadSend).toHaveBeenCalledWith({
      content: 'Thread-scoped answer.',
    });
  }, 30000);

  it('reminds only about undelivered media from the current thread while sharing the workspace store', async (): Promise<void> => {
    const threadSend = jest.fn(
      (_payload: { content?: string }): Promise<unknown> =>
        Promise.resolve({ id: 'thread-msg-2' })
    );
    const message = {
      author: { id: 'user-1', username: 'tester', displayName: 'Tester' },
      channel: {
        id: 'thread-1',
        parentId: 'channel-1',
        isThread: () => true,
        isTextBased: () => true,
        isDMBased: () => false,
        send: threadSend,
      },
      guildId: 'guild-1',
      guild: { members: { fetch: jest.fn() } },
      content: '<@bot> follow up',
      id: 'msg-2',
      channelId: 'thread-1',
      attachments: new Map(),
      mentions: { users: new Map() },
    } as unknown as DiscordMessage;
    const services = makeServices({}, makeDeliveryChannelStub());
    const handle = services.agentMediaStore.getChannelHandle('channel-1');
    expect(
      handle.register({
        id: '1',
        filename: 'other.png',
        contentType: 'image/png',
        bytes: Buffer.from('other'),
        sourceTool: 'test',
        sourceDetail: {},
        conversationId: 'thread-2',
      })
    ).toBeNull();
    expect(
      handle.register({
        id: '2',
        filename: 'mine.png',
        contentType: 'image/png',
        bytes: Buffer.from('mine'),
        sourceTool: 'test',
        sourceDetail: {},
        conversationId: 'thread-1',
      })
    ).toBeNull();
    scriptedResponses = [
      { choices: [{ message: { content: 'premature final' } }] },
      { choices: [{ message: { content: 'finished' } }] },
    ];

    spyAttachmentDownload();
    const task = new AgentLoopTask(services, message);
    await task.process();

    const reminders = collectReminderBodies();
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.undelivered.map((entry) => entry.id)).toEqual(['2']);
    expect(threadSend).toHaveBeenCalledWith({ content: 'finished' });
  }, 30000);

  it('delivers a job-event turn into the requesting thread while keying workspace media by the parent channel', async (): Promise<void> => {
    const threadSend = jest.fn(
      (_payload: { content?: string }): Promise<unknown> =>
        Promise.resolve({ id: 'thread-msg-3' })
    );
    const message = {
      author: { id: 'user-1', username: 'tester', displayName: 'Tester' },
      channel: {
        id: 'thread-1',
        parentId: 'channel-1',
        isThread: () => true,
        isTextBased: () => true,
        isDMBased: () => false,
        send: threadSend,
      },
      guildId: 'guild-1',
      guild: { members: { fetch: jest.fn() } },
      content: '<@bot> make an image',
      id: 'msg-2',
      channelId: 'thread-1',
      attachments: new Map(),
      mentions: { users: new Map() },
    } as unknown as DiscordMessage;
    const services = makeServices({}, makeDeliveryChannelStub());
    services.agentMediaStore.appendJobEvent('thread-1', {
      jobId: 'job-1',
      kind: 'txt2img',
      status: 'completed',
      resultStoreIds: ['1'],
      originMessageId: 'msg-2',
      originChannelId: 'thread-1',
      originThreadId: 'thread-1',
      requester: {
        botId: 'bot-1',
        channelId: 'thread-1',
        userId: 'user-1',
        username: 'tester',
      },
    });
    scriptedResponses = [
      { choices: [{ message: { content: 'Your image is ready.' } }] },
    ];

    spyAttachmentDownload();
    const handleSpy = jest.spyOn(services.agentMediaStore, 'getChannelHandle');
    const scratchpadSpy = jest.spyOn(
      services.agentMediaStore,
      'getConversationScratchpad'
    );
    const task = new AgentLoopTask(services, message, { eventTurn: true });
    await task.process();

    expect(handleSpy).toHaveBeenCalledWith('channel-1');
    expect(scratchpadSpy).toHaveBeenCalledWith('thread-1');
    expect(services.agentMediaStore.peekJobEvents('thread-1')).toEqual([]);
    expect(threadSend).toHaveBeenCalledWith({
      content: 'Your image is ready.',
    });
    expect(sentReplies).toEqual([]);
  }, 30000);

  it('consumes only the job events assigned to this event turn', async (): Promise<void> => {
    const services = makeServices();
    const eventOne = services.agentMediaStore.appendJobEvent('channel-1', {
      jobId: 'job-1',
      kind: 'txt2img',
      status: 'completed',
      resultStoreIds: ['1'],
      requester: {
        botId: 'bot-1',
        channelId: 'channel-1',
        userId: 'user-1',
        username: 'tester',
      },
    });
    services.agentMediaStore.appendJobEvent('channel-1', {
      jobId: 'job-2',
      kind: 'txt2img',
      status: 'completed',
      resultStoreIds: ['2'],
      requester: {
        botId: 'bot-1',
        channelId: 'channel-1',
        userId: 'user-1',
        username: 'tester',
      },
    });
    scriptedResponses = [
      { choices: [{ message: { content: 'First thread done.' } }] },
    ];

    const task = new AgentLoopTask(services, makeMessage(), {
      eventTurn: true,
      eventIds: [eventOne.id],
    });
    await task.process();

    expect(services.agentMediaStore.peekJobEvents('channel-1')).toHaveLength(1);
    expect(services.agentMediaStore.peekJobEvents('channel-1')[0]?.jobId).toBe(
      'job-2'
    );
    const firstRequest = requestBodies[0] ?? '';
    expect(firstRequest).toContain('job-1');
    expect(firstRequest).not.toContain('job-2');
  }, 30000);

  it('streams the final answer into the created thread', async (): Promise<void> => {
    const threadSend = jest.fn(
      (_payload: { content?: string }): Promise<unknown> =>
        Promise.resolve({ id: 'thread-msg-3' })
    );
    const threadStub = { id: 'thread-1', send: threadSend };
    const startThread = jest.fn(
      (_options: { name: string }): Promise<unknown> =>
        Promise.resolve(threadStub)
    );
    const message = {
      author: { id: 'user-1', username: 'tester', displayName: 'Tester' },
      channel: {
        id: 'channel-1',
        isTextBased: () => true,
        isDMBased: () => false,
        send: jest.fn(() => Promise.resolve(undefined)),
      },
      guildId: 'guild-1',
      guild: { members: { fetch: jest.fn() } },
      content: '<@bot> expand my prompt',
      id: 'msg-1',
      channelId: 'channel-1',
      attachments: new Map(),
      mentions: { users: new Map() },
      startThread,
    } as unknown as DiscordMessage;
    scriptedResponses = [
      { choices: [{ message: { content: 'non-streamed fallback' } }] },
    ];
    const streamChatTurn = jest.fn((): unknown =>
      makeStreamedExchange([
        { chunk: contentChunk('Hello thread.') },
        { chunk: doneChunk() },
      ])
    );
    const replyMock = jest.fn(
      (
        target: {
          id: string;
          reply: (payload: { content: string }) => Promise<unknown>;
        },
        batch: string,
        done: boolean
      ): Promise<unknown[]> => {
        if (!done || batch.length === 0) {
          return Promise.resolve([]);
        }
        return target.reply({ content: batch }).then(() => []);
      }
    );
    const streamingService = {
      reply: replyMock,
      showStatus: jest.fn((): Promise<void> => Promise.resolve()),
      beginTurn: jest.fn((): void => undefined),
      resetAccumulation: jest.fn((): void => undefined),
      clearState: jest.fn((): void => undefined),
    };
    const services = makeServices(
      { llmStreamsResponse: true },
      {
        llmStreamingReplyService: streamingService,
        llmClient: {
          host: new URL(baseUrl),
          hostToken: null,
          model: 'test-model',
          streamChatTurn,
        },
      }
    );
    const task = new AgentLoopTask(services, message);
    await task.process();

    expect(replyMock).toHaveBeenCalled();
    expect(replyMock.mock.calls[0]?.[0].id).toBe('thread-1');
    expect(threadSend).toHaveBeenCalled();
    const payload = threadSend.mock.calls[0]?.[0];
    expect(payload?.content).toContain('Hello thread.');
  }, 30000);

  it('forces context compaction at the threshold and adds a context compaction reminder', async () => {
    const bigText = 'A'.repeat(6000);
    scriptedResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_big',
                  function: {
                    name: 'encoding_base64',
                    arguments: JSON.stringify({
                      mode: 'encode',
                      text: bigText,
                    }),
                  },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_small_1',
                  function: {
                    name: 'encoding_base64',
                    arguments: JSON.stringify({
                      mode: 'encode',
                      text: 'small-one',
                    }),
                  },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_small_2',
                  function: {
                    name: 'encoding_base64',
                    arguments: JSON.stringify({
                      mode: 'encode',
                      text: 'small-two',
                    }),
                  },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [{ message: { content: 'Done.' } }],
      },
    ];

    const services = makeServices({
      agentContextCharBudget: 24000,
      llmContextCompressionThreshold: 0.75,
    });
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(requestBodies.length).toBe(4);
    const lastRequest = JSON.parse(requestBodies[3]) as {
      messages: LlmMessage[];
    };
    const reminder = lastRequest.messages
      .filter((message) => message.role === LlmRole.User)
      .map((message) => {
        try {
          return JSON.parse(message.content) as { type?: string };
        } catch {
          return {};
        }
      })
      .find((entry) => entry.type === 'context_compaction_reminder');
    expect(reminder).toBeDefined();
    expect(
      lastRequest.messages.some(
        (message) =>
          message.role === LlmRole.Tool &&
          message.content.includes('[compacted tool result')
      )
    ).toBe(true);
    expect(sentReplies).toEqual(['Done.']);
  }, 30000);
});
