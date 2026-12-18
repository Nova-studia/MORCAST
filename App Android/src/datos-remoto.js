import { sinPruebasEnConsulta } from "./cuentas-prueba.js";
import { pagosParaCliente, hoyEnReynosa, cruzarConSaldo, sinPagosCancelados } from "./web/cobro.mjs";
import { idsCuentasPrueba } from "./cuentas-prueba-datos";

/** Lista para `.not("cliente_id","in", …)`; vacía → un id que no existe. */
const listaIn = (ids) => `(${[...(ids || [])].join(",") || "00000000-0000-0000-0000-000000000000"})`;
import { File } from "expo-file-system";
import { supabase, haySupabase } from "./supabase";
import { postApp } from "./api-web";
import { mezclarChoferes } from "./chofer-servicio.js";
import { evidenciaDeParada, textoUbicacionServicio, ubicacionParaGuardar } from "./evidencia.js";
import { postAdmin } from "./api-admin";
import { motivoFalloPedido } from "./cliente-app.mjs";
import { estatusDeFila, cierreYaHecho } from "./chofer-app.mjs";
import { estadoClienteActual, recargarEstadoCliente } from "./estado-cliente-app";
import { RUTAS_SEED, nombreTipoRuta } from "./rutas-datos";
import { direccionDe } from "./mapas.js";
import { validarSolicitud } from "./solicitudes.js";
import { validarNoProcedio, validarReporte } from "./chofer-reportes.js";
import { DIAS_EN_PORTAL, avisosPorMostrar, esDuplicado } from "./avisos.js";
import { ZONA_MATAMOROS } from "./zona-matamoros";
import {
  esCuentaDeMuestra,
  saldoDeMuestra,
  movimientosDeMuestra,
  reportarDepositoDeMuestra,
  pedirRecoleccionDeMuestra,
  solicitudesDeMuestra,
} from "./cuenta-muestra";

/**
 * Consultas de la app contra Supabase.
 *
 * Es el espejo de lo que la web tiene repartido en `lib/datos-*.js`. Como
 * allá, aquí NO hay reglas de seguridad: quién ve qué lo decide el RLS dentro
 * de Postgres, y por eso las mismas funciones sirven para los tres modos.
 *
 * Cuando no hay llaves configuradas, cada función devuelve los datos de
 * ejemplo para que la app siga navegable.
 */

/** Fecha de hoy en YYYY-MM-DD con la hora LOCAL, no en UTC. */
export function hoyISO() {
  const f = new Date();
  const mes = String(f.getMonth() + 1).padStart(2, "0");
  const dia = String(f.getDate()).padStart(2, "0");
  return `${f.getFullYear()}-${mes}-${dia}`;
}

const soloHora = (t) => (t ? new Date(t).toTimeString().slice(0, 5) : "—");

/**
 * Folio corto y legible a partir de un uuid.
 *
 * Un uuid de 36 caracteres no se dicta por telefono ni se busca a simple
 * vista. Se usa igual que en la web: mismos 8 caracteres, mismo prefijo.
 */
export function folioCorto(id, prefijo = "SOL") {
  if (!id) return "—";
  return prefijo + "-" + String(id).replace(/-/g, "").slice(0, 8).toUpperCase();
}

/* ==================================================================== */
/* RUTAS Y COBERTURA                                                    */
/* ==================================================================== */

export async function listarRutas() {
  if (!haySupabase()) return RUTAS_SEED;

  const { data, error } = await supabase
    .from("rutas")
    .select("id, clave, nombre, tipo, dias, unidad, chofer, cupo, activa, zona")
    .order("clave");

  if (error) return [];
  return (data || []).map((r) => ({
    id: r.clave,
    uuid: r.id,
    nombre: r.nombre,
    tipo: r.tipo,
    dias: r.dias || [],
    unidad: r.unidad || "",
    chofer: r.chofer || "",
    cupo: r.cupo ?? 10,
    activa: r.activa,
    zona: Array.isArray(r.zona) ? r.zona : [],
  }));
}

/**
 * Las zonas de cobertura: TODAS, no solo la de la ruta del cliente.
 *
 * `listarRutas()` ya no sirve para el mapa. Desde db/014 la tabla `rutas`
 * solo le entrega al cliente su propia ruta —para que no vea quien maneja
 * que— y con eso el mapa de cobertura se encogio de toda la ciudad a un
 * pedazo. La zona no es un secreto, es justo lo que se le presume; lo que no
 * debe salir es el chofer y la unidad.
 *
 * db/015 crea `zonas_cobertura()`, que devuelve solo lo que el mapa dibuja.
 * Si la funcion todavia no esta aplicada en la base, se cae de vuelta a
 * `listarRutas()`: se vera la cobertura corta, pero la pantalla no se rompe.
 *
 * Y si al final no hay NINGUNA zona dibujable, va el contorno de Matamoros
 * (`zona-matamoros.js`), igual que en la web. Pasa en dos casos:
 *  · las 5 rutas reales no traen poligono, asi que `zonas_cobertura()`
 *    contesta una lista vacia y el mapa le decia "todavia no llegamos ahi"
 *    a TODOS los clientes;
 *  · en "Explorar sin cuenta" no hay sesion, y la funcion solo se le
 *    entrega a usuarios con sesion (`grant ... to authenticated`).
 */
export async function zonasDeCobertura() {
  if (!haySupabase()) return RUTAS_SEED;

  const zonas = await zonasDeLaBase();
  const dibujables = zonas.filter((r) => r.activa && r.zona.length >= 3);
  if (dibujables.length) return dibujables;

  return [{
    id: ZONA_MATAMOROS.clave,
    nombre: ZONA_MATAMOROS.nombre,
    // Sin tipo ni dias: es la cobertura de la EMPRESA, no una ruta. La
    // pantalla no pinta esos renglones cuando vienen vacios.
    tipo: "",
    dias: [],
    zona: ZONA_MATAMOROS.zona,
    activa: true,
    unidad: "",
    chofer: "",
    cupo: null,
  }];
}

async function zonasDeLaBase() {
  let respuesta;
  try {
    respuesta = await supabase.rpc("zonas_cobertura");
  } catch {
    return [];
  }
  const { data, error } = respuesta;

  if (error || !data) return listarRutas();

  return (data || []).map((r) => ({
    id: r.clave,
    uuid: r.id,
    nombre: r.nombre,
    tipo: r.tipo,
    dias: r.dias || [],
    zona: Array.isArray(r.zona) ? r.zona : [],
    activa: true,
    // El mapa no los usa y la funcion no los entrega, a proposito.
    unidad: "",
    chofer: "",
    cupo: null,
  }));
}

/* ==================================================================== */
/* AGENDAR RECOLECCIÓN                                                  */
/* ==================================================================== */

export async function miSuscripcion() {
  if (!haySupabase()) return null;

  const { data } = await supabase
    .from("suscripciones")
    .select("id, frecuencia, estado, domicilio_id, domicilios ( alias, colonia ), rutas ( clave, nombre, tipo, dias )")
    .eq("estado", "activa")
    .limit(1)
    .maybeSingle();

  if (!data) return null;
  return {
    frecuencia: data.frecuencia,
    // El domicilio de LA suscripción: es donde pasa la ruta y donde debe
    // caer la recolección que se pida desde aquí.
    domicilioId: data.domicilio_id || null,
    domicilio: data.domicilios
      ? `${data.domicilios.alias} · ${data.domicilios.colonia || ""}`.trim()
      : "",
    ruta: data.rutas
      ? { clave: data.rutas.clave, nombre: data.rutas.nombre, tipo: data.rutas.tipo, dias: data.rutas.dias || [] }
      : null,
  };
}

export async function leerMisSolicitudes() {
  if (!haySupabase()) return { ok: true, solicitudes: [] };

  const { data, error } = await supabase
    .from("solicitudes_recoleccion")
    // `motivo_rechazo` (apps al 100%): una cancelada por el propio cliente se
    // guarda "rechazada" con su motivo, y la pantalla la enseña "Cancelada".
    .select("id, folio, origen, fecha_pedida, fecha_confirmada, estado, nota, tipo_residuo, motivo_no_procedio, detalle_no_procedio, motivo_rechazo, rutas ( nombre )")
    .order("fecha_pedida", { ascending: false });

  // Cuenta de muestra: lo que el revisor pidió en esta sesión va arriba (no
  // se guardó en la base, ver pedirRecoleccion).
  const pedidasAqui = esCuentaDeMuestra() ? solicitudesDeMuestra() : [];

  // "No pude leer" no es "no has pedido ninguna" (6-oct-2026): la pantalla
  // ofrece "Reintentar" en vez de decir que no hay nada.
  if (error) {
    return { ok: false, solicitudes: pedidasAqui, motivo: "No pudimos leer tus solicitudes. Revisa tu señal e inténtalo de nuevo." };
  }
  return { ok: true, solicitudes: pedidasAqui.concat((data || []).map((s) => ({
    id: s.id,
    folio: s.folio,
    origen: s.origen,
    fechaPedida: s.fecha_pedida,
    fechaConfirmada: s.fecha_confirmada,
    estado: s.estado,
    nota: s.nota || "",
    // Las solicitudes viejas (antes de db/023) no lo traen: la pantalla dice
    // "Residuo sin especificar", no se adivina.
    tipoResiduo: s.tipo_residuo || "",
    // Si el chofer la marcó "No procedió", el porqué: es lo que el cliente
    // necesita leer para entender que no se le cobra y qué corregir.
    motivoNoProcedio: s.motivo_no_procedio || "",
    detalleNoProcedio: s.detalle_no_procedio || "",
    motivoRechazo: s.motivo_rechazo || "",
    rutaNombre: s.rutas?.nombre || "Sin ruta",
    unidad: s.rutas?.unidad || "",
  }))) };
}

/** La lista a secas (`[]` si falla), para quien no necesita distinguir. */
export async function misSolicitudes() {
  const r = await leerMisSolicitudes();
  return r.solicitudes;
}

/**
 * El cliente pide recolección. No manda ni su empresa ni el estado: la
 * empresa sale de su sesión y el estado nace en "solicitada". El RLS lo
 * obliga aunque se manipule la llamada.
 *
 * El tipo de residuo es OBLIGATORIO (pedido de los dueños, 4-oct-2026, igual
 * que en la web): con él el chofer sabe qué va a recoger, y si al llegar es
 * otra cosa lo marca "No procedió" y no se cobra. Se valida aquí también y
 * no solo en la pantalla, para que ningún camino lo mande vacío.
 */
export async function pedirRecoleccion({ rutaClave, rutaId: rutaElegida = null, fecha, nota, origen = "ruta", domicilioId = null, tipoResiduo }) {
  const v = validarSolicitud({ fecha, tipoResiduo, nota });
  if (!v.ok) return { ok: false, motivo: v.mensaje };

  if (!haySupabase()) return { ok: true, demo: true };

  // La cuenta de muestra del revisor NO escribe en la base: su solicitud le
  // llegaría a la bandeja de Morcast como si fuera de un cliente.
  if (esCuentaDeMuestra()) {
    const su = await miSuscripcion();
    return pedirRecoleccionDeMuestra({ fecha, nota, origen, tipoResiduo }, su?.ruta?.nombre);
  }

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, motivo: "No hay sesión." };

  const { data: perfil } = await supabase
    .from("perfiles").select("cliente_id").eq("id", user.id).single();
  if (!perfil?.cliente_id) return { ok: false, motivo: "Tu cuenta no tiene empresa asignada." };

  // El domicilio es el de la suscripción cuando se conoce. Antes se tomaba
  // el PRIMERO del cliente: con varios puntos (23 de 70 en la operación
  // real) la recolección se registraba en un domicilio cualquiera y el
  // chofer recibía esa dirección.
  let domId = domicilioId;
  if (!domId) {
    const { data: dom } = await supabase
      .from("domicilios").select("id").eq("cliente_id", perfil.cliente_id).limit(1).maybeSingle();
    domId = dom?.id || null;
  }

  // La ruta del PUNTO elegido (apps al 100%): viene ya con su id.
  let rutaId = rutaElegida;
  if (!rutaId && rutaClave) {
    const { data: r } = await supabase.from("rutas").select("id").eq("clave", rutaClave).maybeSingle();
    rutaId = r?.id || null;
  }

  // El folio lo pone la BASE (db/031) y se lee de vuelta (apps al 100%).
  // Antes se calculaba aquí "el más alto + 1": dos clientes al mismo tiempo
  // chocaban, y el mensaje decía un folio que podía no ser el guardado.
  const { data: creada, error } = await supabase.from("solicitudes_recoleccion").insert({
    folio: null,
    cliente_id: perfil.cliente_id,
    domicilio_id: domId,
    ruta_id: rutaId,
    origen,
    fecha_pedida: fecha,
    estado: "solicitada",
    nota: nota || "",
    tipo_residuo: tipoResiduo,
  }).select("folio").single();
  const folio = creada?.folio || "";

  if (error) {
    // La politica de la base (db/013) rechaza fechas del pasado y las
    // disparatadas. Ese rechazo llega como un error de permisos, que no le
    // dice nada a quien solo se equivoco de dia. Solo "row-level security":
    // el patron viejo (|violates|policy) tambien atrapaba "duplicate key
    // value violates unique constraint" y lo vendia como error de fecha.
    // Apps al 100%: si la causa es el ESTADO de la cuenta (suspendida,
    // db/028), se dice eso y no "cambia la fecha". El estado se relee por si
    // la oficina la acaba de suspender.
    const msg = error.message || "";
    const estado = /row-level security|policy/i.test(msg)
      ? (await recargarEstadoCliente().catch(() => null))?.estado || estadoClienteActual()
      : estadoClienteActual();
    return { ok: false, motivo: motivoFalloPedido(msg, estado) };
  }

  // equipo 1 (6-oct-2026): que se entere la oficina (correo y notificación
  // al dueño y a los administradores). Antes nadie avisaba y la solicitud
  // esperaba a que alguien abriera Recolecciones. No se espera: la solicitud
  // ya quedó guardada, y un fallo del aviso no puede decirle al cliente que
  // no se pidió. El servidor solo avisa de una propia, reciente y una vez.
  postApp("solicitud-avisada", { folio }).then((r) => {
    if (!r?.ok) console.warn("No se pudo avisar a la oficina de la solicitud:", r?.motivo);
  });
  return { ok: true, folio };
}

/* ==================================================================== */
/* SALDO                                                                */
/* ==================================================================== */

export async function miSaldo() {
  if (!haySupabase()) return null;
  // Montos de muestra: la cuenta del revisor no tiene dinero en la base (ver
  // cuenta-muestra.js, "El DINERO sale de aquí").
  if (esCuentaDeMuestra()) return saldoDeMuestra();

  const { data } = await supabase
    .from("saldos_clientes").select("saldo, cargos, por_verificar").limit(1).maybeSingle();

  if (!data) return null;
  return {
    saldoActual: Number(data.saldo),
    // Cuenta corriente (db/035, 18-dic-2026): saldo negativo = lo que debe.
    porPagar: Math.max(0, -Number(data.saldo)),
    porVerificar: Number(data.por_verificar),
  };
}

/**
 * Pagos que la oficina le generó al cliente (18-dic-2026, db/035): sin
 * cancelados, con su estado, lo abonado y lo que falta. Mismo cálculo que el
 * portal (src/web/cobro.mjs es copia de la web). Nunca truena la pantalla.
 */
export async function misPagos() {
  if (!haySupabase() || esCuentaDeMuestra()) return [];
  try {
    const [{ data: cargos, error: e1 }, { data: abonos, error: e2 }, { data: cuenta, error: e3 }] = await Promise.all([
      supabase.from("movimientos_saldo")
        .select("id, folio, tipo, concepto, monto, pago_estado, fecha_limite, periodo_desde, periodo_hasta")
        .eq("tipo", "cargo").not("pago_estado", "is", null).neq("pago_estado", "cancelado")
        .order("fecha_limite", { ascending: true }).limit(50),
      supabase.from("movimientos_saldo")
        .select("id, tipo, monto, estado, pago_id")
        .eq("tipo", "abono").not("pago_id", "is", null),
      supabase.from("saldos_clientes").select("saldo").limit(1).maybeSingle(),
    ]);
    if (e1 || e2) return [];
    // El dinero que ya tiene sin ligar (saldo a favor) cubre primero sus
    // pagos: `porPagar` es lo que de verdad le falta. Sin saldo, no se cruza.
    return cruzarConSaldo(
      pagosParaCliente([...(cargos || []), ...(abonos || [])], hoyEnReynosa()),
      e3 || !cuenta ? null : cuenta.saldo,
    );
  } catch {
    return [];
  }
}

export async function misMovimientos() {
  if (!haySupabase()) return [];
  if (esCuentaDeMuestra()) return movimientosDeMuestra();

  const { data, error } = await supabase
    .from("movimientos_saldo")
    .select("id, folio, fecha, concepto, tipo, monto, estado, banco, referencia, comprobante_nombre, pago_estado")
    .order("fecha", { ascending: false });

  if (error) return [];
  // Un pago cancelado ya no cuenta en el saldo: tampoco se enseña (18-dic-2026).
  return sinPagosCancelados(data || []).map((m) => ({
    id: m.id,
    folio: m.folio || "",
    fecha: m.fecha,
    concepto: m.concepto,
    tipo: m.tipo,
    monto: Number(m.monto),
    estado: m.estado,
    banco: m.banco || "",
    referencia: m.referencia || "",
    comprobanteNombre: m.comprobante_nombre || "",
  }));
}

/**
 * Sube el comprobante de pago de un cliente a su propia carpeta.
 *
 * Mismo cuidado que con la evidencia del chofer: en React Native hay que leer
 * los bytes del archivo con `File(...).bytes()`. Pasarle a Supabase lo que
 * devuelve el selector de imagenes sube un archivo de 0 bytes SIN dar error,
 * y el comprobante quedaria en blanco.
 */
export async function subirComprobante(clienteUuid, comprobante) {
  if (!haySupabase()) return { ok: true, demo: true };
  if (!clienteUuid) return { ok: false, motivo: "Falta la empresa." };

  const tipoMime = comprobante.mimeType || "image/jpeg";
  const extension = (tipoMime.split("/")[1] || "jpg").replace("jpeg", "jpg");
  const ruta = clienteUuid + "/" + Date.now() + "-comprobante." + extension;

  let binario;
  try {
    binario = await new File(comprobante.uri).bytes();
  } catch (e) {
    return { ok: false, motivo: "No se pudo leer el comprobante del telefono." };
  }
  if (!binario || binario.length === 0) {
    return { ok: false, motivo: "El comprobante salio vacio. Vuelve a elegirlo." };
  }

  const { error } = await supabase.storage
    .from("comprobantes")
    .upload(ruta, binario, { contentType: tipoMime, upsert: false });

  return error ? { ok: false, motivo: error.message } : { ok: true, ruta };
}

/** Enlace temporal para ver un comprobante privado. Caduca en una hora. */
export async function enlaceComprobante(ruta) {
  if (!haySupabase() || !ruta) return null;
  const { data, error } = await supabase.storage.from("comprobantes").createSignedUrl(ruta, 3600);
  return error ? null : data?.signedUrl || null;
}

/**
 * El cliente reporta un deposito. Nace "por-verificar": nadie se sube el
 * saldo solo.
 *
 * Antes esta funcion solo mandaba el NOMBRE del archivo y la imagen no se
 * subia a ningun lado: la cubeta quedaba vacia y quien aprobaba el dinero lo
 * hacia a ciegas. Igual que en la web, ahora se sube el archivo de verdad.
 */
export async function reportarDeposito({ monto, banco, referencia, comprobante, notas, pagoId = null }) {
  if (!haySupabase()) return { ok: true, demo: true };
  // El depósito del revisor no sube comprobante ni entra a la bandeja de
  // depósitos por verificar de Morcast: se queda en la memoria de la sesión.
  if (esCuentaDeMuestra()) return reportarDepositoDeMuestra({ monto, banco, referencia, comprobante });

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, motivo: "No hay sesion." };

  const { data: perfil } = await supabase
    .from("perfiles").select("cliente_id").eq("id", user.id).single();
  if (!perfil?.cliente_id) return { ok: false, motivo: "Tu cuenta no tiene empresa asignada." };

  // Un deposito repetido es dinero repetido. Sin esto se podia mandar el
  // mismo comprobante N veces y el panel los listaba uno debajo del otro sin
  // avisar que eran el mismo.
  const { data: iguales } = await supabase
    .from("movimientos_saldo")
    .select("id")
    .eq("cliente_id", perfil.cliente_id)
    .eq("estado", "por-verificar")
    .eq("monto", Number(monto))
    .eq("referencia", referencia || null)
    .limit(1);

  if (iguales?.length) {
    return {
      ok: false,
      duplicado: true,
      motivo:
        "Ya tienes un deposito por el mismo monto y la misma referencia esperando verificacion. " +
        "Si es otro pago distinto, cambiale la referencia.",
    };
  }

  let rutaComprobante = null;
  if (comprobante?.uri) {
    const subida = await subirComprobante(perfil.cliente_id, comprobante);
    if (!subida.ok) return { ok: false, motivo: subida.motivo };
    rutaComprobante = subida.ruta;
  }

  const { data, error } = await supabase.from("movimientos_saldo").insert({
    cliente_id: perfil.cliente_id,
    tipo: "abono",
    concepto: "Deposito reportado" + (banco ? " — " + banco : ""),
    monto: Number(monto),
    estado: "por-verificar",
    banco: banco || null,
    referencia: referencia || null,
    comprobante: rutaComprobante,
    comprobante_nombre: comprobante?.fileName || comprobante?.nombre || null,
    notas: notas || null,
    // A qué pago corresponde (db/035): al aplicarse, ese pago queda pagado solo.
    pago_id: pagoId || null,
  }).select("id");

  if (error) {
    if (/no es de tu empresa|ya no está pendiente/.test(error.message)) {
      return { ok: false, motivo: "Ese pago ya no está pendiente. Vuelve a abrir la pantalla y elígelo otra vez." };
    }
    return { ok: false, motivo: error.message };
  }
  // Un INSERT bloqueado por el RLS tampoco da error: no inserta nada y
  // responde 200. Se cuentan las filas devueltas.
  if (!data?.length) {
    return { ok: false, motivo: "No se guardo nada: el permiso de la base no dejo registrar el deposito." };
  }
  return { ok: true };
}

/** Todos los movimientos de saldo, para el panel. El RLS decide cuales llegan. */
export async function listarMovimientos() {
  if (!haySupabase()) return [];

  const { data, error } = await supabase
    .from("movimientos_saldo")
    .select("id, folio, tipo, concepto, monto, estado, fecha, banco, referencia, comprobante, comprobante_nombre, notas, clientes ( folio, empresa )")
    .not("cliente_id", "in", listaIn(await idsCuentasPrueba()))
    .order("fecha", { ascending: false });

  if (error) return [];
  return (data || []).map((m) => ({
    id: m.id,
    folio: m.folio || "",
    fecha: m.fecha,
    tipo: m.tipo,
    concepto: m.concepto,
    monto: Number(m.monto),
    estado: m.estado,
    banco: m.banco || "",
    referencia: m.referencia || "",
    comprobante: m.comprobante || null,
    comprobanteNombre: m.comprobante_nombre || "",
    notas: m.notas || "",
    clienteId: m.clientes?.folio || "",
    cliente: m.clientes?.empresa || "—",
  }));
}

/**
 * Morcast aplica o rechaza un deposito.
 *
 * Antes la pantalla solo cambiaba el color del renglon: el dinero NUNCA se
 * aplicaba en la base. Se veia aprobado y el saldo del cliente no se movia.
 */
export async function resolverDeposito(id, estado, notas) {
  if (!haySupabase()) return { ok: true, demo: true };

  // equipo 2 (6-oct-2026): por el SERVIDOR, con la misma función que el
  // panel web (Web/lib/saldos-resolver.mjs). Antes era un UPDATE directo
  // desde el teléfono: el saldo se movía sin renglón en la bitácora y sin el
  // correo de "saldo resuelto" al cliente. El servidor sigue haciendo el
  // UPDATE con ESTA sesión (el RLS decide) y cuenta las filas.
  const r = await postAdmin("saldos/resolver", { id, estado, notas: notas || null });
  if (r.ok) return { ok: true, yaEstaba: Boolean(r.yaEstaba) };
  if (r.segundoPaso) {
    return { ok: false, segundoPaso: true, motivo: "Confirma con el código que te llegó al correo y vuelve a tocar el botón." };
  }
  return { ok: false, motivo: r.motivo || "No se pudo guardar. Revisa tu señal e intenta otra vez." };
}

/* ==================================================================== */
/* HISTORIAL DE SERVICIOS (con evidencia)                               */
/* ==================================================================== */

/** Enlace temporal a una foto privada. Caduca: no es una dirección que se reenvíe. */
export async function enlaceEvidencia(ruta) {
  if (!haySupabase() || !ruta) return null;
  const { data, error } = await supabase.storage.from("evidencias").createSignedUrl(ruta, 3600);
  return error ? null : data?.signedUrl || null;
}

/** Cómo se llama cada estado de la base en las pantallas de la app. */
const ESTATUS_PANTALLA = {
  solicitada: "programado",
  confirmada: "programado",
  "en-ruta": "en-ruta",
  completada: "completado",
  // El chofer llegó y no se pudo recoger. NO es "programado": antes caía en
  // "Próximos servicios" como si el camión todavía fuera a pasar.
  "no-procedio": "no-procedio",
};

/**
 * Quién es el chofer de cada servicio, por folio (`/api/app/mis-choferes`,
 * 6-oct-2026). El historial decía el del TEXTO de la ruta y no el que hizo
 * la recolección (Luis lo vio en el iPhone: "Marco Antonio" en un servicio
 * de José Medina). El nombre real está en `perfiles`, que el cliente no puede
 * leer: lo arma la web. Devuelve el mapa o null; nunca lanza.
 */
export async function misChoferes() {
  if (!haySupabase()) return null;
  try {
    const r = await postApp("mis-choferes", {});
    return r?.ok && r.choferes && typeof r.choferes === "object" ? r.choferes : null;
  } catch {
    return null;
  }
}

/**
 * Los servicios del cliente, diciendo si se pudieron LEER.
 *
 * `{ ok: true, servicios }` o `{ ok: false, motivo, servicios: [] }`. Antes
 * un error devolvía `[]` y la pantalla decía "Todavía no tienes servicios
 * registrados" a quien sí los tenía y solo se quedó sin señal (Luis, iPhone,
 * 6-oct-2026). "No pude leer" y "no hay" son cosas distintas.
 *
 * @param {{conFotos?: boolean, conChoferes?: boolean}} opciones
 *   `conFotos: false` no firma los enlaces de las fotos: Inicio y Documentos
 *   no las enseñan, y el Historial las firma al abrir cada comprobante
 *   (`FotosEvidencia`). Como las pantallas releen al volver a ellas, firmar
 *   todo cada vez serían dos llamadas por servicio que nadie mira.
 *   `conChoferes: false` no pregunta el chofer al servidor (la agenda del
 *   admin, que no es cliente).
 */
export async function leerMisServicios({ conFotos = true, conChoferes = true } = {}) {
  if (!haySupabase()) return { ok: true, servicios: [] };

  const FALLO = "No pudimos leer tus servicios. Revisa tu señal e inténtalo de nuevo.";
  let data;
  let choferes = null;
  try {
    const consulta = supabase
      .from("solicitudes_recoleccion")
      .select(`
        id, folio, fecha_pedida, fecha_confirmada, origen, estado,
        tipo_residuo, motivo_no_procedio, detalle_no_procedio,
        rutas ( nombre, tipo, unidad, chofer ),
        recolecciones ( qr, peso_kg, foto_antes, foto_despues, hora_antes, hora_despues, ubicacion )
      `)
      // Antes esto pedía SOLO las completadas, y la pantalla de Inicio filtra
      // "las que no están completadas" para armar Próximos servicios: con esa
      // consulta ese bloque no podía mostrar nada nunca, y los filtros
      // "Programados" y "En ruta" del Historial tampoco. Se traen todas menos
      // las rechazadas, que para el cliente no son un servicio.
      .neq("estado", "rechazada")
      .order("fecha_confirmada", { ascending: false, nullsFirst: false });
    // El chofer se pide en paralelo: si tarda o falla, la lista sale igual.
    const [res, ch] = await Promise.all([consulta, conChoferes ? misChoferes() : Promise.resolve(null)]);
    if (res.error) {
      console.warn("[servicios] no se pudieron leer:", res.error.message);
      return { ok: false, servicios: [], motivo: FALLO };
    }
    data = res.data || [];
    choferes = ch;
  } catch {
    return { ok: false, servicios: [], motivo: FALLO };
  }

  const lista = await Promise.all(
    data.map(async (s) => {
      const ev = s.recolecciones?.[0] || null;
      const [urlAntes, urlDespues] = ev && conFotos
        ? await Promise.all([enlaceEvidencia(ev.foto_antes), enlaceEvidencia(ev.foto_despues)])
        : [null, null];

      return {
        folio: s.folio,
        fecha: s.fecha_confirmada || s.fecha_pedida,
        tipo: nombreTipoRuta(s.rutas?.tipo) || "Recolección",
        // Lo que el cliente dijo al agendar (db/023). Las viejas no lo traen.
        residuo: s.tipo_residuo || (s.origen === "extra" ? "Recolección extra" : "Residuos de ruta"),
        origen: s.origen || "ruta",
        contenedor: ev?.qr ? `Contenedor ${ev.qr}` : "—",
        // ESTIMADO del chofer: no tiene báscula (el real, `peso_real_kg`,
        // está apagado). La pantalla lo dice "Peso estimado".
        peso: ev?.peso_kg ? `${ev.peso_kg} kg` : "—",
        unidad: s.rutas?.unidad || "—",
        // El texto de la ruta solo se queda si NO se pregunta al servidor
        // (agenda del admin). Para el cliente lo pone `mezclarChoferes`.
        operador: s.rutas?.chofer || "—",
        // El estado sale de la base, no fijo: si no, todo se pintaría como
        // completado aunque apenas estuviera programado. "no-procedio"
        // (db/023) tiene su propio estado: no es un próximo servicio.
        estatus: ESTATUS_PANTALLA[s.estado] || s.estado,
        motivoNoProcedio: s.motivo_no_procedio || "",
        detalleNoProcedio: s.detalle_no_procedio || "",
        // El manifiesto se firma con la recolección hecha. Antes se ofrecía
        // para TODOS los servicios, también los programados: el cliente podía
        // bajar un manifiesto de algo que todavía no pasaba. La pantalla ya
        // sabía decir "Manifiesto pendiente"; sólo faltaba que aquí fuera null.
        manifiesto: s.estado === "completada" ? `MAN-${s.folio.replace("REC-", "")}` : null,
        evidencia: ev
          ? {
              contenedor: ev.qr ? `Contenedor ${ev.qr}` : "—",
              // La ubicación de cada foto (db/016), como la web. Desde el
              // 6-oct-2026 la app del chofer también la guarda; "Sin
              // ubicación registrada" solo cuando de verdad falta.
              gps: textoUbicacionServicio(ev.ubicacion),
              antes: {
                hora: soloHora(ev.hora_antes),
                etiqueta: "Contenedor lleno",
                url: urlAntes,
                ruta: ev.foto_antes || null,
                ubicacion: ev.ubicacion?.antes || null,
              },
              despues: {
                hora: soloHora(ev.hora_despues),
                etiqueta: "Contenedor vacío",
                peso: ev.peso_kg ? `${ev.peso_kg} kg` : "—",
                firma: s.rutas?.chofer || "—",
                url: urlDespues,
                ruta: ev.foto_despues || null,
                ubicacion: ev.ubicacion?.despues || null,
              },
            }
          : null,
      };
    })
  );

  return { ok: true, servicios: conChoferes ? mezclarChoferes(lista, choferes) : lista };
}

/**
 * La lista a secas (`[]` si falla), para quien no necesita distinguir: la
 * agenda del admin, que solo le pega a cada parada su comprobante.
 */
export async function misServicios() {
  const r = await leerMisServicios({ conChoferes: false });
  return r.servicios;
}

/* ==================================================================== */
/* MODO CHOFER                                                          */
/* ==================================================================== */

/**
 * Las paradas del chofer para una fecha.
 *
 * Se traen las confirmadas, las que van en ruta y las ya resueltas
 * (completadas o "No procedió"). Una "solicitada" no aparece a propósito: si
 * Morcast no la ha confirmado, el chofer no debería ir por ella.
 *
 * Trae el punto COMPLETO (calle, colonia, C.P., lat/lng y referencias) para
 * "Cómo llegar" y para guardar la ubicación, y el tipo de residuo que pidió
 * el cliente, que es contra lo que el chofer compara al llegar. Misma forma
 * que la web (`Web/lib/datos-chofer.js`, `aParada`).
 */
export async function rutaDelDia(fecha = hoyISO()) {
  if (!haySupabase()) return [];

  const { data, error } = await supabase
    .from("solicitudes_recoleccion")
    .select(`
      id, folio, estado, fecha_pedida, fecha_confirmada, hora_confirmada, nota, tipo_residuo, motivo_no_procedio,
      clientes ( empresa ),
      domicilios ( id, alias, calle, colonia, cp, lat, lng, referencias ),
      rutas ( nombre, unidad, unidades ( numero_economico ) ),
      recolecciones ( id, qr, peso_kg, foto_antes, foto_despues, hora_antes, hora_despues, ubicacion )
    `)
    .in("estado", ["confirmada", "en-ruta", "completada", "no-procedio"])
    .or(`fecha_confirmada.eq.${fecha},and(fecha_confirmada.is.null,fecha_pedida.eq.${fecha})`)
    .order("folio");

  if (error) return [];

  return (data || []).map((s) => {
    const ev = s.recolecciones?.[0] || null;
    const d = s.domicilios || null;
    return {
      id: s.id,
      folio: s.folio,
      estado: s.estado,
      cliente: s.clientes?.empresa || "—",
      direccion: d
        ? [d.alias, d.calle, d.colonia].filter(Boolean).join(" · ")
        : "Sin domicilio registrado",
      punto: d
        ? { id: d.id, alias: d.alias, calle: d.calle, colonia: d.colonia, cp: d.cp, lat: d.lat, lng: d.lng }
        : null,
      direccionCompleta: d ? direccionDe(d) : "",
      referencias: d?.referencias || "",
      // Lo que pidió el cliente al agendar. Las viejas no lo traen: se dice
      // "sin especificar", no se adivina.
      tipoResiduo: s.tipo_residuo || "",
      // Lo que las tarjetas del chofer enseñan como "tipo" (la demo traía el
      // servicio; con la base es el residuo que pidió el cliente).
      tipo: s.tipo_residuo || "Residuo sin especificar",
      // La hora que confirmó la oficina (db/013), para el cuadrito de la
      // tarjeta. Antes salía vacío con datos reales.
      hora: s.hora_confirmada ? String(s.hora_confirmada).slice(0, 5) : "—",
      // La unidad del inventario (db/023) si la ruta ya la tiene; si no, el
      // texto viejo de la ruta.
      unidad: s.rutas?.unidades?.numero_economico || s.rutas?.unidad || "Sin unidad",
      nota: s.nota || "",
      motivoNoProcedio: s.motivo_no_procedio || "",
      // "No procedió" también sale de los pendientes: ya quedó resuelta.
      // Apps al 100%: sale del ESTADO de la base. Antes pedía además la
      // evidencia, y una parada que cerró OTRO chofer (el RLS no le deja leer
      // sus fotos) se veía pendiente y se podía volver a cerrar.
      estatus: estatusDeFila(s),
      // Con las RUTAS de las fotos (antes la fila iba cruda, sin ellas, y el
      // chofer abría una parada completada y no veía nada). Ver evidencia.
      evidencia: evidenciaDeParada(ev),
    };
  });
}

/**
 * Guarda la ubicación del punto con el GPS del chofer, parado en la entrada.
 *
 * Va por la función `fijar_ubicacion_punto` (db/023) y no por un UPDATE: el
 * chofer no edita domicilios. La función solo acepta puntos de SUS paradas,
 * coordenadas dentro de Matamoros, y nunca pisa una ubicación que puso la
 * oficina; en ese caso devuelve `false` y se le dice al chofer que su
 * lectura no se usó.
 */
export async function fijarUbicacionPunto(solicitudId, lectura) {
  if (!lectura || typeof lectura.lat !== "number") {
    return { ok: false, motivo: "Todavía no hay una lectura de GPS." };
  }
  if (!haySupabase()) return { ok: true, demo: true };

  const { data, error } = await supabase.rpc("fijar_ubicacion_punto", {
    p_solicitud: solicitudId,
    p_lat: lectura.lat,
    p_lng: lectura.lng,
  });
  // La función responde en español ("Esa ubicación no está en Matamoros."):
  // se le pasa tal cual al chofer.
  if (error) return { ok: false, motivo: error.message };
  if (data !== true) {
    return { ok: false, motivo: "Este punto ya tiene la ubicación que puso la oficina; no se cambió." };
  }
  return { ok: true };
}

/**
 * Los contenedores registrados en un punto (db/023). El RLS solo le deja ver
 * al chofer los de los puntos de sus paradas.
 *
 * Devuelve `null` (no `[]`) si no se pudo leer: "no tiene contenedores" y
 * "no hay señal" son cosas distintas para quien compara el QR.
 */
export async function contenedoresDelPunto(domicilioId) {
  if (!domicilioId) return [];
  if (!haySupabase()) return [];
  try {
    const { data, error } = await supabase
      .from("contenedores")
      .select("id, codigo, tipo, medida, estado")
      .eq("domicilio_id", domicilioId)
      .order("codigo");
    if (error) return null;
    return data || [];
  } catch {
    return null;
  }
}

/**
 * "No procedió": el chofer llegó y no se pudo recoger (otro residuo,
 * cerrado, el contenedor no estaba…). La parada se cierra SIN cobro.
 *
 * Solo desde 'confirmada' o 'en-ruta' (lo mismo que exige la política
 * `solicitudes_cierra_operador` de db/023). La foto, si la hay, ya se subió
 * a `evidencias/<solicitud>/no-procedio-<hora>.jpg`: la tabla no tiene
 * columna para ella y la oficina la encuentra por ese nombre, junto a las
 * demás fotos de la parada.
 */
export async function marcarNoProcedio(solicitudId, { motivo, detalle } = {}) {
  const v = validarNoProcedio({ motivo, detalle });
  if (!v.ok) return { ok: false, motivo: v.mensaje, campo: v.campo };
  if (!haySupabase()) return { ok: true, demo: true };

  const { data, error } = await supabase
    .from("solicitudes_recoleccion")
    .update({ estado: "no-procedio", ...v.datos })
    .eq("id", solicitudId)
    .in("estado", ["confirmada", "en-ruta"])
    .select("id");

  // El trigger de db/023 contesta en español ("hay que decir el motivo").
  if (error) return { ok: false, motivo: error.message };
  // Un UPDATE que el RLS bloquea no da error: cambia cero filas.
  if (!data?.length) {
    return {
      ok: false,
      motivo: "No se cambió nada: esa parada ya no está abierta o no es de tu ruta. Avisa a la oficina.",
    };
  }
  return { ok: true };
}

/**
 * Sube la foto de un incidente a `incidentes/<uid del chofer>/…`. La carpeta
 * no es decorativa: la política de la cubeta (db/023) solo deja subir a la
 * que se llama como quien sube. Mismo cuidado que la evidencia: los bytes se
 * leen con `File(...).bytes()` o se sube un archivo vacío sin error.
 */
export async function subirFotoIncidente(uri, tipoMime = "image/jpeg") {
  if (!haySupabase()) return { ok: true, demo: true, ruta: null };
  const { data: { user } = {} } = await supabase.auth.getUser();
  if (!user) return { ok: false, motivo: "Tu sesión se venció. Vuelve a entrar." };

  let binario;
  try {
    binario = await new File(uri).bytes();
  } catch {
    return { ok: false, motivo: "No se pudo leer la foto del teléfono." };
  }
  if (!binario || binario.length === 0) return { ok: false, motivo: "La foto salió vacía. Tómala de nuevo." };

  const extension = (tipoMime.split("/")[1] || "jpg").replace("jpeg", "jpg");
  const ruta = `${user.id}/${Date.now()}.${extension}`;
  const { error } = await supabase.storage
    .from("incidentes")
    .upload(ruta, binario, { contentType: tipoMime, upsert: false });
  return error ? { ok: false, motivo: error.message } : { ok: true, ruta };
}

/**
 * El chofer reporta un incidente. Se GUARDA primero (insert directo con su
 * sesión: la política `incidentes_reporta_operador` es el guardia) y después
 * se le pide a la web que avise a la oficina (`/api/app/incidente-avisado`).
 * Si ese aviso falla, el reporte NO se pierde: ya está en la base y la
 * oficina lo ve en el panel.
 *
 * La unidad y la ruta no las escribe el chofer: salen de la parada (si el
 * reporte va amarrado a una) o de la ruta que él maneja, igual que la web.
 */
export async function reportarIncidente(entrada = {}) {
  const v = validarReporte(entrada);
  if (!v.ok) return { ok: false, motivo: v.mensaje, campo: v.campo };
  const datos = v.datos;
  if (!haySupabase()) return { ok: true, demo: true };

  const { data: { user } = {} } = await supabase.auth.getUser();
  if (!user) return { ok: false, motivo: "Tu sesión se venció. Vuelve a entrar." };

  // La foto llega ya subida; solo se acepta si está en SU carpeta.
  const foto = entrada.foto ? String(entrada.foto) : null;
  if (foto && (!foto.startsWith(`${user.id}/`) || foto.includes(".."))) {
    return { ok: false, motivo: "La foto no se subió a tu carpeta. Tómala otra vez." };
  }

  let ruta = null;
  if (datos.solicitud_id) {
    const { data } = await supabase
      .from("solicitudes_recoleccion")
      .select("id, rutas ( id, unidad_id )")
      .eq("id", datos.solicitud_id)
      .maybeSingle();
    if (!data) return { ok: false, motivo: "Esa parada no está en tu ruta." };
    ruta = data.rutas || null;
  }
  if (!ruta) {
    // Sin parada: la ruta activa que maneja; si tiene varias, primero la que
    // ya tiene unidad asignada.
    const { data } = await supabase
      .from("rutas")
      .select("id, unidad_id")
      .eq("chofer_id", user.id)
      .eq("activa", true)
      .order("unidad_id", { ascending: true, nullsFirst: false })
      .limit(1);
    ruta = data?.[0] || null;
  }

  const { data: filas, error } = await supabase
    .from("incidentes")
    .insert({
      ...datos,
      foto,
      operador_id: user.id,
      unidad_id: ruta?.unidad_id || null,
      ruta_id: ruta?.id || null,
    })
    .select("id");

  if (error) return { ok: false, motivo: "No se pudo guardar el reporte. Revisa tu señal e intenta otra vez." };
  if (!filas?.length) return { ok: false, motivo: "No se guardó el reporte: la base no te dejó. Llama a la oficina." };

  const id = filas[0].id;
  const aviso = await postApp("incidente-avisado", { incidente_id: id });
  return { ok: true, id, avisado: Boolean(aviso.ok) };
}

/* ==================================================================== */
/* AVISOS DE MORCAST AL CLIENTE                                         */
/* ==================================================================== */

/**
 * Los avisos que el cliente tiene que ver en Inicio: los de los últimos 30
 * días, vigentes y que todavía no marcó "Enterado". Cuáles le tocan lo decide
 * la base (RLS `avisos_lee_cliente`); aquí solo se quitan los vencidos y los
 * leídos. Si algo falla devuelve `[]`: los avisos son un extra de Inicio y
 * no pueden tumbar la pantalla.
 */
export async function avisosDelCliente() {
  if (!haySupabase()) return [];
  try {
    const desde = new Date(Date.now() - DIAS_EN_PORTAL * 864e5).toISOString();
    const [avisos, leidos] = await Promise.all([
      supabase
        .from("avisos")
        .select("id, titulo, mensaje, motivo, vigente_hasta, creado")
        .gte("creado", desde)
        .order("creado", { ascending: false })
        .limit(20),
      misAvisosLeidos(),
    ]);
    if (avisos.error) return [];
    return avisosPorMostrar(avisos.data, leidos);
  } catch {
    return [];
  }
}

/**
 * Los ids que este usuario ya marcó "Enterado" (`avisos_lecturas`, db/026).
 * Si la tabla todavía no existe en la base, es como no haber leído ninguno:
 * el aviso se vuelve a ver, que es mejor que perderlo.
 */
async function misAvisosLeidos() {
  try {
    const { data, error } = await supabase.from("avisos_lecturas").select("aviso_id");
    if (error) return [];
    return (data || []).map((l) => l.aviso_id);
  } catch {
    return [];
  }
}

/**
 * "Enterado": queda guardado en la base para que no vuelva a salir en este
 * ni en otro teléfono. Si ya estaba (23505: dos toques, o dos teléfonos) es
 * lo mismo que guardarlo.
 */
export async function marcarAvisoEnterado(avisoId) {
  if (!haySupabase()) return { ok: true, demo: true };
  try {
    const { error } = await supabase.from("avisos_lecturas").insert({ aviso_id: avisoId });
    if (error && !esDuplicado(error)) {
      // Nada de mensajes crudos de Postgres en inglés frente al cliente.
      console.warn("[avisos] no se pudo anotar la lectura:", error.message);
      return { ok: false, motivo: "No pudimos guardar tu \"Enterado\". Inténtalo de nuevo en un momento." };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, motivo: e?.message || String(e) };
  }
}

/**
 * La ruta (o rutas) del chofer con sesión: nombre y unidad.
 *
 * Desde db/014 la tabla `rutas` le enseña al operador sólo las suyas
 * (`chofer_id = auth.uid()`), así que no hace falta filtrar aquí. Devuelve
 * `{ unidad, ruta }` o null si no tiene ninguna asignada.
 */
export async function miRutaDeChofer() {
  if (!haySupabase()) return null;

  const { data, error } = await supabase
    .from("rutas")
    .select("nombre, unidad, activa")
    .eq("activa", true)
    .order("clave");

  if (error || !data || !data.length) return null;
  return {
    ruta: data.map((r) => r.nombre).filter(Boolean).join(" · "),
    unidad: data.map((r) => r.unidad).filter(Boolean).join(" · "),
  };
}

/**
 * Cambia el estado de una parada comprobando que DE VERDAD haya cambiado.
 *
 * ⚠️ Un UPDATE bloqueado por RLS NO da error: no encuentra ninguna fila que
 * le toque al usuario, actualiza cero y responde que todo bien. Sin contar
 * las filas devueltas, la app creería que cerró un servicio que sigue abierto.
 */
async function cambiarEstadoParada(solicitudId, estado) {
  const { data, error } = await supabase
    .from("solicitudes_recoleccion")
    .update({ estado })
    .eq("id", solicitudId)
    .select("id");

  if (error) return { ok: false, motivo: error.message };
  if (!data || data.length === 0) {
    return { ok: false, motivo: "No tienes permiso para cambiar esta parada." };
  }
  return { ok: true };
}

/** El estado de una parada en la base, o null si no se pudo leer. */
async function estadoDeParada(solicitudId) {
  try {
    const { data } = await supabase.from("solicitudes_recoleccion").select("estado").eq("id", solicitudId).maybeSingle();
    return data?.estado || null;
  } catch {
    return null;
  }
}

export async function marcarEnRuta(solicitudId) {
  if (!haySupabase()) return { ok: true, demo: true };
  return cambiarEstadoParada(solicitudId, "en-ruta");
}

/**
 * Le avisa al CLIENTE de su recolección (`POST /api/app/parada-aviso`,
 * 6-oct-2026): "en-camino", "completada" o "no-procedio". El correo y los
 * tokens del cliente no se leen desde el teléfono: los manda la web.
 *
 *   · "en-camino" además pasa la parada de `confirmada` a `en-ruta` en el
 *     servidor (en vez de `marcarEnRuta`): cambio y aviso van juntos.
 *   · "completada" y "no-procedio" ya los guardó la app; el servidor solo
 *     comprueba que la base diga lo mismo y avisa.
 *
 * Un reintento no le manda un segundo aviso al cliente: lo cuida el servidor.
 * Nunca lanza: devuelve `{ ok, estado?, avisado?, motivo? }`.
 */
export async function avisarParada(solicitudId, evento) {
  if (!haySupabase()) return { ok: true, demo: true, avisado: false };
  if (!solicitudId) return { ok: false, motivo: "Falta la parada." };

  const r = await postApp("parada-aviso", { solicitud_id: solicitudId, evento });
  if (r.ok) return r;
  // Ya estaba en camino (otro toque que no alcanzó a contestar, o la web):
  // para el chofer es lo mismo que si acabara de salir.
  if (evento === "en-camino" && r.estado === "en-ruta") return { ...r, ok: true };
  return r;
}

/**
 * Sube una foto de evidencia.
 *
 * ⚠️ En React Native NO sirve pasarle a Supabase lo que devuelve el selector
 * de imágenes, ni un `fetch(uri).arrayBuffer()`: las dos formas suben un
 * archivo de 0 BYTES **sin dar ningún error**. El chofer vería "listo" y la
 * foto no existiría — la peor forma de fallar que hay.
 *
 * Lo que sí funciona es leer el archivo del disco como bytes, que es lo que
 * hace `File(...).bytes()` de expo-file-system.
 */
export async function subirEvidencia(solicitudId, momento, uri, tipoMime = "image/jpeg") {
  if (!haySupabase()) return { ok: true, demo: true };

  const extension = (tipoMime.split("/")[1] || "jpg").replace("jpeg", "jpg");
  const ruta = `${solicitudId}/${momento}-${Date.now()}.${extension}`;

  let binario;
  try {
    binario = await new File(uri).bytes();
  } catch (e) {
    return { ok: false, motivo: "No se pudo leer la foto del teléfono." };
  }

  // Si la lectura sale vacía se corta aquí: más vale decir que falló que
  // guardar una evidencia en blanco.
  if (!binario || binario.length === 0) {
    return { ok: false, motivo: "La foto salió vacía. Tómala de nuevo." };
  }

  const { error } = await supabase.storage
    .from("evidencias")
    .upload(ruta, binario, { contentType: tipoMime, upsert: false });

  return error ? { ok: false, motivo: error.message } : { ok: true, ruta };
}

/**
 * Cierra la recolección. El orden importa: primero las fotos, luego el
 * registro que las apunta, y al final el servicio como completado. Al revés,
 * un fallo a media subida dejaría un servicio "completado" sin evidencia.
 */
export async function cerrarRecoleccion({
  solicitudId, qr, pesoKg, uriAntes, uriDespues, rutaAntes: yaAntes, rutaDespues: yaDespues,
  // Cuándo se tomó cada foto (ISO). Antes se guardaba la hora de CERRAR para
  // las dos, y el sello de "antes" decía la misma hora que el de "después".
  horaAntes = null, horaDespues = null,
  // Una lectura de GPS POR FOTO, o null (6-oct-2026, como la web). Que falte
  // NO es un error: sin señal o sin permiso se cierra igual, sin sello.
  ubicacionAntes = null, ubicacionDespues = null,
}) {
  if (!haySupabase()) return { ok: true, demo: true };

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, motivo: "No hay sesión." };

  // Lo normal es que las fotos ya estén arriba: la pantalla las sube en
  // cuanto el chofer las toma, para no jugarse las dos al final con la señal
  // que haya en ese momento. Si por lo que sea no lo están, se suben aquí.
  let rutaAntes = yaAntes || null;
  let rutaDespues = yaDespues || null;

  if (!rutaAntes && uriAntes) {
    const r = await subirEvidencia(solicitudId, "antes", uriAntes);
    if (!r.ok) return { ok: false, motivo: "No se pudo subir la foto de antes." };
    rutaAntes = r.ruta;
  }
  if (!rutaDespues && uriDespues) {
    const r = await subirEvidencia(solicitudId, "despues", uriDespues);
    if (!r.ok) return { ok: false, motivo: "No se pudo subir la foto de después." };
    rutaDespues = r.ruta;
  }

  const { error } = await supabase.from("recolecciones").insert({
    solicitud_id: solicitudId,
    operador_id: user.id,
    qr: qr || null,
    peso_kg: pesoKg ? Number(pesoKg) : null,
    foto_antes: rutaAntes,
    foto_despues: rutaDespues,
    hora_antes: horaAntes || (rutaAntes ? new Date().toISOString() : null),
    hora_despues: horaDespues || (rutaDespues ? new Date().toISOString() : null),
    // Misma forma que la web (`{ antes, despues }` con lat, lng, precision_m
    // y capturada); null si no hay ninguna, no un objeto vacío.
    ubicacion: ubicacionParaGuardar(ubicacionAntes, ubicacionDespues),
  });

  if (error) {
    // Un reintento: la evidencia ya quedó de un intento anterior (la base
    // guarda una por servicio, db/031). Si la parada ya está cerrada es
    // éxito; si solo faltó cerrarla, se sigue al último paso.
    if (cierreYaHecho(await estadoDeParada(solicitudId))) return { ok: true, yaEstaba: true };
    if (!/duplicate key|unique/i.test(error.message || "")) return { ok: false, motivo: error.message };
  }

  const cierre = await cambiarEstadoParada(solicitudId, "completada");
  // Apps al 100%: si el último paso falló, se relee la parada. Si ya está
  // completada (un intento anterior sí llegó, o el reintento tras perder la
  // señal), es éxito: el chofer no tiene por qué ver "avisa a la oficina".
  if (!cierre.ok && cierreYaHecho(await estadoDeParada(solicitudId))) return { ok: true, yaEstaba: true };
  if (!cierre.ok) {
    return {
      ok: false,
      motivo: "Se guardaron las fotos y el peso, pero no se pudo cerrar el servicio. Avisa a la oficina.",
    };
  }
  return { ok: true };
}

/* ==================================================================== */
/* MODO ADMINISTRACIÓN                                                  */
/* ==================================================================== */

export async function listarClientes() {
  if (!haySupabase()) return [];

  const [{ data: clientes, error }, { data: saldos }] = await Promise.all([
    supabase.from("clientes").select("id, folio, empresa, contacto, correo, telefono, plan, estado, desde").eq("es_prueba", false).order("empresa"),
    supabase.from("saldos_clientes").select("cliente_id, saldo, cargos"),
  ]);

  if (error) return [];
  const porId = Object.fromEntries((saldos || []).map((s) => [s.cliente_id, s]));

  return (clientes || []).map((c) => ({
    id: c.folio,
    empresa: c.empresa,
    contacto: c.contacto || "—",
    correo: c.correo || "",
    telefono: c.telefono || "",
    plan: c.plan || "Sin plan",
    estatus: c.estado,
    desde: c.desde,
    saldo: Number(porId[c.id]?.saldo ?? 0),
    porPagar: Number(porId[c.id]?.cargos ?? 0),
  }));
}

/**
 * Las solicitudes del formulario del sitio.
 *
 * Devuelve `null` si la base no contesta, y `[]` solo cuando de verdad no ha
 * llegado ninguna. Antes las dos cosas eran `[]`: una bandeja vacía por falta
 * de señal se leía como "no hay prospectos".
 */
export async function listarCotizaciones() {
  if (!haySupabase()) return [];

  const { data, error } = await supabase
    .from("cotizaciones")
    .select("id, creado_en, nombre, empresa, telefono, correo, tipo_servicio, frecuencia, direccion, mensaje, estado")
    .order("creado_en", { ascending: false });

  if (error) return null;
  return (data || []).map((c) => ({
    id: c.id,
    // El id es un UUID y la tarjeta lo enseñaba entero. Mismo folio corto
    // que la web (`folioCorto(s.id)`): SOL-D8F54AC7.
    folio: folioCorto(c.id),
    fecha: (c.creado_en || "").slice(0, 10),
    empresa: c.empresa || c.nombre || "Sin empresa",
    // La ficha lee `nombre`, igual que la web. Solo venía como `contacto`, así
    // que el nombre salía en blanco y el WhatsApp empezaba "Hola undefined".
    nombre: c.nombre || "",
    contacto: c.nombre || "",
    telefono: c.telefono || "",
    correo: c.correo || "",
    servicio: c.tipo_servicio || "",
    frecuencia: c.frecuencia || "",
    direccion: c.direccion || "",
    mensaje: c.mensaje || "",
    estado: c.estado || "nueva",
  }));
}

/** Solicitudes de recolección para la bandeja del admin. */
export async function listarSolicitudesRecoleccion({ sinPruebas = false } = {}) {
  if (!haySupabase()) return [];

  const { data, error } = await supabase
    .from("solicitudes_recoleccion")
    // El nombre de la restriccion NO sobra: esta tabla apunta DOS veces a
    // perfiles (`creada_por` y `chofer_id`). Con solo "perfiles (...)"
    // PostgREST no sabe cual de las dos quiere y responde con un error de
    // relacion ambigua.
    .select(`
      id, folio, origen, fecha_pedida, fecha_confirmada, hora_confirmada, chofer_id,
      estado, nota, motivo_no_procedio, detalle_no_procedio,
      clientes ( empresa ),
      rutas ( nombre, chofer, unidad ),
      choferParada:perfiles!solicitudes_recoleccion_chofer_id_fkey ( nombre ),
      recolecciones ( operador:perfiles!recolecciones_operador_id_fkey ( nombre ) )
    `)
    .not("cliente_id", "in", listaIn(sinPruebas ? await idsCuentasPrueba() : null))
    .order("fecha_pedida", { ascending: false });

  if (error) return [];
  return (data || []).map((s) => ({
    id: s.id,
    folio: s.folio,
    cliente: s.clientes?.empresa || "—",
    rutaNombre: s.rutas?.nombre || "Sin ruta",
    unidad: s.rutas?.unidad || "",
    origen: s.origen,
    fechaPedida: s.fecha_pedida,
    fechaConfirmada: s.fecha_confirmada,
    horaConfirmada: s.hora_confirmada || "",
    choferId: s.chofer_id || null,
    choferAsignado: s.choferParada?.nombre || "",
    // Quien la CERRÓ (recolecciones.operador_id). En una completada manda
    // él: el 6-oct-2026 una salía con "Marco Antonio", el de la ruta, y la
    // había hecho José Medina. La llave va con nombre porque `recolecciones`
    // apunta dos veces a perfiles (operador_id y peso_real_por).
    operadorReal: s.recolecciones?.[0]?.operador?.nombre || "",
    // El de la ruta es el de siempre; el asignado a la parada manda sobre el.
    choferEfectivo:
      (s.estado === "completada" && s.recolecciones?.[0]?.operador?.nombre) ||
      s.choferParada?.nombre || s.rutas?.chofer || "",
    estado: s.estado,
    nota: s.nota || "",
    motivoNoProcedio: s.motivo_no_procedio || "",
    detalleNoProcedio: s.detalle_no_procedio || "",
  }));
}

/** Los choferes, con su id REAL: es el que la base usa para asignar la parada. */
export async function listarOperadores() {
  if (!haySupabase()) return [];

  const { data, error } = await supabase
    .from("perfiles")
    .select("id, nombre")
    .eq("rol", "operador")
    .eq("activo", true)
    .order("nombre");

  return error ? [] : data || [];
}

/**
 * Morcast confirma la recoleccion.
 *
 * Se confirma con los TRES datos, no solo con el dia: sin hora ni chofer, el
 * cliente no sabe cuando esperar el camion y el chofer no sabe que es suyo.
 */
export async function confirmarSolicitud(s) {
  return cambiarEstadoSolicitud(s.id, {
    estado: "confirmada",
    fecha_confirmada: s.fechaConfirmada || s.fechaPedida,
    hora_confirmada: s.horaConfirmada || null,
    chofer_id: s.choferId || null,
  });
}

/** Morcast la rechaza, dejando dicho por que. */
export async function rechazarSolicitud(s, motivo) {
  return cambiarEstadoSolicitud(s.id, {
    estado: "rechazada",
    motivo_rechazo: motivo || "Sin cupo en la ruta.",
  });
}

/** Cambio de estado generico de una parada. */
export async function cambiarEstadoSolicitud(id, cambios) {
  if (!haySupabase()) return { ok: true, demo: true };

  const { data, error } = await supabase
    .from("solicitudes_recoleccion")
    .update(cambios)
    .eq("id", id)
    .select("id");

  if (error) return { ok: false, motivo: error.message };
  // Un UPDATE que el RLS bloquea NO da error: cambia CERO filas y responde
  // 200. Se cuentan las filas devueltas.
  if (!data?.length) {
    return { ok: false, motivo: "No se cambio nada: el permiso de la base no te deja tocar esa solicitud." };
  }
  return { ok: true };
}

/**
 * Mueve una cotizacion por el embudo (nueva -> contactada -> ganada/perdida).
 *
 * Antes la pantalla solo cambiaba el renglon en memoria: al salir y volver
 * seguia en el estado viejo, porque nunca se escribio en la base.
 */
export async function cambiarEstadoCotizacion(id, estado, notas) {
  if (!haySupabase()) return { ok: true, demo: true };

  const cambios = { estado };
  if (notas !== undefined) cambios.notas = notas;

  const { data, error } = await supabase
    .from("cotizaciones")
    .update(cambios)
    .eq("id", id)
    .select("id");

  if (error) return { ok: false, motivo: error.message };
  if (!data?.length) {
    return { ok: false, motivo: "No se cambio nada: el permiso de la base no te deja tocar esa solicitud." };
  }
  return { ok: true };
}

const ROLES_LEGIBLES = {
  dueno: "Dueño",
  admin: "Administrador",
  operador: "Chofer / Operador",
  cliente: "Cliente",
  pendiente: "Sin asignar",
};

/** Perfiles del personal de Morcast (no los clientes). */
export async function listarUsuarios() {
  if (!haySupabase()) return [];

  const { data, error } = await supabase
    .from("perfiles")
    .select("id, nombre, rol, activo, creado, telefono")
    .in("rol", ["dueno", "admin", "operador", "pendiente"])
    .order("creado");

  if (error) return [];
  return (data || []).map((p, i) => ({
    id: `U-${String(i + 1).padStart(3, "0")}`,
    nombre: p.nombre || "Sin nombre",
    // El correo vive en auth.users, que no se puede consultar desde la app
    // por seguridad. Lo que hay es el teléfono, y se rotula como tal.
    correo: "",
    telefono: p.telefono || "",
    rol: ROLES_LEGIBLES[p.rol] || p.rol,
    estatus: p.activo ? "activo" : "inactivo",
    ultimo: (p.creado || "").slice(0, 10),
  }));
}

/* ==================================================================== */
/* REPORTES                                                             */
/* ==================================================================== */

const MESES = ["Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov","Dic"];
const aFecha = (iso) => { const [a,m,d] = String(iso).split("-").map(Number); return new Date(a,(m||1)-1,d||1); };

/**
 * Rellena con cero los periodos SIN servicios: el hueco es informacion, dice
 * que ese dia no se recogio. Si solo se grafican los dias con recoleccion,
 * una semana floja se ve igual de llena que una buena.
 */
function serie(filas, cuantos, paso) {
  const hoy = new Date();
  const cubos = [];
  for (let i = cuantos - 1; i >= 0; i--) {
    const f = new Date(hoy);
    let clave, etiqueta;
    if (paso === "dia") {
      f.setDate(hoy.getDate() - i);
      clave = `${f.getFullYear()}-${f.getMonth()}-${f.getDate()}`;
      etiqueta = `${String(f.getDate()).padStart(2, "0")} ${MESES[f.getMonth()]}`;
    } else if (paso === "mes") {
      f.setMonth(hoy.getMonth() - i, 1);
      clave = `${f.getFullYear()}-${f.getMonth()}`;
      etiqueta = MESES[f.getMonth()];
    } else {
      f.setFullYear(hoy.getFullYear() - i);
      clave = `${f.getFullYear()}`;
      etiqueta = String(f.getFullYear());
    }
    cubos.push({ clave, periodo: etiqueta, volumen: 0, monto: 0 });
  }
  const porClave = Object.fromEntries(cubos.map((c) => [c.clave, c]));
  for (const fila of filas) {
    const f = aFecha(fila.fecha);
    const clave = paso === "dia" ? `${f.getFullYear()}-${f.getMonth()}-${f.getDate()}`
      : paso === "mes" ? `${f.getFullYear()}-${f.getMonth()}` : `${f.getFullYear()}`;
    if (porClave[clave]) porClave[clave].volumen += fila.toneladas;
  }
  return cubos.map(({ clave, ...r }) => ({ ...r, volumen: Math.round(r.volumen * 100) / 100 }));
}

/**
 * Reportes de peso recolectado.
 *
 * Se reporta PESO, no volumen: lo que el chofer anota son kilogramos, los
 * metros cubicos nadie los mide. El DINERO va en cero porque sale de la
 * facturacion, que todavia no vive en el sistema.
 */
export async function reportes() {
  if (!haySupabase()) return null;

  const { data, error } = await supabase
    .from("solicitudes_recoleccion")
    .select("fecha_pedida, fecha_confirmada, rutas ( tipo ), recolecciones ( peso_kg )")
    .eq("estado", "completada");

  if (error) return null;

  const filas = (data || []).map((s) => ({
    fecha: s.fecha_confirmada || s.fecha_pedida,
    toneladas: Number(s.recolecciones?.[0]?.peso_kg || 0) / 1000,
    tipo: s.rutas?.tipo || "otro",
  })).filter((s) => s.fecha);

  return {
    hayDatos: filas.length > 0,
    servicios: filas.length,
    diario: serie(filas, 14, "dia"),
    mensual: serie(filas, 12, "mes"),
    anual: serie(filas, 4, "anio"),
    composicion: composicion(filas),
    hayFacturacion: false,
  };
}

/**
 * Qué parte del total es cada tipo de residuo, para la tarjeta de
 * "Composición". Va por PESO cuando el chofer lo anotó; si ningún servicio
 * trae peso, por número de servicios, que es lo único que hay.
 *
 * Antes la tarjeta pintaba cuatro porcentajes escritos a mano (46/24/18/12),
 * los mismos para cualquier cliente que entrara.
 */
function composicion(filas) {
  const ultimoAnio = new Date();
  ultimoAnio.setFullYear(ultimoAnio.getFullYear() - 1);
  const recientes = filas.filter((f) => aFecha(f.fecha) >= ultimoAnio);
  const hayPeso = recientes.some((f) => f.toneladas > 0);
  const porTipo = {};
  for (const f of recientes) {
    const nombre = nombreTipoRuta(f.tipo) || "Otros";
    porTipo[nombre] = (porTipo[nombre] || 0) + (hayPeso ? f.toneladas : 1);
  }
  const total = Object.values(porTipo).reduce((a, b) => a + b, 0);
  if (!total) return [];
  return Object.entries(porTipo)
    .map(([tipo, v]) => ({ tipo, porcentaje: Math.round((v / total) * 100) }))
    .sort((a, b) => b.porcentaje - a.porcentaje);
}

/* ==================================================================== */
/* NUMEROS DEL PANEL DE ADMINISTRACION                                  */
/* ==================================================================== */

/**
 * Indicadores del panel.
 *
 * Todo sale de la base. Si un numero da cero es porque de verdad no hay ese
 * dato todavia, no porque falte conectarlo. Antes esta pantalla traia seis
 * numeros escritos a mano desde julio —$148,900 de ingresos, 2 solicitudes
 * nuevas, $45,780 por cobrar— que no correspondian a nada: el panel decia que
 * habia 2 solicitudes sin contactar y la bandeja salia vacia, con razon.
 */
export async function kpisAdmin() {
  const vacio = {
    ingresosMes: 0, ingresosMesAnterior: 0, solicitudesNuevas: 0,
    clientesActivos: 0, serviciosMes: 0, porCobrar: 0,
  };
  if (!haySupabase()) return vacio;

  const hoy = new Date();
  const primeroDeMes = hoy.getFullYear() + "-" + String(hoy.getMonth() + 1).padStart(2, "0") + "-01";

  // Las cuentas de revisión de Apple/Google NO cuentan (db/027, 8-oct-2026).
  const prueba = await idsCuentasPrueba();
  const [clientes, cotizaciones, servicios, saldos] = await Promise.all([
    supabase.from("clientes").select("id", { count: "exact", head: true }).eq("estado", "activo").eq("es_prueba", false),
    supabase.from("cotizaciones").select("id", { count: "exact", head: true }).eq("estado", "nueva"),
    sinPruebasEnConsulta(supabase.from("solicitudes_recoleccion").select("id", { count: "exact", head: true }), prueba).gte("fecha_pedida", primeroDeMes),
    sinPruebasEnConsulta(supabase.from("saldos_clientes").select("cargos, saldo"), prueba),
  ]);

  const porCobrar = (saldos.data || []).reduce((t, x) => t + Number(x.cargos || 0), 0);

  return {
    // Los ingresos del mes salen de la facturacion, que todavia no vive en el
    // sistema. Se dejan en cero en vez de inventar un numero que nadie podria
    // cuadrar contra nada.
    ingresosMes: 0,
    ingresosMesAnterior: 0,
    solicitudesNuevas: cotizaciones.count ?? 0,
    clientesActivos: clientes.count ?? 0,
    serviciosMes: servicios.count ?? 0,
    porCobrar,
  };
}

/**
 * Cobranza de los ultimos 12 meses: los depositos que Morcast YA verifico.
 *
 * No es "facturacion" —eso todavia no vive en el sistema— sino dinero que de
 * verdad entro y alguien aplico. Devuelve `hayDatos` para que la pantalla
 * pueda avisar cuando no hay nada que graficar, en vez de enseñar doce barras
 * en cero sin explicacion.
 */
export async function cobranza12Meses() {
  const hoy = new Date();
  const serie = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(hoy.getFullYear(), hoy.getMonth() - i, 1);
    serie.push({ periodo: MESES[d.getMonth()], anio: d.getFullYear(), mes: d.getMonth(), monto: 0 });
  }
  if (!haySupabase()) return { serie, hayDatos: false };

  // La fecha se arma con getFullYear/Month para no pasar por UTC: un
  // `toISOString()` sobre la medianoche local devuelve el dia anterior.
  const desde = serie[0];
  const primerDia = desde.anio + "-" + String(desde.mes + 1).padStart(2, "0") + "-01";

  const { data, error } = await supabase
    .from("movimientos_saldo")
    .select("fecha, monto, tipo, estado")
    .not("cliente_id", "in", listaIn(await idsCuentasPrueba()))
    .eq("tipo", "abono")
    .eq("estado", "aplicada")
    .gte("fecha", primerDia);

  if (error) return { serie, hayDatos: false };

  for (const m of data || []) {
    const partes = String(m.fecha).split("-").map(Number);
    const casilla = serie.find((x) => x.anio === partes[0] && x.mes === partes[1] - 1);
    if (casilla) casilla.monto += Number(m.monto || 0);
  }

  return { serie, hayDatos: (data || []).length > 0 };
}

/**
 * Como se llama en la agenda cada estado de la base. Igual que la web
 * (`agendaDesdeBase`, Web/lib/admin-datos.js): una SOLICITADA no es un
 * servicio programado —nadie la ha confirmado ni le ha puesto camión— y
 * aquí salía como "Programado" (6-oct-2026). Esas se atienden en
 * Recolecciones. "No procedió" sí entra: el camión fue, y la oficina tiene
 * que verlo en la agenda con su motivo (en la web no sale; aquí lleva su
 * propio filtro).
 */
const ESTATUS_AGENDA = {
  confirmada: "programado",
  "en-ruta": "en-ruta",
  completada: "completado",
  "no-procedio": "no-procedio",
};

/**
 * La agenda de toda la flota, armada con las paradas reales.
 *
 * Se le pega la evidencia de `misServicios()` porque la pantalla ofrece abrir
 * el comprobante fotografico del chofer: sin esto la promesa seria falsa.
 * Se cruzan por folio, que es lo unico que comparten las dos consultas.
 */
function conFirmaReal(evidencia, operador) {
  if (!evidencia || !operador) return evidencia;
  return { ...evidencia, despues: { ...evidencia.despues, firma: operador } };
}

export async function agendaServicios() {
  const [solicitudes, servicios] = await Promise.all([
    listarSolicitudesRecoleccion({ sinPruebas: true }),
    misServicios(),
  ]);
  const evidenciaPorFolio = Object.fromEntries(
    (servicios || []).filter((x) => x.evidencia).map((x) => [x.folio, x.evidencia])
  );
  return solicitudes
    .filter((s) => ESTATUS_AGENDA[s.estado])
    .map((s) => ({
      // El id abre la recolección en la pantalla Recolecciones ("Cambiar").
      id: s.id,
      folio: s.folio,
      fecha: s.fechaConfirmada || s.fechaPedida,
      cliente: s.cliente,
      tipo: s.origen === "extra" ? "Recoleccion extra" : "Recoleccion de ruta",
      unidad: s.unidad || "Sin asignar",
      // El chofer de ESTA recolección (el que eligió la oficina al
      // confirmar) y, si no hay, el de la ruta: así lo arma la web desde el
      // 6-oct-2026. Va con la hora acordada, que antes no se enseñaba.
      operador: s.choferEfectivo || "Sin asignar",
      hora: s.horaConfirmada ? String(s.horaConfirmada).slice(0, 5) : "",
      estatus: ESTATUS_AGENDA[s.estado],
      motivoNoProcedio: s.motivoNoProcedio,
      detalleNoProcedio: s.detalleNoProcedio,
      // La "firma del operador" del comprobante es quien la cerró, no el
      // chofer de la ruta que trae `misServicios`.
      evidencia: conFirmaReal(evidenciaPorFolio[s.folio] || null, s.estado === "completada" ? s.operadorReal : ""),
    }))
    // Se compara con </> y se devuelve 0 en el empate. Nunca restar fechas ni
    // usar un comparador que jamas devuelva 0: da un orden inestable.
    .sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0));
}

/**
 * La empresa del cliente que tiene la sesion.
 *
 * La pantalla de perfil ensenaba una empresa de ejemplo —"Industrias del
 * Golfo", con su contacto y su RFC— entrara quien entrara. Y lo mismo iba
 * impreso en los manifiestos, las cotizaciones y los reportes.
 *
 * Se resuelve por el PERFIL del usuario que tiene la sesion, no pidiendo
 * `clientes` a secas y quedandose con la primera fila. El RLS hoy deja pasar
 * una sola —la suya— pero eso es una propiedad del permiso, no del codigo: el
 * dia que se abra para el personal de Morcast, `.limit(1)` empezaria a
 * devolver la empresa de cualquiera. Asi es la web desde la auditoria.
 *
 * Lo que la empresa todavia no ha entregado (el RFC, hoy) vuelve vacio y lo
 * pinta como raya quien lo ensena. NO se rellena con el dato del cliente de
 * ejemplo: en un manifiesto, un RFC ajeno es peor que un campo vacio.
 */
export async function miEmpresa() {
  if (!haySupabase()) return null;

  const { data: { user } = {} } = await supabase.auth.getUser();
  if (!user) return null;

  const { data } = await supabase
    .from("perfiles")
    .select("nombre, clientes ( folio, empresa, contacto, correo, telefono, rfc, plan )")
    .eq("id", user.id)
    .maybeSingle();

  const c = data?.clientes;
  if (!c) return null;

  return {
    id: c.folio || "",
    empresa: c.empresa || data?.nombre || "Mi empresa",
    contacto: c.contacto || data?.nombre || "",
    correo: c.correo || "",
    telefono: c.telefono || "",
    rfc: c.rfc || "",
    cuenta: c.plan || "Sin plan",
  };
}
