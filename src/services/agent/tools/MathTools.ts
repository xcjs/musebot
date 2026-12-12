// Agent math tools: small, dependency-free surfaces the model can draw on
// without service or host access. `math_*` is the family prefix — add future
// math utilities alongside these.
//
// math_random_number: draw a random number in a range the model supplies — an
// integer inclusive of both bounds by default, or a fractional value with
// integer: false. Useful for dice rolls, picks, and varied choices.

import { getRandomInt } from '../../../utilities/random-utilities.js';
import { IAgentTool, IToolContext, IToolParameters, IToolResult } from './IAgentTool.js';

// Draws a random number within a range provided by the model.
export class MathRandomNumberTool implements IAgentTool {
  readonly name = 'math_random_number';
  readonly description = 'Draw a random number between min and max. Returns an integer within the inclusive bounds by default; pass integer: false for a fractional value (bounds then cover [min, max)). Bounds may be given in either order.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      min: { type: 'number', description: 'One end of the range.' },
      max: { type: 'number', description: 'The other end of the range.' },
      integer: { type: 'boolean', description: 'Optional. When true (the default) the result is an integer inclusive of both bounds; when false the result is fractional.' }
    },
    required: ['min', 'max'],
    additionalProperties: false
  };

  execute(input: Record<string, unknown>, _context: IToolContext): Promise<IToolResult> {
    const min = this.#parseBound(input['min']);
    const max = this.#parseBound(input['max']);

    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return Promise.resolve({ ok: false, content: 'The min and max parameters are required and must be finite numbers.' });
    }

    const low = Math.min(min, max);
    const high = Math.max(min, max);

    if (!Number.isFinite(high - low)) {
      return Promise.resolve({ ok: false, content: `The range between ${low} and ${high} is too large to draw from; use closer bounds.` });
    }

    const integer = typeof input['integer'] === 'boolean' ? input['integer'] : true;

    if (integer && Math.ceil(low) > Math.floor(high)) {
      return Promise.resolve({ ok: false, content: `No integer exists between ${low} and ${high}; widen the bounds or pass integer: false for a fractional value.` });
    }

    const value = integer
      ? getRandomInt(low, high)
      : (low === high ? low : low + Math.random() * (high - low));

    return Promise.resolve({
      ok: true,
      content: `${integer ? 'Random integer' : 'Random number'} between ${low} and ${high}${integer ? ' (inclusive)' : ''}: ${value}`
    });
  }

  // Accepts numbers and numeric strings; anything else becomes NaN so the
  // caller's finite check rejects it.
  #parseBound(raw: unknown): number {
    if (typeof raw === 'number') {
      return raw;
    }

    const text = typeof raw === 'string' ? raw.trim() : '';
    return text.length > 0 ? Number(text) : Number.NaN;
  }
}
