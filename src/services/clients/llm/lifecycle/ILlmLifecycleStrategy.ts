import { LlmModality } from '../enums/LlmModality.js';

export interface ILlmLifecycleStrategy {
  free(): Promise<boolean>;
  freeModel(model: string): Promise<boolean>;
  isModelLoaded(): Promise<boolean>;
  waitForModelUnload(intervalMs?: number): Promise<boolean>;
  getContextWindow(): Promise<number | null>;
  hasInputModality(model: string, modality: LlmModality): Promise<boolean>;
}
