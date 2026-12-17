# Estado "Programado" — despliegue y reversión

Migración: `20261214000001_scheduled_status.sql`. Agrega el estado `scheduled` entre Aprobado y Publicado, el tipo de
aviso `scheduled`, y reemplaza `comments_open_for_status`, `set_comment_reaction`, `notification_rank` y
`notify_publication_change` (misma firma y grants). No modifica publicaciones existentes.

Plan completo de producción (verificaciones, pasos, smoke y reversión): `DEPLOY_RUNBOOK.md`.

Orden: migración → app → `daily-agenda`. La función nueva tolera una base sin Programado. Con la base nueva, la app
anterior ya ofrece Programado en los selectores pero el Tablero no tiene esa columna: publicar la app enseguida.

## Reversión

| Situación | Qué hacer | Qué se pierde |
|---|---|---|
| Falla la app, la base está bien | **A.** Solo Netlify: publicar el deploy anterior | Nada. Programado sigue en los selectores; en el Tablero esas tarjetas no se ven hasta volver a la app nueva |
| Nadie usó Programado | **B.** Netlify y después `rollback.sql` | Nada. Se detiene solo si encuentra publicaciones o historial con Programado |
| Ya hay publicaciones Programadas y hay que quitar el estado | **C.** Netlify y después `rollback_in_use.sql` | Los pasos por Programado en el historial de estados y sus avisos. "Comentarios y actividad" se conserva |

C devuelve cada publicación a su estado anterior a Programado (Aprobado con contenido cambiado después → En revisión;
creada directamente Programada → Borrador), sin avisar a nadie. Antes de usarlo: backup, y guardar la lista de
publicaciones Programadas. `daily-agenda` no hace falta revertirla.

Después de B o C: `migration repair 20261214000001 --status reverted`. Si también hay que revertir las reglas de
notificaciones (`supabase/rollback/notification-rules/`), revertir esto primero.

Ensayo en QA: `node supabase/qa/v1.6/qa-db.mjs revert-scheduled-status --confirm wxkbkdoaohywqabmyqjk [--in-use]` y
después `push` de nuevo. Pruebas: suite `notification-rules` (N28–N36) y `agenda/agenda-checks.mjs`.
