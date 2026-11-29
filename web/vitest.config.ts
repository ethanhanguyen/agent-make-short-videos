import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/test-setup.ts"],
    coverage: {
      reporter: ["text", "json"],
      include: [
        "src/lib/discovery.ts",
        "src/lib/footage.ts",
        "src/lib/serper.ts",
        "src/lib/taskErrors.ts",
        "src/lib/scriptSafety.ts",
        "src/lib/audit.ts",
        "src/lib/persona.ts",
        "src/lib/scriptPrompts.ts",
        "src/lib/channelSimilarity.ts",
        "src/lib/topicRisk.ts",
        "src/lib/provenance.ts",
        "src/components/DiscoverPanel.tsx",
        "src/app/api/mpt/research/route.ts",
        "src/app/api/mpt/generate/route.ts",
        "src/app/api/mpt/script/route.ts",
        "src/app/api/mpt/terms/route.ts",
        "src/app/api/mpt/activity/route.ts",
        "src/app/api/mpt/social/route.ts",
        "src/app/api/mpt/tasks/[id]/route.ts",
      ],
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 75,
        statements: 85,
      },
    },
  },
});
