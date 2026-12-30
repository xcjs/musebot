import { Agent as UndiciAgent, fetch as undiciFetch } from 'undici';

import { ILogger } from '../../../ILogger.js';
import { LlmModality } from '../enums/LlmModality.js';
import { ILlmHost } from '../models/ILlmHost.js';
import { ILlmLifecycleStrategy } from './ILlmLifecycleStrategy.js';
import { OllamaPsResponse } from './models/OllamaPsResponse.js';
import { OllamaShowResponse } from './models/OllamaShowResponse.js';

export class OllamaLifecycleStrategy implements ILlmLifecycleStrategy {
  readonly #host: ILlmHost;
  readonly #model: string;
  readonly #logger: ILogger;
  readonly #intervalMs: number;
  readonly #dispatcher: UndiciAgent;

  constructor(
    host: ILlmHost,
    model: string,
    logger: ILogger,
    intervalMs: number,
    timeoutMinutes: number = 0
  ) {
    this.#host = host;
    this.#model = model;
    this.#logger = logger;
    this.#intervalMs = intervalMs;
    this.#dispatcher = OllamaLifecycleStrategy.#buildDispatcher(timeoutMinutes);
  }

  static #buildDispatcher(timeoutMinutes: number): UndiciAgent {
    const timeoutMs = timeoutMinutes > 0 ? timeoutMinutes * 60 * 1000 : 0;
    return new UndiciAgent({
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
    });
  }

  #headers(json: boolean): Record<string, string> {
    const headers: Record<string, string> = {};
    if (json) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.#host.token !== null) {
      headers['Authorization'] = `Bearer ${this.#host.token}`;
    }
    return headers;
  }

  // Unloads an arbitrary model. A one-shot call with a model override (spec
  // D1) can leave a second model resident on the host beside the pool model;
  // the pool-model case of this call is free().
  async freeModel(model: string): Promise<boolean> {
    try {
      const response = await undiciFetch(
        new URL('/api/generate', this.#host.url),
        {
          method: 'POST',
          headers: this.#headers(true),
          body: JSON.stringify({ model, keep_alive: 0 }),
          dispatcher: this.#dispatcher,
        }
      );

      return response.ok;
    } catch (error) {
      this.#logger.error('Failed to free Ollama resources:', error);
      return false;
    }
  }

  async free(): Promise<boolean> {
    return await this.freeModel(this.#model);
  }

  async isModelLoaded(): Promise<boolean> {
    try {
      const response = await undiciFetch(new URL('/api/ps', this.#host.url), {
        headers: this.#headers(false),
        dispatcher: this.#dispatcher,
      });
      if (!response.ok) {
        return false;
      }

      const payload = (await response.json()) as OllamaPsResponse;
      return (
        payload.models?.some(
          (m) => m.name === this.#model || m.model === this.#model
        ) ?? false
      );
    } catch {
      return false;
    }
  }

  async waitForModelUnload(intervalMs = this.#intervalMs): Promise<boolean> {
    const freed = await this.free();
    if (!freed) {
      return false;
    }

    let attempt = 0;
    while (true) {
      const loaded = await this.isModelLoaded();
      if (!loaded) {
        this.#logger.info(
          `Model ${this.#model} unloaded after ${attempt + 1} check(s).`
        );
        return true;
      }

      attempt++;
      this.#logger.info(
        `Model ${this.#model} still loaded; waiting ${intervalMs}ms (attempt ${attempt}).`
      );
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }

  async getContextWindow(): Promise<number | null> {
    try {
      const response = await undiciFetch(new URL('/api/show', this.#host.url), {
        method: 'POST',
        headers: this.#headers(true),
        body: JSON.stringify({ model: this.#model }),
        dispatcher: this.#dispatcher,
      });

      if (!response.ok) {
        return null;
      }

      const payload = (await response.json()) as OllamaShowResponse;

      for (const [key, value] of Object.entries(payload.model_info ?? {})) {
        if (key.endsWith('.context_length')) {
          return value as number;
        }
      }

      return null;
    } catch {
      return null;
    }
  }

  async hasInputModality(
    model: string,
    modality: LlmModality
  ): Promise<boolean> {
    // Ollama exposes only a vision capability probe (/api/show); audio and
    // video input are config-declaration-only on this flavor (spec D3).
    if (modality !== LlmModality.Image) {
      return false;
    }

    return await this.#showHasVisionCapability(model);
  }

  async #showHasVisionCapability(model: string): Promise<boolean> {
    try {
      const response = await undiciFetch(new URL('/api/show', this.#host.url), {
        method: 'POST',
        headers: this.#headers(true),
        body: JSON.stringify({ model }),
        dispatcher: this.#dispatcher,
      });

      if (!response.ok) {
        return false;
      }

      const payload = (await response.json()) as OllamaShowResponse;
      return payload.capabilities?.includes('vision') ?? false;
    } catch {
      return false;
    }
  }
}
