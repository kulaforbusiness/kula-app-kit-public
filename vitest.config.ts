import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The tests run inside the Workers runtime (workerd), against test/worker.ts:
// a small app built on the kit, signing people in with the stand-in Kula.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./test/wrangler.jsonc" } })],
  // test/cli runs under Node (node --test): the kula-queries command reads files.
  test: { exclude: ["**/node_modules/**", "test/cli/**"] },
});
