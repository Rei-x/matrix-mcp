import { checkLive } from "@/kit/auth/live-check";

const ME = "@me:example.com";

/** An empty Matrix account, just enough for the first sync. */
const ANSWERS: Record<string, unknown> = {
  "/account/whoami": { device_id: "smoke", user_id: ME },
  "/pushrules/": { global: {} },
  "/sync": { next_batch: "1" },
  "/versions": { versions: ["v1.11"] },
};

const matrix = Bun.serve({
  fetch: async (request) => {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname.endsWith("/sync") && searchParams.has("since")) {
      await Bun.sleep(1000);
    }
    const path = Object.keys(ANSWERS).find((end) => pathname.endsWith(end));
    if (path !== undefined) {
      return Response.json(ANSWERS[path]);
    }
    return pathname.endsWith("/filter")
      ? Response.json({ filter_id: "1" })
      : Response.json({ errcode: "M_NOT_FOUND" }, { status: 404 });
  },
  hostname: "127.0.0.1",
  port: 0,
});

const isRight = await checkLive(["bun", "dist/server.js"], {
  MATRIX_ACCESS_TOKEN: "unused",
  MATRIX_BASE_URL: `http://127.0.0.1:${matrix.port}`,
});
process.exit(isRight ? 0 : 1);
