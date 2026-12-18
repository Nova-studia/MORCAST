"use server";

import { exigirSeccion } from "@/lib/permisos-servidor";
import { supabaseServidor, haySupabase } from "@/lib/supabase";
import { supabaseSesion } from "@/lib/supabase-sesion";
import { registrar } from "@/lib/bitacora";
import { hayResend, correoPagoGenerado } from "@/lib/correo";
import { enviarPush, tokensDeUsuarios, usuariosClienteDe } from "@/lib/push.mjs";
import { puede } from "@/lib/permisos.mjs";
import { cambiarFactura } from "@/lib/precios-servidor";
import { editarClienteCon } from "@/lib/clientes-servidor";
import * as P from "@/lib/pagos-servidor.mjs";
import * as B from "@/lib/borradores-servidor.mjs";

/**
 * PUERTAS DE LA FORMA DE COBRO Y LOS PAGOS (18-dic-2026).
 *
 * Aquí se decide QUIÉN; lib/pagos-servidor.mjs hace el trabajo.
 *   - Ver, generar pagos y reenviar avisos: sección Clientes.
 *   - Cambiar cuánto se le cobra, marcar pagado y cancelar: permiso Precios
 *     (el dueño siempre lo tiene), igual que aplicar depósitos es del dueño.
 * La base vuelve a cuidar el dinero (db/035): montos fijos, estados y a qué
 * pago se liga cada depósito.
 */

const SIN_BASE = { ok: false, motivo: "Sin base (modo demostración)." };

const deps = () => ({ hayResend, correoPagoGenerado, enviarPush, tokensDeUsuarios, usuariosClienteDe });

const contexto = (quien) => ({
  sb: supabaseServidor(),
  anotar: registrar,
  actor: { id: quien.id, correo: quien.correo },
  deps: deps(),
});

async function puerta(seccion) {
  if (!haySupabase()) return { error: SIN_BASE.motivo, demo: true };
  return exigirSeccion(seccion);
}

export async function cobroDeClienteAccion(clienteId) {
  const { quien, error } = await puerta("clientes");
  if (error) return { ok: false, motivo: error };
  const r = await P.cobroDeClienteCon(contexto(quien), { clienteId });
  return { ...r, puedeCobrar: puede(quien, "precios") };
}

export async function guardarFormaCobroAccion({ clienteId, forma, requiereFactura, diasCredito }) {
  const { quien, error } = await puerta("precios");
  if (error) return { ok: false, motivo: error };
  const ctx = contexto(quien);
  const sesion = await supabaseSesion();
  return P.guardarFormaCobroCon(
    {
      sb: sesion, anotar: registrar, actor: ctx.actor,
      deps: {
        // Factura y plazo se guardan en `clientes`: editar clientes pide esa sección (db/029).
        cambiarFactura: async (v) => {
          if (!puede(quien, "clientes")) return { ok: false, motivo: 'Para cambiar la factura tu rol también necesita "Clientes".' };
          const r = await cambiarFactura(sesion, { clienteId, requiereFactura: v });
          if (r.ok) await registrar({ accion: "factura_cambiada", tabla: "clientes", registroId: clienteId, detalle: { requiereFactura: v } });
          return r;
        },
        cambiarPlazo: async (dias) => {
          if (!puede(quien, "clientes")) return { ok: false, motivo: 'Para cambiar el plazo tu rol también necesita "Clientes".' };
          return editarClienteCon(ctx, { clienteId, cambios: { dias_credito: dias } });
        },
      },
    },
    { clienteId, forma, requiereFactura, diasCredito },
  );
}

export async function prepararPagoAccion(clienteId, borradorId = null) {
  const { quien, error } = await puerta("clientes");
  if (error) return { ok: false, motivo: error };
  return P.prepararPagoCon(contexto(quien), { clienteId, borradorId });
}

export async function generarPagoAccion({ clienteId, entrada }) {
  const { quien, error } = await puerta("clientes");
  if (error) return { ok: false, motivo: error };
  return P.generarPagoCon(contexto(quien), { clienteId, entrada });
}

export async function reenviarAvisoPagoAccion({ clienteId, pagoId }) {
  const { quien, error } = await puerta("clientes");
  if (error) return { ok: false, motivo: error };
  return P.reenviarAvisoPagoCon(contexto(quien), { clienteId, pagoId });
}

export async function marcarPagadoAccion({ clienteId, pagoId, nota }) {
  const { quien, error } = await puerta("precios");
  if (error) return { ok: false, motivo: error };
  return P.marcarPagadoCon(contexto(quien), { clienteId, pagoId, nota });
}

export async function cancelarPagoAccion({ clienteId, pagoId, motivo }) {
  const { quien, error } = await puerta("precios");
  if (error) return { ok: false, motivo: error };
  return P.cancelarPagoCon(contexto(quien), { clienteId, pagoId, motivo });
}

// ---------------------------------------------- pagos automáticos (db/036)
// Aprobar = "Generar pago" con el borrador: misma puerta (Clientes).

export async function listarBorradoresAccion({ clienteId } = {}) {
  const { quien, error } = await puerta("clientes");
  if (error) return { ok: false, motivo: error, sinPermiso: true };
  return B.listarBorradoresCon(contexto(quien), { clienteId });
}

export async function aprobarBorradorAccion({ borradorId, entrada }) {
  const { quien, error } = await puerta("clientes");
  if (error) return { ok: false, motivo: error };
  return B.aprobarBorradorCon(contexto(quien), { borradorId, entrada });
}

export async function descartarBorradorAccion({ borradorId, motivo }) {
  const { quien, error } = await puerta("clientes");
  if (error) return { ok: false, motivo: error };
  return B.descartarBorradorCon(contexto(quien), { borradorId, motivo });
}
