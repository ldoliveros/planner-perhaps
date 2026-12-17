/**
 * Programado — visualización en Inicio, Tablero, Mes, Semana, Día y Lista (desktop y mobile), con advertencia de fecha
 * vencida solo en la Programada cuya fecha y hora ya pasaron. Solo lectura: no cambia datos.
 */
import { test, expect } from "@playwright/test";
import { loadFixtures, storageStatePath } from "../support/qa";
import { expectScheduledCard, plannerUrl, type View } from "../support/ui";

test.use({ storageState: storageStatePath("accountManager") });

test.describe("Programado — vistas (desktop)", () => {
  test("Inicio: indicador Programadas con vencidas y enlace a la Lista filtrada", async ({ page }) => {
    const f = loadFixtures();
    const month = f.publications.vencida.date.slice(0, 7);
    await page.goto(`/admin?space=${f.clientId}&month=${month}`);
    const stat = page.getByRole("link", { name: /Programadas/ });
    await expect(stat).toBeVisible();
    await expect(stat).toContainText(/\d+ con fecha vencida/);
    // La distribución por estado incluye Programado.
    await expect(page.getByLabel("Distribución por estado").or(page.locator("section", { hasText: "Distribución por estado" })).first()).toContainText("Programado");
    await stat.click();
    // El Planner convierte ?status= en filtro (chip) y lo saca de la URL.
    await expect(page).toHaveURL(/view=list/);
    await expect(page.getByLabel("Filtros activos")).toContainText("Programado");
    await expectScheduledCard(page, f.publications.vencida.title, true);
  });

  for (const view of ["board", "month", "week", "day", "list"] as View[]) {
    test(`${view}: Programado con su color y Vencida solo cuando corresponde`, async ({ page }) => {
      const f = loadFixtures();
      const { vencida, hoy } = f.publications;
      // Cada publicación se mira en el período que la contiene (Día/Semana pueden no incluir ayer).
      const opts = { withBadge: view !== "board" }; // en el Tablero el estado es la columna
      await page.goto(plannerUrl("staff", view, vencida.date));
      await expectScheduledCard(page, vencida.title, true, opts);
      await page.goto(plannerUrl("staff", view, hoy.date));
      await expectScheduledCard(page, hoy.title, false, opts);
      if (view === "board") {
        await expect(page.getByRole("region", { name: /^Programado: / }).getByText(hoy.title, { exact: true })).toBeVisible();
        await expect(page.getByLabel(/^Descartado: /)).toBeVisible(); // 6 columnas, Programado antes de Publicado
        const labels = await page.getByLabel(/^(Borrador|En revisión|Aprobado|Programado|Publicado|Descartado): /).evaluateAll((els) =>
          els.map((e) => e.getAttribute("aria-label")!.split(":")[0])
        );
        expect(labels).toEqual(["Borrador", "En revisión", "Aprobado", "Programado", "Publicado", "Descartado"]);
      }
    });
  }
});

test.describe("Programado — vistas (mobile)", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Inicio mobile: indicador Programadas", async ({ page }) => {
    const f = loadFixtures();
    await page.goto(`/admin?space=${f.clientId}&month=${f.publications.vencida.date.slice(0, 7)}`);
    await expect(page.getByRole("link", { name: /Programadas/ })).toContainText(/con fecha vencida/);
  });

  for (const view of ["list", "month"] as View[]) {
    test(`${view} mobile: Programado y Vencida`, async ({ page }) => {
      const f = loadFixtures();
      await page.goto(plannerUrl("staff", view, f.publications.vencida.date));
      if (view === "month") await await page.getByRole("button", { name: new RegExp(`\\b${Number(f.publications.vencida.date.slice(8))} de .*publicaci`) }).click();
      await expectScheduledCard(page, f.publications.vencida.title, true);
    });
  }
});
