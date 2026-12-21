import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": new URL(".", import.meta.url).pathname,
      // Components with self-hosted fonts import next/font/local, which needs Next's compiler.
      "next/font/local": new URL("../../packages/fonts/src/vitestNextFontLocal.ts", import.meta.url)
        .pathname,
    },
  },
  test: {
    environment: "node",
    include: [
      "app/**/*.test.ts",
      "app/**/*.test.tsx",
      "services/**/*.test.ts",
      "lib/**/*.test.ts",
      "components/**/*.test.ts",
      "components/**/*.test.tsx",
    ],
  },
});
