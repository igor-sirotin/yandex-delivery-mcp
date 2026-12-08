# yandex-delivery-mcp

Local stdio MCP server for the Yandex Delivery "other day" platform API (`/api/b2b/platform/*`; TypeScript, `@modelcontextprotocol/sdk`, zod). Used from Claude Desktop. Public repo.

- `npm ci`, `npm run typecheck`, `npm test`, `npm run build`. CI runs all of them on PRs.
- Tests run TypeScript directly with Node's type stripping (`node --test`), against `test/fake-yandex.ts`; never hit the real API in tests.
- Relative imports use `.ts` extensions; `tsc` rewrites them to `.js` in `dist/`. Only erasable TS syntax (no enums, no parameter properties).
- stdout is the MCP channel: log to stderr only.
- Credentials come from env vars only. Never commit tokens, not even the public test token from the Yandex docs (GitHub push protection blocks it); the public test station id is fine.
- Tools that change state on the account must set `readOnlyHint: false` (and `destructiveHint` where applicable) and must not register when `YANDEX_DELIVERY_READ_ONLY` is set.
- Units follow the API: grams, centimetres, money inputs in kopecks; prices in responses are strings like `"192.15 RUB"`.
- API docs: https://yandex.ru/support/delivery-profile/ru/api/other-day/ref/
- Changes go through PRs against `main`.
