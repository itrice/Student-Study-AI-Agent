declare global {
  namespace App {}
  interface ImportMetaEnv {
    readonly VITE_API_BASE_URL?: string;
    readonly VITE_API_PROXY_TARGET?: string;
    readonly VITE_LEGACY_APP_URL?: string;
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
}

declare module "$app/env" {
  export const browser: boolean;
  export const dev: boolean;
}

declare module "$app/state" {
  export const page: {
    url: URL;
  };
}

export {};
