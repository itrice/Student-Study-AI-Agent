declare global {
  namespace App {}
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
