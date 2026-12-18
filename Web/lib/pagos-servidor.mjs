/**
 * PAGOS — el trabajo de servidor de la forma de cobro y los pagos.
 *
 * Todas reciben `ctx = { sb, anotar, actor: { id, correo }, deps }`:
 *   sb      cliente de Supabase con la llave de servicio (el permiso ya lo
 *           revisó la acción que llama; la base vuelve a cuidar el dinero).
 *   anotar  bitácora.
 *   deps    { hayResend, correoPagoGenerado, enviarPush, tokensDeUsuarios,
 *             usuariosClienteDe, ahora?, log? }
 *
 * Regla de oro: el correo y la notificación NUNCA tumban la operación. El pago
 * queda creado y se guarda qué no salió (aviso_error) para "Reenviar aviso".
 *
 * Sin imports de Next ni de Supabase, para poder probarlo con piezas falsas.
 */
import {
  hoyEnReynosa, formaVigente, periodoPorDefecto, proponerPago, validarPago, estadoDePago,
  resumenAbonos, traslapa, mensajePushPago, periodoLegible, sumarDias, FORMAS_PAGO, validarFormaCobro,
  pagosParaCliente, cruzarConSaldo, saldoDeMovimientos, totalesDe,
} from "./cobro.mjs";

export const COLUMNAS_PAGO = "id, folio, cliente_id, tipo, concepto, monto, subtotal, iva, estado, pago_estado, "
  + "fecha_limite, periodo_desde, periodo_hasta, detalle, pagado_en, pagado_por, cancelado_motivo, "
  + "enviado_por, clave_envio, avisado_en, aviso_error, creado";

const SIN_AVISO = "No se avisó: el cliente no tiene correo ni app.";

export const hoyDe = (deps) => hoyEnReynosa(deps.ahora ? deps.ahora() : new Date());
const ahoraIso = (deps) => (deps.ahora ? deps.ahora() : new Date()).toISOString();

async function leerCliente(sb, clienteId) {
  const { data, error } = await sb.from("clientes")
    .select("id, folio, empresa, correo, requiere_factura, dias_credito")
    .eq("id", clienteId).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function leerPago(sb, { clienteId, pagoId }) {
  const { data, error } = await sb.from("movimientos_saldo").select(COLUMNAS_PAGO)
    .eq("id", pagoId).eq("cliente_id", clienteId).eq("tipo", "cargo").maybeSingle();
  if (error) throw new Error(error.message);
  return data?.pago_estado ? data : null;
}

async function abonosLigados(sb, { clienteId, pagoId }) {
  let q = sb.from("movimientos_saldo").select("id, pago_id, estado, monto")
    .eq("cliente_id", clienteId).eq("tipo", "abono");
  q = pagoId ? q.eq("pago_id", pagoId) : q.not("pago_id", "is", null);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data || [];
}

/** Todos los movimientos del cliente, para el saldo y el dinero libre (mismas reglas que saldos_clientes). */
async function movimientosDe(sb, clienteId) {
  const { data, error } = await sb.from("movimientos_saldo")
    .select("id, tipo, monto, estado, pago_estado, pago_id, fecha_limite, concepto")
    .eq("cliente_id", clienteId);
  if (error) throw new Error(error.message);
  return data || [];
}

async function formasDe(sb, clienteId) {
  const { data, error } = await sb.from("formas_cobro")
    .select("id, cliente_id, modalidad, monto, recolecciones_semana, forma_pago, nota, automatico, vale_desde, creado, creado_por, creador:perfiles(nombre)")
    .eq("cliente_id", clienteId).order("vale_desde", { ascending: false });
  if (error) throw new Error(error.message);
  return data || [];
}

async function pagosDe(sb, clienteId) {
  const { data, error } = await sb.from("movimientos_saldo").select(COLUMNAS_PAGO)
    .eq("cliente_id", clienteId).eq("tipo", "cargo").not("pago_estado", "is", null)
    .order("creado", { ascending: false });
  if (error) throw new Error(error.message);
  return data || [];
}

/** Pagos automáticos que esperan aprobación (db/036), el más viejo primero. */
async function borradoresDe(sb, clienteId) {
  const { data, error } = await sb.from("borradores_pago")
    .select("id, cliente_id, periodo_desde, periodo_hasta, modalidad, subtotal, iva, monto, recolecciones, estado, creado")
    .eq("cliente_id", clienteId).eq("estado", "por-aprobar").order("periodo_desde", { ascending: true });
  if (error) throw new Error(error.message);
  return data || [];
}

const ORDEN = { vencido: 0, pendiente: 0, pagado: 1, cancelado: 1 };

/** Pendientes y vencidos primero (el que vence antes arriba); luego lo demás, lo más nuevo arriba. */
function ordenar(pagos) {
  return [...pagos].sort((a, b) => {
    const d = (ORDEN[a.estado] ?? 1) - (ORDEN[b.estado] ?? 1);
    if (d) return d;
    if (ORDEN[a.estado] === 0) return String(a.fecha_limite).localeCompare(String(b.fecha_limite));
    return String(b.creado).localeCompare(String(a.creado));
  });
}

export async function cobroDeClienteCon({ sb, deps }, { clienteId }) {
  try {
    const hoy = hoyDe(deps);
    const [formas, pagos, abonos, movs, borradores] = await Promise.all([
      formasDe(sb, clienteId), pagosDe(sb, clienteId), abonosLigados(sb, { clienteId }), movimientosDe(sb, clienteId),
      borradoresDe(sb, clienteId),
    ]);
    const vigente = formaVigente(formas, deps.ahora ? deps.ahora() : new Date());
    const saldo = saldoDeMovimientos(movs);
    // Cuánto de cada pago ya lo cubre dinero que el cliente tiene sin ligar
    // (revisión final, 18-dic-2026): así la oficina no lo cobra dos veces.
    const lista = cruzarConSaldo(
      pagos.map((p) => ({ ...p, estado_pago: p.pago_estado, estado: estadoDePago(p, hoy), ...resumenAbonos(p, abonos) })),
      saldo,
    );
    return { ok: true, formas, vigente, pagos: ordenar(lista), hoy, saldo, borradores };
  } catch (e) {
    (deps.log || console).error("[pagos] cobroDeCliente:", e?.message || e);
    return { ok: false, motivo: "No se pudo leer la forma de cobro. Intenta de nuevo." };
  }
}

export async function prepararPagoCon({ sb, deps }, { clienteId, borradorId = null }) {
  try {
    const hoy = hoyDe(deps);
    const cliente = await leerCliente(sb, clienteId);
    if (!cliente) return { ok: false, motivo: "No encontramos ese cliente." };
    const [formas, pagos] = await Promise.all([formasDe(sb, clienteId), pagosDe(sb, clienteId)]);
    const forma = formaVigente(formas, deps.ahora ? deps.ahora() : new Date());
    // Aprobar un borrador (db/036): su periodo manda.
    let borrador = null;
    if (borradorId) {
      const { data, error: eb } = await sb.from("borradores_pago")
        .select("id, cliente_id, periodo_desde, periodo_hasta, modalidad, subtotal, iva, monto, recolecciones, detalle, estado, creado")
        .eq("id", borradorId).eq("cliente_id", clienteId).maybeSingle();
      if (eb) throw new Error(eb.message);
      if (!data || data.estado !== "por-aprobar") return { ok: false, motivo: "Ese borrador ya no está por aprobar." };
      borrador = data;
    }
    const vivos = pagos.filter((p) => p.pago_estado !== "cancelado" && p.periodo_hasta);
    const ultimoHasta = vivos.map((p) => p.periodo_hasta).sort().at(-1) || null;
    const periodo = borrador
      ? { desde: borrador.periodo_desde, hasta: borrador.periodo_hasta }
      : periodoPorDefecto({ modalidad: forma?.modalidad || "por-recoleccion", ultimoHasta, hoy });
    // fecha_pedida puede ser anterior al periodo si se confirmó después: se
    // trae un margen y cobro.mjs decide con la fecha confirmada.
    const { data: solicitudes, error } = await sb.from("solicitudes_recoleccion")
      .select("folio, estado, fecha_pedida, fecha_confirmada")
      .eq("cliente_id", clienteId).eq("estado", "completada")
      .gte("fecha_pedida", sumarDias(periodo.desde, -60)).lte("fecha_pedida", periodo.hasta);
    if (error) throw new Error(error.message);
    let propuesta = proponerPago({
      forma, requiereFactura: Boolean(cliente.requiere_factura), diasCredito: cliente.dias_credito,
      periodo, solicitudes: solicitudes || [], hoy,
    });
    // Con borrador: se propone lo que se armó, salvo que la forma de cobro haya
    // cambiado después; entonces se avisa y se propone lo nuevo.
    let cambioForma = null;
    if (borrador) {
      const entonces = formaVigente(formas, new Date(borrador.creado));
      const cambio = forma && entonces && forma.id !== entonces.id
        && (Number(forma.monto) !== Number(entonces.monto) || forma.modalidad !== entonces.modalidad);
      if (cambio) cambioForma = { antes: Number(borrador.subtotal), ahora: propuesta.subtotal };
      else propuesta = { ...propuesta, ...totalesDe(Number(borrador.subtotal), Boolean(cliente.requiere_factura)) };
    }
    return {
      ok: true, propuesta, periodo, hoy, forma, borrador, cambioForma,
      traslape: traslapa(periodo, pagos),
      pagos: pagos.map((p) => ({ id: p.id, folio: p.folio, periodo_desde: p.periodo_desde, periodo_hasta: p.periodo_hasta, pago_estado: p.pago_estado })),
      cliente: { requiere_factura: Boolean(cliente.requiere_factura), dias_credito: Number(cliente.dias_credito) || 0 },
    };
  } catch (e) {
    (deps.log || console).error("[pagos] preparar:", e?.message || e);
    return { ok: false, motivo: "No se pudo calcular el pago. Intenta de nuevo." };
  }
}

/** Correo + notificación. Nunca lanza: devuelve qué salió y lo guarda en el pago. */
async function avisar({ sb, deps }, cliente, pago, { forma } = {}) {
  const log = deps.log || console;
  const motivos = [];
  let correo = false;
  let push = 0;
  let tokens = [];
  if (cliente.correo) {
    if (deps.hayResend()) {
      try {
        await deps.correoPagoGenerado({
          correo: cliente.correo, empresa: cliente.empresa, concepto: pago.concepto,
          periodo: periodoLegible(pago.periodo_desde, pago.periodo_hasta),
          subtotal: Number(pago.subtotal), iva: Number(pago.iva), total: Number(pago.monto),
          fechaLimite: pago.fecha_limite, formaPago: forma ? FORMAS_PAGO[forma.forma_pago] : null,
          enlace: "https://morcast.mx",
        });
        correo = true;
      } catch (e) {
        log.error("[pagos] correo:", e?.message || e);
        motivos.push("el correo no salió");
      }
    } else {
      motivos.push("el correo no está configurado");
    }
  }
  try {
    const usuarios = await deps.usuariosClienteDe(sb, [cliente.id], { log });
    tokens = await deps.tokensDeUsuarios(sb, usuarios || [], { log });
    if (tokens.length) {
      const r = await deps.enviarPush(tokens, mensajePushPago({ id: pago.id, total: pago.monto, fechaLimite: pago.fecha_limite }), { sb, log });
      push = r?.enviadas || 0;
      if (!push) motivos.push("la notificación no llegó a ningún teléfono");
    }
  } catch (e) {
    log.error("[pagos] push:", e?.message || e);
    motivos.push("la notificación no salió");
  }

  let aviso_error = null;
  if (!cliente.correo && !tokens.length) aviso_error = SIN_AVISO;
  else if (!correo && !push) aviso_error = `No se avisó: ${motivos.join("; ")}.`;
  else if (motivos.length) aviso_error = `Aviso parcial: ${motivos.join("; ")}.`;
  const cambios = { aviso_error };
  if (correo || push) cambios.avisado_en = ahoraIso(deps);
  try {
    const { error } = await sb.from("movimientos_saldo").update(cambios).eq("id", pago.id);
    if (error) throw new Error(error.message);
  } catch (e) {
    log.error("[pagos] no se guardó el aviso:", e?.message || e);
  }
  return { correo, push, ...(aviso_error ? { error: aviso_error } : {}) };
}

export async function generarPagoCon(ctx, { clienteId, entrada }) {
  const { sb, anotar, actor, deps } = ctx;
  const log = deps.log || console;
  try {
    const cliente = await leerCliente(sb, clienteId);
    if (!cliente) return { ok: false, motivo: "No encontramos ese cliente." };
    const v = validarPago(entrada, { requiereFactura: Boolean(cliente.requiere_factura), hoy: hoyDe(deps) });
    if (!v.ok) return v;
    const fila = {
      cliente_id: clienteId, tipo: "cargo", estado: "aplicada", pago_estado: "pendiente", fecha: hoyDe(deps),
      ...v.limpio, enviado_por: actor.id,
    };
    const { data: pago, error } = await sb.from("movimientos_saldo").insert(fila).select(COLUMNAS_PAGO).single();
    if (error) {
      if (/clave_envio/.test(error.message)) {
        const { data: ya } = await sb.from("movimientos_saldo").select(COLUMNAS_PAGO)
          .eq("clave_envio", v.limpio.clave_envio).eq("cliente_id", clienteId).maybeSingle();
        if (ya) return { ok: true, pago: ya, yaEstaba: true };
      }
      throw new Error(error.message);
    }
    await anotar({
      accion: "pago_generado", tabla: "movimientos_saldo", registroId: pago.id,
      detalle: { cliente: cliente.folio, total: pago.monto, fecha_limite: pago.fecha_limite },
    });
    const formas = await formasDe(sb, clienteId).catch(() => []);
    const avisos = await avisar(ctx, cliente, pago, { forma: formaVigente(formas) });
    return { ok: true, pago, avisos };
  } catch (e) {
    log.error("[pagos] generar:", e?.message || e);
    return { ok: false, motivo: "No se pudo generar el pago. Intenta de nuevo." };
  }
}

export async function reenviarAvisoPagoCon(ctx, { clienteId, pagoId }) {
  const { sb, anotar, deps } = ctx;
  try {
    const pago = await leerPago(sb, { clienteId, pagoId });
    if (!pago) return { ok: false, motivo: "No encontramos ese pago." };
    if (pago.pago_estado !== "pendiente") return { ok: false, motivo: "Ese pago ya no está pendiente." };
    const cliente = await leerCliente(sb, clienteId);
    if (!cliente) return { ok: false, motivo: "No encontramos ese cliente." };
    const formas = await formasDe(sb, clienteId).catch(() => []);
    const avisos = await avisar(ctx, cliente, pago, { forma: formaVigente(formas) });
    await anotar({ accion: "pago_reenviado", tabla: "movimientos_saldo", registroId: pago.id, detalle: { avisos } });
    return { ok: true, avisos };
  } catch (e) {
    (deps.log || console).error("[pagos] reenviar:", e?.message || e);
    return { ok: false, motivo: "No se pudo reenviar el aviso. Intenta de nuevo." };
  }
}

export async function marcarPagadoCon({ sb, anotar, actor, deps }, { clienteId, pagoId, nota }) {
  try {
    const pago = await leerPago(sb, { clienteId, pagoId });
    if (!pago) return { ok: false, motivo: "No encontramos ese pago." };
    if (pago.pago_estado === "pagado") return { ok: true, yaEstaba: true };
    if (pago.pago_estado !== "pendiente") return { ok: false, motivo: "Un pago cancelado no se marca como pagado." };
    const movs = await movimientosDe(sb, clienteId);
    // Un depósito ligado que todavía no se revisa: si se marca pagado y luego
    // se aplica, el cliente queda con dinero que no dio (revisión final).
    if (movs.some((m) => m.tipo === "abono" && m.pago_id === pagoId && m.estado === "por-verificar")) {
      return {
        ok: false,
        motivo: "Este pago tiene un depósito del cliente esperando revisión. Aplícalo o recházalo en Saldos de clientes.",
      };
    }
    // Lo que falta, descontando el dinero que el cliente ya tiene sin ligar
    // (subió su depósito sin elegir pago, o tenía saldo a favor): ese no se
    // vuelve a abonar.
    const cruzado = cruzarConSaldo(pagosParaCliente(movs, hoyDe(deps)), saldoDeMovimientos(movs));
    const este = cruzado.find((p) => p.id === pagoId);
    if (!este) return { ok: true, yaEstaba: true };
    const n = String(nota ?? "").trim().slice(0, 300);
    if (este.porPagar > 0) {
      const { error } = await sb.from("movimientos_saldo").insert({
        cliente_id: clienteId, tipo: "abono", estado: "aplicada", monto: este.porPagar, pago_id: pagoId,
        fecha: hoyDe(deps),
        concepto: n ? `Pago registrado por la oficina · ${n}` : "Pago registrado por la oficina",
        verificado_por: actor.id,
      });
      if (error) throw new Error(error.message);
    }
    // Si se cubrió con saldo libre, el abono nuevo (o ninguno) no llega al
    // total y la base no lo marca sola: se marca aquí.
    const { error: e2 } = await sb.from("movimientos_saldo")
      .update({ pago_estado: "pagado", pagado_en: ahoraIso(deps), pagado_por: actor.id })
      .eq("id", pagoId).eq("pago_estado", "pendiente");
    if (e2) throw new Error(e2.message);
    await anotar({
      accion: "pago_marcado", tabla: "movimientos_saldo", registroId: pagoId,
      detalle: { monto: este.porPagar, con_saldo: este.cubiertoConSaldo, nota: n || null },
    });
    return { ok: true, conSaldo: este.cubiertoConSaldo };
  } catch (e) {
    (deps.log || console).error("[pagos] marcar pagado:", e?.message || e);
    return { ok: false, motivo: "No se pudo marcar como pagado. Intenta de nuevo." };
  }
}

export async function cancelarPagoCon({ sb, anotar, deps }, { clienteId, pagoId, motivo }) {
  const m = String(motivo ?? "").trim();
  if (m.length < 3) return { ok: false, motivo: "Escribe por qué se cancela." };
  try {
    const pago = await leerPago(sb, { clienteId, pagoId });
    if (!pago) return { ok: false, motivo: "No encontramos ese pago." };
    if (pago.pago_estado !== "pendiente") return { ok: false, motivo: "Solo se cancela un pago pendiente." };
    const { abonado } = resumenAbonos(pago, await abonosLigados(sb, { clienteId, pagoId }));
    if (abonado > 0) return { ok: false, motivo: "Este pago ya tiene pagos aplicados: no se puede cancelar." };
    const { error } = await sb.from("movimientos_saldo")
      .update({ pago_estado: "cancelado", cancelado_motivo: m.slice(0, 300) })
      .eq("id", pagoId).eq("pago_estado", "pendiente");
    if (error) throw new Error(error.message);
    await anotar({ accion: "pago_cancelado", tabla: "movimientos_saldo", registroId: pagoId, detalle: { motivo: m } });
    return { ok: true };
  } catch (e) {
    (deps.log || console).error("[pagos] cancelar:", e?.message || e);
    return { ok: false, motivo: "No se pudo cancelar el pago. Intenta de nuevo." };
  }
}

/**
 * Guarda una forma de cobro nueva (la de antes queda en el historial).
 * Aquí `sb` es la SESIÓN de quien guarda: la base decide (permiso precios).
 * Factura y plazo viven en `clientes`; si cambiaron, se piden a
 * deps.cambiarFactura / deps.cambiarPlazo (cada una con su propio candado).
 */
export async function guardarFormaCobroCon({ sb, anotar, actor, deps = {} }, { clienteId, forma, requiereFactura, diasCredito }) {
  const v = validarFormaCobro(forma);
  if (!v.ok) return v;
  const plazo = diasCredito === undefined || diasCredito === null || diasCredito === "" ? null : Number(diasCredito);
  if (plazo !== null && (!Number.isInteger(plazo) || plazo < 0 || plazo > 120)) {
    return { ok: false, motivo: "El plazo para pagar va de 0 a 120 días." };
  }
  const { data: actual } = await sb.from("clientes").select("id, folio, requiere_factura, dias_credito").eq("id", clienteId).maybeSingle();
  if (!actual) return { ok: false, motivo: "No encontramos ese cliente." };
  const { data, error } = await sb.from("formas_cobro")
    .insert({ ...v.limpio, cliente_id: clienteId, creado_por: actor.id }).select("id").single();
  if (error) {
    if (/row-level security|permission/i.test(error.message)) {
      return { ok: false, motivo: 'Para cambiar cuánto se le cobra a un cliente necesitas el permiso "Precios". Pídeselo al dueño.' };
    }
    (deps.log || console).error("[pagos] forma de cobro:", error.message);
    return { ok: false, motivo: "No se guardó la forma de cobro. Intenta de nuevo." };
  }
  const avisos = [];
  if (typeof requiereFactura === "boolean" && requiereFactura !== Boolean(actual.requiere_factura) && deps.cambiarFactura) {
    const r = await deps.cambiarFactura(requiereFactura);
    if (!r?.ok) avisos.push(r?.motivo || "No se cambió la factura.");
  }
  if (plazo !== null && plazo !== (Number(actual.dias_credito) || 0) && deps.cambiarPlazo) {
    const r = await deps.cambiarPlazo(plazo);
    if (!r?.ok) avisos.push(r?.motivo || "No se cambió el plazo.");
  }
  await anotar({
    accion: "forma_cobro_guardada", tabla: "formas_cobro", registroId: data?.id || clienteId,
    detalle: { cliente: actual.folio, ...v.limpio, nota: undefined, requiereFactura, plazo },
  });
  return { ok: true, id: data?.id, avisos };
}
