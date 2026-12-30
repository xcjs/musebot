// Agent math tools: small, dependency-free surfaces the model can draw on
// without service or host access. `math_*` is the family prefix — add future
// math utilities alongside these.
//
// math_random_number: draw a random number in a range the model supplies — an
// integer inclusive of both bounds by default, or a fractional value with
// integer: false. Useful for dice rolls, picks, and varied choices.
// math_calculate: evaluate an arithmetic expression (recursive-descent parser,
// no eval).
// math_random_choice / math_shuffle: pick or shuffle items from a list.
// math_roll: roll dice notation (2d6+3, d20, ...).

import { getRandomInt } from '../../../utilities/random-utilities.js';
import {
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
} from './IAgentTool.js';

// Draws a random number within a range provided by the model.
export class MathRandomNumberTool implements IAgentTool {
  readonly name = 'math_random_number';
  readonly parallelSafe = true;
  readonly description =
    'Draw a random number between min and max. Returns an integer within the inclusive bounds by default; pass integer: false for a fractional value (bounds then cover [min, max)). Bounds may be given in either order.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      min: { type: 'number', description: 'One end of the range.' },
      max: { type: 'number', description: 'The other end of the range.' },
      integer: {
        type: 'boolean',
        description:
          'Optional. When true (the default) the result is an integer inclusive of both bounds; when false the result is fractional.',
      },
    },
    required: ['min', 'max'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const min = this.#parseBound(input['min']);
    const max = this.#parseBound(input['max']);

    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return Promise.resolve({
        ok: false,
        content:
          'The min and max parameters are required and must be finite numbers.',
      });
    }

    const low = Math.min(min, max);
    const high = Math.max(min, max);

    if (!Number.isFinite(high - low)) {
      return Promise.resolve({
        ok: false,
        content: `The range between ${low} and ${high} is too large to draw from; use closer bounds.`,
      });
    }

    const integer =
      typeof input['integer'] === 'boolean' ? input['integer'] : true;

    if (integer && Math.ceil(low) > Math.floor(high)) {
      return Promise.resolve({
        ok: false,
        content: `No integer exists between ${low} and ${high}; widen the bounds or pass integer: false for a fractional value.`,
      });
    }

    const value = integer
      ? getRandomInt(low, high)
      : low === high
        ? low
        : low + Math.random() * (high - low);

    return Promise.resolve({
      ok: true,
      content: `${integer ? 'Random integer' : 'Random number'} between ${low} and ${high}${integer ? ' (inclusive)' : ''}: ${value}`,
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

// Single-argument math functions accepted by math_calculate.
const MATH_FUNCTIONS: Record<string, (arg: number) => number> = {
  abs: Math.abs,
  ceil: Math.ceil,
  cos: Math.cos,
  exp: Math.exp,
  floor: Math.floor,
  ln: (arg: number): number => {
    if (arg <= 0) {
      throw new Error('ln is undefined for values <= 0.');
    }
    return Math.log(arg);
  },
  log: (arg: number): number => {
    if (arg <= 0) {
      throw new Error('log is undefined for values <= 0.');
    }
    return Math.log10(arg);
  },
  round: Math.round,
  sin: Math.sin,
  sqrt: (arg: number): number => {
    if (arg < 0) {
      throw new Error('sqrt is undefined for negative numbers.');
    }
    return Math.sqrt(arg);
  },
  tan: Math.tan,
};

// Recursive-descent arithmetic parser: + - * / % ^, unary signs, parentheses,
// constants pi/e, and single-argument functions. Unary minus binds looser
// than ^ so -2^2 = -4, and 2^-1 = 0.5.
class ExpressionParser {
  readonly #text: string;
  #pos = 0;

  constructor(text: string) {
    this.#text = text;
  }

  parse(): number {
    const value = this.#parseExpression();
    this.#skipSpaces();
    if (this.#pos < this.#text.length) {
      throw new Error(
        `Unexpected character '${this.#text[this.#pos]}' at position ${this.#pos}.`
      );
    }
    return value;
  }

  #skipSpaces(): void {
    while (this.#pos < this.#text.length && /\s/.test(this.#text[this.#pos])) {
      this.#pos++;
    }
  }

  #peek(): string {
    this.#skipSpaces();
    return this.#pos < this.#text.length ? this.#text[this.#pos] : '';
  }

  #parseExpression(): number {
    let value = this.#parseTerm();

    for (;;) {
      const ch = this.#peek();
      if (ch === '+') {
        this.#pos++;
        value += this.#parseTerm();
      } else if (ch === '-') {
        this.#pos++;
        value -= this.#parseTerm();
      } else {
        return value;
      }
    }
  }

  #parseTerm(): number {
    let value = this.#parseUnary();

    for (;;) {
      const ch = this.#peek();
      if (ch === '*') {
        this.#pos++;
        value *= this.#parseUnary();
      } else if (ch === '/') {
        this.#pos++;
        const divisor = this.#parseUnary();
        if (divisor === 0) {
          throw new Error('Division by zero.');
        }
        value /= divisor;
      } else if (ch === '%') {
        this.#pos++;
        const divisor = this.#parseUnary();
        if (divisor === 0) {
          throw new Error('Modulo by zero.');
        }
        value %= divisor;
      } else {
        return value;
      }
    }
  }

  #parseUnary(): number {
    const ch = this.#peek();
    if (ch === '+') {
      this.#pos++;
      return this.#parseUnary();
    }
    if (ch === '-') {
      this.#pos++;
      return -this.#parseUnary();
    }
    return this.#parsePower();
  }

  #parsePower(): number {
    const base = this.#parsePrimary();
    if (this.#peek() === '^') {
      this.#pos++;
      return Math.pow(base, this.#parseUnary());
    }
    return base;
  }

  #parsePrimary(): number {
    const ch = this.#peek();
    if (ch === '') {
      throw new Error('Unexpected end of expression.');
    }
    if (ch === '(') {
      this.#pos++;
      const value = this.#parseExpression();
      if (this.#peek() !== ')') {
        throw new Error(`Expected ')' at position ${this.#pos}.`);
      }
      this.#pos++;
      return value;
    }

    const rest = this.#text.slice(this.#pos);
    const numberMatch = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
    if (numberMatch !== null) {
      this.#pos += numberMatch[0].length;
      return Number(numberMatch[0]);
    }

    const nameMatch = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(rest);
    if (nameMatch !== null) {
      const name = nameMatch[0].toLowerCase();
      this.#pos += nameMatch[0].length;
      if (name === 'pi') {
        return Math.PI;
      }
      if (name === 'e') {
        return Math.E;
      }
      const fn = MATH_FUNCTIONS[name];
      if (fn === undefined) {
        throw new Error(`Unknown function or constant '${nameMatch[0]}'.`);
      }
      if (this.#peek() !== '(') {
        throw new Error(`Expected '(' after '${nameMatch[0]}'.`);
      }
      this.#pos++;
      const arg = this.#parseExpression();
      if (this.#peek() !== ')') {
        throw new Error(
          `Expected ')' after the argument to '${nameMatch[0]}'.`
        );
      }
      this.#pos++;
      return fn(arg);
    }

    throw new Error(`Unexpected character '${ch}' at position ${this.#pos}.`);
  }
}

function formatMathNumber(value: number): string {
  const normalized = Object.is(value, -0) ? 0 : value;
  if (Number.isInteger(normalized)) {
    return String(normalized);
  }
  return String(Number.parseFloat(normalized.toPrecision(12)));
}

const MAX_CALCULATE_LENGTH = 500;

// Evaluates an arithmetic expression safely (no eval).
export class MathCalculateTool implements IAgentTool {
  readonly name = 'math_calculate';
  readonly parallelSafe = true;
  readonly description =
    'Evaluate an arithmetic expression safely. Supports + - * / % ^, parentheses, decimals, constants pi and e, and functions sqrt, abs, round, floor, ceil, sin, cos, tan, log (base 10), ln, exp.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      expression: {
        type: 'string',
        description:
          'The arithmetic expression to evaluate, e.g. "(2 + 3) * 4 / 2" or "sqrt(16) + 2^3".',
      },
    },
    required: ['expression'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const expression = (
      typeof input['expression'] === 'string' ? input['expression'] : ''
    ).trim();
    if (expression.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'The expression parameter is required.',
      });
    }
    if (expression.length > MAX_CALCULATE_LENGTH) {
      return Promise.resolve({
        ok: false,
        content: `The expression is too long (max ${MAX_CALCULATE_LENGTH} characters).`,
      });
    }

    try {
      const value = new ExpressionParser(expression).parse();
      if (!Number.isFinite(value)) {
        return Promise.resolve({
          ok: false,
          content: 'The expression did not produce a finite number.',
        });
      }
      return Promise.resolve({
        ok: true,
        content: `${expression} = ${formatMathNumber(value)}`,
      });
    } catch (error) {
      return Promise.resolve({
        ok: false,
        content: `Could not evaluate the expression: ${(error as Error).message}`,
      });
    }
  }
}

// Shared list parsing for math_random_choice and math_shuffle.
function parseItemList(raw: unknown): { items: string[] } | { error: string } {
  if (!Array.isArray(raw)) {
    return {
      error:
        'The items parameter is required and must be an array of 1-100 strings.',
    };
  }
  if (raw.length === 0) {
    return { error: 'Provide at least one item.' };
  }
  if (raw.length > 100) {
    return { error: 'At most 100 items are supported.' };
  }

  const items: string[] = [];
  for (const entry of raw as unknown[]) {
    const text =
      typeof entry === 'string'
        ? entry.trim()
        : typeof entry === 'number' && Number.isFinite(entry)
          ? String(entry)
          : '';
    if (text.length === 0) {
      return {
        error: 'Every item must be a non-empty string (or finite number).',
      };
    }
    items.push(text);
  }

  return { items };
}

function shuffledCopy(items: string[]): string[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index--) {
    const swapIndex = getRandomInt(0, index);
    const temporary = copy[index];
    copy[index] = copy[swapIndex];
    copy[swapIndex] = temporary;
  }
  return copy;
}

// Picks one or more items from a model-supplied list without replacement.
export class MathRandomChoiceTool implements IAgentTool {
  readonly name = 'math_random_choice';
  readonly parallelSafe = true;
  readonly description =
    'Pick one or more random items from a list (without replacement). Accepts strings or numbers.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: { type: 'string' },
        description: 'The list of items to choose from (1-100 entries).',
      },
      count: {
        type: 'number',
        description:
          'How many items to pick (default 1, max 20 or the list length).',
      },
    },
    required: ['items'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const parsed = parseItemList(input['items']);
    if ('error' in parsed) {
      return Promise.resolve({ ok: false, content: parsed.error });
    }
    const { items } = parsed;

    const rawCount =
      input['count'] === undefined ? 1 : Math.floor(Number(input['count']));
    const count = Number.isFinite(rawCount)
      ? Math.min(Math.max(rawCount, 1), Math.min(items.length, 20))
      : 1;

    if (count === 1) {
      const pick = items[getRandomInt(0, items.length - 1)];
      return Promise.resolve({
        ok: true,
        content: `Random choice from ${items.length} item(s): ${pick}`,
      });
    }

    const chosen = shuffledCopy(items).slice(0, count);
    const list = chosen
      .map((entry, index) => `${index + 1}. ${entry}`)
      .join('\n');
    return Promise.resolve({
      ok: true,
      content: `Random choice of ${count} from ${items.length} item(s):\n${list}`,
    });
  }
}

// Returns a shuffled copy of a model-supplied list.
export class MathShuffleTool implements IAgentTool {
  readonly name = 'math_shuffle';
  readonly parallelSafe = true;
  readonly description =
    'Return a randomly shuffled copy of a list (strings or numbers).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: { type: 'string' },
        description: 'The list of items to shuffle (1-100 entries).',
      },
    },
    required: ['items'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const parsed = parseItemList(input['items']);
    if ('error' in parsed) {
      return Promise.resolve({ ok: false, content: parsed.error });
    }

    const items = shuffledCopy(parsed.items);
    const list = items
      .map((entry, index) => `${index + 1}. ${entry}`)
      .join('\n');
    return Promise.resolve({
      ok: true,
      content: `Shuffled ${items.length} item(s):\n${list}`,
    });
  }
}

// One parsed term of a dice expression.
interface DiceTerm {
  kind: 'dice' | 'flat';
  sign: 1 | -1;
  count: number;
  sides: number;
  value: number;
}

const MAX_DICE_EXPRESSION_LENGTH = 100;
const MAX_DICE_COUNT_PER_TERM = 100;
const MAX_DICE_SIDES = 1000;
const MAX_TOTAL_DICE = 100;

function parseDiceExpression(
  raw: string
): { terms: DiceTerm[]; normalized: string } | { error: string } {
  const normalized = raw.replace(/\s+/g, '').toLowerCase();
  if (normalized.length === 0) {
    return { error: 'The dice parameter is required (e.g. "2d6+3" or "d20").' };
  }
  if (normalized.length > MAX_DICE_EXPRESSION_LENGTH) {
    return {
      error: `The dice expression is too long (max ${MAX_DICE_EXPRESSION_LENGTH} characters).`,
    };
  }

  const terms: DiceTerm[] = [];
  let position = 0;
  let diceTotal = 0;

  while (position < normalized.length) {
    let sign: 1 | -1 = 1;
    if (position === 0) {
      if (normalized[position] === '+' || normalized[position] === '-') {
        sign = normalized[position] === '-' ? -1 : 1;
        position++;
      }
    } else {
      const operator = normalized[position];
      if (operator !== '+' && operator !== '-') {
        return {
          error: `Could not parse dice expression '${raw}': expected + or - between terms.`,
        };
      }
      sign = operator === '-' ? -1 : 1;
      position++;
    }

    const rest = normalized.slice(position);
    const diceMatch = /^(\d*)d(\d+)/.exec(rest);
    if (diceMatch !== null) {
      const count = diceMatch[1] === '' ? 1 : Number(diceMatch[1]);
      const sides = Number(diceMatch[2]);
      if (
        !Number.isInteger(count) ||
        count < 1 ||
        count > MAX_DICE_COUNT_PER_TERM
      ) {
        return {
          error: `Dice count per term must be 1-${MAX_DICE_COUNT_PER_TERM}.`,
        };
      }
      if (!Number.isInteger(sides) || sides < 1 || sides > MAX_DICE_SIDES) {
        return { error: `Dice sides must be 1-${MAX_DICE_SIDES}.` };
      }
      diceTotal += count;
      if (diceTotal > MAX_TOTAL_DICE) {
        return {
          error: `At most ${MAX_TOTAL_DICE} dice may be rolled per call.`,
        };
      }
      terms.push({ kind: 'dice', sign, count, sides, value: 0 });
      position += diceMatch[0].length;
      continue;
    }

    const flatMatch = /^(\d+)/.exec(rest);
    if (flatMatch !== null) {
      const value = Number(flatMatch[1]);
      if (!Number.isSafeInteger(value)) {
        return { error: 'Modifier values must be safe integers.' };
      }
      terms.push({ kind: 'flat', sign, count: 0, sides: 0, value });
      position += flatMatch[0].length;
      continue;
    }

    return {
      error: `Could not parse dice expression '${raw}': expected terms like d20, 2d6+3, or 1d8-1.`,
    };
  }

  if (!terms.some((term) => term.kind === 'dice')) {
    return { error: 'Include at least one die term (like d20 or 2d6).' };
  }

  return { terms, normalized };
}

// Rolls dice notation: [N]dM terms and +/- flat modifiers.
export class MathRollTool implements IAgentTool {
  readonly name = 'math_roll';
  readonly parallelSafe = true;
  readonly description =
    'Roll dice using standard notation such as d20, 2d6+3, or 1d8-1+2d4. Supports up to 100 total dice per roll with 1-1000 sides.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      dice: {
        type: 'string',
        description:
          'Dice notation, e.g. "d20", "2d6+3", "4d6" (single die omits the count).',
      },
    },
    required: ['dice'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const raw = typeof input['dice'] === 'string' ? input['dice'].trim() : '';
    const parsed = parseDiceExpression(raw);
    if ('error' in parsed) {
      return Promise.resolve({ ok: false, content: parsed.error });
    }

    const { terms, normalized } = parsed;
    const details: string[] = [];
    let total = 0;
    let first = true;

    for (const term of terms) {
      let text: string;
      let contribution: number;

      if (term.kind === 'dice') {
        const rolls: number[] = [];
        for (let roll = 0; roll < term.count; roll++) {
          rolls.push(getRandomInt(1, term.sides));
        }
        const sum = rolls.reduce((acc, value) => acc + value, 0);
        contribution = term.sign * sum;
        const body =
          rolls.length > 1 ? `(${rolls.join(' + ')})` : String(rolls[0]);
        text = first
          ? term.sign < 0
            ? `-${body}`
            : body
          : `${term.sign < 0 ? '-' : '+'} ${body}`;
      } else {
        contribution = term.sign * term.value;
        text = first
          ? term.sign < 0
            ? `-${term.value}`
            : String(term.value)
          : `${term.sign < 0 ? '-' : '+'} ${term.value}`;
      }

      details.push(text);
      total += contribution;
      first = false;
    }

    const onlyTerm = terms.length === 1 ? terms[0] : null;
    if (
      onlyTerm !== null &&
      onlyTerm.kind === 'dice' &&
      onlyTerm.count === 1 &&
      onlyTerm.sign === 1
    ) {
      return Promise.resolve({
        ok: true,
        content: `Rolled ${normalized}: ${total}`,
      });
    }

    return Promise.resolve({
      ok: true,
      content: `Rolled ${normalized}: ${details.join(' ')} = ${total}`,
    });
  }
}
