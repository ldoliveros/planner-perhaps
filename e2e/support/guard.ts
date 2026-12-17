/**
 * Protección de la suite E2E: SOLO se ejecuta contra la app local apuntada al proyecto Supabase de QA.
 *
 * Se aplica en dos momentos:
 * 1. Al cargar playwright.config.ts (`assertQaConfig`): antes de levantar o reutilizar ningún servidor.
 *    - baseURL tiene que ser local (localhost / 127.0.0.1 / [::1]);
 *    - `.env.development.local` tiene que apuntar a QA, y sus claves JWT no pueden ser de otro proyecto;
 *    - ninguna variable de entorno del proceso puede pisar la URL de Supabase con otro proyecto (Next prioriza
 *      process.env sobre los archivos .env), y no puede aparecer el identificador de producción en ellas.
 * 2. En global-setup (`assertRunningAppIsQa`): la app que responde en baseURL (puede ser un servidor ya levantado)
 *    tiene que tener embebida la URL de QA y no la de producción. Se verifica leyendo sus bundles de cliente.
 *
 * Si cualquier comprobación falla, la suite aborta antes de crear sesiones o datos. Nunca imprime claves.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const QA_REF = "wxkbkdoaohywqabmyqjk";
export const PROD_REF = "mglbzsysgsdrsbqlovwd";
const ROOT = resolve(__dirname, "..", "..");
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function fail(reason: string): never {
  throw new Error(`E2E abortado (protección QA): ${reason}`);
}

function readDevEnv(): Record<string, string> {
  let text = "";
  try {
    text = readFileSync(join(ROOT, ".env.development.local"), "utf8");
  } catch {
    fail("no existe .env.development.local (la app local de QA).");
  }
  return Object.fromEntries(
    text
      .split(/\r?\n/)
      .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
      .filter((m): m is RegExpMatchArray => Boolean(m))
      .map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")])
  );
}

/** `ref` de una clave con formato JWT (anon / service_role legacy); undefined para claves opacas. */
function jwtRef(key: string): string | undefined {
  const parts = key.split(".");
  if (parts.length !== 3) return undefined;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).ref;
  } catch {
    return undefined;
  }
}

export function assertQaConfig(baseURL: string) {
  let host: string;
  try {
    host = new URL(baseURL).hostname;
  } catch {
    fail("baseURL inválida.");
  }
  if (!LOCAL_HOSTS.has(host)) fail(`baseURL tiene que ser local (es ${host}).`);

  const env = readDevEnv();
  if (env.NEXT_PUBLIC_SUPABASE_URL !== `https://${QA_REF}.supabase.co`) {
    fail(".env.development.local no apunta al proyecto de QA.");
  }
  for (const name of ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]) {
    const value = env[name];
    if (!value) fail(`.env.development.local no define ${name}.`);
    const ref = jwtRef(value);
    if (value.includes(PROD_REF) || (ref && ref !== QA_REF)) fail(`${name} no es una clave del proyecto de QA.`);
  }

  for (const [name, value] of Object.entries(process.env)) {
    if (!value) continue;
    if (value.includes(PROD_REF)) fail(`la variable de entorno ${name} menciona el proyecto de producción.`);
    if (/SUPABASE_URL$/.test(name) && value !== `https://${QA_REF}.supabase.co`) {
      fail(`la variable de entorno ${name} apunta a otro proyecto (Next la usaría en vez de .env.development.local).`);
    }
  }
}

/** La app que responde en baseURL embebe la URL de Supabase de QA (y no la de producción). */
export async function assertRunningAppIsQa(baseURL: string) {
  assertQaConfig(baseURL);
  const page = await fetch(new URL("/login", baseURL)).then((r) => r.text());
  const scripts = [...page.matchAll(/<script[^>]+src="([^"]+\.js[^"]*)"/g)].map((m) => new URL(m[1], baseURL).toString());
  let sawQa = page.includes(`${QA_REF}.supabase.co`);
  for (const src of scripts) {
    const js = await fetch(src).then((r) => r.text());
    if (js.includes(PROD_REF)) fail("la app en baseURL contiene el proyecto de producción.");
    sawQa ||= js.includes(`${QA_REF}.supabase.co`);
  }
  if (page.includes(PROD_REF)) fail("la app en baseURL contiene el proyecto de producción.");
  if (!sawQa) fail("no se pudo confirmar que la app en baseURL use el proyecto de QA.");
}
