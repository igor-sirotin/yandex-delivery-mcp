import type { Config } from "./config.ts";

export type Query = Record<string, string | number | boolean | undefined | null>;

type RequestOptions = {
  method?: "GET" | "POST";
  query?: Query;
  body?: unknown;
};

const API_PREFIX = "/api/b2b/platform";

/** Error returned by the Yandex Delivery API (non-2xx status), with the parsed body when it is JSON. */
export class YandexDeliveryApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, path: string) {
    super(`Yandex Delivery API ${status} on ${path}: ${describeError(body)}`);
    this.name = "YandexDeliveryApiError";
    this.status = status;
    this.body = body;
  }
}

/** The platform API answers errors as `{code, message}`. */
function describeError(body: unknown): string {
  if (body && typeof body === "object") {
    const { code, message } = body as { code?: unknown; message?: unknown };
    const parts = [code, message].filter((v) => typeof v === "string" && v);
    if (parts.length > 0) return parts.join(": ");
  }
  return typeof body === "string" && body ? body.slice(0, 500) : JSON.stringify(body);
}

/** Minimal client for the Yandex Delivery "other day" platform API: static bearer token, JSON in and out. */
export class YandexDeliveryClient {
  private readonly config: Pick<Config, "token" | "baseUrl">;
  private readonly fetchFn: typeof fetch;

  constructor(config: Pick<Config, "token" | "baseUrl">, fetchFn: typeof fetch = fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  /** Calls `/api/b2b/platform/<path>` and returns the parsed JSON body. */
  async request<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.send(path, opts, "application/json");
    const body = await readBody(res);
    if (!res.ok) throw new YandexDeliveryApiError(res.status, body, path);
    return body as T;
  }

  /** Like request(), for endpoints that answer with a file (labels, handover acts). */
  async download(path: string, opts: RequestOptions = {}): Promise<{ data: Buffer; contentType: string | null }> {
    const res = await this.send(path, opts, "application/pdf, */*");
    if (!res.ok) throw new YandexDeliveryApiError(res.status, await readBody(res), path);
    return { data: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") };
  }

  private send(path: string, opts: RequestOptions, accept: string): Promise<Response> {
    const url = new URL(this.config.baseUrl + API_PREFIX + (path.startsWith("/") ? path : `/${path}`));
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    return this.fetchFn(url, {
      method: opts.method ?? "GET",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        Accept: accept,
        "Accept-Language": "ru",
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  }
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
