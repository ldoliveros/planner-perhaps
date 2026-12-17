import { defineConfig } from "@playwright/test";
import { assertQaConfig } from "./e2e/support/guard";

/**
 * E2E del Planner contra la app local apuntada a QA (`.env.development.local`, proyecto planner-qa-v16). Nunca contra
 * producción: e2e/support/guard.ts aborta al cargar esta configuración, y otra vez en global-setup, si la app o sus
 * variables no son de QA. Usa el Chrome instalado (sin descargar navegadores).
 *   npx playwright test            (levanta `next dev` en :3001 si no está corriendo)
 *   E2E_KEEP_DATA=1 npx playwright test   conserva los datos E2E al terminar (para revisarlos)
 */
const BASE_URL = "http://localhost:3001";
assertQaConfig(BASE_URL);

export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "e2e/.report" }]],
  outputDir: "e2e/.results",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  use: {
    baseURL: BASE_URL,
    channel: "chrome",
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 20_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run dev -- -p 3001",
    url: "http://localhost:3001/login",
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
