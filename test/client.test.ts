import assert from "node:assert/strict";
import { test } from "node:test";
import { YandexDeliveryApiError, YandexDeliveryClient } from "../src/client.ts";
import { BASE, fakeYandex } from "./fake-yandex.ts";

test("sends the bearer token under /api/b2b/platform and drops empty query values", async () => {
  const fake = fakeYandex({ "GET /request/info": () => ({ json: { request_id: "r1" } }) });
  const client = new YandexDeliveryClient({ token: "tok", baseUrl: BASE }, fake.fetchFn);
  const res = await client.request("/request/info", { query: { request_id: "r1", request_code: undefined } });
  assert.deepEqual(res, { request_id: "r1" });
  assert.equal(fake.calls[0]!.auth, "Bearer tok");
  assert.equal(fake.calls[0]!.url.toString(), `${BASE}/api/b2b/platform/request/info?request_id=r1`);
});

test("API errors carry status and {code, message}", async () => {
  const fake = fakeYandex({
    "POST /offers/confirm": () => ({ status: 400, json: { code: "bad_request", message: "Missing required field 'offer_id'" } }),
  });
  const client = new YandexDeliveryClient({ token: "tok", baseUrl: BASE }, fake.fetchFn);
  await assert.rejects(client.request("/offers/confirm", { method: "POST", body: {} }), (err: unknown) => {
    assert.ok(err instanceof YandexDeliveryApiError);
    assert.equal(err.status, 400);
    assert.match(err.message, /bad_request: Missing required field 'offer_id'/);
    return true;
  });
});
