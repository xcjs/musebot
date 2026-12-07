// Regression: web_search_list_providers must list providers without reaching
// into ES #private fields — a cast cannot read a private field from outside
// the class, so the old implementation threw 'Cannot read properties of
// undefined (reading map)'.

import { describe, expect, it } from '@jest/globals';

import { IToolContext } from './IAgentTool.js';
import { WebSearchListProvidersTool, WebSearchTool } from './WebSearchTool.js';

describe('WebSearchListProvidersTool', () => {
  it('lists every bundled provider name without throwing', async () => {
    const tool = new WebSearchListProvidersTool(new WebSearchTool());
    const result = await tool.execute({}, {} as IToolContext);
    expect(result.ok).toBe(true);
    expect(result.content.split('\n')).toHaveLength(3);
    expect(result.content).not.toMatch(/duckduckgo/i);
    expect(result.content).toMatch(/wikipedia.*always/i);
    expect(result.content).toMatch(/stackexchange.*always/i);
    expect(result.content).toMatch(/hackernews.*always/i);
  });
});
