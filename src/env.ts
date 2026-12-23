export interface AppEnv {
  Bindings: {
    MATRIX_ACCESS_TOKEN: string;
    MATRIX_BASE_URL: string;
    /** Backend credential accepted only through Authorization: Bearer. */
    MCP_AUTH_TOKEN?: string;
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
