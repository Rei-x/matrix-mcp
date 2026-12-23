import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { cors } from "hono/cors";

import { authFor, check } from "@/auth";
import type { AppEnv } from "@/env";
import { brandFromEnv, createPages, wantsHtml } from "@/kit/ui";
import type { Brand } from "@/kit/ui";
import type { MatrixToolClient } from "@/matrix/client";
import { buildServer } from "@/mcp/server";

const FAVICON_ICO_PATH = path.join(
  import.meta.dirname,
  "..",
  "public",
  "favicon.ico"
);

const BRAND: Brand = { icon: "messages", name: "Matrix MCP" };

export const createApp = (client: MatrixToolClient) => {
  const app = new Hono<AppEnv>();

  app.get("/health", (c): Response => {
    try {
      client.whoAmI();
      return c.text("ok", 200);
    } catch {
      return c.text("matrix unavailable", 503);
    }
  });

  app.get("/favicon.ico", async (c): Promise<Response> => {
    try {
      const body = await readFile(FAVICON_ICO_PATH);
      return new Response(body, {
        headers: {
          "Cache-Control": "public, max-age=86400",
          "Content-Type": "image/x-icon",
        },
      });
    } catch {
      return c.notFound();
    }
  });

  app.use(
    "/*",
    cors({
      allowHeaders: [
        "Authorization",
        "Content-Type",
        "mcp-method",
        "mcp-name",
        "mcp-protocol-version",
      ],
      allowMethods: ["GET", "POST", "OPTIONS"],
      exposeHeaders: ["WWW-Authenticate"],
      origin: (origin) => origin,
    })
  );

  // Clients on MCP 2026-07-28.
  const current = createMcpHandler(() => buildServer(client), {
    legacy: "reject",
  });

  // Clients on MCP 2025-11-25 and older. A server can only be connected to one
  // transport at a time, so each request gets its own. That is cheap, because
  // the Matrix client is already synced.
  const older = async (
    request: Request,
    authInfo: AuthInfo
  ): Promise<Response> => {
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    await buildServer(client).connect(transport);
    return transport.handleRequest(request, { authInfo });
  };

  app.all("/mcp", async (c): Promise<Response> => {
    const request = c.req.raw;
    const result = await check(request, c.env);
    if (!result.ok) {
      return result.refusal;
    }
    return (await isLegacyRequest(request))
      ? older(request, result.caller)
      : current.fetch(request, { authInfo: result.caller });
  });

  app.get("/.well-known/*", async (c, next) => {
    const response = await authFor(c.env).routes?.(c.req.raw);
    return response ?? next();
  });

  app.notFound((c) =>
    wantsHtml(c.req.raw)
      ? c.html(createPages(brandFromEnv(c.env, BRAND)).notFound(), 404)
      : c.text("404 Not Found", 404)
  );

  return app;
};
