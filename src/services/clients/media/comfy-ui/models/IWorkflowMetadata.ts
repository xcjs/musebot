// Agent-guidance metadata stored under $musebotDefaults.metadata. Metadata
// describes how a workflow is best used and the limits/permutations Musebot
// may choose when filling parameters; it is never passed to Handlebars
// render-time template variables.
export interface IWorkflowSamplerSetting {
  sampler: string;
  scheduler?: string | null;
}

export interface IWorkflowMetadata {
  /** Guidance paragraphs (formerly description + notes), one string per line/paragraph. */
  description?: string[];
  bestFor?: string[];
  tags?: string[];
  /** ISO-8601 (YYYY-MM-DD) release date of the base model family (e.g. SDXL, FLUX.1). */
  modelReleaseDate?: string;
  /** Primary online source URL for the model's recommendations and release date. */
  sourceUrl?: string;
  minCfgScale?: number;
  maxCfgScale?: number;
  minSteps?: number;
  maxSteps?: number;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  minDuration?: number;
  maxDuration?: number;
  minBpm?: number;
  maxBpm?: number;
  samplerSettings?: IWorkflowSamplerSetting[];
}
