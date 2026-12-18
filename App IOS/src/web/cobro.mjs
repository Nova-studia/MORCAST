// COPIA de Web/lib/cobro.mjs (forma de cobro y pagos, 18-dic-2026). NO se edita aquí: se cambia en la web
// y se vuelve a copiar; Web/tests/apps-copias.test.mjs avisa si se queda atrás.
/**
 * FORMA DE COBRO Y PAGOS — lógica pura (sin Next ni Supabase).
 *
 * Una "forma de cobro" dice cuánto se le cobra a un cliente, cada cuánto y
 * cuántas recolecciones le hacen por semana. Un "pago" es un cargo de
 * movimientos_saldo con fecha límite que la oficina le manda al cliente.
 *
 * Las fechas viajan como texto AAAA-MM-DD y se calculan en UTC para no
 * depender de la zona del servidor; "hoy" es siempre el de Reynosa.
 */
import { IVA_FACTURA, redondear, leerMonto } from "./precios.mjs";

export const MODALIDADES_COBRO = {
  "por-recoleccion": "Por recolección",
  semanal: "Semanal",
  quincenal: "Quincenal",
  mensual: "Mensual",
};

export const FORMAS_PAGO = {
  transferencia: "Transferencia",
  efectivo: "Efectivo",
  cualquiera: "Transferencia o efectivo",
};

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
  "septiembre", "octubre", "noviembre", "diciembre"];
const FECHA = /^(\d{4})-(\d{2})-(\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const aDate = (iso) => {
  const [, a, m, d] = FECHA.exec(iso);
  return new Date(Date.UTC(+a, +m - 1, +d));
};
const aIso = (fecha) => fecha.toISOString().slice(0, 10);

/** ¿Es una fecha AAAA-MM-DD que existe? */
export function esFecha(iso) {
  if (typeof iso !== "string" || !FECHA.test(iso)) return false;
  return aIso(aDate(iso)) === iso;
}

/**
 * La fecha de hoy en Reynosa (Vercel corre en UTC). Esta lógica también se
 * copia a las apps, y hay motores (algunos Hermes) que ignoran "en-CA" y dan
 * "12/18/2026" o no traen zonas horarias: por eso se arma con formatToParts y,
 * si nada sirve, con la regla de horario de Matamoros (igual que EE. UU.).
 */
export function hoyEnReynosa(ahora = new Date()) {
  const opciones = { timeZone: "America/Matamoros", year: "numeric", month: "2-digit", day: "2-digit" };
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", opciones).formatToParts(ahora).map((x) => [x.type, x.value]));
    const iso = `${p.year}-${p.month}-${p.day}`;
    if (esFecha(iso)) return iso;
  } catch { /* se intenta abajo */ }
  try {
    const iso = new Intl.DateTimeFormat("en-CA", opciones).format(ahora);
    if (esFecha(iso)) return iso;
  } catch { /* se intenta abajo */ }
  return aIso(new Date(ahora.getTime() + desfaseMatamoros(ahora) * 3_600_000));
}

/** Horas respecto a UTC en Matamoros: −5 en horario de verano (2.º domingo de marzo a 1.er domingo de noviembre, 2 a. m.), −6 el resto. */
function desfaseMatamoros(ahora) {
  const anio = ahora.getUTCFullYear();
  const domingo = (mes, n) => {
    const d = new Date(Date.UTC(anio, mes, 1));
    return 1 + ((7 - d.getUTCDay()) % 7) + 7 * (n - 1);
  };
  const inicio = Date.UTC(anio, 2, domingo(2, 2), 8);   // 2 a. m. hora estándar (UTC−6)
  const fin = Date.UTC(anio, 10, domingo(10, 1), 7);     // 2 a. m. hora de verano (UTC−5)
  const t = ahora.getTime();
  return t >= inicio && t < fin ? -5 : -6;
}

/** El día de Reynosa de una hora guardada en UTC (timestamptz). */
export function fechaDeInstante(instante) {
  if (!instante) return "";
  const f = new Date(instante);
  return Number.isNaN(f.getTime()) ? "" : hoyEnReynosa(f);
}

/** Monto de un pago fijo por varios periodos (1 a 12), sin decimales flotantes. */
export function montoPorPeriodos(monto, periodos) {
  const n = Math.min(12, Math.max(1, Math.trunc(Number(periodos)) || 1));
  return redondear((Number(monto) || 0) * n);
}

export function sumarDias(iso, n) {
  const f = aDate(iso);
  f.setUTCDate(f.getUTCDate() + n);
  return aIso(f);
}

const diasEntre = (desde, hasta) => Math.round((aDate(hasta) - aDate(desde)) / 86_400_000);

/** Mismo día del mes siguiente (acotado al fin de mes) menos un día. */
function finDeMes(desde) {
  const f = aDate(desde);
  const a = f.getUTCFullYear();
  const m = f.getUTCMonth() + 1;
  const ultimo = new Date(Date.UTC(a, m + 1, 0)).getUTCDate();
  const sig = new Date(Date.UTC(a, m, Math.min(f.getUTCDate(), ultimo)));
  return sumarDias(aIso(sig), -1);
}

/** "25 de diciembre de 2026" */
export function fechaLarga(iso, { conAnio = true } = {}) {
  if (!esFecha(iso)) return "";
  const f = aDate(iso);
  const base = `${f.getUTCDate()} de ${MESES[f.getUTCMonth()]}`;
  return conAnio ? `${base} de ${f.getUTCFullYear()}` : base;
}

/** "1 al 18 de diciembre de 2026" · "11 de diciembre de 2026 al 10 de enero de 2027" */
export function periodoLegible(desde, hasta) {
  if (!esFecha(desde) || !esFecha(hasta)) return "";
  if (desde === hasta) return fechaLarga(desde);
  const [a1, m1] = desde.split("-");
  const [a2, m2] = hasta.split("-");
  if (a1 === a2 && m1 === m2) return `${Number(desde.slice(8))} al ${fechaLarga(hasta)}`;
  if (a1 === a2) return `${fechaLarga(desde, { conAnio: false })} al ${fechaLarga(hasta)}`;
  return `${fechaLarga(desde)} al ${fechaLarga(hasta)}`;
}

const formatoDinero = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
/** 1624 → "$1,624.00" */
export function dinero(n) {
  return formatoDinero.format(Number(n) || 0);
}

export function validarFormaCobro({ modalidad, monto, recolecciones_semana, forma_pago, nota, automatico } = {}) {
  if (!MODALIDADES_COBRO[modalidad]) return { ok: false, motivo: "Elige cómo se le cobra." };
  const m = typeof monto === "number" ? { ok: monto >= 0 && monto < 10_000_000, valor: monto } : leerMonto(monto);
  if (!m.ok) return { ok: false, motivo: "Escribe el monto con números, por ejemplo 1250 o 1,250.50." };
  const r = Number(recolecciones_semana ?? 0);
  if (!Number.isInteger(r) || r < 0 || r > 14) {
    return { ok: false, motivo: "Las recolecciones por semana van de 0 a 14." };
  }
  if (!FORMAS_PAGO[forma_pago]) return { ok: false, motivo: "Elige la forma de pago." };
  const n = String(nota ?? "").trim();
  if (n.length > 500) return { ok: false, motivo: "La nota es muy larga (máximo 500 letras)." };
  return {
    ok: true,
    limpio: { modalidad, monto: redondear(m.valor), recolecciones_semana: r, forma_pago, nota: n, automatico: automatico === true },
  };
}

/** La forma de cobro que vale en `en`: la más reciente que ya empezó. */
export function formaVigente(renglones, en = new Date()) {
  const t = en.getTime();
  const validas = (renglones || []).filter((r) => new Date(r.vale_desde).getTime() <= t);
  validas.sort((a, b) => new Date(b.vale_desde) - new Date(a.vale_desde) || new Date(b.creado) - new Date(a.creado));
  return validas[0] || null;
}

/**
 * Periodo que se propone cobrar: empieza el día siguiente al último pago (o el
 * día 1 del mes) y dura lo natural de la modalidad; por recolección, hasta hoy.
 */
export function periodoPorDefecto({ modalidad, ultimoHasta, hoy }) {
  const desde = esFecha(ultimoHasta) ? sumarDias(ultimoHasta, 1) : `${hoy.slice(0, 8)}01`;
  if (modalidad === "semanal") return { desde, hasta: sumarDias(desde, 6) };
  if (modalidad === "quincenal") return { desde, hasta: sumarDias(desde, 14) };
  if (modalidad === "mensual") return { desde, hasta: finDeMes(desde) };
  if (desde > hoy) return { desde: hoy, hasta: hoy };
  return { desde, hasta: hoy };
}

/** Recolecciones completadas cuya fecha (confirmada, o pedida) cae en el periodo. */
// ------------------------------------------------ pagos automáticos (db/036)
// Mes vencido: el borrador de un periodo se arma cuando el periodo ya terminó.

const porFecha = (a, b) => new Date(a.vale_desde) - new Date(b.vale_desde) || new Date(a.creado) - new Date(b.creado);

/**
 * Día 1 (hora de Reynosa) del mes en que el interruptor se prendió por última
 * vez; null si la forma más reciente lo tiene apagado. Cambiar el monto con el
 * interruptor prendido no mueve el inicio.
 */
export function inicioAutomatico(formas) {
  const lista = [...(formas || [])].sort(porFecha);
  if (!lista.length || lista.at(-1).automatico !== true) return null;
  let i = lista.length - 1;
  while (i > 0 && lista[i - 1].automatico === true) i--;
  const dia = fechaDeInstante(lista[i].vale_desde);
  return dia ? `${dia.slice(0, 8)}01` : null;
}

/** El periodo que sigue al último cobrado, nunca antes de `inicio`. */
export function siguientePeriodoAuto({ modalidad, ultimoHasta, inicio }) {
  const tras = esFecha(ultimoHasta) ? sumarDias(ultimoHasta, 1) : null;
  const desde = tras && (!inicio || tras > inicio) ? tras : inicio;
  if (modalidad === "semanal") return { desde, hasta: sumarDias(desde, 6) };
  if (modalidad === "quincenal") return { desde, hasta: sumarDias(desde, 14) };
  return { desde, hasta: finDeMes(desde) }; // mensual y por recolección: un mes
}

/**
 * Fecha final de `periodos` periodos seguidos desde `desde` (1 a 12): cobrar
 * 3 meses a mano cubre 3 meses, y la tarea no los vuelve a armar.
 */
export function hastaDePeriodos({ modalidad, desde, periodos }) {
  if (!esFecha(desde)) return null;
  const n = Math.min(12, Math.max(1, Math.trunc(Number(periodos)) || 1));
  let p = siguientePeriodoAuto({ modalidad, ultimoHasta: null, inicio: desde });
  for (let i = 1; i < n; i++) p = siguientePeriodoAuto({ modalidad, ultimoHasta: p.hasta, inicio: desde });
  return p.hasta;
}

/** Los periodos ya terminados que faltan por armar (máximo `tope`). */
export function periodosPorArmar({ modalidad, ultimoHasta, inicio, hoy, tope = 6 }) {
  if (!esFecha(inicio) || !esFecha(hoy)) return [];
  const lista = [];
  let ultimo = ultimoHasta;
  while (lista.length < tope) {
    const p = siguientePeriodoAuto({ modalidad, ultimoHasta: ultimo, inicio });
    if (!(p.hasta < hoy)) break;
    lista.push(p);
    ultimo = p.hasta;
  }
  return lista;
}

/** Hasta dónde ya se cobró o se armó: pagos no cancelados y borradores en cualquier estado. */
export function ultimoHastaDe(pagos, borradores) {
  const fechas = [
    ...(pagos || []).filter((p) => p.pago_estado !== "cancelado").map((p) => p.periodo_hasta),
    ...(borradores || []).map((b) => b.periodo_hasta),
  ].filter(esFecha).sort();
  return fechas.at(-1) || null;
}

export function contarCompletadas(solicitudes, { desde, hasta }) {
  const folios = (solicitudes || [])
    .filter((s) => s.estado === "completada")
    .filter((s) => {
      const f = String(s.fecha_confirmada || s.fecha_pedida || "").slice(0, 10);
      return f >= desde && f <= hasta;
    })
    .map((s) => s.folio);
  return { cantidad: folios.length, folios };
}

export function totalesDe(subtotal, requiereFactura) {
  const s = redondear(subtotal);
  const iva = requiereFactura ? redondear(s * IVA_FACTURA) : 0;
  return { subtotal: s, iva, total: redondear(s + iva) };
}

export function plazoDe(diasCredito) {
  const d = Number(diasCredito) || 0;
  return d > 0 ? d : 7;
}

export function proponerPago({ forma, requiereFactura, diasCredito, periodo, solicitudes, hoy, periodos = 1 }) {
  const hechas = contarCompletadas(solicitudes, periodo);
  const dias = diasEntre(periodo.desde, periodo.hasta) + 1;
  const base = {
    cantidad: hechas.cantidad,
    folios: hechas.folios,
    fechaLimite: sumarDias(hoy, plazoDe(diasCredito)),
    concepto: `Servicio de recolección · ${periodoLegible(periodo.desde, periodo.hasta)}`,
  };
  if (!forma) {
    return { modo: "manual", unitario: 0, esperadas: 0, ...base, ...totalesDe(0, requiereFactura) };
  }
  const unitario = Number(forma.monto) || 0;
  const esperadas = Math.round((dias / 7) * (Number(forma.recolecciones_semana) || 0));
  const porRecoleccion = forma.modalidad === "por-recoleccion";
  const cantidad = porRecoleccion ? hechas.cantidad : Math.max(1, Number(periodos) || 1);
  return {
    modo: "calculado", unitario, esperadas, ...base, cantidad,
    ...totalesDe(unitario * cantidad, requiereFactura),
  };
}

/** Lo que manda la pantalla, revisado; IVA y total se recalculan aquí. */
export function validarPago(entrada = {}, { requiereFactura, hoy }) {
  const concepto = String(entrada.concepto ?? "").trim();
  if (concepto.length < 3 || concepto.length > 200) return { ok: false, motivo: "Escribe el concepto del pago." };
  const s = typeof entrada.subtotal === "number"
    ? { ok: entrada.subtotal >= 0 && entrada.subtotal < 10_000_000, valor: entrada.subtotal }
    : leerMonto(entrada.subtotal);
  if (!s.ok || !(s.valor > 0)) return { ok: false, motivo: "El monto del pago debe ser mayor a cero." };
  const { periodo_desde, periodo_hasta, fecha_limite, clave_envio } = entrada;
  if (!esFecha(periodo_desde) || !esFecha(periodo_hasta)) return { ok: false, motivo: "Revisa las fechas del periodo." };
  if (periodo_desde > periodo_hasta) return { ok: false, motivo: "El periodo termina antes de empezar." };
  if (!esFecha(fecha_limite)) return { ok: false, motivo: "Revisa la fecha límite." };
  if (fecha_limite < hoy) return { ok: false, motivo: "La fecha límite no puede ser antes de hoy." };
  if (typeof clave_envio !== "string" || !UUID.test(clave_envio)) {
    return { ok: false, motivo: "Vuelve a abrir el formulario e inténtalo otra vez." };
  }
  const t = totalesDe(s.valor, requiereFactura);
  const detalle = entrada.detalle && typeof entrada.detalle === "object" ? entrada.detalle : {};
  return {
    ok: true,
    limpio: {
      concepto, subtotal: t.subtotal, iva: t.iva, monto: t.total,
      periodo_desde, periodo_hasta, fecha_limite, clave_envio, detalle,
    },
  };
}

/** "pendiente" | "vencido" | "pagado" | "cancelado" | null si no es un pago. */
export function estadoDePago(pago, hoy) {
  if (!pago || pago.tipo !== "cargo" || !pago.pago_estado) return null;
  if (pago.pago_estado === "pendiente" && pago.fecha_limite && pago.fecha_limite < hoy) return "vencido";
  return pago.pago_estado;
}

export function resumenAbonos(pago, abonos) {
  const abonado = redondear((abonos || [])
    .filter((a) => a.pago_id === pago.id && a.estado === "aplicada")
    .reduce((s, a) => s + Number(a.monto || 0), 0));
  return { abonado, falta: Math.max(0, redondear(Number(pago.monto || 0) - abonado)) };
}

/** El primer pago vivo cuyo periodo se cruza con este (para avisar, no para bloquear). */
export function traslapa({ desde, hasta }, pagos) {
  return (pagos || []).find((p) => p.pago_estado && p.pago_estado !== "cancelado"
    && p.periodo_desde && p.periodo_hasta && p.periodo_desde <= hasta && desde <= p.periodo_hasta) || null;
}

export function mensajePushPago({ id, total, fechaLimite }) {
  return {
    titulo: `Tienes un pago de ${dinero(total)}`,
    cuerpo: `Vence el ${fechaLarga(fechaLimite, { conAnio: false })}. Toca para verlo y pagar.`,
    datos: { tipo: "pago", id },
  };
}

/** { cliente_id: cuántos pagos vencidos } para la pastilla de la lista de clientes. */
export function vencidosPorCliente(filas, hoy) {
  const r = {};
  for (const f of filas || []) {
    if (f.pago_estado === "pendiente" && f.fecha_limite && f.fecha_limite < hoy) r[f.cliente_id] = (r[f.cliente_id] || 0) + 1;
  }
  return r;
}

/**
 * Los pagos como los ve el cliente (portal y apps): sin cancelados, con su
 * estado (vencido incluido), lo abonado y lo que falta. `filas` trae los
 * cargos-pago y los abonos ligados, tal como salen de movimientos_saldo.
 * Primero los vivos (el que vence antes arriba), luego los pagados.
 */
export function pagosParaCliente(filas, hoy) {
  const abonos = (filas || []).filter((f) => f.tipo === "abono" && f.pago_id);
  const pagos = (filas || [])
    .filter((f) => f.tipo === "cargo" && f.pago_estado && f.pago_estado !== "cancelado")
    .map((f) => ({
      id: f.id, folio: f.folio || "", concepto: f.concepto, total: redondear(Number(f.monto) || 0),
      fecha_limite: f.fecha_limite, periodo_desde: f.periodo_desde || null, periodo_hasta: f.periodo_hasta || null,
      estado: estadoDePago(f, hoy), ...resumenAbonos(f, abonos),
    }));
  const vivo = (p) => (p.estado === "pendiente" || p.estado === "vencido" ? 0 : 1);
  return pagos.sort((a, b) => vivo(a) - vivo(b)
    || (vivo(a) === 0 ? String(a.fecha_limite).localeCompare(String(b.fecha_limite)) : String(b.fecha_limite).localeCompare(String(a.fecha_limite))));
}

/**
 * Saldo de cuenta corriente con las mismas reglas que la vista
 * saldos_clientes (db/035): abonos aplicados − cargos no cancelados.
 */
export function saldoDeMovimientos(filas) {
  let saldo = 0;
  for (const m of filas || []) {
    if (m.tipo === "abono" && m.estado === "aplicada") saldo += Number(m.monto) || 0;
    if (m.tipo === "cargo" && m.pago_estado !== "cancelado") saldo -= Number(m.monto) || 0;
  }
  return redondear(saldo);
}

/**
 * Cruza los pagos vivos con el dinero que el cliente ya tiene y no está ligado
 * a ningún pago (un saldo a favor viejo, o un depósito que subió sin elegir
 * pago). Ese dinero "libre" es saldo + lo que falta de los pagos vivos, y
 * cubre primero el que vence antes. Cada pago sale con `porPagar` (lo que de
 * verdad falta) y `cubiertoConSaldo`. Un cargo viejo sin pagar baja el saldo,
 * así que nunca cuenta como saldo a favor.
 */
export function cruzarConSaldo(pagos, saldo) {
  const vivo = (p) => p.estado === "pendiente" || p.estado === "vencido";
  const faltaVivos = (pagos || []).filter(vivo).reduce((t, p) => t + (Number(p.falta) || 0), 0);
  const conocido = saldo !== null && saldo !== "" && Number.isFinite(Number(saldo));
  let libre = conocido ? Math.max(0, redondear(Number(saldo) + faltaVivos)) : 0;
  const orden = [...(pagos || [])].filter(vivo)
    .sort((a, b) => String(a.fecha_limite).localeCompare(String(b.fecha_limite)));
  const cubierto = new Map();
  for (const p of orden) {
    const c = Math.min(libre, Number(p.falta) || 0);
    cubierto.set(p.id, redondear(c));
    libre = redondear(libre - c);
  }
  return (pagos || []).map((p) => {
    const c = cubierto.get(p.id) || 0;
    return { ...p, cubiertoConSaldo: c, porPagar: vivo(p) ? redondear((Number(p.falta) || 0) - c) : 0 };
  });
}

/** El estado de cuenta sin los pagos que la oficina canceló (el saldo ya no los cuenta). */
export function sinPagosCancelados(movimientos) {
  return (movimientos || []).filter((m) => !(m.tipo === "cargo" && m.pago_estado === "cancelado"));
}
