"use client";

import { useEffect, useState } from "react";
import {
  Plus,
  X,
  Key,
  CheckCircle,
  PencilSimple,
} from "@phosphor-icons/react/dist/ssr";
import { listarClientes, crearCliente } from "@/lib/datos-clientes";
import { darAccesoACliente } from "@/app/acciones-alta-cliente";
import { pesos, fechaLarga } from "@/lib/portal-datos";
import { etiquetaEstado, loQueFalta, puedeRecibirAcceso } from "@/lib/estado-cliente.mjs";
import { enHold } from "@/lib/estado-sistema";
import { listarSectores } from "@/lib/datos-sectores";
import SectorInsignia from "@/components/admin/SectorInsignia";
import CajonPreciosCliente from "@/components/admin/CajonPreciosCliente";
import { obtenerSesionAdmin, sesionPuede } from "@/lib/admin-sesion";

/** Por qué no se puede pulsar el botón, en el mismo texto que va en el `title`. */
const MOTIVO_TEXTO = {
  "ya-tiene-acceso": "Ya tiene acceso",
  "sin-correo": "Sin correo",
};

/**
 * Version corta de la etiqueta, SOLO para esta tabla.
 *
 * `etiquetaEstado()` (lib/estado-cliente.mjs) no se toca: la usan las
 * pruebas (tests/estado-cliente.test.mjs) y la puede estar usando otra
 * pantalla que si necesite el texto largo. Acortar aqui, no alla, deja
 * claro que es una cosa de esta tabla y no un cambio de significado.
 */
const ETIQUETA_CORTA_TABLA = {
  "pendiente-info": "Pendiente",
};

export default function ClientesAdmin() {
  const [lista, setLista] = useState([]);
  // Precios del cliente (7-oct-2026): el cajón y quién puede cambiarlos.
  const [precioDe, setPrecioDe] = useState(null);
  const [yo, setYo] = useState(null);
  useEffect(() => { obtenerSesionAdmin().then(setYo); }, []);
  const puedePrecios = sesionPuede(yo, "precios");
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  // Filtro por sector (db/023): "" = todos, una clave ("A"…) o "ninguno".
  const [sectores, setSectores] = useState([]);
  const [filtroSector, setFiltroSector] = useState("");
  // Entrega 1 (8-oct-2026): búsqueda y filtro por estado.
  const [busca, setBusca] = useState("");
  const [filtroEstado, setFiltroEstado] = useState("");
  const [eliminado, setEliminado] = useState(false);
  useEffect(() => {
    try { setEliminado(new URLSearchParams(window.location.search).get("eliminado") === "1"); } catch { /* nada */ }
  }, []);

  useEffect(() => {
    let vivo = true;
    Promise.all([listarClientes(), listarSectores()]).then(([l, s]) => {
      if (!vivo) return;
      setLista(l);
      setSectores(s);
      setCargando(false);
    });
    return () => { vivo = false; };
  }, []);

  // Un cliente está en un sector si alguno de sus puntos cae en él, así que
  // una empresa con plantas en dos sectores sale en los dos filtros.
  const q = busca.trim().toLowerCase();
  const visibles = lista.filter((c) => {
    const claves = (c.sectores || []).map((s) => s.clave);
    if (filtroSector === "ninguno" && claves.length) return false;
    if (filtroSector && filtroSector !== "ninguno" && !claves.includes(filtroSector)) return false;
    if (filtroEstado && c.estatus !== filtroEstado) return false;
    if (q && !`${c.empresa} ${c.id} ${c.contacto} ${c.correo}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const [alta, setAlta] = useState(false);
  const [form, setForm] = useState({ empresa: "", contacto: "", correo: "", telefono: "", plan: "Por evento" });
  // Acceso al portal por cliente: { [uuid]: { enviando, error, enviado } }.
  // Va por `uuid` (el id real) y no por `c.id` (el folio, que es lo que se ve
  // en pantalla) porque es lo que la acción del servidor necesita para
  // encontrar al cliente.
  const [accesos, setAccesos] = useState({});
  const setAcceso = (uuid, patch) =>
    setAccesos((a) => ({ ...a, [uuid]: { ...(a[uuid] || {}), ...patch } }));

  const darAcceso = async (c) => {
    // Es un correo real a un cliente real: se confirma antes de mandarlo.
    if (!window.confirm(`¿Enviar el acceso al portal a ${c.empresa} (${c.correo})?`)) return;
    setAcceso(c.uuid, { enviando: true, error: "" });
    const r = await darAccesoACliente({ clienteId: c.uuid });
    if (!r.ok) {
      setAcceso(c.uuid, { enviando: false, error: r.motivo || "No se pudo dar el acceso." });
      return;
    }
    setAcceso(c.uuid, { enviando: false, error: "", enviado: true });
    // El cliente ya tiene acceso: refleja el cambio sin volver a pedir toda
    // la lista, igual que hace /admin/solicitudes al activar una cuenta.
    setLista((l) => l.map((x) => (x.uuid === c.uuid ? { ...x, tieneAcceso: true } : x)));
  };

  const totalPorPagar = lista.reduce((a, c) => a + c.porPagar, 0);
  const activos = lista.filter((c) => c.estatus === "activo").length;
  // El cuaderno del 27-ago-2026 llego con 16 de 42 clientes sin correo,
  // telefono o contacto: se cargan igual (ver `estado-cliente.mjs`), pero
  // Morcast necesita ver cuantos le faltan por completar sin tener que
  // contarlos fila por fila.
  const pendientes = lista.filter((c) => c.estatus === "pendiente-info").length;

  const crear = async (e) => {
    e.preventDefault();
    setError("");
    const r = await crearCliente(form);
    if (!r.ok) {
      setError("No se pudo dar de alta. Vuelve a intentarlo.");
      return;
    }
    // El alta NO crea usuario ni contrasena: el acceso al portal se manda
    // aparte, por invitacion, para que el cliente escoja la suya.
    setLista((l) => [r.cliente, ...l]);
    setForm({ empresa: "", contacto: "", correo: "", telefono: "", plan: "Por evento" });
    setAlta(false);
  };

  return (
    <>
      <div className="pt-page-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: "1rem" }}>
        <div>
          <h1>Clientes</h1>
          <p>
            {lista.length} clientes · {activos} activos
            {pendientes > 0 && <> · {pendientes} pendientes por información</>}
            {" "}· Por cobrar {pesos(totalPorPagar)}
          </p>
        </div>
        <button className="pt-btn pt-btn-naranja" onClick={() => setAlta((v) => !v)}>
          {alta ? <><X /> Cancelar</> : <><Plus /> Nuevo cliente</>}
        </button>
      </div>

      {alta && (
        <div className="pt-card" style={{ marginBottom: "1.1rem" }}>
          <div className="pt-card-head"><h2>Alta de cliente</h2></div>
          <form onSubmit={crear} className="pt-grid pt-grid-2" style={{ gap: "0.8rem" }}>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label>Empresa / razón social</label>
              <input className="pt-input" required value={form.empresa} onChange={(e) => setForm({ ...form, empresa: e.target.value })} />
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label>Contacto</label>
              <input className="pt-input" required value={form.contacto} onChange={(e) => setForm({ ...form, contacto: e.target.value })} />
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label>Correo</label>
              <input className="pt-input" type="email" required value={form.correo} onChange={(e) => setForm({ ...form, correo: e.target.value })} />
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label>Teléfono</label>
              <input className="pt-input" required value={form.telefono} onChange={(e) => setForm({ ...form, telefono: e.target.value })} />
            </div>
            <div className="pt-campo" style={{ margin: 0 }}>
              <label>Plan</label>
              <select className="pt-input" value={form.plan} onChange={(e) => setForm({ ...form, plan: e.target.value })}>
                <option>Por evento</option>
                <option>Contrato mensual</option>
                <option>Contrato anual</option>
              </select>
            </div>
            <div style={{ display: "flex", alignItems: "flex-end" }}>
              <button type="submit" className="pt-btn pt-btn-verde" style={{ width: "100%", justifyContent: "center", padding: "0.7rem" }}>
                Guardar cliente
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="pt-card">
        {eliminado && (
          <p className="pt-nota-demo" role="status" style={{ marginTop: 0 }}>El cliente se eliminó definitivamente.</p>
        )}
        {error && (
          <div className="pt-login-error" role="alert" style={{ marginBottom: "0.8rem" }}>{error}</div>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap", marginBottom: "0.9rem" }}>
          <input
            className="pt-input"
            type="search"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar empresa, folio, contacto o correo"
            aria-label="Buscar cliente"
            style={{ flex: "1 1 260px", minWidth: 200 }}
          />
          <select
            className="pt-input"
            value={filtroEstado}
            onChange={(e) => setFiltroEstado(e.target.value)}
            aria-label="Filtrar por estado"
            style={{ width: "auto", minWidth: 170 }}
          >
            <option value="">Todos los estados</option>
            <option value="activo">Activos</option>
            <option value="pendiente-info">Pendientes por información</option>
            <option value="suspendido">Suspendidos</option>
            <option value="baja">Dados de baja</option>
          </select>
          <label htmlFor="filtro-sector" style={{ fontSize: "0.85rem", fontWeight: 600 }}>Sector</label>
          <select
            id="filtro-sector"
            className="pt-input"
            value={filtroSector}
            onChange={(e) => setFiltroSector(e.target.value)}
            style={{ width: "auto", minWidth: 180 }}
          >
            <option value="">Todos los sectores</option>
            {sectores.map((s) => (
              <option key={s.id} value={s.clave}>{s.nombre}</option>
            ))}
            <option value="ninguno">Sin sector</option>
          </select>
          {(filtroSector || filtroEstado || q) && (
            <span style={{ fontSize: "0.84rem", color: "var(--mc-gris)" }}>
              {visibles.length} de {lista.length} clientes
            </span>
          )}
        </div>
        <div className="pt-tabla-wrap">
          <table className="pt-tabla pt-tabla-compacta">
            <thead>
              <tr>
                <th>Cliente</th>
                <th>Contacto</th>
                <th>Plan</th>
                {/* Saldo y Por pagar median 212px juntas y HOY dicen $0.00
                    en los 43 clientes: no hay facturacion todavia y el
                    sistema esta en Hold (lib/estado-sistema.js). Se funden
                    en una sola columna y se ESCONDEN mientras dure el Hold
                    -- no es una columna que se borro, es una que reaparece
                    sola en cuanto entren los precios reales y se apague el
                    interruptor. */}
                {!enHold() && <th className="num">Saldo</th>}
                <th>Estatus</th>
                <th>Desde</th>
                <th style={{ textAlign: "center" }}>Acceso</th>
                <th>Editar · Precios</th>
              </tr>
            </thead>
            <tbody>
              {cargando && (
                <tr><td colSpan={9} className="pt-vacio">Cargando clientes…</td></tr>
              )}
              {!cargando && !visibles.length && (q || filtroEstado) && (
                <tr><td colSpan={9} className="pt-vacio">Ningún cliente coincide con la búsqueda.</td></tr>
              )}
              {visibles.map((c) => (
                <tr key={c.id}>
                  <td>
                    {/* La ficha (Entrega 1): datos, estado, puntos y usuarios. */}
                    <a href={`/admin/clientes/${c.uuid}`} style={{ display: "block", fontWeight: 700, color: "inherit" }}>{c.empresa}</a>
                    {/* Apple y Google revisan las apps con estas cuentas:
                        se ven aquí, pero no cuentan en totales (db/027). */}
                    {c.esPrueba && <span className="pt-badge prog" style={{ marginBottom: 4, display: "inline-block" }}>Cuenta de revisión</span>}
                    {c.vencidos > 0 && (
                      <span className="pt-badge mal" style={{ marginBottom: 4, display: "inline-block" }}
                        title={`${c.vencidos} pago${c.vencidos === 1 ? "" : "s"} con la fecha límite pasada`}>
                        Pago vencido
                      </span>
                    )}
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                      <span className="folio" style={{ fontSize: "0.8rem" }}>{c.id}</span>
                      {/* La(s) letra(s) del sector de sus puntos, del color
                          del sector (components/admin/SectorInsignia). */}
                      {(c.sectores || []).map((s) => (
                        <SectorInsignia key={s.clave} clave={s.clave} color={s.color} nombre={s.nombre} chica />
                      ))}
                    </span>
                  </td>
                  <td className="pt-celda-recorte">
                    {/* El correo largo era lo que ensanchaba esta columna a
                        346px. Se recorta con puntos suspensivos y el valor
                        completo se mueve al `title`. */}
                    <span className="pt-recorte" title={c.contacto}>{c.contacto}</span>
                    <span className="pt-recorte" style={{ color: "var(--mc-gris)", fontSize: "0.8rem" }} title={c.correo}>{c.correo}</span>
                  </td>
                  <td>{c.plan}</td>
                  {!enHold() && (
                    <td className="num">
                      {/* Saldo a favor y por pagar son cosas distintas (uno
                          es lo que el cliente tiene, el otro lo que debe):
                          fundir la columna no es promediarlas ni restarlas,
                          es mostrar las dos apiladas en el mismo espacio. */}
                      <div>{pesos(c.saldo)}</div>
                      {c.porPagar > 0 && (
                        <div className="pt-mov cargo" style={{ fontSize: "0.76rem" }}>
                          {pesos(c.porPagar)} por pagar
                        </div>
                      )}
                    </td>
                  )}
                  <td>
                    {(() => {
                      // `title` es la unica pista visible de QUE le falta a
                      // un pendiente: sin esto, "Pendiente" (o el texto
                      // largo) no dice si es el correo, el telefono o el
                      // contacto, y Morcast tendria que ir a buscarlo a
                      // mano.
                      const et = etiquetaEstado(c.estatus);
                      const corto = ETIQUETA_CORTA_TABLA[c.estatus] || et.texto;
                      const falta = loQueFalta(c);
                      const piezas = [];
                      // Si se acorto, el texto completo tambien va al
                      // tooltip -- si no, ya se ve entero en la insignia.
                      if (corto !== et.texto) piezas.push(et.texto);
                      if (falta.length) piezas.push(`Falta: ${falta.join(", ")}`);
                      return (
                        <span className={`pt-badge ${et.clase}`} title={piezas.join(" — ")}>
                          {corto}
                        </span>
                      );
                    })()}
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>{fechaLarga(c.desde)}</td>
                  <td style={{ textAlign: "center" }}>
                    {(() => {
                      const a = accesos[c.uuid] || {};
                      if (a.enviado || c.tieneAcceso) {
                        // Luis lo pidio explicito: el sabe que la palomita
                        // sola significa "ya tiene acceso", pero no es quien
                        // va a usar el panel a diario. Y en una tablet no
                        // hay cursor que se detenga sobre el `title`.
                        return (
                          <span className="pt-tabla-icono-estado" title="Ya tiene acceso al portal">
                            <CheckCircle /> Con acceso
                          </span>
                        );
                      }
                      // `puedeRecibirAcceso()` es la MISMA regla que usa el
                      // servidor (estado-cliente.mjs): si aquí se pintara
                      // habilitado un botón que el servidor va a rechazar,
                      // el cliente vería un error sin explicación.
                      const evaluado = puedeRecibirAcceso(c);
                      // Etiqueta corta para el boton (cabe en la columna) y
                      // `titulo` con la version larga para el `title`/
                      // `aria-label` -- el resumen no sustituye el contexto.
                      const etiqueta = evaluado.puede
                        ? (a.enviando ? "Enviando…" : "Dar acceso")
                        : MOTIVO_TEXTO[evaluado.motivo];
                      const titulo = evaluado.puede
                        ? (a.enviando ? "Enviando…" : `Dar acceso al portal a ${c.empresa}`)
                        : MOTIVO_TEXTO[evaluado.motivo];
                      return (
                        <>
                          <button
                            type="button"
                            className="pt-btn pt-tabla-acceso-btn"
                            disabled={!evaluado.puede || a.enviando}
                            title={titulo}
                            aria-label={titulo}
                            onClick={() => darAcceso(c)}
                          >
                            <Key /> {etiqueta}
                          </button>
                          {a.error && (
                            <p style={{ color: "#ef8080", fontSize: "0.78rem", margin: "0.35rem 0 0" }}>{a.error}</p>
                          )}
                        </>
                      );
                    })()}
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <span style={{ display: "block", color: "var(--mc-gris)", fontSize: "0.78rem" }}>
                      {c.requiereFactura ? "Factura: sí (+16 %)" : "Factura: no"}
                    </span>
                    <span style={{ display: "inline-flex", gap: "0.35rem", flexWrap: "wrap" }}>
                      {/* Editar (18-dic-2026): la ficha ya tenía Editar, pero solo se
                          llegaba pulsando el nombre y nadie lo notaba. */}
                      <a className="pt-btn" href={`/admin/clientes/${c.uuid}?editar=1`} aria-label={`Editar ${c.empresa}`}>
                        <PencilSimple /> Editar
                      </a>
                      <button type="button" className="pt-btn" onClick={() => setPrecioDe(c.uuid)}
                        aria-label={`Precios de ${c.empresa}`}>
                        {puedePrecios ? "Precios" : "Ver precios"}
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
              {filtroSector && !visibles.length && (
                <tr>
                  <td colSpan={enHold() ? 7 : 8} className="pt-vacio">
                    {filtroSector === "ninguno"
                      ? "Todos los clientes tienen sector."
                      : "Ningún cliente tiene puntos en ese sector. Si los sectores no tienen límites todavía, dibújalos en Rutas, sectores y puntos → Sectores."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {precioDe && (
        <CajonPreciosCliente clienteId={precioDe} puedeEditar={puedePrecios}
          onCerrar={() => { setPrecioDe(null); listarClientes().then(setLista); }} />
      )}
    </>
  );
}
