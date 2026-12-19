import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { mkdirSync, renameSync } from "node:fs";
import { resolve } from "node:path";

// The build goes to ../public, which Vercel's CDN serves directly (scripts,
// styles, photos, video, audio, data). The page itself, index.html, is moved
// to ../site, where Flask (server.py) serves it so it keeps the visitor
// counter, the "always check for a newer version" header and proper 404s.
// On your computer and on Render, Flask serves both folders.
// During development, /api and /auth calls are passed on to the Python server on port 5000.
const OUT = resolve(__dirname, "../public");
const PAGE_DIR = resolve(__dirname, "../site");

function pageToSite(): Plugin {
  return {
    name: "driftwise-page-to-site",
    apply: "build",
    closeBundle() {
      mkdirSync(PAGE_DIR, { recursive: true });
      renameSync(resolve(OUT, "index.html"), resolve(PAGE_DIR, "index.html"));
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pageToSite()],
  build: {
    outDir: OUT,
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
    proxy: { "/api": "http://localhost:5000", "/auth": "http://localhost:5000" },
  },
});
