import { test } from "node:test";
import assert from "node:assert/strict";
import { armarBorradoresCon, listarBorradoresCon, aprobarBorradorCon, descartarBorradorCon } from "../lib/borradores-servidor.mjs";
import { prepararPagoCon } from "../lib/pagos-servidor.mjs";
import { falso } from "./_supabase-falso.mjs";

// Hoy = 1 de enero de 2027 en Reynosa: diciembre ya terminó (mes vencido).
const AHORA = new Date("2027-01-01T18:00:00Z");
const CLIENTE = { id: "c1", folio: "MOR-1", empresa: "4 Hermanos", correo: "x@4h.mx", estado: "activo", requiere_factura: true, dias_credito: 5 };
const FORMA = { id: "f1", cliente_id: "c1", modalidad: "mensual", monto: 1000, recolecciones_semana: 2, forma_pago: "cualquiera",
  nota: "", automatico: true, vale_desde: "2026-12-18T18:00:00Z", creado: "2026-12-18T18:00:00Z" };
const UNICO = { unicos: { borradores_pago: ["cliente_id", "periodo_desde"], movimientos_saldo: ["clave_envio"] } };

function base({ clientes = [CLIENTE], formas = [FORMA], pagos = [], borradores = [], solicitudes = [] } = {}, errores = {}) {
  return falso({
    clientes, formas_cobro: formas, movimientos_saldo: pagos, borradores_pago: borradores, solicitudes_recoleccion: solicitudes,
  }, errores, UNICO);
}

function contexto(sb, cambios = {}) {
  const llamadas = { correo: [], correoOficina: [], push: [], anotar: [] };
  const deps = {
    ahora: () => AHORA,
    hayResend: () => true,
    correoPagoGenerado: async (d) => { llamadas.correo.push(d); },
    correoBorradoresListos: async (d) => { llamadas.correoOficina.push(d); },
    usuariosClienteDe: async () => ["u1"],
    usuariosOficina: async () => ["dueno"],
    tokensDeUsuarios: async (_sb, ids) => ids.map((i) => `ExponentPushToken[${i}]`),
    enviarPush: async (tokens, mensaje) => { llamadas.push.push({ tokens, mensaje }); return { enviadas: tokens.length, fallidas: 0 }; },
    log: { error() {}, warn() {}, info() {} },
    ...cambios,
  };
  return { ctx: { sb, anotar: async (a) => { llamadas.anotar.push(a); }, actor: { id: "dueno", correo: "d@m.mx" }, deps }, llamadas };
}

test("arma el borrador de diciembre de un mensual prendido, con IVA, y avisa a la oficina", async () => {
  const sb = base();
  const { ctx, llamadas } = contexto(sb);
  const r = await armarBorradoresCon(ctx);
  assert.equal(r.ok, true);
  assert.equal(r.creados.length, 1);
  const [b] = sb.db.borradores_pago;
  assert.equal(b.periodo_desde, "2026-12-01");
  assert.equal(b.periodo_hasta, "2026-12-31");
  assert.equal(b.estado, "por-aprobar");
  assert.equal(Number(b.subtotal), 1000);
  assert.equal(Number(b.iva), 160);
  assert.equal(Number(b.monto), 1160);
  assert.equal(llamadas.correoOficina.length, 1);
  assert.equal(llamadas.correoOficina[0].n, 1);
  assert.equal(llamadas.push.length, 1);
  assert.match(llamadas.push[0].mensaje.cuerpo, /1 pago/);
  assert.equal(llamadas.correo.length, 0, "el cliente NO se entera de un borrador");
  assert.equal(sb.db.movimientos_saldo.length, 0, "un borrador no es un cargo");
});

test("no arma nada si el interruptor está apagado", async () => {
  const sb = base({ formas: [{ ...FORMA, automatico: false }] });
  const { ctx, llamadas } = contexto(sb);
  const r = await armarBorradoresCon(ctx);
  assert.equal(r.creados.length, 0);
  assert.equal(sb.db.borradores_pago.length, 0);
  assert.equal(llamadas.push.length + llamadas.correoOficina.length, 0);
});

test("ni a un cliente dado de baja", async () => {
  const sb = base({ clientes: [{ ...CLIENTE, estado: "baja" }] });
  const { ctx } = contexto(sb);
  assert.equal((await armarBorradoresCon(ctx)).creados.length, 0);
});

test("ni si un pago manual ya cubrió diciembre", async () => {
  const sb = base({ pagos: [{ id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", periodo_desde: "2026-12-01", periodo_hasta: "2026-12-31" }] });
  const { ctx } = contexto(sb);
  assert.equal((await armarBorradoresCon(ctx)).creados.length, 0);
});

test("correr dos veces no duplica ni vuelve a avisar", async () => {
  const sb = base();
  const { ctx, llamadas } = contexto(sb);
  await armarBorradoresCon(ctx);
  const r2 = await armarBorradoresCon(ctx);
  assert.equal(r2.creados.length, 0);
  assert.equal(sb.db.borradores_pago.length, 1);
  assert.equal(llamadas.push.length, 1);
});

test("dos corridas a la vez: el choque con la llave única se cuenta como omitido, no como error", async () => {
  const sb = base({ borradores: [] });
  // Simula que otra corrida metió el borrador entre la lectura y el insert.
  const original = sb.from;
  sb.from = (t) => {
    const q = original(t);
    if (t !== "borradores_pago") return q;
    return { ...q, insert: (v) => { sb.db.borradores_pago.push({ id: "otro", ...v }); return original(t).insert(v); } };
  };
  const { ctx } = contexto(sb);
  const r = await armarBorradoresCon(ctx);
  assert.equal(r.creados.length, 0);
  assert.equal(r.omitidos, 1);
  assert.equal(r.errores.length, 0);
});

test("por recolección sin recolecciones queda descartado solo y no avisa", async () => {
  const sb = base({ formas: [{ ...FORMA, modalidad: "por-recoleccion", monto: 350 }] });
  const { ctx, llamadas } = contexto(sb);
  const r = await armarBorradoresCon(ctx);
  assert.equal(r.creados.length, 0);
  const [b] = sb.db.borradores_pago;
  assert.equal(b.estado, "descartado");
  assert.equal(b.motivo, "Sin recolecciones en el periodo");
  assert.equal(llamadas.push.length + llamadas.correoOficina.length, 0);
});

test("por recolección cuenta las completadas del mes", async () => {
  const solicitudes = [
    { folio: "R1", cliente_id: "c1", estado: "completada", fecha_pedida: "2026-12-03", fecha_confirmada: "2026-12-03" },
    { folio: "R2", cliente_id: "c1", estado: "completada", fecha_pedida: "2026-12-10", fecha_confirmada: null },
    { folio: "R3", cliente_id: "c1", estado: "completada", fecha_pedida: "2027-01-01", fecha_confirmada: null },
  ];
  const sb = base({ formas: [{ ...FORMA, modalidad: "por-recoleccion", monto: 350 }], solicitudes });
  const { ctx } = contexto(sb);
  await armarBorradoresCon(ctx);
  const [b] = sb.db.borradores_pago;
  assert.equal(b.recolecciones, 2);
  assert.equal(Number(b.subtotal), 700);
});

test("un cliente que falla no detiene a los demás", async () => {
  const otro = { ...CLIENTE, id: "c2", folio: "MOR-2" };
  const sb = base({ clientes: [CLIENTE, otro], formas: [FORMA, { ...FORMA, id: "f2", cliente_id: "c2" }] });
  const original = sb.from;
  sb.from = (t) => {
    if (t !== "solicitudes_recoleccion") return original(t);
    const q = original(t);
    return { select: () => { const c = q.select(); const eq = c.eq.bind(c);
      c.eq = (col, v) => (col === "cliente_id" && v === "c1" ? Object.assign(c, { then: (ok) => ok({ data: null, error: { message: "se cayó" } }) }) : eq(col, v));
      return c; } };
  };
  const { ctx } = contexto(sb);
  const r = await armarBorradoresCon(ctx);
  assert.equal(r.errores.length, 1);
  assert.equal(r.creados.length, 1);
  assert.equal(sb.db.borradores_pago[0].cliente_id, "c2");
});

test("listarBorradoresCon trae solo los por aprobar, con su cliente", async () => {
  const sb = base({ borradores: [
    { id: "b1", cliente_id: "c1", estado: "por-aprobar", periodo_desde: "2026-12-01", periodo_hasta: "2026-12-31", monto: 1160, creado: "2027-01-01T12:00:00Z" },
    { id: "b2", cliente_id: "c1", estado: "descartado", periodo_desde: "2026-11-01", periodo_hasta: "2026-11-30", monto: 0, creado: "2026-12-01T12:00:00Z" },
  ] });
  const r = await listarBorradoresCon(contexto(sb).ctx);
  assert.equal(r.ok, true);
  assert.deepEqual(r.borradores.map((b) => b.id), ["b1"]);
  assert.equal(r.borradores[0].cliente.empresa, "4 Hermanos");
});

const BORRADOR = { id: "3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b", cliente_id: "c1", estado: "por-aprobar", modalidad: "mensual",
  periodo_desde: "2026-12-01", periodo_hasta: "2026-12-31", subtotal: 1000, iva: 160, monto: 1160, recolecciones: 8,
  detalle: {}, creado: "2027-01-01T12:00:00Z" };
const ENTRADA = { concepto: "Servicio de recolección · diciembre", subtotal: 1000, fecha_limite: "2027-01-06" };

test("aprobar crea el pago con clave = borrador.id y deja el borrador aprobado con su pago", async () => {
  const sb = base({ borradores: [{ ...BORRADOR }] });
  const { ctx, llamadas } = contexto(sb);
  const r = await aprobarBorradorCon(ctx, { borradorId: BORRADOR.id, entrada: ENTRADA });
  assert.equal(r.ok, true, r.motivo);
  const [pago] = sb.db.movimientos_saldo;
  assert.equal(pago.clave_envio, BORRADOR.id);
  assert.equal(pago.periodo_desde, "2026-12-01");
  assert.equal(pago.periodo_hasta, "2026-12-31");
  assert.equal(Number(pago.monto), 1160);
  assert.equal(sb.db.borradores_pago[0].estado, "aprobado");
  assert.equal(sb.db.borradores_pago[0].pago_id, pago.id);
  assert.equal(llamadas.correo.length, 1, "al cliente le llega igual que con Generar pago");
  assert.ok(llamadas.anotar.some((a) => a.accion === "borrador_aprobado"));
});

test("aprobar dos veces no crea otro pago", async () => {
  const sb = base({ borradores: [{ ...BORRADOR }] });
  const { ctx } = contexto(sb);
  await aprobarBorradorCon(ctx, { borradorId: BORRADOR.id, entrada: ENTRADA });
  const r2 = await aprobarBorradorCon(ctx, { borradorId: BORRADOR.id, entrada: ENTRADA });
  assert.equal(r2.ok, true);
  assert.equal(r2.yaEstaba, true);
  assert.equal(sb.db.movimientos_saldo.length, 1);
});

test("si el pago ya se creó pero el borrador no se marcó, reintentar lo liga sin duplicar", async () => {
  const sb = base({ borradores: [{ ...BORRADOR }] }, { "borradores_pago:update": "se cayó la red" });
  const { ctx } = contexto(sb);
  const r1 = await aprobarBorradorCon(ctx, { borradorId: BORRADOR.id, entrada: ENTRADA });
  assert.equal(r1.ok, false);
  assert.equal(sb.db.movimientos_saldo.length, 1);
  const sb2 = falso({ ...sb.db }, {}, UNICO);
  const r2 = await aprobarBorradorCon(contexto(sb2).ctx, { borradorId: BORRADOR.id, entrada: ENTRADA });
  assert.equal(r2.ok, true, r2.motivo);
  assert.equal(sb2.db.movimientos_saldo.length, 1);
  assert.equal(sb2.db.borradores_pago[0].estado, "aprobado");
});

test("aprobar un descartado se niega", async () => {
  const sb = base({ borradores: [{ ...BORRADOR, estado: "descartado", motivo: "x" }] });
  const r = await aprobarBorradorCon(contexto(sb).ctx, { borradorId: BORRADOR.id, entrada: ENTRADA });
  assert.equal(r.ok, false);
  assert.equal(sb.db.movimientos_saldo.length, 0);
});

test("descartar pide motivo y luego lo deja descartado", async () => {
  const sb = base({ borradores: [{ ...BORRADOR }] });
  const { ctx, llamadas } = contexto(sb);
  assert.equal((await descartarBorradorCon(ctx, { borradorId: BORRADOR.id, motivo: "  " })).ok, false);
  assert.equal(sb.db.borradores_pago[0].estado, "por-aprobar");
  const r = await descartarBorradorCon(ctx, { borradorId: BORRADOR.id, motivo: "Ya se cobró en efectivo" });
  assert.equal(r.ok, true);
  assert.equal(sb.db.borradores_pago[0].estado, "descartado");
  assert.equal(sb.db.borradores_pago[0].motivo, "Ya se cobró en efectivo");
  assert.ok(llamadas.anotar.some((a) => a.accion === "borrador_descartado"));
});

test("prepararPagoCon con borrador propone su periodo y avisa si cambió la forma de cobro", async () => {
  const nueva = { ...FORMA, id: "f9", monto: 1500, vale_desde: "2027-01-01T15:00:00Z", creado: "2027-01-01T15:00:00Z" };
  const sb = base({ formas: [FORMA, nueva], borradores: [{ ...BORRADOR }] });
  const r = await prepararPagoCon(contexto(sb).ctx, { clienteId: "c1", borradorId: BORRADOR.id });
  assert.equal(r.ok, true, r.motivo);
  assert.deepEqual(r.periodo, { desde: "2026-12-01", hasta: "2026-12-31" });
  assert.equal(r.borrador.id, BORRADOR.id);
  assert.deepEqual(r.cambioForma, { antes: 1000, ahora: 1500 });
  assert.equal(r.propuesta.subtotal, 1500);

  const sin = base({ borradores: [{ ...BORRADOR, subtotal: 900 }] });
  const r2 = await prepararPagoCon(contexto(sin).ctx, { clienteId: "c1", borradorId: BORRADOR.id });
  assert.equal(r2.cambioForma, null);
  assert.equal(r2.propuesta.subtotal, 900);
  assert.equal(r2.propuesta.fechaLimite, "2027-01-06", "la fecha límite se cuenta desde el día que se aprueba");
});

test("correoBorradoresListos: a la oficina, con el número, los clientes escapados y el botón a Saldos", async () => {
  const { correoBorradoresListos } = await import("../lib/correo.js");
  const viejo = globalThis.fetch;
  let enviado;
  globalThis.fetch = async (_url, op) => { enviado = JSON.parse(op.body); return { ok: true, json: async () => ({ id: "x" }) }; };
  try {
    await correoBorradoresListos({ n: 2, clientes: [
      { empresa: "4 Hermanos <b>", folio: "MOR-1", periodo: "diciembre", monto: 1160 },
      { empresa: "Dos", folio: "MOR-2", periodo: "diciembre", monto: 500 },
    ] });
  } finally { globalThis.fetch = viejo; }
  assert.match(enviado.subject, /2 pagos automáticos por aprobar/);
  assert.match(enviado.html, /4 Hermanos &lt;b&gt;/);
  assert.match(enviado.html, /\/admin\/saldos/);
  assert.equal(enviado.to.length, 1);
});

// ------------------------------------------------ revisión final
test("con más filas que el tope de Supabase no toma una forma vieja: el cliente que apagó el interruptor no recibe borrador", async () => {
  const otras = Array.from({ length: 5 }, (_, i) => ({ ...FORMA, id: `x${i}`, cliente_id: `otro${i}`, automatico: false }));
  const apagada = { ...FORMA, id: "f2", automatico: false, vale_desde: "2026-12-20T18:00:00Z", creado: "2026-12-20T18:00:00Z" };
  const sb = falso({
    clientes: [CLIENTE], formas_cobro: [FORMA, ...otras, apagada], movimientos_saldo: [], borradores_pago: [], solicitudes_recoleccion: [],
  }, {}, { ...UNICO, tope: 3 });
  const r = await armarBorradoresCon(contexto(sb).ctx);
  assert.equal(r.creados.length, 0);
  assert.equal(sb.db.borradores_pago.length, 0);
});

test("con más pagos que el tope, un pago manual que ya cubrió diciembre sigue contando", async () => {
  const ajenos = Array.from({ length: 5 }, (_, i) => ({ id: `a${i}`, cliente_id: `otro${i}`, tipo: "cargo", pago_estado: "pagado", periodo_hasta: "2026-12-31" }));
  const suyo = { id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", periodo_desde: "2026-12-01", periodo_hasta: "2026-12-31" };
  const sb = falso({
    clientes: [CLIENTE], formas_cobro: [FORMA], movimientos_saldo: [...ajenos, suyo], borradores_pago: [], solicitudes_recoleccion: [],
  }, {}, { ...UNICO, tope: 3 });
  assert.equal((await armarBorradoresCon(contexto(sb).ctx)).creados.length, 0);
});

test("aprobar y descartar firman quién lo resolvió (la llave de servicio no trae sesión)", async () => {
  const sb = base({ borradores: [{ ...BORRADOR }, { ...BORRADOR, id: "b-2", periodo_desde: "2026-11-01" }] });
  const { ctx } = contexto(sb);
  await aprobarBorradorCon(ctx, { borradorId: BORRADOR.id, entrada: ENTRADA });
  await descartarBorradorCon(ctx, { borradorId: "b-2", motivo: "ya se cobró" });
  assert.equal(sb.db.borradores_pago[0].resuelto_por, "dueno");
  assert.equal(sb.db.borradores_pago[1].resuelto_por, "dueno");
});
