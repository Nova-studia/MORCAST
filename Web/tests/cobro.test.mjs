import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MODALIDADES_COBRO, FORMAS_PAGO, hoyEnReynosa, sumarDias, validarFormaCobro, formaVigente,
  periodoPorDefecto, contarCompletadas, totalesDe, proponerPago, validarPago, estadoDePago,
  resumenAbonos, traslapa, mensajePushPago, fechaLarga, dinero, vencidosPorCliente, pagosParaCliente,
} from "../lib/cobro.mjs";

test("catálogos de modalidad y forma de pago", () => {
  assert.deepEqual(Object.keys(MODALIDADES_COBRO), ["por-recoleccion", "semanal", "quincenal", "mensual"]);
  assert.equal(FORMAS_PAGO.cualquiera, "Transferencia o efectivo");
});

test("hoyEnReynosa: 23:30 en Reynosa sigue siendo el mismo día aunque en UTC ya sea mañana", () => {
  assert.equal(hoyEnReynosa(new Date("2026-12-19T05:30:00Z")), "2026-12-18");
  assert.equal(hoyEnReynosa(new Date("2026-12-19T06:30:00Z")), "2026-12-19");
});

test("sumarDias cruza meses y años", () => {
  assert.equal(sumarDias("2026-12-18", 15), "2027-01-02");
  assert.equal(sumarDias("2026-03-01", -1), "2026-02-28");
});

test("validarFormaCobro acepta montos con comas y rechaza lo raro", () => {
  const r = validarFormaCobro({ modalidad: "semanal", monto: "1,500.50", recolecciones_semana: 2, forma_pago: "efectivo" });
  assert.equal(r.ok, true);
  assert.equal(r.limpio.monto, 1500.5);
  assert.equal(r.limpio.nota, "");
  assert.equal(validarFormaCobro({ modalidad: "semanal", monto: 1, recolecciones_semana: 15, forma_pago: "efectivo" }).ok, false);
  assert.equal(validarFormaCobro({ modalidad: "diaria", monto: 1, recolecciones_semana: 1, forma_pago: "efectivo" }).ok, false);
  assert.equal(validarFormaCobro({ modalidad: "semanal", monto: 1, recolecciones_semana: 1, forma_pago: "cheque" }).ok, false);
  assert.equal(validarFormaCobro({ modalidad: "semanal", monto: 1, recolecciones_semana: 1, forma_pago: "efectivo", nota: "x".repeat(501) }).ok, false);
  assert.equal(validarFormaCobro({ modalidad: "semanal", monto: "abc", recolecciones_semana: 1, forma_pago: "efectivo" }).ok, false);
});

test("formaVigente toma la más reciente que ya vale", () => {
  const r = [
    { id: "a", vale_desde: "2026-11-01T00:00:00Z", creado: "2026-11-01T00:00:00Z" },
    { id: "b", vale_desde: "2026-12-01T00:00:00Z", creado: "2026-12-01T00:00:00Z" },
    { id: "c", vale_desde: "2027-01-01T00:00:00Z", creado: "2026-12-10T00:00:00Z" },
  ];
  assert.equal(formaVigente(r, new Date("2026-12-18T12:00:00Z")).id, "b");
  assert.equal(formaVigente([], new Date()), null);
});

test("periodoPorDefecto", () => {
  assert.deepEqual(periodoPorDefecto({ modalidad: "por-recoleccion", ultimoHasta: null, hoy: "2026-12-18" }),
    { desde: "2026-12-01", hasta: "2026-12-18" });
  assert.equal(periodoPorDefecto({ modalidad: "por-recoleccion", ultimoHasta: "2026-12-10", hoy: "2026-12-18" }).desde, "2026-12-11");
  assert.deepEqual(periodoPorDefecto({ modalidad: "por-recoleccion", ultimoHasta: "2026-12-18", hoy: "2026-12-18" }),
    { desde: "2026-12-18", hasta: "2026-12-18" });
  assert.deepEqual(periodoPorDefecto({ modalidad: "semanal", ultimoHasta: "2026-12-10", hoy: "2026-12-18" }),
    { desde: "2026-12-11", hasta: "2026-12-17" });
  assert.equal(periodoPorDefecto({ modalidad: "quincenal", ultimoHasta: "2026-12-10", hoy: "2026-12-18" }).hasta, "2026-12-25");
  assert.deepEqual(periodoPorDefecto({ modalidad: "mensual", ultimoHasta: "2026-01-30", hoy: "2026-02-05" }),
    { desde: "2026-01-31", hasta: "2026-02-27" });
  assert.deepEqual(periodoPorDefecto({ modalidad: "mensual", ultimoHasta: null, hoy: "2026-12-18" }),
    { desde: "2026-12-01", hasta: "2026-12-31" });
});

test("contarCompletadas solo cuenta completadas dentro del periodo, por fecha confirmada", () => {
  const sols = [
    { folio: "REC-1", estado: "completada", fecha_pedida: "2026-12-05", fecha_confirmada: null },
    { folio: "REC-2", estado: "completada", fecha_pedida: "2026-11-30", fecha_confirmada: "2026-12-18" },
    { folio: "REC-3", estado: "confirmada", fecha_pedida: "2026-12-06", fecha_confirmada: null },
    { folio: "REC-4", estado: "completada", fecha_pedida: "2026-11-30", fecha_confirmada: null },
  ];
  assert.deepEqual(contarCompletadas(sols, { desde: "2026-12-01", hasta: "2026-12-18" }),
    { cantidad: 2, folios: ["REC-1", "REC-2"] });
});

test("totalesDe suma IVA solo con factura", () => {
  assert.deepEqual(totalesDe(1400, true), { subtotal: 1400, iva: 224, total: 1624 });
  assert.deepEqual(totalesDe(1000.005, false), { subtotal: 1000.01, iva: 0, total: 1000.01 });
});

const solsDic = [1, 2, 3, 4].map((d) => ({ folio: `REC-${d}`, estado: "completada", fecha_pedida: `2026-12-0${d}`, fecha_confirmada: null }));

test("proponerPago por recolección con factura", () => {
  const p = proponerPago({
    forma: { modalidad: "por-recoleccion", monto: 350, recolecciones_semana: 2 },
    requiereFactura: true, diasCredito: 0,
    periodo: { desde: "2026-12-01", hasta: "2026-12-18" }, solicitudes: solsDic, hoy: "2026-12-18",
  });
  assert.equal(p.modo, "calculado");
  assert.equal(p.unitario, 350);
  assert.equal(p.cantidad, 4);
  assert.deepEqual(p.folios, ["REC-1", "REC-2", "REC-3", "REC-4"]);
  assert.equal(p.subtotal, 1400);
  assert.equal(p.iva, 224);
  assert.equal(p.total, 1624);
  assert.equal(p.fechaLimite, "2026-12-25");
  assert.equal(p.esperadas, 5); // 18 días = 2.57 semanas × 2
  assert.match(p.concepto, /^Servicio de recolección · /);
});

test("proponerPago mensual sin factura y con 15 días de plazo", () => {
  const p = proponerPago({
    forma: { modalidad: "mensual", monto: 6200, recolecciones_semana: 3 },
    requiereFactura: false, diasCredito: 15,
    periodo: { desde: "2026-12-01", hasta: "2026-12-31" }, solicitudes: solsDic, hoy: "2026-12-18",
  });
  assert.equal(p.total, 6200);
  assert.equal(p.iva, 0);
  assert.equal(p.cantidad, 1);
  assert.equal(p.fechaLimite, "2027-01-02");
  const dos = proponerPago({
    forma: { modalidad: "mensual", monto: 6200, recolecciones_semana: 3 },
    requiereFactura: false, diasCredito: 15,
    periodo: { desde: "2026-12-01", hasta: "2026-12-31" }, solicitudes: [], hoy: "2026-12-18", periodos: 2,
  });
  assert.equal(dos.subtotal, 12400);
});

test("proponerPago sin forma de cobro queda en manual", () => {
  const p = proponerPago({ forma: null, requiereFactura: false, diasCredito: 0,
    periodo: { desde: "2026-12-01", hasta: "2026-12-18" }, solicitudes: solsDic, hoy: "2026-12-18" });
  assert.equal(p.modo, "manual");
  assert.equal(p.subtotal, 0);
  assert.equal(p.cantidad, 4); // aun así le dice a la oficina cuántas se hicieron
});

const CLAVE = "3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b";
const entradaBuena = {
  concepto: "Servicio de recolección · diciembre", subtotal: "1,400", iva: 1, monto: 1,
  periodo_desde: "2026-12-01", periodo_hasta: "2026-12-18", fecha_limite: "2026-12-25",
  clave_envio: CLAVE, detalle: { modalidad: "por-recoleccion" },
};

test("validarPago recalcula IVA y total en el servidor", () => {
  const r = validarPago(entradaBuena, { requiereFactura: true, hoy: "2026-12-18" });
  assert.equal(r.ok, true);
  assert.equal(r.limpio.subtotal, 1400);
  assert.equal(r.limpio.iva, 224);
  assert.equal(r.limpio.monto, 1624);
  assert.equal(r.limpio.clave_envio, CLAVE);
  const sin = validarPago(entradaBuena, { requiereFactura: false, hoy: "2026-12-18" });
  assert.equal(sin.limpio.iva, 0);
  assert.equal(sin.limpio.monto, 1400);
});

test("validarPago rechaza lo que no cuadra", () => {
  const hoy = { requiereFactura: false, hoy: "2026-12-18" };
  assert.equal(validarPago({ ...entradaBuena, subtotal: 0 }, hoy).ok, false);
  assert.equal(validarPago({ ...entradaBuena, periodo_desde: "2026-12-19", periodo_hasta: "2026-12-18" }, hoy).ok, false);
  assert.equal(validarPago({ ...entradaBuena, fecha_limite: "2026-12-17" }, hoy).ok, false);
  assert.equal(validarPago({ ...entradaBuena, clave_envio: "no-es-uuid" }, hoy).ok, false);
  assert.equal(validarPago({ ...entradaBuena, concepto: "  " }, hoy).ok, false);
  assert.equal(validarPago({ ...entradaBuena, fecha_limite: "2026-13-40" }, hoy).ok, false);
});

test("estadoDePago deriva vencido con la fecha de Reynosa", () => {
  const pago = { tipo: "cargo", pago_estado: "pendiente", fecha_limite: "2026-12-17" };
  assert.equal(estadoDePago(pago, "2026-12-18"), "vencido");
  assert.equal(estadoDePago({ ...pago, fecha_limite: "2026-12-18" }, "2026-12-18"), "pendiente");
  assert.equal(estadoDePago({ ...pago, pago_estado: "pagado" }, "2026-12-18"), "pagado");
  assert.equal(estadoDePago({ tipo: "abono", pago_estado: null }, "2026-12-18"), null);
  assert.equal(estadoDePago({ tipo: "cargo", pago_estado: null }, "2026-12-18"), null);
});

test("resumenAbonos solo suma lo aplicado de ese pago", () => {
  assert.deepEqual(resumenAbonos({ id: "p", monto: 1160 }, [
    { pago_id: "p", estado: "aplicada", monto: 500 },
    { pago_id: "p", estado: "por-verificar", monto: 660 },
    { pago_id: "otro", estado: "aplicada", monto: 9 },
  ]), { abonado: 500, falta: 660 });
  assert.deepEqual(resumenAbonos({ id: "p", monto: "100.00" }, [{ pago_id: "p", estado: "aplicada", monto: "150" }]),
    { abonado: 150, falta: 0 });
});

test("traslapa avisa con pagos vivos y no con cancelados", () => {
  const pago = { periodo_desde: "2026-12-01", periodo_hasta: "2026-12-10", pago_estado: "pendiente" };
  assert.equal(traslapa({ desde: "2026-12-10", hasta: "2026-12-20" }, [pago]), pago);
  assert.equal(traslapa({ desde: "2026-12-11", hasta: "2026-12-20" }, [pago]), null);
  assert.equal(traslapa({ desde: "2026-12-10", hasta: "2026-12-20" }, [{ ...pago, pago_estado: "cancelado" }]), null);
});

test("mensajePushPago", () => {
  const m = mensajePushPago({ id: "p", total: 1624, fechaLimite: "2026-12-25" });
  assert.equal(m.titulo, "Tienes un pago de $1,624.00");
  assert.match(m.cuerpo, /25 de diciembre/);
  assert.deepEqual(m.datos, { tipo: "pago", id: "p" });
});

test("fechaLarga y dinero", () => {
  assert.equal(fechaLarga("2027-01-02"), "2 de enero de 2027");
  assert.equal(dinero(1624), "$1,624.00");
});

test("vencidosPorCliente cuenta solo pendientes con fecha límite pasada", () => {
  assert.deepEqual(vencidosPorCliente([
    { cliente_id: "a", pago_estado: "pendiente", fecha_limite: "2026-12-17" },
    { cliente_id: "a", pago_estado: "pendiente", fecha_limite: "2026-12-01" },
    { cliente_id: "b", pago_estado: "pendiente", fecha_limite: "2026-12-18" },
    { cliente_id: "c", pago_estado: "pagado", fecha_limite: "2026-12-01" },
  ], "2026-12-18"), { a: 2 });
});

test("pagosParaCliente: sin cancelados, con estado, lo abonado y lo que falta; vivos primero", () => {
  const filas = [
    { id: "p1", folio: "MOV-1", tipo: "cargo", concepto: "Nov", monto: "900.00", pago_estado: "pagado", fecha_limite: "2026-11-20", periodo_desde: "2026-11-01", periodo_hasta: "2026-11-30" },
    { id: "p2", folio: "MOV-2", tipo: "cargo", concepto: "Dic", monto: "1160.00", pago_estado: "pendiente", fecha_limite: "2026-12-25", periodo_desde: "2026-12-01", periodo_hasta: "2026-12-18" },
    { id: "p3", folio: "MOV-3", tipo: "cargo", concepto: "Error", monto: "50.00", pago_estado: "cancelado", fecha_limite: "2026-12-25" },
    { id: "p4", folio: "MOV-4", tipo: "cargo", concepto: "Oct", monto: "300.00", pago_estado: "pendiente", fecha_limite: "2026-12-10" },
    { id: "a1", tipo: "abono", monto: "500.00", estado: "aplicada", pago_id: "p2" },
  ];
  const r = pagosParaCliente(filas, "2026-12-18");
  assert.deepEqual(r.map((p) => p.id), ["p4", "p2", "p1"]);
  assert.equal(r[0].estado, "vencido");
  assert.deepEqual({ total: r[1].total, abonado: r[1].abonado, falta: r[1].falta, estado: r[1].estado }, { total: 1160, abonado: 500, falta: 660, estado: "pendiente" });
  assert.equal(r[2].estado, "pagado");
});

/* ===== Arreglos de la revisión final (18-dic-2026) ===== */
import {
  cruzarConSaldo, saldoDeMovimientos, sinPagosCancelados, fechaDeInstante, montoPorPeriodos,
} from "../lib/cobro.mjs";

const pago = (id, total, fecha_limite, extra = {}) =>
  ({ id, concepto: id, total, falta: total, abonado: 0, fecha_limite, estado: "pendiente", ...extra });

test("cruzarConSaldo: un saldo a favor viejo cubre el pago (no le dice que debe)", () => {
  // Tenía $2,000 aplicados y se le generó un pago de $1,160: saldo +840.
  const [p] = cruzarConSaldo([pago("p1", 1160, "2026-12-10", { estado: "vencido" })], 840);
  assert.equal(p.porPagar, 0);
  assert.equal(p.cubiertoConSaldo, 1160);
});

test("cruzarConSaldo: un depósito sin ligar del mismo monto también lo cubre", () => {
  const [p] = cruzarConSaldo([pago("p1", 1160, "2026-12-25")], 0);
  assert.equal(p.porPagar, 0);
});

test("cruzarConSaldo: un cargo viejo sin pagar no se usa como saldo a favor", () => {
  // Debe $500 viejos + el pago de $1,160: saldo −1,660 → se le cobra todo el pago.
  const [p] = cruzarConSaldo([pago("p1", 1160, "2026-12-25")], -1660);
  assert.equal(p.porPagar, 1160);
  assert.equal(p.cubiertoConSaldo, 0);
});

test("cruzarConSaldo: el saldo libre cubre primero el pago que vence antes", () => {
  // Dos pagos de $1,000 y $500 libres (saldo −1,500).
  const r = cruzarConSaldo([pago("tarde", 1000, "2026-12-20"), pago("antes", 1000, "2026-12-10")], -1500);
  const por = Object.fromEntries(r.map((p) => [p.id, p.porPagar]));
  assert.deepEqual(por, { antes: 500, tarde: 1000 });
});

test("cruzarConSaldo: los pagados no se tocan", () => {
  const [p] = cruzarConSaldo([pago("p1", 900, "2026-11-20", { estado: "pagado", falta: 0, abonado: 900 })], 300);
  assert.equal(p.porPagar, 0);
  assert.equal(p.cubiertoConSaldo, 0);
});

test("saldoDeMovimientos: igual que la vista saldos_clientes (sin cancelados ni por verificar)", () => {
  assert.equal(saldoDeMovimientos([
    { tipo: "abono", estado: "aplicada", monto: "2000" },
    { tipo: "abono", estado: "por-verificar", monto: 999 },
    { tipo: "cargo", estado: "aplicada", monto: 1160, pago_estado: "pendiente" },
    { tipo: "cargo", monto: 500, pago_estado: "cancelado" },
    { tipo: "cargo", monto: 100, pago_estado: null },
  ]), 740);
});

test("sinPagosCancelados: quita del estado de cuenta los pagos cancelados", () => {
  const r = sinPagosCancelados([
    { id: 1, tipo: "cargo", pago_estado: "cancelado" },
    { id: 2, tipo: "cargo", pago_estado: "pendiente" },
    { id: 3, tipo: "cargo" },
    { id: 4, tipo: "abono" },
  ]);
  assert.deepEqual(r.map((m) => m.id), [2, 3, 4]);
});

test("fechaDeInstante: el día de Reynosa de una hora guardada en UTC", () => {
  assert.equal(fechaDeInstante("2026-12-19T05:30:00Z"), "2026-12-18");
  assert.equal(fechaDeInstante("2026-12-18T18:00:00+00:00"), "2026-12-18");
  assert.equal(fechaDeInstante(null), "");
});

test("hoyEnReynosa: aunque el motor dé otro formato, regresa AAAA-MM-DD", () => {
  const original = Intl.DateTimeFormat;
  try {
    // Motor que ignora en-CA (como algunos Hermes): "12/18/2026".
    Intl.DateTimeFormat = function () { return { format: () => "12/18/2026", formatToParts: () => { throw new RangeError("x"); } }; };
    const hoy = hoyEnReynosa(new Date("2026-12-19T05:30:00Z"));
    assert.match(hoy, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(hoy, "2026-12-18");
  } finally {
    Intl.DateTimeFormat = original;
  }
});

test("montoPorPeriodos: sin decimales flotantes ni periodos absurdos", () => {
  assert.equal(montoPorPeriodos(1250.1, 3), 3750.3);
  assert.equal(montoPorPeriodos("1250.10", 3), 3750.3);
  assert.equal(montoPorPeriodos(1000, 0), 1000);
  assert.equal(montoPorPeriodos(1000, 99), 12000);
});

test("cruzarConSaldo: si no se pudo leer el saldo, no cubre nada (nunca esconde un pago)", () => {
  for (const s of [null, undefined, NaN, "x"]) {
    const [p] = cruzarConSaldo([pago("p1", 1160, "2026-12-25")], s);
    assert.equal(p.porPagar, 1160, String(s));
  }
});

// ------------------------------------------------ pagos automáticos (036)
import { inicioAutomatico, siguientePeriodoAuto, periodosPorArmar, ultimoHastaDe } from "../lib/cobro.mjs";

const fc = (vale_desde, automatico, monto = 1000) =>
  ({ modalidad: "mensual", monto, automatico, vale_desde, creado: vale_desde });

test("validarFormaCobro conserva el interruptor automático (apagado si no viene)", () => {
  const base = { modalidad: "mensual", monto: "1000", recolecciones_semana: 2, forma_pago: "cualquiera", nota: "" };
  assert.equal(validarFormaCobro({ ...base, automatico: true }).limpio.automatico, true);
  assert.equal(validarFormaCobro(base).limpio.automatico, false);
});

test("inicioAutomatico: el día 1 del mes en que se prendió por última vez", () => {
  assert.equal(inicioAutomatico([fc("2026-12-18T18:00:00Z", true)]), "2026-12-01");
  assert.equal(inicioAutomatico([fc("2026-12-18T18:00:00Z", false)]), null);
  assert.equal(inicioAutomatico([
    fc("2026-03-10T18:00:00Z", true), fc("2026-04-10T18:00:00Z", false), fc("2026-12-18T18:00:00Z", true),
  ]), "2026-12-01");
  // Cambiar el monto con el interruptor prendido no mueve el inicio.
  assert.equal(inicioAutomatico([fc("2026-03-10T18:00:00Z", true), fc("2026-06-10T18:00:00Z", true, 1500)]), "2026-03-01");
  // El día 1 a las 00:30 de Reynosa es todavía 31 en UTC−6… y al revés: se usa la hora de Reynosa.
  assert.equal(inicioAutomatico([fc("2027-01-01T03:00:00Z", true)]), "2026-12-01");
  assert.equal(inicioAutomatico([]), null);
});

test("siguientePeriodoAuto: mes, semana o quincena después del último, nunca antes del inicio", () => {
  assert.deepEqual(siguientePeriodoAuto({ modalidad: "mensual", ultimoHasta: null, inicio: "2026-12-01" }),
    { desde: "2026-12-01", hasta: "2026-12-31" });
  assert.deepEqual(siguientePeriodoAuto({ modalidad: "mensual", ultimoHasta: "2027-01-10", inicio: "2026-12-01" }),
    { desde: "2027-01-11", hasta: "2027-02-10" });
  assert.deepEqual(siguientePeriodoAuto({ modalidad: "mensual", ultimoHasta: "2026-03-31", inicio: "2026-12-01" }),
    { desde: "2026-12-01", hasta: "2026-12-31" });
  assert.deepEqual(siguientePeriodoAuto({ modalidad: "semanal", ultimoHasta: "2026-12-06", inicio: "2026-12-01" }),
    { desde: "2026-12-07", hasta: "2026-12-13" });
  assert.deepEqual(siguientePeriodoAuto({ modalidad: "quincenal", ultimoHasta: null, inicio: "2026-12-01" }),
    { desde: "2026-12-01", hasta: "2026-12-15" });
  assert.deepEqual(siguientePeriodoAuto({ modalidad: "por-recoleccion", ultimoHasta: null, inicio: "2026-12-01" }),
    { desde: "2026-12-01", hasta: "2026-12-31" });
});

test("periodosPorArmar: solo los que ya terminaron (mes vencido), con tope", () => {
  const m = { modalidad: "mensual", ultimoHasta: null, inicio: "2026-12-01" };
  assert.deepEqual(periodosPorArmar({ ...m, hoy: "2027-01-01" }), [{ desde: "2026-12-01", hasta: "2026-12-31" }]);
  assert.deepEqual(periodosPorArmar({ ...m, hoy: "2026-12-31" }), []);
  const s = { modalidad: "semanal", ultimoHasta: "2026-12-06", inicio: "2026-12-01" };
  assert.equal(periodosPorArmar({ ...s, hoy: "2026-12-28" }).length, 3);
  assert.equal(periodosPorArmar({ ...s, hoy: "2027-06-01" }).length, 6);
  assert.equal(periodosPorArmar({ ...s, hoy: "2027-06-01", tope: 2 }).length, 2);
  assert.deepEqual(periodosPorArmar({ ...m, inicio: null, hoy: "2027-01-01" }), []);
});

test("ultimoHastaDe: ignora pagos cancelados y cuenta borradores aunque estén descartados", () => {
  const pagos = [
    { periodo_hasta: "2026-10-31", pago_estado: "pagado" },
    { periodo_hasta: "2026-12-31", pago_estado: "cancelado" },
    { periodo_hasta: null, pago_estado: "pendiente" },
  ];
  assert.equal(ultimoHastaDe(pagos, []), "2026-10-31");
  assert.equal(ultimoHastaDe(pagos, [{ periodo_hasta: "2026-11-30", estado: "descartado" }]), "2026-11-30");
  assert.equal(ultimoHastaDe([], []), null);
});

import { hastaDePeriodos } from "../lib/cobro.mjs";

test("hastaDePeriodos: cobrar 3 meses a mano recorre la fecha final 3 meses (revisión final)", () => {
  assert.equal(hastaDePeriodos({ modalidad: "mensual", desde: "2026-12-01", periodos: 3 }), "2027-02-28");
  assert.equal(hastaDePeriodos({ modalidad: "mensual", desde: "2026-12-01", periodos: 1 }), "2026-12-31");
  assert.equal(hastaDePeriodos({ modalidad: "semanal", desde: "2026-12-07", periodos: 2 }), "2026-12-20");
  assert.equal(hastaDePeriodos({ modalidad: "quincenal", desde: "2026-12-01", periodos: 2 }), "2026-12-30");
  assert.equal(hastaDePeriodos({ modalidad: "mensual", desde: "2026-12-01", periodos: 99 }), hastaDePeriodos({ modalidad: "mensual", desde: "2026-12-01", periodos: 12 }));
  assert.equal(hastaDePeriodos({ modalidad: "mensual", desde: "no", periodos: 2 }), null);
});
