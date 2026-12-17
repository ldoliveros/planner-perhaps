// Lógica de la Agenda diaria por email — deliberadamente SIN imports de Deno ni de "@supabase/supabase-js":
// recibe un cliente Supabase ya construido (`supabase`, cualquier objeto que exponga `.from()`) y solo usa
// Web APIs estándar (fetch, Intl, Date). Así este archivo se puede correr tal cual tanto desde el entry point
// de Deno (index.ts, import relativo) como desde un script Node local para probarlo sin desplegar — es
// exactamente el mismo código en los dos casos, no una reimplementación paralela.

const TIMEZONE = "America/Argentina/Buenos_Aires";
const STALE_PROCESSING_MINUTES = 5;
const PENDING_STATUS_KEYS = ["draft", "in_review", "approved"];
/** Sección aparte ("Publicaciones programadas para hoy"): no cuentan como pendientes de acción. */
const SCHEDULED_STATUS_KEY = "scheduled";
const SCHEDULED_SECTION_TITLE = "Publicaciones programadas para hoy";

export interface AgendaOptions {
  /** Cliente Supabase con permisos de service_role (bypassea RLS) — ya construido por el caller. */
  supabase: any;
  resendApiKey: string;
  fromAddress: string;
  siteUrl: string;
  /**
   * Solo QA: si se pasa, la corrida se acota a este único profile (sin importar su
   * daily_agenda_enabled), en vez de resolver todos los destinatarios reales. Nunca se usa en la
   * invocación real vía Cron.
   */
  testUserId?: string;
  /** No llama a Resend ni escribe en daily_agenda_log — solo calcula y devuelve el HTML para revisar. */
  dryRun?: boolean;
  /**
   * Solo QA: fuerza el envío real a esta dirección en vez de profile.email, sin tocar la selección
   * de destinatarios (los datos/agenda siguen siendo los del profile real). Requiere testUserId — si
   * se pasa sin testUserId se rechaza, así nunca puede afectar la corrida real vía Cron (que no manda
   * body).
   */
  overrideEmail?: string;
}

export interface AgendaClientGroup {
  clientId: string;
  clientName: string;
  clientColor: string | null;
  publications: { id: string; time: string | null; title: string; statusLabel: string; statusColor: string }[];
}

export interface AgendaRecipientResult {
  userId: string;
  email: string | null;
  fullName: string | null;
  role: string;
  totalCount: number;
  /** Notificaciones pendientes del destinatario (no leídas ni suprimidas), de clientes que hoy puede ver. */
  unreadNotifications: number;
  clients: AgendaClientGroup[];
  /** Programadas para hoy: sección propia, fuera de totalCount. */
  scheduledCount: number;
  scheduledClients: AgendaClientGroup[];
  html: string;
  /** Versión de texto plano del mismo email (Resend la envía junto al HTML). */
  text: string;
  subject: string;
  result: "sent" | "failed" | "skipped_no_pending" | "skipped_already_sent" | "skipped_in_progress" | "dry_run";
  resendEmailId?: string;
  error?: string;
}

export interface AgendaRunResult {
  today: string;
  recipients: AgendaRecipientResult[];
}

function getTodayInBuenosAires(): string {
  // "en-CA" formatea como YYYY-MM-DD — coincide exactamente con el formato de publication_date (date, sin hora).
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(new Date());
}

function formatDisplayDate(dateStr: string): string {
  const date = new Date(`${dateStr}T12:00:00`); // mediodía: evita que un TZ de render distinto corra el día
  // Día de la semana en minúscula a propósito (estilo de redacción del email, no un error de casing).
  return new Intl.DateTimeFormat("es-AR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: TIMEZONE,
  }).format(date);
}

function formatTime(time: string | null): string {
  if (!time) return "Sin hora";
  return time.slice(0, 5); // "14:00:00" -> "14:00"
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const CLIENT_NAME_FALLBACK_COLOR = "#26a9e0"; // azul Planner — mismo tono del CTA/branding existente

/** Luminancia relativa WCAG (sRGB) de un color #rrggbb. */
function relativeLuminance(hex: string): number | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const r = parseInt(match[1].slice(0, 2), 16);
  const g = parseInt(match[1].slice(2, 4), 16);
  const b = parseInt(match[1].slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/**
 * Usa client.color para el nombre del cliente si tiene contraste suficiente sobre fondo blanco
 * (tarjeta del email); si no (o si el cliente no tiene color guardado), cae a un color legible fijo.
 */
function resolveClientNameColor(clientColor: string | null): string {
  if (!clientColor) return CLIENT_NAME_FALLBACK_COLOR;
  const luminance = relativeLuminance(clientColor);
  if (luminance === null) return CLIENT_NAME_FALLBACK_COLOR;
  const whiteLuminance = 1;
  const contrast = (whiteLuminance + 0.05) / (luminance + 0.05);
  return contrast >= 3 ? clientColor : CLIENT_NAME_FALLBACK_COLOR;
}

/** Mismo branding que supabase/email-templates/invite.html (logo, tagline, tipografía, botón #26a9e0). */
function renderEmailHtml(params: {
  siteUrl: string;
  fullName: string | null;
  displayDate: string;
  totalCount: number;
  clients: AgendaClientGroup[];
  scheduledClients: AgendaClientGroup[];
  ctaUrl: string;
  unreadNotifications: number;
  notificationsUrl: string;
}): string {
  const { siteUrl, fullName, displayDate, totalCount, clients, scheduledClients, ctaUrl, unreadNotifications, notificationsUrl } = params;
  const greetingName = fullName ? escapeHtml(fullName.split(" ")[0]) : null;
  const itemWord = totalCount === 1 ? "contenido pendiente" : "contenidos pendientes";
  const intro =
    totalCount > 0
      ? `Tenés <strong>${totalCount} ${itemWord}</strong> para hoy, ${escapeHtml(displayDate)}.`
      : `No tenés contenidos pendientes para hoy, ${escapeHtml(displayDate)}.`;
  // Aviso de notificaciones sin leer: solo si hay (si no, se omite el bloque).
  const notificationsBlock =
    unreadNotifications > 0
      ? `
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px 0; background-color:#f0f9fe; border-radius:10px;">
                  <tr>
                    <td style="padding:16px 20px;" align="left">
                      <p style="margin:0 0 6px 0; font-family:Arial, Helvetica, sans-serif; font-size:14px; line-height:1.6; color:#111827;">${escapeHtml(notificationsSentence(unreadNotifications))}</p>
                      <a href="${notificationsUrl}" target="_blank" style="font-family:Arial, Helvetica, sans-serif; font-size:14px; font-weight:700; color:#1d8fc2; text-decoration:underline;">Ver notificaciones en Planner</a>
                    </td>
                  </tr>
                </table>`
      : "";
  // Sin contenidos para hoy (solo el aviso de notificaciones) no hay agenda que abrir.
  const agendaCta =
    totalCount > 0 || scheduledClients.length > 0
      ? `
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:32px;">
                  <tr>
                    <td style="border-radius:10px; background-color:#26a9e0;">
                      <a href="${ctaUrl}" target="_blank" style="display:inline-block; padding:14px 28px; font-family:Arial, Helvetica, sans-serif; font-size:14px; font-weight:700; color:#ffffff; text-decoration:none; border-radius:10px;">Ver agenda en Planner</a>
                    </td>
                  </tr>
                </table>`
      : "";

  const renderGroups = (groups: AgendaClientGroup[]) => groups
    .map((group) => {
      const rows = group.publications
        .map(
          (p) => `
            <tr>
              <td width="64" style="width:64px; padding:6px 0; font-family:Arial, Helvetica, sans-serif; font-size:13px; color:#6b7280; white-space:nowrap; vertical-align:top;">${escapeHtml(formatTime(p.time))}</td>
              <td style="padding:6px 12px; font-family:Arial, Helvetica, sans-serif; font-size:14px; color:#111827; vertical-align:top;">${escapeHtml(p.title)}</td>
              <td style="padding:6px 0; text-align:right; vertical-align:top;">
                <span style="display:inline-block; padding:4px 12px; border-radius:999px; font-family:Arial, Helvetica, sans-serif; font-size:12px; font-weight:700; color:#ffffff; background-color:${p.statusColor};">${escapeHtml(p.statusLabel)}</span>
              </td>
            </tr>`
        )
        .join("");
      return `
        <tr>
          <td style="padding:28px 0 8px 0;" align="left">
            <p style="margin:0; font-family:Arial, Helvetica, sans-serif; font-size:14px; font-weight:700; color:${resolveClientNameColor(group.clientColor)};">${escapeHtml(group.clientName)}</p>
          </td>
        </tr>
        <tr>
          <td>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid #e5e7eb;">
              ${rows}
            </table>
          </td>
        </tr>`;
    })
    .join("");
  const clientSections = renderGroups(clients);
  const scheduledSection =
    scheduledClients.length > 0
      ? `
        <tr>
          <td style="padding:36px 0 0 0;" align="left">
            <h2 style="margin:0; font-family:Arial, Helvetica, sans-serif; font-size:17px; line-height:1.3; color:#111827; font-weight:700;">${SCHEDULED_SECTION_TITLE}</h2>
          </td>
        </tr>${renderGroups(scheduledClients)}`
      : "";

  return `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Tu agenda de hoy · Planner</title>
  </head>
  <body style="margin:0; padding:0; background-color:#f4f5f7;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f5f7;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px; background-color:#ffffff; border-radius:12px;">
            <tr>
              <td style="padding:40px 40px 24px 40px;" align="left">
                <img src="${siteUrl}/brand/perhaps-logo_low.png" width="150" height="47" alt="Planner by Perhaps" style="display:block; border:0; outline:none; text-decoration:none; max-width:150px;" />
                <div style="margin-top:10px; font-family:Arial, Helvetica, sans-serif; font-size:13px; color:#6b7280;">Ideas en orden. Contenido en movimiento.</div>
              </td>
            </tr>
            <tr>
              <td style="padding:8px 40px 0 40px;" align="left">
                <h1 style="margin:0 0 16px 0; font-family:Arial, Helvetica, sans-serif; font-size:24px; line-height:1.3; color:#111827; font-weight:700;">Tu agenda de hoy</h1>
                <p style="margin:0 0 4px 0; font-family:Arial, Helvetica, sans-serif; font-size:14px; line-height:1.6; color:#4b5563;">${greetingName ? `Hola ${greetingName},` : "Hola,"}</p>
                <p style="margin:0 0 ${unreadNotifications > 0 ? "16px" : "28px"} 0; font-family:Arial, Helvetica, sans-serif; font-size:14px; line-height:1.6; color:#4b5563;">${intro}</p>
${notificationsBlock}
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  ${clientSections}${scheduledSection}
                </table>
${agendaCta}
              </td>
            </tr>
            <tr>
              <td style="padding:32px 40px 32px 40px;" align="left">
                <hr style="border:none; border-top:1px solid #e5e7eb; margin:0 0 20px 0;" />
                <p style="margin:0; font-family:Arial, Helvetica, sans-serif; font-size:11px; color:#9ca3af;">Planner</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

/** "Tenés 1 notificación pendiente de revisión." / "Tenés 4 notificaciones pendientes de revisión." */
export function notificationsSentence(count: number): string {
  return count === 1
    ? "Tenés 1 notificación pendiente de revisión."
    : `Tenés ${count} notificaciones pendientes de revisión.`;
}

/** Versión de texto plano: mismo contenido que el HTML (agenda por cliente + aviso de notificaciones con su enlace). */
function renderEmailText(params: {
  fullName: string | null;
  displayDate: string;
  totalCount: number;
  clients: AgendaClientGroup[];
  scheduledClients: AgendaClientGroup[];
  ctaUrl: string;
  unreadNotifications: number;
  notificationsUrl: string;
}): string {
  const { fullName, displayDate, totalCount, clients, scheduledClients, ctaUrl, unreadNotifications, notificationsUrl } = params;
  const lines: string[] = ["Tu agenda de hoy", "", fullName ? `Hola ${fullName.split(" ")[0]},` : "Hola,"];
  lines.push(
    totalCount > 0
      ? `Tenés ${totalCount} ${totalCount === 1 ? "contenido pendiente" : "contenidos pendientes"} para hoy, ${displayDate}.`
      : `No tenés contenidos pendientes para hoy, ${displayDate}.`
  );
  if (unreadNotifications > 0) {
    lines.push("", notificationsSentence(unreadNotifications), `Ver notificaciones en Planner: ${notificationsUrl}`);
  }
  const pushGroups = (groups: AgendaClientGroup[]) => {
    for (const group of groups) {
      lines.push("", group.clientName);
      for (const p of group.publications) lines.push(`- ${formatTime(p.time)} · ${p.title} (${p.statusLabel})`);
    }
  };
  pushGroups(clients);
  if (scheduledClients.length > 0) {
    lines.push("", SCHEDULED_SECTION_TITLE.toUpperCase());
    pushGroups(scheduledClients);
  }
  if (totalCount > 0 || scheduledClients.length > 0) lines.push("", `Ver agenda en Planner: ${ctaUrl}`);
  lines.push("", "--", "Planner");
  return lines.join("\n");
}

/**
 * Notificaciones PENDIENTES del destinatario (read_at IS NULL y suppressed_at IS NULL — las de publicaciones archivadas
 * quedan suprimidas sin marcarse leídas), de cualquier fecha, con el mismo acceso que le da la app (RLS
 * notifications_select_own: recipient_id = uid y can_view_client): Super Admin, todos los clientes; Account Manager,
 * solo los clientes que tiene asignados HOY (las de un cliente que se le quitó no cuentan). Es el mismo conteo que la
 * campanita (lib/notifications-api.ts). La función corre con service_role (sin RLS), por eso el filtro de clientes se
 * aplica acá. Sin la tabla (base sin v1.6, 42P01) → 0; sin la columna suppressed_at (42703, base anterior) → solo read_at.
 */
async function countUnreadNotifications(
  supabase: AgendaOptions["supabase"],
  profile: { id: string; role: string },
  clientIds: string[]
): Promise<number> {
  if (profile.role !== "super_admin" && clientIds.length === 0) return 0;
  const runCount = (withSuppressed: boolean) => {
    let query = supabase
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("recipient_id", profile.id)
      .is("read_at", null);
    if (withSuppressed) query = query.is("suppressed_at", null);
    if (profile.role !== "super_admin") query = query.in("client_id", clientIds);
    return query;
  };
  let { count, error } = await runCount(true);
  if (error && (error as { code?: string }).code === "42703") ({ count, error } = await runCount(false));
  if (error) {
    if ((error as { code?: string }).code === "42P01") return 0;
    throw error;
  }
  return count ?? 0;
}

/**
 * Reclama el envío del día para (userId, agendaDate) — INSERT primero; si ya existe, decide si se puede
 * reintentar (failed siempre; processing solo si quedó stale > 5 min) o si hay que saltear (sent, o
 * processing todavía "fresco"). Ver diseño acordado (daily_agenda_log).
 */
async function claimSend(
  supabase: any,
  userId: string,
  agendaDate: string
): Promise<{ claimed: boolean; rowId?: string; reason?: string }> {
  const { data: inserted, error: insertErr } = await supabase
    .from("daily_agenda_log")
    .insert({ user_id: userId, agenda_date: agendaDate, status: "processing" })
    .select("id")
    .single();
  if (!insertErr) return { claimed: true, rowId: inserted.id };
  if (insertErr.code !== "23505") throw insertErr;

  const { data: existing, error: readErr } = await supabase
    .from("daily_agenda_log")
    .select("id, status, updated_at, attempt_count")
    .eq("user_id", userId)
    .eq("agenda_date", agendaDate)
    .single();
  if (readErr || !existing) throw readErr ?? new Error("daily_agenda_log: no se pudo leer la fila existente");

  if (existing.status === "sent") return { claimed: false, reason: "skipped_already_sent" };

  const staleThresholdMs = Date.now() - STALE_PROCESSING_MINUTES * 60 * 1000;
  const isStale = existing.status === "processing" && new Date(existing.updated_at).getTime() < staleThresholdMs;
  const retryable = existing.status === "failed" || isStale;
  if (!retryable) return { claimed: false, reason: "skipped_in_progress" };

  const { data: retried } = await supabase
    .from("daily_agenda_log")
    .update({ status: "processing", attempt_count: existing.attempt_count + 1 })
    .eq("id", existing.id)
    .eq("status", existing.status) // guarda optimista: si otra corrida ya lo reclamó, esto no matchea
    .select("id")
    .maybeSingle();
  if (!retried) return { claimed: false, reason: "skipped_in_progress" };
  return { claimed: true, rowId: retried.id };
}

/**
 * Determina si un usuario ya aceptó su invitación y sigue activo, usando ÚNICAMENTE datos reales de
 * Supabase Auth (email_confirmed_at + banned_until) — nunca se infiere desde `profiles` (un usuario
 * invitado ya tiene fila en profiles antes de confirmar). Equivalente a deriveUserAccessStatus() de
 * lib/user-access.ts (Next.js) === "active"; se reimplementa standalone acá a propósito: agenda.ts no
 * puede importar módulos con alias `@/` (Deno los despliega vía import relativo/npm:, no resuelve
 * paths de bundler de Next).
 */
function isConfirmedActiveAuthUser(user: { email_confirmed_at?: string | null; banned_until?: string | null }): boolean {
  if (user.banned_until && new Date(user.banned_until).getTime() > Date.now()) return false;
  return Boolean(user.email_confirmed_at);
}

async function sendViaResend(params: {
  resendApiKey: string;
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
}) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${params.resendApiKey}` },
    body: JSON.stringify({ from: params.from, to: params.to, subject: params.subject, html: params.html, text: params.text }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Resend ${res.status}: ${body?.message ?? JSON.stringify(body)}`);
  }
  return body as { id: string };
}

export async function runDailyAgenda(options: AgendaOptions): Promise<AgendaRunResult> {
  const { supabase, resendApiKey, fromAddress, siteUrl, testUserId, dryRun, overrideEmail } = options;
  if (overrideEmail && !testUserId) {
    throw new Error("overrideEmail solo puede usarse junto con testUserId (invocación manual QA).");
  }
  const today = getTodayInBuenosAires();
  const displayDate = formatDisplayDate(today);
  const ctaUrl = `${siteUrl}/admin/publications?view=list&from=${today}&to=${today}`;
  // Historial de notificaciones del staff (la agenda nunca va a Client Users).
  const notificationsUrl = `${siteUrl}/admin/notifications`;

  // 1) Candidatos: normalmente Super Admin/Account Manager con daily_agenda_enabled=true; en modo QA
  // (testUserId), un único profile puntual, sin mirar su preferencia (fuerza la corrida para probarlo).
  let candidates: { id: string; email: string | null; full_name: string | null; role: string }[];
  if (testUserId) {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, email, full_name, role")
      .eq("id", testUserId)
      .single();
    if (error || !data) throw new Error(`testUserId no encontrado: ${testUserId}`);
    if (data.role === "client") throw new Error("testUserId corresponde a un Client User — nunca recibe agenda.");
    candidates = [data];
  } else {
    const { data, error } = await supabase
      .from("profiles")
      .select("id, email, full_name, role")
      .in("role", ["super_admin", "account_manager"])
      .eq("daily_agenda_enabled", true);
    if (error) throw error;
    candidates = data ?? [];
  }

  // 1b) Regla obligatoria: además de role + daily_agenda_enabled, el usuario tiene que estar
  // confirmado/activo en Auth (aceptó la invitación). Bug real detectado en QA del 2026-09-25: un
  // Account Manager invitado pero sin confirmar recibía la agenda igual. Se aplica también en modo QA
  // (testUserId): un usuario sin confirmar no debería poder disparar un envío real ni de prueba.
  const { data: authList, error: authListErr } = await supabase.auth.admin.listUsers({ perPage: 200 });
  if (authListErr) throw authListErr;
  const authById = new Map(authList.users.map((u: { id: string }) => [u.id, u]));
  if (testUserId) {
    const authUser = authById.get(testUserId);
    if (!authUser || !isConfirmedActiveAuthUser(authUser)) {
      throw new Error(`testUserId ${testUserId} no está confirmado/activo en Auth — no recibiría la agenda real.`);
    }
  }
  candidates = candidates.filter((c) => {
    const authUser = authById.get(c.id);
    return authUser ? isConfirmedActiveAuthUser(authUser) : false;
  });

  // 2) Catálogo de estados "pendientes" + Programado (id -> label/color; una base sin Programado no lo devuelve) — una sola vez para toda la corrida.
  const { data: statuses, error: statusesErr } = await supabase
    .from("statuses")
    .select("id, key, label, color")
    .in("key", [...PENDING_STATUS_KEYS, SCHEDULED_STATUS_KEY]);
  if (statusesErr) throw statusesErr;
  const agendaStatusIds = (statuses ?? []).map((s: any) => s.id);
  const scheduledStatusId: string | undefined = (statuses ?? []).find((s: { key: string }) => s.key === SCHEDULED_STATUS_KEY)?.id;
  const statusById = new Map((statuses ?? []).map((s: any) => [s.id, s]));

  // 3) Todos los clientes + todas las asignaciones de una sola vez (evita N+1 por destinatario).
  const { data: allClients, error: clientsErr } = await supabase.from("clients").select("id, name, color");
  if (clientsErr) throw clientsErr;
  const clientNameById = new Map((allClients ?? []).map((c: any) => [c.id, c.name]));
  const clientColorById = new Map((allClients ?? []).map((c: any) => [c.id, c.color]));

  const { data: assignments, error: assignmentsErr } = await supabase
    .from("user_client_assignments")
    .select("user_id, client_id");
  if (assignmentsErr) throw assignmentsErr;
  const clientIdsByUser = new Map<string, string[]>();
  for (const a of assignments ?? []) {
    const list = clientIdsByUser.get(a.user_id) ?? [];
    list.push(a.client_id);
    clientIdsByUser.set(a.user_id, list);
  }
  const allClientIds = (allClients ?? []).map((c: any) => c.id);

  const results: AgendaRecipientResult[] = [];

  for (const profile of candidates) {
    const clientIds = profile.role === "super_admin" ? allClientIds : (clientIdsByUser.get(profile.id) ?? []);
    // Con notificaciones sin leer se envía la agenda aunque no haya contenidos para hoy.
    const unreadNotifications = await countUnreadNotifications(supabase, profile, clientIds);

    // v1.6: las publicaciones ARCHIVADAS no entran en la agenda. Si la columna todavía no existe (migración
    // 20261017000001 sin aplicar, 42703), se consulta como antes: así el orden de deploy función/migración no importa.
    const queryPubs = (excludeArchived: boolean) => {
      let query = supabase
        .from("publications")
        .select("id, client_id, title, publication_time, status_id")
        .eq("publication_date", today)
        .in("client_id", clientIds)
        .in("status_id", agendaStatusIds);
      if (excludeArchived) query = query.is("archived_at", null);
      return query.order("publication_time", { ascending: true, nullsFirst: true });
    };
    let pubs: { id: string; client_id: string; title: string; publication_time: string | null; status_id: string }[] = [];
    if (clientIds.length > 0 && agendaStatusIds.length > 0) {
      let { data, error: pubsErr } = await queryPubs(true);
      if (pubsErr && (pubsErr as { code?: string }).code === "42703") ({ data, error: pubsErr } = await queryPubs(false));
      if (pubsErr) throw pubsErr;
      pubs = data ?? [];
    }

    if (pubs.length === 0 && unreadNotifications === 0) {
      results.push(emptyResult(profile, "skipped_no_pending"));
      continue;
    }

    const groupByClient = (items: typeof pubs): AgendaClientGroup[] => {
      const groups = new Map<string, AgendaClientGroup>();
      for (const p of items) {
        const status = statusById.get(p.status_id);
        const group = groups.get(p.client_id) ?? {
          clientId: p.client_id,
          clientName: clientNameById.get(p.client_id) ?? "Cliente",
          clientColor: clientColorById.get(p.client_id) ?? null,
          publications: [],
        };
        group.publications.push({
          id: p.id,
          time: p.publication_time,
          title: p.title,
          statusLabel: status?.label ?? "—",
          statusColor: status?.color ?? "#94A3B8",
        });
        groups.set(p.client_id, group);
      }
      return Array.from(groups.values()).sort((a, b) => a.clientName.localeCompare(b.clientName));
    };
    const isScheduled = (p: (typeof pubs)[number]) => scheduledStatusId !== undefined && p.status_id === scheduledStatusId;
    const pendingPubs = pubs.filter((p) => !isScheduled(p));
    const scheduledPubs = pubs.filter(isScheduled);
    const clientGroups = groupByClient(pendingPubs);
    const scheduledClients = groupByClient(scheduledPubs);

    const subject = "Tu agenda de hoy · Planner";
    const emailParams = {
      fullName: profile.full_name,
      displayDate,
      totalCount: pendingPubs.length,
      clients: clientGroups,
      scheduledClients,
      ctaUrl,
      unreadNotifications,
      notificationsUrl,
    };
    const html = renderEmailHtml({ siteUrl, ...emailParams });
    const text = renderEmailText(emailParams);

    if (dryRun) {
      results.push({
        userId: profile.id,
        email: profile.email,
        fullName: profile.full_name,
        role: profile.role,
        totalCount: pendingPubs.length,
        clients: clientGroups,
        scheduledCount: scheduledPubs.length,
        scheduledClients,
        unreadNotifications,
        html,
        text,
        subject,
        result: "dry_run",
      });
      continue;
    }

    const claim = await claimSend(supabase, profile.id, today);
    if (!claim.claimed) {
      results.push({
        userId: profile.id,
        email: profile.email,
        fullName: profile.full_name,
        role: profile.role,
        totalCount: pendingPubs.length,
        clients: clientGroups,
        scheduledCount: scheduledPubs.length,
        scheduledClients,
        unreadNotifications,
        html,
        text,
        subject,
        result: (claim.reason as AgendaRecipientResult["result"]) ?? "skipped_in_progress",
      });
      continue;
    }

    try {
      const recipientEmail = overrideEmail ?? profile.email;
      if (!recipientEmail) throw new Error("El profile no tiene email.");
      const sent = await sendViaResend({ resendApiKey, from: fromAddress, to: recipientEmail, subject, html, text });
      await supabase.from("daily_agenda_log").update({ status: "sent", resend_email_id: sent.id }).eq("id", claim.rowId);
      results.push({
        userId: profile.id,
        email: profile.email,
        fullName: profile.full_name,
        role: profile.role,
        totalCount: pendingPubs.length,
        clients: clientGroups,
        scheduledCount: scheduledPubs.length,
        scheduledClients,
        unreadNotifications,
        html,
        text,
        subject,
        result: "sent",
        resendEmailId: sent.id,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await supabase.from("daily_agenda_log").update({ status: "failed", error_message: message.slice(0, 500) }).eq("id", claim.rowId);
      results.push({
        userId: profile.id,
        email: profile.email,
        fullName: profile.full_name,
        role: profile.role,
        totalCount: pendingPubs.length,
        clients: clientGroups,
        scheduledCount: scheduledPubs.length,
        scheduledClients,
        unreadNotifications,
        html,
        text,
        subject,
        result: "failed",
        error: message,
      });
    }
  }

  return { today, recipients: results };
}

function emptyResult(
  profile: { id: string; email: string | null; full_name: string | null; role: string },
  result: AgendaRecipientResult["result"]
): AgendaRecipientResult {
  return {
    userId: profile.id,
    email: profile.email,
    fullName: profile.full_name,
    role: profile.role,
    totalCount: 0,
    unreadNotifications: 0,
    clients: [],
    scheduledCount: 0,
    scheduledClients: [],
    html: "",
    text: "",
    subject: "",
    result,
  };
}
