/**
 * Programado — permisos del usuario cliente. Lector: ve Programado y la advertencia, no puede cambiar estados (ni por la
 * interfaz, ni arrastrando, ni por la API). Editor (permiso dado por el Super Admin desde Administrar clientes): programa
 * desde la publicación, sin poder aprobar directo, y el equipo asignado recibe el aviso. El permiso original se
 * restablece en el teardown global.
 */
import { test, expect } from "@playwright/test";
import { asUser, loadFixtures, notificationsFor, statusKeyOf, storageStatePath } from "../support/qa";
import { expectScheduledCard, openPublication, pickStatusInForm, plannerUrl } from "../support/ui";

test.describe.configure({ mode: "serial" });

test.describe("Cliente Lector", () => {
  test.use({ storageState: storageStatePath("client") });

  test("ve Programado y Vencida en su portal, sin acciones de estado", async ({ page }) => {
    const f = loadFixtures();
    const { vencida, lector } = f.publications;
    await page.goto(plannerUrl("client", "list", vencida.date));
    await expectScheduledCard(page, vencida.title, true);
    await page.goto(plannerUrl("client", "list", lector.date));
    await expectScheduledCard(page, lector.title, false);
    // El menú ••• del cliente no ofrece Cambiar estado.
    const menus = page.getByRole("button", { name: "Acciones de publicación" });
    if ((await menus.count()) > 0) {
      await menus.first().click();
      await expect(page.getByRole("menuitem", { name: "Cambiar estado" })).toHaveCount(0);
      await page.keyboard.press("Escape");
    }
  });

  test("publicación abierta: solo lectura y advertencia sin instrucciones de edición", async ({ page }) => {
    const f = loadFixtures();
    const dialog = await openPublication(page, "client", f.publications.vencida.id, f.publications.vencida.date);
    await expect(dialog.getByRole("tab", { name: "Publicación" })).toBeVisible();
    await expect(dialog.getByRole("tab", { name: "Edición" })).toHaveCount(0);
    await expect(dialog.locator("#pv-statusId")).toHaveCount(0);
    await expect(dialog.getByText(/Fecha vencida\./)).toBeVisible();
    await expect(dialog).not.toContainText("actualizá el estado");
  });

  test("Tablero de solo lectura: arrastrar no cambia el estado", async ({ page }) => {
    const f = loadFixtures();
    const pub = f.publications.lector;
    await page.goto(plannerUrl("client", "board", pub.date));
    const source = page.getByRole("button", { name: `Abrir ${pub.title}` }).or(page.getByText(pub.title, { exact: true })).first();
    const target = page.getByRole("region", { name: /^Borrador: / });
    const from = (await source.boundingBox())!;
    const to = (await target.boundingBox())!;
    await page.mouse.move(from.x + 20, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + 80, { steps: 15 });
    await page.mouse.up();
    await page.waitForTimeout(2000);
    expect(await statusKeyOf(pub.id)).toBe("scheduled");
  });

  test("API: un Lector no puede programar (RLS)", async () => {
    const f = loadFixtures();
    const pub = f.publications.editor;
    await asUser("client").from("publications").update({ status_id: f.statuses.scheduled }).eq("id", pub.id);
    expect(await statusKeyOf(pub.id)).toBe("draft");
  });
});

test.describe("Super Admin da permiso de Editor", () => {
  test.use({ storageState: storageStatePath("superAdmin") });

  test("Administrar clientes → Editar permiso → Editor", async ({ page }) => {
    const f = loadFixtures();
    await page.goto(`/admin/clients/${f.clientId}`);
    await page.getByRole("button", { name: "Más acciones de qa-client-user@perhaps-planner-qa.com" }).first().click();
    await page.getByRole("menuitem", { name: "Editar permiso" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("checkbox").click();
    await dialog.getByRole("button", { name: "Guardar" }).click();
    await expect(page.getByText("Permiso actualizado: Editor").first()).toBeVisible();
  });
});

test.describe("Cliente Editor", () => {
  test.use({ storageState: storageStatePath("client") });

  test("programa desde la publicación (sin Aprobado entre las opciones) y avisa al equipo", async ({ page }) => {
    const f = loadFixtures();
    const pub = f.publications.editor;
    const dialog = await openPublication(page, "client", pub.id, pub.date);
    await expect(dialog.getByRole("tab", { name: "Edición" })).toBeVisible();
    await dialog.locator("#pv-statusId").click();
    await expect(page.getByRole("option", { name: "Aprobado", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await pickStatusInForm(dialog, "Programado");
    await dialog.getByRole("button", { name: "Guardar cambios" }).click();
    await expect.poll(() => statusKeyOf(pub.id)).toBe("scheduled");
    await expect
      .poll(async () => (await notificationsFor(f.accountManagerId, pub.id)).filter((n) => n.type === "scheduled").length)
      .toBe(1);
    expect((await notificationsFor(f.clientUserId, pub.id)).filter((n) => n.type === "scheduled")).toHaveLength(0);
  });

  test("editar el contenido de su Programada la mantiene en Programado", async ({ page }) => {
    const f = loadFixtures();
    const pub = f.publications.editor;
    const dialog = await openPublication(page, "client", pub.id, pub.date);
    await dialog.locator("#pv-copy").fill("Texto E2E (editado por el cliente)");
    await dialog.getByRole("button", { name: "Guardar cambios" }).click();
    await expect
      .poll(async () => (await asUser("superAdmin").from("publications").select("copy").eq("id", pub.id).single()).data?.copy)
      .toContain("editado por el cliente");
    expect(await statusKeyOf(pub.id)).toBe("scheduled");
  });
});
