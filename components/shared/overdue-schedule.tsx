"use client";

import { useSyncExternalStore } from "react";
import { AlertTriangle } from "lucide-react";
import { isScheduledOverdue } from "@/lib/scheduled-overdue";
import { cn } from "cn";

const MINUTE_MS = 60_000;
const OVERDUE_HINT = "Sigue Programado y ya pasó su fecha de publicación";

function subscribeMinute(onChange: () => void) {
  const id = window.setInterval(onChange, MINUTE_MS / 4);
  return () => window.clearInterval(id);
}

/** Minuto actual (se actualiza solo, sin recargar); null en el servidor para no desincronizar la hidratación. */
function useCurrentMinute(): number | null {
  return useSyncExternalStore(
    subscribeMinute,
    () => Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS,
    () => null
  );
}

interface OverdueScheduleProps {
  statusKey: string | null | undefined;
  date: string | null | undefined;
  time: string | null | undefined;
  /** icon: chips del mes · badge: junto al estado · notice: aviso completo en la publicación. */
  variant?: "icon" | "badge" | "notice";
  /** notice: quien puede editar ve además qué hacer. */
  canEdit?: boolean;
  className?: string;
}

/** Advertencia de publicación Programada cuya fecha y hora ya pasaron. No cambia el estado; si no aplica, no muestra nada. */
export function OverdueSchedule({ statusKey, date, time, variant = "badge", canEdit = false, className }: OverdueScheduleProps) {
  const now = useCurrentMinute();
  if (now === null || !isScheduledOverdue(statusKey, date, time, now)) return null;

  if (variant === "notice") {
    return (
      <p
        role="status"
        className={cn("flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700", className)}
      >
        <AlertTriangle className="mt-px size-3.5 shrink-0" />
        <span>
          <strong className="font-semibold">Fecha vencida.</strong> {OVERDUE_HINT}
          {canEdit ? ": verificá si se publicó y actualizá el estado o la fecha." : "."}
        </span>
      </p>
    );
  }
  return (
    <span
      title={OVERDUE_HINT}
      aria-label={`Fecha vencida. ${OVERDUE_HINT}`}
      role="img"
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-full border border-red-200 bg-red-50 font-semibold text-red-700",
        variant === "icon" ? "p-px" : "px-1.5 py-px text-[10px] leading-4",
        className
      )}
    >
      <AlertTriangle className={variant === "icon" ? "size-2.5" : "size-3"} />
      {variant === "badge" && "Vencida"}
    </span>
  );
}
