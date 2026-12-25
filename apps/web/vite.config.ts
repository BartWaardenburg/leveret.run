import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

/** The package directory, also when a tool loads this file as its only config. */
const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root,
  // The browser bundles only. The web Worker serves `dist/client` as static assets.
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    target: "es2023",
    rolldownOptions: {
      // `client.js` runs on every page. `map.js` loads only when a page shows a map with tiles.
      input: { client: "src/client.ts", map: "src/map.ts" },
      // Vite drops the exports of an entry by default. `MapCanvas` imports `/map.js` at run time and reads its export.
      preserveEntrySignatures: "exports-only",
      // `CLIENT_SCRIPT` in `src/app/pages.ts` and `MAP_SCRIPT` in `src/app/map/MapCanvas.ts` link these names.
      output: { entryFileNames: "[name].js", assetFileNames: "[name][extname]" },
    },
  },
  test: {
    root,
    include: ["test/**/*.test.ts"],
    // The settings of the fake API are in UTC. The App sends the time zone of another machine to them.
    env: { TZ: "UTC" },
    // The limit catches a test that never ends. It does not measure speed, so it is far above the time of the longest simulation.
    testTimeout: 30_000,
  },
});
