import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    root: fileURLToPath(new URL(".", import.meta.url)),
    include: ["test/**/*.test.ts"],
    // The limit catches a test that never ends. It does not measure speed, so it is far above the time of the longest simulation.
    testTimeout: 30_000,
  },
});
