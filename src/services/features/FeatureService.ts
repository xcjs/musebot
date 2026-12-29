import { BotMode } from '../../enums/BotMode.js';
import { LlmModality } from '../clients/llm/enums/LlmModality.js';
import { IWorkflowService } from '../clients/media/comfy-ui/services/IWorkflowService.js';
import { IConfigurationService } from '../environment-settings/IConfigurationService.js';
import { IBotServiceContainer } from '../IBotServiceContainer.js';
import { ILogger } from '../ILogger.js';
import { SupportedFeature } from './enum/SupportedFeature.js';
import { IFeatureService } from './IFeatureService.js';

export class FeatureService implements IFeatureService {
  readonly #configurationService: IConfigurationService;
  readonly #workflowService: IWorkflowService;
  readonly #services: IBotServiceContainer;

  readonly #logger: ILogger;

  readonly #supportedFeatures: SupportedFeature[] = [];

  get supportedFeatures(): SupportedFeature[] {
    return this.#supportedFeatures;
  }

  constructor(services: IBotServiceContainer) {
    this.#configurationService = services.configurationService;
    this.#workflowService = services.workflowService;
    this.#services = services;

    this.#logger = services.getLogger('FeatureService');
  }

  hasFeature(feature: SupportedFeature): boolean {
    return this.#supportedFeatures.includes(feature);
  }

  async loadFeatures(): Promise<void> {
    await this.#workflowService.loadWorkflows();

    const registry = this.#services.llmHostFlavorRegistry;
    for (const host of this.#configurationService.llmHosts) {
      await registry.probeHost(host);
    }

    if (
      this.#configurationService.llmHosts.length > 0 &&
      this.#configurationService.llmModels.length > 0
    ) {
      this.#logger.info(`${SupportedFeature.Txt2Txt} supported.`);
      this.#supportedFeatures.push(SupportedFeature.Txt2Txt);

      await this.#probeInputCapability(
        SupportedFeature.Vision,
        LlmModality.Image
      );
      await this.#probeInputCapability(
        SupportedFeature.AudioInput,
        LlmModality.Audio
      );
      await this.#probeInputCapability(
        SupportedFeature.VideoInput,
        LlmModality.Video
      );
    }

    // LTM gate widened to agent mode (builder check): the /memory consent
    // flow is mode-independent, so the agent's memory_/* tools reuse it.
    if (
      (this.#configurationService.botFunction === BotMode.Chat ||
        this.#configurationService.botFunction === BotMode.Agent) &&
      this.#configurationService.llmHosts.length > 0 &&
      this.#configurationService.llmEmbeddingModel !== null
    ) {
      this.#logger.info(`${SupportedFeature.LongTermMemory} supported.`);
      this.#supportedFeatures.push(SupportedFeature.LongTermMemory);
    }

    if (!this.#workflowService.hasWorkflows) {
      return;
    }

    if (this.#configurationService.comfyUiHosts.length > 0) {
      for (const feature of Object.values(SupportedFeature)) {
        if (this.#workflowService.hasWorkflowType(feature)) {
          this.#logger.info(`${feature} supported.`);
          this.#supportedFeatures.push(feature);
        }
      }
    }
  }

  async #probeInputCapability(
    feature: SupportedFeature,
    modality: LlmModality
  ): Promise<void> {
    const models = this.#configurationService.llmModels;

    for (const model of models) {
      try {
        const client = this.#services.llmClient;
        const hasModality = await client.hasInputModality(model, modality);

        if (hasModality) {
          this.#logger.info(
            `${feature} supported (model '${model}' on host '${client.host}').`
          );
          this.#supportedFeatures.push(feature);
          return;
        }
      } catch (error) {
        this.#logger.warn(
          `Failed to probe ${modality} input capability for model '${model}':`,
          error
        );
      }
    }

    this.#logger.info(`${feature} not supported by any configured model.`);
  }
}
