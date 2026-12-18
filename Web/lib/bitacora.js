import { supabaseServidor, haySupabase } from "./supabase";
import { usuarioActual } from "./supabase-sesion";

/**
 * Bitácora de auditoría: quién hizo qué y cuándo.
 *
 * Importa porque aquí se mueve dinero. Cuando un cliente reclame que su
 * depósito no se aplicó, o que le cobraron un servicio que no pidió, esto es
 * lo único que contesta la pregunta "¿quién hizo esto?".
 *
 * Dos decisiones que valen la pena entender:
 *
 * 1. **Se escribe con la llave de SERVICIO, no con la sesión del usuario.**
 *    La tabla `bitacora` no tiene política de INSERT a propósito: si el propio
 *    actor pudiera escribirla, también podría maquillarla, y una bitácora que
 *    el interesado puede editar no prueba nada. Solo el servidor escribe.
 *
 * 2. **El actor se saca de la SESIÓN, nunca de lo que mande el cliente.**
 *    Si el navegador dijera quién es, cualquiera podría firmar un movimiento
 *    con el nombre de otro.
 */

/**
 * Deja constancia de una acción. Nunca lanza: si la bitácora falla, la
 * operación que la provocó ya ocurrió y no tiene caso deshacerla ni tumbarle
 * la pantalla al usuario. El fallo se registra en el log del servidor, que es
 * donde se va a notar.
 */
export async function registrar({ accion, tabla, registroId, detalle }) {
  try {
    if (!haySupabase()) return; // modo prototipo, sin base

    const quien = await usuarioActual();

    const { error } = await supabaseServidor().from("bitacora").insert({
      actor_id: quien?.id ?? null,
      actor_correo: quien?.correo ?? null,
      accion,
      tabla: tabla ?? null,
      registro_id: registroId != null ? String(registroId) : null,
      detalle: detalle ?? null,
    });

    if (error) console.error("[bitacora] no se pudo registrar:", accion, error.message);
  } catch (e) {
    console.error("[bitacora] no se pudo registrar:", accion, e?.message);
  }
}

/**
 * Lee la bitácora. Solo la ve el personal (lo impone el RLS, no esta función).
 *
 * Por día (pedido de Luis, 6-oct-2026): `desde`/`hasta` son los instantes del
 * día de Matamoros (lib/bitacora-vista.mjs: rangoDelDia) y el filtro va en la
 * CONSULTA, no en la pantalla. `accion` filtra dentro del día. Devuelve las
 * filas y `total`, la cuenta exacta del día aunque pase del límite.
 */
export async function listarBitacoraDia({ desde, hasta, accion, limite = 300 } = {}) {
  if (!haySupabase()) return { filas: [], total: 0 };

  const { supabaseSesion } = await import("./supabase-sesion");
  let consulta = (await supabaseSesion())
    .from("bitacora")
    .select("id, actor_correo, accion, tabla, registro_id, detalle, creado", { count: "exact" })
    .order("creado", { ascending: false })
    .limit(limite);

  if (desde) consulta = consulta.gte("creado", desde);
  if (hasta) consulta = consulta.lt("creado", hasta);
  if (accion) consulta = consulta.eq("accion", accion);

  const { data, error, count } = await consulta;
  if (error) {
    console.error("[bitacora] no se pudo leer:", error.message);
    return { filas: [], total: 0, error: true };
  }
  return { filas: data ?? [], total: count ?? (data?.length || 0) };
}

/** La lista sin partir por día (para quien la necesite completa). */
export async function listarBitacora({ limite = 200, desde } = {}) {
  const { filas } = await listarBitacoraDia({ desde, limite });
  return filas;
}

/**
 * Cómo se lee cada acción en pantalla. La bitácora la va a leer alguien de
 * administración, no un programador, así que `aplicar_saldo` no sirve.
 */
export const TEXTO_ACCION = {
  // Personal y gafetes (12-oct-2026, db/032). Las anota el servidor: esas
  // tablas no se tocan desde el navegador. Ninguna lleva datos de emergencia.
  personal_alta: "Dio de alta a un empleado",
  personal_editado: "Editó los datos de un empleado",
  personal_foto: "Cambió la foto de un empleado",
  personal_baja: "Dio de baja a un empleado",
  personal_reactivado: "Reactivó a un empleado",
  personal_importado: "Cargó empleados desde un Excel",
  gafete_emitido: "Emitió un gafete",
  gafete_repuesto: "Repuso un gafete (el anterior dejó de valer)",
  gafete_chip: "Grabó el chip de un gafete",
  gafete_pin_visto: "Vio el PIN de un gafete en el panel",
  gafete_impresion: "Abrió la hoja de gafetes para la imprenta (lleva los PIN)",
  gafete_mandado: "Marcó gafetes como mandados a la imprenta",
  gafete_emergencia: "Alguien abrió la ficha de emergencia de un gafete con su PIN",
  // Entrar a la app con el gafete (27-nov-2026, db/033).
  gafete_vincular: "Vinculó su gafete a un teléfono",
  gafete_entrar: "Entró a la app con su gafete",
  gafete_desvincular: "Desvinculó un teléfono de un gafete",
  personal_cuenta: "Ligó un empleado con su cuenta de la app",
  // Entrega 4 (9-oct-2026): portal del cliente.
  cliente_edita_contacto: "El cliente cambió sus datos de contacto",
  cliente_cancela_recoleccion: "El cliente canceló una recolección",
  cliente_reagenda_recoleccion: "El cliente cambió la fecha de una recolección",
  // Entrega 3 (9-oct-2026): operación.
  crear_recoleccion_oficina: "Creó una recolección desde la oficina",
  // Entrega 2 (9-oct-2026): roles y cuentas del equipo.
  rol_creado: "Creó un rol",
  rol_cambiado: "Cambió un rol",
  rol_borrado: "Borró un rol",
  editar_usuario: "Editó una cuenta del equipo",
  enlace_contrasena_equipo: "Mandó un enlace de contraseña",
  eliminar_usuario: "Eliminó una cuenta del equipo",
  mi_cuenta: "Cambió sus datos",
  mi_contrasena: "Cambió su contraseña",
  // Entrega 1 (8-oct-2026): clientes.
  cliente_suspendido: "Suspendió a un cliente",
  cliente_baja: "Dio de baja a un cliente",
  cliente_activo: "Reactivó a un cliente",
  cliente_editado: "Editó los datos de un cliente",
  cliente_eliminado: "Eliminó definitivamente a un cliente",
  reenviar_acceso: "Reenvió el acceso de un usuario de cliente",
  punto_agregado: "Agregó un punto de recolección",
  punto_cancelado: "Canceló un punto de recolección",
  punto_eliminado: "Quitó un punto de recolección",
  servicio_cambiado: "Cambió un servicio de un punto",
  aplicar_saldo: "Aplicó un depósito al saldo",
  rechazar_saldo: "Rechazó un depósito",
  // 18-dic-2026: forma de cobro y pagos (db/035).
  forma_cobro_guardada: "Cambió la forma de cobro de un cliente",
  pago_generado: "Generó un pago a un cliente",
  pago_reenviado: "Reenvió el aviso de un pago",
  pago_marcado: "Marcó un pago como pagado",
  pago_cancelado: "Canceló un pago",
  // 18-dic-2026: pagos automáticos en borrador (db/036).
  borrador_aprobado: "Aprobó un pago automático",
  borrador_descartado: "Descartó un pago automático",
  borradores_armados: "Se armaron pagos automáticos por aprobar",
  confirmar_recoleccion: "Confirmó una recolección",
  rechazar_recoleccion: "Rechazó una recolección",
  // equipo 1 (6-oct-2026): ya se anotaban y salían con su clave cruda.
  reagendar_recoleccion_vencida: "Reagendó una recolección que se pasó de fecha",
  cambiar_recoleccion_confirmada: "Cambió el día, la hora o el chofer de una recolección",
  aviso_oficina_solicitud: "Pidió una recolección (se avisó a la oficina)",
  cerrar_recoleccion: "Cerró una recolección con evidencia",
  cambiar_rol: "Cambió el rol de un usuario",
  alta_cliente: "Dio de alta un cliente",
  invitar_cliente: "Invitó a un cliente al portal",
  invitar_equipo: "Invitó a alguien al equipo",
  desactivar_usuario: "Desactivó la cuenta de alguien del equipo",
  reactivar_usuario: "Reactivó la cuenta de alguien del equipo",
  cambiar_estado_cotizacion: "Cambió el estado de una cotización",
  entrar_panel: "Entró al panel con el código de su correo",
  atender_incidente: "Marcó como atendido un incidente del chofer",
  enviar_aviso: "Mandó un aviso a clientes",
  // Las del chofer (app/acciones-chofer.js).
  no_procedio: "Marcó una parada como \"No procedió\"",
  reportar_incidente: "Reportó un incidente desde su ruta",
  // Éstas ya se anotaban pero salían con su clave cruda en la pantalla.
  activar_cuenta_registrada: "Activó la cuenta de un cliente registrado",
  alta_solicitada: "Llegó una solicitud de alta",
  registro_google: "Un cliente se registró con Google",
  // Alta con firma electrónica (lib/alta-servidor.js, db/025). Las dos puertas
  // —formulario y Google— anotan lo mismo; el detalle dice de cuál vino.
  alta_firmada: "Un cliente firmó su solicitud de alta",
  alta_correo_confirmado: "Un cliente confirmó el correo de su alta",
  eliminar_cuenta: "Eliminó su cuenta desde la app",
  eliminar_cuenta_simulada: "Pidió eliminar la cuenta de muestra",
  // Peso real del relleno (app/acciones-peso.js, db/023).
  registrar_viaje_relleno: "Registró un viaje al relleno con su peso real",
  editar_viaje_relleno: "Editó un viaje al relleno",
  borrar_viaje_relleno: "Borró un viaje al relleno",
  subir_ticket_viaje: "Subió la foto del ticket de báscula de un viaje",
  poner_peso_real: "Puso el peso real de una recolección",
  quitar_peso_real: "Quitó el peso real de una recolección",
  // Las anota la propia base (db/022), venga el cambio de la web, de la app
  // o de una llamada directa a la API.
  db_insert: "Alta",
  db_update: "Cambio",
  db_delete: "Borrado",
};

/** Cómo se llama cada tabla en la bitácora, para las filas que anota la base. */
export const TEXTO_TABLA = {
  empleados: "empleado",
  gafetes: "gafete",
  movimientos_saldo: "movimiento de saldo",
  formas_cobro: "forma de cobro",
  borradores_pago: "pago automático",
  perfiles: "cuenta de acceso",
  roles: "rol",
  clientes: "cliente",
  rutas: "ruta",
  solicitudes_recoleccion: "solicitud de recolección",
  domicilios: "punto de recolección",
  unidades: "unidad",
  contenedores: "contenedor",
  viajes_relleno: "viaje al relleno",
  suscripciones: "servicio contratado",
};

/** El texto de la columna «Acción» de una fila de la bitácora. */
export function textoDeAccion(fila) {
  const base = TEXTO_ACCION[fila.accion] || fila.accion;
  if (!String(fila.accion).startsWith("db_")) return base;
  return `${base} de ${TEXTO_TABLA[fila.tabla] || fila.tabla || "registro"}`;
}
