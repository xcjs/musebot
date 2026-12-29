import { describe, expect, jest, test } from '@jest/globals';
import { Interaction } from 'discord.js';

import { SupportedFeature } from '../../../features/enum/SupportedFeature.js';
import { IBotServiceContainer } from '../../../IBotServiceContainer.js';
import { MediaHelpService } from './MediaHelpService.js';

function createMockServices(
  hasFeature: (feature: SupportedFeature) => boolean
): IBotServiceContainer {
  const replyService = {
    mention: jest.fn().mockReturnValue('@mention'),
  };

  return {
    configurationService: { applicationName: 'TestApp' },
    featureService: { hasFeature: jest.fn(hasFeature) },
    discordClient: { user: 'bot-user' },
    getReplyService: (() =>
      replyService) as unknown as IBotServiceContainer['getReplyService'],
    actionRowBuilderFactory: { buildActionRows: jest.fn().mockReturnValue([]) },
  } as unknown as IBotServiceContainer;
}

function createInteraction(): Interaction {
  return { user: 'test-user' } as unknown as Interaction;
}

describe('MediaHelpService', () => {
  describe('buildHelpArticle', () => {
    test('documents the video generation button bar when Txt2Vid is supported', async () => {
      const services = createMockServices(
        (feature) => feature === SupportedFeature.Txt2Vid
      );
      const helpService = new MediaHelpService(services);

      const helpArticle =
        await helpService.buildHelpArticle(createInteraction());

      expect(helpArticle).toContain('## Video Generation');
      expect(helpArticle).toContain('Retry');
      expect(helpArticle).toContain('Increase Guidance Scale');
      expect(helpArticle).toContain('Decrease Guidance Scale');
      expect(helpArticle).toContain('Show Source');
      expect(helpArticle).toContain('Expand Prompt');
      expect(helpArticle).toContain('Randomize');
      expect(helpArticle).toContain('Help');
    });

    test('does not document the video generation button bar when Txt2Vid is not supported', async () => {
      const services = createMockServices(() => false);
      const helpService = new MediaHelpService(services);

      const helpArticle =
        await helpService.buildHelpArticle(createInteraction());

      expect(helpArticle).not.toContain('## Video Generation');
    });

    test('documents the video generation button bar separately from the image generation button bar', async () => {
      const supportedFeatures = [
        SupportedFeature.Txt2Img,
        SupportedFeature.Txt2Vid,
      ];
      const services = createMockServices((feature) =>
        supportedFeatures.includes(feature)
      );
      const helpService = new MediaHelpService(services);

      const helpArticle =
        await helpService.buildHelpArticle(createInteraction());

      const imageSection = helpArticle.indexOf('## Image Generation');
      const videoSection = helpArticle.indexOf('## Video Generation');

      expect(imageSection).toBeGreaterThanOrEqual(0);
      expect(videoSection).toBeGreaterThanOrEqual(0);
      expect(imageSection).not.toBe(videoSection);
    });
  });
});
