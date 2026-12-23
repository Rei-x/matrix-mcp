# Matrix MCP

Stateless MCP HTTP server backed by a synced Matrix client. Start with
`bun install` and `bun run start`. Configure `MATRIX_BASE_URL`,
`MATRIX_ACCESS_TOKEN`, and `MCP_AUTH_TOKEN` in the environment.

The `/mcp` backend requires `Authorization: Bearer <MCP_AUTH_TOKEN>` and fails
closed when the secret is missing. Secret-in-URL routes and `/` are removed.
`/health` exposes only health status.

Interactive clients connect through a separate OAuth gateway. This backend
has no knowledge of the identity provider or other MCP services.

## Run it yourself

You need Docker and an access token for a Matrix account. Nothing else has to be installed.

```bash
cp .env.example .env   # fill in the required values
docker compose up --build
```

Use a long random `MCP_AUTH_TOKEN`, for example from `openssl rand -hex 32`.
The first start waits for the Matrix sync, which takes minutes on large accounts.
`http://localhost:3000/health` answers `ok` when the server is up. Then connect
your client to `http://localhost:3000/mcp` with that token as the bearer token.
Before you expose the server to the internet, put it behind HTTPS.

## Fork it

`SERVER_NAME`, `UI_LANG` and `UI_HUE` change the pages people see in the browser.
Those pages live in `src/kit`, a copy of the same folder in
[mcp-template](https://github.com/Rei-x/mcp-template). The `Sync kit` workflow
opens a pull request when it changes there; delete
`.github/workflows/sync-kit.yml` if you want to maintain your own version.

## Development

For local development, `MCP_DEV_MODE=true` permits anonymous requests only
on localhost/loopback hostnames. Do not enable it in production.

- `bun run check`: formatting, lint, and type checks.
- `bunx vitest run src/test/auth.test.ts src/test/catalog.test.ts`: offline tests, no Matrix network calls.
- `bun run test`: integration tests against the configured homeserver; creates
  private test rooms, posts test messages, and performs cleanup.

Tool definitions live in `src/tools`; `src/mcp/server.ts` owns MCP dispatch.
