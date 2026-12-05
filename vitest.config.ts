import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // e2e is a link to the private tidybot-e2e repo, which runs its own tests.
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
});
