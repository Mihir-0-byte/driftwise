import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The built site goes to ../site, which server.py serves (locally and on Render).
// During development, /api calls are passed on to the Python server on port 5000.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../site",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
    proxy: { "/api": "http://localhost:5000" },
  },
});
