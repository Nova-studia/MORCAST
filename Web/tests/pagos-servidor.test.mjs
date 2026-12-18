import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cobroDeClienteCon, prepararPagoCon, generarPagoCon, reenviarAvisoPagoCon, marcarPagadoCon, cancelarPagoCon,
  guardarFormaCobroCon,
} from "../lib/pagos-servidor.mjs";

/**
 * Supabase falso con tablas en memoria. Entiende los filtros que usa
 * pagos-servidor (eq, neq, in, gte, lte, is/not is null) y deja inyectar
 * errores por "tabla:op".
 */
function falso(tablas = {}, errores = {}) {
  const db = Object.fromEntries(Object.entries(tablas).map(([t, filas]) => [t, filas.map((f) => ({ ...f }))]));
  const ops = [];
  let n = 0;
  const cadena = (tabla, op, valor) => {
    const filtros = [];
    const q = {
      eq(c, v) { filtros.push((f) => f[c] === v); return this; },
      neq(c, v) { filtros.push((f) => f[c] !== v); return this; },
      in(c, v) { filtros.push((f) => v.includes(f[c])); return this; },
      gte(c, v) { filtros.push((f) => f[c] >= v); return this; },
      lte(c, v) { filtros.push((f) => f[c] <= v); return this; },
      is(c, v) { filtros.push((f) => (f[c] ?? null) === v); return this; },
      not(c, o, v) { filtros.push((f) => (f[c] ?? null) !== v); return this; },
      order() { return this; },
      limit() { return this; },
      select() { this._devolver = true; return this; },
      maybeSingle() { this._uno = true; return this; },
      single() { this._uno = true; this._estricto = true; return this; },
      then(ok, mal) {
        ops.push(`${tabla}:${op}`);
        const err = errores[`${tabla}:${op}`];
        if (err) return Promise.resolve({ data: null, error: { message: err } }).then(ok, mal);
        db[tabla] ||= [];
        const pasa = (f) => filtros.every((fn) => fn(f));
        let filas;
        if (op === "select") filas = db[tabla].filter(pasa);
        else if (op === "insert") {
          const nuevas = (Array.isArray(valor) ? valor : [valor]).map((v) => ({ id: `nuevo-${++n}`, creado: "2026-12-18T18:00:00Z", ...v }));
          db[tabla].push(...nuevas);
          filas = nuevas;
        } else if (op === "update") {
          filas = db[tabla].filter(pasa);
          for (const f of filas) Object.assign(f, valor);
        }
        const data = this._uno ? (filas[0] ?? null) : filas;
        const error = this._estricto && !filas.length ? { message: "no rows" } : null;
        return Promise.resolve({ data, error }).then(ok, mal);
      },
    };
    return q;
  };
  return {
    db, ops,
    from: (t) => ({
      select: () => cadena(t, "select"),
      update: (v) => cadena(t, "update", v),
      insert: (v) => cadena(t, "insert", v),
    }),
  };
}

const CLAVE = "3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b";
const ENTRADA = {
  concepto: "Servicio de recolección · 1 al 18 de diciembre de 2026", subtotal: 1000,
  periodo_desde: "2026-12-01", periodo_hasta: "2026-12-18", fecha_limite: "2026-12-25", clave_envio: CLAVE,
};
const CLIENTE = { id: "c1", folio: "MOR-1", empresa: "4 Hermanos", correo: "x@4h.mx", requiere_factura: true, dias_credito: 0 };

function contexto(sb, cambios = {}) {
  const llamadas = { correo: [], push: [], anotar: [] };
  const deps = {
    hayResend: () => true,
    correoPagoGenerado: async (d) => { llamadas.correo.push(d); },
    usuariosClienteDe: async () => ["u1"],
    tokensDeUsuarios: async (_sb, ids) => (ids.length ? ["ExponentPushToken[a]", "ExponentPushToken[b]"] : []),
    enviarPush: async (tokens, mensaje) => { llamadas.push.push({ tokens, mensaje }); return { enviadas: tokens.length, fallidas: 0 }; },
    ahora: () => new Date("2026-12-18T18:00:00Z"),
    log: { error() {} },
    ...cambios,
  };
  const anotar = async (e) => { llamadas.anotar.push(e); };
  return { ctx: { sb, anotar, actor: { id: "yo", correo: "d@t.mx" }, deps }, llamadas };
}

test("generarPagoCon crea el cargo con el IVA del servidor y avisa una vez por correo y push", async () => {
  const sb = falso({ clientes: [CLIENTE] });
  const { ctx, llamadas } = contexto(sb);
  const r = await generarPagoCon(ctx, { clienteId: "c1", entrada: { ...ENTRADA, iva: 0, monto: 1 } });
  assert.equal(r.ok, true);
  const pago = sb.db.movimientos_saldo[0];
  assert.equal(pago.tipo, "cargo");
  assert.equal(pago.estado, "aplicada");
  assert.equal(pago.pago_estado, "pendiente");
  assert.equal(pago.subtotal, 1000);
  assert.equal(pago.iva, 160);
  assert.equal(pago.monto, 1160);
  assert.equal(pago.enviado_por, "yo");
  assert.equal(pago.cliente_id, "c1");
  assert.equal(llamadas.correo.length, 1);
  assert.equal(llamadas.correo[0].correo, "x@4h.mx");
  assert.equal(llamadas.correo[0].total, 1160);
  assert.equal(llamadas.push.length, 1);
  assert.equal(llamadas.push[0].mensaje.datos.tipo, "pago");
  assert.deepEqual(r.avisos, { correo: true, push: 2 });
  assert.ok(pago.avisado_en, "anota cuándo se avisó");
  assert.equal(pago.aviso_error, null);
  assert.equal(llamadas.anotar[0].accion, "pago_generado");
});

test("doble clic: la misma clave_envio no crea otro pago ni vuelve a avisar", async () => {
  const sb = falso({
    clientes: [CLIENTE],
    movimientos_saldo: [{ id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", monto: 1160, clave_envio: CLAVE }],
  }, { "movimientos_saldo:insert": 'duplicate key value violates unique constraint "movimientos_clave_envio_key"' });
  const { ctx, llamadas } = contexto(sb);
  const r = await generarPagoCon(ctx, { clienteId: "c1", entrada: ENTRADA });
  assert.equal(r.ok, true);
  assert.equal(r.yaEstaba, true);
  assert.equal(r.pago.id, "p1");
  assert.equal(llamadas.correo.length, 0);
  assert.equal(llamadas.push.length, 0);
});

test("cliente sin correo ni app: el pago se crea y queda anotado que no se avisó", async () => {
  const sb = falso({ clientes: [{ ...CLIENTE, correo: null }] });
  const { ctx } = contexto(sb, { usuariosClienteDe: async () => [] });
  const r = await generarPagoCon(ctx, { clienteId: "c1", entrada: ENTRADA });
  assert.equal(r.ok, true);
  assert.equal(r.avisos.correo, false);
  assert.equal(r.avisos.push, 0);
  assert.equal(sb.db.movimientos_saldo[0].aviso_error, "No se avisó: el cliente no tiene correo ni app.");
  assert.equal(sb.db.movimientos_saldo[0].avisado_en ?? null, null);
});

test("si Resend falla el pago sigue creado y se guarda qué no salió", async () => {
  const sb = falso({ clientes: [CLIENTE] });
  const { ctx } = contexto(sb, {
    correoPagoGenerado: async () => { throw new Error("Resend 500"); },
    usuariosClienteDe: async () => [],
  });
  const r = await generarPagoCon(ctx, { clienteId: "c1", entrada: ENTRADA });
  assert.equal(r.ok, true);
  assert.equal(r.avisos.correo, false);
  assert.match(sb.db.movimientos_saldo[0].aviso_error, /correo no salió/);
});

test("si el push falla pero el correo sí salió, el aviso queda como parcial", async () => {
  const sb = falso({ clientes: [CLIENTE] });
  const { ctx } = contexto(sb, { enviarPush: async (t) => ({ enviadas: 0, fallidas: t.length }) });
  const r = await generarPagoCon(ctx, { clienteId: "c1", entrada: ENTRADA });
  assert.equal(r.avisos.correo, true);
  assert.equal(r.avisos.push, 0);
  assert.match(sb.db.movimientos_saldo[0].aviso_error, /teléfono/);
  assert.ok(sb.db.movimientos_saldo[0].avisado_en);
});

test("generarPagoCon rechaza datos malos sin escribir nada", async () => {
  const sb = falso({ clientes: [CLIENTE] });
  const { ctx } = contexto(sb);
  const r = await generarPagoCon(ctx, { clienteId: "c1", entrada: { ...ENTRADA, subtotal: 0 } });
  assert.equal(r.ok, false);
  assert.equal((sb.db.movimientos_saldo || []).length, 0);
  assert.equal((await generarPagoCon(ctx, { clienteId: "nadie", entrada: ENTRADA })).ok, false);
});

test("reenviar aviso vuelve a mandar sin crear cargo y limpia el error", async () => {
  const sb = falso({
    clientes: [CLIENTE],
    movimientos_saldo: [{ id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", monto: 1160, subtotal: 1000, iva: 160,
      concepto: "x", fecha_limite: "2026-12-25", periodo_desde: "2026-12-01", periodo_hasta: "2026-12-18",
      aviso_error: "No se avisó: el cliente no tiene correo ni app." }],
  });
  const { ctx, llamadas } = contexto(sb);
  const r = await reenviarAvisoPagoCon(ctx, { clienteId: "c1", pagoId: "p1" });
  assert.equal(r.ok, true);
  assert.equal(llamadas.correo.length, 1);
  assert.equal(sb.db.movimientos_saldo.length, 1);
  assert.equal(sb.db.movimientos_saldo[0].aviso_error, null);
  assert.equal(llamadas.anotar[0].accion, "pago_reenviado");
  const otro = await reenviarAvisoPagoCon(ctx, { clienteId: "c2", pagoId: "p1" });
  assert.equal(otro.ok, false, "no se reenvía el pago de otro cliente");
});

test("cancelar pide motivo y no cancela un pago con depósitos aplicados", async () => {
  const sb = falso({
    movimientos_saldo: [
      { id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", monto: 1160 },
      { id: "p2", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", monto: 500 },
      { id: "a1", cliente_id: "c1", tipo: "abono", estado: "aplicada", monto: 100, pago_id: "p2" },
    ],
  });
  const { ctx, llamadas } = contexto(sb);
  assert.equal((await cancelarPagoCon(ctx, { clienteId: "c1", pagoId: "p1", motivo: "x" })).ok, false);
  const conAbono = await cancelarPagoCon(ctx, { clienteId: "c1", pagoId: "p2", motivo: "mandado por error" });
  assert.equal(conAbono.ok, false);
  assert.match(conAbono.motivo, /ya tiene pagos aplicados/);
  const bien = await cancelarPagoCon(ctx, { clienteId: "c1", pagoId: "p1", motivo: "mandado por error" });
  assert.equal(bien.ok, true);
  assert.equal(sb.db.movimientos_saldo[0].pago_estado, "cancelado");
  assert.equal(sb.db.movimientos_saldo[0].cancelado_motivo, "mandado por error");
  assert.equal(llamadas.anotar.at(-1).accion, "pago_cancelado");
});

test("marcar pagado registra un abono aplicado por lo que falta", async () => {
  const sb = falso({
    movimientos_saldo: [
      { id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", monto: 1160 },
      { id: "a1", cliente_id: "c1", tipo: "abono", estado: "aplicada", monto: 500, pago_id: "p1" },
    ],
  });
  const { ctx, llamadas } = contexto(sb);
  const r = await marcarPagadoCon(ctx, { clienteId: "c1", pagoId: "p1", nota: "efectivo al chofer" });
  assert.equal(r.ok, true);
  const abono = sb.db.movimientos_saldo.at(-1);
  assert.equal(abono.tipo, "abono");
  assert.equal(abono.estado, "aplicada");
  assert.equal(abono.monto, 660);
  assert.equal(abono.pago_id, "p1");
  assert.equal(abono.verificado_por, "yo");
  assert.match(abono.concepto, /Pago registrado por la oficina/);
  assert.equal(llamadas.anotar.at(-1).accion, "pago_marcado");
});

test("marcar pagado un pago ya pagado no inserta nada", async () => {
  const sb = falso({ movimientos_saldo: [{ id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pagado", monto: 1160 }] });
  const { ctx } = contexto(sb);
  const r = await marcarPagadoCon(ctx, { clienteId: "c1", pagoId: "p1" });
  assert.deepEqual(r, { ok: true, yaEstaba: true });
  assert.equal(sb.db.movimientos_saldo.length, 1);
});

test("prepararPagoCon parte del último pago NO cancelado y cuenta las recolecciones", async () => {
  const sb = falso({
    clientes: [CLIENTE],
    formas_cobro: [{ id: "f1", cliente_id: "c1", modalidad: "por-recoleccion", monto: 350, recolecciones_semana: 2,
      forma_pago: "efectivo", nota: "", vale_desde: "2026-11-01T00:00:00Z", creado: "2026-11-01T00:00:00Z" }],
    movimientos_saldo: [
      { id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pagado", periodo_desde: "2026-11-01", periodo_hasta: "2026-12-05", monto: 1 },
      { id: "p2", cliente_id: "c1", tipo: "cargo", pago_estado: "cancelado", periodo_desde: "2026-12-06", periodo_hasta: "2026-12-15", monto: 1 },
    ],
    solicitudes_recoleccion: [
      { folio: "REC-1", cliente_id: "c1", estado: "completada", fecha_pedida: "2026-12-04", fecha_confirmada: null },
      { folio: "REC-2", cliente_id: "c1", estado: "completada", fecha_pedida: "2026-12-07", fecha_confirmada: null },
      { folio: "REC-3", cliente_id: "c1", estado: "completada", fecha_pedida: "2026-12-12", fecha_confirmada: null },
    ],
  });
  const { ctx } = contexto(sb);
  const r = await prepararPagoCon(ctx, { clienteId: "c1" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.periodo, { desde: "2026-12-06", hasta: "2026-12-18" });
  assert.equal(r.propuesta.cantidad, 2);
  assert.equal(r.propuesta.subtotal, 700);
  assert.equal(r.propuesta.total, 812);
  assert.equal(r.propuesta.fechaLimite, "2026-12-25");
  assert.equal(r.traslape, null, "el cancelado no cuenta como traslape");
  assert.deepEqual(r.cliente, { requiere_factura: true, dias_credito: 0 });
});

test("cobroDeClienteCon junta historial, vigente y pagos con su estado y lo abonado", async () => {
  const sb = falso({
    formas_cobro: [
      { id: "f1", cliente_id: "c1", modalidad: "semanal", monto: 900, vale_desde: "2026-11-01T00:00:00Z", creado: "2026-11-01T00:00:00Z" },
      { id: "f2", cliente_id: "c1", modalidad: "mensual", monto: 3000, vale_desde: "2026-12-01T00:00:00Z", creado: "2026-12-01T00:00:00Z" },
    ],
    movimientos_saldo: [
      { id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pagado", monto: 900, fecha_limite: "2026-11-20", creado: "2026-11-10T00:00:00Z" },
      { id: "p2", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", monto: 3000, fecha_limite: "2026-12-10", creado: "2026-12-01T00:00:00Z" },
      { id: "a1", cliente_id: "c1", tipo: "abono", estado: "aplicada", monto: 1000, pago_id: "p2" },
    ],
  });
  const { ctx } = contexto(sb);
  const r = await cobroDeClienteCon(ctx, { clienteId: "c1" });
  assert.equal(r.ok, true);
  assert.equal(r.vigente.id, "f2");
  assert.equal(r.formas.length, 2);
  assert.equal(r.hoy, "2026-12-18");
  assert.equal(r.pagos[0].id, "p2", "los pendientes van primero");
  assert.equal(r.pagos[0].estado, "vencido");
  assert.equal(r.pagos[0].abonado, 1000);
  assert.equal(r.pagos[0].falta, 2000);
  assert.equal(r.pagos.length, 2, "los abonos no salen como pagos");
});

test("correoPagoGenerado: al cliente, con total, IVA, fecha límite y botón al portal, escapado", async () => {
  process.env.RESEND_API_KEY = "re_prueba";
  const enviados = [];
  const fetchOriginal = globalThis.fetch;
  globalThis.fetch = async (url, opciones) => {
    enviados.push(JSON.parse(opciones.body));
    return { ok: true, json: async () => ({ id: "x" }) };
  };
  try {
    const { correoPagoGenerado } = await import("../lib/correo.js");
    assert.equal(await correoPagoGenerado({ correo: null, total: 1 }), null);
    await correoPagoGenerado({
      correo: "x@4h.mx", empresa: "4 <b>Hermanos</b>", concepto: "Servicio de recolección · 1 al 18 de diciembre de 2026",
      periodo: "1 al 18 de diciembre de 2026", subtotal: 1000, iva: 160, total: 1160,
      fechaLimite: "2026-12-25", formaPago: "Transferencia o efectivo", enlace: "https://morcast.mx",
    });
    assert.equal(enviados.length, 1);
    const c = enviados[0];
    assert.deepEqual(c.to, ["x@4h.mx"]);
    assert.match(c.subject, /\$1,160\.00/);
    assert.match(c.html, /25 de diciembre de 2026/);
    assert.match(c.html, /IVA/);
    assert.match(c.html, /https:\/\/morcast\.mx\/portal/);
    assert.match(c.html, /4 &lt;b&gt;Hermanos&lt;\/b&gt;/);
    assert.match(c.html, /Transferencia o efectivo/);
  } finally {
    globalThis.fetch = fetchOriginal;
  }
});

test("guardarFormaCobroCon inserta una forma nueva firmada por quien guarda", async () => {
  const sb = falso({ clientes: [CLIENTE] });
  const cambios = [];
  const { ctx, llamadas } = contexto(sb, {
    cambiarFactura: async (v) => { cambios.push(["factura", v]); return { ok: true }; },
    cambiarPlazo: async (v) => { cambios.push(["plazo", v]); return { ok: true }; },
  });
  const r = await guardarFormaCobroCon(ctx, {
    clienteId: "c1", forma: { modalidad: "semanal", monto: "1,200", recolecciones_semana: 2, forma_pago: "transferencia", nota: " lunes " },
    requiereFactura: true, diasCredito: 0,
  });
  assert.equal(r.ok, true);
  const f = sb.db.formas_cobro[0];
  assert.equal(f.cliente_id, "c1");
  assert.equal(f.creado_por, "yo");
  assert.equal(f.monto, 1200);
  assert.equal(f.nota, "lunes");
  assert.deepEqual(cambios, [], "factura y plazo no cambiaron: no se tocan");
  assert.equal(llamadas.anotar[0].accion, "forma_cobro_guardada");
});

test("guardarFormaCobroCon cambia factura y plazo solo si cambiaron", async () => {
  const sb = falso({ clientes: [CLIENTE] });
  const cambios = [];
  const { ctx } = contexto(sb, {
    cambiarFactura: async (v) => { cambios.push(["factura", v]); return { ok: true }; },
    cambiarPlazo: async (v) => { cambios.push(["plazo", v]); return { ok: false, motivo: "sin permiso de clientes" }; },
  });
  const r = await guardarFormaCobroCon(ctx, {
    clienteId: "c1", forma: { modalidad: "mensual", monto: 6200, recolecciones_semana: 3, forma_pago: "efectivo" },
    requiereFactura: false, diasCredito: "15",
  });
  assert.equal(r.ok, true);
  assert.deepEqual(cambios, [["factura", false], ["plazo", 15]]);
  assert.deepEqual(r.avisos, ["sin permiso de clientes"]);
});

test("guardarFormaCobroCon rechaza datos malos y plazos raros sin escribir", async () => {
  const sb = falso({ clientes: [CLIENTE] });
  const { ctx } = contexto(sb);
  assert.equal((await guardarFormaCobroCon(ctx, { clienteId: "c1", forma: { modalidad: "diaria", monto: 1, forma_pago: "efectivo" } })).ok, false);
  assert.equal((await guardarFormaCobroCon(ctx, { clienteId: "c1", forma: { modalidad: "semanal", monto: 1, forma_pago: "efectivo" }, diasCredito: -3 })).ok, false);
  assert.equal((sb.db.formas_cobro || []).length, 0);
});

test("guardarFormaCobroCon explica cuando la base no deja (sin permiso de precios)", async () => {
  const sb = falso({ clientes: [CLIENTE] }, { "formas_cobro:insert": 'new row violates row-level security policy for table "formas_cobro"' });
  const { ctx } = contexto(sb);
  const r = await guardarFormaCobroCon(ctx, { clienteId: "c1", forma: { modalidad: "semanal", monto: 1, forma_pago: "efectivo" } });
  assert.equal(r.ok, false);
  assert.match(r.motivo, /permiso/);
});

/* ===== Arreglos de la revisión final (18-dic-2026) ===== */

test("marcar pagado NO inventa dinero si el cliente ya depositó sin ligarlo al pago", async () => {
  // Subió $1,160 sin elegir pago y se le aplicó: su saldo ya está en 0.
  const sb = falso({
    movimientos_saldo: [
      { id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", monto: 1160, fecha_limite: "2026-12-10" },
      { id: "a1", cliente_id: "c1", tipo: "abono", estado: "aplicada", monto: 1160, pago_id: null },
    ],
  });
  const { ctx } = contexto(sb);
  const r = await marcarPagadoCon(ctx, { clienteId: "c1", pagoId: "p1" });
  assert.equal(r.ok, true);
  assert.equal(r.conSaldo, 1160);
  assert.equal(sb.db.movimientos_saldo.length, 2, "no se inserta otro abono");
  assert.equal(sb.db.movimientos_saldo[0].pago_estado, "pagado");
  assert.equal(sb.db.movimientos_saldo[0].pagado_por, "yo");
});

test("marcar pagado con saldo libre parcial solo abona lo que de verdad falta", async () => {
  // $500 libres de un depósito sin ligar; el pago es de $1,160.
  const sb = falso({
    movimientos_saldo: [
      { id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", monto: 1160, fecha_limite: "2026-12-10" },
      { id: "a1", cliente_id: "c1", tipo: "abono", estado: "aplicada", monto: 500, pago_id: null },
    ],
  });
  const { ctx } = contexto(sb);
  const r = await marcarPagadoCon(ctx, { clienteId: "c1", pagoId: "p1" });
  assert.equal(r.ok, true);
  const abono = sb.db.movimientos_saldo.at(-1);
  assert.equal(abono.monto, 660);
  assert.equal(abono.fecha, "2026-12-18");
  assert.equal(sb.db.movimientos_saldo[0].pago_estado, "pagado");
});

test("marcar pagado se niega si hay un depósito ligado esperando revisión", async () => {
  const sb = falso({
    movimientos_saldo: [
      { id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", monto: 1160, fecha_limite: "2026-12-10" },
      { id: "a1", cliente_id: "c1", tipo: "abono", estado: "por-verificar", monto: 1160, pago_id: "p1" },
    ],
  });
  const { ctx } = contexto(sb);
  const r = await marcarPagadoCon(ctx, { clienteId: "c1", pagoId: "p1" });
  assert.equal(r.ok, false);
  assert.match(r.motivo, /Saldos de clientes/);
  assert.equal(sb.db.movimientos_saldo.length, 2);
  assert.equal(sb.db.movimientos_saldo[0].pago_estado, "pendiente");
});

test("el cargo del pago se fecha con el día de Reynosa, no el de UTC", async () => {
  const sb = falso({ clientes: [CLIENTE] });
  const { ctx } = contexto(sb);
  ctx.deps.ahora = () => new Date("2026-12-19T05:30:00Z"); // 23:30 del 18 en Reynosa
  const r = await generarPagoCon(ctx, { clienteId: "c1", entrada: ENTRADA });
  assert.equal(r.ok, true);
  assert.equal(sb.db.movimientos_saldo.at(-1).fecha, "2026-12-18");
});

test("cobroDeClienteCon dice cuánto de cada pago ya cubre su saldo a favor", async () => {
  const sb = falso({
    formas_cobro: [],
    movimientos_saldo: [
      { id: "p1", cliente_id: "c1", tipo: "cargo", pago_estado: "pendiente", monto: 1160, fecha_limite: "2026-12-25", creado: "2026-12-18T10:00:00Z" },
      { id: "a1", cliente_id: "c1", tipo: "abono", estado: "aplicada", monto: 2000, pago_id: null },
    ],
  });
  const { ctx } = contexto(sb);
  const r = await cobroDeClienteCon(ctx, { clienteId: "c1" });
  assert.equal(r.ok, true);
  assert.equal(r.pagos[0].cubiertoConSaldo, 1160);
  assert.equal(r.pagos[0].porPagar, 0);
  assert.equal(r.saldo, 840);
});
