import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * La tarea de los pagos automáticos (db/036) arma cobros: si quedara abierta,
 * cualquiera podría disparar borradores. Se revisa el código (la ruta importa
 * piezas de Next que node --test no carga).
 */
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const leer = (r) => fs.readFileSync(path.join(WEB, r), "utf8");

test("la ruta exige CRON_SECRET y compara la cabecera Bearer", () => {
  const ruta = leer("app/api/tareas/borradores-pago/route.js");
  assert.match(ruta, /!process\.env\.CRON_SECRET \|\|/);
  assert.match(ruta, /`Bearer \$\{process\.env\.CRON_SECRET\}`/);
  assert.match(ruta, /status: 401/);
  assert.match(ruta, /armarBorradoresCon/);
});

test("vercel.json corre la tarea cada día a las 12:00 UTC (6 am de Reynosa)", () => {
  const { crons } = JSON.parse(leer("vercel.json"));
  assert.ok(crons.some((c) => c.path === "/api/tareas/borradores-pago" && c.schedule === "0 12 * * *"));
  assert.ok(crons.some((c) => c.path === "/api/tareas/purgar-empleo"), "la tarea de antes sigue");
});

test("aprobar y descartar piden la sección Clientes; la forma de cobro manda el interruptor", () => {
  const acc = leer("app/acciones-cobro.js");
  for (const f of ["listarBorradoresAccion", "aprobarBorradorAccion", "descartarBorradorAccion"]) {
    const cuerpo = acc.slice(acc.indexOf(`export async function ${f}`));
    assert.match(cuerpo.slice(0, 300), /puerta\("clientes"\)/, f);
  }
});
