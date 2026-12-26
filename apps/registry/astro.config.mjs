import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  output: "static",
  site: "https://marketplace.alineo.tech",
  integrations: [sitemap()],
  vite: {
    plugins: [tailwindcss()],
    // Emit every script and asset as a file. public/_headers sets a CSP without
    // 'unsafe-inline', which would block an inlined script.
    build: { assetsInlineLimit: 0 },
  },
});
