import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;
const DEV_PORT = 1420;
const HMR_PORT = 1421;

export default defineConfig(() => ({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  // Desktop app: bundles load from disk, so a large chunk is fine.
  build: { chunkSizeWarningLimit: 2000 },
  server: {
    port: DEV_PORT,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: HMR_PORT } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
}));
