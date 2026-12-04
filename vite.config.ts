import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { READABLE_ORIGINS } from "./src/shared/pageread/hosts.ts";

const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, "package.json"), "utf8"));

/**
 * Writes manifest.json so the API host permission always matches the build's API base.
 * Pages the panel can read (Resdex) are optional hosts, asked for when the recruiter first clicks
 * Read this page. The e2e build grants them up front because a headless browser cannot answer
 * Chrome's permission prompt.
 */
function manifest(apiBase: string, e2e: boolean): Plugin {
  return {
    name: "uhire-manifest",
    generateBundle() {
      const m = {
        manifest_version: 3,
        name: "Uhire Capture",
        version: pkg.version,
        description: "Save candidates from any profile page into Uhire.",
        minimum_chrome_version: "116",
        // downloads: to see a CV the recruiter downloaded. file:///*: to read it (Chrome also needs
        // "Allow access to file URLs" switched on for the extension).
        permissions: ["storage", "sidePanel", "tabs", "scripting", "downloads"],
        host_permissions: [`${new URL(apiBase).origin}/*`, "file:///*", ...(e2e ? READABLE_ORIGINS : [])],
        optional_host_permissions: [...READABLE_ORIGINS],
        background: { service_worker: "background.js", type: "module" },
        action: { default_title: "Open Uhire Capture" },
        // Keyboard first: opens the panel on the profile and captures it. Changeable at
        // chrome://extensions/shortcuts.
        commands: { capture: { suggested_key: { default: "Alt+Shift+C" }, description: "Capture the candidate on this page" } },
        side_panel: { default_path: "src/sidepanel/index.html" },
        icons: { "16": "icons/16.png", "48": "icons/48.png", "128": "icons/128.png" },
      };
      this.emitFile({ type: "asset", fileName: "manifest.json", source: JSON.stringify(m, null, 2) });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, "VITE_");
  const apiBase = env.VITE_API_BASE || "https://api.uhire.in";
  return {
    base: "",
    plugins: [manifest(apiBase, mode === "e2e")],
    build: {
      outDir: "dist",
      emptyOutDir: true,
      target: "chrome116",
      modulePreload: false,
      minify: mode !== "development",
      rollupOptions: {
        input: {
          sidepanel: resolve(import.meta.dirname, "src/sidepanel/index.html"),
          background: resolve(import.meta.dirname, "src/background/index.ts"),
        },
        output: {
          entryFileNames: (c) => (c.name === "background" ? "background.js" : "assets/[name].js"),
          chunkFileNames: "assets/[name].js",
          assetFileNames: "assets/[name][extname]",
        },
      },
    },
    test: { environment: "node", include: ["tests/**/*.test.ts"] },
  };
});
