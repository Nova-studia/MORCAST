import { useEffect, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { T } from "./tema";
import { Tarjeta, TituloTarjeta } from "./ui";
import { supabase, haySupabase } from "./supabase";
import { esCuentaDeMuestra } from "./cuenta-muestra";
import { MODALIDADES_COBRO, FORMAS_PAGO, dinero, plazoDe } from "./web/cobro.mjs";

const POR = { "por-recoleccion": "por recolección", semanal: "por semana", quincenal: "por quincena", mensual: "al mes" };

/**
 * "CÓMO SE TE COBRA" (18-dic-2026, igual que Mi cuenta del portal): la forma
 * de cobro que capturó la oficina, sin su nota interna (rpc mi_forma_cobro,
 * db/035). Sin forma capturada, o si la base todavía no tiene la 035, no
 * enseña nada.
 */
export default function ComoSeTeCobra() {
  const [forma, setForma] = useState(null);
  useEffect(() => {
    let vivo = true;
    if (!haySupabase() || esCuentaDeMuestra()) return undefined;
    supabase.rpc("mi_forma_cobro")
      .then(({ data, error }) => {
        const f = Array.isArray(data) ? data[0] : data;
        if (vivo && !error && f) setForma(f);
      })
      .catch(() => {});
    return () => { vivo = false; };
  }, []);
  if (!forma) return null;
  const filas = [
    ["Monto", `${dinero(forma.monto)} ${POR[forma.modalidad] || ""}${forma.requiere_factura ? " más IVA" : ""}`],
    ["Cómo se cobra", MODALIDADES_COBRO[forma.modalidad]],
    ["Recolecciones por semana", Number(forma.recolecciones_semana) === 0 ? "Cuando las pidas" : String(forma.recolecciones_semana)],
    ["Forma de pago", FORMAS_PAGO[forma.forma_pago]],
    ["Plazo para pagar", `${plazoDe(forma.dias_credito)} días`],
    ["Factura", forma.requiere_factura ? "Sí (+16 % de IVA)" : "No"],
  ];
  return (
    <Tarjeta>
      <TituloTarjeta>Cómo se te cobra</TituloTarjeta>
      {filas.map(([k, v]) => (
        <View key={k} style={s.fila}>
          <Text style={s.k}>{k}</Text>
          <Text style={s.v}>{v}</Text>
        </View>
      ))}
    </Tarjeta>
  );
}

const s = StyleSheet.create({
  fila: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingVertical: 5 },
  k: { color: T.gris, fontSize: 13.5, flexShrink: 0 },
  v: { color: T.tinta, fontSize: 13.5, flex: 1, textAlign: "right" },
});
