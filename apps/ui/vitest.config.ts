import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["tests/**/*.vitest.{ts,tsx}"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: [
        "src/lib/i18n.ts",
        "src/lib/emojiHelper.ts",
        "src/lib/gifSearch.ts",
        "src/lib/virtualList.ts",
        "src/lib/optimisticMessages.ts",
        "src/components/ErrorBoundary.tsx",
      ],
    },
  },
});
