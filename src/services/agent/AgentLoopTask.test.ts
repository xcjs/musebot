import { mkdtempSync, rmSync } from 'node:fs';
import { createServer,IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { Message as DiscordMessage } from 'discord.js';

import { createMockServiceContainer } from '../../test-utils/mockBotServiceContainer.js';
import { AgentLoopTask } from './AgentLoopTask.js';
import type { IToolResult } from './tools/IAgentTool.js';

describe('AgentLoopTask', () => {
  let server: Server;
  let baseUrl: string;
  let requestBodies: string[];
  let scriptedResponses: unknown[];
  let originalFetch: typeof globalThis.fetch;

  beforeEach(async () => {
    requestBodies = [];
    scriptedResponses = [];
    originalFetch = globalThis.fetch;

    server = createServer((request: IncomingMessage, response: ServerResponse): void => {
      let body = '';
      request.on('data', (chunk: Buffer): void => { body += chunk.toString(); });
      request.on('end', (): void => {
        requestBodies.push(body);
        // One tool call on every turn (default): the loop must stop at the
        // cap. Tests override with a scripted response queue.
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

  it('stops at the iteration cap when the model never stops calling tools', async () => {
    const sentReplies: string[] = [];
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

    const base = createMockServiceContainer();
    const services = {
      ...base,
      configurationService: {
        ...base.configurationService,
        botFunction: 'agent',
        llmSystemPrompt: '',
        discordChannels: ['channel-1'],
        discordChannelsDisallowed: [],
        llmAgentMaxIterations: 8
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
      const sentReplies: string[] = [];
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

      const base = createMockServiceContainer();
      const services = {
        ...base,
        configurationService: {
          ...base.configurationService,
          botFunction: 'agent',
          llmSystemPrompt: '',
          discordChannels: ['channel-1'],
          discordChannelsDisallowed: [],
          llmAgentMaxIterations: 8
        },
        discordClient: { channels: { fetch: (): Promise<unknown> => Promise.resolve(null) } },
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
});
