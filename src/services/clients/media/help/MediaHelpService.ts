import {
  Attachment,
  ButtonInteraction,
  Interaction,
  Message,
  MessageReaction,
} from 'discord.js';

import nodePackage from '../../../../../package.json' with { type: 'json' };
import { DEVELOPER } from '../../../../constants/Globals.js';
import { IConfigurationService } from '../../../environment-settings/IConfigurationService.js';
import { SupportedFeature } from '../../../features/enum/SupportedFeature.js';
import { IFeatureService } from '../../../features/IFeatureService.js';
import { BaseHelpService } from '../../../help/BaseHelpService.js';
import { IHelpService } from '../../../help/IHelpService.js';
import { IBotServiceContainer } from '../../../IBotServiceContainer.js';
import { Img2ImgActionRow } from '../../chat/discord/components/buttonRows/Img2ImgActionRow.js';
import { StatefulAudioGenerationActionRow } from '../../chat/discord/components/buttonRows/StatefulAudioGenerationActionRow.js';
import { StatefulImageGenerationActionRows } from '../../chat/discord/components/buttonRows/StatefulImageGenerationActionRows.js';
import { DiscordConstants } from '../../chat/discord/enums/DiscordConstants.js';
import { IReplyService } from '../../chat/IReplyService.js';

type DiscordReplyService = IReplyService<
  Message,
  MessageReaction,
  Attachment,
  Message | ButtonInteraction
>;

export class MediaHelpService extends BaseHelpService implements IHelpService {
  #services: IBotServiceContainer;

  #configurationService: IConfigurationService;
  #featureService: IFeatureService;
  #replyService: DiscordReplyService;

  constructor(services: IBotServiceContainer) {
    super(services);

    this.#services = services;

    this.#configurationService = services.configurationService;
    this.#featureService = services.featureService;
    this.#replyService = services.getReplyService();
  }

  async buildHelpArticle(interaction: Interaction): Promise<string> {
    const applicationName = this.#configurationService.applicationName;

    const supportedMedia: string[] = [];

    if (this.#featureService.hasFeature(SupportedFeature.Txt2Audio)) {
      supportedMedia.push('audio');
    }

    if (this.#featureService.hasFeature(SupportedFeature.Txt2Img)) {
      supportedMedia.push('image(s)');
    }

    if (this.#featureService.hasFeature(SupportedFeature.Txt2Music)) {
      supportedMedia.push('music');
    }

    if (this.#featureService.hasFeature(SupportedFeature.Txt2Vid)) {
      supportedMedia.push('video');
    }

    if (supportedMedia.length === 0) {
      supportedMedia.push(
        `nothing - ask your ${applicationName} administrator to add workflow templates.`
      );
    } else if (supportedMedia.length > 1) {
      supportedMedia[supportedMedia.length - 1] =
        `or ${supportedMedia[supportedMedia.length - 1]}`;
    }

    let helpArticle =
      `# ${applicationName} Help` +
      '\n\n' +
      `Thanks for using ${applicationName} \`v${nodePackage.version}\`, ${this.#replyService.mention(interaction.user)}!` +
      ` This instance of ${applicationName} is configured as a media generation service currently capable of creating ${supportedMedia.join(', ')}.` +
      ` For more information on ${applicationName} or to test the latest version of it, visit the [${DEVELOPER} Discord](<${DiscordConstants.InviteLink}>).` +
      '\n\n' +
      `You can interact with this chatbot by mentioning it with ${this.replyService.mention(this.discordClient.user)} followed by a description of the ${supportedMedia.join(', ')} you want to generate.` +
      ' Additionally, there are various button-based interactions you can use to adjust the generated media after interacting with the bot at least once: ' +
      '\n\n';

    if (this.#featureService.hasFeature(SupportedFeature.Txt2Audio)) {
      const actionRows = new StatefulAudioGenerationActionRow(
        this.#services,
        null
      );
      helpArticle += '## Audio Generation\n\n';
      helpArticle += await this.buildHelpArticleFromActionRows(actionRows);
    }

    if (this.#featureService.hasFeature(SupportedFeature.Txt2Img)) {
      const actionRows = new StatefulImageGenerationActionRows(
        this.#services,
        null
      );
      helpArticle += '## Image Generation\n\n';
      helpArticle += await this.buildHelpArticleFromActionRows(actionRows);
    }

    if (this.#featureService.hasFeature(SupportedFeature.Txt2Vid)) {
      const actionRows = new StatefulImageGenerationActionRows(
        this.#services,
        null
      );
      helpArticle += '## Video Generation\n\n';
      helpArticle += await this.buildHelpArticleFromActionRows(actionRows);
    }

    if (this.#featureService.hasFeature(SupportedFeature.Img2Img)) {
      const actionRows = new Img2ImgActionRow(this.#services);
      helpArticle += '## Image to Image Generation\n\n';
      helpArticle += await this.buildHelpArticleFromActionRows(actionRows);
    }

    if (this.#featureService.hasFeature(SupportedFeature.Txt2Music)) {
      const actionRows = new StatefulAudioGenerationActionRow(
        this.#services,
        null
      );
      helpArticle += '## Music Generation\n\n';
      helpArticle += await this.buildHelpArticleFromActionRows(actionRows);

      helpArticle += '### Workflow Skill Files\n\n';

      helpArticle +=
        'Some workflow templates are accompanied by an identically named `.md` skill file that describes' +
        ' how to prompt that specific music model. When this instance uses a workflow with a skill file, that' +
        ` guidance is applied automatically whenever ${applicationName} builds song prompts for it.\n\n`;
    }

    return helpArticle;
  }
}
