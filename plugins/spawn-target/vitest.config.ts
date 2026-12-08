import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@bb-ui": path.resolve(import.meta.dirname, "bb-ui/components/ui"),
      "@": path.resolve(import.meta.dirname),
    },
  },
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
  },
});
