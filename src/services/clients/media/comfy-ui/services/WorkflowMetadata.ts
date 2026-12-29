import {
  IWorkflowMetadata,
  IWorkflowSamplerSetting,
} from '../models/IWorkflowMetadata.js';

const NUMERIC_RANGE_FIELDS: Array<[string, string, string]> = [
  ['cfgScale', 'minCfgScale', 'maxCfgScale'],
  ['steps', 'minSteps', 'maxSteps'],
  ['width', 'minWidth', 'maxWidth'],
  ['height', 'minHeight', 'maxHeight'],
  ['duration', 'minDuration', 'maxDuration'],
  ['bpm', 'minBpm', 'maxBpm'],
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Extracts the agent-guidance metadata object from workflow template JSON.
// Returns null when the workflow has no metadata block.
export function extractWorkflowMetadata(
  workflowString: string
): IWorkflowMetadata | null {
  try {
    const parsed = JSON.parse(workflowString) as { $musebotDefaults?: unknown };
    const defaults = parsed.$musebotDefaults;
    if (!isRecord(defaults)) {
      return null;
    }
    const metadata = defaults['metadata'];
    return isRecord(metadata) ? (metadata as IWorkflowMetadata) : null;
  } catch {
    return null;
  }
}

// Validates the known metadata fields. Unknown fields are tolerated for
// forward compatibility with additional guidance keys.
export function validateWorkflowMetadata(metadata: unknown): string[] {
  if (metadata === undefined || metadata === null) {
    return [];
  }
  if (!isRecord(metadata)) {
    return ['metadata must be a JSON object.'];
  }

  const errors: string[] = [];
  for (const field of ['description', 'bestFor', 'tags'] as const) {
    const value = metadata[field];
    if (
      value !== undefined &&
      (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
    ) {
      errors.push(`metadata.${field} must be an array of strings.`);
    }
  }

  for (const [label, minField, maxField] of NUMERIC_RANGE_FIELDS) {
    const min = metadata[minField];
    const max = metadata[maxField];
    if (
      min !== undefined &&
      (typeof min !== 'number' || !Number.isFinite(min))
    ) {
      errors.push(`metadata.${minField} must be a finite number.`);
    }
    if (
      max !== undefined &&
      (typeof max !== 'number' || !Number.isFinite(max))
    ) {
      errors.push(`metadata.${maxField} must be a finite number.`);
    }
    if (
      typeof min === 'number' &&
      typeof max === 'number' &&
      Number.isFinite(min) &&
      Number.isFinite(max) &&
      min > max
    ) {
      errors.push(
        `metadata.${minField} must be less than or equal to metadata.${maxField} (${label}).`
      );
    }
  }

  const modelReleaseDate = metadata['modelReleaseDate'];
  if (modelReleaseDate !== undefined) {
    if (
      typeof modelReleaseDate !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(modelReleaseDate) ||
      Number.isNaN(Date.parse(`${modelReleaseDate}T00:00:00Z`))
    ) {
      errors.push(
        'metadata.modelReleaseDate must be an ISO-8601 date (YYYY-MM-DD).'
      );
    }
  }

  const sourceUrl = metadata['sourceUrl'];
  if (sourceUrl !== undefined) {
    let validUrl = false;
    if (typeof sourceUrl === 'string') {
      try {
        const parsed = new URL(sourceUrl);
        validUrl = parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        validUrl = false;
      }
    }
    if (!validUrl) {
      errors.push('metadata.sourceUrl must be an http(s) URL.');
    }
  }

  const samplerSettings = metadata['samplerSettings'];
  if (samplerSettings !== undefined) {
    if (!Array.isArray(samplerSettings)) {
      errors.push('metadata.samplerSettings must be an array.');
    } else {
      samplerSettings.forEach((entry, index) => {
        const scheduler = isRecord(entry) ? entry['scheduler'] : undefined;
        const validScheduler =
          scheduler === undefined ||
          scheduler === null ||
          (typeof scheduler === 'string' && scheduler.trim().length > 0);
        if (
          !isRecord(entry) ||
          typeof entry['sampler'] !== 'string' ||
          entry['sampler'].trim().length === 0 ||
          !validScheduler
        ) {
          errors.push(
            `metadata.samplerSettings[${index}] must have a non-empty sampler and an optional non-empty scheduler.`
          );
        }
      });
    }
  }

  return errors;
}

export function samplerSettingsSummary(
  settings: IWorkflowSamplerSetting[] | undefined
): string {
  if (settings === undefined || settings.length === 0) {
    return '';
  }
  return settings
    .slice(0, 8)
    .map((setting) =>
      setting.scheduler
        ? `${setting.sampler}/${setting.scheduler}`
        : setting.sampler
    )
    .join(', ');
}
