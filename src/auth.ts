import { localhostAllowedHostnames } from "@modelcontextprotocol/server";

import type { AppEnv } from "@/env";
import { AuthConfigError, authFromEnv } from "@/kit/auth";
import type { Auth, AuthEnv } from "@/kit/auth";
import type { AuthResult } from "@/kit/auth/types";

type Env = AppEnv["Bindings"];

const NAME = "Matrix MCP";
const known = new WeakMap<AuthEnv, Auth>();

/** The same settings give the same sign-in, so it is built once. */
export const authFor = (env: AuthEnv): Auth => {
  const auth = known.get(env) ?? authFromEnv(env, NAME);
  known.set(env, auth);
  return auth;
};

/** MCP_DEV_MODE=true lets localhost in, but only when no token is set. */
export const allowsLocalDev = (
  env: Pick<Env, "MCP_AUTH_TOKEN" | "MCP_DEV_MODE">
): boolean => env.MCP_DEV_MODE === "true" && (env.MCP_AUTH_TOKEN ?? "") === "";

const isLocalDev = (request: Request, env: Env): boolean =>
  allowsLocalDev(env) &&
  localhostAllowedHostnames().includes(new URL(request.url).hostname);

/** Says who is calling. Wrong settings keep everyone out. */
export const check = async (
  request: Request,
  env: Env
): Promise<AuthResult> => {
  if (isLocalDev(request, env)) {
    return {
      caller: { clientId: "anonymous", scopes: [], token: "" },
      ok: true,
    };
  }
  try {
    return await authFor(env).check(request);
  } catch (error) {
    if (!(error instanceof AuthConfigError)) {
      throw error;
    }
    console.error(error.message);
    return {
      ok: false,
      refusal: Response.json({ error: "unauthorized" }, { status: 401 }),
    };
  }
};
