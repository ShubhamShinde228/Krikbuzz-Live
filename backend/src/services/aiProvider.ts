export interface AiJsonCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
}

export interface AiProvider {
  completeJson(request: AiJsonCompletionRequest): Promise<unknown>;
}

export class AiProviderError extends Error {
  public readonly code:
    | "UNCONFIGURED"
    | "TIMEOUT"
    | "RATE_LIMITED"
    | "HTTP_ERROR"
    | "INVALID_RESPONSE"
    | "NETWORK_ERROR";

  constructor(
    code:
      | "UNCONFIGURED"
      | "TIMEOUT"
      | "RATE_LIMITED"
      | "HTTP_ERROR"
      | "INVALID_RESPONSE"
      | "NETWORK_ERROR",
    message: string
  ) {
    super(message);
    this.name = "AiProviderError";
    this.code = code;
  }
}

export interface OpenAiCompatibleProviderOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Reusable backend-only OpenAI-compatible JSON completion adapter.
 * Never logs API keys or exposes raw provider payloads.
 */
export class OpenAiCompatibleAiProvider implements AiProvider {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleProviderOptions) {
    this.apiKey = options.apiKey.trim();
    this.baseUrl = (options.baseUrl ?? "https://openrouter.ai/api/v1").replace(/\/+$/, "");
    this.model = (options.model ?? "openai/gpt-4o-mini").trim();
    this.timeoutMs = Math.max(500, options.timeoutMs ?? 5000);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  public async completeJson(request: AiJsonCompletionRequest): Promise<unknown> {
    if (!this.apiKey) {
      throw new AiProviderError("UNCONFIGURED", "AI provider API key is not configured");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`
        },
        body: JSON.stringify({
          model: this.model,
          temperature: request.temperature ?? 0,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: request.systemPrompt },
            { role: "user", content: request.userPrompt }
          ]
        }),
        signal: controller.signal
      });

      if (response.status === 429) {
        throw new AiProviderError("RATE_LIMITED", "AI provider rate limit reached");
      }
      if (!response.ok) {
        throw new AiProviderError("HTTP_ERROR", `AI provider returned HTTP ${response.status}`);
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.trim().length === 0) {
        throw new AiProviderError("INVALID_RESPONSE", "AI provider returned empty content");
      }

      try {
        return JSON.parse(content);
      } catch {
        throw new AiProviderError("INVALID_RESPONSE", "AI provider returned invalid JSON");
      }
    } catch (error) {
      if (error instanceof AiProviderError) {
        throw error;
      }
      if (error instanceof Error && error.name === "AbortError") {
        throw new AiProviderError("TIMEOUT", "AI provider request timed out");
      }
      throw new AiProviderError("NETWORK_ERROR", "AI provider request failed");
    } finally {
      clearTimeout(timer);
    }
  }
}
