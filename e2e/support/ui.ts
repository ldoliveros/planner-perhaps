import { expect, type Locator, type Page } from "@playwright/test";
import { loadFixtures } from "./qa";

export type View = "month" | "week" | "day" | "list" | "board";

/** Planner individual de QA Sandbox (staff) o del portal del cliente. */
export function plannerUrl(audience: "staff" | "client", view: View, date: string, extra = "") {
  const { clientId } = loadFixtures();
  const base = audience === "staff" ? `/admin/clients/${clientId}/planner` : "/client/planner";
  return `${base}?view=${view}&date=${date}${extra}`;
}

/** Tarjeta de una publicación con un estado dado (tarjetas con su badge: Mes, Semana, Día, mobile). */
export function card(page: Page, title: string, statusLabel = "Programado"): Locator {
  return page
    .locator("div, a, button, li, article")
    .filter({ has: page.getByText(title, { exact: true }) })
    .filter({ hasText: new RegExp(statusLabel, "i") })
    .last();
}

/** Advertencia de fecha vencida dentro de un contenedor. */
export function overdueMark(scope: Locator | Page): Locator {
  return scope.getByLabel(/^Fecha vencida/);
}

/**
 * Texto y advertencia de la tarjeta o fila de una publicación, leídos en la página. La Lista es un grid sin contenedor
 * por fila: la fila se reconstruye con las N celdas del grid. En el resto, se sube desde el título mientras el
 * contenedor siga siendo de esa sola publicación (no incluye otro título E2E ni crece al tamaño de una columna).
 */
export async function publicationBox(page: Page, title: string): Promise<{ text: string; overdue: boolean }> {
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
  return page.evaluate((t) => {
    const all = [...document.querySelectorAll<HTMLElement>("body *")].filter(
      (el) => el.textContent?.trim() === t && el.offsetParent !== null
    );
    const leaf = all[all.length - 1];
    const read = (els: Element[]) => ({
      text: els.map((e) => e.textContent ?? "").join(" "),
      overdue: els.some((e) => e.matches('[aria-label^="Fecha vencida"]') || !!e.querySelector('[aria-label^="Fecha vencida"]')),
    });
    let node: HTMLElement = leaf;
    while (node.parentElement) {
      const parent = node.parentElement;
      if (getComputedStyle(parent).display === "grid" && parent.style.gridTemplateColumns) {
        const n = getComputedStyle(parent).gridTemplateColumns.split(" ").length;
        const cells = [...parent.children];
        const i = cells.indexOf(node);
        const startIdx = i - (i % n);
        return read(cells.slice(startIdx, startIdx + n));
      }
      const others = (parent.textContent ?? "").split("E2E ").length - 1;
      if (others > 1 || parent.getBoundingClientRect().height > 360) break;
      node = parent;
    }
    return read([node]);
  }, title);
}

export async function expectScheduledCard(page: Page, title: string, overdue: boolean, { withBadge = true } = {}) {
  // La advertencia depende de la hora del navegador: aparece al hidratar. Se espera el estado final.
  await expect
    .poll(async () => {
      const box = await publicationBox(page, title);
      return { badge: withBadge ? /programado/i.test(box.text) : true, overdue: box.overdue };
    }, { message: `estado y advertencia de ${title}` })
    .toEqual({ badge: true, overdue });
  if (!overdue) await page.waitForTimeout(1500); // y que no aparezca después
  if (!overdue) expect((await publicationBox(page, title)).overdue).toBe(false);
}

/** Abre la publicación (modal) como un usuario: Lista del día y clic en el título. */
export async function openPublication(page: Page, audience: "staff" | "client", id: string, date: string) {
  void id;
  const { publications } = loadFixtures();
  const title = Object.values(publications).find((p) => p.id === id)?.title ?? id;
  await page.goto(plannerUrl(audience, "list", date));
  await page.waitForLoadState("networkidle");
  // El modal de la publicación es el diálogo con la pestaña de comentarios (el aviso de versión también es un diálogo).
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("tab", { name: /Comentarios/ }) });
  // Al cargar, el Planner normaliza la URL (p. ej. quita ?date= si es hoy); un clic en ese instante puede perderse.
  await expect(async () => {
    if ((await dialog.count()) === 0) await page.getByText(title, { exact: true }).first().click();
    await page.waitForTimeout(1000);
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  return dialog;
}

/**
 * Cambia el estado desde el menú `•••` (mismo flujo que el Tablero). En Lista el botón está en la última celda de la
 * fila: se usa el del índice de la fila por título.
 */
export async function changeStatusFromMenu(page: Page, title: string, targetLabel: string) {
  await page.waitForLoadState("networkidle");
  const index = await page.evaluate((t) => {
    const leaf = [...document.querySelectorAll<HTMLElement>("body *")].filter((el) => el.textContent?.trim() === t && el.offsetParent !== null).pop()!;
    const buttons = [...document.querySelectorAll('button[aria-label="Acciones de publicación"]')];
    // El botón de la fila es el primero que sigue al título en el documento.
    return buttons.findIndex((b) => leaf.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  }, title);
  expect(index, `menú de ${title}`).toBeGreaterThanOrEqual(0);
  await page.getByRole("button", { name: "Acciones de publicación" }).nth(index).click();
  await page.getByRole("menuitem", { name: "Cambiar estado" }).click();
  await page.getByRole("menuitemradio", { name: targetLabel, exact: true }).click();
  if (targetLabel === "En revisión") {
    await page.getByRole("alertdialog").getByRole("button", { name: "Enviar a revisión" }).click();
  }
  await expect(page.getByText(`Estado actualizado a ${targetLabel}`).first()).toBeVisible();
}

export async function pickStatusInForm(dialog: Locator, label: string) {
  await dialog.locator("#pv-statusId").click();
  await dialog.page().getByRole("option", { name: label, exact: true }).click();
}
