import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { YandexDeliveryClient } from "./client.ts";
import type { Config } from "./config.ts";
import { registerTools } from "./tools.ts";

export const VERSION = "0.1.0";

export function createServer(config: Config, fetchFn: typeof fetch = fetch): McpServer {
  const server = new McpServer(
    { name: "yandex-delivery", version: VERSION },
    {
      instructions:
        "Yandex Delivery (Яндекс Доставка) 'other day' API: parcels from your warehouse or a drop-off point to a pickup point (ПВЗ/постамат) or a door. " +
        "Weights are in grams, dimensions in cm, money inputs in kopecks (100 = 1 RUB); prices in responses are strings like '192.15 RUB'. " +
        "Flow: yd_detect_location (city -> geo_id) -> yd_find_pickup_points (destination point id) -> yd_calculate_price or yd_get_offers -> yd_confirm_offer. " +
        "Confirming offers and cancelling requests act on the real account: confirm details with the user first.",
    },
  );
  const client = new YandexDeliveryClient(config, fetchFn);
  registerTools(server, {
    client,
    readOnly: config.readOnly,
    downloadDir: config.downloadDir,
    defaultStationId: config.defaultStationId,
  });
  return server;
}
