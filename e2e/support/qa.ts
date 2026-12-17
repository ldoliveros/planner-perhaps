/**
 * Soporte de la suite E2E (Playwright) — SOLO contra el proyecto Supabase de QA (planner-qa-v16).
 *
 * - Lee `.env.development.local` (la app local de QA) y aborta si no apunta a QA. La service key nunca se imprime.
 * - Sesiones sin contraseñas: enlace mágico de un solo uso generado con la Admin API (no envía emails ni cambia
 *   contraseñas) y verificado en el momento; las cookies quedan en e2e/.auth/ (ignorado por git).
 * - Los datos de prueba se crean y borran como un usuario real (REST con su sesión, bajo RLS), con el prefijo
 *   E2E_PREFIX, dentro del cliente QA Sandbox.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";

import { QA_REF, PROD_REF } from "./guard";

export { QA_REF, PROD_REF };
export const E2E_PREFIX = "E2E ";
export const TIME_ZONE = "America/Argentina/Buenos_Aires";
export const ROOT = resolve(__dirname, "..", "..");
export const AUTH_DIR = join(ROOT, "e2e", ".auth");

export const USERS = {
  superAdmin: "qa-super-admin@perhaps-planner-qa.com",
  accountManager: "qa-account-manager@perhaps-planner-qa.com",
  client: "qa-client-user@perhaps-planner-qa.com",
} as const;
export type Role = keyof typeof USERS;

function readEnv(): Record<string, string> {
  const text = readFileSync(join(ROOT, ".env.development.local"), "utf8");
  return Object.fromEntries(
    text
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()])
  );
}

export function qaEnv() {
  const env = readEnv();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url || new URL(url).hostname !== `${QA_REF}.supabase.co` || url.includes(PROD_REF)) {
    throw new Error("La app local no apunta al proyecto de QA: E2E abortado.");
  }
  if (!env.NEXT_PUBLIC_SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("Faltan claves de QA en .env.development.local.");
  return { url, anonKey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY };
}

/** Admin API de Auth de QA (solo generar enlaces y listar usuarios). */
function adminClient() {
  const { url, serviceKey } = qaEnv();
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

export interface StoredSession {
  role: Role;
  userId: string;
  accessToken: string;
  cookies: { name: string; value: string }[];
}

/** Inicia sesión como el usuario QA (sin contraseña) y devuelve tokens y cookies de @supabase/ssr. */
export async function createSession(role: Role): Promise<StoredSession> {
  const { url, anonKey } = qaEnv();
  const { data, error } = await adminClient().auth.admin.generateLink({ type: "magiclink", email: USERS[role] });
  if (error || !data.properties?.hashed_token) throw new Error(`No se pudo generar el acceso de ${role}: ${error?.message}`);
  const jar = new Map<string, string>();
  const ssr = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => cookies.forEach((c) => (c.value ? jar.set(c.name, c.value) : jar.delete(c.name))),
    },
  });
  const { data: verified, error: verifyError } = await ssr.auth.verifyOtp({ token_hash: data.properties.hashed_token, type: "magiclink" });
  if (verifyError || !verified.session) throw new Error(`No se pudo iniciar sesión como ${role}: ${verifyError?.message}`);
  return {
    role,
    userId: verified.session.user.id,
    accessToken: verified.session.access_token,
    cookies: [...jar].map(([name, value]) => ({ name, value })),
  };
}

export function storageStatePath(role: Role) {
  return join(AUTH_DIR, `${role}.json`);
}

export function saveSession(session: StoredSession, baseUrl: string) {
  mkdirSync(AUTH_DIR, { recursive: true });
  const { hostname } = new URL(baseUrl);
  const state = {
    cookies: session.cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: hostname,
      path: "/",
      expires: Math.floor(Date.now() / 1000) + 3600,
      httpOnly: false,
      secure: false,
      sameSite: "Lax" as const,
    })),
    origins: [],
  };
  writeFileSync(storageStatePath(session.role), JSON.stringify(state));
  writeFileSync(join(AUTH_DIR, `${session.role}.session.json`), JSON.stringify(session));
}

export function loadSession(role: Role): StoredSession {
  const file = join(AUTH_DIR, `${role}.session.json`);
  if (!existsSync(file)) throw new Error(`Sin sesión E2E de ${role}: corré la suite completa (global setup).`);
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Cliente REST con la sesión del usuario (RLS de siempre). Un header de guardado distinto por llamada. */
export function asUser(role: Role): SupabaseClient {
  const { url, anonKey } = qaEnv();
  const { accessToken } = loadSession(role);
  return createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

/** "YYYY-MM-DD" en el huso del Planner, desplazado `offsetDays`. */
export function plannerDate(offsetDays = 0): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date());
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

export interface Fixtures {
  runId: string;
  clientId: string;
  calendarId: string;
  contentTypeId: string;
  accountId: string;
  statuses: Record<string, string>;
  clientUserId: string;
  accountManagerId: string;
  publications: Record<string, { id: string; title: string; date: string }>;
  clientWasEditor: boolean;
}

export function loadFixtures(): Fixtures {
  return JSON.parse(readFileSync(join(AUTH_DIR, "fixtures.json"), "utf8"));
}

export function saveFixtures(fixtures: Fixtures) {
  writeFileSync(join(AUTH_DIR, "fixtures.json"), JSON.stringify(fixtures, null, 2));
}

/** Estado actual (key) de una publicación, leído como Super Admin. */
export async function statusKeyOf(publicationId: string): Promise<string | null> {
  const { data } = await asUser("superAdmin").from("publications").select("statuses(key)").eq("id", publicationId).maybeSingle();
  return (data as { statuses?: { key: string } } | null)?.statuses?.key ?? null;
}

/** Borra TODO lo creado por la suite en QA Sandbox (prefijo E2E) y devuelve el permiso Lector al usuario cliente QA. */
export async function cleanupQa(): Promise<{ publications: number }> {
  const sa = asUser("superAdmin");
  const { data: client } = await sa.from("clients").select("id").eq("slug", "qa-sandbox").single();
  const { data: pubs } = await sa.from("publications").select("id").eq("client_id", client!.id).like("title", `${E2E_PREFIX}%`);
  const ids = (pubs ?? []).map((p) => p.id);
  if (ids.length > 0) {
    const { error } = await sa.from("publications").delete().in("id", ids);
    if (error) throw new Error(`Limpieza: ${error.message}`);
  }
  return { publications: ids.length };
}

/** ¿El usuario cliente QA es Editor de QA Sandbox? (lectura con service role, solo QA). */
export async function clientIsEditor(clientId: string, userId: string): Promise<boolean> {
  const { data } = await adminClient().from("client_publication_editors").select("user_id").eq("client_id", clientId).eq("user_id", userId);
  return (data ?? []).length > 0;
}

/** Restablece el permiso Lector/Editor del usuario cliente QA al valor que tenía antes de la suite. */
export async function restoreClientPermission(clientId: string, userId: string, editor: boolean) {
  const admin = adminClient().from("client_publication_editors");
  if (editor) await admin.upsert({ client_id: clientId, user_id: userId }, { onConflict: "client_id,user_id" });
  else await admin.delete().eq("client_id", clientId).eq("user_id", userId);
}

/** Avisos sin leer del destinatario sobre una publicación (leídos con service role). */
export async function notificationsFor(userId: string, publicationId: string) {
  const { data } = await adminClient()
    .from("notifications")
    .select("type, actor_id, details, read_at")
    .eq("recipient_id", userId)
    .eq("publication_id", publicationId);
  return data ?? [];
}
