# E2E (Playwright) — solo QA

Pruebas de navegador del Planner contra la app local apuntada al proyecto de QA (`planner-qa-v16`,
`.env.development.local`). Nunca contra producción: `e2e/support/qa.ts` aborta si el entorno no es QA.

```
npm run test:e2e                         # suite completa (levanta `next dev` en :3001 si no está corriendo)
npx playwright test e2e/scheduled/02-staff.spec.ts   # un archivo
E2E_KEEP_DATA=1 npm run test:e2e         # conserva los datos E2E al terminar, para revisarlos
npx playwright show-report e2e/.report   # reporte HTML (trazas y capturas de los fallos)
```

Usa el Chrome instalado (`channel: "chrome"`), sin descargar navegadores.

## Protección: solo QA

`support/guard.ts` aborta la suite antes de crear sesiones o datos si:
- `baseURL` no es local;
- `.env.development.local` no apunta al proyecto de QA o sus claves JWT son de otro proyecto;
- alguna variable de entorno del proceso menciona el proyecto de producción o pisa la URL de Supabase (Next la usaría
  en lugar del archivo);
- la app que responde en `baseURL`, aunque sea un servidor ya levantado, no tiene embebida la URL de QA o contiene la
  de producción.

La primera comprobación corre al cargar `playwright.config.ts` y la última en `global-setup.ts`. Las sesiones, trazas y
reportes (`e2e/.auth/`, `e2e/.results/`, `e2e/.report/`) están en `.gitignore`: nunca se commitean.

## Cómo funciona

- **Sesiones** (`global-setup.ts`): Super Admin, Account Manager y Client User de QA entran con un enlace de acceso de
  un solo uso generado y verificado localmente con la service key de QA. No envía emails ni cambia contraseñas. Las
  cookies quedan en `e2e/.auth/` (ignorado por git).
- **Datos**: publicaciones con prefijo `E2E ` y un id de corrida, dentro de QA Sandbox. Se borran al empezar y al
  terminar (`global-teardown.ts`), con sus comentarios y avisos. El permiso Lector/Editor del usuario cliente QA vuelve
  al valor que tenía.
- **Agenda diaria**: `05-daily-agenda.spec.ts` corre la lógica de la Edge Function en dryRun con
  `supabase/qa/v1.6/agenda/agenda-qa-dryrun.mjs`, que bloquea toda salida fuera de QA y toda escritura (sin emails).
- Los specs corren en orden y en serie (`workers: 1`): cada uno parte del estado que deja el anterior.

## Cobertura actual (`e2e/scheduled/`, estado Programado)

| Spec | Qué verifica |
|---|---|
| `01-views` | Inicio (indicador, vencidas, enlace filtrado), Tablero (6 columnas en orden), Mes, Semana, Día y Lista; Inicio, Lista y Mes en mobile; advertencia Vencida solo cuando corresponde |
| `02-staff` | Transiciones desde y hacia cada estado con historial y avisos; editar una Programada (sigue Programada, sin aviso); crear en Programado; filtro por estado y buscador; drag & drop en el Tablero |
| `03-client-permissions` | Lector: ve y no edita (interfaz, Tablero y API/RLS). Super Admin da Editor desde Administrar clientes. Editor: programa sin Aprobado entre las opciones, avisa al equipo, editar mantiene Programado |
| `04-collaboration` | Comentarios y reacciones en una Programada; notificaciones en tiempo real en ambos sentidos (staff → cliente y cliente → AM) |
| `05-daily-agenda` | Agenda de AM y SA con datos reales: sección "Publicaciones programadas para hoy", fuera de pendientes, sin envío |

## Pendientes conocidos (fuera del alcance de Programado)

- **Reescritura de URL al cargar el Planner** (registrado el 2026-12-17, sin investigar): el Planner normaliza la URL
  al cargar (quita `?status=`, `?date=` de hoy). Un clic sobre una publicación justo en ese instante a veces no abría
  el modal. `support/ui.ts` (`openPublication`) lo evita esperando y reintentando el clic. No se reprodujo de forma
  aislada ni afecta a Programado. Queda para un desarrollo posterior.

Para una funcionalidad nueva: agregar una carpeta en `e2e/` y reutilizar `support/qa.ts` (sesiones, datos, consultas)
y `support/ui.ts` (URLs del Planner, tarjetas, menú `•••`, modal de publicación).
