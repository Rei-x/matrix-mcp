import { serve } from "@hono/node-server";

import { createApp } from "./app";
import { allowsLocalDev, authFor } from "./auth";
import type { AppEnv } from "./env";
import { AuthConfigError } from "./kit/auth";
import { MatrixClient } from "./matrix/client";

const getNodeBindings = (): AppEnv["Bindings"] => {
  const { MATRIX_ACCESS_TOKEN = "", MATRIX_BASE_URL = "" } = process.env;
  return { ...process.env, MATRIX_ACCESS_TOKEN, MATRIX_BASE_URL };
};

/** Runs before the Matrix sync, so a wrong setting shows up at once. */
const requireConfig = (bindings: AppEnv["Bindings"]) => {
  const missing = ["MATRIX_BASE_URL", "MATRIX_ACCESS_TOKEN"].filter(
    (name) => (bindings[name] ?? "") === ""
  );
  if (missing.length > 0) {
    console.error(
      `Missing required environment variable(s): ${missing.join(", ")}`
    );
    process.exit(1);
  }
  if (allowsLocalDev(bindings)) {
    return;
  }
  try {
    authFor(bindings);
  } catch (error) {
    if (!(error instanceof AuthConfigError)) {
      throw error;
    }
    console.error(error.message);
    process.exit(1);
  }
};

const main = async (): Promise<void> => {
  const bindings = getNodeBindings();
  requireConfig(bindings);

  console.log("Starting Matrix client and waiting for initial sync...");
  const matrixClient = new MatrixClient(
    bindings.MATRIX_BASE_URL,
    bindings.MATRIX_ACCESS_TOKEN
  );
  await matrixClient.start();
  const me = matrixClient.whoAmI();
  console.log(
    `Matrix sync ready for ${me.user_id} (${matrixClient.listJoinedRooms().length} joined rooms)`
  );

  const app = createApp(matrixClient);
  const port = Number(process.env.PORT) || 3000;
  console.log(`MCP server listening on :${port}`);

  const server = serve({
    fetch: (req): Response | Promise<Response> => app.fetch(req, bindings),
    // Keep the real Request and Response classes.
    overrideGlobalObjects: false,
    port,
  });

  const shutdown = (): void => {
    console.log("Shutting down...");
    matrixClient.stop();
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
};

try {
  await main();
} catch (error: unknown) {
  console.error("Failed to start MCP server:", error);
  process.exit(1);
}
