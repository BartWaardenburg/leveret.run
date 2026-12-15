import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

/** The package directory, also when a tool loads this file as its only config. */
const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root,
  // The client bundle only. The web Worker serves `dist/client` as static assets.
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    target: "es2023",
    rolldownOptions: {
      input: "src/client.ts",
      // `CLIENT_SCRIPT` in `src/app/pages.ts` links this name.
      output: { entryFileNames: "client.js" },
    },
  },
  test: {
    root,
    include: ["test/**/*.test.ts"],
  },
});
