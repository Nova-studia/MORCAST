"use client";

import { useEffect, useRef, useState } from "react";
import { Receipt, PaperPlaneTilt, ArrowClockwise, CheckCircle, XCircle, WarningCircle, Robot } from "@phosphor-icons/react/dist/ssr";
import {
  prepararPagoAccion, generarPagoAccion, reenviarAvisoPagoAccion, marcarPagadoAccion, cancelarPagoAccion,
  aprobarBorradorAccion, descartarBorradorAccion,
} from "@/app/acciones-cobro";
import { totalesDe, dinero, fechaLarga, periodoLegible, traslapa, MODALIDADES_COBRO, fechaDeInstante, montoPorPeriodos, hastaDePeriodos } from "@/lib/cobro.mjs";
import { leerMonto } from "@/lib/precios.mjs";

/**
 * PAGOS del cliente (18-dic-2026): generar un pago con fecha límite, la lista
 * (pendiente / vencido / pagado / cancelado), reenviar el aviso, marcarlo
 * pagado (efectivo o depósito visto) y cancelarlo con motivo.
 *
 * El IVA y el total se ven en vivo aquí, pero el servidor los vuelve a
 * calcular (cobro.mjs → validarPago). La clave de envío se crea al ABRIR el
 * formulario: un doble clic en "Mandar pago" manda la misma y la base no deja
 * entrar dos (db/035).
 *
 * BORRADORES (db/036): los pagos automáticos que armó la tarea de la mañana.
 * "Revisar y aprobar" abre este mismo formulario con el periodo del borrador
 * (fijo) y la clave = id del borrador; mandarlo los aprueba. Desde Saldos se
 * llega con ?borrador=<id> y se abre solo.
 */

const PASTILLA = {
  pendiente: ["prog", "Pendiente"],
  vencido: ["mal", "Vencido"],
  pagado: ["ok", "Pagado"],
  cancelado: ["", "Cancelado"],
};

function textoAvisos(a) {
  if (!a) return "";
  const partes = [];
  if (a.correo) partes.push("por correo");
  if (a.push) partes.push(`a ${a.push} teléfono${a.push === 1 ? "" : "s"}`);
  if (partes.length && !a.error) return `Pago mandado. Se avisó ${partes.join(" y ")}.`;
  if (partes.length) return `Pago mandado. Se avisó ${partes.join(" y ")}. ${a.error}`;
  return `Pago mandado. ${a.error || "No se avisó al cliente."}`;
}

export default function FichaPagos({ cliente, cobro, puedeCobrar, onCambio }) {
  const [form, setForm] = useState(null);     // formulario de pago nuevo
  const [prep, setPrep] = useState(null);     // lo que propuso el servidor
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [accion, setAccion] = useState(null); // { tipo: "pagado"|"cancelar", pago, texto }
  const [descartando, setDescartando] = useState(null); // { id, texto }
  const enviando = useRef(false);
  const abrioBorrador = useRef(false);

  const pagos = cobro?.pagos || [];
  const borradores = cobro?.borradores || [];
  const factura = Boolean(cliente.requiere_factura);

  const abrir = async (borrador = null) => {
    setError(""); setAviso(""); setOcupado(true);
    let r;
    try {
      r = await prepararPagoAccion(cliente.id, borrador?.id || null);
    } catch {
      r = { ok: false, motivo: "No hubo respuesta del servidor. Revisa tu conexión e intenta de nuevo." };
    } finally {
      setOcupado(false);
    }
    if (!r.ok) { setError(r.motivo || "No se pudo calcular el pago."); return; }
    setPrep(r);
    setForm({
      concepto: r.propuesta.concepto,
      desde: r.periodo.desde,
      hasta: r.periodo.hasta,
      periodos: "1",
      subtotal: r.propuesta.subtotal ? String(r.propuesta.subtotal) : "",
      fecha_limite: r.propuesta.fechaLimite,
      // Con borrador, la clave es su id: aprobar dos veces no hace dos pagos.
      clave_envio: borrador ? borrador.id : crypto.randomUUID(),
      borradorId: borrador?.id || null,
    });
    setTimeout(() => document.getElementById("pagos")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };

  // Desde "Pagos por aprobar" (Saldos) se llega con ?borrador=<id>.
  useEffect(() => {
    if (abrioBorrador.current || !borradores.length) return;
    const id = new URLSearchParams(window.location.search).get("borrador");
    const b = id && borradores.find((x) => x.id === id);
    if (!b) return;
    abrioBorrador.current = true;
    abrir(b);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [borradores]);

  const subtotalNum = (() => {
    const m = leerMonto(form?.subtotal ?? "");
    return m.ok ? m.valor : 0;
  })();
  const totales = totalesDe(subtotalNum, factura);
  const fija = prep?.forma && prep.forma.modalidad !== "por-recoleccion";
  const cruce = form && prep ? traslapa({ desde: form.desde, hasta: form.hasta }, prep.pagos) : null;

  const cambiarPeriodos = (n) => {
    // redondeado: $1,250.10 × 3 daba "3750.2999999999997" y el botón se trababa.
    // Y la fecha final cubre esos periodos (revisión final): si no, la tarea
    // de pagos automáticos volvería a armar meses ya cobrados.
    const hasta = hastaDePeriodos({ modalidad: prep.forma.modalidad, desde: form.desde, periodos: n }) || form.hasta;
    setForm({ ...form, periodos: n, hasta, subtotal: String(montoPorPeriodos(prep.forma.monto, n)) });
  };

  const mandar = async () => {
    if (enviando.current) return;
    enviando.current = true;
    setOcupado(true); setError(""); setAviso("");
    // Si la red se cae la acción lanza: sin esto el botón se quedaba en
    // "Mandando…". Reintentar es seguro: la misma clave_envio no duplica.
    let r;
    const detalle = {
      modalidad: prep.forma?.modalidad || "manual",
      unitario: prep.propuesta.unitario, recolecciones: prep.propuesta.cantidad,
      folios: prep.propuesta.folios, esperadas: prep.propuesta.esperadas,
      periodos: fija && !form.borradorId ? Math.min(12, Math.max(1, Math.trunc(Number(form.periodos)) || 1)) : undefined,
    };
    try {
      r = form.borradorId
        ? await aprobarBorradorAccion({
          borradorId: form.borradorId,
          entrada: { concepto: form.concepto, subtotal: form.subtotal, fecha_limite: form.fecha_limite, detalle },
        })
        : await generarPagoAccion({
          clienteId: cliente.id,
          entrada: {
            concepto: form.concepto, subtotal: form.subtotal,
            periodo_desde: form.desde, periodo_hasta: form.hasta, fecha_limite: form.fecha_limite,
            clave_envio: form.clave_envio, detalle,
          },
        });
    } catch {
      r = { ok: false, motivo: "No hubo respuesta del servidor. Revisa tu conexión y vuelve a darle: no se duplica." };
    } finally {
      setOcupado(false);
      enviando.current = false;
    }
    if (!r.ok) { setError(r.motivo || "No se mandó el pago."); return; }
    setForm(null); setPrep(null);
    setAviso(r.yaEstaba ? "Ese pago ya se había mandado." : textoAvisos(r.avisos));
    if (form.borradorId && typeof window !== "undefined") {
      // Que recargar la página no vuelva a abrir el borrador ya aprobado.
      window.history.replaceState(null, "", window.location.pathname);
    }
    onCambio?.();
  };

  const correr = async (promesa, ok) => {
    setOcupado(true); setError(""); setAviso("");
    let r;
    try {
      r = await promesa;
    } catch {
      r = { ok: false, motivo: "No hubo respuesta del servidor. Revisa tu conexión e intenta de nuevo." };
    } finally {
      setOcupado(false);
    }
    if (!r.ok) { setError(r.motivo || "No se pudo."); return false; }
    setAviso(typeof ok === "function" ? ok(r) : ok);
    onCambio?.();
    return true;
  };

  return (
    <div className="pt-card" style={{ marginBottom: "1.1rem" }} id="pagos">
      <div className="pt-card-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
        <h2>Pagos</h2>
        {!form && (
          <button className="pt-btn pt-btn-verde" disabled={ocupado} onClick={() => abrir()}>
            <Receipt /> {ocupado ? "Calculando…" : "Generar pago"}
          </button>
        )}
      </div>

      {error && <div className="pt-login-error" role="alert" style={{ marginBottom: "0.8rem" }}><WarningCircle /> {error}</div>}
      {aviso && <div className="pt-nota-demo" role="status" style={{ marginBottom: "0.8rem" }}><CheckCircle /> {aviso}</div>}

      {!form && borradores.length > 0 && (
        <div className="pt-card" style={{ marginBottom: "0.9rem" }} id="borradores">
          <strong><Robot style={{ verticalAlign: "-2px" }} /> Pagos automáticos por aprobar ({borradores.length})</strong>
          <p style={{ color: "var(--mc-gris)", fontSize: "0.85rem", margin: "0.3rem 0 0.4rem" }}>
            Se armaron solos al terminar el periodo. El cliente no los ve hasta que los apruebes.
          </p>
          {borradores.map((b) => (
            <div key={b.id} style={{ borderTop: "1px solid var(--mc-linea)", padding: "0.6rem 0", display: "flex", gap: "0.8rem", flexWrap: "wrap", alignItems: "center" }}>
              <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                <div>{periodoLegible(b.periodo_desde, b.periodo_hasta)}</div>
                <div style={{ color: "var(--mc-gris)", fontSize: "0.82rem" }}>
                  {MODALIDADES_COBRO[b.modalidad]} · {b.recolecciones} recolecci{b.recolecciones === 1 ? "ón" : "ones"} en el periodo
                </div>
              </div>
              <div className="num" style={{ fontWeight: 700, minWidth: 110, textAlign: "right" }}>{dinero(b.monto)}</div>
              <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                <button className="pt-btn pt-btn-verde" disabled={ocupado} onClick={() => abrir(b)}><CheckCircle /> Revisar y aprobar</button>
                <button className="pt-btn" disabled={ocupado} onClick={() => setDescartando({ id: b.id, texto: "" })}><XCircle /> Descartar</button>
              </div>
              {descartando?.id === b.id && (
                <div className="pt-card" style={{ flex: "1 1 100%", marginTop: "0.3rem" }}>
                  <div className="pt-campo">
                    <label htmlFor={`desc-${b.id}`}>¿Por qué se descarta?</label>
                    <input id={`desc-${b.id}`} className="pt-input" maxLength={300} value={descartando.texto}
                      placeholder="Ej. ya se le cobró a mano" onChange={(e) => setDescartando({ ...descartando, texto: e.target.value })} />
                  </div>
                  <div style={{ display: "flex", gap: "0.5rem" }}>
                    <button className="pt-btn" onClick={() => setDescartando(null)}>Volver</button>
                    <button className="pt-btn pt-btn-verde" disabled={ocupado || descartando.texto.trim().length < 3}
                      onClick={async () => {
                        const ok = await correr(descartarBorradorAccion({ borradorId: b.id, motivo: descartando.texto }), "Borrador descartado. No se le cobra nada.");
                        if (ok) setDescartando(null);
                      }}>
                      {ocupado ? "Guardando…" : "Descartar"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {form && (
        <div className="pt-card" style={{ marginBottom: "0.9rem" }}>
          <strong>{form.borradorId ? "Aprobar pago automático" : "Pago nuevo"}</strong>
          {prep.cambioForma && (
            <div className="pt-badge alerta" role="status" style={{ display: "block", margin: "0.4rem 0", whiteSpace: "normal" }}>
              La forma de cobro cambió después de armar este borrador: antes {dinero(prep.cambioForma.antes)}, ahora {dinero(prep.cambioForma.ahora)}. Te propongo el monto nuevo; corrígelo si no aplica a este periodo.
            </div>
          )}
          <p style={{ color: "var(--mc-gris)", fontSize: "0.85rem", margin: "0.3rem 0 0.6rem" }}>
            {prep.forma
              ? <>Forma de cobro: <strong>{dinero(prep.forma.monto)}</strong> · {MODALIDADES_COBRO[prep.forma.modalidad]}.</>
              : <>Este cliente no tiene forma de cobro: escribe el monto a mano.</>}
            {" "}Recolecciones hechas en el periodo: <strong>{prep.propuesta.cantidad}</strong>
            {prep.forma?.recolecciones_semana ? <> · esperadas por plan: {prep.propuesta.esperadas}</> : null}
            {prep.propuesta.folios.length ? <> ({prep.propuesta.folios.join(", ")})</> : null}.
          </p>
          {cruce && (
            <div className="pt-badge alerta" role="status" style={{ display: "block", marginBottom: "0.6rem", whiteSpace: "normal" }}>
              Este periodo se cruza con el pago {cruce.folio || ""} ({periodoLegible(cruce.periodo_desde, cruce.periodo_hasta)}). Revisa que no se cobre dos veces.
            </div>
          )}
          <div className="pt-grid pt-grid-2" style={{ gap: "0.6rem" }}>
            <div className="pt-campo" style={{ margin: 0, gridColumn: "1 / -1" }}>
              <label htmlFor="pg-concepto">Concepto</label>
              <input id="pg-concepto" className="pt-input" maxLength={200} value={form.concepto}
                onChange={(e) => setForm({ ...form, concepto: e.target.value })} />
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label htmlFor="pg-desde">Periodo desde</label>
              <input id="pg-desde" className="pt-input" type="date" value={form.desde} disabled={Boolean(form.borradorId)}
                onChange={(e) => setForm({ ...form, desde: e.target.value })} />
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label htmlFor="pg-hasta">Periodo hasta</label>
              <input id="pg-hasta" className="pt-input" type="date" value={form.hasta} disabled={Boolean(form.borradorId)}
                onChange={(e) => setForm({ ...form, hasta: e.target.value })} />
            </div>
            {fija && !form.borradorId && (
              <div className="pt-campo" style={{ margin: 0 }}>
                <label htmlFor="pg-periodos">Número de periodos</label>
                <input id="pg-periodos" className="pt-input" type="number" min={1} max={12} value={form.periodos}
                  onChange={(e) => cambiarPeriodos(e.target.value)} />
              </div>
            )}
            <div className="pt-campo" style={{ margin: 0 }}>
              <label htmlFor="pg-subtotal">Monto {factura ? "(sin IVA)" : ""}</label>
              <input id="pg-subtotal" className="pt-input" inputMode="decimal" value={form.subtotal} placeholder="Ej. 1,250.00"
                onChange={(e) => setForm({ ...form, subtotal: e.target.value })} />
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label htmlFor="pg-limite">Fecha límite de pago</label>
              <input id="pg-limite" className="pt-input" type="date" value={form.fecha_limite} min={cobro?.hoy}
                onChange={(e) => setForm({ ...form, fecha_limite: e.target.value })} />
            </div>
          </div>
          <dl style={{ display: "grid", gridTemplateColumns: "max-content max-content", gap: "0.2rem 1rem", margin: "0.8rem 0" }}>
            {factura && <><dt>Subtotal</dt><dd className="num" style={{ margin: 0 }}>{dinero(totales.subtotal)}</dd></>}
            {factura && <><dt>IVA (16 %)</dt><dd className="num" style={{ margin: 0 }}>{dinero(totales.iva)}</dd></>}
            <dt><strong>Total</strong></dt><dd className="num" style={{ margin: 0 }}><strong>{dinero(totales.total)}</strong></dd>
          </dl>
          <p style={{ color: "var(--mc-gris)", fontSize: "0.82rem" }}>
            Al mandarlo, al cliente le llega un correo y una notificación, y lo ve en su portal con la fecha límite.
          </p>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button className="pt-btn" disabled={ocupado} onClick={() => { setForm(null); setPrep(null); }}>Cancelar</button>
            <button className="pt-btn pt-btn-verde" disabled={ocupado || !(subtotalNum > 0)} onClick={mandar}>
              <PaperPlaneTilt /> {ocupado ? "Mandando…" : `${form.borradorId ? "Aprobar y mandar" : "Mandar pago de"} ${dinero(totales.total)}`}
            </button>
          </div>
        </div>
      )}

      {pagos.length === 0 && !form && <div className="pt-vacio">Todavía no se le ha generado ningún pago.</div>}

      {pagos.map((p) => {
        const [clase, texto] = PASTILLA[p.estado] || ["", p.estado];
        const vivo = p.estado === "pendiente" || p.estado === "vencido";
        return (
          <div key={p.id} style={{ borderTop: "1px solid var(--mc-linea)", padding: "0.7rem 0", display: "flex", gap: "0.8rem", flexWrap: "wrap", alignItems: "center" }}>
            <div style={{ flex: "1 1 280px", minWidth: 0 }}>
              <div>
                {p.folio && <span className="folio" style={{ marginRight: 6 }}>{p.folio}</span>}
                <span className={`pt-badge ${clase}`}>{texto}</span>
              </div>
              <div style={{ marginTop: 2 }}>{p.concepto}</div>
              <div style={{ color: "var(--mc-gris)", fontSize: "0.82rem" }}>
                {p.periodo_desde ? `Periodo: ${periodoLegible(p.periodo_desde, p.periodo_hasta)} · ` : ""}
                {p.estado === "vencido" ? "Venció el " : "Fecha límite: "}{fechaLarga(p.fecha_limite)}
                {p.estado === "pagado" && p.pagado_en ? ` · pagado el ${fechaLarga(fechaDeInstante(p.pagado_en))}` : ""}
                {p.estado === "cancelado" && p.cancelado_motivo ? ` · motivo: ${p.cancelado_motivo}` : ""}
              </div>
              {vivo && p.abonado > 0 && (
                <div style={{ fontSize: "0.85rem" }}>Abonado {dinero(p.abonado)} · faltan <strong>{dinero(p.falta)}</strong></div>
              )}
              {vivo && p.cubiertoConSaldo > 0 && (
                <div style={{ fontSize: "0.85rem", color: "var(--pt-ok, inherit)" }}>
                  {p.porPagar > 0
                    ? <>Su saldo a favor cubre {dinero(p.cubiertoConSaldo)} · por cobrar <strong>{dinero(p.porPagar)}</strong></>
                    : <>Ya lo cubre con su saldo a favor ({dinero(p.cubiertoConSaldo)}): dale <strong>Marcar pagado</strong>, no se le abona nada nuevo.</>}
                </div>
              )}
              {vivo && p.aviso_error && (
                <div style={{ color: "var(--pt-error)", fontSize: "0.82rem" }}><WarningCircle style={{ verticalAlign: "-2px" }} /> {p.aviso_error}</div>
              )}
            </div>
            <div className="num" style={{ fontWeight: 700, minWidth: 110, textAlign: "right" }}>{dinero(p.monto)}</div>
            {vivo && (
              <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                <button className="pt-btn" disabled={ocupado}
                  onClick={() => correr(reenviarAvisoPagoAccion({ clienteId: cliente.id, pagoId: p.id }), (r) => textoAvisos(r.avisos).replace("Pago mandado.", "Aviso reenviado."))}>
                  <ArrowClockwise /> Reenviar aviso
                </button>
                {puedeCobrar && (
                  <>
                    <button className="pt-btn" disabled={ocupado} onClick={() => setAccion({ tipo: "pagado", pago: p, texto: "" })}><CheckCircle /> Marcar pagado</button>
                    {!(p.abonado > 0) && (
                      <button className="pt-btn" disabled={ocupado} onClick={() => setAccion({ tipo: "cancelar", pago: p, texto: "" })}><XCircle /> Cancelar</button>
                    )}
                  </>
                )}
              </div>
            )}
            {accion?.pago.id === p.id && (
              <div className="pt-card" style={{ flex: "1 1 100%", marginTop: "0.3rem" }}>
                <strong>{accion.tipo === "pagado" ? `Marcar pagado (${dinero(p.porPagar ?? p.falta)} nuevos)` : "Cancelar este pago"}</strong>
                <p style={{ color: "var(--mc-gris)", fontSize: "0.85rem", margin: "0.3rem 0" }}>
                  {accion.tipo === "pagado"
                    ? (p.porPagar ?? p.falta) > 0
                      ? `Confirma que recibiste ${dinero(p.porPagar ?? p.falta)} (por ejemplo, en efectivo): se le abona eso y el pago queda pagado.${p.cubiertoConSaldo > 0 ? ` Los otros ${dinero(p.cubiertoConSaldo)} salen de su saldo a favor.` : ""} Si pagó por transferencia, mejor aplica su depósito en Saldos de clientes.`
                      : "Su saldo a favor ya lo cubre: el pago queda pagado sin abonarle dinero nuevo."
                    : "El pago deja de contar en su saldo. No se borra: queda el registro con el motivo."}
                </p>
                <div className="pt-campo">
                  <label htmlFor={`acc-${p.id}`}>{accion.tipo === "pagado" ? "Nota (opcional)" : "Motivo"}</label>
                  <input id={`acc-${p.id}`} className="pt-input" maxLength={300} value={accion.texto}
                    placeholder={accion.tipo === "pagado" ? "Ej. efectivo al chofer" : "Ej. se mandó con el monto equivocado"}
                    onChange={(e) => setAccion({ ...accion, texto: e.target.value })} />
                </div>
                <div style={{ display: "flex", gap: "0.5rem" }}>
                  <button className="pt-btn" onClick={() => setAccion(null)}>Volver</button>
                  <button className="pt-btn pt-btn-verde" disabled={ocupado || (accion.tipo === "cancelar" && accion.texto.trim().length < 3)}
                    onClick={async () => {
                      const ok = accion.tipo === "pagado"
                        ? await correr(marcarPagadoAccion({ clienteId: cliente.id, pagoId: p.id, nota: accion.texto }),
                          (r) => (r.conSaldo > 0 ? `Pago marcado como pagado (${dinero(r.conSaldo)} salieron de su saldo a favor).` : "Pago marcado como pagado."))
                        : await correr(cancelarPagoAccion({ clienteId: cliente.id, pagoId: p.id, motivo: accion.texto }), "Pago cancelado.");
                      if (ok) setAccion(null);
                    }}>
                    {ocupado ? "Guardando…" : accion.tipo === "pagado" ? "Confirmar pago" : "Cancelar pago"}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
