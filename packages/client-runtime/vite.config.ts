import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  envDir: false,
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    setupFiles: [
      "../shared/test/testing/longTempDir.ts",
      "../shared/test/testing/providerEnv.ts",
      "../shared/test/testing/gitEnv.ts",
    ],
  },
});
