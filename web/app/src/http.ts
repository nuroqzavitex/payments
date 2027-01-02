export class ApiError extends Error {
  constructor(
    readonly status: number, // 0: no answer at all
    readonly code: string,
    message: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

interface Options {
  body?: unknown;
  headers?: Record<string, string>;
}

/** send makes one request, and returns its JSON, or throws an ApiError. */
export async function send<T>(method: string, path: string, { body, headers }: Options = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "offline", "no answer");
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => undefined);
  if (!res.ok || json === undefined) {
    const e = json?.error;
    throw new ApiError(res.ok ? 500 : res.status, e?.code ?? "unknown", e?.message ?? "unknown", e?.fields);
  }
  return json as T;
}
