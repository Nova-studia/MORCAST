/**
 * PRUEBA DE LOS PERMISOS DE LA BASE (npm run test:db)
 *
 * Corre TODAS las migraciones de db/ en un Postgres de verdad que vive dentro
 * de Node (PGlite), con un "Supabase" mínimo simulado (auth.uid(), auth.jwt(),
 * los roles anon/authenticated/service_role), y después intenta lo que un
 * atacante intentaría con cada rol: ascenderse, leer prospectos sin sesión,
 * meterse dinero, pedir a nombre de otra empresa…
 *
 * No toca producción ni necesita internet. Se escribió el 5-oct-2026 con la
 * migración 022, y ya en la primera corrida encontró un error que en
 * producción habría tumbado el "agendar recolección" de todos los clientes
 * (recursión infinita entre políticas).
 */
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import path from "node:path";

import { fileURLToPath } from "node:url";
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const db = new PGlite();

const STUB = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage; create schema extensions;
create table auth.users (
  id uuid primary key default gen_random_uuid(), email text,
  raw_app_meta_data jsonb default '{}'::jsonb, raw_user_meta_data jsonb default '{}'::jsonb,
  created_at timestamptz default now()
);
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(auth.jwt() ->> 'role', 'anon') $$;
create table storage.buckets (id text primary key, name text, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text,
  name text, owner uuid, metadata jsonb, created_at timestamptz default now());
alter table storage.objects enable row level security;
create or replace function storage.foldername(name text) returns text[] language sql as $$
  select string_to_array(name, '/') $$;
grant usage on schema public, auth, storage to anon, authenticated, service_role;
-- Como Supabase: toda tabla nueva nace con todos los permisos para anon,
-- authenticated y service_role (el RLS es el que filtra). Así un "revoke"
-- dentro de una migración se prueba de verdad.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
grant all on all tables in schema storage to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;
`;

async function correr(nombre, sql) {
  try {
    await db.exec(sql);
  } catch (e) {
    console.error(`✖ ${nombre}: ${e.message}`);
    throw e;
  }
}

await correr("stub", STUB);
await correr("schema.sql", fs.readFileSync(path.join(WEB, "supabase/schema.sql"), "utf8"));
const migraciones = fs.readdirSync(path.join(WEB, "db")).filter((f) => /^\d{3}-.*\.sql$/.test(f)).sort();
for (const f of migraciones) {
  await correr(f, fs.readFileSync(path.join(WEB, "db", f), "utf8"));
  console.log(`✓ ${f}`);
}

// ---------------------------------------------------------------- datos
const U = {
  dueno: "00000000-0000-0000-0000-00000000000d",
  admin: "00000000-0000-0000-0000-00000000000a",
  chofer: "00000000-0000-0000-0000-00000000000c",
  cliente: "00000000-0000-0000-0000-0000000000c1",
  otro: "00000000-0000-0000-0000-0000000000c2",
};
const { rows: [cli1] } = await db.query(`insert into public.clientes (folio, empresa) values ('MOR-T-1','Uno') returning id`);
const { rows: [cli2] } = await db.query(`insert into public.clientes (folio, empresa) values ('MOR-T-2','Dos') returning id`);
const alta = async (id, correo, meta) =>
  db.query(`insert into auth.users (id, email, raw_app_meta_data) values ($1, $2, $3)`, [id, correo, meta]);
await alta(U.dueno, "d@t.mx", { rol: "dueno" });
await alta(U.admin, "a@t.mx", { rol: "admin" });
await alta(U.chofer, "c@t.mx", { rol: "operador" });
await alta(U.cliente, "cl@t.mx", { rol: "cliente", cliente_id: cli1.id });
await alta(U.otro, "o@t.mx", { rol: "cliente", cliente_id: cli2.id });
const { rows: [dom1] } = await db.query(`insert into public.domicilios (cliente_id, alias, calle) values ($1,'P1','c') returning id`, [cli1.id]);
const { rows: [dom2] } = await db.query(`insert into public.domicilios (cliente_id, alias, calle) values ($1,'P2','c') returning id`, [cli2.id]);
const { rows: [ruta] } = await db.query(`insert into public.rutas (clave, nombre, tipo, chofer_id) values ('R-T','Ruta T','manual',$1) returning id`, [U.chofer]);
const { rows: [sol] } = await db.query(
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, ruta_id, fecha_pedida, estado)
   values ('REC-T-1',$1,$2,$3,current_date,'confirmada') returning id`, [cli1.id, dom1.id, ruta.id]);
const perfiles = (await db.query(`select id, rol from public.perfiles order by rol`)).rows;
// Como en producción al correr la 029: el admin que ya existía recibe
// "Administrador completo" (los usuarios de prueba nacen después de las migraciones).
const ponerCompleto = (id) => db.query(
  `update public.perfiles set rol_id = (select id from public.roles where nombre = 'Administrador completo') where id = $1`, [id]);
await ponerCompleto(U.admin);
console.log("perfiles:", perfiles.map((p) => p.rol).join(", "));

// ---------------------------------------------------------------- pruebas
let fallas = 0;

async function como(quien, sql, params = []) {
  const claims = quien === "anon" ? { role: "anon" } : { sub: U[quien], role: "authenticated", email: `${quien}@t.mx` };
  await db.exec("reset role");
  await db.query(`select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)`,
    [claims.sub || "", JSON.stringify(claims)]);
  await db.exec(`set role ${quien === "anon" ? "anon" : "authenticated"}`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec("reset role");
    await db.query(`select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claims', '', false)`);
  }
}
async function debePasar(titulo, quien, sql, params, filas) {
  try {
    const r = await como(quien, sql, params);
    const n = r.fields?.length ? r.rows.length : r.affectedRows;
    if (filas !== undefined && n !== filas) throw new Error(`esperaba ${filas} filas, hubo ${n}`);
    console.log(`  ✓ ${titulo}`);
  } catch (e) {
    fallas++; console.log(`  ✖ ${titulo} — ${e.message}`);
  }
}
async function debeFallar(titulo, quien, sql, params = []) {
  try {
    const r = await como(quien, sql, params);
    const n = r.fields?.length ? r.rows.length : r.affectedRows;
    if (n === 0) { console.log(`  ✓ ${titulo} (0 filas)`); return; }
    fallas++; console.log(`  ✖ ${titulo} — PASÓ y no debía (${n} filas)`);
  } catch (e) {
    console.log(`  ✓ ${titulo} → ${e.message}`);
  }
}

await db.query(`insert into public.cotizaciones (nombre, telefono, correo, tipo_servicio, frecuencia, estado) values ('Pro','8680000000','p@x.mx','x','y','nueva')`).catch((e) => console.log("(cotización de prueba:", e.message, ")"));

console.log("\n1 · prospectos");
await debeFallar("anónimo NO lee cotizaciones_pendientes", "anon", `select * from public.cotizaciones_pendientes`);
await debeFallar("cliente NO lee cotizaciones_pendientes", "cliente", `select * from public.cotizaciones_pendientes`);
await debePasar("el admin SÍ las lee", "admin", `select * from public.cotizaciones_pendientes`, [], 1);

console.log("\n2 · roles");
await debeFallar("admin NO se asciende a dueño", "admin", `update public.perfiles set rol='dueno' where id=$1`, [U.admin]);
await debeFallar("admin NO da rol de admin a un chofer", "admin", `update public.perfiles set rol='admin' where id=$1`, [U.chofer]);
await debeFallar("admin NO desactiva al dueño", "admin", `update public.perfiles set activo=false where id=$1`, [U.dueno]);
await debeFallar("admin NO borra al dueño", "admin", `delete from public.perfiles where id=$1`, [U.dueno]);
await debePasar("admin SÍ corrige su propio nombre", "admin", `update public.perfiles set nombre='Ana' where id=$1`, [U.admin], 1);
await debePasar("admin SÍ desactiva a un chofer", "admin", `update public.perfiles set activo=false where id=$1`, [U.chofer], 1);
await db.query(`update public.perfiles set activo=true where id=$1`, [U.chofer]);
await debeFallar("cliente NO se cambia de empresa", "cliente", `update public.perfiles set cliente_id=$2 where id=$1`, [U.cliente, cli2.id]);
await debePasar("el dueño SÍ hace admin a alguien", "dueno", `update public.perfiles set rol='admin' where id=$1`, [U.chofer], 1);
await db.query(`update public.perfiles set rol='operador' where id=$1`, [U.chofer]);
await db.query(`update public.perfiles set nombre='Sistema' where id=$1`, [U.dueno]); // sin claims = servicio

console.log("\n3 · dinero");
await debeFallar("admin NO mete un abono ya aplicado", "admin",
  `insert into public.movimientos_saldo (cliente_id, tipo, monto, estado, concepto) values ($1,'abono',1000,'aplicada','x')`, [cli1.id]);
await debePasar("admin SÍ registra un abono por verificar", "admin",
  `insert into public.movimientos_saldo (cliente_id, tipo, monto, estado, concepto) values ($1,'abono',1000,'por-verificar','x')`, [cli1.id], 1);
await debePasar("el dueño SÍ mete uno aplicado", "dueno",
  `insert into public.movimientos_saldo (cliente_id, tipo, monto, estado, concepto) values ($1,'abono',10,'aplicada','x')`, [cli1.id], 1);
await debeFallar("admin NO aplica un depósito (update)", "admin",
  `update public.movimientos_saldo set estado='aplicada' where estado='por-verificar'`);

console.log("\n4 · el cliente pide");
await debePasar("pedido normal en su domicilio", "cliente",
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, fecha_pedida, estado) values ('REC-T-2',$1,$2,current_date+1,'solicitada')`, [cli1.id, dom1.id], 1);
await debeFallar("NO en el domicilio de otra empresa", "cliente",
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, fecha_pedida, estado) values ('REC-T-3',$1,$2,current_date+1,'solicitada')`, [cli1.id, dom2.id]);
await debeFallar("NO con chofer puesto por él", "cliente",
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, fecha_pedida, estado, chofer_id) values ('REC-T-4',$1,$2,current_date+1,'solicitada',$3)`, [cli1.id, dom1.id, U.chofer]);
await debeFallar("NO con fecha confirmada", "cliente",
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, fecha_pedida, estado, fecha_confirmada) values ('REC-T-5',$1,$2,current_date+1,'solicitada',current_date+1)`, [cli1.id, dom1.id]);

console.log("\n5 · el chofer");
await debePasar("cambia el estado de su parada", "chofer",
  `update public.solicitudes_recoleccion set estado='en-ruta' where id=$1`, [sol.id], 1);
await debeFallar("NO cambia la nota", "chofer",
  `update public.solicitudes_recoleccion set nota='hola', estado='completada' where id=$1`, [sol.id]);
await debeFallar("NO cambia el cliente", "chofer",
  `update public.solicitudes_recoleccion set cliente_id=$2 where id=$1`, [sol.id, cli2.id]);
await debePasar("el admin sí cambia la nota", "admin",
  `update public.solicitudes_recoleccion set nota='ok' where id=$1`, [sol.id], 1);

console.log("\n6 · bitácora");
const bit = (await db.query(`select accion, tabla, actor_correo, detalle from public.bitacora order by id`)).rows;
for (const b of bit) console.log(`   ${b.accion} ${b.tabla} por ${b.actor_correo} ${JSON.stringify(b.detalle).slice(0, 110)}`);
if (!bit.some((b) => b.tabla === "movimientos_saldo" && b.actor_correo === "admin@t.mx")) { fallas++; console.log("  ✖ falta el movimiento del admin"); }
if (!bit.some((b) => b.tabla === "perfiles" && b.accion === "db_update")) { fallas++; console.log("  ✖ falta el cambio de rol"); }

console.log("\n7 · freno");
await db.exec("set role service_role");
const r = [];
for (let i = 0; i < 4; i++) r.push((await db.query(`select public.pasar_freno('cotizar:1.2.3.4', 3, '10 minutes') as ok`)).rows[0].ok);
await db.exec("reset role");
console.log("   resultados:", r.join(", "));
if (r.join() !== "true,true,true,false") { fallas++; console.log("  ✖ el freno no frenó en el cuarto"); }
await debeFallar("un anónimo NO puede llamar al freno", "anon", `select public.pasar_freno('x', 3, '10 minutes')`);

console.log("\n8 · códigos del segundo paso");
await db.query(`insert into public.codigos_panel (usuario_id, huella, vence) values ($1, 'h', now() + interval '10 minutes')`, [U.admin]);
await debeFallar("el admin NO lee la tabla de códigos", "admin", `select * from public.codigos_panel`);
await debeFallar("el admin NO borra su código", "admin", `delete from public.codigos_panel`);
await debeFallar("un anónimo NO lee la tabla de códigos", "anon", `select * from public.codigos_panel`);

// ================================================================ 023
console.log("\n9 · 023: sectores y ubicación de los puntos");
const sectorA = (await db.query(`select id from public.sectores where clave='A'`)).rows[0];
await db.query(`update public.domicilios set sector_id=$1 where id=$2`, [sectorA.id, dom1.id]);
await debePasar("el cliente ve los sectores", "cliente", `select id from public.sectores`, [], 4);
await debeFallar("el cliente NO dibuja sectores", "cliente", `update public.sectores set zona='[[1,1]]'`);
await debePasar("el admin dibuja un sector", "admin", `update public.sectores set zona='[[25.8,-97.5],[25.9,-97.5],[25.9,-97.4]]' where clave='A'`, [], 1);
const { rows: [sol2] } = await db.query(
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, ruta_id, fecha_pedida, estado)
   values ('REC-T-9',$1,$2,$3,current_date,'confirmada') returning id`, [cli1.id, dom1.id, ruta.id]);
await debeFallar("el chofer NO fija una ubicación fuera de Matamoros", "chofer",
  `select public.fijar_ubicacion_punto($1, 19.4, -99.1)`, [sol2.id]);
await debePasar("el chofer fija la ubicación del punto de su parada", "chofer",
  `select public.fijar_ubicacion_punto($1, 25.87, -97.50) as ok`, [sol2.id], 1);
const ub = (await db.query(`select lat, ubicacion_origen from public.domicilios where id=$1`, [dom1.id])).rows[0];
if (ub.lat !== 25.87 || ub.ubicacion_origen !== "chofer") { fallas++; console.log("  ✖ la ubicación no quedó guardada", ub); }
const sec = (await db.query(`select s.clave from public.domicilios d left join public.sectores s on s.id = d.sector_id where d.id=$1`, [dom1.id])).rows[0];
if (sec.clave !== "A") { fallas++; console.log("  ✖ el sector no se calculó al guardar la ubicación del chofer", sec); }
else console.log("  ✓ y la base le calcula su sector (A) al momento");
const fuera = (await db.query(`select public.sector_de_punto(25.70, -97.30) as s`)).rows[0];
if (fuera.s !== null) { fallas++; console.log("  ✖ un punto fuera de todo sector recibió sector"); }
else console.log("  ✓ un punto fuera de los sectores queda sin sector");
await db.query(`update public.domicilios set lat=25.88, lng=-97.51, ubicacion_origen='panel' where id=$1`, [dom1.id]);
await debePasar("pero NO pisa la que puso el panel", "chofer", `select public.fijar_ubicacion_punto($1, 25.86, -97.49) as ok`, [sol2.id], 1);
const ub2 = (await db.query(`select lat from public.domicilios where id=$1`, [dom1.id])).rows[0];
if (ub2.lat !== 25.88) { fallas++; console.log("  ✖ el chofer pisó la ubicación del panel", ub2); }
const { rows: [sol3] } = await db.query(
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, fecha_pedida, estado)
   values ('REC-T-10',$1,$2,current_date,'confirmada') returning id`, [cli2.id, dom2.id]);
await debeFallar("el chofer NO toca el punto de una parada ajena", "chofer",
  `select public.fijar_ubicacion_punto($1, 25.87, -97.50)`, [sol3.id]);

console.log("\n10 · 023: unidades y contenedores");
await debePasar("el admin da de alta una unidad", "admin",
  `insert into public.unidades (numero_economico, placas, tipo) values ('U-01','TAM-001','compactador')`, [], 1);
await debePasar("el chofer ve las unidades", "chofer", `select id from public.unidades`, [], 1);
await debeFallar("el cliente NO ve las unidades", "cliente", `select id from public.unidades`);
await debeFallar("el chofer NO da de alta unidades", "chofer",
  `insert into public.unidades (numero_economico) values ('U-99')`);
await db.query(`insert into public.contenedores (codigo, medida, domicilio_id) values ('MOR-C-0001','3 m³',$1), ('MOR-C-0002','3 m³',$2)`, [dom1.id, dom2.id]);
await debePasar("el chofer ve el contenedor del punto que visita", "chofer", `select codigo from public.contenedores`, [], 1);
await debePasar("el cliente ve SOLO su contenedor", "cliente", `select codigo from public.contenedores`, [], 1);
await debeFallar("el chofer NO cambia un contenedor", "chofer", `update public.contenedores set estado='baja'`);

console.log("\n11 · 023: \"No procedió\" y tipo de residuo");
await debeFallar("NO se marca \"No procedió\" sin motivo", "chofer",
  `update public.solicitudes_recoleccion set estado='no-procedio' where id=$1`, [sol2.id]);
await debeFallar("con el motivo tampoco puede cambiar la nota", "chofer",
  `update public.solicitudes_recoleccion set estado='no-procedio', motivo_no_procedio='otro residuo', nota='x' where id=$1`, [sol2.id]);
await debePasar("el chofer marca \"No procedió\" con su motivo", "chofer",
  `update public.solicitudes_recoleccion set estado='no-procedio', motivo_no_procedio='El residuo no es el que se agendó', detalle_no_procedio='Era cascajo' where id=$1`, [sol2.id], 1);
await debePasar("el cliente pide con tipo de residuo", "cliente",
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, fecha_pedida, estado, tipo_residuo) values ('REC-T-11',$1,$2,current_date+1,'solicitada','Residuos de Manejo Especial')`, [cli1.id, dom1.id], 1);

console.log("\n12 · 023: incidentes");
await debePasar("el chofer reporta un retraso", "chofer",
  `insert into public.incidentes (tipo, retraso_min, operador_id) values ('retraso', 30, $1)`, [U.chofer], 1);
await debeFallar("NO lo reporta a nombre de otro", "chofer",
  `insert into public.incidentes (tipo, operador_id) values ('accidente', $1)`, [U.admin]);
await debeFallar("NO lo mete ya atendido", "chofer",
  `insert into public.incidentes (tipo, operador_id, estado) values ('otro', $1, 'atendido')`, [U.chofer]);
await debeFallar("NO lo amarra a una parada ajena", "chofer",
  `insert into public.incidentes (tipo, operador_id, solicitud_id) values ('otro', $1, $2)`, [U.chofer, sol3.id]);
await debeFallar("el cliente NO ve incidentes", "cliente", `select id from public.incidentes`);
await debePasar("el admin los ve y los atiende", "admin",
  `update public.incidentes set estado='atendido', atendido_por=$1, atendido_en=now()`, [U.admin], 1);

console.log("\n13 · 023: peso real");
const { rows: [rec] } = await db.query(
  `insert into public.recolecciones (solicitud_id, operador_id, peso_kg) values ($1,$2,500) returning id`, [sol.id, U.chofer]);
await debePasar("el chofer corrige su peso estimado", "chofer",
  `update public.recolecciones set peso_kg=520 where id=$1`, [rec.id], 1);
await debeFallar("el chofer NO pone el peso real", "chofer",
  `update public.recolecciones set peso_real_kg=480 where id=$1`, [rec.id]);
await debePasar("el admin registra un viaje al relleno", "admin",
  `insert into public.viajes_relleno (peso_real_kg, folio_ticket) values (8250, 'T-123')`, [], 1);
const viaje = (await db.query(`select id from public.viajes_relleno limit 1`)).rows[0];
await debePasar("y amarra la recolección a ese viaje con su peso real", "admin",
  `update public.recolecciones set viaje_id=$2, peso_real_kg=480, peso_real_por=$3, peso_real_en=now() where id=$1`, [rec.id, viaje.id, U.admin], 1);
await debeFallar("el chofer NO ve los viajes", "chofer", `select id from public.viajes_relleno`);

console.log("\n14 · 023: avisos a clientes");
await db.query(`insert into public.suscripciones (cliente_id, domicilio_id, ruta_id) values ($1,$2,$3)`, [cli1.id, dom1.id, ruta.id]);
await debePasar("el admin manda avisos", "admin",
  `insert into public.avisos (titulo, mensaje, alcance) values ('Día festivo','No hay ruta','todos')`, [], 1);
await db.query(`insert into public.avisos (titulo, mensaje, alcance, ruta_id) values ('Retraso','Ruta T va tarde','ruta',$1)`, [ruta.id]);
await db.query(`insert into public.avisos (titulo, mensaje, alcance, sector_id) values ('Sector A','Cambio de horario','sector',$1)`, [sectorA.id]);
await db.query(`insert into public.avisos (titulo, mensaje, alcance, cliente_id) values ('Solo Dos','Para la otra empresa','cliente',$1)`, [cli2.id]);
await debePasar("el cliente ve: todos + su ruta + su sector (3), NO el de otra empresa", "cliente", `select titulo from public.avisos`, [], 3);
await debePasar("la otra empresa ve: todos + el suyo (2)", "otro", `select titulo from public.avisos`, [], 2);
await debeFallar("un aviso 'sector' sin sector no entra", "admin",
  `insert into public.avisos (titulo, mensaje, alcance) values ('x','y','sector')`);
await debeFallar("el cliente NO manda avisos", "cliente",
  `insert into public.avisos (titulo, mensaje, alcance) values ('x','y','todos')`);

console.log("\n15 · 023: precio del servicio");
await debePasar("el admin pone el precio de un servicio", "admin",
  `update public.suscripciones set precio=904.80, modalidad='por-recoleccion', incluye_iva=true`, [], 1);
await debeFallar("una modalidad inventada no entra", "admin", `update public.suscripciones set modalidad='quincenal'`);

console.log("\n16 · 024: ajustes de la revisión");
const { rows: [sol4] } = await db.query(
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, ruta_id, fecha_pedida, estado)
   values ('REC-T-12',$1,$2,$3,current_date,'confirmada') returning id`, [cli2.id, dom2.id, ruta.id]);
await debePasar("el chofer marca \"No procedió\" en la parada de la otra empresa", "chofer",
  `update public.solicitudes_recoleccion set estado='no-procedio', motivo_no_procedio='Cerrado o sin acceso' where id=$1`, [sol4.id], 1);
await debePasar("y SIGUE viendo a qué empresa era", "chofer", `select empresa from public.clientes where id=$1`, [cli2.id], 1);
await debePasar("y su domicilio", "chofer", `select alias from public.domicilios where id=$1`, [dom2.id], 1);
await db.query(`update public.suscripciones set estado='pausada' where cliente_id=$1`, [cli1.id]);
await debePasar("con su suscripción pausada, el cliente sigue viendo su ruta", "cliente", `select id from public.rutas`, [], 1);
await debePasar("pero ya no los avisos de esa ruta (todos + sector = 2)", "cliente", `select titulo from public.avisos`, [], 2);
await db.query(`update public.suscripciones set estado='activa' where cliente_id=$1`, [cli1.id]);

console.log("\n17 · 025: alta con firma electrónica");
// El servidor (llave de servicio = sin sesión) guarda un alta firmada con su evidencia.
const H = (c) => c.repeat(64);
const { rows: [altaF] } = await db.query(
  `insert into public.solicitudes_alta
     (folio, empresa, contacto, telefono, correo, servicios_por_mes,
      firmado_en, firmante_nombre, terminos_version, contenido_firmado, contenido_huella,
      pdf_ruta, pdf_huella, confirmacion_huella, confirmacion_vence)
   values ('ALTA-T-1','Golfo','Ana','8680000000','ana@golfo.mx', 4,
      now(), 'Ana Pérez', '2026-10-v1-borrador', '{"folio":"ALTA-T-1"}', $1,
      'x/solicitud.pdf', $2, $3, now() + interval '7 days') returning id`, [H("a"), H("b"), H("c")]);
await debeFallar("un anónimo NO lee las altas", "anon", `select id from public.solicitudes_alta`);
await debeFallar("un cliente NO lee las altas", "cliente", `select id from public.solicitudes_alta`);
await debeFallar("un chofer NO lee las altas", "chofer", `select id from public.solicitudes_alta`);
await debePasar("el admin SÍ las lee", "admin", `select id from public.solicitudes_alta where id=$1`, [altaF.id], 1);
await debeFallar("un anónimo NO mete altas directo a la tabla", "anon",
  `insert into public.solicitudes_alta (folio, empresa, contacto, telefono, correo) values ('ALTA-X','x','x','x','x@x.mx')`);
await debePasar("el admin cambia el estado y las notas", "admin",
  `update public.solicitudes_alta set estado='contactada', notas='llamar el lunes' where id=$1`, [altaF.id], 1);
await debeFallar("el admin NO marca el correo como confirmado", "admin",
  `update public.solicitudes_alta set correo_confirmado=true, correo_confirmado_en=now(), correo_confirmado_por='enlace', confirmacion_huella=null where id=$1`, [altaF.id]);
await debeFallar("el admin NO cambia la huella de lo firmado", "admin",
  `update public.solicitudes_alta set contenido_huella=$2 where id=$1`, [altaF.id, H("d")]);
await debeFallar("el admin NO cambia los datos firmados (la empresa)", "admin",
  `update public.solicitudes_alta set empresa='Otra' where id=$1`, [altaF.id]);
await debeFallar("el admin NO cambia quién firmó", "admin",
  `update public.solicitudes_alta set firmante_nombre='Otro' where id=$1`, [altaF.id]);
await debeFallar("el admin NO borra un alta firmada", "admin", `delete from public.solicitudes_alta where id=$1`, [altaF.id]);
// La confirmación la hace el servidor: borra la huella del token (un solo uso).
try {
  await db.query(`update public.solicitudes_alta set correo_confirmado=true, correo_confirmado_en=now(),
    correo_confirmado_por='enlace', confirmacion_huella=null, confirmacion_vence=null where id=$1`, [altaF.id]);
  console.log("  ✓ el servidor confirma el correo");
} catch (e) { fallas++; console.log("  ✖ el servidor no pudo confirmar el correo —", e.message); }
const sinCandado = async (titulo, sql, params) => {
  try { await db.query(sql, params); fallas++; console.log(`  ✖ ${titulo} — PASÓ y no debía`); }
  catch (e) { console.log(`  ✓ ${titulo} → ${e.message}`); }
};
await sinCandado("NI el servidor guarda un token en claro (no tiene forma de huella)",
  `insert into public.solicitudes_alta (folio, empresa, contacto, telefono, correo, confirmacion_huella, confirmacion_vence)
   values ('ALTA-T-3','x','x','x','x@x.mx','AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE', now())`);
await sinCandado("un correo confirmado no conserva un token vivo",
  `update public.solicitudes_alta set confirmacion_huella=$2 where id=$1`, [altaF.id, H("e")]);
await sinCandado("una firma sin huella no entra",
  `insert into public.solicitudes_alta (folio, empresa, contacto, telefono, correo, firmado_en, firmante_nombre, terminos_version)
   values ('ALTA-T-2','x','x','x','x@x.mx', now(), 'X Y', 'v1')`);
await sinCandado("un modo de confirmación inventado no entra",
  `update public.solicitudes_alta set correo_confirmado_por='whatsapp' where id=$1`, [altaF.id]);

const cubeta = (await db.query(`select public, file_size_limit from storage.buckets where id='altas'`)).rows[0];
if (!cubeta || cubeta.public !== false) { fallas++; console.log("  ✖ la cubeta altas no existe o es pública", cubeta); }
else console.log(`  ✓ la cubeta altas es privada (tope ${cubeta.file_size_limit} bytes)`);
await db.exec("set role service_role");
await db.query(`insert into storage.objects (bucket_id, name) values ('altas', $1)`, [`${altaF.id}/firma.png`]);
await db.exec("reset role");
console.log("  ✓ el servidor (service_role) sube la firma");
await debeFallar("el admin con sesión TAMPOCO lee la cubeta (los enlaces los firma el servidor tras el segundo paso)", "admin",
  `select name from storage.objects where bucket_id='altas'`);
await debeFallar("ni el dueño con sesión", "dueno", `select name from storage.objects where bucket_id='altas'`);
const enCubeta = (await db.query(`select count(*)::int as n from storage.objects where bucket_id='altas'`)).rows[0].n;
if (enCubeta !== 1) { fallas++; console.log("  ✖ la firma no quedó en la cubeta", enCubeta); }
else console.log("  ✓ y la firma sí está ahí (la ve sólo la llave de servicio)");
await debeFallar("un cliente NO ve archivos de altas", "cliente", `select name from storage.objects where bucket_id='altas'`);
await debeFallar("un chofer NO ve archivos de altas", "chofer", `select name from storage.objects where bucket_id='altas'`);
await debeFallar("un anónimo NO ve archivos de altas", "anon", `select name from storage.objects where bucket_id='altas'`);
await debeFallar("un anónimo NO sube a altas", "anon",
  `insert into storage.objects (bucket_id, name) values ('altas', $1)`, [`${altaF.id}/otra.png`]);
await debeFallar("el admin NO sube ni reemplaza archivos de altas", "admin",
  `insert into storage.objects (bucket_id, name) values ('altas', $1)`, [`${altaF.id}/firma2.png`]);
await debeFallar("el admin NO cambia un archivo de altas", "admin",
  `update storage.objects set name='x/firma.png' where bucket_id='altas'`);
await debeFallar("el admin NO borra la firma", "admin", `delete from storage.objects where bucket_id='altas'`);

// ================================================================ 026
console.log("\n18 · 026: tokens de notificaciones");
const TK = (s) => `ExponentPushToken[${s}]`;
await debePasar("el cliente registra su teléfono por la función", "cliente",
  `select public.registrar_push_token($1, 'ios') as ok`, [TK("tel-compartido")], 1);
await debePasar("y el upsert directo de la app también sirve con un token nuevo", "cliente",
  `insert into public.push_tokens (token, plataforma) values ($1, 'android')
   on conflict (token) do update set plataforma = excluded.plataforma, actualizado = now()`, [TK("tel-del-cliente")], 1);
await debePasar("y repetirlo (mismo token, suyo) no falla", "cliente",
  `insert into public.push_tokens (token, plataforma) values ($1, 'android')
   on conflict (token) do update set plataforma = excluded.plataforma, actualizado = now()`, [TK("tel-del-cliente")], 1);
await debePasar("el cliente ve sus 2 tokens", "cliente", `select token from public.push_tokens`, [], 2);
await debeFallar("la otra empresa NO se queda el token por upsert directo (RLS)", "otro",
  `insert into public.push_tokens (token, plataforma) values ($1, 'ios')
   on conflict (token) do update set usuario_id = auth.uid()`, [TK("tel-compartido")]);
await debePasar("pero SÍ por la función (teléfono compartido: entra otra persona)", "otro",
  `select public.registrar_push_token($1, 'ios') as ok`, [TK("tel-compartido")], 1);
const dueTk = (await db.query(`select usuario_id from public.push_tokens where token=$1`, [TK("tel-compartido")])).rows[0];
if (dueTk?.usuario_id !== U.otro) { fallas++; console.log("  ✖ el token no cambió de dueño", dueTk); }
else console.log("  ✓ y el token ya es de quien entró al final");
await debePasar("el cliente anterior ya no lo ve (le queda 1)", "cliente", `select token from public.push_tokens`, [], 1);
await debeFallar("nadie mete un token a nombre de otro", "cliente",
  `insert into public.push_tokens (usuario_id, token, plataforma) values ($1, $2, 'ios')`, [U.otro, TK("ajeno")]);
await debeFallar("nadie se pasa un token ajeno cambiando el dueño", "cliente",
  `update public.push_tokens set usuario_id=$1`, [U.otro]);
await debeFallar("un token con otro formato no entra", "cliente",
  `select public.registrar_push_token('<script>alert(1)</script>', 'ios')`);
await debeFallar("una plataforma inventada no entra", "cliente",
  `select public.registrar_push_token($1, 'windows')`, [TK("x")]);
await debeFallar("un anónimo NO registra tokens", "anon", `select public.registrar_push_token($1, 'ios')`, [TK("anon")]);
await debeFallar("un anónimo NO lee tokens", "anon", `select token from public.push_tokens`);
await debeFallar("el admin con sesión NO lee los tokens de los clientes", "admin", `select token from public.push_tokens`);
const borroAjeno = (await como("cliente", `select public.borrar_push_token($1) as ok`, [TK("tel-compartido")])).rows[0].ok;
const sigue = (await db.query(`select count(*)::int as n from public.push_tokens where token=$1`, [TK("tel-compartido")])).rows[0].n;
if (borroAjeno !== false || sigue !== 1) { fallas++; console.log("  ✖ borrar_push_token borró un token ajeno", borroAjeno, sigue); }
else console.log("  ✓ borrar_push_token NO borra el token de otro");
await debePasar("al cerrar sesión borra el suyo", "otro", `select public.borrar_push_token($1) as ok`, [TK("tel-compartido")], 1);
const quedan = (await db.query(`select count(*)::int as n from public.push_tokens where token=$1`, [TK("tel-compartido")])).rows[0].n;
if (quedan !== 0) { fallas++; console.log("  ✖ el token no se borró al cerrar sesión"); }
else console.log("  ✓ y ya no está");
await db.exec("set role service_role");
const tkServ = (await db.query(`select count(*)::int as n from public.push_tokens`)).rows[0].n;
await db.exec("reset role");
if (tkServ < 1) { fallas++; console.log("  ✖ el servidor no ve los tokens"); }
else console.log(`  ✓ el servidor (service_role) ve todos los tokens (${tkServ})`);

console.log("\n19 · 026: \"Enterado\" en los avisos");
const idAviso = async (titulo) => (await db.query(`select id from public.avisos where titulo=$1`, [titulo])).rows[0].id;
const avTodos = await idAviso("Día festivo");
const avDos = await idAviso("Solo Dos");
await debePasar("el cliente marca \"Enterado\" en un aviso que ve", "cliente",
  `insert into public.avisos_lecturas (aviso_id, leido) values ($1, '2000-01-01')`, [avTodos], 1);
const lect = (await db.query(`select cliente_id, leido from public.avisos_lecturas where aviso_id=$1 and usuario_id=$2`, [avTodos, U.cliente])).rows[0];
if (lect?.cliente_id !== cli1.id) { fallas++; console.log("  ✖ la lectura no quedó con su empresa", lect); }
else console.log("  ✓ y queda a nombre de su empresa sin que la app la mande");
if (new Date(lect.leido).getFullYear() < 2026) { fallas++; console.log("  ✖ la app pudo poner la hora de lectura", lect.leido); }
else console.log("  ✓ la hora la pone la base, no el teléfono");
await debeFallar("dos veces el mismo aviso no entra (la app ignora el duplicado)", "cliente",
  `insert into public.avisos_lecturas (aviso_id) values ($1)`, [avTodos]);
await debePasar("…o, con upsert({ignoreDuplicates:true}), pasa sin error y sin duplicar", "cliente",
  `insert into public.avisos_lecturas (aviso_id) values ($1) on conflict do nothing`, [avTodos], 0);
await debeFallar("NO marca leído un aviso de otra empresa", "cliente",
  `insert into public.avisos_lecturas (aviso_id) values ($1)`, [avDos]);
await debeFallar("NO a nombre de otra empresa", "cliente",
  `insert into public.avisos_lecturas (aviso_id, cliente_id) values ($1, $2)`, [await idAviso("Retraso"), cli2.id]);
await debeFallar("NO a nombre de otro usuario", "cliente",
  `insert into public.avisos_lecturas (aviso_id, usuario_id) values ($1, $2)`, [await idAviso("Retraso"), U.otro]);
await debeFallar("el chofer NO anota lecturas", "chofer", `insert into public.avisos_lecturas (aviso_id) values ($1)`, [avTodos]);
await debeFallar("el admin NO anota lecturas", "admin", `insert into public.avisos_lecturas (aviso_id) values ($1)`, [avTodos]);
await debeFallar("un anónimo NO anota lecturas", "anon", `insert into public.avisos_lecturas (aviso_id) values ($1)`, [avTodos]);
await debePasar("la otra empresa marca el suyo", "otro", `insert into public.avisos_lecturas (aviso_id) values ($1)`, [avDos], 1);
await debePasar("y el general", "otro", `insert into public.avisos_lecturas (aviso_id) values ($1)`, [avTodos], 1);
await debePasar("cada cliente lee SOLO sus lecturas", "cliente", `select aviso_id from public.avisos_lecturas`, [], 1);
await debePasar("el personal lee todas", "admin", `select aviso_id from public.avisos_lecturas`, [], 3);
await debePasar("y las cuenta por aviso", "admin",
  `select aviso_id, count(*)::int as n from public.avisos_lecturas where aviso_id=$1 group by aviso_id`, [avTodos], 1);
await debeFallar("el chofer NO las lee", "chofer", `select aviso_id from public.avisos_lecturas`);
await debeFallar("un anónimo NO las lee", "anon", `select aviso_id from public.avisos_lecturas`);
await debeFallar("el cliente NO cambia la hora después", "cliente", `update public.avisos_lecturas set leido = now() - interval '9 days'`);
await debeFallar("el cliente NO borra su lectura", "cliente", `delete from public.avisos_lecturas`);
await debePasar("el admin guarda cuántas notificaciones salieron", "admin",
  `update public.avisos set notificaciones_enviadas=2, usuarios_destino=3 where id=$1`, [avTodos], 1);

console.log("\n20 · 026: un aviso por incidente");
await debeFallar("el chofer NO mete un incidente ya \"avisado\"", "chofer",
  `insert into public.incidentes (tipo, operador_id, avisado_en) values ('otro', $1, now())`, [U.chofer]);
await debePasar("sin eso, sigue reportando normal", "chofer",
  `insert into public.incidentes (tipo, operador_id) values ('otro', $1)`, [U.chofer], 1);
await debeFallar("y NO lo marca como avisado después", "chofer", `update public.incidentes set avisado_en = now()`);

console.log("\n21 · 027: precios");
// El admin de prueba NO tiene el permiso; se crea otro que sí.
const U_PREC = "00000000-0000-0000-0000-0000000000a2";
await alta(U_PREC, "ap@t.mx", { rol: "admin" });
await db.query(`update public.perfiles set permisos = '{precios}' where id = $1`, [U_PREC]);
U.adminPrecios = U_PREC;
await ponerCompleto(U_PREC);
const { rows: [con] } = await db.query(
  `insert into public.conceptos (clave, nombre, unidad, modalidad, orden)
   values ('cont-3m3','Contenedor 3 m³','por recolección','por-recoleccion',1) returning id`);
const { rows: [con2] } = await db.query(
  `insert into public.conceptos (clave, nombre, unidad, modalidad, orden)
   values ('renta','Renta mensual','mensual','mensual',2) returning id`);

await debePasar("el dueño pone precio de lista", "dueno",
  `insert into public.precios (concepto_id, precio, creado_por) values ($1, 1000, $2)`, [con.id, U.dueno], 1);
await debeFallar("un admin SIN permiso NO pone precios", "admin",
  `insert into public.precios (concepto_id, precio, creado_por) values ($1, 900, $2)`, [con.id, U.admin]);
await debePasar("un admin CON permiso sí", "adminPrecios",
  `insert into public.precios (concepto_id, cliente_id, precio, creado_por) values ($1, $2, 800, $3)`,
  [con.id, cli1.id, U.adminPrecios], 1);
await debeFallar("NO se firma a nombre de otro", "adminPrecios",
  `insert into public.precios (concepto_id, precio, creado_por) values ($1, 950, $2)`, [con.id, U.dueno]);
await debeFallar("NO se ponen precios con fecha pasada", "dueno",
  `insert into public.precios (concepto_id, precio, creado_por, vale_desde) values ($1, 1, $2, now() - interval '2 days')`,
  [con.id, U.dueno]);
await debeFallar("NADIE edita un precio (ni el dueño)", "dueno", `update public.precios set precio = 1`);
await debeFallar("NADIE borra un precio (ni el dueño)", "dueno", `delete from public.precios`);
await debeFallar("el cliente NO pone precios", "cliente",
  `insert into public.precios (concepto_id, precio, creado_por) values ($1, 1, $2)`, [con.id, U.cliente]);
await debePasar("el cliente ve la lista y SU especial (2 renglones)", "cliente",
  `select * from public.precios`, [], 2);
await debePasar("la otra empresa NO ve el especial ajeno (1 renglón)", "otro",
  `select * from public.precios`, [], 1);
await debeFallar("el chofer NO ve precios", "chofer", `select * from public.precios`);

const precioDe = async (cliente, concepto) =>
  (await db.query(`select public.precio_de($1, $2) as p`, [cliente, concepto])).rows[0].p;
const igual = (titulo, real, esperado) => {
  if (String(real) === String(esperado)) console.log(`  ✓ ${titulo}`);
  else { fallas++; console.log(`  ✖ ${titulo} — esperaba ${esperado}, salió ${real}`); }
};
igual("precio_de: cliente con especial → 800", await precioDe(cli1.id, con.id), "800.00");
igual("precio_de: cliente sin especial → lista 1000", await precioDe(cli2.id, con.id), "1000.00");
igual("precio_de: concepto sin precio → null", await precioDe(cli1.id, con2.id), "null");
await db.query(`insert into public.precios (concepto_id, cliente_id, quitado, creado_por) values ($1, $2, true, $3)`,
  [con.id, cli1.id, U.dueno]);
igual("precio_de: especial quitado → vuelve a lista 1000", await precioDe(cli1.id, con.id), "1000.00");
await db.query(`insert into public.precios (concepto_id, precio, creado_por, vale_desde) values ($1, 1200, $2, now() + interval '1 day')`,
  [con.id, U.dueno]);
igual("precio_de: un cambio futuro NO cuenta hoy", await precioDe(cli2.id, con.id), "1000.00");
igual("precio_de: …y sí cuenta en su fecha",
  (await db.query(`select public.precio_de($1, $2, now() + interval '2 days') as p`, [cli2.id, con.id])).rows[0].p, "1200.00");

// Las funciones son security definer: sin candado, un cliente vería el precio ajeno.
await db.query(`insert into public.precios (concepto_id, cliente_id, precio, creado_por) values ($1, $2, 500, $3)`,
  [con.id, cli2.id, U.dueno]);
const comoCliente = async (sql, params) => (await como("cliente", sql, params)).rows[0];
igual("el cliente NO ve el precio especial de otra empresa (le sale el de lista)",
  (await comoCliente(`select public.precio_de($1, $2) as p`, [cli2.id, con.id])).p, "1000.00");
igual("…pero sí el suyo", (await comoCliente(`select public.precio_de($1, $2) as p`, [cli1.id, con.id])).p, "1000.00");
igual("el cliente NO sabe si otra empresa factura",
  (await comoCliente(`select public.iva_de_cliente($1) as i`, [cli2.id])).i, "null");
// Revisión final (7-oct): las funciones no se abren a anónimos ni a quien no es cliente.
await debeFallar("un anónimo NO consulta precio_de", "anon",
  `select public.precio_de($1, $2) as p`, [cli2.id, con.id]);
await debeFallar("un anónimo NO consulta iva_de_cliente", "anon",
  `select public.iva_de_cliente($1) as i`, [cli1.id]);
igual("el chofer NO sabe si una empresa factura",
  (await como("chofer", `select public.iva_de_cliente($1) as i`, [cli1.id])).rows[0].i, "null");
igual("el chofer NO ve el precio especial de una empresa (le sale el de lista)",
  (await como("chofer", `select public.precio_de($1, $2) as p`, [cli2.id, con.id])).rows[0].p, "1000.00");
await debeFallar("un admin SIN permiso NO crea un cliente marcado de prueba", "admin",
  `insert into public.clientes (folio, empresa, es_prueba) values ('MOR-T-9','Nueve', true)`);
await debeFallar("un admin SIN permiso NO crea un cliente con factura", "admin",
  `insert into public.clientes (folio, empresa, requiere_factura) values ('MOR-T-8','Ocho', true)`);
await debePasar("un admin SIN permiso sí crea un cliente normal", "admin",
  `insert into public.clientes (folio, empresa) values ('MOR-T-7','Siete')`, [], 1);
// Borrar un cliente (o la cuenta de quien capturó precios) no debe trabarse
// por el candado de "los precios no se tocan": el FK hace su trabajo.
const { rows: [cli3] } = await db.query(`insert into public.clientes (folio, empresa) values ('MOR-T-3','Tres') returning id`);
await db.query(`insert into public.precios (concepto_id, cliente_id, precio, creado_por) values ($1, $2, 700, $3)`,
  [con.id, cli3.id, U.adminPrecios]);
// Desde la 028 ya no hay cascada: el servidor borra primero sus precios.
try {
  await db.query(`delete from public.precios where cliente_id = $1`, [cli3.id]);
  await db.query(`delete from public.clientes where id = $1`, [cli3.id]);
  console.log("  ✓ se puede borrar un cliente con precio especial (el servidor borra antes sus precios)");
} catch (e) { fallas++; console.log("  ✖ borrar un cliente con precio especial falló —", e.message); }
await debeFallar("un admin NO se da permisos a sí mismo", "admin",
  `update public.perfiles set permisos = '{precios}' where id = $1`, [U.admin]);
await debeFallar("el admin con permiso NO se lo da a otro", "adminPrecios",
  `update public.perfiles set permisos = '{precios}' where id = $1`, [U.admin]);
await debePasar("el dueño SÍ da el permiso", "dueno",
  `update public.perfiles set permisos = '{precios}' where id = $1`, [U.admin], 1);
await debeFallar("permiso inventado NO entra", "dueno",
  `update public.perfiles set permisos = '{todo}' where id = $1`, [U.admin]);
await db.query(`update public.perfiles set permisos = '{}' where id = $1`, [U.admin]);

await debeFallar("un admin SIN permiso NO cambia requiere_factura", "admin",
  `update public.clientes set requiere_factura = true where id = $1`, [cli1.id]);
await debePasar("un admin CON permiso sí", "adminPrecios",
  `update public.clientes set requiere_factura = true where id = $1`, [cli1.id], 1);
igual("iva_de_cliente con factura → 0.16",
  (await db.query(`select public.iva_de_cliente($1) as i`, [cli1.id])).rows[0].i, "0.16");
igual("iva_de_cliente sin factura → 0",
  (await db.query(`select public.iva_de_cliente($1) as i`, [cli2.id])).rows[0].i, "0");
await debeFallar("NADIE marca es_prueba desde la sesión (ni el dueño)", "dueno",
  `update public.clientes set es_prueba = true where id = $1`, [cli2.id]);
const b = (await db.query(`select count(*)::int n from public.bitacora where tabla in ('precios','clientes')`)).rows[0].n;
if (b > 0) console.log("  ✓ los cambios de precios y factura quedan en la bitácora");
else { fallas++; console.log("  ✖ la bitácora no anotó precios/factura"); }

console.log("\n22 · 028: estados del cliente y borrado");
const ponerEstado = (id, est) => db.query(`update public.clientes set estado = $2 where id = $1`, [id, est]);
const pedir = (fecha = "current_date") =>
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, fecha_pedida, estado)
   values ('REC-T-' || floor(random()*1e9)::text, $1, $2, ${fecha}, 'solicitada')`;
const abono = `insert into public.movimientos_saldo (cliente_id, tipo, concepto, monto, estado)
   values ($1, 'abono', 'Depósito', 100, 'por-verificar')`;

await ponerEstado(cli1.id, "suspendido");
await debeFallar("suspendido: NO agenda", "cliente", pedir(), [cli1.id, dom1.id]);
await debePasar("suspendido: SÍ reporta un depósito (falta de pago)", "cliente", abono, [cli1.id], 1);
await ponerEstado(cli1.id, "baja");
await debeFallar("baja: NO agenda", "cliente", pedir(), [cli1.id, dom1.id]);
await debeFallar("baja: NO reporta depósitos", "cliente", abono, [cli1.id]);
await ponerEstado(cli1.id, "pendiente-info");
await debePasar("pendiente-info: sí agenda (opera normal)", "cliente", pedir(), [cli1.id, dom1.id], 1);
await ponerEstado(cli1.id, "activo");
await debePasar("activo: agenda", "cliente", pedir(), [cli1.id, dom1.id], 1);

const { rows: [cliLimpio] } = await db.query(`insert into public.clientes (folio, empresa) values ('MOR-T-L','Limpio') returning id`);
await debeFallar("un admin NO borra clientes (aunque no tengan dinero)", "admin", `delete from public.clientes where id = $1`, [cliLimpio.id]);
await db.query(`delete from public.clientes where id = $1`, [cliLimpio.id]);
const { rows: [cliB] } = await db.query(`insert into public.clientes (folio, empresa) values ('MOR-T-B','Borrable') returning id`);
await db.query(abono, [cliB.id]);
try {
  await db.query(`delete from public.clientes where id = $1`, [cliB.id]);
  fallas++; console.log("  ✖ con movimientos, el borrado en cascada NO debía pasar (restrict)");
} catch (e) { console.log(`  ✓ con movimientos no se borra en cascada → ${e.message.slice(0, 70)}`); }
await db.query(`delete from public.movimientos_saldo where cliente_id = $1`, [cliB.id]);
await debePasar("el dueño SÍ borra (ya sin dinero colgando)", "dueno", `delete from public.clientes where id = $1`, [cliB.id], 1);

const { rows: [cliC] } = await db.query(`insert into public.clientes (folio, empresa) values ('MOR-T-C','Borrable 2') returning id`);
await db.query(`update public.perfiles set permisos = '{eliminar_clientes}' where id = $1`, [U.adminPrecios]);
await debePasar("un admin CON permiso eliminar_clientes sí borra", "adminPrecios", `delete from public.clientes where id = $1`, [cliC.id], 1);
await db.query(`update public.perfiles set permisos = '{precios}' where id = $1`, [U.adminPrecios]);

const { rows: [cliD] } = await db.query(`insert into public.clientes (folio, empresa) values ('MOR-T-D','Con precio') returning id`);
await db.query(`insert into public.precios (concepto_id, cliente_id, precio, creado_por) values ($1, $2, 10, $3)`, [con.id, cliD.id, U.dueno]);
await debeFallar("con sesión, nadie borra precios", "dueno", `delete from public.precios where cliente_id = $1`, [cliD.id]);
try {
  await db.query(`delete from public.precios where cliente_id = $1`, [cliD.id]);
  console.log("  ✓ el servidor (llave de servicio) sí borra los precios de un cliente que se elimina");
} catch (e) { fallas++; console.log("  ✖ el servidor no pudo borrar precios —", e.message); }
await db.query(`delete from public.clientes where id = $1`, [cliD.id]);
const { rows: [{ bloq }] } = await db.query(`select bloqueados_por_baja as bloq from public.clientes where id = $1`, [cli1.id]);
if (Array.isArray(bloq) && bloq.length === 0) console.log("  ✓ clientes.bloqueados_por_baja existe y nace vacío");
else { fallas++; console.log("  ✖ falta clientes.bloqueados_por_baja", bloq); }

console.log("\n23 · 029: roles personalizados");
const { rows: [{ n: nRoles }] } = await db.query(`select count(*)::int n from public.roles where nombre = 'Administrador completo'`);
igual("la 029 siembra 'Administrador completo'", nRoles, 1);
const U_RUTAS = "00000000-0000-0000-0000-0000000000a3";
await alta(U_RUTAS, "ar@t.mx", { rol: "admin" });
U.adminRutas = U_RUTAS;
await debeFallar("un admin NO crea roles", "admin",
  `insert into public.roles (nombre, permisos) values ('Colado', '{rutas}')`);
await debeFallar("un rol con sección inventada NO entra", "dueno",
  `insert into public.roles (nombre, permisos) values ('Raro', '{todo}')`);
await debePasar("el dueño SÍ crea un rol", "dueno",
  `insert into public.roles (nombre, permisos) values ('Solo rutas', '{rutas}')`, [], 1);
const { rows: [rolRutas] } = await db.query(`select id from public.roles where nombre = 'Solo rutas'`);
await debeFallar("un admin NO se pone un rol a sí mismo", "adminRutas",
  `update public.perfiles set rol_id = $2 where id = $1`, [U_RUTAS, rolRutas.id]);
await debeFallar("un admin completo NO le cambia el rol a otro", "admin",
  `update public.perfiles set rol_id = $2 where id = $1`, [U_RUTAS, rolRutas.id]);
await debePasar("el dueño SÍ le pone el rol", "dueno",
  `update public.perfiles set rol_id = $2 where id = $1`, [U_RUTAS, rolRutas.id], 1);
await debePasar("con 'Solo rutas' SÍ lee clientes (leer es de todo el personal)", "adminRutas",
  `select id from public.clientes where id = $1`, [cli1.id], 1);
await debePasar("con 'Solo rutas' SÍ crea un sector", "adminRutas",
  `insert into public.sectores (clave, nombre) values ('T1', 'Sector T')`, [], 1);
await debeFallar("con 'Solo rutas' NO crea unidades", "adminRutas",
  `insert into public.unidades (numero_economico) values ('U-T')`);
await debeFallar("con 'Solo rutas' NO edita clientes", "adminRutas",
  `update public.clientes set contacto = 'X' where id = $1`, [cli1.id]);
await debeFallar("con 'Solo rutas' NO registra depósitos", "adminRutas", abono, [cli1.id]);
await debeFallar("con 'Solo rutas' NO desactiva choferes (no tiene usuarios)", "adminRutas",
  `update public.perfiles set activo = false where id = $1`, [U.chofer]);
await debeFallar("con 'Solo rutas' NO sube comprobantes", "adminRutas",
  `insert into storage.objects (bucket_id, name) values ('comprobantes', $1 || '/x.pdf')`, [cli1.id]);
await debePasar("el admin completo SÍ crea unidades (como antes)", "admin",
  `insert into public.unidades (numero_economico) values ('U-T2')`, [], 1);
await debePasar("el admin completo SÍ edita clientes (como antes)", "admin",
  `update public.clientes set contacto = 'Y' where id = $1`, [cli1.id], 1);
await db.query(`update public.perfiles set rol_id = null where id = $1`, [U_RUTAS]);
await debeFallar("un admin SIN rol NO crea sectores", "adminRutas",
  `insert into public.sectores (clave, nombre) values ('T4', 'Sector T4')`);
await db.query(`update public.perfiles set rol_id = $2 where id = $1`, [U_RUTAS, rolRutas.id]);
await debePasar("el dueño SÍ borra el rol", "dueno", `delete from public.roles where id = $1`, [rolRutas.id], 1);
const { rows: [{ rol_id: trasBorrar }] } = await db.query(`select rol_id from public.perfiles where id = $1`, [U_RUTAS]);
igual("al borrar el rol, su gente queda sin rol (no con más)", trasBorrar, null);
await debeFallar("y ya no escribe en rutas", "adminRutas", `insert into public.sectores (clave, nombre) values ('T5', 'Sector T5')`);
const { rows: [{ n: nPolTodo }] } = await db.query(
  `select count(*)::int n from pg_policies where cmd = 'ALL' and qual like '%es_personal()%'`);
igual("ya no queda ninguna política 'el personal hace todo'", nPolTodo, 0);
const bRol = (await db.query(`select count(*)::int n from public.bitacora where tabla = 'roles'`)).rows[0].n;
if (bRol > 0) console.log("  ✓ crear y borrar roles queda en la bitácora");
else { fallas++; console.log("  ✖ la bitácora no anotó los roles"); }

console.log("\n24 · 030: avisos a varios clientes elegidos");
const { rows: [cliX] } = await db.query(`insert into public.clientes (folio, empresa) values ('MOR-T-X','Equis') returning id`);
await debePasar("el admin manda un aviso a dos clientes elegidos", "admin",
  `insert into public.avisos (titulo, mensaje, alcance, cliente_ids) values ('Solo a dos', 'm', 'clientes', array[$1, $2]::uuid[])`,
  [cli1.id, cliX.id], 1);
await debePasar("un cliente de la lista SÍ lo ve", "cliente", `select id from public.avisos where titulo = 'Solo a dos'`, [], 1);
await debeFallar("un cliente que NO está en la lista no lo ve", "otro", `select id from public.avisos where titulo = 'Solo a dos'`);
await debeFallar("'clientes' con la lista vacía NO entra", "admin",
  `insert into public.avisos (titulo, mensaje, alcance, cliente_ids) values ('Vacío', 'm', 'clientes', '{}')`);
await debeFallar("'todos' con lista colada NO entra", "admin",
  `insert into public.avisos (titulo, mensaje, alcance, cliente_ids) values ('Raro', 'm', 'todos', array[$1]::uuid[])`, [cli2.id]);
await debeFallar("un admin SIN la sección Avisos no lo manda", "adminRutas",
  `insert into public.avisos (titulo, mensaje, alcance, cliente_ids) values ('X', 'm', 'clientes', array[$1]::uuid[])`, [cli1.id]);

console.log("\n25 · 031: folio de la base y una sola evidencia por parada");
await ponerEstado(cli1.id, "activo");
const pideCon = (folio) =>
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, fecha_pedida, estado)
   values (${folio}, $1, $2, current_date, 'solicitada') returning folio`;
const folioDe = async (sql) => (await como("cliente", sql, [cli1.id, dom1.id])).rows[0]?.folio;
const anio = new Date().getFullYear();
let fSinFolio = null;
try { fSinFolio = await folioDe(pideCon("null")); } catch (e) { console.log("  (sin folio:", e.message, ")"); }
if (fSinFolio && new RegExp(`^REC-${anio}-\\d{4,}$`).test(fSinFolio)) console.log(`  ✓ sin folio, la base pone uno (${fSinFolio})`);
else { fallas++; console.log("  ✖ sin folio la base no puso uno:", fSinFolio); }
let fRepetido = null;
try { fRepetido = await folioDe(pideCon(`'${fSinFolio}'`)); } catch (e) { console.log("  (repetido:", e.message, ")"); }
if (fRepetido && fRepetido !== fSinFolio) console.log(`  ✓ con un folio ya usado (como el de la app), la base pone otro (${fRepetido})`);
else { fallas++; console.log("  ✖ un folio repetido no se reasignó:", fRepetido); }
let fLibre = null;
try { fLibre = await folioDe(pideCon(`'REC-${anio}-9990'`)); } catch (e) { console.log("  (libre:", e.message, ")"); }
igual("un folio libre que manda la app se respeta", fLibre, `REC-${anio}-9990`);
let fSiguiente = null;
try { fSiguiente = await folioDe(pideCon("''")); } catch (e) { console.log("  (siguiente:", e.message, ")"); }
igual("el siguiente va después del más alto", fSiguiente, `REC-${anio}-9991`);

const U_C2 = "00000000-0000-0000-0000-00000000000e";
await alta(U_C2, "c2@t.mx", { rol: "operador" });
U.chofer2 = U_C2;
const parada = async (estado, choferId = null) => (await db.query(
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, ruta_id, fecha_pedida, estado, chofer_id)
   values ('REC-T-' || floor(random()*1e9)::text, $1, $2, $3, current_date, $4, $5) returning id`,
  [cli1.id, dom1.id, ruta.id, estado, choferId])).rows[0];
const s5 = await parada("en-ruta", U_C2);
const evid = (peso) => `insert into public.recolecciones (solicitud_id, operador_id, peso_kg) values ($1, $2, ${peso})`;
await debePasar("el chofer cierra la parada (1.ª evidencia)", "chofer", evid(10), [s5.id, U.chofer]);
await debePasar("reintento del MISMO chofer (app 1.1.1): no truena", "chofer", evid(20), [s5.id, U.chofer]);
const { rows: [{ n: nEv, peso }] } = await db.query(
  `select count(*)::int n, max(peso_kg) peso from public.recolecciones where solicitud_id = $1`, [s5.id]);
igual("sigue habiendo UNA sola evidencia", nEv, 1);
igual("y quedó lo del reintento (peso 20)", Number(peso), 20);
await debeFallar("otro chofer NO cierra encima de la evidencia de otro", "chofer2", evid(30), [s5.id, U_C2]);
const s6 = await parada("no-procedio");
await db.query(`update public.solicitudes_recoleccion set motivo_no_procedio = 'cerrado' where id = $1`, [s6.id]);
await debeFallar("tras 'No procedió' no se mete evidencia", "chofer", evid(5), [s6.id, U.chofer]);
try {
  await db.query(`insert into public.recolecciones (solicitud_id, operador_id, peso_kg) values ($1, $2, 1)`, [s5.id, U_C2]);
  const { rows: [{ n: nEv2 }] } = await db.query(`select count(*)::int n from public.recolecciones where solicitud_id = $1`, [s5.id]);
  igual("el servidor (llave de servicio) también se funde en la misma evidencia", nEv2, 1);
} catch (e) { fallas++; console.log("  ✖ el servidor no pudo corregir la evidencia —", e.message); }

// Revisión final de la Entrega 3: el "fundir" NO puede ser una puerta trasera.
const { rows: [{ peso: pesoAntes }] } = await db.query(`select peso_kg::int peso from public.recolecciones where solicitud_id = $1`, [s5.id]);
const pesoIgual = async (titulo) => {
  const { rows: [{ peso: p }] } = await db.query(`select peso_kg::int peso from public.recolecciones where solicitud_id = $1`, [s5.id]);
  igual(titulo, p, pesoAntes);
};
const finge = (peso) => `insert into public.recolecciones (solicitud_id, operador_id, peso_kg) values ($1, $2, ${peso})`;
await debeFallar("revisión: el CLIENTE dueño NO reescribe su evidencia fingiendo ser el chofer", "cliente", finge(1), [s5.id, U.chofer]);
await pesoIgual("  … y el peso sigue igual");
await debeFallar("revisión: OTRO cliente no la reescribe", "otro", finge(2), [s5.id, U.chofer]);
await debeFallar("revisión: otro chofer fingiendo ser el que la cerró no la reescribe", "chofer2", finge(3), [s5.id, U.chofer]);
await debeFallar("revisión: un admin SIN la sección Recolecciones no la reescribe", "adminRutas", finge(4), [s5.id, U.chofer]);
await pesoIgual("  … y el peso sigue igual tras todos los intentos");
await debePasar("revisión: el admin completo (con Recolecciones) sí la corrige", "admin", finge(25), [s5.id, U.chofer]);

const folioCliente = async (folio) => (await como("cliente",
  `insert into public.solicitudes_recoleccion (folio, cliente_id, domicilio_id, fecha_pedida, estado)
   values ($3, $1, $2, current_date, 'solicitada') returning folio, folio_pedido`, [cli1.id, dom1.id, folio])).rows[0];
let raro = null;
try { raro = await folioCliente("hola"); } catch (e) { console.log("  (raro:", e.message, ")"); }
if (raro && /^REC-\d{4}-\d{4,}$/.test(raro.folio)) console.log(`  ✓ revisión: un folio que no es REC-AAAA-NNNN se reasigna (${raro.folio})`);
else { fallas++; console.log("  ✖ revisión: un folio raro del cliente entró tal cual:", raro); }
let enorme = null;
try { enorme = await folioCliente(`REC-${anio}-999999999`); } catch (e) { console.log("  (enorme:", e.message, ")"); }
if (enorme && enorme.folio !== `REC-${anio}-999999999`) console.log(`  ✓ revisión: un folio gigante del cliente no se acepta (${enorme.folio})`);
else { fallas++; console.log("  ✖ revisión: el cliente metió un folio gigante:", enorme); }
let despues = null;
try { despues = await folioCliente(null); } catch (e) { console.log("  (después:", e.message, ")"); }
if (despues) console.log(`  ✓ revisión: después de eso se siguen creando solicitudes (${despues.folio})`);
else { fallas++; console.log("  ✖ revisión: la numeración se trabó"); }
let ocupado = null;
try { ocupado = await folioCliente(fSinFolio); } catch (e) { console.log("  (ocupado:", e.message, ")"); }
igual("revisión: el folio que pidió la app se guarda en folio_pedido cuando se reasigna", ocupado?.folio_pedido, fSinFolio);

console.log("\n26 · 032: personal y gafetes");
{ // en su propio bloque: los nombres de aquí no chocan con los de arriba
const COD_1 = "K7M2X9FDQ4", COD_2 = "ABCDEFGH23", COD_3 = "ZZZZ2222YY";
const { rows: [emp1] } = await db.query(
  `insert into public.empleados (numero, nombre, apellido_paterno, puesto, tipo_sangre, telefono_emergencia, permiso_emergencia)
   values ('0001', 'Juan', 'Pérez', 'Chofer', 'O+', '8681234567', true) returning id`);
const leeEmpleados = `select id from public.empleados`;
const leeGafetes = `select id from public.gafetes`;
for (const quien of ["anon", "cliente", "chofer", "adminRutas", "admin", "dueno"]) {
  await debeFallar(`${quien} NO lee empleados directo (solo el servidor)`, quien, leeEmpleados);
}
await debeFallar("el dueño NO escribe empleados directo", "dueno",
  `insert into public.empleados (numero, nombre) values ('0002', 'Colado')`);
await debeFallar("un admin NO cambia el tipo de sangre directo", "admin",
  `update public.empleados set tipo_sangre = 'A+' where id = $1`, [emp1.id]);
await debeFallar("un chofer NO borra empleados", "chofer", `delete from public.empleados where id = $1`, [emp1.id]);
await debeFallar("nadie con sesión emite gafetes llamando a la función", "dueno",
  `select public.emitir_gafete($1, '${COD_1}', 'v1.a.b', null)`, [emp1.id]);
await debeFallar("ni da de baja llamando a la función", "admin", `select public.baja_empleado($1, 'x')`, [emp1.id]);
await debeFallar("ni reactiva llamando a la función", "admin", `select public.reactivar_empleado($1)`, [emp1.id]);

// El servidor (llave de servicio) sí.
const emite = (codigo) => db.query(`select public.emitir_gafete($1, $2, 'v1.a.b', $3) as id`, [emp1.id, codigo, U.dueno]);
await emite(COD_1);
for (const quien of ["anon", "cliente", "chofer", "admin", "dueno"]) {
  await debeFallar(`${quien} NO lee gafetes directo (ahí va el PIN cifrado)`, quien, leeGafetes);
}
const vigentes = async () => (await db.query(
  `select codigo from public.gafetes where empleado_id = $1 and estado = 'vigente'`, [emp1.id])).rows.map((r) => r.codigo);
igual("el servidor emite el primer gafete", (await vigentes()).join(), COD_1);
const { rows: [nuevo] } = await db.query(`select impreso_en, chip_grabado_en from public.gafetes where codigo = $1`, [COD_1]);
igual("nace sin imprimir y con el chip sin grabar", `${nuevo.impreso_en}/${nuevo.chip_grabado_en}`, "null/null");
await emite(COD_2);
igual("al reponer, solo queda vigente el nuevo", (await vigentes()).join(), COD_2);
const { rows: [viejo] } = await db.query(`select estado, anulado_en is not null as marcado from public.gafetes where codigo = $1`, [COD_1]);
igual("el anterior queda 'repuesto' y con su fecha", `${viejo.estado}/${viejo.marcado}`, "repuesto/true");
try {
  await db.query(`insert into public.gafetes (empleado_id, codigo, pin_cifrado) values ($1, $2, 'v1.a.b')`, [emp1.id, COD_3]);
  fallas++; console.log("  ✖ entraron DOS gafetes vigentes para la misma persona");
} catch (e) { console.log("  ✓ no caben dos gafetes vigentes de la misma persona →", e.message); }
for (const [titulo, codigo, pin] of [
  ["un código con letras que se confunden (O, I, L) NO entra", "K7M2X9FDO4", "v1.a.b"],
  ["un código corto NO entra", "K7M2X9", "v1.a.b"],
  ["un PIN en claro NO entra", COD_3, "482913"],
]) {
  try {
    await db.query(`insert into public.gafetes (empleado_id, codigo, pin_cifrado, estado) values ($1, $2, $3, 'anulado')`, [emp1.id, codigo, pin]);
    fallas++; console.log(`  ✖ ${titulo} — PASÓ y no debía`);
  } catch (e) { console.log(`  ✓ ${titulo} → ${e.message}`); }
}
try {
  await db.query(`insert into public.gafetes (empleado_id, codigo, pin_cifrado, estado) values ($1, $2, 'v1.a.b', 'anulado')`, [emp1.id, COD_2]);
  fallas++; console.log("  ✖ se repitió un código de gafete");
} catch (e) { console.log("  ✓ un código no se repite →", e.message); }

const { rows: [{ ok: bajaOk }] } = await db.query(`select public.baja_empleado($1, 'Renunció') as ok`, [emp1.id]);
igual("la baja pasa", bajaOk, true);
const { rows: [trasBaja] } = await db.query(
  `select e.estado, e.baja_motivo, e.baja_fecha is not null as con_fecha,
          (select count(*)::int from public.gafetes g where g.empleado_id = e.id and g.estado = 'vigente') as vigentes,
          (select estado from public.gafetes where codigo = $2) as gafete
     from public.empleados e where e.id = $1`, [emp1.id, COD_2]);
igual("queda de baja, con motivo y fecha, y sin gafete vigente",
  `${trasBaja.estado}/${trasBaja.baja_motivo}/${trasBaja.con_fecha}/${trasBaja.vigentes}/${trasBaja.gafete}`, "baja/Renunció/true/0/anulado");
const { rows: [{ ok: bajaOtraVez }] } = await db.query(`select public.baja_empleado($1, 'x') as ok`, [emp1.id]);
igual("dar de baja dos veces no hace nada la segunda", bajaOtraVez, false);
try {
  await emite(COD_3);
  fallas++; console.log("  ✖ se emitió un gafete a alguien de baja");
} catch (e) { console.log("  ✓ a alguien de baja no se le emite gafete →", e.message); }
await db.query(`select public.reactivar_empleado($1)`, [emp1.id]);
igual("reactivar NO revive el gafete viejo", (await vigentes()).length, 0);
await emite(COD_3);
igual("reactivado, se le emite uno nuevo", (await vigentes()).join(), COD_3);

try {
  await db.query(`update public.empleados set reporta_a = id where id = $1`, [emp1.id]);
  fallas++; console.log("  ✖ alguien se reporta a sí mismo");
} catch (e) { console.log("  ✓ nadie se reporta a sí mismo →", e.message); }
const { rows: [jefa] } = await db.query(
  `insert into public.empleados (numero, nombre, tipo) values ('0002', 'Dora', 'administrativo') returning id`);
await db.query(`update public.empleados set reporta_a = $2 where id = $1`, [emp1.id, jefa.id]);
await db.query(`delete from public.empleados where id = $1`, [jefa.id]);
const { rows: [{ reporta_a: sinJefa }] } = await db.query(`select reporta_a from public.empleados where id = $1`, [emp1.id]);
igual("si se borra a la jefa, su gente queda sin jefe (no se borra)", sinJefa, null);
try {
  await db.query(`insert into public.empleados (numero, nombre) values ('0001', 'Repetido')`);
  fallas++; console.log("  ✖ se repitió un número de empleado");
} catch (e) { console.log("  ✓ el número de empleado no se repite →", e.message); }

await debePasar("el dueño SÍ arma un rol con la sección Personal", "dueno",
  `insert into public.roles (nombre, permisos) values ('Recursos humanos', '{personal}')`, [], 1);
const { rows: [{ trae }] } = await db.query(
  `select 'personal' = any(permisos) as trae from public.roles where nombre = 'Administrador completo'`);
igual("'Administrador completo' NO trae Personal (la da el dueño)", trae, false);
const { rows: [cubeta] } = await db.query(`select public, file_size_limit from storage.buckets where id = 'personal'`);
igual("la cubeta de fotos es privada y con tope", `${cubeta?.public}/${cubeta?.file_size_limit}`, "false/2097152");
await debeFallar("nadie con sesión sube a la cubeta personal", "dueno",
  `insert into storage.objects (bucket_id, name) values ('personal', 'x/1.jpg')`);
await db.query(`insert into storage.objects (bucket_id, name) values ('personal', $1 || '/1.jpg')`, [emp1.id]);
await debeFallar("ni lee las fotos directo", "admin", `select id from storage.objects where bucket_id = 'personal'`);
}

console.log("\n27 · 033: entrar con gafete (teléfonos vinculados)");
{
const COD_4 = "MNPQRS2345";
const TEL_1 = "11111111-1111-4111-8111-111111111111";
const HASH = "a".repeat(64);
const { rows: [emp] } = await db.query(
  `insert into public.empleados (numero, nombre, perfil_id) values ('0100', 'Chofer Gafete', $1) returning id`, [U.chofer]);
const { rows: [{ id: gid }] } = await db.query(`select public.emitir_gafete($1, $2, 'v1.a.b', null) as id`, [emp.id, COD_4]);
const vincula = () => db.query(
  `insert into public.gafete_telefonos (gafete_id, perfil_id, dispositivo_id, secreto_hash, aparato)
   values ($1, $2, $3, $4, 'Prueba') returning id`, [gid, U.chofer, TEL_1, HASH]);
const { rows: [par] } = await vincula();
igual("el servidor vincula un teléfono y nace con 0 fallos, exigiendo serie y sin pase",
  (await db.query(`select fallos, exige_serie, con_pase from public.gafete_telefonos where id = $1`, [par.id])).rows
    .map((r) => `${r.fallos}/${r.exige_serie}/${r.con_pase}`).join(), "0/true/false");
for (const quien of ["anon", "chofer", "dueno"]) {
  await debeFallar(`${quien} NO lee teléfonos vinculados directo`, quien, `select id from public.gafete_telefonos`);
  await debeFallar(`${quien} NO lee la serie del chip`, quien, `select chip_serie from public.gafetes`);
}
await debeFallar("un chofer NO se vincula un teléfono directo", "chofer",
  `insert into public.gafete_telefonos (gafete_id, perfil_id, dispositivo_id, secreto_hash) values ($1, $2, $3, $4)`,
  [gid, U.chofer, "22222222-2222-4222-8222-222222222222", HASH]);
try {
  await vincula();
  fallas++; console.log("  ✖ entraron dos vínculos vigentes del mismo gafete y teléfono");
} catch (e) { console.log("  ✓ no caben dos vínculos vigentes del mismo gafete y teléfono →", e.message); }
await db.query(`update public.gafete_telefonos set desvinculado_en = now() where id = $1`, [par.id]);
let otra = null;
try { otra = (await vincula()).rows[0]; } catch (e) { console.log("  (revincular:", e.message, ")"); }
igual("desvinculado, el mismo teléfono se puede volver a vincular", Boolean(otra?.id), true);
try {
  await db.query(`update public.gafetes set chip_serie = 'no-es-hex' where id = $1`, [gid]);
  fallas++; console.log("  ✖ se guardó una serie que no es hexadecimal");
} catch (e) { console.log("  ✓ la serie del chip solo acepta hexadecimal en mayúsculas →", e.message); }
await db.query(`update public.gafetes set chip_serie = '04A1B2C3D4E5F6' where id = $1`, [gid]);
try {
  await db.query(`update public.gafete_telefonos set secreto_hash = 'corto' where id = $1`, [otra.id]);
  fallas++; console.log("  ✖ se guardó un secreto que no es un hash");
} catch (e) { console.log("  ✓ solo se guarda el hash del secreto (64 hex) →", e.message); }
}

console.log("\n28 · 035: forma de cobro y pagos");
{
const FC = `insert into public.formas_cobro (cliente_id, modalidad, monto, recolecciones_semana, forma_pago, nota, creado_por)
            values ($1, 'por-recoleccion', 350, 2, 'efectivo', 'paga al chofer', $2)`;
await debePasar("el dueño captura la forma de cobro", "dueno", FC, [cli1.id, U.dueno], 1);
await debePasar("un admin CON permiso de precios también", "adminPrecios", FC, [cli1.id, U.adminPrecios], 1);
await debeFallar("un admin SIN permiso de precios NO", "admin", FC, [cli1.id, U.admin]);
await debeFallar("NO se firma a nombre de otro", "adminPrecios", FC, [cli1.id, U.dueno]);
await debeFallar("nadie edita una forma de cobro (ni el dueño)", "dueno", `update public.formas_cobro set monto = 1`);
await debeFallar("nadie la borra (ni el dueño)", "dueno", `delete from public.formas_cobro`);
await debeFallar("el cliente NO lee la tabla (trae la nota interna)", "cliente", `select * from public.formas_cobro`);
await debePasar("el cliente SÍ lee la suya por mi_forma_cobro()", "cliente", `select * from public.mi_forma_cobro()`, [], 1);
const { rows: mfc } = await como("cliente", `select * from public.mi_forma_cobro()`);
igual("mi_forma_cobro trae el monto y NO la nota", `${mfc[0]?.monto}/${"nota" in (mfc[0] || {})}`, "350.00/false");
await debeFallar("la otra empresa no tiene forma de cobro (0 filas)", "otro", `select * from public.mi_forma_cobro()`);
await debeFallar("anónimo NO llama mi_forma_cobro", "anon", `select * from public.mi_forma_cobro()`);
await debeFallar("modalidad inventada NO entra", "dueno",
  `insert into public.formas_cobro (cliente_id, modalidad, monto, creado_por) values ($1, 'diaria', 1, $2)`, [cli1.id, U.dueno]);
await debeFallar("más de 14 recolecciones por semana NO", "dueno",
  `insert into public.formas_cobro (cliente_id, modalidad, monto, recolecciones_semana, creado_por) values ($1, 'semanal', 1, 15, $2)`, [cli1.id, U.dueno]);

const PAGO = `insert into public.movimientos_saldo (cliente_id, tipo, concepto, monto, estado, pago_estado, subtotal, iva,
                fecha_limite, periodo_desde, periodo_hasta, clave_envio, enviado_por)
              values ($1, 'cargo', 'Servicio de recolección', 1160, 'aplicada', 'pendiente', 1000, 160,
                current_date + 7, current_date - 10, current_date, gen_random_uuid(), $2) returning id`;
const saldoCargos = async () => (await como("dueno", `select cargos from public.saldos_clientes where cliente_id = $1`, [cli1.id])).rows[0].cargos;
const cargosAntes = Number(await saldoCargos());
await debePasar("el dueño genera un pago", "dueno", PAGO, [cli1.id, U.dueno], 1);
await debePasar("un admin con sección clientes genera un pago", "admin", PAGO, [cli1.id, U.admin], 1);
await debeFallar("con 'Solo rutas' NO genera pagos", "adminRutas", PAGO, [cli1.id, U.adminRutas]);
await debeFallar("el cliente NO se genera un pago", "cliente", PAGO, [cli1.id, U.cliente]);
const { rows: [p1] } = await db.query(PAGO, [cli1.id, U.dueno]);
igual("los pagos cuentan como cargo en el saldo", Number(await saldoCargos()) - cargosAntes, 3480);
await debeFallar("NADIE cambia el monto de un pago (ni el dueño)", "dueno",
  `update public.movimientos_saldo set monto = 1 where id = $1`, [p1.id]);
await debeFallar("ni lo pasa a otra empresa", "dueno",
  `update public.movimientos_saldo set cliente_id = $2 where id = $1`, [p1.id, cli2.id]);
await debeFallar("cancelar sin motivo NO", "dueno",
  `update public.movimientos_saldo set pago_estado = 'cancelado' where id = $1`, [p1.id]);
await debeFallar("un abono no lleva pago_estado", "dueno",
  `insert into public.movimientos_saldo (cliente_id, tipo, concepto, monto, estado, pago_estado) values ($1,'abono','x',1,'aplicada','pendiente')`, [cli1.id]);
const { rows: [viejo] } = await db.query(
  `insert into public.movimientos_saldo (cliente_id, tipo, concepto, monto, estado) values ($1,'cargo','de antes',5,'aplicada') returning id`, [cli1.id]);
await debeFallar("un cargo de antes NO se vuelve pago", "dueno",
  `update public.movimientos_saldo set pago_estado = 'pendiente' where id = $1`, [viejo.id]);

const ABONO = `insert into public.movimientos_saldo (cliente_id, tipo, concepto, monto, estado, pago_id)
               values ($1, 'abono', 'Depósito', $2, 'por-verificar', $3) returning id`;
await debeFallar("la otra empresa NO liga su depósito a un pago ajeno", "otro", ABONO, [cli2.id, 500, p1.id]);
await debePasar("el cliente liga su depósito de $500 a su pago", "cliente", ABONO, [cli1.id, 500, p1.id], 1);
const { rows: [a1] } = await db.query(`select id from public.movimientos_saldo where pago_id = $1 order by creado desc limit 1`, [p1.id]);
await debeFallar("NADIE liga un cargo a un pago", "dueno",
  `insert into public.movimientos_saldo (cliente_id, tipo, concepto, monto, estado, pago_id) values ($1,'cargo','x',1,'aplicada',$2)`, [cli1.id, p1.id]);
await debePasar("el dueño aplica los $500", "dueno",
  `update public.movimientos_saldo set estado = 'aplicada', verificado_por = $2 where id = $1`, [a1.id, U.dueno], 1);
const estadoP1 = async () => (await db.query(`select pago_estado, pagado_por from public.movimientos_saldo where id = $1`, [p1.id])).rows[0];
igual("con $500 de $1,160 sigue pendiente", (await estadoP1()).pago_estado, "pendiente");
await debePasar("el cliente sube los $660 que faltan", "cliente", ABONO, [cli1.id, 660, p1.id], 1);
const { rows: [a2] } = await db.query(`select id from public.movimientos_saldo where pago_id = $1 and monto = 660`, [p1.id]);
await debePasar("el dueño los aplica", "dueno",
  `update public.movimientos_saldo set estado = 'aplicada', verificado_por = $2 where id = $1`, [a2.id, U.dueno], 1);
const trasPagar = await estadoP1();
igual("cubierto, el pago queda pagado solo y anota quién", `${trasPagar.pago_estado}/${trasPagar.pagado_por === U.dueno}`, "pagado/true");
await debeFallar("un pago pagado NO regresa a pendiente", "dueno",
  `update public.movimientos_saldo set pago_estado = 'pendiente' where id = $1`, [p1.id]);
await debeFallar("ni se cancela", "dueno",
  `update public.movimientos_saldo set pago_estado = 'cancelado', cancelado_motivo = 'error' where id = $1`, [p1.id]);
await debeFallar("ya pagado, no se le ligan más depósitos", "cliente", ABONO, [cli1.id, 10, p1.id]);

const { rows: [p2] } = await db.query(PAGO, [cli1.id, U.dueno]);
const antesCancelar = Number(await saldoCargos());
await debePasar("el dueño cancela un pago con motivo", "dueno",
  `update public.movimientos_saldo set pago_estado = 'cancelado', cancelado_motivo = 'mandado por error' where id = $1`, [p2.id], 1);
igual("el pago cancelado deja de contar en el saldo", antesCancelar - Number(await saldoCargos()), 1160);
await debeFallar("un cancelado NO revive", "dueno",
  `update public.movimientos_saldo set pago_estado = 'pendiente' where id = $1`, [p2.id]);
await debeFallar("NADIE borra un pago", "dueno", `delete from public.movimientos_saldo where id = $1`, [p2.id]);
try {
  await db.query(PAGO.replace("gen_random_uuid()", "$3"), [cli1.id, U.dueno, "33333333-3333-4333-8333-333333333333"]);
  await db.query(PAGO.replace("gen_random_uuid()", "$3"), [cli1.id, U.dueno, "33333333-3333-4333-8333-333333333333"]);
  fallas++; console.log("  ✖ entró dos veces el mismo envío (doble clic)");
} catch (e) { console.log("  ✓ el mismo envío no entra dos veces →", e.message.slice(0, 70)); }
const bFC = (await db.query(`select count(*)::int n from public.bitacora where tabla = 'formas_cobro'`)).rows[0].n;
igual("capturar forma de cobro queda en la bitácora", bFC > 0, true);
}

console.log("\n29 · 036: pagos automáticos en borrador");
{
const BOR = `insert into public.borradores_pago (cliente_id, periodo_desde, periodo_hasta, modalidad, subtotal, iva, monto, recolecciones)
             values ($1, $2, $3, 'mensual', 1000, 160, 1160, 8) returning id`;
const { rows: [b1] } = await db.query(BOR, [cli1.id, "2026-11-01", "2026-11-30"]);
const { rows: [b2] } = await db.query(BOR, [cli1.id, "2026-10-01", "2026-10-31"]);
const { rows: [b3] } = await db.query(BOR, [cli1.id, "2026-09-01", "2026-09-30"]);
await debePasar("el dueño lee los borradores", "dueno", `select * from public.borradores_pago where id = $1`, [b1.id], 1);
await debePasar("un admin con sección clientes también", "admin", `select * from public.borradores_pago where id = $1`, [b1.id], 1);
await debeFallar("el cliente NO los ve", "cliente", `select * from public.borradores_pago`);
await debeFallar("la otra empresa NO", "otro", `select * from public.borradores_pago`);
await debeFallar("anónimo NO", "anon", `select * from public.borradores_pago`);
await debeFallar("nadie con sesión arma un borrador (solo la tarea)", "dueno",
  `insert into public.borradores_pago (cliente_id, periodo_desde, periodo_hasta, modalidad, subtotal, iva, monto)
   values ($1, '2026-08-01', '2026-08-31', 'mensual', 1, 0, 1)`, [cli1.id]);
try {
  await db.query(BOR, [cli1.id, "2026-11-01", "2026-11-30"]);
  fallas++; console.log("  ✖ entró dos veces el borrador del mismo periodo");
} catch (e) { console.log("  ✓ el mismo periodo no se arma dos veces →", e.message.slice(0, 70)); }
await debeFallar("NADIE cambia el monto de un borrador (ni el dueño)", "dueno",
  `update public.borradores_pago set monto = 1 where id = $1`, [b1.id]);
await debeFallar("descartar sin motivo NO", "dueno",
  `update public.borradores_pago set estado = 'descartado' where id = $1`, [b1.id]);
await debeFallar("con 'Solo rutas' NO lo descarta", "adminRutas",
  `update public.borradores_pago set estado = 'descartado', motivo = 'x' where id = $1`, [b1.id]);
await debePasar("un admin lo descarta con motivo", "admin",
  `update public.borradores_pago set estado = 'descartado', motivo = 'ya se cobró aparte' where id = $1`, [b1.id], 1);
const { rows: [d1] } = await db.query(`select resuelto_por, resuelto_en from public.borradores_pago where id = $1`, [b1.id]);
igual("el descarte firma quién y cuándo", `${d1.resuelto_por === U.admin}/${d1.resuelto_en !== null}`, "true/true");
await debeFallar("un descartado NO revive", "dueno",
  `update public.borradores_pago set estado = 'por-aprobar' where id = $1`, [b1.id]);
await debeFallar("aprobar sin pago NO", "dueno",
  `update public.borradores_pago set estado = 'aprobado' where id = $1`, [b2.id]);
const PAGO2 = `insert into public.movimientos_saldo (cliente_id, tipo, concepto, monto, estado, pago_estado, subtotal, iva,
                 fecha_limite, periodo_desde, periodo_hasta, clave_envio, enviado_por)
               values ($1, 'cargo', 'Servicio', 1160, 'aplicada', 'pendiente', 1000, 160,
                 current_date + 7, '2026-10-01', '2026-10-31', gen_random_uuid(), $2) returning id`;
const { rows: [ajeno] } = await db.query(PAGO2, [cli2.id, U.dueno]);
await debeFallar("aprobar con el pago de OTRA empresa NO", "dueno",
  `update public.borradores_pago set estado = 'aprobado', pago_id = $2 where id = $1`, [b2.id, ajeno.id]);
const { rows: [suyo] } = await db.query(PAGO2, [cli1.id, U.dueno]);
await debePasar("aprobar con su pago SÍ", "dueno",
  `update public.borradores_pago set estado = 'aprobado', pago_id = $2 where id = $1`, [b2.id, suyo.id], 1);
await debeFallar("un aprobado ya no se descarta", "dueno",
  `update public.borradores_pago set estado = 'descartado', motivo = 'x' where id = $1`, [b2.id]);
await debeFallar("NADIE borra un borrador", "dueno", `delete from public.borradores_pago where id = $1`, [b3.id]);
try {
  await db.query(`insert into public.borradores_pago (cliente_id, periodo_desde, periodo_hasta, modalidad, subtotal, iva, monto, estado, motivo)
                  values ($1, '2026-07-01', '2026-07-31', 'por-recoleccion', 0, 0, 0, 'descartado', 'Sin recolecciones en el periodo')`, [cli1.id]);
  console.log("  ✓ la tarea guarda ya descartado un periodo sin recolecciones");
} catch (e) { fallas++; console.log("  ✖ la tarea no pudo guardar un descartado →", e.message); }
await debePasar("el dueño prende el cobro automático", "dueno",
  `insert into public.formas_cobro (cliente_id, modalidad, monto, automatico, creado_por) values ($1, 'mensual', 1000, true, $2)`,
  [cli2.id, U.dueno], 1);
const { rows: [{ automatico: auto0 }] } = await db.query(
  `insert into public.formas_cobro (cliente_id, modalidad, monto) values ($1, 'mensual', 5) returning automatico`, [cli2.id]);
igual("sin decir nada, el cobro automático nace apagado", auto0, false);
// Revisión final: el servidor resuelve con la llave de servicio (sin sesión):
// la firma la manda él; y borrar al empleado que resolvió no se traba.
const U_RES = "00000000-0000-0000-0000-0000000000e1";
await alta(U_RES, "res@t.mx", { rol: "admin" });
const { rows: [b4] } = await db.query(BOR, [cli1.id, "2026-06-01", "2026-06-30"]);
await db.query(`update public.borradores_pago set estado = 'descartado', motivo = 'prueba', resuelto_por = $2 where id = $1`, [b4.id, U_RES]);
const { rows: [r4] } = await db.query(`select resuelto_por from public.borradores_pago where id = $1`, [b4.id]);
igual("con la llave de servicio queda firmado quién lo resolvió", r4.resuelto_por, U_RES);
try {
  await db.query(`delete from public.perfiles where id = $1`, [U_RES]);
  const { rows: [r5] } = await db.query(`select resuelto_por, estado from public.borradores_pago where id = $1`, [b4.id]);
  igual("borrar al empleado deja el borrador sin firma, no lo traba", `${r5.resuelto_por}/${r5.estado}`, "null/descartado");
} catch (e) { fallas++; console.log("  ✖ borrar al empleado que resolvió un borrador falla →", e.message); }
const bB = (await db.query(`select count(*)::int n from public.bitacora where tabla = 'borradores_pago'`)).rows[0].n;
igual("aprobar y descartar quedan en la bitácora", bB >= 2, true);
}

try {
  await db.exec(fs.readFileSync(path.join(WEB, "db", "022-candados-de-seguridad.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "023-operacion-ampliada.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "024-ajustes-de-la-revision.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "025-alta-con-firma.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "026-app-1-1.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "027-precios.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "028-clientes-estados.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "029-roles.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "030-avisos-varios-clientes.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "031-folio-y-evidencia.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "032-personal-gafetes.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "033-entrar-con-gafete.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "035-forma-de-cobro.sql"), "utf8"));
  await db.exec(fs.readFileSync(path.join(WEB, "db", "036-pagos-automaticos.sql"), "utf8"));
  console.log("✓ 022 a 033, 035 y 036 corren dos veces sin romperse");
} catch (e) { fallas++; console.log("✖ 022 a 033 no son idempotentes:", e.message); }
const { rows: [{ n: nTodoOtraVez }] } = await db.query(
  `select count(*)::int n from pg_policies where cmd = 'ALL' and qual like '%es_personal()%'`);
igual("tras volver a correr todo, sigue sin políticas 'todo'", nTodoOtraVez, 0);
const { rows: [{ n: nCompletos }] } = await db.query(`select count(*)::int n from public.roles where nombre = 'Administrador completo'`);
igual("volver a correr la 029 no siembra otra vez", nCompletos, 1);
console.log(fallas ? `\n✖ ${fallas} FALLAS` : "\n✓ TODO BIEN");
process.exit(fallas ? 1 : 0);
