/**
 * Programado — Agenda diaria con datos reales de QA, SIN enviar emails: corre la lógica de la Edge Function
 * (supabase/functions/daily-agenda/agenda.ts) en dryRun con supabase/qa/v1.6/agenda/agenda-qa-dryrun.mjs, que bloquea
 * toda salida fuera de QA (Resend incluido) y toda escritura. Las Programadas de hoy van en "Publicaciones programadas
 * para hoy" y no cuentan como pendientes; el resto de las de hoy, sí.
 */
import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { asUser, E2E_PREFIX, loadFixtures, plannerDate, ROOT, USERS } from "../support/qa";

const SECTION = "PUBLICACIONES PROGRAMADAS PARA HOY";

function runAgenda(email: string, outDir: string) {
  mkdirSync(outDir, { recursive: true });
  const stdout = execFileSync(process.execPath, ["supabase/qa/v1.6/agenda/agenda-qa-dryrun.mjs", email, outDir], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const summary = JSON.parse(stdout.trim().split(/\r?\n/).pop()!);
  const file = readdirSync(outDir).find((n) => n.endsWith(".txt"));
  return { summary, text: file ? readFileSync(join(outDir, file), "utf8") : "" };
}

for (const role of ["accountManager", "superAdmin"] as const) {
  test(`agenda de hoy (${role}): sección de programadas aparte y fuera de pendientes, en dryRun`, async ({}, testInfo) => {
    const f = loadFixtures();
    const today = plannerDate(0);
    const { data } = await asUser("superAdmin")
      .from("publications")
      .select("title, statuses(key)")
      .eq("client_id", f.clientId)
      .eq("publication_date", today)
      .like("title", `${E2E_PREFIX}%${f.runId}`);
    const todays = (data ?? []).map((p) => ({ title: p.title, key: (p as unknown as { statuses: { key: string } }).statuses.key }));
    const scheduled = todays.filter((p) => p.key === "scheduled");
    const pending = todays.filter((p) => p.key === "draft" || p.key === "in_review");
    expect(scheduled.length, "hay Programadas de hoy en QA").toBeGreaterThan(0);

    const { summary, text } = runAgenda(USERS[role], testInfo.outputPath("agenda"));
    expect(summary.result).toBe("dry_run"); // no se envió nada
    expect(summary.matches).toBe(true); // notificaciones sin leer = conteo independiente
    expect(summary.scheduledCount).toBeGreaterThanOrEqual(scheduled.length);
    const [pendingPart, scheduledPart = ""] = text.split(SECTION);
    expect(text).toContain(SECTION);
    for (const p of scheduled) {
      expect(scheduledPart, `${p.title} en programadas`).toContain(p.title);
      expect(pendingPart, `${p.title} fuera de pendientes`).not.toContain(p.title);
    }
    for (const p of pending) expect(pendingPart, `${p.title} en pendientes`).toContain(p.title);
    // El total de pendientes no incluye las programadas.
    const pendingMatch = pendingPart.match(/Tenés (\d+) contenidos? pendientes?/);
    if (pendingMatch) expect(Number(pendingMatch[1])).toBe(summary.totalCount);
    await testInfo.attach("agenda.txt", { body: text, contentType: "text/plain" });
  });
}
