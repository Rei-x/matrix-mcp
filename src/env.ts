import type { AuthEnv } from "@/kit/auth";

export interface AppEnv {
  Bindings: AuthEnv & {
    MATRIX_ACCESS_TOKEN: string;
    MATRIX_BASE_URL: string;
    /** Older name for AUTH_MODE=none on localhost. Ignored when a token is set. */
    MCP_DEV_MODE?: string;
    /** Name shown on the pages people see in the browser. */
    SERVER_NAME?: string;
    /** Hue of the theme, 0-360. */
    UI_HUE?: string;
    /** Language of the built-in pages: "en" or "pl". */
    UI_LANG?: string;
    [key: string]: string | undefined;
  };
}
