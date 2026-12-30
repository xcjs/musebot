// Renders the ephemeral reasoning view: a label above a code-fenced tail
// of the most recent reasoning, always under Discord's 2000 character
// message limit and locked to the configured line count. Rendered fresh
// on every flush so the sliding window follows the model's thinking.
// Shared by chat streaming (LlmMessageTask) and agent streaming
// (AgentLoopTask), which render it through the streaming reply service.
import { DiscordConstants } from '../enums/DiscordConstants.js';

export function renderReasoningView(
  reasoning: string,
  maxReasoningViewLines: number
): string {
  const reasoningLabel = '🤔 *Thinking…*';
  // Reasoning must survive alongside the eventual answer, so hold a small
  // margin under Discord's message character limit.
  const maxReasoningViewChars = DiscordConstants.ContentMaxLength - 200;

  if (reasoning.length === 0) {
    return reasoningLabel;
  }

  // Neutralize code fences: the content is wrapped in a fence below, so a
  // fence in the reasoning itself would otherwise terminate the block.
  const lines = reasoning.replace(/`{3,}/gu, '\u2026').split('\n');
  const tailLines: string[] = [];
  // Fixed scaffold: "\n\n```markdown\n" after the label and "\n```" before
  // the message end.
  let budget = maxReasoningViewChars - reasoningLabel.length - 18;

  for (
    let i = lines.length - 1;
    i >= 0 && budget > 0 && tailLines.length < maxReasoningViewLines;
    i -= 1
  ) {
    const line = lines[i].length > 600 ? lines[i].slice(-600) : lines[i];

    // Blank lines (including the one a trailing newline leaves behind)
    // render as dangling empty rows; skip them without spending budget.
    if (line.length === 0) {
      continue;
    }

    const cost = line.length + 1; // a trailing newline

    if (cost > budget) {
      if (tailLines.length === 0) {
        tailLines.push(line.slice(-Math.max(0, budget - 2)));
      }

      break;
    }

    tailLines.push(line);
    budget -= cost;
  }

  tailLines.reverse();

  // Lock the view height: pad blank rows above the tail when reasoning is
  // shorter than the configured line count, so the box never resizes
  // mid-stream.
  const paddingRows = Math.min(
    Math.max(0, maxReasoningViewLines - tailLines.length),
    budget
  );
  const body: string[] = [];

  for (let i = 0; i < paddingRows; i += 1) {
    body.push('');
  }

  for (const line of tailLines) {
    body.push(line);
  }

  return `${reasoningLabel}\n\n\`\`\`markdown\n${body.join('\n')}\n\`\`\``;
}
