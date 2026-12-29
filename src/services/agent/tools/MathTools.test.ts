import { describe, expect, it } from '@jest/globals';

import { IMediaRecord, IToolContext } from './IAgentTool.js';
import {
  MathCalculateTool,
  MathRandomChoiceTool,
  MathRandomNumberTool,
  MathRollTool,
  MathShuffleTool,
} from './MathTools.js';

function makeContext(
  registry: Map<string, IMediaRecord> = new Map<string, IMediaRecord>()
): IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: registry,
    scratchpad: new Map(),
    comfyUiJobs: [],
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
    const result = await new MathRandomNumberTool().execute(
      { min: 5, max: 5 },
      makeContext()
    );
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
    const result = await new MathRandomNumberTool().execute(
      { min: ' 2 ', max: '10' },
      makeContext()
    );
    expect(result.ok).toBe(true);
    const value = drawnValue(result.content);
    expect(value).toBeGreaterThanOrEqual(2);
    expect(value).toBeLessThanOrEqual(10);
  });

  it('draws finely spread fractional values with integer: false', async () => {
    const tool = new MathRandomNumberTool();
    const seen = new Set<number>();

    for (let draw = 0; draw < 200; draw++) {
      const result = await tool.execute(
        { min: 0, max: 1, integer: false },
        makeContext()
      );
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
      { min: 1, max: Number.NEGATIVE_INFINITY },
    ];

    for (const badInput of badInputs) {
      const result = await tool.execute(badInput, makeContext());
      expect(result.ok).toBe(false);
      expect(result.content).toContain('finite numbers');
    }
  });

  it('rejects ranges with no integer when an integer result is requested', async () => {
    const result = await new MathRandomNumberTool().execute(
      { min: 1.5, max: 1.9 },
      makeContext()
    );
    expect(result.ok).toBe(false);
    expect(result.content).toContain('No integer exists between 1.5 and 1.9');
  });

  it('rejects ranges too large to sample from', async () => {
    const result = await new MathRandomNumberTool().execute(
      { min: -1e308, max: 1e308 },
      makeContext()
    );
    expect(result.ok).toBe(false);
    expect(result.content).toContain('too large');
  });
});

describe('MathCalculateTool', () => {
  const evaluate = async (expression: string): Promise<string> =>
    (await new MathCalculateTool().execute({ expression }, makeContext()))
      .content;

  it('evaluates precedence, parentheses, unary signs, and powers', async () => {
    expect(await evaluate('2 + 3 * 4')).toBe('2 + 3 * 4 = 14');
    expect(await evaluate('(2 + 3) * 4')).toBe('(2 + 3) * 4 = 20');
    expect(await evaluate('-2^2')).toBe('-2^2 = -4');
    expect(await evaluate('2^-1')).toBe('2^-1 = 0.5');
    expect(await evaluate('2^3^2')).toBe('2^3^2 = 512');
    expect(await evaluate('10 % 3')).toBe('10 % 3 = 1');
  });

  it('supports constants and functions', async () => {
    expect(await evaluate('sqrt(16) + 2^3')).toBe('sqrt(16) + 2^3 = 12');
    expect(await evaluate('abs(-5.5)')).toBe('abs(-5.5) = 5.5');
    expect(await evaluate('round(2.6) + floor(2.9) + ceil(2.1)')).toBe(
      'round(2.6) + floor(2.9) + ceil(2.1) = 8'
    );
    expect(await evaluate('log(100)')).toBe('log(100) = 2');
    expect(await evaluate('ln(e)')).toBe('ln(e) = 1');
    expect(Number((await evaluate('pi')).split(' = ')[1])).toBeCloseTo(
      Math.PI,
      10
    );
  });

  it('rejects missing, empty, and oversized expressions', async () => {
    const tool = new MathCalculateTool();
    expect((await tool.execute({}, makeContext())).content).toContain(
      'required'
    );
    expect(
      (await tool.execute({ expression: '   ' }, makeContext())).content
    ).toContain('required');
    expect(
      (await tool.execute({ expression: '1+'.repeat(300) }, makeContext()))
        .content
    ).toContain('too long');
  });

  it('reports parse errors and math errors to the model', async () => {
    const tool = new MathCalculateTool();
    expect(
      (await tool.execute({ expression: '1 / 0' }, makeContext())).content
    ).toContain('Division by zero');
    expect(
      (await tool.execute({ expression: '5 % 0' }, makeContext())).content
    ).toContain('Modulo by zero');
    expect(
      (await tool.execute({ expression: 'sqrt(-1)' }, makeContext())).content
    ).toContain('sqrt');
    expect(
      (await tool.execute({ expression: 'ln(0)' }, makeContext())).content
    ).toContain('ln');
    expect(
      (await tool.execute({ expression: '(2+3' }, makeContext())).content
    ).toContain("Expected ')'");
    expect(
      (await tool.execute({ expression: '2 +' }, makeContext())).content
    ).toContain('Unexpected end');
    expect(
      (await tool.execute({ expression: 'foo(2)' }, makeContext())).content
    ).toContain('Unknown function');
    expect(
      (await tool.execute({ expression: '2 $ 3' }, makeContext())).content
    ).toContain('Unexpected character');
  });
});

describe('MathRandomChoiceTool and MathShuffleTool', () => {
  it('picks one of the supplied items', async () => {
    const result = await new MathRandomChoiceTool().execute(
      { items: ['red', 'green', 'blue'] },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(result.content).toMatch(
      /^Random choice from 3 item\(s\): (red|green|blue)$/
    );
  });

  it('picks multiple unique items when count is given', async () => {
    const items = ['a', 'b', 'c', 'd', 'e'];
    const result = await new MathRandomChoiceTool().execute(
      { items, count: 3 },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Random choice of 3 from 5 item(s):');
    const picked = result.content
      .split('\n')
      .slice(1)
      .map((line) => line.replace(/^\d+\. /, ''));
    expect(picked).toHaveLength(3);
    expect(new Set(picked).size).toBe(3);
    for (const pick of picked) {
      expect(items).toContain(pick);
    }
  });

  it('clamps count to the list length and accepts numbers', async () => {
    const result = await new MathRandomChoiceTool().execute(
      { items: [1, 2], count: 10 },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Random choice of 2 from 2 item(s):');
  });

  it('shuffles a copy of the list without changing the input', async () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const result = await new MathShuffleTool().execute(
      { items },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Shuffled 8 item(s):');
    const shuffled = result.content
      .split('\n')
      .slice(1)
      .map((line) => line.replace(/^\d+\. /, ''));
    expect(shuffled).toHaveLength(8);
    expect([...shuffled].sort()).toEqual([...items].sort());
    expect(items).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });

  it('rejects missing, empty, oversized, and invalid item lists', async () => {
    const choice = new MathRandomChoiceTool();
    expect((await choice.execute({}, makeContext())).ok).toBe(false);
    expect((await choice.execute({ items: [] }, makeContext())).ok).toBe(false);
    expect(
      (await choice.execute({ items: ['a', '   '] }, makeContext())).ok
    ).toBe(false);
    const tooMany = Array.from({ length: 101 }, (_, index) => `item-${index}`);
    expect((await choice.execute({ items: tooMany }, makeContext())).ok).toBe(
      false
    );
    expect((await new MathShuffleTool().execute({}, makeContext())).ok).toBe(
      false
    );
  });
});

describe('MathRollTool', () => {
  it('rolls a single die and reports it directly', async () => {
    const result = await new MathRollTool().execute(
      { dice: 'd20' },
      makeContext()
    );
    expect(result.ok).toBe(true);
    const match = /^Rolled d20: (\d+)$/.exec(result.content);
    expect(match).not.toBeNull();
    const value = Number(match?.[1]);
    expect(value).toBeGreaterThanOrEqual(1);
    expect(value).toBeLessThanOrEqual(20);
  });

  it('is deterministic for d1 and combines modifiers', async () => {
    const tool = new MathRollTool();
    expect((await tool.execute({ dice: 'd1' }, makeContext())).content).toBe(
      'Rolled d1: 1'
    );
    expect((await tool.execute({ dice: '2d1+3' }, makeContext())).content).toBe(
      'Rolled 2d1+3: (1 + 1) + 3 = 5'
    );
    expect(
      (await tool.execute({ dice: 'D1 - 2' }, makeContext())).content
    ).toBe('Rolled d1-2: 1 - 2 = -1');
    expect((await tool.execute({ dice: '-2d1' }, makeContext())).content).toBe(
      'Rolled -2d1: -(1 + 1) = -2'
    );
  });

  it('respects dice ranges across many rolls', async () => {
    const tool = new MathRollTool();
    for (let roll = 0; roll < 100; roll++) {
      const result = await tool.execute({ dice: '3d6' }, makeContext());
      expect(result.ok).toBe(true);
      const total = Number(
        result.content.slice(result.content.lastIndexOf(' = ') + 3)
      );
      expect(total).toBeGreaterThanOrEqual(3);
      expect(total).toBeLessThanOrEqual(18);
    }
  });

  it('rejects malformed or out-of-bounds dice expressions', async () => {
    const tool = new MathRollTool();
    const bad = [
      '',
      '   ',
      '42',
      '0d6',
      'd0',
      '2d1001',
      '101d6',
      '2d6++3',
      '2d6x',
      'd6+',
    ];
    for (const dice of bad) {
      const result = await tool.execute({ dice }, makeContext());
      expect(result.ok).toBe(false);
    }
    const tooLong = '1+'.repeat(60) + 'd6';
    expect(
      (await tool.execute({ dice: tooLong }, makeContext())).content
    ).toContain('too long');
  });
});
