# Runbook de despliegue — estado "Programado" (producción)

Rama `feature/scheduled-status`. Todo paso marcado 🔒 requiere la autorización explícita del usuario y lo ejecuta (o
lo confirma) el usuario. Producción: proyecto `mglbzsysgsdrsbqlovwd`, Netlify con publicación manual.

Contenido:
- Migración `20261214000001_scheduled_status.sql`, la n.º 44, después de `20261126000004`. Agrega la fila `scheduled`
  a `statuses`, entre Aprobado y Publicado: corre `sort_order` de Publicado y Descartado. También agrega el tipo de
  aviso `scheduled` y reemplaza `comments_open_for_status`, `set_comment_reaction`, `notification_rank` y
  `notify_publication_change` con la misma firma y los mismos grants. No toca publicaciones, RLS ni emails.
- App (Next): Programado en Inicio, Tablero (6 columnas), Mes, Semana, Día, Lista, buscador, notificaciones y aviso de
  "Vencida". El aviso es solo visual: el estado nunca cambia solo.
- `daily-agenda`: agrega la sección "Publicaciones programadas para hoy", que no cuenta como pendiente. Funciona igual
  con o sin el estado Programado en la base.

## Orden

**migración → app → `daily-agenda`**, en la misma ventana y sin pausas largas entre los pasos.

Con la base nueva y la app vieja, los selectores ya ofrecen Programado, pero el Tablero no tiene esa columna: las
tarjetas Programadas no se ven ahí hasta publicar la app. La app nueva con la base vieja no se prueba ni se publica.

Ventana sugerida: cualquier día hábil entre las 09:00 y las 18:00 (hora de Argentina). Evitar los minutos cercanos al
cron de la agenda (08:00, job `daily-agenda-08-00-art`).

## 1. Verificaciones previas (solo lectura)

| Paso | Comando / acción | Resultado esperado |
|---|---|---|
| 1.1 | Revisar el PR `feature/scheduled-status` → `main` (sin `.claude/launch.json`) | Solo cambios de Programado y la suite E2E |
| 1.2 | `supabase.cmd migration list` (CLI enlazado a producción) | 43 aplicadas; la única pendiente es `20261214000001` |
| 1.3 | `supabase.cmd db push --dry-run` | Lista SOLO `20261214000001_scheduled_status.sql` |
| 1.4 🔒 | Backup manual (procedimiento de `supabase/rollback/v1.6/DEPLOY_RUNBOOK.md` §6) | Dump verificado, guardado fuera del repo |
| 1.5 | Netlify: anotar el ID del deploy publicado actual (`main@3b60609`) | Es el destino de la reversión A |

## 2. Migración 🔒

`supabase.cmd db push`. Es atómica: si falla, no queda nada aplicado. Si la base no está en el estado esperado, se
detiene sola (guard inicial).

Verificación:
- `supabase.cmd migration list` muestra 44.
- `select key, label, sort_order from statuses order by sort_order;` →
  `draft, in_review, approved, scheduled, published, discarded`, con Programado entre Aprobado y Publicado.
- Ninguna publicación cambió: `select count(*) from publications where status_id = (select id from statuses where key = 'scheduled');` → 0.

## 3. App 🔒

1. Merge del PR a `main`.
2. Netlify construye el deploy. Publicarlo a mano, enseguida después del paso 2.
3. Si cambia el runtime, verificar que el de Netlify Functions siga en Node >= 24.22.1 (registro `INIT_START`).

## 4. `daily-agenda` 🔒

1. **Antes de desplegar**, la verificación de credencial del cron de `supabase/rollback/v1.6/DEPLOY_RUNBOOK.md` §8.3.
   `index.ts` no cambia: la autenticación es la misma de la versión en producción.
2. `supabase.cmd functions deploy daily-agenda --project-ref mglbzsysgsdrsbqlovwd`.
3. `supabase.cmd functions list --project-ref mglbzsysgsdrsbqlovwd` → versión nueva, `ACTIVE`, `verify_jwt=false`.
4. Opcional, solo con autorización: dryRun con un usuario REAL de producción, siguiendo el procedimiento de §8.4 del
   runbook de v1.6. Body `{"testUserId": "<id>", "dryRun": true}`. Nunca sin `testUserId`, porque eso es la corrida
   general a todos los destinatarios. No envía emails ni escribe en `daily_agenda_log`.
5. Al día siguiente, después de las 08:00: `daily_agenda_log` con envíos `sent` y sin `failed`.

## 5. Smoke en producción (después de 3)

La suite Playwright NO corre contra producción (está bloqueada). Este smoke es manual, con el cliente `QA Sandbox` del
proyecto de producción y una publicación temporal que se borra al terminar.

1. Inicio: aparece el indicador Programadas.
2. Tablero: 6 columnas (Borrador, En revisión, Aprobado, Programado, Publicado, Descartado).
3. Crear una publicación temporal en QA Sandbox y pasarla a Programado desde el `•••` → toast "Estado actualizado a
   Programado". En Lista y Mes se ve con su color.
4. Con fecha de ayer, aparece "Vencida". Al cambiar la fecha a hoy, la marca desaparece.
5. Comentar y reaccionar en la Programada.
6. Borrar la publicación temporal.
7. Revisar los registros de Netlify y Supabase: sin errores nuevos.

## 6. Reversión

Detalle en `README.md` de esta carpeta. Siempre Netlify primero y después la base.

| Situación | Qué hacer |
|---|---|
| Falla la app, la base está bien | **A.** Netlify: publicar el deploy anotado en 1.5. Programado sigue en los selectores y esas tarjetas no se ven en el Tablero hasta volver a la app nueva. |
| Hay que quitar el estado y nadie lo usó | **B.** A + `rollback.sql`, que se detiene si encuentra publicaciones o historial con Programado. Después `supabase.cmd migration repair 20261214000001 --status reverted`. |
| Hay que quitar el estado y ya hay Programadas | **C.** Backup, guardar la lista de Programadas, A + `rollback_in_use.sql`, y después el mismo `migration repair`. Cada publicación vuelve a su estado anterior sin avisar a nadie. Se pierden los pasos por Programado del historial y sus avisos. |
| Falla la migración | No queda nada aplicado (es atómica). No publicar la app y revisar el error. |
| Falla el deploy de `daily-agenda` | La versión anterior sigue activa: reintentar o dejarla. Es compatible con la base nueva y no muestra la sección de programadas. Para volver atrás: desplegar `daily-agenda` desde `main@3b60609`. |

Ensayado en QA: B y C reales (`qa-db.mjs revert-scheduled-status`) y dentro de transacciones revertidas (suite
`scheduled-rollback`).

## 7. Validación hecha en QA (2026-12-17)

- Migración aplicada en QA. Suites de base (revertidas): `notification-rules`, `scheduled-rollback`, `core`,
  `comments-status` y `client-editors`, todas OK.
- `agenda-checks.mjs`: 19/19. `next build`, `tsc` y `eslint` OK; en `daily-agenda` quedan los mismos problemas que
  en `main`.
- E2E Playwright (`npm run test:e2e`): 27/27 contra QA.
- `daily-agenda` desplegada en QA (versión 5). El código descargado de QA es idéntico al del repo. La autenticación
  rechaza sin credencial, anon, JWT inválido y service_role legacy (401).
- Sin probar en QA (decisión del usuario: QA sin `RESEND_API_KEY`/`SITE_URL`):
  - el dryRun de la función desplegada;
  - el envío real.

  La misma lógica se probó en dryRun contra la base de QA (`agenda-qa-dryrun.mjs` y spec `05-daily-agenda`).
