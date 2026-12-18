/**
 * PAGOS AUTOMÁTICOS EN BORRADOR (db/036, 18-dic-2026).
 *
 * Andrei: "Borrador para que vayan aprobando monto por monto". Cada mañana la
 * tarea (`/api/tareas/borradores-pago`) arma, para los clientes con el
 * interruptor prendido, el pago de cada periodo que YA terminó (mes vencido:
 * "primero se da el servicio y después se procede al pago"). El cliente no lo
 * ve ni le mueve el saldo hasta que la oficina lo aprueba; aprobar hace lo
 * mismo que "Generar pago" (`generarPagoCon`), con `clave_envio = borrador.id`
 * para que dos clics no hagan dos pagos.
 *
 * ctx = { sb, anotar, actor?, deps } como en pagos-servidor.mjs; además
 * deps.correoBorradoresListos y deps.usuariosOficina para avisar a la oficina.
 * Sin imports de Next ni de Supabase, para poder probarlo con piezas falsas.
 */
import {
  formaVigente, inicioAutomatico, periodosPorArmar, ultimoHastaDe, proponerPago, contarCompletadas,
  periodoLegible, sumarDias,
} from "./cobro.mjs";
import { generarPagoCon, hoyDe } from "./pagos-servidor.mjs";

const SIN_RECOLECCIONES = "Sin recolecciones en el periodo";
const esDuplicado = (msg) => /duplicate key|unique/i.test(String(msg || ""));

async function leer(q) {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data || [];
}

/** Supabase entrega 1000 filas como máximo: se pide por páginas. */
async function leerTodo(armar, pagina = 1000) {
  const todo = [];
  for (let desde = 0; ; desde += pagina) {
    const filas = await leer(armar().range(desde, desde + pagina - 1));
    todo.push(...filas);
    if (filas.length < pagina) return todo;
  }
}

/** La tarea diaria. Nunca lanza: un cliente que falla no detiene a los demás. */
export async function armarBorradoresCon({ sb, anotar, deps }) {
  const log = deps.log || console;
  const ahora = deps.ahora ? deps.ahora() : new Date();
  const hoy = hoyDe(deps);
  const creados = [];
  const errores = [];
  let omitidos = 0;
  let descartadosSolos = 0;
  try {
    // Solo los clientes que alguna vez prendieron el interruptor; de cada uno
    // se lee lo suyo (revisión final: leer tablas completas topaba en 1000
    // filas y podía tomar una forma vieja o perder un pago).
    const candidatos = [...new Set((await leerTodo(() => sb.from("formas_cobro")
      .select("cliente_id").eq("automatico", true).order("cliente_id"))).map((f) => f.cliente_id))];
    const clientes = [];
    for (let i = 0; i < candidatos.length; i += 200) {
      clientes.push(...await leer(sb.from("clientes").select("id, folio, empresa, estado, requiere_factura, dias_credito")
        .in("id", candidatos.slice(i, i + 200)).neq("estado", "baja")));
    }

    for (const cliente of clientes) {
      try {
        const [formas, pagos, borradores] = await Promise.all([
          leerTodo(() => sb.from("formas_cobro").select("id, cliente_id, modalidad, monto, recolecciones_semana, automatico, vale_desde, creado")
            .eq("cliente_id", cliente.id).order("vale_desde")),
          leerTodo(() => sb.from("movimientos_saldo").select("cliente_id, periodo_hasta, pago_estado")
            .eq("cliente_id", cliente.id).eq("tipo", "cargo").not("pago_estado", "is", null).order("periodo_hasta")),
          leerTodo(() => sb.from("borradores_pago").select("cliente_id, periodo_hasta")
            .eq("cliente_id", cliente.id).order("periodo_hasta")),
        ]);
        const suyas = formas.filter((f) => new Date(f.vale_desde) <= ahora);
        const forma = formaVigente(suyas, ahora);
        if (!forma || forma.automatico !== true || !(Number(forma.monto) > 0)) continue;
        const periodos = periodosPorArmar({
          modalidad: forma.modalidad,
          ultimoHasta: ultimoHastaDe(pagos, borradores),
          inicio: inicioAutomatico(suyas),
          hoy,
        });
        if (!periodos.length) continue;
        // fecha_pedida puede ser anterior si se confirmó después (como en prepararPagoCon).
        const solicitudes = await leer(sb.from("solicitudes_recoleccion")
          .select("folio, estado, fecha_pedida, fecha_confirmada")
          .eq("cliente_id", cliente.id).eq("estado", "completada")
          .gte("fecha_pedida", sumarDias(periodos[0].desde, -60)).lte("fecha_pedida", periodos.at(-1).hasta));

        for (const periodo of periodos) {
          const propuesta = proponerPago({
            forma, requiereFactura: Boolean(cliente.requiere_factura), diasCredito: cliente.dias_credito,
            periodo, solicitudes, hoy,
          });
          const hechas = contarCompletadas(solicitudes, periodo);
          const sinNada = forma.modalidad === "por-recoleccion" && hechas.cantidad === 0;
          const fila = {
            cliente_id: cliente.id, periodo_desde: periodo.desde, periodo_hasta: periodo.hasta,
            modalidad: forma.modalidad, subtotal: propuesta.subtotal, iva: propuesta.iva, monto: propuesta.total,
            recolecciones: hechas.cantidad,
            detalle: {
              concepto: propuesta.concepto, unitario: propuesta.unitario, folios: hechas.folios,
              esperadas: propuesta.esperadas, forma_id: forma.id,
            },
            ...(sinNada ? { estado: "descartado", motivo: SIN_RECOLECCIONES } : { estado: "por-aprobar" }),
          };
          const { error } = await sb.from("borradores_pago").insert(fila).select("id").single();
          if (error) {
            if (esDuplicado(error.message)) { omitidos++; continue; }
            throw new Error(error.message);
          }
          if (sinNada) { descartadosSolos++; continue; }
          creados.push({
            clienteId: cliente.id, folio: cliente.folio, empresa: cliente.empresa,
            periodo: periodoLegible(periodo.desde, periodo.hasta), monto: propuesta.total,
          });
        }
      } catch (e) {
        log.error("[borradores] cliente", cliente.folio, e?.message || e);
        errores.push({ folio: cliente.folio, motivo: String(e?.message || e) });
      }
    }
  } catch (e) {
    log.error("[borradores] no se pudo leer:", e?.message || e);
    return { ok: false, creados, omitidos, descartadosSolos, errores: [...errores, { motivo: String(e?.message || e) }] };
  }

  if (creados.length) await avisarOficina({ sb, deps, log }, creados);
  if (creados.length || errores.length) {
    await anotar?.({
      accion: "borradores_armados", tabla: "borradores_pago", registroId: hoy,
      detalle: { creados: creados.length, omitidos, descartadosSolos, errores: errores.length },
    });
  }
  return { ok: true, creados, omitidos, descartadosSolos, errores };
}

/** Correo a la oficina + push al dueño y los administradores. Nunca lanza. */
async function avisarOficina({ sb, deps, log }, creados) {
  const n = creados.length;
  const texto = `Hay ${n} ${n === 1 ? "pago automático" : "pagos automáticos"} esperando tu revisión.`;
  try {
    if (deps.hayResend?.()) await deps.correoBorradoresListos({ n, clientes: creados });
  } catch (e) {
    log.error("[borradores] correo a la oficina:", e?.message || e);
  }
  try {
    const ids = await deps.usuariosOficina(sb, { log });
    const tokens = await deps.tokensDeUsuarios(sb, ids || [], { log });
    if (tokens.length) {
      await deps.enviarPush(tokens, { titulo: "Pagos por aprobar", cuerpo: texto, datos: { tipo: "borradores" } }, { sb, log });
    }
  } catch (e) {
    log.error("[borradores] push a la oficina:", e?.message || e);
  }
}

const COLUMNAS = "id, cliente_id, periodo_desde, periodo_hasta, modalidad, subtotal, iva, monto, recolecciones, "
  + "detalle, estado, pago_id, motivo, resuelto_por, resuelto_en, creado";

async function leerBorrador(sb, borradorId) {
  const { data, error } = await sb.from("borradores_pago").select(COLUMNAS).eq("id", borradorId).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

/** Los que esperan aprobación, el más viejo primero, con su cliente. */
export async function listarBorradoresCon({ sb, deps = {} }, { clienteId } = {}) {
  try {
    let q = sb.from("borradores_pago").select(COLUMNAS).eq("estado", "por-aprobar");
    if (clienteId) q = q.eq("cliente_id", clienteId);
    const filas = await leer(q.order("periodo_desde", { ascending: true }));
    const ids = [...new Set(filas.map((b) => b.cliente_id))];
    const clientes = ids.length
      ? await leer(sb.from("clientes").select("id, folio, empresa, estado").in("id", ids))
      : [];
    const porId = new Map(clientes.map((c) => [c.id, c]));
    const borradores = filas
      .map((b) => ({ ...b, cliente: porId.get(b.cliente_id) || null }))
      .sort((a, b) => String(a.periodo_desde).localeCompare(String(b.periodo_desde)) || String(a.creado).localeCompare(String(b.creado)));
    return { ok: true, borradores };
  } catch (e) {
    (deps.log || console).error("[borradores] listar:", e?.message || e);
    return { ok: false, motivo: "No se pudieron leer los pagos por aprobar. Intenta de nuevo." };
  }
}

/**
 * Aprobar = "Generar pago" con el periodo del borrador y clave = borrador.id.
 * Si el pago ya existía (doble clic o un intento cortado), no se duplica: se
 * liga y listo.
 */
export async function aprobarBorradorCon(ctx, { borradorId, entrada = {} }) {
  const { sb, anotar, deps } = ctx;
  const log = deps.log || console;
  try {
    const b = await leerBorrador(sb, borradorId);
    if (!b) return { ok: false, motivo: "No encontramos ese borrador." };
    if (b.estado === "aprobado") return { ok: true, yaEstaba: true, pagoId: b.pago_id };
    if (b.estado !== "por-aprobar") return { ok: false, motivo: "Ese borrador ya se descartó." };
    const r = await generarPagoCon(ctx, {
      clienteId: b.cliente_id,
      entrada: {
        concepto: entrada.concepto, subtotal: entrada.subtotal, fecha_limite: entrada.fecha_limite,
        periodo_desde: b.periodo_desde, periodo_hasta: b.periodo_hasta, clave_envio: b.id,
        detalle: { ...(b.detalle || {}), ...(entrada.detalle || {}), borrador: b.id, automatico: true },
      },
    });
    if (!r.ok) return r;
    const { error } = await sb.from("borradores_pago")
      .update({ estado: "aprobado", pago_id: r.pago.id, resuelto_por: ctx.actor?.id || null }).eq("id", b.id).eq("estado", "por-aprobar");
    if (error) {
      log.error("[borradores] marcar aprobado:", error.message);
      return { ok: false, motivo: "El pago se mandó, pero el borrador no quedó marcado. Vuelve a darle a Aprobar: no se duplica." };
    }
    await anotar({
      accion: "borrador_aprobado", tabla: "borradores_pago", registroId: b.id,
      detalle: { pago: r.pago.id, total: r.pago.monto, calculado: Number(b.monto) },
    });
    return { ok: true, pago: r.pago, avisos: r.avisos, ...(r.yaEstaba ? { yaEstaba: true } : {}) };
  } catch (e) {
    log.error("[borradores] aprobar:", e?.message || e);
    return { ok: false, motivo: "No se pudo aprobar. Intenta de nuevo: no se duplica." };
  }
}

export async function descartarBorradorCon({ sb, anotar, actor, deps = {} }, { borradorId, motivo }) {
  const m = String(motivo ?? "").trim();
  if (!m) return { ok: false, motivo: "Escribe por qué se descarta." };
  if (m.length > 300) return { ok: false, motivo: "El motivo es muy largo (máximo 300 letras)." };
  try {
    const b = await leerBorrador(sb, borradorId);
    if (!b) return { ok: false, motivo: "No encontramos ese borrador." };
    if (b.estado === "descartado") return { ok: true, yaEstaba: true };
    if (b.estado !== "por-aprobar") return { ok: false, motivo: "Ese borrador ya se aprobó: si hace falta, cancela el pago." };
    const { error } = await sb.from("borradores_pago")
      .update({ estado: "descartado", motivo: m, resuelto_por: actor?.id || null }).eq("id", b.id).eq("estado", "por-aprobar");
    if (error) throw new Error(error.message);
    await anotar({ accion: "borrador_descartado", tabla: "borradores_pago", registroId: b.id, detalle: { motivo: m } });
    return { ok: true };
  } catch (e) {
    (deps.log || console).error("[borradores] descartar:", e?.message || e);
    return { ok: false, motivo: "No se pudo descartar. Intenta de nuevo." };
  }
}
