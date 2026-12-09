import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { YandexDeliveryApiError, type YandexDeliveryClient } from "./client.ts";
import * as s from "./schemas.ts";

export type ToolDeps = {
  client: YandexDeliveryClient;
  readOnly: boolean;
  /** If set, labels are also written here. Otherwise they are only returned inline. */
  downloadDir?: string;
  defaultStationId?: string;
};

type Json = Record<string, unknown>;

const READ = { readOnlyHint: true, openWorldHint: true } as const;

function ok(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(err: unknown): CallToolResult {
  let text: string;
  if (err instanceof YandexDeliveryApiError) {
    text = `${err.message}\n\n${typeof err.body === "string" ? err.body : JSON.stringify(err.body, null, 2)}`;
  } else {
    text = err instanceof Error ? err.message : String(err);
  }
  return { content: [{ type: "text", text }], isError: true };
}

async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const out = await fn();
    return (out as CallToolResult)?.content ? (out as CallToolResult) : ok(out);
  } catch (err) {
    return fail(err);
  }
}

function strip<T extends Json>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function pad(n: unknown): string {
  return String(n ?? 0).padStart(2, "0");
}

/** "1-5 10:00-21:00" style lines from StationSchedule.restrictions (days 1 = Monday). */
export function formatSchedule(schedule: unknown): string[] | undefined {
  const restrictions = (schedule as Json | undefined)?.restrictions;
  if (!Array.isArray(restrictions)) return undefined;
  return restrictions.map((r: Json) => {
    const days = (Array.isArray(r.days) ? r.days : []) as number[];
    const contiguous = days.length > 1 && days.every((d, i) => i === 0 || d === days[i - 1]! + 1);
    const dayStr = contiguous ? `${days[0]}-${days[days.length - 1]}` : days.join(",");
    const from = (r.time_from ?? {}) as Json;
    const to = (r.time_to ?? {}) as Json;
    return `${dayStr} ${pad(from.hours)}:${pad(from.minutes)}-${pad(to.hours)}:${pad(to.minutes)}`;
  });
}

/** Distance in km between two coordinates (haversine). */
function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

/** Compact view of a pickup point: the fields needed to pick one. */
function compactPoint(p: Json, near?: { latitude: number; longitude: number }): Json {
  const pos = (p.position ?? {}) as { latitude?: number; longitude?: number };
  const addr = (p.address ?? {}) as Json;
  return strip({
    id: p.id,
    name: p.name,
    type: p.type,
    address: addr.full_address,
    latitude: pos.latitude,
    longitude: pos.longitude,
    distance_km:
      near && typeof pos.latitude === "number" && typeof pos.longitude === "number"
        ? Math.round(distanceKm(near.latitude, near.longitude, pos.latitude, pos.longitude) * 100) / 100
        : undefined,
    schedule: formatSchedule(p.schedule),
    payment_methods: p.payment_methods,
    available_for_dropoff: p.available_for_dropoff,
    is_yandex_branded: p.is_yandex_branded,
    pickup_services: p.pickup_services,
    instruction: p.instruction,
    deactivation_date: p.deactivation_date && p.deactivation_date !== "null" ? p.deactivation_date : undefined,
  });
}

/** "1400.96 RUB" -> 1400.96, for sorting. */
function amount(v: unknown): number {
  const n = Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

function requireStation(id: string | undefined, deps: ToolDeps): string {
  const station = id ?? deps.defaultStationId;
  if (!station) {
    throw new Error(
      "No source station: pass source_station_id (your warehouse or drop-off point id) or set YANDEX_DELIVERY_STATION_ID",
    );
  }
  return station;
}

export function registerTools(server: McpServer, deps: ToolDeps): void {
  const { client } = deps;

  // ---- Locations and pickup points ----

  server.registerTool(
    "yd_detect_location",
    {
      title: "Detect Yandex Delivery location",
      description: "Turn a city name or address fragment into Yandex geo_id variants. Use geo_id to search pickup points.",
      inputSchema: {
        location: z.string().min(1).describe("City or address, e.g. 'Казань' or 'Москва, Тверская 1'"),
      },
      annotations: READ,
    },
    ({ location }) => run(() => client.request("/location/detect", { method: "POST", body: { location } })),
  );

  server.registerTool(
    "yd_find_pickup_points",
    {
      title: "Find Yandex Delivery pickup points",
      description:
        "Find pickup points (ПВЗ), parcel lockers (terminal) and drop-off warehouses by city geo_id, by ids, or near coordinates. " +
        "The `id` of a point is what yd_calculate_price / yd_get_offers take as destination (or source, for drop-off points). " +
        "Returns a compact list unless `full` is set; with `near`, sorted by distance.",
      inputSchema: {
        geo_id: z.number().int().min(0).optional().describe("City geo_id from yd_detect_location"),
        pickup_point_ids: z.array(z.string()).optional(),
        near: z
          .object({
            latitude: z.number(),
            longitude: z.number(),
            radius_km: z.number().positive().max(50).default(2),
          })
          .optional()
          .describe("Search a square around a point"),
        type: z.enum(["pickup_point", "terminal", "warehouse"]).optional().describe("terminal = parcel locker"),
        payment_method: s.paymentMethod.optional().describe("Point must support this payment method"),
        available_for_dropoff: z.boolean().optional().describe("Point accepts parcels from senders"),
        is_yandex_branded: z.boolean().optional(),
        limit: z.number().int().min(1).max(500).default(30).describe("Max points to return"),
        full: z.boolean().default(false).describe("Return the raw API objects instead of the compact view"),
      },
      annotations: READ,
    },
    ({ near, limit, full, ...filters }) =>
      run(async () => {
        if (filters.geo_id === undefined && !filters.pickup_point_ids?.length && !near) {
          // An empty filter returns every point in the country.
          throw new Error("Pass geo_id, pickup_point_ids or near");
        }
        const body: Json = strip({ ...filters });
        if (near) {
          const dLat = near.radius_km / 111;
          const dLon = near.radius_km / (111 * Math.max(Math.cos((near.latitude * Math.PI) / 180), 0.01));
          body.latitude = { from: near.latitude - dLat, to: near.latitude + dLat };
          body.longitude = { from: near.longitude - dLon, to: near.longitude + dLon };
        }
        const res = await client.request<Json>("/pickup-points/list", { method: "POST", body });
        const points = (Array.isArray(res?.points) ? res.points : []) as Json[];
        const total = points.length;
        if (full) return { total, points: points.slice(0, limit) };
        let compact = points.map((p) => compactPoint(p, near));
        if (near) compact = compact.sort((a, b) => Number(a.distance_km ?? Infinity) - Number(b.distance_km ?? Infinity));
        return { total, returned: Math.min(total, limit), points: compact.slice(0, limit) };
      }),
  );

  // ---- Pricing and offers ----

  server.registerTool(
    "yd_calculate_price",
    {
      title: "Calculate Yandex Delivery price",
      description:
        "Estimate delivery cost and days from a source station to a pickup point or a door address. Quick quote; " +
        "use yd_get_offers for bookable options with dates.",
      inputSchema: {
        source_station_id: z.string().optional().describe("Your warehouse or drop-off point id; defaults to YANDEX_DELIVERY_STATION_ID"),
        pickup_point_id: z.string().optional().describe("Destination pickup point id (self_pickup)"),
        address: z.string().optional().describe("Destination door address: city, street, house (time_interval)"),
        tariff: s.tariff.optional().describe("Defaults to self_pickup with pickup_point_id, time_interval with address"),
        total_weight: z.number().int().positive().describe("Total weight, grams"),
        total_assessed_price: z.number().int().min(0).optional().describe("Declared value, kopecks"),
        client_price: z.number().int().min(0).optional().describe("Amount to collect from the recipient, kopecks"),
        payment_method: s.paymentMethod.optional(),
        places: z.array(s.placeDims).optional().describe("Boxes with dimensions"),
        is_oversized: z.boolean().optional().describe("Oversized cargo (КГТ)"),
      },
      annotations: READ,
    },
    ({ source_station_id, pickup_point_id, address, tariff, places, is_oversized, ...rest }) =>
      run(async () => {
        if (!pickup_point_id === !address) throw new Error("Pass exactly one of pickup_point_id or address");
        const body = strip({
          source: { platform_station_id: requireStation(source_station_id, deps) },
          destination: pickup_point_id ? { platform_station_id: pickup_point_id } : { address },
          tariff: tariff ?? (pickup_point_id ? "self_pickup" : "time_interval"),
          ...rest,
          places: places?.map((physical_dims) => ({ physical_dims })),
        });
        return client.request("/pricing-calculator", {
          method: "POST",
          query: { is_oversized },
          body,
        });
      }),
  );

  server.registerTool(
    "yd_get_offers",
    {
      title: "Get Yandex Delivery offers",
      description:
        "Get bookable delivery options (offers) for a full shipment: price, delivery and pickup windows. Sorted by total price, then earliest delivery. " +
        "Offers are temporary quotes that expire (expires_at); nothing is booked until yd_confirm_offer. " +
        "Destination is a pickup point id (self_pickup) or a door address (time_interval).",
      inputSchema: {
        operator_request_id: z.string().min(1).describe("Your own order number; must be unique per shipment"),
        comment: z.string().optional(),
        source_station_id: z.string().optional().describe("Your warehouse or drop-off point id; defaults to YANDEX_DELIVERY_STATION_ID"),
        source_interval: s.interval.optional().describe("When the parcel is ready / handed over"),
        pickup_point_id: z.string().optional().describe("Destination pickup point id"),
        address: s.address.optional().describe("Destination door address (latitude/longitude recommended)"),
        delivery_interval: s.interval.optional().describe("Desired delivery window"),
        recipient: s.recipient,
        items: z.array(s.item).min(1),
        places: z.array(s.place).min(1).describe("Boxes"),
        payment_method: s.paymentMethod.default("already_paid"),
        delivery_cost: z.number().int().min(0).optional().describe("Delivery fee to collect from the recipient, kopecks (postpay / card_on_receipt only)"),
        particular_items_refuse: z.boolean().optional().describe("Recipient may refuse some items"),
        forbid_unboxing: z.boolean().optional(),
        merchant_id: z.string().optional(),
      },
      annotations: READ,
    },
    (args) =>
      run(async () => {
        if (!args.pickup_point_id === !args.address) throw new Error("Pass exactly one of pickup_point_id or address");
        // The API requires items[].place_barcode, so every place needs a barcode: generate missing ones.
        const places = args.places.map((p, i) => ({ ...p, barcode: p.barcode ?? `${args.operator_request_id}-${i + 1}` }));
        const firstBarcode = places[0]!.barcode;
        const body = strip({
          info: strip({ operator_request_id: args.operator_request_id, comment: args.comment, merchant_id: args.merchant_id }),
          source: strip({
            platform_station: { platform_id: requireStation(args.source_station_id, deps) },
            interval_utc: args.source_interval,
          }),
          destination: args.pickup_point_id
            ? strip({ type: "platform_station", platform_station: { platform_id: args.pickup_point_id }, interval_utc: args.delivery_interval })
            : strip({
                type: "custom_location",
                custom_location: strip({
                  latitude: args.address!.latitude,
                  longitude: args.address!.longitude,
                  details: strip({
                    full_address: args.address!.full_address,
                    geoId: args.address!.geo_id,
                    room: args.address!.room,
                    porch: args.address!.porch,
                    floor: args.address!.floor,
                    intercom: args.address!.intercom,
                    postal_code: args.address!.postal_code,
                    comment: args.address!.comment,
                  }),
                }),
                interval_utc: args.delivery_interval,
              }),
          items: args.items.map((it) =>
            strip({
              article: it.article,
              name: it.name,
              count: it.count,
              place_barcode: it.place_barcode ?? firstBarcode,
              marking_code: it.marking_code,
              cargo_types: it.cargo_types,
              fitting: it.fitting,
              billing_details: strip({
                unit_price: it.unit_price,
                assessed_unit_price: it.assessed_unit_price,
                nds: it.nds,
                inn: it.inn,
              }),
            }),
          ),
          places: places.map(({ barcode, ...physical_dims }) => ({ barcode, physical_dims })),
          billing_info: strip({ payment_method: args.payment_method, delivery_cost: args.delivery_cost }),
          recipient_info: args.recipient,
          last_mile_policy: args.pickup_point_id ? "self_pickup" : "time_interval",
          particular_items_refuse: args.particular_items_refuse,
          forbid_unboxing: args.forbid_unboxing,
        });
        const res = await client.request<Json>("/offers/create", { method: "POST", query: { send_unix: false }, body });
        const offers = ((Array.isArray(res?.offers) ? res.offers : []) as Json[])
          .map((o) => {
            const d = (o.offer_details ?? {}) as Json;
            return strip({
              offer_id: o.offer_id,
              expires_at: o.expires_at,
              pricing_total: d.pricing_total,
              pricing: d.pricing,
              commission: d.pricing_commission_on_delivery_payment_amount,
              delivery_interval: d.delivery_interval,
              pickup_interval: d.pickup_interval,
            });
          })
          .sort(
            (a, b) =>
              amount(a.pricing_total) - amount(b.pricing_total) ||
              String((a.delivery_interval as Json | undefined)?.min ?? "").localeCompare(
                String((b.delivery_interval as Json | undefined)?.min ?? ""),
              ),
          );
        return { count: offers.length, offers };
      }),
  );

  // ---- Requests (read) ----

  server.registerTool(
    "yd_get_request",
    {
      title: "Get Yandex Delivery request / track parcel",
      description:
        "Get a delivery request (order) with its current status and status history, by Yandex request_id or your own order number. " +
        "Includes the public tracking link (sharing_url) and the pickup code for self-pickup when available.",
      inputSchema: {
        ...s.requestRef,
        history: z.boolean().default(true).describe("Also fetch the status history"),
        full: z.boolean().default(false).describe("Also return the raw request (items, places, billing)"),
      },
      annotations: READ,
    },
    ({ request_id, request_code, history, full }) =>
      run(async () => {
        if (!request_id && !request_code) throw new Error("Pass request_id or request_code");
        const info = await client.request<Json>("/request/info", { query: { request_id, request_code } });
        const id = (info?.request_id as string | undefined) ?? request_id;
        const req = (info?.request ?? {}) as Json;
        const summary = strip({
          request_id: id,
          operator_request_id: (req.info as Json | undefined)?.operator_request_id,
          state: info?.state,
          last_mile_policy: req.last_mile_policy,
          destination: req.destination,
          recipient: req.recipient_info,
          sharing_url: info?.sharing_url,
          self_pickup_node_code: info?.self_pickup_node_code,
          courier_order_id: info?.courier_order_id,
          available_actions: req.available_actions,
        });
        let state_history: unknown;
        if (history && id) {
          const h = await client.request<Json>("/request/history", { query: { request_id: id } });
          state_history = h?.state_history;
        }
        return strip({ summary, state_history, request: full ? info : undefined });
      }),
  );

  if (deps.readOnly) return;

  // ---- Requests (write) ----

  server.registerTool(
    "yd_confirm_offer",
    {
      title: "Book Yandex Delivery offer",
      description:
        "Book an offer from yd_get_offers, creating a real delivery request on the account (billed in production). " +
        "Returns the request_id; follow up with yd_get_request.",
      inputSchema: {
        offer_id: z.string().min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ offer_id }) => run(() => client.request("/offers/confirm", { method: "POST", body: { offer_id } })),
  );

  server.registerTool(
    "yd_cancel_request",
    {
      title: "Cancel Yandex Delivery request",
      description:
        "Cancel a delivery request. Courier (door) requests can only be cancelled before DELIVERY_TRANSPORTATION_RECIPIENT. " +
        "Status CREATED means the cancellation started, SUCCESS that it finished. Cannot be undone.",
      inputSchema: {
        request_id: z.string().min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ request_id }) => run(() => client.request("/request/cancel", { method: "POST", body: { request_id } })),
  );

  server.registerTool(
    "yd_download_labels",
    {
      title: "Download Yandex Delivery labels",
      description:
        "Generate shipping labels (PDF) for one or more requests. The PDF is returned in the result as an embedded resource" +
        (deps.downloadDir ? ` and also saved to ${deps.downloadDir}.` : "."),
      inputSchema: {
        request_ids: z.array(z.string().min(1)).min(1).max(100),
        label_size_mm: z.enum(["210x297", "100x150", "75x120", "58x60", "58x40"]).default("100x150"),
        generate_type: z.enum(["one", "many"]).optional().describe("A4 only: one label per page, or as many as fit"),
        language: z.string().optional().describe("Label language, default ru"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    (args) =>
      run(async () => {
        const { data, contentType } = await client.download("/request/generate-labels", { method: "POST", body: strip(args) });
        if (contentType && !/pdf|octet-stream/i.test(contentType)) {
          throw new Error(`Expected a PDF, got ${contentType}: ${data.toString("utf8").slice(0, 300)}`);
        }
        const ids = args.request_ids.join("_").replace(/[^\w.-]/g, "").slice(0, 80);
        const name = `yandex-delivery-labels-${ids}.pdf`;
        let file: string | undefined;
        if (deps.downloadDir) {
          await mkdir(deps.downloadDir, { recursive: true });
          file = join(deps.downloadDir, name);
          await writeFile(file, data);
        }
        const result: CallToolResult = {
          content: [
            { type: "text", text: JSON.stringify(strip({ name, file, bytes: data.length }), null, 2) },
            {
              type: "resource",
              resource: { uri: `yandex-delivery://labels/${name}`, mimeType: "application/pdf", blob: data.toString("base64") },
            },
          ],
        };
        return result;
      }),
  );
}
