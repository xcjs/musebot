# Agent Media Delivery Coaching (Reminder-Based) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agents that render media get an in-band signal (tool-result hint + exactly one pre-final reminder) to deliver rendered media via `chat_reply` — or explicitly finish without sending — so renders stop dying silently in the per-turn media registry.

**Architecture:** `IMediaRecord` gains delivery tracking (`delivered`) and requester provenance (`requestedBy`) stamped at every registration site; the two media-producing ComfyUI tools append a hint line to their results; when the agent is one turn from its final answer and undelivered records exist, `AgentLoopTask` injects one structured user-role reminder into the LLM context and runs one extra LLM round. No auto-delivery anywhere.

**Tech Stack:** TypeScript (ES2022, NodeNext), discord.js v14, Jest 30 with `@jest/globals` typed imports.

**Spec:** `docs/superpowers/specs/2026-12-16-agent-media-delivery-nudge-design.md` (approved; partner chose approach B — coaching — over auto-attach A and hybrid C)

## Global Constraints

- NO auto-attach: the bot never sends media itself; only `chat_reply` delivers. The failure mode being fixed is that the bot posts its text reply but skips `chat_reply`, so media dies in the registry.
- The registry stays per-turn in-memory; unsent media expires at turn end; there is NO `discard_media` tool.
- The pre-final reminder fires at most ONCE per agent turn and explicitly allows finishing without sending; the next final-without-delivery ends the turn normally.
- `delivered` is `boolean | null` (null = delivery not attempted / not applicable); `requestedBy` is `{ userId: string; username: string } | null` (null when no requester identity applies).
- Reminder rounds count against `configurationService.llmAgentMaxIterations`; the iteration-cap message `(Iteration cap reached before a final answer was produced — re-ask to continue.)` is unchanged.
- Reply/streaming/sender pipeline files are untouched (`DiscordReplySender`, `DiscordChatMessageFactory`, `LlmStreamingReplyService`, `DiscordReplyService`, and `AgentLoopTask`'s reply sites stay as-is); only the loop's context injection changes.
- Validation bar after every task: `npx jest src/services/agent --silent`, `npm run build`, `npm run lint` (PowerShell: `Out-File` to `C:\Users\Zack\AppData\Local\Temp\opencode\*.log` + `$LASTEXITCODE`; read logs via `Select-String`). One git command per shell invocation.
- TODO.md is gitignored — never committed.

## Review Focus

1. Discord rejects the `chat_reply` send → attached records must stay `delivered: null` so the reminder can fire (test: Task 2).
2. An undelivered record with `requestedBy: null` → the reminder lists `requestedBy: null` and does not crash (test: Task 5).
3. All records delivered → NO reminder even though media sits in the registry (test: Task 5).
4. A second final-without-delivery → the turn ends normally with NO second reminder (test: Task 5).
5. Streamed turns whose premature final already rendered inline → reminder injection is context-level and must not double-post the final reply (test: Task 5 asserts exactly one reply through the `getReplyService` fake).

---

### Task 1: `IMediaRecord` delivery-provenance fields

**Files:**

- Modify: `src/services/agent/tools/IAgentTool.ts:49-58` (add two optional fields to `IMediaRecord`)
- Test: `src/services/agent/tools/MediaTools.test.ts` (extend)

**Interfaces:**

- Consumes: existing `tryRegisterMedia(context, record, maxBytes?)` and `context.mediaRegistry` (`Map<string, IMediaRecord>`) in `IAgentTool.ts`.
- Produces: `IMediaRecord.delivered?: boolean | null` and `IMediaRecord.requestedBy?: { userId: string; username: string } | null`. Optional properties — every existing record literal keeps compiling. Later tasks stamp and read exactly these names.

- [ ] **Step 1: Write the failing test in `MediaTools.test.ts`**

```ts
it('keeps delivered and requestedBy on the registered record', () => {
  const context = makeContext();
  const record = {
    id: 'r-9',
    filename: 'a.png',
    contentType: 'image/png',
    bytes: Buffer.from('x'),
    sourceTool: 'comfyui_execute_workflow',
    sourceDetail: {},
    delivered: null,
    requestedBy: { userId: 'user-1', username: 'tester' },
  };
  expect(tryRegisterMedia(context, record)).toBeNull();
  expect(context.mediaRegistry.get('r-9')?.delivered).toBeNull();
  expect(context.mediaRegistry.get('r-9')?.requestedBy).toEqual({
    userId: 'user-1',
    username: 'tester',
  });
  record.delivered = true;
  expect(context.mediaRegistry.get('r-9')?.delivered).toBe(true);
});
```

(Reuse the file's existing `makeContext()` fixture; the mutation-last line pins that the registry holds the record by reference.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/services/agent/tools/MediaTools.test.ts --silent`
Expected: FAIL — TS2339 `delivered`/`requestedBy` does not exist on type `IMediaRecord`.

- [ ] **Step 3: Add the fields in `IAgentTool.ts`**

Add to the `IMediaRecord` interface (after `description?: string`), with a one-line comment each:

```ts
  // null = delivery not attempted (or not applicable); set true only when a
  // chat_reply send actually attached the record.
  delivered?: boolean | null;
  // Who asked for this media, stamped at registration; null when no
  // requester identity applies.
  requestedBy?: { userId: string; username: string } | null;
```

`tryRegisterMedia`'s signature is unchanged — provenance lives on the record.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest src/services/agent/tools/MediaTools.test.ts --silent`
Expected: PASS (whole file).

- [ ] **Step 5: Commit**

```bash
git add src/services/agent/tools/IAgentTool.ts src/services/agent/tools/MediaTools.test.ts
git commit -m "feat(agent): track media delivery and requester provenance"
```

### Task 2: `ChatTools` — stamp requester on holds; mark delivered on `chat_reply` success

**Files:**

- Modify: `src/services/agent/tools/ChatTools.ts:266-274` (`ChatReadMessageTool` record literal) and `src/services/agent/tools/ChatTools.ts:440-447` (`ChatReplyTool` success path)
- Test: create `src/services/agent/tools/ChatTools.test.ts`

**Interfaces:**

- Consumes: Task 1 fields; `tryRegisterMedia` from `IAgentTool.js` (already imported by `ChatTools.ts`).
- Produces: (a) `chat_read_message` attachment holds arrive in the registry stamped `requestedBy: { userId: context.userId, username: context.username }`; (b) after a successful `chat_reply` send, every attached record has `delivered === true` (registry shares references, so the agent loop sees the mutation); a rejected send leaves `delivered` untouched.

- [ ] **Step 1: Create `ChatTools.test.ts` with three failing tests**

Fixture shape (new file imports: `describe/expect/it/jest` from `@jest/globals`; `Buffer`; `tryRegisterMedia`, `IMediaRecord`, `IToolContext` from `./IAgentTool.js`; the tools from `./ChatTools.js`; `createMockServiceContainer` from `../../../test-utils/mockBotServiceContainer.js`):

```ts
function makeContext(): IToolContext {
  const services = createMockServiceContainer();
  return {
    services: services as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: new Map(),
  };
}

function makeRecord(id: string): IMediaRecord {
  return {
    id,
    filename: `${id}.png`,
    contentType: 'image/png',
    bytes: Buffer.from('x'),
    sourceTool: 'comfyui_execute_workflow',
    sourceDetail: {},
  };
}
```

Tests:

1. `'marks attached media delivered after a successful chat_reply'` — registry seeded with `makeRecord('m-1')` via `tryRegisterMedia`; `discordClient` overridden (`(services as unknown as Record<string, unknown>).discordClient = { channels: { fetch: (): Promise<unknown> => Promise.resolve({ isTextBased: (): boolean => true, isDMBased: (): boolean => false, send: jest.fn((): Promise<unknown> => Promise.resolve({ id: 'sent-1' })) }) } }`); run `new ChatReplyTool(services as never)` `.execute({ text: 'here', media_ids: ['m-1'] }, context)`; assert `result.ok === true`, result content contains `'attached: m-1'`, and `context.mediaRegistry.get('m-1')?.delivered === true`.
2. `'leaves delivered untouched when Discord rejects the reply'` — same but `send: (): Promise<never> => Promise.reject(new Error('boom'))`; assert `result.ok === false`, content contains `'Discord rejected the reply: boom'`, and `context.mediaRegistry.get('m-1')?.delivered === null` (still null).
3. `'stamps the requester on chat_read_message attachment holds'` — registry starts empty; `discordClient.channels.fetch` resolves a message stub `{ id: 'msg-1', attachments: new Map([['a-1', { name: 'a.png', size: 8, contentType: 'image/png', url: 'https://example.test/a.png' }]]) }`; spy `jest.spyOn(globalThis, 'fetch').mockImplementation((): Promise<Response> => Promise.resolve({ ok: true, arrayBuffer: (): Promise<ArrayBuffer> => Promise.resolve(new ArrayBuffer(8)) } as unknown as Response));` (restore in `afterEach`); run `new ChatReadMessageTool(services as never)` `.execute({ message_id: 'msg-1' }, context)`; assert the registry record's `requestedBy` equals `{ userId: 'user-1', username: 'tester' }` and result content contains `'media id msg-1-a0'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/services/agent/tools/ChatTools.test.ts --silent`
Expected: FAIL — test 1 and 2 find `delivered === undefined` (no marking code), test 3 finds `requestedBy === undefined`.

- [ ] **Step 3: Implement the two stamps in `ChatTools.ts`**

- `ChatReadMessageTool` record literal (the `tryRegisterMedia(context, {...})` call at :266): add `requestedBy: { userId: context.userId, username: context.username }`.
- `ChatReplyTool`, immediately after the successful `channel.send(...)` (between it and the `lines` mapping at :446): `for (const record of attachments) { record.delivered = true; }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest src/services/agent/tools/ChatTools.test.ts --silent`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/services/agent/tools/ChatTools.ts src/services/agent/tools/ChatTools.test.ts
git commit -m "feat(agent): mark chat_reply media delivered and stamp hold provenance"
```

### Task 3: `ComfyUiTools` — requester stamps + hint lines on media-bearing results

**Files:**

- Modify: `src/services/agent/tools/ComfyUiTools.ts:1103` area (`ComfyUiExecuteWorkflowTool`'s async collection record), `ComfyUiTools.ts:695` area (`ComfyUiFetchResultsTool` record), the `ComfyUiFetchResultsTool` result lines (~:709), and `ComfyUiExecuteWorkflowTool.execute`'s result lines (~:888-914)
- Test: `src/services/agent/tools/ComfyUiTools.test.ts` (extend)

**Interfaces:**

- Consumes: Task 1 fields.
- Produces: both ComfyUI registration sites stamp `requestedBy` from their tool context; when a tool result carries at least one media id, the result content ends with the pinned hint line:
  `Rendered media is held in memory for this turn only: it reaches the user only when chat_reply includes its media id(s); unsent media expires when the turn ends.`

- [ ] **Step 1: Write the failing tests in `ComfyUiTools.test.ts`**

Follow the file's existing execute-workflow fixtures (the per-render fan-out test at ~:336 shows the stub pattern). Add:

1. `'stamps the requester on execute_workflow media records'` — run the existing successful-render fixture and assert one registered record's `requestedBy` equals the fixture context's `{ userId, username }`.
2. `'appends the delivery hint to a result carrying media ids'` — same fixture; assert the tool result `content` ends with the pinned hint line.
3. `'stamps the requester on fetch_results media records and appends the hint'` — extend the fetch-results fixture that registers media (grep the file for `comfyui_fetch_results`; if no success-path test exists, build a minimal one following the execute-workflow stub pattern — a resolved channel/prompt stub is enough because the registration reads only the fixture's media collection); same two assertions.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/services/agent/tools/ComfyUiTools.test.ts --silent`
Expected: FAIL — `requestedBy` is `undefined` / hint line absent.

- [ ] **Step 3: Implement (define the hint string once at module scope)**

```ts
const MEDIA_DELIVERY_HINT =
  'Rendered media is held in memory for this turn only: it reaches the user only when chat_reply includes its media id(s); unsent media expires when the turn ends.';
```

- `#enqueueRender`'s async collection record (:1103): add `requestedBy: { userId: context.userId, username: context.username }` (`context` is already the parameter there).
- `ComfyUiFetchResultsTool` record (:695): add the same stamp from its context.
- `ComfyUiFetchResultsTool` result: after the per-media success lines, when at least one media line was pushed, `lines.push(MEDIA_DELIVERY_HINT);`.
- `ComfyUiExecuteWorkflowTool.execute`: after the per-render outcome lines, when `media.length > 0`, `lines.push(MEDIA_DELIVERY_HINT);` before the join.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest src/services/agent/tools/ComfyUiTools.test.ts --silent`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/agent/tools/ComfyUiTools.ts src/services/agent/tools/ComfyUiTools.test.ts
git commit -m "feat(agent): coach media delivery in comfyui tool results"
```

### Task 4: `WebFetchTool` — requester stamp on binary downloads

**Files:**

- Modify: `src/services/agent/tools/WebFetchTool.ts:150` area (binary-download registration)
- Test: `src/services/agent/tools/WebFetchTool.test.ts` (extend)

**Interfaces:**

- Consumes: Task 1 fields. No hint here — web-fetched binaries are typically inputs for `llm_analyze_media`, not deliverables.

- [ ] **Step 1: Write the failing test in `WebFetchTool.test.ts`**

Extend the existing binary-download success test: assert the returned `media` record's `requestedBy` equals the fixture context's `{ userId, username }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/services/agent/tools/WebFetchTool.test.ts --silent`
Expected: FAIL — `requestedBy` is `undefined`.

- [ ] **Step 3: Implement the stamp**

Add `requestedBy: { userId: context.userId, username: context.username }` to the binary-download record literal.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest src/services/agent/tools/WebFetchTool.test.ts --silent`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/agent/tools/WebFetchTool.ts src/services/agent/tools/WebFetchTool.test.ts
git commit -m "feat(agent): stamp requester on web-fetched media"
```

### Task 5: `AgentLoopTask` — one-shot pre-final delivery reminder

**Files:**

- Modify: `src/services/agent/AgentLoopTask.ts:131-146` (loop final-turn detection)
- Test: `src/services/agent/AgentLoopTask.test.ts` (extend)

**Interfaces:**

- Consumes: the loop's `#mediaRegistry` (`AgentLoopTask.ts:81`, shared via `toolContext.mediaRegistry` at :110); the premature-final no-tool-call branch (`turn.toolCalls.length === 0`); the existing result-envelope pattern (`context.push({ role: LlmRole.User, content: JSON.stringify({...}) })`).
- Produces: at the premature-final detection point, when !reminderFired and any registry record has `delivered !== true`: push the premature final back as an assistant context entry (same shape the tool branch uses for assistant turns), then push exactly one user-role envelope:

```ts
context.push({
  role: LlmRole.User,
  content: JSON.stringify({
    type: 'delivery_reminder',
    undelivered: undeliveredRecords.map((record) => ({
      id: record.id,
      requestedBy: record.requestedBy ?? null,
    })),
    instruction:
      'These media records were rendered but never sent: call chat_reply with their media_ids to deliver them now (optionally with text), or reply with your final answer again to finish without sending - the media expires when the turn ends.',
  }),
});
```

then `reminderFired = true; continue;`; otherwise break normally. A subsequent final-without-delivery ends the turn (media dropped, per approved design — no auto-attach).

- [ ] **Step 1: Write the failing tests in `AgentLoopTask.test.ts`**

Use the existing harness (scripted LLM responses; `makeServices(overrides, containerOverrides)`). To seed undelivered media without ComfyUI, register a fake tool through the same mechanism the `'stops at the iteration cap...'` test uses for `echo_tool`: it executes `tryRegisterMedia(context, { id: 'r-1', filename: 'r-1.png', contentType: 'image/png', bytes: Buffer.from('x'), sourceTool: 'seed', sourceDetail: {}, delivered: null, requestedBy: { userId: 'user-1', username: 'tester' } })` and returns `{ ok: true, content: 'seeded' }`.

1. `'injects exactly one delivery reminder before a media-free final and delivers after the nudge'` — scripted turns: seed tool → no-tool-call premature final → `chat_reply` `{ text: '', media_ids: ['r-1'] }` → final answer `'all attached'`. Fixture needs the `chat_reply` channel stub via `containerOverrides.discordClient` (`channels.fetch` → `{ isTextBased: true, isDMBased: false, send: () => Promise.resolve({ id: 'sent-1' }) }`). Assert: across all captured request bodies there is EXACTLY ONE user message whose parsed content has `type === 'delivery_reminder'`; its `undelivered` array contains `{ id: 'r-1', requestedBy: { userId: 'user-1', username: 'tester' } }`; `sentReplies` contains `'all attached'` exactly once (`expect(sentReplies.filter(reply => reply === 'all attached')).toHaveLength(1)` — pins Review Focus 5: streamed premature finals are context-level and never double-post the final).
2. `'ends the turn normally when a second final still does not deliver'` — scripted: seed → premature final → second premature final (no more reminders). Assert: exactly one `delivery_reminder` envelope across all bodies; the task finished (final reply reached `sentReplies`); no second reminder.
3. `'does not remind when all media was delivered'` — seed tool registers the record with `delivered: true` (or pre-seeds via a delivered record); scripted: seed → final. Assert: NO `delivery_reminder` envelope in any request body.
4. `'lists a null requester in the reminder without failing'` — seed registers an undelivered record with `requestedBy: null`; scripted: seed → premature final → final. Assert: the reminder's `undelivered[0].requestedBy` is `null` and the envelope was still injected once.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/services/agent/AgentLoopTask.test.ts --silent`
Expected: FAIL — no `delivery_reminder` envelope ever appears (test 1 asserts one and finds zero; tests 3/4 fail on their negative/shape assertions once implemented against current behavior — test 3 passing pre-impl is acceptable as the invariant pin, note it in the ledger if so).

- [ ] **Step 3: Implement the one-shot reminder**

Add `let reminderFired = false;` beside the loop state (:131-135 area). In the premature-final branch, before `break`:

- Undelivered check: `const undeliveredRecords = Array.from(this.#mediaRegistry.values()).filter(record => record.delivered !== true);`
- If `!reminderFired && undeliveredRecords.length > 0`: push the assistant context entry (`context.push({ role: LlmRole.Assistant, content: turn.content });` — matching the tool branch's assistant-push shape), push the pinned envelope, set `reminderFired = true`, `continue;`; else `break;` as today.
- Do NOT touch `#replyFinal` or the `finalDeliveredInline` post-loop logic.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest src/services/agent/AgentLoopTask.test.ts --silent`
Expected: PASS (whole file — the pre-existing wake/iteration tests stay green; the reminder consumes one extra iteration against `llmAgentMaxIterations`).

- [ ] **Step 5: Commit**

```bash
git add src/services/agent/AgentLoopTask.ts src/services/agent/AgentLoopTask.test.ts
git commit -m "feat(agent): remind the agent once about undelivered media"
```

### Task 6: System-prompt guidance + agent doc

**Files:**

- Modify: `src/services/agent/AgentSystemPromptBuilder.ts:36`
- Modify: `docs/agent/01-agent-mode.md` (tool-guidance section)
- Test: `src/services/agent/AgentLoopTask.test.ts` (extend)

**Interfaces:**

- Produces: the system prompt's reply-style line teaches the contract; nothing reads it programmatically.

- [ ] **Step 1: Write the failing test in `AgentLoopTask.test.ts`**

New test `'teaches the media delivery contract in the system prompt'`: run any single-turn scripted flow (e.g. seed → final with `finalDeliveredInline` false), parse `requestBodies[0]`'s first message (role `'system'`) and assert its content contains `'unsent rendered media expires when your turn ends.'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/services/agent/AgentLoopTask.test.ts --silent`
Expected: FAIL — phrase absent.

- [ ] **Step 3: Update the reply-style line**

In `AgentSystemPromptBuilder.ts:36`, replace the terminal clause so the line reads:

```
Reply style: concise, markdown-friendly Discord output; attach media only via chat_reply with media ids; unsent rendered media expires when your turn ends.
```

- [ ] **Step 4: Add the agent-doc bullet**

In `docs/agent/01-agent-mode.md`, near the chat-tool bullets, add:

```markdown
- **Media delivery** - rendered media reaches the user only through `chat_reply`
  with media ids. Media-producing tools hint at this in their results, and the
  agent is reminded once per turn about still-unsent media before it finishes;
  unsent media expires when the turn ends.
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx jest src/services/agent/AgentLoopTask.test.ts --silent`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/services/agent/AgentSystemPromptBuilder.ts docs/agent/01-agent-mode.md src/services/agent/AgentLoopTask.test.ts
git commit -m "feat(agent): surface the media delivery contract in guidance"
```

### Task 7: Full validation

- [ ] **Step 1: Run the full validation bar**

`npx jest src/services/agent --silent`, `npm run build`, `npm run lint` — all must exit 0 (PowerShell `Out-File` + `$LASTEXITCODE`; one git command per invocation).

- [ ] **Step 2: Final ledger + TODO notes**

Ledger (`.superpowers/sdd/...` conventions) records any deviations; TODO.md (gitignored) gains the live re-test watch item: run an agent render in a real channel, skip `chat_reply`, and observe the single reminder + delivered/undelivered behavior.

## Plan Notes for Executors

- The reminder envelope's `instruction` and the `MEDIA_DELIVERY_HINT` strings are pinned EXACTLY as written above (partner-visible copy; reviewers diff them).
- `chat_reply`'s channel guard (including its DM handling) is pre-existing behavior — Task 2 does not touch it; the TODO.md follow-up about DM `chat_reply` remains separate.
- Tests import Jest globals from `@jest/globals`; mock fns are implementation-typed (typed `jest.fn`); the mock container is `createMockServiceContainer` with `as unknown as Record<string, unknown>` overrides.
