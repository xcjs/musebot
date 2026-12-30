// ComfyUI workflow tools (Approach A — native direct-API tools; Decisions 3,
// 12, 16, 23, 25, 30, 33, 42–47, 50–53): the full curated ComfyUI surface.
//
// Catalog tools read/write the user-authorable `workflows/` tree
// (workflows/[botId/]<featureType>/*.json, fallback conventions mirroring
// WorkflowService); readonly files are guarded (Decisions 38, 43, 44).
// Execution goes through ComfyUiClient + TaskQueue as a real render task
// (Decision 21); the remaining verbs are direct HTTP GETs over ComfyUI's
// fixed endpoint surface (Decision 12 + partner-consented extensions).

import fs from 'node:fs/promises';
import path from 'node:path';

import { AttachmentBuilder } from 'discord.js';

import { BufferEncoding } from '../../../enums/BufferEncoding.js';
import { joinUrl } from '../../../utilities/url-utilities.js';
import { DiscordConstants } from '../../clients/chat/discord/enums/DiscordConstants.js';
import { ComfyUiClient } from '../../clients/media/comfy-ui/ComfyUiClient.js';
import { MediaCollectionResponse } from '../../clients/media/comfy-ui/extensions/MediaResponse.js';
import { IWorkflow } from '../../clients/media/comfy-ui/models/IWorkflow.js';
import { SerializableRenderRequest } from '../../clients/media/comfy-ui/models/SerializableRenderRequest.js';
import { ExpandPromptMutator } from '../../clients/media/comfy-ui/services/workflow-mutators/ExpandPromptMutator.js';
import { GuidanceScaleMutator } from '../../clients/media/comfy-ui/services/workflow-mutators/GuidanceScaleMutator.js';
import { IWorkflowMutator } from '../../clients/media/comfy-ui/services/workflow-mutators/IWorkflowMutator.js';
import { RandomPromptMutator } from '../../clients/media/comfy-ui/services/workflow-mutators/RandomPromptMutator.js';
import {
  extractWorkflowMetadata,
  validateWorkflowMetadata,
} from '../../clients/media/comfy-ui/services/WorkflowMetadata.js';
import { WorkflowService } from '../../clients/media/comfy-ui/services/WorkflowService.js';
import { SupportedFeature } from '../../features/enum/SupportedFeature.js';
import { IBotServiceContainer } from '../../IBotServiceContainer.js';
import { ILogger } from '../../ILogger.js';
import { ResourceType } from '../../parallelization/ResourceType.js';
import { TaskStatus } from '../../tasks/enums/TaskStatus.js';
import { ITaskQueue } from '../../tasks/ITaskQueue.js';
import { BaseTask } from '../../tasks/models/BaseTask.js';
import {
  allocateMediaId,
  IAgentJobRecord,
  IAgentTool,
  IMediaRecord,
  IToolContext,
  IToolParameters,
  IToolResult,
  mediaCleanupNudge,
  truncateTextWithMediaStore,
  tryRegisterMedia,
} from './IAgentTool.js';
import { guessContentType, resolveContentType } from './MediaContentType.js';

// Delivery coaching: appended to ComfyUI tool results that carry media ids so
// the agent knows held media reaches the user only through chat_reply.
const MEDIA_DELIVERY_HINT =
  "Rendered media is stored in this channel's media store: it reaches the user only when chat_reply includes its media id(s); it persists until media_release removes it.";

// Read-only files are locked through the filesystem's read-only attribute
// (fs.chmod 0o444; Decisions 38, 43, 44). Bundled examples directories are
// readonly by convention. Workflows present at startup are also readonly
// (Decision 128): only workflows created by comfyui_create_workflow during
// the active run may be updated or deleted.
const BASE_PATH = './workflows';

// Per-WorkflowService set of workflow files created by the agent during this
// active run. Keying by the service object ties the allowlist to one bot's
// running instance; a restart constructs a new service and clears it.
const agentCreatedWorkflows = new WeakMap<object, Set<string>>();

function canonicalWorkflowPath(filePath: string): string {
  return path.resolve(filePath);
}

function agentCreatedSet(services: IBotServiceContainer): Set<string> | null {
  const workflowService = services.workflowService as unknown;
  if (typeof workflowService !== 'object' || workflowService === null) {
    return null;
  }
  let created = agentCreatedWorkflows.get(workflowService);
  if (created === undefined) {
    created = new Set<string>();
    agentCreatedWorkflows.set(workflowService, created);
  }
  return created;
}

function markAgentCreatedWorkflow(
  services: IBotServiceContainer,
  filePath: string
): void {
  agentCreatedSet(services)?.add(canonicalWorkflowPath(filePath));
}

function forgetAgentCreatedWorkflow(
  services: IBotServiceContainer,
  filePath: string
): void {
  agentCreatedSet(services)?.delete(canonicalWorkflowPath(filePath));
}

function isAgentCreatedWorkflow(
  services: IBotServiceContainer,
  filePath: string
): boolean {
  return (
    agentCreatedSet(services)?.has(canonicalWorkflowPath(filePath)) ?? false
  );
}

function startupWorkflowReadonlyError(action: 'updated' | 'deleted'): string {
  return `Workflow is readonly because it existed before this Musebot run and cannot be ${action}. Only workflows created with comfyui_create_workflow during this run can be ${action}; create a new workflow instead.`;
}

function getWorkflowBasePath(botId: string | null): string {
  return botId ? `${BASE_PATH}/${botId}` : BASE_PATH;
}

export function getSkillsBasePath(botId: string | null): string {
  return botId
    ? `${BASE_PATH}/${botId}/txt2txt/skills`
    : `${BASE_PATH}/txt2txt/skills`;
}

// Resolves a catalog-relative or bare workflow name to a validated absolute
// path within the workflows tree (symlink-escape-proof).
export function resolveWorkflowPath(
  botId: string | null,
  name: string
): string | null {
  const normalized = name.replaceAll('\\\\', '/').replaceAll('\\', '/');
  if (normalized.includes('..') || path.isAbsolute(normalized)) {
    return null;
  }

  const base = path.resolve(getWorkflowBasePath(botId));
  const candidate = path.resolve(base, normalized);

  if (!candidate.startsWith(base + path.sep) && candidate !== base) {
    return null;
  }

  return candidate;
}

// Unified workflow name contract (the namespace the agent tools share):
// the exact name printed by comfyui_list_workflows always resolves; a
// feature-relative form (`<featureType>/<name>.json` with or without the
// extension) resolves when unambiguous; a bare file name resolves when it is
// unique across feature types. Anything else reports not-found (or the
// colliding names when ambiguous).
export type ICatalogWorkflowResolution =
  | { status: 'resolved'; workflow: IWorkflow }
  | { status: 'not-found' }
  | { status: 'ambiguous'; candidates: string[] };

export function resolveCatalogWorkflow(
  workflows: IWorkflow[] | undefined,
  requestedName: string
): ICatalogWorkflowResolution {
  const requested = requestedName.replaceAll('\\', '/').trim();
  const all = workflows ?? [];
  if (requested === '' || all.length === 0) {
    return { status: 'not-found' };
  }

  const normalized = (value: string): string =>
    value.replaceAll('\\', '/').trim();
  const exact = all.filter(
    (workflow) => normalized(workflow.name) === requested
  );
  if (exact.length === 1 && exact[0] !== undefined) {
    return { status: 'resolved', workflow: exact[0] };
  }
  if (exact.length > 1) {
    return {
      status: 'ambiguous',
      candidates: exact.map((workflow) => normalized(workflow.name)),
    };
  }

  const requestedStem = requested.replace(/\.json$/i, '');
  const stems = all.map((workflow) => ({
    workflow,
    stem: normalized(workflow.name).replace(/\.json$/i, ''),
  }));

  const pick = (
    matches: Array<{ workflow: IWorkflow; stem: string }>
  ): ICatalogWorkflowResolution => {
    if (matches.length === 0) {
      return { status: 'not-found' };
    }
    if (matches.length === 1 && matches[0] !== undefined) {
      return { status: 'resolved', workflow: matches[0].workflow };
    }
    return {
      status: 'ambiguous',
      candidates: matches.map((entry) => normalized(entry.workflow.name)),
    };
  };

  const relative = stems.filter((entry) =>
    entry.stem.endsWith(`/${requestedStem}`)
  );
  if (relative.length > 0) {
    return pick(relative);
  }

  const bareStem = requestedStem.slice(requestedStem.lastIndexOf('/') + 1);
  return pick(
    stems.filter(
      (entry) => entry.stem.slice(entry.stem.lastIndexOf('/') + 1) === bareStem
    )
  );
}

// Model-facing ambiguity error shared by every catalog-name consumer.
export function ambiguousWorkflowError(
  requested: string,
  candidates: string[]
): string {
  return `Workflow name '${requested}' is ambiguous (${candidates.join(', ')}). Use the exact name from comfyui_list_workflows.`;
}

// Maps a catalog entry name (which may embed the './workflows[/botId]' base
// the loader bakes in) to a path relative to the resolution base.
export function catalogEntryPath(
  botId: string | null,
  entryName: string
): string | null {
  let relative = entryName.replaceAll('\\', '/').trim();
  if (relative.startsWith('./')) {
    relative = relative.slice(2);
  }
  if (relative.startsWith('workflows/')) {
    relative = relative.slice('workflows/'.length);
  }
  if (botId !== null && relative.startsWith(`${botId}/`)) {
    relative = relative.slice(botId.length + 1);
  }
  return resolveWorkflowPath(botId, relative);
}

async function isReadonly(filePath: string): Promise<boolean> {
  // Bundled examples are readonly by convention.
  const normalized = filePath.replaceAll('\\', '/');
  if (normalized.includes('/examples/')) {
    return true;
  }

  try {
    const stats = await fs.stat(filePath);
    return (stats.mode & 0o222) === 0;
  } catch {
    return false;
  }
}

// Extracts capability metadata for the workflow listing (Decision 133): the
// Handlebars placeholders the template consumes, its $musebotDefaults title
// and help text, and a short sidecar skill summary.
export function describeWorkflowCapabilities(workflow: IWorkflow): string {
  const lines: string[] = [];

  const defaultsMatch = workflow.workflowString.match(
    /\$musebotDefaults\s*:\s*(\{[\s\S]*?\})\s*,\s*_/
  );
  let defaults: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(workflow.workflowString) as {
      $musebotDefaults?: unknown;
    };
    if (
      typeof parsed.$musebotDefaults === 'object' &&
      parsed.$musebotDefaults !== null
    ) {
      defaults = parsed.$musebotDefaults as Record<string, unknown>;
    }
  } catch {
    defaults = null;
  }
  if (defaults === null && defaultsMatch?.[1] !== undefined) {
    try {
      defaults = JSON.parse(defaultsMatch[1]) as Record<string, unknown>;
    } catch {
      defaults = null;
    }
  }

  const title =
    typeof defaults?.['title'] === 'string' ? defaults['title'].trim() : '';
  const helpText =
    typeof defaults?.['helpText'] === 'string'
      ? defaults['helpText'].trim()
      : '';
  if (title.length > 0) {
    lines.push(`title: ${title}`);
  }
  if (helpText.length > 0) {
    lines.push(
      `about: ${helpText.length > 160 ? `${helpText.slice(0, 157)}...` : helpText}`
    );
  }

  const placeholders = new Set<string>();
  const placeholderPattern = /\{\{\{?\s*([A-Za-z0-9_][A-Za-z0-9_.-]*)/g;
  for (const match of workflow.workflowString.matchAll(placeholderPattern)) {
    const name = match[1];
    if (
      name !== undefined &&
      name.length > 0 &&
      !name.startsWith('!') &&
      name !== 'this'
    ) {
      placeholders.add(name);
    }
  }
  if (placeholders.size > 0) {
    lines.push(`placeholders: ${Array.from(placeholders).join(', ')}`);
  }

  const skillSummary = summarizeWorkflowSkill(workflow.skillString);
  if (skillSummary !== null) {
    lines.push(`skill: ${skillSummary}`);
  }

  const metadata = extractWorkflowMetadata(workflow.workflowString);
  if (metadata !== null) {
    lines.push(`metadata: ${JSON.stringify(metadata)}`);
  }

  return lines.join('; ');
}

function summarizeWorkflowSkill(
  skillString: string | undefined
): string | null {
  if (skillString === undefined) {
    return null;
  }
  const rawLines = skillString.split(/\r?\n/);
  let description = '';
  let inFrontMatter = rawLines[0]?.trim() === '---';
  const bodyLines: string[] = [];
  for (let index = 0; index < rawLines.length; index++) {
    const line = rawLines[index] ?? '';
    if (inFrontMatter) {
      if (index > 0 && line.trim() === '---') {
        inFrontMatter = false;
        continue;
      }
      const match = line.match(/^\s*description\s*:\s*(.+)\s*$/);
      if (match?.[1] !== undefined) {
        description = match[1].replace(/^['"]|['"]$/g, '').trim();
      }
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.length > 0 && !trimmed.startsWith('#')) {
      bodyLines.push(trimmed);
    }
    if (bodyLines.length >= 2) {
      break;
    }
  }
  const summary = (description.length > 0 ? description : bodyLines.join(' '))
    .replace(/\s+/g, ' ')
    .trim();
  if (summary.length === 0) {
    return null;
  }
  return summary.length > 140 ? `${summary.slice(0, 137)}...` : summary;
}

// Recursive full-text search bounds: workflow templates are small JSON files,
// so cap per-file reads and return the matching lines (up to three excerpts per
// workflow) with the workflow path.
const WORKFLOW_SEARCH_MAX_FILE_BYTES = 2 * 1024 * 1024;
const WORKFLOW_SEARCH_MAX_EXCERPTS_PER_FILE = 3;
const WORKFLOW_SEARCH_EXCERPT_CONTEXT = 80;
const WORKFLOW_SEARCH_EXCERPT_LENGTH = 240;

async function listWorkflowJsonFiles(root: string): Promise<string[]> {
  const files: string[] = [];

  async function walk(dir: string): Promise<void> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) {
        files.push(fullPath);
      }
    }
  }

  await walk(root);
  return files;
}

function formatWorkflowSearchEntry(
  relativePath: string,
  content: string,
  contentLower: string,
  queryLower: string
): string | null {
  const pathMatches = relativePath.toLowerCase().includes(queryLower);
  let matchCount = 0;
  let searchFrom = 0;
  const excerptLines: string[] = [];

  for (;;) {
    const index = contentLower.indexOf(queryLower, searchFrom);
    if (index === -1) {
      break;
    }
    matchCount++;

    if (excerptLines.length < WORKFLOW_SEARCH_MAX_EXCERPTS_PER_FILE) {
      const lineStart = content.lastIndexOf('\n', index) + 1;
      const nextNewline = content.indexOf('\n', index);
      const lineEnd = nextNewline === -1 ? content.length : nextNewline;
      const lineNumber = content.slice(0, index).split('\n').length;
      const excerptStart = Math.max(
        lineStart,
        index - WORKFLOW_SEARCH_EXCERPT_CONTEXT
      );
      const excerpt = content
        .slice(
          excerptStart,
          Math.min(lineEnd, excerptStart + WORKFLOW_SEARCH_EXCERPT_LENGTH)
        )
        .trim();
      excerptLines.push(`  line ${lineNumber}: ${excerpt}`);
    }

    searchFrom = index + Math.max(1, queryLower.length);
  }

  if (matchCount === 0 && !pathMatches) {
    return null;
  }

  const details: string[] = [];
  if (pathMatches) {
    details.push('path match');
  }
  if (matchCount > 0) {
    details.push(`${matchCount} content match${matchCount === 1 ? '' : 'es'}`);
  }

  const output = [`- ${relativePath} (${details.join(', ')})`, ...excerptLines];
  if (matchCount > excerptLines.length) {
    output.push(
      `  … ${matchCount - excerptLines.length} more content match${matchCount - excerptLines.length === 1 ? '' : 'es'}`
    );
  }
  return output.join('\n');
}

// Full-text recursive workflow search over the configured workflows tree
// (workflows/[botId]/**.json). Searches the workflow path and raw JSON text;
// sidecar markdown guides and skill packs are deliberately excluded.
export class ComfyUiSearchWorkflowsTool implements IAgentTool {
  readonly name = 'comfyui_search_workflows';
  readonly parallelSafe = true;
  readonly description =
    'Recursively search workflow JSON files (paths and full text contents, case-insensitive) in the configured workflows tree, including nested subdirectories, and return matching workflow paths with line excerpts. Use this to find workflows by model name, node class, metadata guidance, or placeholder before calling comfyui_read_workflow. Sidecar markdown guides and skill packs are not searched (use skill_search for skills).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description:
          'Case-insensitive text to match in workflow paths or JSON contents.',
      },
    },
    required: ['query'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const query = safeString(input['query']).trim();
    if (query.length === 0) {
      return { ok: false, content: 'The query parameter is required.' };
    }

    const botId = this.#services.configurationService.botId || null;
    const root = path.resolve(getWorkflowBasePath(botId));
    const queryLower = query.toLowerCase();
    const files = await listWorkflowJsonFiles(root);
    const matches: string[] = [];

    for (const filePath of files) {
      try {
        const stats = await fs.stat(filePath);
        if (stats.size > WORKFLOW_SEARCH_MAX_FILE_BYTES) {
          continue;
        }
        const content = await fs.readFile(filePath, BufferEncoding.UTF8);
        const relativePath = path
          .relative(root, filePath)
          .replaceAll('\\', '/');
        const entry = formatWorkflowSearchEntry(
          relativePath,
          content,
          content.toLowerCase(),
          queryLower
        );
        if (entry !== null) {
          matches.push(entry);
        }
      } catch {
        // Skip unreadable or disappeared files while walking the tree.
      }
    }

    if (matches.length === 0) {
      return { ok: true, content: `No workflows matched '${query}'.` };
    }

    const output = `Workflows matching '${query}':\n${matches.join('\n')}`;
    return truncateTextWithMediaStore(context, output, {
      inlineLimit: 30000,
      filename: 'comfyui-workflow-search.txt',
      contentType: 'text/plain',
      sourceTool: this.name,
      description: `ComfyUI workflow search results for '${query}'.`,
      sourceDetail: { query },
    });
  }
}

// Lists catalog workflows (locally saved) + bundled presets (Decision 46).
export class ComfyUiListWorkflowsTool implements IAgentTool {
  readonly name = 'comfyui_list_workflows';
  readonly parallelSafe = true;
  readonly description =
    'List ComfyUI workflows: locally saved catalog workflows plus bundled example presets, annotated where available with title/about, $musebotDefaults.metadata guidance (description, best-for uses, parameter ranges, sampler settings), Handlebars placeholders the workflow expects, and a sidecar skill summary. Metadata is guidance for choosing and configuring the workflow; it is not passed to template rendering. Each returned name (exact text) is the canonical identifier accepted by comfyui_read_workflow, comfyui_workflow_metadata, comfyui_validate_workflow, comfyui_update_workflow, comfyui_delete_workflow, and taskqueue_enqueue workflow (feature-relative or unique bare names also resolve).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    _input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    await Promise.resolve();

    const workflows = this.#services.workflowService.workflows;
    const lines = workflows.map((workflow: IWorkflow) => {
      const metadata = describeWorkflowCapabilities(workflow);
      return `- ${workflow.name} (${workflow.type})${metadata.length > 0 ? ` — ${metadata}` : ''}`;
    });

    if (lines.length === 0) {
      return {
        ok: true,
        content: 'No workflows are loaded. Check the workflows/ tree.',
      };
    }

    return { ok: true, content: lines.join('\n') };
  }
}

// Reads a catalog workflow's JSON (Decision 42).
export class ComfyUiReadWorkflowTool implements IAgentTool {
  readonly name = 'comfyui_read_workflow';
  readonly parallelSafe = true;
  readonly description =
    "Read a catalog workflow's JSON template by name (as listed by comfyui_list_workflows). The JSON contains $musebotDefaults (including optional guidance metadata; see comfyui_workflow_metadata) and Handlebars render-time placeholders such as {{{ prompt }}}, {{{ image }}}, and {{{ seed }}}; keep those placeholders verbatim when authoring or editing a workflow. For an image edit, use an img2img workflow whose image input binds {{{ image }}} and supply the source image via taskqueue_enqueue media_id.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description:
          'Workflow name from comfyui_list_workflows (exact listed name preferred; a feature-relative or unique bare name also resolves).',
      },
    },
    required: ['name'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    await Promise.resolve();

    const name = safeString(input['name']);
    const catalog = resolveCatalogWorkflow(
      this.#services.workflowService.workflows,
      name
    );
    if (catalog.status === 'ambiguous') {
      return {
        ok: false,
        content: ambiguousWorkflowError(name, catalog.candidates),
      };
    }
    const workflow =
      catalog.status === 'resolved' ? catalog.workflow : undefined;

    if (workflow === undefined) {
      return {
        ok: false,
        content: `Workflow '${name}' was not found in the catalog.`,
      };
    }

    // Media mode attaches prompting guides as sidecar `.md` files beside each
    // workflow, but agent tool calls source skills exclusively from the
    // instance skills tree (`skill_list` / `skill_read` over
    // `workflows/<botId>/txt2txt/skills`) — sidecar content never enters agent tool
    // output.
    const baseName = workflow.name.split(/[\\/]/).pop() ?? 'workflow';
    const filename = baseName.endsWith('.json') ? baseName : `${baseName}.json`;
    return truncateTextWithMediaStore(context, workflow.workflowString, {
      inlineLimit: 30000,
      filename,
      contentType: 'application/json',
      sourceTool: this.name,
      description: `Workflow template ${workflow.name}.`,
      sourceDetail: { workflow: workflow.name },
    });
  }
}

// Exposes the guidance metadata declared in $musebotDefaults.metadata to the
// agent without affecting Handlebars render-time template variables.
export class ComfyUiWorkflowMetadataTool implements IAgentTool {
  readonly name = 'comfyui_workflow_metadata';
  readonly parallelSafe = true;
  readonly description =
    "Read a catalog workflow's guidance metadata from $musebotDefaults.metadata: description (array of guidance lines), bestFor, tags, release date, source URL, min/max parameter ranges, and acceptable samplerSettings permutations. Use this before choosing parameters or a workflow for a task. Metadata is guidance only and is never substituted into the ComfyUI graph template.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description:
          'Workflow name from comfyui_list_workflows (exact listed name preferred; a feature-relative or unique bare name also resolves).',
      },
    },
    required: ['name'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    await Promise.resolve();

    const name = safeString(input['name']);
    const catalog = resolveCatalogWorkflow(
      this.#services.workflowService.workflows,
      name
    );
    if (catalog.status === 'ambiguous') {
      return {
        ok: false,
        content: ambiguousWorkflowError(name, catalog.candidates),
      };
    }
    if (catalog.status !== 'resolved') {
      return {
        ok: false,
        content: `Workflow '${name}' was not found in the catalog.`,
      };
    }

    const metadata = extractWorkflowMetadata(catalog.workflow.workflowString);
    if (metadata === null) {
      return {
        ok: true,
        content: `Workflow '${catalog.workflow.name}' has no $musebotDefaults.metadata guidance block.`,
      };
    }

    const issues = validateWorkflowMetadata(metadata);
    const lines = [
      `Workflow metadata for ${catalog.workflow.name}:`,
      JSON.stringify(metadata, null, 2),
    ];
    if (issues.length > 0) {
      lines.push(
        '',
        'Metadata issues:',
        ...issues.map((issue) => `- ${issue}`)
      );
    }
    return { ok: issues.length === 0, content: lines.join('\n') };
  }
}

// Creates a workflow: scaffolds a Musebot workflow template (Decision 42).
// The template carries $musebotDefaults and a commented structure the agent
// completes via comfyui_update_workflow + comfyui_validate_workflow.
export class ComfyUiCreateWorkflowTool implements IAgentTool {
  readonly name = 'comfyui_create_workflow';
  readonly write = true;
  readonly description =
    'Create a new catalog workflow: scaffolds a Musebot workflow template under the given feature type. Workflows created here during this run may be edited with comfyui_update_workflow and deleted with comfyui_delete_workflow; workflows that existed before startup and bundled examples are readonly. Complete the graph with comfyui_update_workflow (keep Handlebars render-time placeholders like {{{ prompt }}} and {{{ image }}} verbatim), then check it with comfyui_validate_workflow before submitting it through taskqueue_enqueue.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description:
          'New file name: letters, digits, hyphens, underscores only - no directories, no extension (featureType adds the directory, .json is appended). Editing an existing workflow requires comfyui_update_workflow instead.',
      },
      featureType: {
        type: 'string',
        enum: Object.values(SupportedFeature),
        description: 'Catalog feature type directory (txt2img, img2img, ...).',
      },
      defaults: {
        type: 'object',
        description:
          'Optional $musebotDefaults values (prompt, seed, width, height, steps, cfgScale...)',
        additionalProperties: true,
      },
    },
    required: ['name', 'featureType'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const botId = this.#services.configurationService.botId || null;
    const rawName = safeString(input['name']).trim();
    const name = rawName.replace(/\.json$/i, '');
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      return {
        ok: false,
        content: `Invalid name '${rawName}'. Use a plain file name (letters, digits, hyphens, underscores) with no directories or slashes: featureType selects the directory and .json is added automatically. To edit an existing workflow, pass its exact name from comfyui_list_workflows to comfyui_update_workflow.`,
      };
    }
    const featureType = safeString(input['featureType']);

    if (
      !Object.values(SupportedFeature).includes(featureType as SupportedFeature)
    ) {
      return { ok: false, content: `Unknown feature type '${featureType}'.` };
    }

    const dir = resolveWorkflowPath(botId, featureType);
    if (dir === null) {
      return { ok: false, content: 'Invalid feature type path.' };
    }

    const filePath = path.join(dir, `${name}.json`);

    try {
      await fs.access(filePath);
      return {
        ok: false,
        content: `Workflow '${name}' already exists. Use comfyui_update_workflow to edit it.`,
      };
    } catch {
      // New file — proceed.
    }

    const defaults = (input['defaults'] ?? {}) as Record<string, unknown>;
    const metadata =
      typeof defaults['metadata'] === 'object' && defaults['metadata'] !== null
        ? defaults['metadata']
        : { description: [], bestFor: [], tags: [], samplerSettings: [] };
    const scaffold = {
      $musebotDefaults: {
        prompt: '',
        promptNegative: '',
        workflow: `${featureType}/${name}`,
        ...defaults,
        metadata,
      },
      _comment:
        'Musebot workflow scaffold. Replace node placeholders with a real graph via comfyui_update_workflow, fill in $musebotDefaults.metadata guidance, then validate with comfyui_validate_workflow.',
    };

    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      filePath,
      JSON.stringify(scaffold, null, 2),
      BufferEncoding.UTF8
    );
    markAgentCreatedWorkflow(this.#services, filePath);

    // Reload the catalog so the scaffold resolves by its own name immediately
    // (mirrors comfyui_update_workflow / comfyui_delete_workflow).
    await (this.#services.workflowService as WorkflowService).loadWorkflows();

    void context;
    return {
      ok: true,
      content: `Created workflow scaffold ${featureType}/${name}.json and catalog reloaded.`,
    };
  }
}

// Updates a catalog workflow's JSON (Decision 42). Readonly rejected.
export class ComfyUiUpdateWorkflowTool implements IAgentTool {
  readonly name = 'comfyui_update_workflow';
  readonly write = true;
  readonly description =
    "Overwrite a catalog workflow's JSON content. Readonly workflows are rejected: workflows that existed before this run and bundled examples cannot be updated, only workflows created with comfyui_create_workflow during this run. content is raw JSON: Handlebars render-time placeholders such as {{{ prompt }}}, {{{ image }}}, and {{{ seed }}} are preserved verbatim (not mustache-expanded), so build a complete graph with those placeholders, save it, then validate with comfyui_validate_workflow.";
  readonly rawParameters = ['content'];
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description:
          'Workflow name from comfyui_list_workflows (exact listed name preferred; a feature-relative or unique bare name also resolves).',
      },
      content: {
        type: 'string',
        description:
          'The full new workflow JSON (graph + optional $musebotDefaults).',
      },
    },
    required: ['name', 'content'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const botId = this.#services.configurationService.botId || null;
    const content = safeString(input['content']);

    try {
      JSON.parse(content);
    } catch (error) {
      return {
        ok: false,
        content: `Content is not valid JSON: ${(error as Error).message}`,
      };
    }

    const name = safeString(input['name']);
    const catalog = resolveCatalogWorkflow(
      this.#services.workflowService.workflows,
      name
    );
    if (catalog.status === 'ambiguous') {
      return {
        ok: false,
        content: ambiguousWorkflowError(name, catalog.candidates),
      };
    }
    // Catalog hit: the listed name wins. Otherwise keep the path-form
    // resolution for files not surfaced by the catalog load.
    const filePath =
      catalog.status === 'resolved'
        ? catalogEntryPath(botId, catalog.workflow.name)
        : resolveWorkflowPath(botId, name);
    if (filePath === null) {
      return {
        ok: false,
        content:
          'Invalid workflow name (path escape or absolute path rejected).',
      };
    }

    try {
      await fs.access(filePath);
    } catch {
      return {
        ok: false,
        content: `Workflow '${safeString(input['name'])}' does not exist. Use comfyui_create_workflow first.`,
      };
    }

    if (await isReadonly(filePath)) {
      return {
        ok: false,
        content: 'Workflow is readonly and cannot be updated.',
      };
    }
    if (!isAgentCreatedWorkflow(this.#services, filePath)) {
      return { ok: false, content: startupWorkflowReadonlyError('updated') };
    }

    await fs.writeFile(filePath, content, BufferEncoding.UTF8);

    // Reload the catalog so the next render uses fresh content.
    const workflowService = this.#services.workflowService as WorkflowService;
    await workflowService.loadWorkflows();

    void context;
    return {
      ok: true,
      content: `Workflow ${safeString(input['name'])} updated and catalog reloaded.`,
    };
  }
}

// Deletes a catalog workflow; readonly protected (Decisions 42-43).
export class ComfyUiDeleteWorkflowTool implements IAgentTool {
  readonly name = 'comfyui_delete_workflow';
  readonly destructive = true;
  readonly description =
    'Delete a catalog workflow. Readonly workflows are rejected: workflows that existed before this run, bundled examples, and locked files cannot be deleted; only workflows created with comfyui_create_workflow during this run can be deleted.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description:
          'Workflow name from comfyui_list_workflows (exact listed name preferred; a feature-relative or unique bare name also resolves).',
      },
    },
    required: ['name'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const botId = this.#services.configurationService.botId || null;
    const name = safeString(input['name']);
    const catalog = resolveCatalogWorkflow(
      this.#services.workflowService.workflows,
      name
    );
    if (catalog.status === 'ambiguous') {
      return {
        ok: false,
        content: ambiguousWorkflowError(name, catalog.candidates),
      };
    }
    const filePath =
      catalog.status === 'resolved'
        ? catalogEntryPath(botId, catalog.workflow.name)
        : resolveWorkflowPath(botId, name);

    if (filePath === null) {
      return {
        ok: false,
        content:
          'Invalid workflow name (path escape or absolute path rejected).',
      };
    }

    try {
      await fs.access(filePath);
    } catch {
      return {
        ok: false,
        content: `Workflow '${safeString(input['name'])}' does not exist.`,
      };
    }

    if (await isReadonly(filePath)) {
      return {
        ok: false,
        content: 'Workflow is readonly and cannot be deleted.',
      };
    }
    if (!isAgentCreatedWorkflow(this.#services, filePath)) {
      return { ok: false, content: startupWorkflowReadonlyError('deleted') };
    }

    await fs.rm(filePath);
    forgetAgentCreatedWorkflow(this.#services, filePath);
    await (this.#services.workflowService as WorkflowService).loadWorkflows();

    void context;
    return {
      ok: true,
      content: `Workflow ${safeString(input['name'])} deleted and catalog reloaded.`,
    };
  }
}

// Output/terminal classes never count as dangling: their outputs leave the
// graph (render targets). List grep-verified against the repo's workflow
// graphs plus ComfyUI's standard save/preview nodes.
const OUTPUT_NODE_CLASSES = new Set([
  'SaveImage',
  'PreviewImage',
  'SaveImageWebsocket',
  'SaveAnimatedWEBP',
  'SaveAnimatedPNG',
  'SaveAudio',
  'PreviewAudio',
  'SaveAudioMP3',
  'SaveVideo',
  'PreviewVideo',
  'VHS_VideoCombine',
]);

// Collects node ids referenced by a link-shaped value ("6" from ["6", 0]),
// recursing through nested arrays; string placeholders are ignored.
export function collectReferencedIds(
  value: unknown,
  referenced: Set<string>
): void {
  if (!Array.isArray(value)) {
    return;
  }
  if (typeof value[0] === 'string' && typeof value[1] === 'number') {
    referenced.add(value[0]);
    return;
  }
  for (const element of value) {
    collectReferencedIds(element, referenced);
  }
}

// A node is dangling when no other node consumes any of its outputs and it
// is not itself an output node (Decision 120).
export function findDanglingNodes(
  nodeEntries: ReadonlyArray<
    readonly [string, { class_type?: string; inputs?: Record<string, unknown> }]
  >
): Array<{ id: string; classType: string }> {
  const referenced = new Set<string>();
  for (const [, node] of nodeEntries) {
    for (const value of Object.values(node.inputs ?? {})) {
      collectReferencedIds(value, referenced);
    }
  }

  const dangling: Array<{ id: string; classType: string }> = [];
  for (const [id, node] of nodeEntries) {
    const classType = node.class_type ?? '';
    if (!referenced.has(id) && !OUTPUT_NODE_CLASSES.has(classType)) {
      dangling.push({ id, classType });
    }
  }
  return dangling;
}

// Validates a workflow (Decision 30): syntax parse plus a static dangling-node
// check always; `deep` runs the structural dry-run against /object_info (node
// classes exist, required inputs present, enum values valid). Runs through
// catalog templates or an in-context graph.
export class ComfyUiValidateWorkflowTool implements IAgentTool {
  readonly name = 'comfyui_validate_workflow';
  readonly parallelSafe = true;
  readonly description =
    'Validate workflow JSON: syntax and dangling-node checks always; with deep=true, check node classes and required inputs against the connected ComfyUI host. Pass a catalog name or raw graph JSON (graph accepts workflow templates with Handlebars placeholders such as {{{ prompt }}} and {{{ image }}} verbatim).';
  readonly rawParameters = ['graph'];
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description:
          'Catalog workflow name from comfyui_list_workflows (exact listed name preferred; a feature-relative or unique bare name also resolves), or pass graph instead.',
      },
      graph: {
        type: 'string',
        description:
          'Workflow JSON text held in context (either this or name required); Handlebars placeholders like {{{ prompt }}} are preserved.',
      },
      deep: {
        type: 'boolean',
        description:
          'Run structural validation against /object_info (default true).',
      },
    },
    required: [],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    await Promise.resolve();

    let catalog: ICatalogWorkflowResolution | null = null;
    if (input['name'] !== undefined) {
      catalog = resolveCatalogWorkflow(
        this.#services.workflowService.workflows,
        safeString(input['name'])
      );
      if (catalog.status === 'ambiguous') {
        return {
          ok: false,
          content: ambiguousWorkflowError(
            safeString(input['name']),
            catalog.candidates
          ),
        };
      }
      if (catalog.status === 'not-found') {
        return {
          ok: false,
          content: `Workflow '${safeString(input['name'])}' was not found in the catalog.`,
        };
      }
    }
    const source =
      catalog !== null
        ? catalog.status === 'resolved'
          ? catalog.workflow.workflowString
          : null
        : input['graph'] !== undefined
          ? safeString(input['graph'])
          : null;

    if (source === null) {
      return {
        ok: false,
        content: 'Provide either a catalog workflow name or a graph.',
      };
    }

    let parsed: Record<
      string,
      { class_type?: string; inputs?: Record<string, unknown> }
    >;
    try {
      parsed = JSON.parse(source) as typeof parsed;
    } catch (error) {
      return {
        ok: false,
        content: `Invalid JSON: ${(error as Error).message}`,
      };
    }

    const problems: string[] = [];
    const metadata = (
      parsed as unknown as { $musebotDefaults?: { metadata?: unknown } }
    ).$musebotDefaults?.metadata;
    if (metadata !== undefined) {
      for (const issue of validateWorkflowMetadata(metadata)) {
        problems.push(`Metadata: ${issue}`);
      }
    }
    const nodeEntries = Object.entries(parsed).filter(
      ([, value]) =>
        typeof value === 'object' &&
        value !== null &&
        'class_type' in (value as object)
    );

    if (nodeEntries.length === 0) {
      problems.push(
        'No ComfyUI nodes found (expected entries with class_type).'
      );
    }

    for (const dangling of findDanglingNodes(nodeEntries)) {
      problems.push(
        `Node '${dangling.id}' (${dangling.classType}) is dangling: its output is consumed by no other node. Wire it or remove it.`
      );
    }

    const deep = input['deep'] === undefined ? true : Boolean(input['deep']);

    if (deep) {
      try {
        const objectInfo = await fetchObjectInfo(context.services);
        const nodeTypes = objectInfo as Record<
          string,
          {
            input?: {
              required?: Record<string, unknown>;
              optional?: Record<string, unknown>;
            };
          }
        >;

        for (const [nodeId, node] of nodeEntries) {
          const classType = node.class_type ?? '';
          const nodeSchema = nodeTypes[classType];

          if (nodeSchema === undefined) {
            problems.push(
              `Node '${nodeId}' uses unknown class '${classType}'.`
            );
            continue;
          }

          const required = nodeSchema.input?.required ?? {};
          for (const [inputName, spec] of Object.entries(required)) {
            if (node.inputs?.[inputName] !== undefined) {
              continue;
            }

            // In /object_info, a required spec is either a 2-tuple
            // [typeOrChoiceList, optionsObject] (a widget input) or, for a
            // typed connection, [typeString, { type: 'model' }] style where
            // `options.type` names the link type. Widget tuples carry
            // plain-type options objects without `.type`.
            const options = Array.isArray(spec) ? (spec[1] as unknown) : spec;
            const linkType = (options as { type?: string } | undefined)?.type;
            const isLink =
              typeof linkType === 'string' &&
              ![
                'combo',
                'int',
                'float',
                'string',
                'boolean',
                'number',
              ].includes(linkType.toLowerCase());

            if (isLink) {
              continue; // Link inputs may be satisfied by connections; ComfyUI re-checks.
            }

            problems.push(
              `Node '${nodeId}' (${classType}) is missing required input '${inputName}'.`
            );
          }
        }
      } catch (error) {
        return {
          ok: false,
          content: `Syntax validation passed; deep validation could not reach the ComfyUI host: ${(error as Error).message}`,
        };
      }
    } else {
      void deep;
    }

    if (problems.length === 0) {
      return {
        ok: true,
        content: `Workflow valid (${nodeEntries.length} nodes, deep=${deep}).`,
      };
    }

    return {
      ok: false,
      content: `Workflow invalid:\n- ${problems.slice(0, 20).join('\n- ')}`,
    };
  }
}

async function fetchObjectInfo(
  services: IBotServiceContainer
): Promise<unknown> {
  const client = services.comfyUiClient;
  const hostUrl = joinUrl(client.host, 'object_info');
  const response = await fetch(hostUrl, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) {
    throw new Error(`GET /object_info returned ${response.status}`);
  }
  return await response.json();
}

// Lists models from /object_info enums (Decision 25) with optional refresh
// (refresh clears nothing server-side — /object_info is always live; the
// toggle is honored as a no-op marker for the agent's benefit).
export class ComfyUiListModelsTool implements IAgentTool {
  readonly name = 'comfyui_list_models';
  readonly parallelSafe = true;
  readonly description =
    'List model files available on the ComfyUI host (checkpoints, LoRAs, VAEs...) with an optional refresh toggle.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      refresh: {
        type: 'boolean',
        description: 'Reserved refresh toggle (listings are live).',
      },
    },
    required: [],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    void input;
    const objectInfo = (await fetchObjectInfo(context.services)) as Record<
      string,
      unknown
    >;

    const modelNodes = [
      'CheckpointLoaderSimple',
      'CheckpointLoader',
      'LoraLoader',
      'LoraLoaderModelOnly',
      'VAELoader',
      'CLIPLoader',
      'UNETLoader',
      'ControlNetLoader',
      'UpscaleModelLoader',
    ];

    const lines: string[] = [];
    for (const nodeName of modelNodes) {
      const schema = objectInfo[nodeName] as
        | {
            input?: { required?: Record<string, unknown> };
          }
        | undefined;

      const required = schema?.input?.required;
      if (required === undefined) {
        continue;
      }

      for (const [inputName, spec] of Object.entries(required)) {
        const tuple = spec as [unknown, { values?: unknown }];
        // Combo inputs come in two shapes across backends and custom nodes:
        // stock ComfyUI emits [values, options], some custom nodes emit
        // [inputType, { values }].
        const values = Array.isArray(tuple[0]) ? tuple[0] : tuple[1]?.values;
        if (!Array.isArray(values)) {
          continue;
        }

        lines.push(
          `${nodeName}.${inputName}: ${(values as string[]).slice(0, 40).join(' | ')}`
        );
      }
    }

    if (lines.length === 0) {
      return {
        ok: true,
        content: 'No model enums discovered in /object_info.',
      };
    }

    return truncateTextWithMediaStore(context, lines.join('\n'), {
      inlineLimit: 30000,
      filename: 'comfyui-models.txt',
      sourceTool: this.name,
      description: 'ComfyUI model listings from /object_info.',
      sourceDetail: { modelNodes },
    });
  }
}

// Lists node schemas (Decision 25): one node or all (names only when broad).
export class ComfyUiListNodesTool implements IAgentTool {
  readonly name = 'comfyui_list_nodes';
  readonly parallelSafe = true;
  readonly description =
    "Query ComfyUI node schemas. Pass node_class for one node's full schema; omit it to list all node class names.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      node_class: {
        type: 'string',
        description: 'A single node class (e.g. KSampler).',
      },
    },
    required: [],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const nodeClass = input['node_class'];

    if (typeof nodeClass === 'string' && nodeClass.length > 0) {
      const url = joinUrl(
        context.services.comfyUiClient.host,
        `object_info/${encodeURIComponent(nodeClass)}`
      );
      const response = await fetch(url, { signal: AbortSignal.timeout(20000) });

      if (!response.ok) {
        return {
          ok: false,
          content: `GET /object_info/${nodeClass} returned ${response.status}.`,
        };
      }

      const body = JSON.stringify(await response.json(), null, 1);
      return truncateTextWithMediaStore(context, body, {
        inlineLimit: 30000,
        filename: `comfyui-node-${nodeClass.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`,
        contentType: 'application/json',
        sourceTool: this.name,
        description: `ComfyUI node schema for ${nodeClass}.`,
        sourceDetail: { nodeClass },
      });
    }

    const objectInfo = (await fetchObjectInfo(context.services)) as Record<
      string,
      unknown
    >;
    const names = Object.keys(objectInfo).sort();
    const body = `${names.length} node classes:\n${names.join('\n')}`;
    return truncateTextWithMediaStore(context, body, {
      inlineLimit: 30000,
      filename: 'comfyui-nodes.txt',
      sourceTool: this.name,
      description: 'ComfyUI node class list.',
      sourceDetail: { nodeCount: names.length },
    });
  }
}

// System stats (Decision 52).
export class ComfyUiSystemStatsTool implements IAgentTool {
  readonly name = 'comfyui_system_stats';
  readonly parallelSafe = true;
  readonly description =
    'Read ComfyUI host context: GPU/VRAM, queue depth, and version — pre-submission capacity signal.';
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
    const client = context.services.comfyUiClient;
    const stats = await client.getSystemStats();

    const devices = (stats.devices ?? []).map(
      (device) =>
        `GPU: ${device.name}, torch VRAM free/total: ${Math.round(device.torch_vram_free / 1e6)}MB/${Math.round(device.torch_vram_total / 1e6)}MB, raw free ${Math.round(device.vram_free / 1e6)}MB of ${Math.round(device.vram_total / 1e6)}MB`
    );

    return { ok: true, content: JSON.stringify({ devices }, null, 2) };
  }
}

// Queue status (Decision 33): read both ComfyUI queue endpoints directly.
export class ComfyUiQueueStatusTool implements IAgentTool {
  readonly name = 'comfyui_queue_status';
  readonly parallelSafe = true;
  readonly description =
    'View ComfyUI queue state: running and pending jobs (prompt ids plus queued timestamps).';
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
    const client = context.services.comfyUiClient;

    const queueUrl = joinUrl(client.host, 'queue');
    const historyUrl = joinUrl(client.host, 'history?max_items=5');

    const [queueResponse, historyResponse] = await Promise.all([
      fetch(queueUrl, { signal: AbortSignal.timeout(10000) }),
      fetch(historyUrl, { signal: AbortSignal.timeout(10000) }),
    ]);

    if (!queueResponse.ok || !historyResponse.ok) {
      return {
        ok: false,
        content: `Queue endpoints returned ${queueResponse.status}/${historyResponse.status}.`,
      };
    }

    const queue = (await queueResponse.json()) as {
      queue_running?: unknown[];
      queue_pending?: unknown[];
    };
    const history = (await historyResponse.json()) as Record<
      string,
      { status?: { status_str?: string; completed?: boolean } }
    >;

    const lines = [
      `running: ${(queue.queue_running ?? []).length}, pending: ${(queue.queue_pending ?? []).length}`,
    ];

    const recent = Object.entries(history)
      .slice(0, 5)
      .map(
        ([promptId, entry]) =>
          `- ${promptId}: ${entry.status?.status_str ?? 'unknown'}${entry.status?.completed ? ' (completed)' : ''}`
      );
    lines.push(...recent);

    return { ok: true, content: lines.join('\n') };
  }
}

// Lists renders submitted via comfyui_execute_workflow during this
// conversation session, with prompt ids, status, and held media ids.
export class ComfyUiListJobsTool implements IAgentTool {
  readonly name = 'comfyui_list_jobs';
  readonly description =
    'List ComfyUI render jobs submitted in this conversation (workflow, prompt id, status, held media ids) to recover results or check progress.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };

  execute(
    _input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const jobs = context.comfyUiJobs;
    if (jobs.length === 0) {
      return Promise.resolve({
        ok: true,
        content: 'No ComfyUI jobs have been submitted in this conversation.',
      });
    }

    const lines = jobs.map((job, index) => {
      const parts = [
        `${index + 1}. ${job.workflow}`,
        `prompt_id=${job.promptId ?? 'unknown'}`,
        `status=${job.status}`,
        `media=[${job.mediaIds.join(', ')}]`,
      ];
      if (job.error !== undefined) {
        parts.push(`error=${job.error}`);
      }
      parts.push(
        `(started ${job.startedAt}${job.finishedAt !== undefined ? `, finished ${job.finishedAt}` : ''})`
      );
      return parts.join(' ');
    });

    return Promise.resolve({ ok: true, content: lines.join('\n') });
  }
}

// Fetches completed job outputs (Decision 50). Bytes are held in the media
// registry — never written to disk.
export class ComfyUiFetchResultsTool implements IAgentTool {
  readonly name = 'comfyui_fetch_results';
  readonly description =
    "Fetch a completed ComfyUI job's output media by prompt id. Media is held in memory; reference it later by media id (e.g. for chat_reply attachments or workflow image inputs).";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      prompt_id: {
        type: 'string',
        description:
          'The ComfyUI prompt id from comfyui_queue_status or a submission result.',
      },
    },
    required: ['prompt_id'],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const promptId = safeString(input['prompt_id']);
    const client = context.services.comfyUiClient;

    const url = joinUrl(client.host, 'history');
    url.searchParams.set('max_items', '20');
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });

    if (!response.ok) {
      return {
        ok: false,
        content: `GET /history returned ${response.status}.`,
      };
    }

    const history = (await response.json()) as Record<
      string,
      {
        status?: {
          status_str?: string;
          completed?: boolean;
          messages?: unknown[];
        };
        outputs?: Record<
          string,
          Record<
            string,
            Array<{ filename?: string; subfolder?: string; type?: string }>
          >
        >;
      }
    >;

    const entry = history[promptId];
    if (entry === undefined) {
      return {
        ok: false,
        content: `Prompt id '${promptId}' is not in recent history (checked 20 most recent).`,
      };
    }

    if (entry.status?.completed !== true) {
      const statusStr = entry.status?.status_str ?? 'unknown';

      if (statusStr === 'error') {
        // Errored jobs carry execution_error status messages with the failing
        // node and exception — surface them instead of dead-ending.
        const errors = (entry.status?.messages ?? [])
          .filter(
            (message): message is [string, Record<string, unknown>] =>
              Array.isArray(message) && message[0] === 'execution_error'
          )
          .map(([kind, detail]) => {
            void kind;
            const nodeType = detail['node_type'];
            const nodeId = detail['node_id'];
            const node =
              typeof nodeType === 'string'
                ? nodeType
                : typeof nodeId === 'string'
                  ? nodeId
                  : 'unknown node';
            const rawMessage = detail['exception_message'] ?? 'unknown error';
            const message =
              typeof rawMessage === 'string'
                ? rawMessage
                : JSON.stringify(rawMessage);
            return `- ${node}: ${message}`;
          });

        return {
          ok: false,
          content: `Job ${promptId} errored server-side; there are no results to fetch.\n${errors.join('\n') || 'No execution_error details were recorded in history.'}`,
        };
      }

      return {
        ok: false,
        content: `Job ${promptId} is not complete yet (status: ${statusStr}).`,
      };
    }

    const media: IMediaRecord[] = [];
    const lines: string[] = [];
    let index = 0;

    for (const [nodeId, outputs] of Object.entries(entry.outputs ?? {})) {
      for (const [outputKey, outputItems] of Object.entries(outputs)) {
        if (!Array.isArray(outputItems)) {
          continue;
        }

        for (const item of outputItems) {
          if (item.filename === undefined) {
            continue;
          }

          const blob = await fetchMediaBlob(
            client,
            item.filename,
            item.subfolder ?? '',
            item.type ?? 'output'
          );

          const mediaId = allocateMediaId(context, `${promptId}-${index++}`);
          const filename = item.filename;
          const record: IMediaRecord = {
            id: mediaId,
            filename,
            contentType: guessContentType(filename),
            bytes: blob,
            sourceTool: this.name,
            sourceDetail: { promptId, nodeId, outputKey },
            description: `Output "${outputKey}" of ComfyUI job ${promptId} (node ${nodeId}).`,
            requestedBy: { userId: context.userId, username: context.username },
          };
          const budgetError = tryRegisterMedia(context, record);

          if (budgetError !== null) {
            lines.push(`media: ${mediaId} — skipped: ${budgetError}`);
            continue;
          }

          lines.push(`media: ${record.id} (${filename}, ${blob.length} bytes)`);
          media.push(record);
        }
      }
    }

    if (media.length === 0) {
      return {
        ok: false,
        content: `Job ${promptId} completed with no fetchable outputs.`,
      };
    }

    lines.push(MEDIA_DELIVERY_HINT);
    const nudge = mediaCleanupNudge(context);
    if (nudge.length > 0) {
      lines.push(nudge);
    }

    return {
      ok: true,
      media,
      content: `Fetched ${media.length} output(s):\n${lines.join('\n')}`,
    };
  }
}

// Interrupt (Decision 51): cancels the executing job on the agent's host
// (scoped by the agent submitting through this client only).
export class ComfyUiInterruptTool implements IAgentTool {
  readonly name = 'comfyui_interrupt';
  readonly description =
    'Cancel the currently executing ComfyUI job (only jobs this agent submitted are targeted; the shared queue is untouched).';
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
    const client = context.services.comfyUiClient;

    const url = joinUrl(client.host, 'interrupt');
    const response = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      return {
        ok: false,
        content: `POST /interrupt returned ${response.status}.`,
      };
    }

    return { ok: true, content: 'Interrupt signal sent to the executing job.' };
  }
}

// Estimate (Decision 53): heuristic per-workflow duration + queue position.
export class ComfyUiEstimateTool implements IAgentTool {
  readonly name = 'comfyui_estimate';
  readonly parallelSafe = true;
  readonly description =
    "Estimate a workflow job's duration (heuristic range: recent measured runs of this workflow plus queue depth). Not a guarantee.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      workflow: {
        type: 'string',
        description:
          'Catalog workflow name (as listed by comfyui_list_workflows).',
      },
    },
    required: ['workflow'],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const workflow = safeString(input['workflow']);

    const queueUrl = joinUrl(context.services.comfyUiClient.host, 'queue');
    const queueResponse = await fetch(queueUrl, {
      signal: AbortSignal.timeout(10000),
    });

    let pending = 0;
    if (queueResponse.ok) {
      const queue = (await queueResponse.json()) as {
        queue_pending?: unknown[];
      };
      pending = (queue.queue_pending ?? []).length;
    }

    const runs = estimateLedger.get(workflow) ?? [];
    const averageMs =
      runs.length > 0 ? runs.reduce((a, b) => a + b, 0) / runs.length : 120000;

    const low = Math.round((averageMs / 1000) * 0.7);
    const high = Math.round((averageMs / 1000) * 1.5);

    return {
      ok: true,
      content: `${workflow}: estimated ${low}-${high}s of render time plus queue wait for ~${pending} pending job(s). Range is heuristic, not a guarantee.`,
    };
  }
}

// Per-workflow run-duration ledger (Decision 53 bookkeeping): keyed by
// catalog workflow name, in submission order, capped at 20 samples.
export const estimateLedger: Map<string, number[]> = new Map();

function recordEstimate(
  workflowName: string,
  startMs: number,
  endMs: number
): void {
  const runs = estimateLedger.get(workflowName) ?? [];
  runs.push(endMs - startMs);
  if (runs.length > 20) {
    runs.shift();
  }
  estimateLedger.set(workflowName, runs);
}

// Executes a workflow (Decisions 3, 12, 21, 23, 25, 29): enqueues a real
// ComfyUI render task — LLM-unload waits, retries, timeouts intact. The
// variation toggles attach the standard mutators to the render in a fixed
// order. Optional media binding base64-inlines a fetched attachment into a
// base64 load node. Resolves when the render task completes; the caller
// receives the media registry ids.
// One entry's render result from the fan-out: per-render success carries the
// registered media and its duration; per-render failure carries the
// model-facing message that lands on the render's failure line. The
// discriminant is a string literal — boolean literal discriminants do not
// narrow under this repository's non-strict (no strictNullChecks) setup.
type ComfyUiRenderOutcome =
  | { status: 'rendered'; media: IMediaRecord[]; seconds: number }
  | { status: 'failed'; message: string };

export class ComfyUiExecuteWorkflowTool implements IAgentTool {
  readonly name = 'comfyui_execute_workflow';
  readonly description = `Execute ComfyUI workflows as queued renders. Pass a renders array of 1-${DiscordConstants.MaxAttachmentsPerMessage} parameter sets: each entry carries a catalog workflow name (with optional prompt/seed/etc. overrides and variation toggles: randomize_prompt, expand_prompt, adjust_guidance) or a full in-context graph, and media from chat_read_message or comfyui_fetch_results can bind into base64 load nodes with media_id. One render is a one-element array.`;
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      renders: {
        // The cap tracks Discord's per-message attachment limit: outputs leave
        // the session as chat_reply/media attachments, so more renders than
        // Discord accepts in one message could never ship together.
        type: 'array',
        description: `One parameter set per render; up to ${DiscordConstants.MaxAttachmentsPerMessage}.`,
        items: {
          type: 'object',
          properties: {
            workflow: {
              type: 'string',
              description: 'Catalog workflow name (either this or graph).',
            },
            graph: {
              type: 'string',
              description:
                'Full workflow JSON in context (either this or workflow).',
            },
            prompt: {
              type: 'string',
              description: 'Override/define the prompt for this render.',
            },
            seed: { type: 'number', description: 'Override the seed.' },
            width: { type: 'number', description: 'Override width.' },
            height: { type: 'number', description: 'Override height.' },
            steps: { type: 'number', description: 'Override sampler steps.' },
            cfgScale: { type: 'number', description: 'Override CFG scale.' },
            randomize_prompt: {
              type: 'boolean',
              description: 'Apply the random prompt mutator.',
            },
            expand_prompt: {
              type: 'boolean',
              description: 'Apply the prompt expansion mutator.',
            },
            adjust_guidance: {
              type: 'number',
              description:
                'Guidance scale delta passed to the guidance mutator (use +/- from config interval).',
            },
            media_id: {
              type: 'string',
              description:
                "Media id from chat_read_message / comfyui_fetch_results to inject as base64 in the graph's load node(s).",
            },
          },
          additionalProperties: false,
        },
        minItems: 1,
        maxItems: DiscordConstants.MaxAttachmentsPerMessage,
      },
    },
    required: ['renders'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;
  readonly #logger: ILogger;
  readonly #taskQueue: ITaskQueue;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
    this.#logger = services.getLogger('ComfyUiExecuteWorkflowTool');
    this.#taskQueue = services.taskQueue;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const rawRenders = input['renders'];

    if (!Array.isArray(rawRenders) || rawRenders.length === 0) {
      return {
        ok: false,
        content: `Provide a renders array (1-${DiscordConstants.MaxAttachmentsPerMessage} parameter sets).`,
      };
    }

    if (rawRenders.length > DiscordConstants.MaxAttachmentsPerMessage) {
      return {
        ok: false,
        content: `At most ${DiscordConstants.MaxAttachmentsPerMessage} renders per call; received ${rawRenders.length}.`,
      };
    }

    // Fan-out: each entry runs the same single-render pipeline it would run
    // on its own, every entry enqueues its own queued task, and the call
    // blocks until every render settles (they serialize in the queue per
    // ComfyUI host; task placement, not this call, provides the VRAM guard).
    const outcomes = await Promise.allSettled(
      rawRenders.map((entry, index) =>
        this.#runRender(
          typeof entry === 'object' && entry !== null
            ? (entry as Record<string, unknown>)
            : {},
          index + 1,
          context
        )
      )
    );

    const lines: string[] = [];
    const media: IMediaRecord[] = [];
    let anySucceeded = false;

    for (const [index, settled] of outcomes.entries()) {
      const renderIndex = index + 1;

      if (settled.status === 'fulfilled') {
        const outcome = settled.value;
        if (outcome.status === 'rendered') {
          anySucceeded = true;
          lines.push(`Render ${renderIndex} (${outcome.seconds}s):`);
          for (const record of outcome.media) {
            lines.push(
              `media: ${record.id} (${record.filename}, ${record.bytes.length} bytes)`
            );
            media.push(record);
          }
          continue;
        }

        lines.push(`Render ${renderIndex} failed: ${outcome.message}`);
        continue;
      }

      lines.push(
        `Render ${renderIndex} failed: ${(settled.reason as Error).message}`
      );
    }

    if (media.length > 0) {
      lines.push(MEDIA_DELIVERY_HINT);
    }

    return { ok: anySucceeded, media, content: lines.join('\n') };
  }

  // One entry's render pipeline (formerly the whole execute body): entry
  // validation, the render request build + mutators + graph rendering, and
  // the queued task await. Entry-level validation failures are returned as
  // the render's failure message instead of rejecting the whole call.
  async #runRender(
    entry: Record<string, unknown>,
    renderIndex: number,
    context: IToolContext
  ): Promise<ComfyUiRenderOutcome> {
    const workflowName =
      entry['workflow'] !== undefined ? safeString(entry['workflow']) : null;
    const graphJson =
      entry['graph'] !== undefined ? safeString(entry['graph']) : null;

    if (workflowName === null && graphJson === null) {
      return {
        status: 'failed',
        message: 'Provide either a catalog workflow name or a full graph.',
      };
    }

    let workflow: IWorkflow | null = null;

    if (workflowName !== null) {
      workflow =
        this.#services.workflowService.workflows.find(
          (w) => w.name === workflowName
        ) ?? null;
      if (workflow === null) {
        return {
          status: 'failed',
          message: `Workflow '${workflowName}' was not found in the catalog.`,
        };
      }
    }

    // Build the render request the same way media mode does.
    const renderRequest =
      workflow !== null
        ? this.#services.workflowService.getWorkflowDefaults(workflow)
        : new SerializableRenderRequest();

    if (workflowName !== null) {
      renderRequest.workflow = workflowName;
    }

    if (typeof entry['prompt'] === 'string') {
      renderRequest.prompt = entry['prompt'];
    }
    if (typeof entry['seed'] === 'number') {
      renderRequest.seed = entry['seed'];
    }
    if (typeof entry['width'] === 'number') {
      renderRequest.width = entry['width'];
    }
    if (typeof entry['height'] === 'number') {
      renderRequest.height = entry['height'];
    }
    if (typeof entry['steps'] === 'number') {
      renderRequest.steps = entry['steps'];
    }
    if (typeof entry['cfgScale'] === 'number') {
      renderRequest.cfgScale = entry['cfgScale'];
    }

    // Optional media binding (Decision 29): base64 from the registry into the
    // graph's load node(s) — the media mode mutator path (ContextualMedia).
    const mediaId =
      typeof entry['media_id'] === 'string' ? entry['media_id'] : null;
    if (mediaId !== null) {
      const record = context.mediaRegistry.get(mediaId);
      if (record === undefined) {
        return {
          status: 'failed',
          message: `Media id '${mediaId}' is not registered in this session.`,
        };
      }
      renderRequest.image = record.bytes.toString('base64');
    }

    // Variation toggles (Decision 23): apply mutators in a fixed order.
    const mutators: IWorkflowMutator[] = this.#collectMutators(entry, context);

    let effectiveWorkflow = workflow;
    for (const mutator of mutators) {
      const mutated = await this.#applyMutator(
        mutator,
        renderRequest,
        effectiveWorkflow,
        entry
      );
      if (mutated === null) {
        continue;
      }
      Object.assign(renderRequest, mutated);
      effectiveWorkflow =
        this.#services.workflowService.workflows.find(
          (w) => w.name === mutated.workflow
        ) ?? effectiveWorkflow;
    }

    // For in-context graphs: JSON-parse + template substitute the media and
    // overrides directly into the graph text (Decision 22: cheap syntactic
    // validation at the boundary).
    if (effectiveWorkflow === null && graphJson !== null) {
      try {
        JSON.parse(graphJson);
      } catch (error) {
        return {
          status: 'failed',
          message: `Graph JSON is invalid: ${(error as Error).message}`,
        };
      }

      effectiveWorkflow = {
        name: 'agent/adhoc-graph',
        type: SupportedFeature.Txt2Img,
        workflowString: this.#renderAdhocGraph(graphJson, renderRequest),
      };
    }

    if (effectiveWorkflow === null) {
      return {
        status: 'failed',
        message: 'No workflow resolved for execution.',
      };
    }

    const prompt = this.#services.workflowService.renderWorkflow(
      effectiveWorkflow,
      renderRequest
    );

    const started = Date.now();
    const outcome = await this.#enqueueRender(
      context,
      prompt,
      effectiveWorkflow.name,
      renderRequest,
      renderIndex
    );

    if (outcome.error !== null) {
      return { status: 'failed', message: outcome.error.message };
    }

    recordEstimate(
      renderRequest.workflow ?? effectiveWorkflow.name,
      started,
      outcome.doneAt
    );

    const seconds = Math.round((outcome.doneAt - started) / 1000);
    return { status: 'rendered', media: outcome.media, seconds };
  }

  #collectMutators(
    input: Record<string, unknown>,
    context: IToolContext
  ): IWorkflowMutator[] {
    const services = context.services;
    const mutators: IWorkflowMutator[] = [];

    // Fixed order per Decision 23 (builder call): retry → random → expand →
    // guidance.
    if (input['randomize_prompt'] === true) {
      mutators.push(this.#wrap(new RandomPromptMutator(services)));
    }
    if (input['expand_prompt'] === true) {
      mutators.push(this.#wrap(new ExpandPromptMutator(services)));
    }
    if (typeof input['adjust_guidance'] === 'number') {
      mutators.push(this.#wrap(new GuidanceScaleMutator(services)));
    }

    void input;
    return mutators;
  }

  async #applyMutator(
    mutator: IWorkflowMutator,
    renderRequest: SerializableRenderRequest,
    workflow: IWorkflow | null,
    input: Record<string, unknown>
  ): Promise<SerializableRenderRequest | null> {
    if (workflow === null) {
      return null;
    }

    // Mutators demand a Message|ButtonInteraction; agent turns carry none of
    // Discord's interactive surfaces. RetryMutator et al. only read
    // `userDisplay` — hand them a minimal stub (Decision 23 amendment).
    const stubInteraction = {
      content: JSON.stringify(renderRequest),
      userDisplay: safeString(input['_username']) || 'agent',
    } as unknown as import('discord.js').Message;

    try {
      const mutated = await mutator.mutate(
        renderRequest,
        stubInteraction,
        workflow
      );
      return mutated;
    } catch (error) {
      this.#logger.warn(
        `Mutator ${mutator.constructor.name} failed to apply:`,
        error
      );
      return null;
    }
  }

  // Enqueues the render as a real queued ComfyUI task (Decision 21). The
  // render's position in its call is folded into the media id so same-
  // millisecond fan-out completions cannot collide in the id-keyed registry.
  async #enqueueRender(
    context: IToolContext,
    prompt: unknown,
    workflowName: string,
    renderRequest: SerializableRenderRequest,
    renderIndex: number
  ): Promise<{ error: Error | null; media: IMediaRecord[]; doneAt: number }> {
    const agentContext = context;
    const job: IAgentJobRecord = {
      id: `job-${context.comfyUiJobs.length + 1}`,
      workflow: workflowName,
      promptId: null,
      status: 'pending',
      mediaIds: [],
      startedAt: new Date().toISOString(),
    };
    context.comfyUiJobs.push(job);

    const task = this.#buildRenderTask(
      context,
      prompt,
      renderRequest,
      (promptId: string): void => {
        job.promptId = promptId;
        if (job.status === 'pending') {
          job.status = 'running';
        }
      }
    );

    return await new Promise((resolve) => {
      task.onSuccess = (mediaCollection: MediaCollectionResponse): void => {
        const media: IMediaRecord[] = [];
        let index = 0;

        for (const containers of Object.values(mediaCollection)) {
          containers.forEach((mediaContainer) => {
            void (async (): Promise<void> => {
              const file = Buffer.from(await mediaContainer.blob.arrayBuffer());
              const mediaId = `${workflowName}-${renderIndex}-${Date.now()}-${index++}`;

              const record: IMediaRecord = {
                id: mediaId,
                filename: mediaContainer.media.filename ?? 'output',
                contentType: resolveContentType(
                  mediaContainer.blob.type,
                  mediaContainer.media.filename ?? ''
                ),
                bytes: file,
                sourceTool: this.name,
                sourceDetail: {
                  workflow: workflowName,
                  promptId: renderRequest.seed,
                  channel: agentContext.channelId,
                },
                description: `Render output of workflow ${workflowName} (job ${renderRequest.seed}).`,
                requestedBy: {
                  userId: agentContext.userId,
                  username: agentContext.username,
                },
              };

              const registryError = tryRegisterMedia(agentContext, record);
              if (registryError !== null) {
                this.#services
                  .getLogger('ComfyUiExecuteWorkflowTool')
                  .warn(
                    `Render output ${mediaId} rejected by the media budget: ${registryError}`
                  );
                return;
              }

              media.push(record);
            })();
          });
        }

        setTimeout((): void => {
          job.finishedAt = new Date().toISOString();
          if (media.length === 0) {
            const message = 'The render completed with no fetchable outputs.';
            job.status = 'failed';
            job.error = message;
            resolve({
              error: new Error(message),
              media: [],
              doneAt: Date.now(),
            });
            return;
          }

          job.status = 'completed';
          job.mediaIds = media.map((record) => record.id);
          resolve({ error: null, media, doneAt: Date.now() });
        }, 250);
      };

      task.onFailure = (error: Error): void => {
        job.status = 'failed';
        job.error = error.message;
        job.finishedAt = new Date().toISOString();
        resolve({ error, media: [], doneAt: Date.now() });
      };

      this.#logger.info(
        `Enqueueing agent render for workflow ${workflowName}.`
      );
      this.#taskQueue.add(task as never);
    });
  }

  // Subclasses the ComfyUI base just enough to run the workflow prompt; the
  // media-mode interaction tasks are Discord-bound, so the agent enqueues a
  // minimal typed render task of its own (ComfyUiBaseTask keeps the
  // LLM-unload wait). Typed BaseTask<void>: the callback contract.
  #buildRenderTask(
    context: IToolContext,
    prompt: unknown,
    _renderRequest: SerializableRenderRequest,
    onPromptId?: (promptId: string) => void
  ): BaseTask<MediaCollectionResponse> {
    const container = context.services;

    class AgentRenderTask extends BaseTask<MediaCollectionResponse> {
      comfyUiClientRef: ComfyUiClient;
      onPromptId?: (promptId: string) => void;

      constructor(services: IBotServiceContainer) {
        super(services);
        this.logger = services.getLogger('AgentRenderTask');
        this.comfyUiClientRef = services.comfyUiClient;
        this.onPromptId = onPromptId;

        // The parent agent loop task busy-waits on this render's completion
        // promise (#enqueueRender resolves via onSuccess/onFailure). Marking
        // the render a child task routes it to the '_child' channel, which is
        // always distinct from the parent's channel — keeping the render
        // runnable even when the serial strategy forces every LLM and media
        // task onto one queue (mirrors LlmMessageTask's prompt-expansion
        // children). The serial-mode VRAM guard still sees it: the companion
        // busy check scans child channels too.
        this.isChild = true;
      }

      override get resourceType(): ResourceType {
        return ResourceType.Media;
      }

      override get taskChannel(): string {
        return this.parallelizationStrategy.getTaskChannel(
          this.resourceType,
          this.isChild,
          this.comfyUiClientRef.host
        );
      }

      override async process(): Promise<void> {
        await super.process();
        try {
          const mediaCollection = await this.comfyUiClientRef.render(
            [prompt as never],
            this.onPromptId
          );
          this.taskStatus = TaskStatus.Successful;
          this.invokeOnSuccess(mediaCollection);
        } catch (error) {
          this.taskStatus = TaskStatus.Failed;
          throw error;
        }
      }

      override async postProcess(): Promise<void> {
        await super.postProcess();

        // The awaiting #enqueueRender promise only settles via onSuccess or
        // onFailure. The queue calls postProcess once the task is terminal —
        // dead at attempts-exhausted or after a terminal error, successful
        // otherwise — so surface the failure here and let the agent turn
        // report it to the model instead of hanging on the promise forever.
        if (
          this.taskStatus === TaskStatus.Dead ||
          this.taskStatus === TaskStatus.Failed
        ) {
          this.invokeOnFailure(
            this.lastError ??
              new Error('The render task failed without a captured error.')
          );
        }
      }
    }

    return new (
      AgentRenderTask as new (
        services: IBotServiceContainer
      ) => BaseTask<MediaCollectionResponse>
    )(container);
  }

  // Renders the in-context graph with prompt + media substitutions.
  #renderAdhocGraph(
    graphJson: string,
    renderRequest: SerializableRenderRequest
  ): string {
    let graph = graphJson;

    if (typeof renderRequest.prompt === 'string') {
      // Standard ComfyUI placeholder convention in agent-authored graphs.
      graph = graph.replaceAll('${prompt}', renderRequest.prompt);
    }

    return graph;
  }

  #wrap(mutator: {
    mutate: IWorkflowMutator['mutate'];
    types: unknown[];
    interactions: unknown[];
    contentMessage: string;
    additionalAttachments: unknown[];
  }): IWorkflowMutator {
    return mutator as unknown as IWorkflowMutator;
  }
}

// Marks an agent-authored file readonly — one-way (Decision 44). Validated
// files require a successful run first (workflows: estimateLedger entry for
// the catalog name; skills need no gate).
export class FileMarkReadonlyTool implements IAgentTool {
  readonly name = 'file_mark_readonly';
  readonly destructive = true;
  readonly description =
    'Lock an agent-authored file readonly (one-way; no undo). Workflows must have completed at least one successful run; skills have no validation gate.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description:
          'Workflow or skill path (workflows/... or workflows/.../txt2txt/skills/...).',
      },
    },
    required: ['path'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const target = safeString(input['path']);
    const botId = this.#services.configurationService.botId || null;

    if (target.endsWith('.json')) {
      const filePath = resolveWorkflowPath(botId, target);
      if (filePath === null) {
        return { ok: false, content: 'Invalid workflow path.' };
      }

      try {
        await fs.access(filePath);
      } catch {
        return { ok: false, content: `Workflow '${target}' does not exist.` };
      }

      if (await isReadonly(filePath)) {
        return { ok: false, content: 'Workflow is already readonly.' };
      }

      const runs = estimateLedger.get(target) ?? [];
      if (runs.length === 0) {
        return {
          ok: false,
          content: `Workflow '${target}' has never run successfully. Validation (a successful run) is required before locking.`,
        };
      }

      await fs.chmod(filePath, 0o444);
      return {
        ok: true,
        content: `Workflow ${target} locked readonly (one-way).`,
      };
    }

    if (target.includes('/skills/') || target.startsWith('skills/')) {
      const skillsPath = getSkillsBasePath(botId);
      const packRelative = target
        .replaceAll('\\', '/')
        .replace(/^.*?workflows\/[^/]+\/skills\//u, '')
        .replace(/^.*?\/skills\//u, '')
        .replace(/^skills\//u, '');
      const resolved = path.resolve(skillsPath, packRelative);
      const safe = resolved.startsWith(path.resolve(skillsPath));

      if (!safe) {
        return { ok: false, content: 'Invalid skill path.' };
      }

      // Skill packs are directories holding SKILL.md; lock that file
      // read-only so the readonly check (which runs against SKILL.md)
      // engages.
      const skillFilePath = path.join(resolved, 'SKILL.md');
      await fs.chmod(skillFilePath, 0o444);
      return {
        ok: true,
        content: `Skill ${target} locked readonly (one-way).`,
      };
    }

    void botId;
    return {
      ok: false,
      content:
        'Unsupported file type. Only workflow JSONs and skill packs can be locked.',
    };
  }
}

async function fetchMediaBlob(
  client: ComfyUiClient,
  filename: string,
  subfolder: string,
  type: string
): Promise<Buffer> {
  const url = joinUrl(client.host, 'view');
  url.searchParams.set('filename', filename);
  url.searchParams.set('subfolder', subfolder);
  url.searchParams.set('type', type);

  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) {
    throw new Error(`/view ${filename} returned ${response.status}`);
  }

  return Buffer.from(await response.arrayBuffer());
}

// Discord attachments carried into replies (Decision 48): files held in
// memory flow through the reply service exactly like render output — this
// helper is used by the chat tools.
export function toAttachmentBuilders(
  media: IMediaRecord[]
): AttachmentBuilder[] {
  return media.map(
    (record) => new AttachmentBuilder(record.bytes, { name: record.filename })
  );
}

function safeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
