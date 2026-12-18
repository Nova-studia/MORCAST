import { View, Text, StyleSheet, Pressable } from "react-native";
import { Feather } from "@expo/vector-icons";
import { T } from "./tema";
import { dinero, fechaLarga } from "./web/cobro.mjs";

// Lo que de verdad le falta: su saldo a favor ya cubre una parte o todo
// (cruzarConSaldo, revisión final 18-dic-2026). Un pago ya cubierto no se cobra.
const porPagarDe = (p) => Number(p.porPagar ?? p.falta) || 0;

/**
 * "TIENES UN PAGO PENDIENTE" (18-dic-2026, como el Inicio del portal): los
 * pagos que la oficina le generó al cliente. Solo aparece si hay pendientes o
 * vencidos. "Pagar" lleva a Saldo con ese pago elegido. `pagos` viene de
 * misPagos() (datos-remoto.js).
 */
export default function TarjetaPagos({ pagos, onPagar }) {
  const vivos = (pagos || []).filter((p) => (p.estado === "pendiente" || p.estado === "vencido") && porPagarDe(p) > 0);
  if (!vivos.length) return null;
  const hayVencido = vivos.some((p) => p.estado === "vencido");
  const total = vivos.reduce((t, p) => t + porPagarDe(p), 0);
  return (
    <View style={[s.caja, hayVencido && s.cajaVencida]}>
      <View style={s.cabeza}>
        <Feather name={hayVencido ? "alert-circle" : "file-text"} size={18} color={hayVencido ? T.error : T.tinta} />
        <Text style={s.titulo}>
          {vivos.length === 1 ? "Tienes un pago pendiente" : `Tienes ${vivos.length} pagos pendientes · ${dinero(total)}`}
        </Text>
      </View>
      {vivos.map((p) => (
        <View key={p.id} style={s.fila}>
          <View style={{ flex: 1, paddingRight: 10 }}>
            <Text style={s.concepto} numberOfLines={2}>{p.concepto}</Text>
            <Text style={[s.vence, p.estado === "vencido" && { color: T.error }]}>
              {p.estado === "vencido" ? `Venció el ${fechaLarga(p.fecha_limite)}` : `Vence el ${fechaLarga(p.fecha_limite)}`}
              {p.abonado > 0 || p.cubiertoConSaldo > 0 ? ` · de ${dinero(p.total)}` : ""}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end", gap: 6 }}>
            <Text style={s.monto}>{dinero(porPagarDe(p))}</Text>
            <Pressable onPress={() => onPagar?.(p)} style={({ pressed }) => [s.boton, pressed && { backgroundColor: T.accionH }]}
              accessibilityRole="button" accessibilityLabel={`Pagar ${p.concepto}`}>
              <Text style={s.botonTxt}>Pagar</Text>
            </Pressable>
          </View>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  caja: { backgroundColor: T.panel, borderColor: T.linea, borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 14 },
  cajaVencida: { borderColor: T.error, backgroundColor: "rgba(198,63,63,0.13)" },
  cabeza: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  titulo: { color: T.tinta, fontWeight: "700", fontSize: 15, flex: 1 },
  fila: { flexDirection: "row", alignItems: "center", paddingTop: 10, marginTop: 8, borderTopWidth: 1, borderTopColor: T.linea },
  concepto: { color: T.tinta, fontSize: 14 },
  vence: { color: T.gris, fontSize: 12.5, marginTop: 2 },
  monto: { color: T.tinta, fontWeight: "700", fontSize: 15.5 },
  boton: { backgroundColor: T.accion, borderRadius: 10, paddingVertical: 7, paddingHorizontal: 16 },
  botonTxt: { color: T.blanco, fontWeight: "700", fontSize: 14 },
});
