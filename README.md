# Matrix MCP

Stateless MCP HTTP server backed by a synced Matrix client. Start with
`bun install` and `bun run start`. Configure `MATRIX_BASE_URL`,
`MATRIX_ACCESS_TOKEN`, and `MCP_AUTH_TOKEN` in the environment.

The server starts only with a sign-in method set and keeps everyone out when the
settings are wrong. Secret-in-URL routes and `/` are removed.
`/health` exposes only health status.

## Run it yourself

You need Docker and an access token for a Matrix account. Nothing else has to be installed.

```bash
cp .env.example .env   # fill in the required values
docker compose up --build
```

Set `MATRIX_BASE_URL`, `MATRIX_ACCESS_TOKEN` and a long random `MCP_AUTH_TOKEN`,
for example from `openssl rand -hex 32`.
The first start waits for the Matrix sync, which takes minutes on large accounts.
`http://localhost:3000/health` answers `ok` when the server is up. Then connect
your client to `http://localhost:3000/mcp` with that token as the bearer token.
Before you expose the server to the internet, put it behind HTTPS.

## Signing in

`AUTH_MODE` picks who may enter:

- `token` (default): one fixed `MCP_AUTH_TOKEN`, for yourself or a gateway.
- `oauth`: accounts from an OAuth or OpenID Connect server you already have. Set
  `OAUTH_ISSUER`, `PUBLIC_URL` and `OAUTH_ALLOWED`. Tokens must be JWT issued for
  `PUBLIC_URL/mcp`.
- `none`: nobody signs in; answers only on localhost and `ALLOWED_HOSTS`.

Everyone who enters uses the same Matrix account, the one behind
`MATRIX_ACCESS_TOKEN`. For your own way of signing in, change `check` in `src/auth.ts`.
Apps that need OAuth but have no OAuth server can use the optional `login`
container from [mcp-template](https://github.com/Rei-x/mcp-template).

## Fork it

`SERVER_NAME`, `UI_LANG` and `UI_HUE` change the pages people see in the browser.
Those pages live in `src/kit`, a copy of the same folder in
[mcp-template](https://github.com/Rei-x/mcp-template). The `Sync kit` workflow
opens a pull request when it changes there; delete
`.github/workflows/sync-kit.yml` if you want to maintain your own version.

## Development

For local development, set `AUTH_MODE=none`. The older `MCP_DEV_MODE=true` still
works on localhost when `MCP_AUTH_TOKEN` is not set.

- `bun run check`: formatting, lint, and type checks.
- `bunx vitest run src/test/auth.test.ts src/test/catalog.test.ts`: offline tests, no Matrix network calls.
- `bun run smoke`: starts the built server against a stand-in Matrix server and
  checks who gets in.
- `bun run test`: integration tests against the configured homeserver; creates
  private test rooms, posts test messages, and performs cleanup.

Tool definitions live in `src/tools`; `src/mcp/server.ts` owns MCP dispatch.
