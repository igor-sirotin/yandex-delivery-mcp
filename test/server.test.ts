import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "../src/server.ts";
import { formatSchedule } from "../src/tools.ts";
import { BASE, fakeYandex } from "./fake-yandex.ts";

async function connect(fetchFn: typeof fetch, opts: { readOnly?: boolean; downloadDir?: string; station?: string | null } = {}) {
  const server = createServer(
    {
      token: "tok",
      baseUrl: BASE,
      readOnly: opts.readOnly ?? false,
      downloadDir: opts.downloadDir,
      defaultStationId: opts.station === null ? undefined : (opts.station ?? "station-1"),
    },
    fetchFn,
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const res = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const text = (res.content[0] as { text: string }).text;
  return { isError: res.isError ?? false, text, json: res.isError ? undefined : JSON.parse(text) };
}

test("lists all tools, or only read tools in read-only mode", async () => {
  const fake = fakeYandex({});
  const all = (await (await connect(fake.fetchFn)).listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(all, [
    "yd_calculate_price",
    "yd_cancel_request",
    "yd_confirm_offer",
    "yd_detect_location",
    "yd_download_labels",
    "yd_find_pickup_points",
    "yd_get_offers",
    "yd_get_request",
  ]);
  const ro = (await (await connect(fake.fetchFn, { readOnly: true })).listTools()).tools;
  assert.ok(ro.every((t) => t.annotations?.readOnlyHint === true));
  assert.equal(ro.length, 5);
  const cancel = (await (await connect(fake.fetchFn)).listTools()).tools.find((t) => t.name === "yd_cancel_request")!;
  assert.equal(cancel.annotations?.destructiveHint, true);
});

test("yd_detect_location posts the location", async () => {
  const fake = fakeYandex({ "POST /location/detect": () => ({ json: { variants: [{ geo_id: 213, address: "Москва" }] } }) });
  const res = await call(await connect(fake.fetchFn), "yd_detect_location", { location: "Москва" });
  assert.deepEqual(res.json, { variants: [{ geo_id: 213, address: "Москва" }] });
  assert.deepEqual(fake.calls[0]!.body, { location: "Москва" });
});

const point = (id: string, lat: number, lon: number) => ({
  id,
  name: `ПВЗ ${id}`,
  type: "pickup_point",
  position: { latitude: lat, longitude: lon },
  address: { full_address: `Москва, ${id}`, geoId: 213 },
  schedule: {
    time_zone: 3,
    restrictions: [
      { days: [1, 2, 3, 4, 5], time_from: { hours: 9, minutes: 0 }, time_to: { hours: 21, minutes: 0 } },
      { days: [6, 7], time_from: { hours: 10, minutes: 0 }, time_to: { hours: 18, minutes: 30 } },
    ],
  },
  payment_methods: ["already_paid", "card_on_receipt"],
  deactivation_date: "null",
  contact: { phone: "+70000000000" },
});

test("yd_find_pickup_points requires a filter", async () => {
  const fake = fakeYandex({});
  const res = await call(await connect(fake.fetchFn), "yd_find_pickup_points", {});
  assert.equal(res.isError, true);
  assert.match(res.text, /geo_id/);
  assert.equal(fake.calls.length, 0);
});

test("yd_find_pickup_points near: builds a bounding box, sorts by distance, compacts", async () => {
  const fake = fakeYandex({
    "POST /pickup-points/list": () => ({ json: { points: [point("far", 55.76, 37.64), point("near", 55.7512, 37.6185)] } }),
  });
  const res = await call(await connect(fake.fetchFn), "yd_find_pickup_points", {
    near: { latitude: 55.751, longitude: 37.618, radius_km: 2 },
    type: "pickup_point",
    limit: 1,
  });
  assert.equal(res.isError, false);
  assert.equal(res.json.total, 2);
  assert.equal(res.json.points.length, 1);
  const p = res.json.points[0];
  assert.equal(p.id, "near");
  assert.equal(p.address, "Москва, near");
  assert.deepEqual(p.schedule, ["1-5 09:00-21:00", "6-7 10:00-18:30"]);
  assert.equal(p.deactivation_date, undefined);
  assert.equal(p.contact, undefined);
  const body = fake.calls[0]!.body as { latitude: { from: number; to: number }; type: string };
  assert.equal(body.type, "pickup_point");
  assert.ok(body.latitude.from < 55.751 && body.latitude.to > 55.751);
  assert.ok(Math.abs(body.latitude.to - body.latitude.from - 4 / 111) < 1e-9);
});

test("formatSchedule handles non-contiguous days", () => {
  assert.deepEqual(
    formatSchedule({ restrictions: [{ days: [1, 3], time_from: { hours: 8 }, time_to: { hours: 20, minutes: 5 } }] }),
    ["1,3 08:00-20:05"],
  );
  assert.equal(formatSchedule(undefined), undefined);
});

test("yd_calculate_price builds the body and defaults the station and tariff", async () => {
  const fake = fakeYandex({ "POST /pricing-calculator": () => ({ json: { pricing_total: "225.7 RUB", delivery_days: 3 } }) });
  const client = await connect(fake.fetchFn);
  const res = await call(client, "yd_calculate_price", {
    pickup_point_id: "pvz-1",
    total_weight: 1500,
    places: [{ dx: 20, dy: 15, dz: 10, weight_gross: 1500 }],
  });
  assert.deepEqual(res.json, { pricing_total: "225.7 RUB", delivery_days: 3 });
  assert.deepEqual(fake.calls[0]!.body, {
    source: { platform_station_id: "station-1" },
    destination: { platform_station_id: "pvz-1" },
    tariff: "self_pickup",
    total_weight: 1500,
    places: [{ physical_dims: { dx: 20, dy: 15, dz: 10, weight_gross: 1500 } }],
  });

  const door = await call(client, "yd_calculate_price", { address: "Казань, Баумана 1", total_weight: 500, is_oversized: true });
  assert.equal(door.isError, false);
  assert.equal((fake.calls[1]!.body as { tariff: string }).tariff, "time_interval");
  assert.equal(fake.calls[1]!.url.searchParams.get("is_oversized"), "true");

  const both = await call(client, "yd_calculate_price", { pickup_point_id: "p", address: "a", total_weight: 1 });
  assert.equal(both.isError, true);
});

test("yd_calculate_price without any station explains how to set one", async () => {
  const fake = fakeYandex({});
  const res = await call(await connect(fake.fetchFn, { station: null }), "yd_calculate_price", { pickup_point_id: "p", total_weight: 1 });
  assert.equal(res.isError, true);
  assert.match(res.text, /YANDEX_DELIVERY_STATION_ID/);
});

const shipment = {
  operator_request_id: "order-42",
  recipient: { first_name: "Иван", last_name: "Иванов", phone: "+79001234567" },
  items: [{ name: "Book", article: "B-1", count: 2, unit_price: 50000, assessed_unit_price: 50000, nds: -1 }],
  places: [{ barcode: "BOX1", dx: 20, dy: 15, dz: 10, weight_gross: 1500 }],
};

test("yd_get_offers maps a pickup-point shipment and sorts offers by total", async () => {
  const fake = fakeYandex({
    "POST /offers/create": () => ({
      json: {
        offers: [
          { offer_id: "o-exp", expires_at: "2026-12-08T18:00:00Z", offer_details: { pricing_total: "1400.96 RUB", pricing: "192.15 RUB" } },
          { offer_id: "o-cheap", expires_at: "2026-12-08T18:00:00Z", offer_details: { pricing_total: "250.00 RUB", delivery_interval: { min: "a", max: "b", policy: "self_pickup" } } },
        ],
      },
    }),
  });
  const res = await call(await connect(fake.fetchFn), "yd_get_offers", { ...shipment, pickup_point_id: "pvz-1" });
  assert.equal(res.isError, false);
  assert.deepEqual(res.json.offers.map((o: { offer_id: string }) => o.offer_id), ["o-cheap", "o-exp"]);
  const sent = fake.calls[0]!;
  assert.equal(sent.url.searchParams.get("send_unix"), "false");
  assert.deepEqual(sent.body, {
    info: { operator_request_id: "order-42" },
    source: { platform_station: { platform_id: "station-1" } },
    destination: { type: "platform_station", platform_station: { platform_id: "pvz-1" } },
    items: [
      {
        article: "B-1",
        name: "Book",
        count: 2,
        place_barcode: "BOX1",
        billing_details: { unit_price: 50000, assessed_unit_price: 50000, nds: -1 },
      },
    ],
    places: [{ barcode: "BOX1", physical_dims: { dx: 20, dy: 15, dz: 10, weight_gross: 1500 } }],
    billing_info: { payment_method: "already_paid" },
    recipient_info: { first_name: "Иван", last_name: "Иванов", phone: "+79001234567" },
    last_mile_policy: "self_pickup",
  });
});

test("yd_get_offers maps a door address to custom_location", async () => {
  const fake = fakeYandex({ "POST /offers/create": () => ({ json: { offers: [] } }) });
  const res = await call(await connect(fake.fetchFn), "yd_get_offers", {
    ...shipment,
    address: { full_address: "Казань, Баумана 1", latitude: 55.79, longitude: 49.11, room: "5" },
    delivery_interval: { from: "2026-12-10T09:00:00Z", to: "2026-12-10T15:00:00Z" },
    payment_method: "postpay",
    delivery_cost: 30000,
  });
  assert.equal(res.isError, false);
  const body = fake.calls[0]!.body as Record<string, unknown>;
  assert.deepEqual(body.destination, {
    type: "custom_location",
    custom_location: { latitude: 55.79, longitude: 49.11, details: { full_address: "Казань, Баумана 1", room: "5" } },
    interval_utc: { from: "2026-12-10T09:00:00Z", to: "2026-12-10T15:00:00Z" },
  });
  assert.equal(body.last_mile_policy, "time_interval");
  assert.deepEqual(body.billing_info, { payment_method: "postpay", delivery_cost: 30000 });
});

test("yd_get_offers surfaces no_delivery_options", async () => {
  const fake = fakeYandex({
    "POST /offers/create": () => ({ status: 400, json: { code: "no_delivery_options", message: "No delivery options for interval" } }),
  });
  const res = await call(await connect(fake.fetchFn), "yd_get_offers", { ...shipment, pickup_point_id: "p" });
  assert.equal(res.isError, true);
  assert.match(res.text, /400.*no_delivery_options/);
});

test("yd_get_request by request_code resolves the id for history", async () => {
  const fake = fakeYandex({
    "GET /request/info": () => ({
      json: {
        request_id: "r-1",
        request: { info: { operator_request_id: "order-42" }, last_mile_policy: "self_pickup" },
        state: { status: "CREATED", description: "Заказ создан" },
        sharing_url: "https://dostavka.yandex.ru/route/r-1",
      },
    }),
    "GET /request/history": (c) => ({ json: { state_history: [{ status: "CREATED", request: c.url.searchParams.get("request_id") }] } }),
  });
  const res = await call(await connect(fake.fetchFn), "yd_get_request", { request_code: "order-42" });
  assert.equal(res.isError, false);
  assert.equal(res.json.summary.request_id, "r-1");
  assert.equal(res.json.summary.operator_request_id, "order-42");
  assert.equal(res.json.summary.sharing_url, "https://dostavka.yandex.ru/route/r-1");
  assert.deepEqual(res.json.state_history, [{ status: "CREATED", request: "r-1" }]);
  assert.equal(fake.calls[0]!.url.searchParams.get("request_code"), "order-42");
  assert.equal(fake.calls[0]!.url.searchParams.has("request_id"), false);
  assert.equal(res.json.request, undefined);
  const full = await call(await connect(fake.fetchFn), "yd_get_request", { request_id: "r-1", history: false, full: true });
  assert.equal(full.json.request.request_id, "r-1");
});

test("yd_get_offers generates missing place barcodes and links items to the first place", async () => {
  const fake = fakeYandex({ "POST /offers/create": () => ({ json: { offers: [] } }) });
  const res = await call(await connect(fake.fetchFn), "yd_get_offers", {
    ...shipment,
    places: [
      { dx: 20, dy: 15, dz: 10, weight_gross: 1500 },
      { barcode: "MINE", dx: 10, dy: 10, dz: 10, weight_gross: 500 },
    ],
    pickup_point_id: "p",
  });
  assert.equal(res.isError, false);
  const body = fake.calls[0]!.body as { places: { barcode: string }[]; items: { place_barcode: string }[] };
  assert.deepEqual(body.places.map((p) => p.barcode), ["order-42-1", "MINE"]);
  assert.equal(body.items[0]!.place_barcode, "order-42-1");
});

test("yd_get_offers breaks price ties by earliest delivery", async () => {
  const offer = (id: string, min: string) => ({ offer_id: id, offer_details: { pricing_total: "355.63 RUB", delivery_interval: { min } } });
  const fake = fakeYandex({
    "POST /offers/create": () => ({ json: { offers: [offer("late", "2026-12-12T06:00:00Z"), offer("early", "2026-12-10T06:00:00Z")] } }),
  });
  const res = await call(await connect(fake.fetchFn), "yd_get_offers", { ...shipment, pickup_point_id: "p" });
  assert.deepEqual(res.json.offers.map((o: { offer_id: string }) => o.offer_id), ["early", "late"]);
});

test("yd_confirm_offer and yd_cancel_request post the ids", async () => {
  const fake = fakeYandex({
    "POST /offers/confirm": () => ({ json: { request_id: "r-1" } }),
    "POST /request/cancel": () => ({ json: { status: "CREATED", description: "Отмена начата" } }),
  });
  const client = await connect(fake.fetchFn);
  assert.deepEqual((await call(client, "yd_confirm_offer", { offer_id: "o-1" })).json, { request_id: "r-1" });
  assert.equal((await call(client, "yd_cancel_request", { request_id: "r-1" })).json.status, "CREATED");
  assert.deepEqual(fake.calls.map((c) => c.body), [{ offer_id: "o-1" }, { request_id: "r-1" }]);
});

function labelsFake() {
  return fakeYandex({ "POST /request/generate-labels": () => ({ bytes: new TextEncoder().encode("%PDF-1.4 fake") }) });
}

async function labelsRaw(client: Client) {
  return (await client.callTool({ name: "yd_download_labels", arguments: { request_ids: ["r-1", "r-2"] } })) as CallToolResult;
}

test("yd_download_labels returns the PDF inline and writes nothing by default", async () => {
  const fake = labelsFake();
  const res = await labelsRaw(await connect(fake.fetchFn));
  assert.equal(res.isError ?? false, false);
  const meta = JSON.parse((res.content[0] as { text: string }).text);
  assert.equal(meta.file, undefined);
  assert.equal(meta.name, "yandex-delivery-labels-r-1_r-2.pdf");
  const embedded = res.content[1] as { type: string; resource: { uri: string; mimeType: string; blob: string } };
  assert.equal(embedded.type, "resource");
  assert.equal(embedded.resource.mimeType, "application/pdf");
  assert.equal(embedded.resource.uri, "yandex-delivery://labels/yandex-delivery-labels-r-1_r-2.pdf");
  assert.equal(Buffer.from(embedded.resource.blob, "base64").toString(), "%PDF-1.4 fake");
  assert.deepEqual(fake.calls[0]!.body, { request_ids: ["r-1", "r-2"], label_size_mm: "100x150" });
});

test("yd_download_labels also saves to YANDEX_DELIVERY_DOWNLOAD_DIR when set", async () => {
  const dir = await mkdtemp(join(tmpdir(), "yd-"));
  const res = await labelsRaw(await connect(labelsFake().fetchFn, { downloadDir: dir }));
  const meta = JSON.parse((res.content[0] as { text: string }).text);
  assert.equal(meta.file, join(dir, "yandex-delivery-labels-r-1_r-2.pdf"));
  assert.equal(await readFile(meta.file, "utf8"), "%PDF-1.4 fake");
  assert.equal(res.content[1]?.type, "resource");
});
