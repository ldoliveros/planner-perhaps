/**
 * Programado — colaboración: comentarios y reacciones en una Programada (staff y cliente) y notificaciones en tiempo
 * real (la campanita del otro usuario se actualiza sin recargar, con el texto "programó … para el …").
 */
import { test, expect, type Page } from "@playwright/test";
import { asUser, loadFixtures, statusKeyOf, storageStatePath } from "../support/qa";
import { changeStatusFromMenu, openPublication, plannerUrl } from "../support/ui";

test.describe.configure({ mode: "serial" });

async function unreadCount(page: Page): Promise<number> {
  const label = (await page.getByRole("button", { name: /^Notificaciones/ }).first().getAttribute("aria-label")) ?? "";
  return Number(label.match(/(\d+) sin leer/)?.[1] ?? 0);
}

test("comentarios y reacciones en una Programada: staff comenta, el cliente responde y reacciona", async ({ browser }) => {
  const f = loadFixtures();
  const pub = f.publications.hoy;
  const staffText = `Comentario del staff E2E ${f.runId}`;
  const clientText = `Comentario del cliente E2E ${f.runId}`;

  const am = await browser.newPage({ storageState: storageStatePath("accountManager") });
  const amDialog = await openPublication(am, "staff", pub.id, pub.date);
  await amDialog.getByRole("tab", { name: /Comentarios/ }).click();
  await amDialog.getByLabel("Nuevo comentario").fill(staffText);
  await amDialog.getByRole("button", { name: "Comentar" }).click();
  await expect(amDialog.getByLabel("Nuevo comentario")).toHaveValue(""); // publicado: el editor se vacía
  await expect(amDialog.getByText(staffText, { exact: true })).toBeVisible();

  const client = await browser.newPage({ storageState: storageStatePath("client") });
  const clientDialog = await openPublication(client, "client", pub.id, pub.date);
  await clientDialog.getByRole("tab", { name: /Comentarios/ }).click();
  await expect(clientDialog.getByText(staffText, { exact: true })).toBeVisible();
  await clientDialog.getByLabel("Nuevo comentario").fill(clientText);
  await clientDialog.getByRole("button", { name: "Comentar" }).click();
  await expect(clientDialog.getByLabel("Nuevo comentario")).toHaveValue("");
  await expect(clientDialog.getByText(clientText, { exact: true })).toBeVisible();

  // Reacción del cliente sobre el comentario del staff.
  const staffComment = clientDialog.locator("li, article, div").filter({ has: client.getByText(staffText, { exact: true }) }).filter({ has: client.getByRole("button", { name: "Agregar reacción" }) }).last();
  await staffComment.getByRole("button", { name: "Agregar reacción" }).click();
  await client.getByRole("button", { name: "Agregar 👍", exact: true }).click();
  await expect(staffComment.getByRole("button", { name: "Quitar 👍 (1)" })).toHaveAttribute("aria-pressed", "true");

  await expect
    .poll(async () => ((await asUser("superAdmin").from("publication_comments").select("body").eq("publication_id", pub.id)).data ?? []).map((c) => c.body))
    .toEqual(expect.arrayContaining([staffText, clientText]));
  expect(await statusKeyOf(pub.id)).toBe("scheduled"); // comentar no cambia el estado
  await am.close();
  await client.close();
});

test("tiempo real: el staff programa y la campanita del cliente se actualiza sin recargar", async ({ browser }) => {
  const f = loadFixtures();
  const pub = f.publications.tablero; // en Borrador tras el spec del Tablero
  const client = await browser.newPage({ storageState: storageStatePath("client") });
  await client.goto("/client");
  await expect(client.getByRole("button", { name: /^Notificaciones/ }).first()).toBeVisible();
  await client.waitForTimeout(2000); // suscripción de Realtime lista
  const before = await unreadCount(client);

  const am = await browser.newPage({ storageState: storageStatePath("accountManager") });
  await am.goto(plannerUrl("staff", "list", pub.date));
  if ((await statusKeyOf(pub.id)) === "scheduled") await changeStatusFromMenu(am, pub.title, "Borrador");
  await changeStatusFromMenu(am, pub.title, "Programado");

  await expect.poll(() => unreadCount(client), { timeout: 30_000 }).toBeGreaterThan(before);
  await client.getByRole("button", { name: /^Notificaciones/ }).first().click();
  const [, mm, dd] = pub.date.split("-");
  await expect(client.getByText(new RegExp(`programó «${pub.title}» para el ${dd}/${mm}`)).first()).toBeVisible();
  await am.close();
  await client.close();
});

test("tiempo real: el cliente Editor programa y la campanita del Account Manager se actualiza", async ({ browser }) => {
  const f = loadFixtures();
  const pub = f.publications.menu; // en Borrador tras el spec de transiciones
  const am = await browser.newPage({ storageState: storageStatePath("accountManager") });
  await am.goto("/admin");
  await expect(am.getByRole("button", { name: /^Notificaciones/ }).first()).toBeVisible();
  await am.waitForTimeout(2000);
  const before = await unreadCount(am);

  // El cliente sigue siendo Editor (spec 03); programa desde su portal.
  const client = await browser.newPage({ storageState: storageStatePath("client") });
  const dialog = await openPublication(client, "client", pub.id, pub.date);
  await dialog.locator("#pv-statusId").click();
  await client.getByRole("option", { name: "Programado", exact: true }).click();
  await dialog.getByRole("button", { name: "Guardar cambios" }).click();
  await expect.poll(() => statusKeyOf(pub.id)).toBe("scheduled");

  await expect.poll(() => unreadCount(am), { timeout: 30_000 }).toBeGreaterThan(before);
  await am.getByRole("button", { name: /^Notificaciones/ }).first().click();
  await expect(am.getByText(new RegExp(`programó «${pub.title}»`)).first()).toBeVisible();
  await am.close();
  await client.close();
});
