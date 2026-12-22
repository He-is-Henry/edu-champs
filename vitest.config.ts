import { defineConfig } from "vitest/config";

const testEnv = {
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-secret-test-secret-test-secret",
  TRUST_PROXY: "1", // so tests can fake client IPs with X-Forwarded-For
  CLIENT_ORIGIN: "http://localhost:3000",
};

export default defineConfig({
  test: {
    env: testEnv,
    projects: [
      {
        extends: true,
        test: { name: "unit", include: ["tests/unit/**/*.test.ts"] },
      },
      {
        extends: true,
        test: {
          name: "api",
          include: ["tests/api/**/*.test.ts"],
          globalSetup: ["tests/globalSetup.ts"],
          hookTimeout: 120_000,
          testTimeout: 30_000,
        },
      },
    ],
  },
});
