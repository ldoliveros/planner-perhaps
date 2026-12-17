import { existsSync } from "node:fs";
import { join } from "node:path";
import { AUTH_DIR, cleanupQa, loadFixtures, restoreClientPermission } from "./support/qa";

export default async function globalTeardown() {
  if (existsSync(join(AUTH_DIR, "fixtures.json"))) {
    const f = loadFixtures();
    await restoreClientPermission(f.clientId, f.clientUserId, f.clientWasEditor);
  }
  if (process.env.E2E_KEEP_DATA === "1") return;
  await cleanupQa();
}
