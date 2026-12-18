"use client";

import Link from "next/link";
import { Receipt, WarningCircle, ArrowRight } from "@phosphor-icons/react/dist/ssr";
import { dinero, fechaLarga } from "@/lib/cobro.mjs";

// Lo que de verdad le falta: su saldo a favor ya cubre una parte o todo
// (cruzarConSaldo, revisión final 18-dic-2026). Un pago ya cubierto no se cobra.
const porPagarDe = (p) => Number(p.porPagar ?? p.falta) || 0;

/**
 * "TIENES UN PAGO PENDIENTE" (18-dic-2026): los pagos que la oficina le
 * generó al cliente, arriba del saldo. Solo aparece si hay pendientes o
 * vencidos. `pagos` viene de misPagos() (lib/datos-clientes.js).
 */
export default function TarjetaPagos({ pagos }) {
  const vivos = (pagos || []).filter((p) => (p.estado === "pendiente" || p.estado === "vencido") && porPagarDe(p) > 0);
  if (!vivos.length) return null;
  const hayVencido = vivos.some((p) => p.estado === "vencido");
  const totalFalta = vivos.reduce((s, p) => s + porPagarDe(p), 0);

  return (
    <div className={hayVencido ? "pt-aviso-vencidas" : "pt-card"} role="status"
      style={{ marginBottom: "1.1rem", display: "block" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", marginBottom: "0.6rem" }}>
        {hayVencido ? <WarningCircle size={22} color="var(--pt-error)" /> : <Receipt size={22} />}
        <strong style={{ fontSize: "1rem" }}>
          {vivos.length === 1 ? "Tienes un pago pendiente" : `Tienes ${vivos.length} pagos pendientes · total ${dinero(totalFalta)}`}
        </strong>
      </div>
      {vivos.map((p) => (
        <div key={p.id} style={{ borderTop: "1px solid var(--mc-linea)", padding: "0.6rem 0", display: "flex", gap: "0.8rem", flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ flex: "1 1 220px", minWidth: 0 }}>
            <div>{p.concepto}</div>
            <div style={{ fontSize: "0.85rem", color: p.estado === "vencido" ? "var(--pt-error)" : "var(--mc-gris)" }}>
              {p.estado === "vencido" ? `Venció el ${fechaLarga(p.fecha_limite)}` : `Vence el ${fechaLarga(p.fecha_limite)}`}
              {p.abonado > 0 || p.cubiertoConSaldo > 0 ? ` · de ${dinero(p.total)}, ya cubiertos ${dinero(p.total - porPagarDe(p))}` : ""}
            </div>
          </div>
          <div className="num" style={{ fontWeight: 700, fontSize: "1.05rem" }}>{dinero(porPagarDe(p))}</div>
          <Link href={`/portal/agregar-saldo?pago=${p.id}`} prefetch={false} className="mc-btn mc-btn-verde" style={{ padding: "0.5rem 1rem" }}>
            Pagar <ArrowRight />
          </Link>
        </div>
      ))}
    </div>
  );
}
