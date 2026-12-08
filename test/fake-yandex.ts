/** A tiny in-process fake of the Yandex Delivery platform API, enough to exercise the client and tools. */
export type Call = { method: string; url: URL; body: unknown; auth: string | null };
type Handler = (call: Call) => { status?: number; json?: unknown; bytes?: Uint8Array<ArrayBuffer>; contentType?: string } | undefined;

export const BASE = "https://b2b.taxi.tst.yandex.net";
const PREFIX = "/api/b2b/platform";

export function fakeYandex(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    const call: Call = { method, url, body, auth: headers.get("authorization") };
    calls.push(call);

    if (!url.pathname.startsWith(PREFIX)) return Response.json({ code: "not_found", message: url.pathname }, { status: 404 });
    const path = url.pathname.slice(PREFIX.length);
    const out = routes[`${method} ${path}`]?.(call);
    if (!out) return Response.json({ code: "not_found", message: `${method} ${path}` }, { status: 404 });
    if (out.bytes) {
      return new Response(out.bytes, { status: out.status ?? 200, headers: { "content-type": out.contentType ?? "application/pdf" } });
    }
    return Response.json(out.json ?? null, { status: out.status ?? 200 });
  };
  return { fetchFn, calls };
}
