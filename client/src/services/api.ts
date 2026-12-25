const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, message: string, code = "API_ERROR") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function buildWsUrl(matchId: string, since: number): string {
  const configured = (import.meta.env.VITE_WS_BASE_URL ?? "").replace(/\/+$/, "");
  const params = new URLSearchParams({ matchId, since: String(Math.max(0, since)) });

  if (configured) {
    return `${configured}/ws?${params.toString()}`;
  }

  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws?${params.toString()}`;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has("Content-Type") && options.body) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers
  });

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const errObj = (payload ?? {}) as { error?: string; code?: string };
    throw new ApiError(
      response.status,
      errObj.error ?? `Request failed (${response.status})`,
      errObj.code ?? "API_ERROR"
    );
  }

  return payload as T;
}
