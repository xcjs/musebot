import { describe, expect, it } from '@jest/globals';

import { IMediaRecord, IToolContext } from './IAgentTool.js';
import { MathRandomNumberTool } from './MathTools.js';

function makeContext(registry: Map<string, IMediaRecord> = new Map<string, IMediaRecord>()): IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: registry
  };
}

// Tool results format the drawn value as "...: <number>" at the end.
function drawnValue(content: string): number {
  return Number(content.slice(content.lastIndexOf(': ') + 2));
}

describe('MathRandomNumberTool', () => {
  it('draws integers within the inclusive bounds across many draws', async () => {
    const tool = new MathRandomNumberTool();
    const seen = new Set<number>();

    for (let draw = 0; draw < 500; draw++) {
      const result = await tool.execute({ min: 1, max: 6 }, makeContext());
      expect(result.ok).toBe(true);
      const value = drawnValue(result.content);
      expect(value).toBeGreaterThanOrEqual(1);
      expect(value).toBeLessThanOrEqual(6);
      seen.add(value);
    }

    expect(seen.has(1)).toBe(true);
    expect(seen.has(6)).toBe(true);
  });

  it('returns the constant value when min equals max', async () => {
    const result = await new MathRandomNumberTool().execute({ min: 5, max: 5 }, makeContext());
    expect(result.ok).toBe(true);
    expect(drawnValue(result.content)).toBe(5);
  });

  it('normalizes bounds given in reverse order', async () => {
    const tool = new MathRandomNumberTool();

    for (let draw = 0; draw < 100; draw++) {
      const result = await tool.execute({ min: 10, max: -10 }, makeContext());
      expect(result.ok).toBe(true);
      const value = drawnValue(result.content);
      expect(value).toBeGreaterThanOrEqual(-10);
      expect(value).toBeLessThanOrEqual(10);
    }
  });

  it('accepts numeric-string bounds defensively', async () => {
    const result = await new MathRandomNumberTool().execute({ min: ' 2 ', max: '10' }, makeContext());
    expect(result.ok).toBe(true);
    const value = drawnValue(result.content);
    expect(value).toBeGreaterThanOrEqual(2);
    expect(value).toBeLessThanOrEqual(10);
  });

  it('draws finely spread fractional values with integer: false', async () => {
    const tool = new MathRandomNumberTool();
    const seen = new Set<number>();

    for (let draw = 0; draw < 200; draw++) {
      const result = await tool.execute({ min: 0, max: 1, integer: false }, makeContext());
      expect(result.ok).toBe(true);
      const value = drawnValue(result.content);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
      seen.add(value);
    }

    expect(seen.size).toBeGreaterThan(100);
  });

  it('rejects missing, non-numeric, and non-finite bounds', async () => {
    const tool = new MathRandomNumberTool();
    const badInputs: Array<Record<string, unknown>> = [
      {},
      { min: 1 },
      { max: 3 },
      { min: 'abc', max: 3 },
      { min: '', max: 3 },
      { min: Number.NaN, max: 3 },
      { min: Number.POSITIVE_INFINITY, max: 3 },
      { min: 1, max: Number.NEGATIVE_INFINITY }
    ];

    for (const badInput of badInputs) {
      const result = await tool.execute(badInput, makeContext());
      expect(result.ok).toBe(false);
      expect(result.content).toContain('finite numbers');
    }
  });

  it('rejects ranges with no integer when an integer result is requested', async () => {
    const result = await new MathRandomNumberTool().execute({ min: 1.5, max: 1.9 }, makeContext());
    expect(result.ok).toBe(false);
    expect(result.content).toContain('No integer exists between 1.5 and 1.9');
  });

  it('rejects ranges too large to sample from', async () => {
    const result = await new MathRandomNumberTool().execute({ min: -1e308, max: 1e308 }, makeContext());
    expect(result.ok).toBe(false);
    expect(result.content).toContain('too large');
  });
});
