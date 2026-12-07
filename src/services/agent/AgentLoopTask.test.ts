import { mkdtempSync, rmSync } from 'node:fs';
import { createServer,IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { Message as DiscordMessage } from 'discord.js';

import { createMockServiceContainer } from '../../test-utils/mockBotServiceContainer.js';
import type { IBotServiceContainer } from '../IBotServiceContainer.js';
import { AgentLoopTask } from './AgentLoopTask.js';
import { breakIntoFinalReplies, TURN_BREAK_MARKERS } from './AgentReplyFormatting.js';
import type { IToolResult } from './tools/IAgentTool.js';

// The agent's final-answer transport (issue #47) shares the chat-mode
// machinery: the model may propose turn boundaries with the break markers,
// and the formatter (AgentReplyFormatting) always falls back to a
// fence-aware split at Discord's 2000-char limit — chunk layout is the
// formatter's authority, never the model's.

describe('AgentReplyFormatting (chat-mode splitter reuse)', (): void => {
  it('honors proposed break markers at fence boundaries, one reply per proposal', async (): Promise<void> => {
    const marker = TURN_BREAK_MARKERS.inline;
    const text = `Before the block.\n\n${marker}\n\`\`\`js\nconsole.log(1);\n\`\`\`\n\n${marker}\nAfter the block.`;

    const proposed = await breakIntoFinalReplies(text);

    expect(proposed.length).toBe(3);
    expect(proposed[0]).toContain('Before the block.');
    expect(proposed[1]).toContain('```js');
    expect(proposed[1]).toContain('console.log(1);');
    expect(proposed[2]).toContain('After the block.');

    for (const reply of proposed) {
      expect(reply.includes(TURN_BREAK_MARKERS.inline)).toBe(false);
      expect(reply.length).toBeLessThanOrEqual(2000);
    }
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
    const text = fence + '\n\nTrailing prose after the code fence. ' + 'z'.repeat(400);

    const replies = await breakIntoFinalReplies(text);

    expect(replies.length).toBeGreaterThan(1);
    for (const reply of replies) {
      expect(reply.length).toBeLessThanOrEqual(2000);
    }

    // The oversized fence body survives intact inside one chunk: the cut
    // lands at the newline after the code, and the code-block filter
    // re-opens/closes fences so each chunk stays well-formed.
    expect(replies.some(reply => reply.includes('```js') && reply.includes('y'.repeat(1900)))).toBe(true);
    expect(replies.some(reply => reply.includes('Trailing prose'))).toBe(true);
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

    server = createServer((request: IncomingMessage, response: ServerResponse): void => {
      let body = '';
      request.on('data', (chunk: Buffer): void => { body += chunk.toString(); });
      request.on('end', (): void => {
        requestBodies.push(body);
        // One tool call on every turn (default): the loop must stop at the
        // cap. Tests override with a scripted response queue. A queue entry
        // shaped like { __httpStatus: N } answers with that status instead of
        // a JSON body (retry-policy tests).
        const payload = scriptedResponses.length > 0
          ? scriptedResponses.shift()
          : {
            choices: [{
              message: {
                content: '',
                tool_calls: [{
                  id: 'call_0',
                  function: { name: 'echo_tool', arguments: '{"text":"hi"}' }
                }]
              }
            }]
          };

        const httpStatus = (payload as { __httpStatus?: number } | null)?.__httpStatus;
        if (typeof httpStatus === 'number') {
          response.statusCode = httpStatus;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ error: `synthetic ${httpStatus}` }));
          return;
        }

        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(payload));
      });
    });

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
        send: (): Promise<unknown> => Promise.resolve(undefined)
      },
      guildId: null,
      content: '<@bot> expand my prompt',
      id: 'msg-1',
      attachments: new Map(),
      mentions: { users: new Map() }
    } as unknown as DiscordMessage;
  }

  function makeServices(overrides: Record<string, unknown> = {}): IBotServiceContainer {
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
        ...overrides
      },
      discordClient: {
        channels: { fetch: (): Promise<unknown> => Promise.resolve(null) }
      },
      llmClient: { host: new URL(baseUrl), hostToken: null },
      getLogger: base.getLogger,
      getReplyService: () => ({
        getMessageWithoutBotMentions: (message: DiscordMessage): string => message.content,
        reply: (_interaction: unknown, reply: { content?: string }): Promise<void> => {
          sentReplies.push(reply.content ?? '');
          return Promise.resolve();
        }
      })
    } as never;
  }

  it('stops at the iteration cap when the model never stops calling tools', async () => {
    const executed: Array<Record<string, unknown>> = [];
    const echoTool = {
      name: 'echo_tool',
      description: 'echoes its input',
      parameters: { type: 'object' as const, properties: {}, required: [] },
      execute: async (input: Record<string, unknown>):
        Promise<IToolResult> => {
        executed.push(input);
        await Promise.resolve();
        return { ok: true, content: `echo:${JSON.stringify(input.text)}` };
      }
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
    // skill_list walks the instance skills tree (workflows/<botId>/skills)
    // relative to the process CWD.
    // Skills installed in a developer's environment must not leak into this
    // test, so pin the CWD to an ephemeral workspace with no skills tree.
    const originalCwd = process.cwd();
    const workspace = mkdtempSync(join(tmpdir(), 'musebot-agent-loop-test-'));
    process.chdir(workspace);

    try {
      scriptedResponses = [
        {
          choices: [{
            message: {
              content: '',
              tool_calls: [{
                id: 'call_0',
                function: { name: 'skill_list', arguments: '{}' }
              }]
            }
          }]
        },
        {
          choices: [{ message: { content: 'No skill packs installed.' } }]
        }
      ];

      const services = makeServices();

      const task = new AgentLoopTask(services, makeMessage());
      await task.process();

      // Two turns: dispatch + replay + final.
      expect(requestBodies.length).toBe(2);

      const secondRequestBody = JSON.parse(requestBodies[1]) as {
        messages: Array<{ role: string; content: string }>;
      };

      const replayContents = secondRequestBody.messages
        .filter(message => message.role === 'user')
        .map(message => message.content);

      expect(replayContents.some(content => content.includes('tool_calls_dispatched')
        && content.includes('skill_list'))).toBe(true);
      expect(replayContents.some(content => content.includes('tool_result')
        && content.includes('No skill packs'))).toBe(true);

      expect(sentReplies).toEqual(['No skill packs installed.']);
    } finally {
      process.chdir(originalCwd);
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 30000);

  it('splits the final reply at proposed break markers into separate Discord messages', async (): Promise<void> => {
    scriptedResponses = [{
      choices: [{
        message: {
          content: `Part one content.\n\n${TURN_BREAK_MARKERS.inline}\n\`\`\`js\nconsole.log(1);\n\`\`\`\n\n${TURN_BREAK_MARKERS.inline}\nPart three after the code block.`
        }
      }]
    }];

    const services = makeServices();
    const task = new AgentLoopTask(services, makeMessage());
    await task.process();

    expect(requestBodies.length).toBe(1);

    // Three Discord messages in proposal order; the code fence opens and
    // closes inside the second; no reply carries the marker.
    expect(sentReplies.length).toBe(3);
    expect(sentReplies[0]).toContain('Part one content.');
    expect(sentReplies[1]).toContain('```js');
    expect(sentReplies[1]).toContain('console.log(1);');
    expect(sentReplies[1]).toContain('```');
    expect(sentReplies[2]).toContain('Part three after the code block.');

    for (const text of sentReplies) {
      expect(text.includes(TURN_BREAK_MARKERS.inline)).toBe(false);
      expect(text.length).toBeLessThanOrEqual(2000);
    }

    // The marker stays out of the model's replay of the final turn... not
    // asserted here — only Discord delivery is formatted.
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
      { choices: [{ message: { content: 'recovered on retry' } }] }
    ];

    const services = makeServices({ llmAgentTurnRetries: 2, llmAgentTurnTimeoutSeconds: 0 });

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
    const hangingFetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      return new Promise<Response>((_resolve, reject): void => {
        init?.signal?.addEventListener('abort', (): void => {
          const abortError = new Error('This operation was aborted');
          abortError.name = 'AbortError';
          reject(abortError);
        }, { once: true });
      });
    }) as unknown as typeof fetch;

    globalThis.fetch = hangingFetch;

    scriptedResponses = [
      { choices: [{ message: { content: 'after timeout' } }] }
    ];

    try {
      const services = makeServices({ llmAgentTurnRetries: 2, llmAgentTurnTimeoutSeconds: 1 });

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

  it('does not retry a turn that failed with 400 (non-429 client error)', async (): Promise<void> => {
    scriptedResponses = [
      { __httpStatus: 400 },
      { choices: [{ message: { content: 'never reached' } }] }
    ];

    const services = makeServices({ llmAgentTurnRetries: 2, llmAgentTurnTimeoutSeconds: 0 });

    const task = new AgentLoopTask(services, makeMessage());
    await expect(task.process()).rejects.toThrow('LLM host returned 400');

    expect(requestBodies.length).toBe(1);
    expect(sentReplies).toEqual([]);
  }, 30000);
});
