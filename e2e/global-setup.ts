import type { FullConfig } from "@playwright/test";
import { assertRunningAppIsQa } from "./support/guard";
import { asUser, cleanupQa, clientIsEditor, restoreClientPermission, createSession, E2E_PREFIX, plannerDate, saveFixtures, saveSession, type Role } from "./support/qa";

/** Sesiones de los tres usuarios QA + datos de prueba frescos (prefijo E2E) en QA Sandbox. */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0].use.baseURL ?? "http://localhost:3001";
  await assertRunningAppIsQa(baseURL); // antes de crear sesiones o datos
  for (const role of ["superAdmin", "accountManager", "client"] as Role[]) saveSession(await createSession(role), baseURL);

  await cleanupQa();
  const sa = asUser("superAdmin");
  const { data: client } = await sa.from("clients").select("id").eq("slug", "qa-sandbox").single();
  const { data: calendar } = await sa.from("calendars").select("id").eq("client_id", client!.id).eq("name", "QA General").single();
  const { data: contentType } = await sa.from("content_types").select("id").order("sort_order").limit(1).single();
  const { data: account } = await sa.from("client_accounts").select("id").eq("client_id", client!.id).eq("handle", "qa.sandbox").limit(1).single();
  const { data: statusRows } = await sa.from("statuses").select("id, key");
  const statuses = Object.fromEntries((statusRows ?? []).map((s) => [s.key, s.id]));
  if (!statuses.scheduled) throw new Error("QA no tiene el estado Programado: aplicar la migración primero.");
  const { data: profiles } = await sa.from("profiles").select("id, email").in("email", ["qa-client-user@perhaps-planner-qa.com", "qa-account-manager@perhaps-planner-qa.com"]);
  const idOf = (email: string) => profiles!.find((p) => p.email === email)!.id;

  const clientUserId = idOf("qa-client-user@perhaps-planner-qa.com");
  const clientWasEditor = await clientIsEditor(client!.id, clientUserId);
  await restoreClientPermission(client!.id, clientUserId, false); // la suite arranca con el cliente como Lector

  const runId = Date.now().toString(36);
  const seeds: Record<string, { status: string; date: string; time: string | null }> = {
    vencida: { status: "scheduled", date: plannerDate(-1), time: "18:00" },
    hoy: { status: "scheduled", date: plannerDate(0), time: "23:59" },
    menu: { status: "draft", date: plannerDate(0), time: "10:00" },
    tablero: { status: "draft", date: plannerDate(0), time: "11:00" },
    editor: { status: "draft", date: plannerDate(0), time: "12:00" },
    lector: { status: "scheduled", date: plannerDate(0), time: "23:58" },
  };
  const publications: Record<string, { id: string; title: string; date: string }> = {};
  for (const [name, seed] of Object.entries(seeds)) {
    const title = `${E2E_PREFIX}${name} ${runId}`;
    const { data, error } = await sa
      .from("publications")
      .insert({
        calendar_id: calendar!.id,
        client_id: client!.id,
        title,
        publication_date: seed.date,
        publication_time: seed.time,
        content_type_id: contentType!.id,
        status_id: statuses[seed.status],
        copy: "Texto E2E",
      })
      .select("id")
      .single();
    if (error) throw new Error(`Seed ${name}: ${error.message}`);
    await sa.from("publication_destinations").insert({ publication_id: data.id, client_account_id: account!.id });
    publications[name] = { id: data.id, title, date: seed.date };
  }
  saveFixtures({
    runId,
    clientId: client!.id,
    calendarId: calendar!.id,
    contentTypeId: contentType!.id,
    accountId: account!.id,
    statuses,
    clientUserId,
    clientWasEditor,
    accountManagerId: idOf("qa-account-manager@perhaps-planner-qa.com"),
    publications,
  });
}
