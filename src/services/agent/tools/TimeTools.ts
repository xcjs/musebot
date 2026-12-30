// Agent time tools: zero-dependency surfaces for reading the current time.
// `time_*` is the family prefix — add future time utilities alongside these.
//
// time_now: report the current UTC time, Unix epoch, and the local wall clock
// for an optional IANA timezone.

import {
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
} from './IAgentTool.js';

// Resolves a validated IANA timezone name to a default name when omitted.
function resolveTimeZone(
  raw: unknown
): { timezone: string } | { error: string } {
  if (raw === undefined || raw === null) {
    return { timezone: 'UTC' };
  }
  const timezone = typeof raw === 'string' ? raw.trim() : '';
  if (timezone.length === 0) {
    return { timezone: 'UTC' };
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return { timezone };
  } catch {
    return {
      error: `Unknown timezone '${timezone}'. Use an IANA name like "UTC", "Europe/London", or "America/New_York".`,
    };
  }
}

// Formats the instant in the given timezone as "YYYY-MM-DD HH:mm:ss (Weekday)".
function formatWallClock(instant: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'long',
  }).formatToParts(instant);

  const value = (type: string): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  const year = value('year');
  const month = value('month').padStart(2, '0');
  const day = value('day').padStart(2, '0');
  const hour = value('hour').padStart(2, '0');
  const minute = value('minute').padStart(2, '0');
  const second = value('second').padStart(2, '0');

  return `${year}-${month}-${day} ${hour}:${minute}:${second} (${value('weekday')})`;
}

export class TimeNowTool implements IAgentTool {
  readonly name = 'time_now';
  readonly parallelSafe = true;
  readonly description =
    'Get the current date and time: UTC ISO timestamp, Unix epoch, and local wall clock for an optional IANA timezone (default UTC).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      timezone: {
        type: 'string',
        description:
          'Optional IANA timezone name, e.g. "America/New_York" or "Europe/London". Defaults to UTC.',
      },
    },
    required: [],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const resolved = resolveTimeZone(input['timezone']);
    if ('error' in resolved) {
      return Promise.resolve({ ok: false, content: resolved.error });
    }

    const instant = new Date();
    const timezone = resolved.timezone;
    const epochMs = instant.getTime();
    const lines = [
      `UTC: ${instant.toISOString()}`,
      `${timezone}: ${formatWallClock(instant, timezone)}`,
      `Unix epoch: ${Math.floor(epochMs / 1000)} seconds (${epochMs} ms)`,
    ];

    return Promise.resolve({ ok: true, content: lines.join('\n') });
  }
}
