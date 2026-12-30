# yandex-delivery-mcp

Local (stdio) [MCP](https://modelcontextprotocol.io) server for the [Yandex Delivery](https://dostavka.yandex.ru) "other day" API (доставка в другой день: parcels to pickup points, parcel lockers and doors across Russia), for Claude Desktop and other MCP clients.

It runs on your machine and talks to `b2b-authproxy.taxi.yandex.net` with your own API token. Shipping labels come back inside the tool result as embedded PDF resources; writing them to disk is opt-in.

## Tools

| Tool | What it does | Writes |
| --- | --- | --- |
| `yd_detect_location` | City or address → `geo_id` | |
| `yd_find_pickup_points` | Pickup points, parcel lockers and drop-off points by `geo_id`, ids, or near coordinates; compact output, sorted by distance with `near` | |
| `yd_calculate_price` | Quick price and delivery-days estimate to a pickup point or address | |
| `yd_get_offers` | Bookable delivery options for a full shipment (price, delivery and pickup windows), sorted by price. Offers are temporary quotes; nothing is booked | |
| `yd_get_request` | Request details, current status, status history, tracking link and pickup code, by request id or your own order number | |
| `yd_confirm_offer` | Book an offer, creating a delivery request | yes |
| `yd_cancel_request` | Cancel a request | yes, destructive |
| `yd_download_labels` | Generate a labels PDF; returned inline in the tool result, optionally also saved to `YANDEX_DELIVERY_DOWNLOAD_DIR` | yes |

Write tools carry MCP annotations (`readOnlyHint: false`, `destructiveHint` on cancel), so Claude Desktop asks before running them. Set `YANDEX_DELIVERY_READ_ONLY=true` to not register them at all.

Units follow the API: weight in grams, dimensions in centimetres, money inputs in kopecks (100 = 1 RUB). Prices in responses are strings such as `"192.15 RUB"`.

## Credentials

- **Token**: needs a Yandex Delivery business account with a contract. In the business cabinet, open the profile / integration section and press "Получить токен". It is an OAuth bearer token that does not expire.
- **Station id** (`platform_station_id`): the id of your warehouse or the drop-off point you hand parcels over at. Your Yandex Delivery manager issues it. Set it once as `YANDEX_DELIVERY_STATION_ID`, or pass `source_station_id` per call.

The test environment (`YANDEX_DELIVERY_ENV=test`, `b2b.taxi.tst.yandex.net`) works without a contract: Yandex publishes a test token and a test warehouse on the [API overview page](https://yandex.ru/support/delivery-profile/ru/api/other-day/). Copy the token from there into `YANDEX_DELIVERY_TOKEN` (it isn't stored in this repo); in `test` the station defaults to the published test warehouse `fbed3aa1-2cc6-4370-ab4d-59c5cc9bb924`.

The test environment answers `pickup-points/list` with HTTP 500 for any filter (checked 2026-12-08), so `yd_find_pickup_points` only works in production. Door delivery (`address`) works end to end in test.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `YANDEX_DELIVERY_TOKEN` | required | API token (the published test token in `test`) |
| `YANDEX_DELIVERY_ENV` | `prod` | `prod` (`b2b-authproxy.taxi.yandex.net`) or `test` (`b2b.taxi.tst.yandex.net`) |
| `YANDEX_DELIVERY_STATION_ID` | test station in `test` | Default source station |
| `YANDEX_DELIVERY_BASE_URL` | | Override the API host entirely |
| `YANDEX_DELIVERY_READ_ONLY` | `false` | `true` registers only lookup/price/track tools |
| `YANDEX_DELIVERY_DOWNLOAD_DIR` | unset | If set, `yd_download_labels` also writes PDFs here. Unset: PDFs only come back inline |

## Install

Requires Node.js 22.18 or newer.

```sh
git clone https://github.com/igor-sirotin/yandex-delivery-mcp.git ~/src/yandex-delivery-mcp
cd ~/src/yandex-delivery-mcp
npm ci            # also builds dist/ via the prepare script
```

## Claude Desktop

Settings → Developer → Edit Config opens `claude_desktop_config.json`
(macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows: `%APPDATA%\Claude\claude_desktop_config.json`). Add:

```json
{
  "mcpServers": {
    "yandex-delivery": {
      "command": "node",
      "args": ["/Users/you/src/yandex-delivery-mcp/dist/index.js"],
      "env": {
        "YANDEX_DELIVERY_TOKEN": "your-token",
        "YANDEX_DELIVERY_STATION_ID": "your-station-id",
        "YANDEX_DELIVERY_ENV": "prod"
      }
    }
  }
}
```

Use an absolute path, and the absolute path to `node` if Claude Desktop can't find it (`which node`; common with nvm/fnm). Restart Claude Desktop. Logs are in `~/Library/Logs/Claude/mcp-server-yandex-delivery.log` on macOS.

Requests contain names, phone numbers and addresses of recipients. They go to Yandex and, as tool input and output, to the AI client you connect and its model provider. The server itself keeps nothing, apart from PDFs in `YANDEX_DELIVERY_DOWNLOAD_DIR` if you set it.

The config file holds the token in plain text. It stays on your machine; don't commit it anywhere.

Try: "Find Yandex pickup points near Красная площадь and price a 1.5 kg box 20×15×10 cm to the nearest one" or "What's the status of my Yandex Delivery order order-42?"

## Development

```sh
npm run typecheck
npm test          # node:test against an in-process fake of the API, no network
npm run build
npm run inspect   # MCP Inspector against dist/ (set the env vars first)
```

Sources: `src/client.ts` (bearer-token JSON client), `src/tools.ts` (tool definitions), `src/schemas.ts` (zod input schemas), `src/config.ts` (env vars), `src/index.ts` (stdio entry point).

API reference: [yandex.ru/support/delivery-profile/ru/api/other-day/ref](https://yandex.ru/support/delivery-profile/ru/api/other-day/ref/).

## License

[Apache License 2.0](LICENSE).

Not affiliated with, endorsed by or connected to Yandex. The name is used only to say which API this works with.
