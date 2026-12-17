import { PLANNER_TIME_ZONE } from "@/lib/dashboard";

/**
 * "Programado" con fecha vencida: sigue en ese estado después de su fecha y hora de publicación. Es solo una
 * advertencia visual (nunca cambia el estado). Sin hora, vence al terminar el día. Fecha y hora son de pared en el huso
 * del Planner, sin importar el del navegador o el servidor.
 */
export function isScheduledOverdue(
  statusKey: string | null | undefined,
  publicationDate: string | null | undefined,
  publicationTime: string | null | undefined,
  now: number
): boolean {
  if (statusKey !== "scheduled" || !publicationDate) return false;
  const [today, time] = plannerDateTime(now);
  if (publicationDate !== today) return publicationDate < today;
  return Boolean(publicationTime) && publicationTime!.slice(0, 5) < time;
}

function plannerDateTime(now: number): [string, string] {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: PLANNER_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return [`${get("year")}-${get("month")}-${get("day")}`, `${get("hour")}:${get("minute")}`];
}
