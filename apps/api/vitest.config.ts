import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // The postcode register is a network service: tests give the finder their own fake register instead.
    env: { OPENPLZ_ENABLED: "false" },
    include: ["tests/**/*.test.ts", "../web/tests/**/*.test.ts", "../driver/tests/**/*.test.ts"]
  }
});
