import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, PUBLIC_TEST_STATION_ID } from "../src/config.ts";

test("requires a token", () => {
  assert.throws(() => loadConfig({}), /YANDEX_DELIVERY_TOKEN/);
  assert.throws(() => loadConfig({ YANDEX_DELIVERY_ENV: "test" }), /YANDEX_DELIVERY_TOKEN/);
});

test("defaults to production, writable, ~/Downloads, no station", () => {
  const c = loadConfig({ YANDEX_DELIVERY_TOKEN: "t" });
  assert.equal(c.baseUrl, "https://b2b-authproxy.taxi.yandex.net");
  assert.equal(c.token, "t");
  assert.equal(c.readOnly, false);
  assert.equal(c.downloadDir, join(homedir(), "Downloads"));
  assert.equal(c.defaultStationId, undefined);
});

test("test env defaults to the public test station", () => {
  const c = loadConfig({ YANDEX_DELIVERY_ENV: "test", YANDEX_DELIVERY_TOKEN: "t", YANDEX_DELIVERY_READ_ONLY: "1", YANDEX_DELIVERY_DOWNLOAD_DIR: "~/yd" });
  assert.equal(c.baseUrl, "https://b2b.taxi.tst.yandex.net");
  assert.equal(c.defaultStationId, PUBLIC_TEST_STATION_ID);
  assert.equal(c.readOnly, true);
  assert.equal(c.downloadDir, join(homedir(), "yd"));
});

test("explicit values win, base URL trailing slash is trimmed", () => {
  const c = loadConfig({
    YANDEX_DELIVERY_ENV: "test",
    YANDEX_DELIVERY_TOKEN: "mine",
    YANDEX_DELIVERY_STATION_ID: "st",
    YANDEX_DELIVERY_BASE_URL: "https://example.test/",
  });
  assert.equal(c.token, "mine");
  assert.equal(c.defaultStationId, "st");
  assert.equal(c.baseUrl, "https://example.test");
});

test("rejects unknown env", () => {
  assert.throws(() => loadConfig({ YANDEX_DELIVERY_TOKEN: "t", YANDEX_DELIVERY_ENV: "staging" }), /YANDEX_DELIVERY_ENV/);
});
