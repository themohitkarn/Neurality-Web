import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

const vercelConfig = JSON.parse(readFileSync(new URL("./vercel.json", import.meta.url), "utf8"));
const previewCsp = vercelConfig.headers
  ?.flatMap((entry) => entry.headers || [])
  .find((header) => header.key.toLowerCase() === "content-security-policy")?.value;

function buildFirebaseSwConfigSource(mode) {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const config = {
    apiKey: env.VITE_FIREBASE_API_KEY || "",
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || "",
    projectId: env.VITE_FIREBASE_PROJECT_ID || "",
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || "",
    messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || "",
    appId: env.VITE_FIREBASE_APP_ID || "",
  };
  return `self.__FIREBASE_CONFIG__ = ${JSON.stringify(config)};\n`;
}

function firebaseSwConfigPlugin() {
  let activeMode = "production";
  return {
    name: "neurality-firebase-sw-config",
    configResolved(resolved) {
      activeMode = resolved.mode || "production";
    },
    configureServer(server) {
      server.middlewares.use("/firebase-config.js", (_req, res) => {
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(buildFirebaseSwConfigSource(activeMode));
      });
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "firebase-config.js",
        source: buildFirebaseSwConfigSource(activeMode),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), firebaseSwConfigPlugin()],
  base: "/",
  server: {
    port: 5173,
    strictPort: false,
    host: true,
  },
  preview: {
    headers: previewCsp ? { "Content-Security-Policy": previewCsp } : {},
  },
  build: {
    outDir: "dist",
    assetsDir: "assets",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ["react", "react-dom", "react-router-dom"],
          ui: ["framer-motion", "lucide-react"],
          capacitor: ["@capacitor/core"],
        },
      },
    },
  },
});
