import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter({
        fallback: "200.html"
      })
    })
  ],
  server: {
    proxy: {
      "/api": {
        target:
          process.env.VITE_API_PROXY_TARGET || "http://127.0.0.1:3000",
        changeOrigin: true
      }
    }
  }
});
