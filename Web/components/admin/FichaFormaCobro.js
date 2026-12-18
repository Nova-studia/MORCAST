"use client";

import { useState } from "react";
import { PencilSimple, Plus, CaretDown, CaretRight } from "@phosphor-icons/react/dist/ssr";
import { guardarFormaCobroAccion } from "@/app/acciones-cobro";
import { MODALIDADES_COBRO, FORMAS_PAGO, dinero, plazoDe } from "@/lib/cobro.mjs";

/**
 * FORMA DE COBRO del cliente (18-dic-2026): cuánto se le cobra, cada cuánto,
 * cuántas recolecciones por semana, factura, forma de pago y plazo.
 * Cambiarla guarda un renglón nuevo; el de antes queda en el historial.
 * Factura y plazo son los mismos de `clientes` (requiere_factura, dias_credito).
 * El interruptor "automático" (db/036) va en cada renglón: se manda SIEMPRE,
 * para que editar el monto no lo apague sin querer.
 *
 * `cobro` viene de cobroDeClienteAccion: { vigente, formas }.
 */

const POR = { "por-recoleccion": "por recolección", semanal: "por semana", quincenal: "por quincena", mensual: "al mes" };

const montoValido = (m) => Number(String(m ?? "").replace(/[$,\s]/g, "")) > 0;

function fecha(iso) {
  return iso ? new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: "America/Matamoros" }) : "";
}

export default function FichaFormaCobro({ cliente, cobro, puedeEditar, onCambio }) {
  const [forma, setForma] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [verHistorial, setVerHistorial] = useState(false);

  const vigente = cobro?.vigente || null;
  const formas = cobro?.formas || [];
  const factura = Boolean(cliente.requiere_factura);
  const plazo = Number(cliente.dias_credito) || 0;

  const abrir = () => {
    setError(""); setAviso("");
    setForma({
      monto: vigente ? String(vigente.monto) : "",
      modalidad: vigente?.modalidad || "por-recoleccion",
      recolecciones_semana: String(vigente?.recolecciones_semana ?? 1),
      forma_pago: vigente?.forma_pago || "cualquiera",
      nota: vigente?.nota || "",
      automatico: vigente?.automatico === true,
      requiereFactura: factura,
      diasCredito: String(plazo),
    });
  };

  const guardar = async () => {
    setOcupado(true); setError(""); setAviso("");
    const r = await guardarFormaCobroAccion({
      clienteId: cliente.id,
      forma: {
        monto: forma.monto, modalidad: forma.modalidad,
        recolecciones_semana: Number(forma.recolecciones_semana), forma_pago: forma.forma_pago, nota: forma.nota,
        automatico: forma.automatico === true,
      },
      requiereFactura: forma.requiereFactura,
      diasCredito: forma.diasCredito,
    });
    setOcupado(false);
    if (!r.ok) { setError(r.motivo || "No se guardó."); return; }
    setForma(null);
    setAviso(r.avisos?.length ? `Guardado, pero: ${r.avisos.join(" ")}` : "Forma de cobro guardada.");
    onCambio?.();
  };

  return (
    <div className="pt-card" style={{ marginBottom: "1.1rem" }} id="forma-cobro">
      <div className="pt-card-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
        <h2>Forma de cobro</h2>
        {puedeEditar && !forma && (
          <button className="pt-btn" onClick={abrir}>
            {vigente ? <><PencilSimple /> Editar forma de cobro</> : <><Plus /> Capturar forma de cobro</>}
          </button>
        )}
      </div>

      {error && <div className="pt-login-error" role="alert" style={{ marginBottom: "0.8rem" }}>{error}</div>}
      {aviso && <div className="pt-nota-demo" role="status" style={{ marginBottom: "0.8rem" }}>{aviso}</div>}

      {!forma && (vigente ? (
        <dl style={{ display: "grid", gridTemplateColumns: "minmax(160px, max-content) 1fr", gap: "0.35rem 1rem", margin: 0 }}>
          <dt style={{ color: "var(--mc-gris)" }}>Se le cobra</dt>
          <dd style={{ margin: 0 }}>
            <strong>{dinero(vigente.monto)}</strong> {POR[vigente.modalidad]}{factura ? " + IVA" : ""}
          </dd>
          <dt style={{ color: "var(--mc-gris)" }}>Cómo se cobra</dt>
          <dd style={{ margin: 0 }}>{MODALIDADES_COBRO[vigente.modalidad]}</dd>
          <dt style={{ color: "var(--mc-gris)" }}>Recolecciones por semana</dt>
          <dd style={{ margin: 0 }}>{vigente.recolecciones_semana === 0 ? "Solo cuando lo pide" : vigente.recolecciones_semana}</dd>
          <dt style={{ color: "var(--mc-gris)" }}>¿Requiere factura?</dt>
          <dd style={{ margin: 0 }}>{factura ? "Sí (+16 % de IVA)" : "No"}</dd>
          <dt style={{ color: "var(--mc-gris)" }}>Forma de pago</dt>
          <dd style={{ margin: 0 }}>{FORMAS_PAGO[vigente.forma_pago]}</dd>
          <dt style={{ color: "var(--mc-gris)" }}>Pago automático</dt>
          <dd style={{ margin: 0 }}>{vigente.automatico ? "Sí: se arma solo al terminar cada periodo y queda por aprobar" : "No: el pago se genera a mano"}</dd>
          <dt style={{ color: "var(--mc-gris)" }}>Plazo para pagar</dt>
          <dd style={{ margin: 0 }}>{plazo > 0 ? `${plazo} días` : `${plazoDe(0)} días (sin crédito capturado)`}</dd>
          {vigente.nota && <>
            <dt style={{ color: "var(--mc-gris)" }}>Nota interna</dt>
            <dd style={{ margin: 0, color: "var(--mc-gris)" }}>{vigente.nota} <span style={{ fontSize: "0.78rem" }}>(el cliente no la ve)</span></dd>
          </>}
        </dl>
      ) : (
        <div className="pt-vacio">
          Este cliente aún no tiene forma de cobro.
          {!puedeEditar && " Pídele al dueño (o a quien tenga el permiso de Precios) que la capture."}
        </div>
      ))}

      {forma && (
        <>
          <div className="pt-grid pt-grid-2" style={{ gap: "0.6rem" }}>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label htmlFor="fc-monto">Monto (sin IVA)</label>
              <input id="fc-monto" className="pt-input" inputMode="decimal" placeholder="Ej. 1,250.00"
                value={forma.monto} onChange={(e) => setForma({ ...forma, monto: e.target.value })} />
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label htmlFor="fc-modalidad">Cómo se cobra</label>
              <select id="fc-modalidad" className="pt-input" value={forma.modalidad}
                onChange={(e) => setForma({ ...forma, modalidad: e.target.value })}>
                {Object.entries(MODALIDADES_COBRO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
              </select>
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label htmlFor="fc-rec">Recolecciones por semana</label>
              <input id="fc-rec" className="pt-input" type="number" min={0} max={14} step={1}
                value={forma.recolecciones_semana} onChange={(e) => setForma({ ...forma, recolecciones_semana: e.target.value })} />
              <span style={{ color: "var(--mc-gris)", fontSize: "0.78rem" }}>0 = solo cuando lo pide</span>
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label htmlFor="fc-pago">Forma de pago</label>
              <select id="fc-pago" className="pt-input" value={forma.forma_pago}
                onChange={(e) => setForma({ ...forma, forma_pago: e.target.value })}>
                {Object.entries(FORMAS_PAGO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
              </select>
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label htmlFor="fc-plazo">Plazo para pagar (días)</label>
              <input id="fc-plazo" className="pt-input" type="number" min={0} max={120} step={1}
                value={forma.diasCredito} onChange={(e) => setForma({ ...forma, diasCredito: e.target.value })} />
              <span style={{ color: "var(--mc-gris)", fontSize: "0.78rem" }}>Si es 0, el pago vence en 7 días</span>
            </div>
            <div className="pt-campo" style={{ margin: 0, display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <input id="fc-factura" type="checkbox" checked={forma.requiereFactura}
                onChange={(e) => setForma({ ...forma, requiereFactura: e.target.checked })} />
              <label htmlFor="fc-factura" style={{ margin: 0 }}>Requiere factura (+16 % de IVA)</label>
            </div>
          </div>
          <div className="pt-campo" style={{ marginTop: "0.6rem", display: "flex", alignItems: "flex-start", gap: "0.5rem" }}>
            <input id="fc-auto" type="checkbox" checked={forma.automatico} disabled={!montoValido(forma.monto)}
              onChange={(e) => setForma({ ...forma, automatico: e.target.checked })} style={{ marginTop: "0.25rem" }} />
            <label htmlFor="fc-auto" style={{ margin: 0 }}>
              Armar el pago solo al terminar cada periodo
              <span style={{ display: "block", color: "var(--mc-gris)", fontSize: "0.78rem" }}>
                Queda en borrador en "Pagos por aprobar"; al cliente le llega hasta que lo apruebes.
                {!montoValido(forma.monto) && " Primero escribe el monto."}
              </span>
            </label>
          </div>
          <div className="pt-campo" style={{ marginTop: "0.6rem" }}>
            <label htmlFor="fc-nota">Nota interna (el cliente no la ve)</label>
            <input id="fc-nota" className="pt-input" maxLength={500} placeholder="Ej. paga los viernes en efectivo al chofer"
              value={forma.nota} onChange={(e) => setForma({ ...forma, nota: e.target.value })} />
          </div>
          <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.6rem" }}>
            <button className="pt-btn" onClick={() => setForma(null)}>Cancelar</button>
            <button className="pt-btn pt-btn-verde" disabled={ocupado} onClick={guardar}>{ocupado ? "Guardando…" : "Guardar forma de cobro"}</button>
          </div>
        </>
      )}

      {formas.length > 0 && (
        <div style={{ marginTop: "0.9rem" }}>
          <button className="pt-btn" onClick={() => setVerHistorial(!verHistorial)} aria-expanded={verHistorial}>
            {verHistorial ? <CaretDown /> : <CaretRight />} Historial ({formas.length})
          </button>
          {verHistorial && (
            <div className="pt-tabla-wrap" style={{ marginTop: "0.5rem" }}>
              <table className="pt-tabla pt-tabla-compacta">
                <thead><tr><th>Desde</th><th>Quién</th><th className="num">Monto</th><th>Cómo</th><th>Por semana</th><th>Automático</th></tr></thead>
                <tbody>
                  {formas.map((h) => (
                    <tr key={h.id}>
                      <td>{fecha(h.vale_desde)}</td>
                      <td>{h.creador?.nombre || "—"}</td>
                      <td className="num">{dinero(h.monto)}</td>
                      <td>{MODALIDADES_COBRO[h.modalidad]}</td>
                      <td>{h.recolecciones_semana}</td>
                      <td>{h.automatico ? "Sí" : "No"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
