/**
 * Programado — flujos del staff: transiciones desde y hacia cada estado (menú •••), creación y edición de publicaciones,
 * drag & drop en el Tablero, filtros y buscador. Account Manager (asignado) y Super Admin.
 */
import { test, expect } from "@playwright/test";
import { asUser, E2E_PREFIX, loadFixtures, notificationsFor, statusKeyOf, storageStatePath } from "../support/qa";
import { changeStatusFromMenu, openPublication, pickStatusInForm, plannerUrl } from "../support/ui";

test.describe.configure({ mode: "serial" });

test.describe("Account Manager", () => {
  test.use({ storageState: storageStatePath("accountManager") });

  test("transiciones con el menú •••: Borrador → Programado → En revisión → Programado → Publicado → Programado → Borrador", async ({ page }) => {
    const f = loadFixtures();
    const pub = f.publications.menu;
    await page.goto(plannerUrl("staff", "list", pub.date));
    const steps: [string, string][] = [
      ["Programado", "scheduled"],
      ["En revisión", "in_review"],
      ["Programado", "scheduled"],
      ["Publicado", "published"],
      ["Programado", "scheduled"],
      ["Aprobado", "approved"],
      ["Programado", "scheduled"],
      ["Borrador", "draft"],
    ];
    for (const [label, key] of steps) {
      await changeStatusFromMenu(page, pub.title, label);
      await expect.poll(() => statusKeyOf(pub.id), { message: `→ ${label}` }).toBe(key);
    }
    // Historial completo en la base, en orden.
    const { data: events } = await asUser("superAdmin")
      .from("publication_status_events")
      .select("to_status:statuses!publication_status_events_to_status_id_fkey(key), created_at")
      .eq("publication_id", pub.id)
      .order("created_at");
    // El primer evento es el alta (Borrador).
    expect((events ?? []).map((e) => (e as unknown as { to_status: { key: string } }).to_status.key)).toEqual(["draft", ...steps.map(([, k]) => k)]);
    // Avisos "programó" al usuario cliente, con la fecha; nunca al actor (el AM).
    const toClient = (await notificationsFor(f.clientUserId, pub.id)).filter((n) => n.type === "scheduled");
    expect(toClient.length).toBe(4);
    expect(toClient.every((n) => (n.details as { schedule?: { date?: string } })?.schedule?.date === pub.date)).toBe(true);
    expect((await notificationsFor(f.accountManagerId, pub.id)).filter((n) => n.type === "scheduled")).toHaveLength(0);
  });

  test("editar el contenido de una Programada la deja en Programado y no avisa", async ({ page }) => {
    const f = loadFixtures();
    const pub = f.publications.hoy;
    const before = (await notificationsFor(f.clientUserId, pub.id)).length;
    const dialog = await openPublication(page, "staff", pub.id, pub.date);
    await dialog.locator("#pv-copy").fill("Texto E2E (editado E2E)");
    await dialog.getByRole("button", { name: "Guardar cambios" }).click();
    await expect
      .poll(async () => (await asUser("superAdmin").from("publications").select("copy").eq("id", pub.id).single()).data?.copy)
      .toContain("editado E2E");
    expect(await statusKeyOf(pub.id)).toBe("scheduled");
    expect((await notificationsFor(f.clientUserId, pub.id)).length).toBe(before);
  });

  test("crear una publicación directamente en Programado", async ({ page }) => {
    const f = loadFixtures();
    const title = `${E2E_PREFIX}creada ${f.runId}`;
    await page.goto(plannerUrl("staff", "day", f.publications.hoy.date));
    await page.getByRole("button", { name: "Nuevo contenido" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("#pv-title").fill(title);
    await dialog.locator("#pv-calendarId").click();
    await page.getByRole("option", { name: "QA General" }).click();
    await dialog.locator("#pv-contentTypeId").click();
    await page.getByRole("option").first().click();
    await dialog.locator("#pv-publicationDate").fill(f.publications.hoy.date);
    await dialog.locator("#pv-publicationTime").fill("23:50");
    await dialog.getByRole("button", { name: /qa\.sandbox$/ }).or(dialog.getByRole("checkbox", { name: /qa\.sandbox$/ })).first().click();
    await pickStatusInForm(dialog, "Programado");
    await dialog.getByRole("button", { name: "Crear publicación" }).click();
    await expect
      .poll(async () => {
        const { data } = await asUser("superAdmin").from("publications").select("id, statuses(key)").eq("title", title).maybeSingle();
        return (data as { statuses?: { key: string } } | null)?.statuses?.key ?? null;
      })
      .toBe("scheduled");
  });

  test("filtro por estado y buscador", async ({ page }) => {
    const f = loadFixtures();
    const { vencida, hoy, editor } = f.publications;
    await page.goto(plannerUrl("staff", "list", hoy.date));
    await page.getByRole("button", { name: /^Filtros/ }).click();
    const filters = page.getByRole("dialog");
    await filters.getByText("Estado", { exact: true }).click();
    await filters.locator("label", { hasText: "Programado" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByLabel("Filtros activos")).toContainText("Programado");
    await expect(page.getByText(hoy.title, { exact: true })).toBeVisible();
    await expect(page.getByText(editor.title, { exact: true })).toHaveCount(0); // Borrador: fuera del filtro

    await page.getByRole("button", { name: "Buscar publicaciones" }).click();
    await page.getByPlaceholder("Buscar por título...").fill(vencida.title);
    await page.keyboard.press("Enter");
    const results = page.getByRole("dialog");
    await expect(results.getByText(vencida.title, { exact: true })).toBeVisible();
    await expect(results).toContainText(/programado/i);
  });
});

test.describe("Super Admin", () => {
  test.use({ storageState: storageStatePath("superAdmin") });

  test("Tablero: arrastrar de Borrador a Programado y volver", async ({ page }) => {
    const f = loadFixtures();
    const pub = f.publications.tablero;
    await page.goto(plannerUrl("staff", "board", pub.date));
    const dragTo = async (column: RegExp) => {
      const source = page.getByRole("button", { name: `Abrir ${pub.title}` });
      const target = page.getByRole("region", { name: column });
      const from = (await source.boundingBox())!;
      const to = (await target.boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + 10);
      await page.mouse.down();
      await page.mouse.move(from.x + from.width / 2 + 20, from.y + 20, { steps: 5 });
      await page.mouse.move(to.x + to.width / 2, to.y + 80, { steps: 15 });
      await page.mouse.up();
    };
    await dragTo(/^Programado: /);
    await expect.poll(() => statusKeyOf(pub.id)).toBe("scheduled");
    await expect(page.getByRole("region", { name: /^Programado: / }).getByText(pub.title, { exact: true })).toBeVisible();
    await expect(page.getByText("Estado actualizado a Programado").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await dragTo(/^Borrador: /);
    await expect.poll(() => statusKeyOf(pub.id)).toBe("draft");
  });
});

test("vencida: la advertencia aparece en la publicación abierta (staff) con la indicación de qué hacer", async ({ browser }) => {
  const f = loadFixtures();
  const page = await browser.newPage({ storageState: storageStatePath("accountManager") });
  const dialog = await openPublication(page, "staff", f.publications.vencida.id, f.publications.vencida.date);
  await expect(dialog.getByText(/Fecha vencida\./)).toBeVisible();
  await expect(dialog).toContainText("actualizá el estado o la fecha");
  await page.close();
});
