// Agent help service (Decision 20: docs ship alongside; in-chat help text).

import { Attachment, Interaction, Message, MessageReaction } from 'discord.js';

import nodePackage from '../../../../../package.json' with { type: 'json' };
import { IReplyService } from '../../../clients/chat/IReplyService.js';
import { IConfigurationService } from '../../../environment-settings/IConfigurationService.js';
import { BaseHelpService } from '../../../help/BaseHelpService.js';
import { IHelpService } from '../../../help/IHelpService.js';
import { IBotServiceContainer } from '../../../IBotServiceContainer.js';

type DiscordReplyService = IReplyService<
  Message,
  MessageReaction,
  Attachment,
  Message
>;

export class AgentHelpService extends BaseHelpService implements IHelpService {
  readonly #services: IBotServiceContainer;
  readonly #configurationService: IConfigurationService;
  readonly #replyService: DiscordReplyService;

  constructor(services: IBotServiceContainer) {
    super(services);

    this.#services = services;
    this.#configurationService = services.configurationService;
    this.#replyService = services.getReplyService();
  }

  async buildHelpArticle(_interaction: Interaction): Promise<string> {
    await Promise.resolve();
    const applicationName = this.#configurationService.applicationName;
    void this.#replyService;

    return (
      `# ${applicationName} Help — Agent Mode\n\n` +
      `Thanks for using ${applicationName} v${nodePackage.version}!` +
      ` This instance is configured as an agent: a conversational assistant that decides` +
      ` when to call tools — searches, memory, skills, web fetch, and ComfyUI media generation.` +
      ` Just talk to it in this channel; there are no buttons or mode switching.\n\n` +
      `Highlights:\n\n` +
      `- Ask it to generate media ("make a watercolor cat") and it executes a workflow, then attaches the result.\n` +
      `- Attach images and ask it to analyze or remix them.\n` +
      `- It can analyze media it holds (images, audio (wav/mp3), and video) with \`llm_analyze_media\`, optionally naming a specific model.\n` +
      `- Say "remember this" is not needed: your own memories are searchable when you opt in via /memory.\n` +
      `- It fetches web pages on request and can quote them.\n` +
      `- Skill packs (markdown instructions) can be listed, read, created, edited, and deleted with its skill_* tools.\n` +
      `- It will not run processes or read arbitrary files: every tool is a narrow, curated capability.\n`
    );
  }
}
