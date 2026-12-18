"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Robot, CheckCircle, XCircle, WarningCircle } from "@phosphor-icons/react/dist/ssr";
import { listarBorradoresAccion, descartarBorradorAccion } from "@/app/acciones-cobro";
import { dinero, periodoLegible, MODALIDADES_COBRO } from "@/lib/cobro.mjs";

/**
 * PAGOS POR APROBAR (db/036): los borradores que armó la tarea de la mañana.
 * "Revisar y aprobar" lleva a la ficha del cliente con el cuadro de Generar
 * pago ya lleno (?borrador=<id>); "Descartar" pide motivo aquí mismo.
 * Quien no tiene la sección Clientes no ve la tarjeta (la acción responde
 * sinPermiso); en modo demostración tampoco.
 */
export default function PagosPorAprobar({ compacto = false }) {
  const [lista, setLista] = useState(null);
  const [descartando, setDescartando] = useState(null); // { id, texto }
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");

  const cargar = async () => {
    try {
      const r = await listarBorradoresAccion();
      setLista(r.ok ? r.borradores : null);
    } catch {
      setLista(null);
    }
  };
  useEffect(() => { cargar(); }, []);

  if (!lista || lista.length === 0) return null;

  if (compacto) {
    return (
      <Link href="/admin/saldos" className="pt-card" style={{ display: "flex", alignItems: "center", gap: "0.8rem", marginBottom: "1.1rem", textDecoration: "none", color: "inherit" }}>
        <div className="pt-stat-icono naranja"><Robot /></div>
        <div>
          <strong>{lista.length} {lista.length === 1 ? "pago automático por aprobar" : "pagos automáticos por aprobar"}</strong>
          <div style={{ color: "var(--mc-gris)", fontSize: "0.85rem" }}>Revísalos en Saldos de clientes: el cliente no los ve hasta que los apruebes.</div>
        </div>
      </Link>
    );
  }

  const descartar = async (b) => {
    setOcupado(true); setError(""); setAviso("");
    let r;
    try {
      r = await descartarBorradorAccion({ borradorId: b.id, motivo: descartando.texto });
    } catch {
      r = { ok: false, motivo: "No hubo respuesta del servidor. Revisa tu conexión e intenta de nuevo." };
    } finally {
      setOcupado(false);
    }
    if (!r.ok) { setError(r.motivo || "No se pudo descartar."); return; }
    setDescartando(null);
    setAviso(`Descartado el pago de ${b.cliente?.empresa || "ese cliente"}. No se le cobra nada.`);
    cargar();
  };

  return (
    <div className="pt-card" style={{ marginBottom: "1.1rem" }} id="por-aprobar">
      <div className="pt-card-head"><h2><Robot style={{ verticalAlign: "-3px" }} /> Pagos por aprobar ({lista.length})</h2></div>
      <p style={{ color: "var(--mc-gris)", fontSize: "0.88rem", margin: "0 0 0.6rem" }}>
        Se armaron solos al terminar el periodo de cada cliente. Ninguno le ha llegado al cliente: revisa el monto y apruébalo, o descártalo.
      </p>
      {error && <div className="pt-login-error" role="alert" style={{ marginBottom: "0.6rem" }}><WarningCircle /> {error}</div>}
      {aviso && <div className="pt-nota-demo" role="status" style={{ marginBottom: "0.6rem" }}><CheckCircle /> {aviso}</div>}
      {lista.map((b) => (
        <div key={b.id} style={{ borderTop: "1px solid var(--mc-linea)", padding: "0.7rem 0", display: "flex", gap: "0.8rem", flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ flex: "1 1 260px", minWidth: 0 }}>
            <div>
              <strong>{b.cliente?.empresa || "Cliente"}</strong>
              {b.cliente?.folio && <span className="folio" style={{ marginLeft: 6 }}>{b.cliente.folio}</span>}
              {b.cliente?.estado === "baja" && <span className="pt-badge mal" style={{ marginLeft: 6 }}>Cliente inactivo</span>}
            </div>
            <div style={{ color: "var(--mc-gris)", fontSize: "0.82rem" }}>
              {periodoLegible(b.periodo_desde, b.periodo_hasta)} · {MODALIDADES_COBRO[b.modalidad]} · {b.recolecciones} recolecci{b.recolecciones === 1 ? "ón" : "ones"}
            </div>
          </div>
          <div className="num" style={{ fontWeight: 700, minWidth: 110, textAlign: "right" }}>{dinero(b.monto)}</div>
          <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
            <Link className="pt-btn pt-btn-verde" href={`/admin/clientes/${b.cliente_id}?borrador=${b.id}`}><CheckCircle /> Revisar y aprobar</Link>
            <button className="pt-btn" disabled={ocupado} onClick={() => setDescartando({ id: b.id, texto: "" })}><XCircle /> Descartar</button>
          </div>
          {descartando?.id === b.id && (
            <div className="pt-card" style={{ flex: "1 1 100%", marginTop: "0.3rem" }}>
              <div className="pt-campo">
                <label htmlFor={`pa-${b.id}`}>¿Por qué se descarta?</label>
                <input id={`pa-${b.id}`} className="pt-input" maxLength={300} value={descartando.texto}
                  placeholder="Ej. ya se le cobró a mano" onChange={(e) => setDescartando({ ...descartando, texto: e.target.value })} />
              </div>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <button className="pt-btn" onClick={() => setDescartando(null)}>Volver</button>
                <button className="pt-btn pt-btn-verde" disabled={ocupado || descartando.texto.trim().length < 3} onClick={() => descartar(b)}>
                  {ocupado ? "Guardando…" : "Descartar"}
                </button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
