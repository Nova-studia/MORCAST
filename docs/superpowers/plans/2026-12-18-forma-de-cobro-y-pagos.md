# Forma de cobro por cliente + "Generar pago" — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cada cliente tiene su forma de cobro editable en su ficha, y la oficina le genera pagos con fecha límite que le llegan por correo, push, portal y app.

**Architecture:** Migración 035 agrega `formas_cobro` (solo inserción, como `precios`) y columnas de "pago" a `movimientos_saldo` (un pago = un cargo con `pago_estado`); la base cuida montos, transiciones y marca `pagado` sola cuando los abonos aplicados ligados lo cubren. La lógica pura (cálculo, validación, periodos, estados) vive en `Web/lib/cobro.mjs`; el trabajo de varias tablas + avisos en `Web/lib/pagos-servidor.mjs` (Supabase inyectado); las puertas en `Web/app/acciones-cobro.js`. El Hold deja de ocultar saldo y pagos (decisión A de Andrei).

**Tech Stack:** Next.js 16 (`Web/`), Supabase (Postgres + RLS), `node --test` (`npm test`), PGlite (`npm run test:db`), Resend (`lib/correo.js`), Expo Push (`lib/push.mjs`), Expo apps `App IOS/` y `App Android/` (EAS Update).

**Spec:** `docs/superpowers/specs/2026-12-18-forma-de-cobro-y-pagos-design.md`

## Global Constraints

- Montos en `numeric(12,2)`, capturados **sin IVA**; IVA = `IVA_FACTURA` de `lib/precios.mjs` (0.16) **solo** si `clientes.requiere_factura`. Redondeo con `redondear()` de `lib/precios.mjs`.
- "Hoy" siempre en hora de Reynosa: `America/Matamoros`, formato `AAAA-MM-DD` (nunca `hoyLocal()` de `unidades.mjs`: Vercel corre en UTC).
- Modalidades: `por-recoleccion` · `semanal` · `quincenal` · `mensual`. Formas de pago: `transferencia` · `efectivo` · `cualquiera`. Recolecciones por semana: entero 0–14.
- Plazo = `clientes.dias_credito` (si es 0 → 7 días). Factura = `clientes.requiere_factura`. No se duplican en `formas_cobro`.
- Un pago **nunca se borra**: se cancela con motivo. `monto`, `subtotal`, `iva`, `cliente_id`, `tipo` de un pago no cambian jamás.
- Permisos: editar forma de cobro = permiso `precios` (dueño o con permiso); generar pago y reenviar aviso = sección `clientes`; **marcar pagado y cancelar = dueño o permiso `precios`**.
- El cliente nunca ve `formas_cobro.nota` (interna) ni nada de otro cliente.
- Correo y push **nunca** tumban la operación: el pago queda creado y se guarda qué falló (`aviso_error`).
- Cuentas `es_prueba` no cuentan en totales del panel (patrón `sinPruebasEnConsulta`).
- Claude no hace `git push` a main. Orden de salida: Andrei corre `Web/db/035-forma-de-cobro.sql` en el SQL Editor de Supabase → vista previa → `push <sha>:main` → `eas update` (con su OK; leer memoria `morcast-apps-al-100` antes).
- Paridad: lo de apps va en **las dos** (`App IOS/` y `App Android/`), cada paso nombra los archivos de ambas.
- Interfaz con las clases `pt-*` existentes y `DESIGN.md` de la raíz. Textos en español de México, sin tecnicismos.

## Review Focus

1. **Doble clic en "Mandar pago"** → un solo cargo, un solo correo, un solo push (`clave_envio` única; el segundo intento devuelve el mismo pago con `yaEstaba: true`). Prueba en Task 3.
2. **Depósito menor al pago** (cliente sube $500 de un pago de $1,160) → al aplicarse, el pago sigue `pendiente` con "abonado $500 · faltan $660"; un segundo depósito de $660 lo deja `pagado`. Prueba en Task 1 (base) y Task 2 (`resumenAbonos`).
3. **Cliente que liga su depósito al pago de otra empresa** (manipulando `pago_id`) → la base lo rechaza. Prueba en Task 1.
4. **Generar pago cerca de medianoche** (23:30 en Reynosa = 05:30 UTC del día siguiente) → periodo, fecha límite y vencido usan la fecha de Reynosa. Prueba en Task 2.
5. **Cliente sin correo ni usuarios con app** (como 4 Hermanos hoy) → el pago se crea, la ficha dice "No se avisó: el cliente no tiene correo ni app" y se puede **Reenviar aviso** cuando ya lo tenga. Prueba en Task 3.

---

### Task 1: Base de datos — db/035

**Files:**
- Create: `Web/db/035-forma-de-cobro.sql`
- Modify: `Web/tests-db/candados.mjs` (bloque nuevo al final, antes del resumen de fallas)

**Interfaces:**
- Produces:
  - Tabla `formas_cobro(id uuid pk, cliente_id uuid not null → clientes on delete cascade, modalidad text check in ('por-recoleccion','semanal','quincenal','mensual'), monto numeric(12,2) not null check >= 0, recolecciones_semana int not null default 0 check between 0 and 14, forma_pago text not null default 'cualquiera' check in ('transferencia','efectivo','cualquiera'), nota text not null default '' check length <= 500, vale_desde timestamptz not null default now(), creado_por uuid → perfiles on delete set null, creado timestamptz default now())`; índice `(cliente_id, vale_desde desc)`.
  - RLS `formas_cobro`: select `es_personal()`; insert `tiene_permiso('precios') and creado_por = auth.uid() and vale_desde >= now() - interval '1 minute'`; sin update/delete. Trigger `formas_cobro_no_se_tocan` (mismo cuerpo que `precios_no_se_tocan`, mensaje "La forma de cobro no se edita: captura una nueva.").
  - Función `public.mi_forma_cobro()` `returns table (modalidad text, monto numeric, recolecciones_semana int, forma_pago text, vale_desde timestamptz, requiere_factura boolean, dias_credito int)`, `security definer`, la vigente de `mi_cliente()` (0 filas si no hay); `revoke ... from public, anon; grant execute ... to authenticated, service_role`.
  - Columnas nuevas en `movimientos_saldo`: `fecha_limite date, periodo_desde date, periodo_hasta date, subtotal numeric(12,2), iva numeric(12,2), detalle jsonb, pago_estado text check in ('pendiente','pagado','cancelado'), pagado_en timestamptz, pagado_por uuid → perfiles on delete set null, cancelado_motivo text, enviado_por uuid → perfiles on delete set null, clave_envio uuid unique, pago_id uuid → movimientos_saldo on delete restrict, avisado_en timestamptz, aviso_error text`. Checks: `pago_estado is null or tipo = 'cargo'`; `pago_id is null or tipo = 'abono'`; `pago_estado <> 'cancelado' or length(trim(cancelado_motivo)) >= 3`. Índices `(cliente_id, pago_estado)` y `(pago_id)`.
  - Trigger `before update` `pagos_candado` en `movimientos_saldo`: si `old.pago_estado is not null`: error si cambian `monto, subtotal, iva, cliente_id, tipo, periodo_desde, periodo_hasta, clave_envio`; transiciones permitidas solo `pendiente→pagado`, `pendiente→cancelado`, o sin cambio. `fecha_limite`, `avisado_en`, `aviso_error` sí se pueden cambiar mientras esté `pendiente`.
  - Trigger `before insert or update of pago_id` `abono_de_su_pago`: si `new.pago_id is not null`, el pago referido debe ser `tipo='cargo'`, `pago_estado='pendiente'` y del **mismo** `cliente_id`; si no: "Ese pago no es de tu empresa o ya no está pendiente."
  - Trigger `after insert or update of estado` `pago_se_cubre` (security definer): cuando un abono con `pago_id` queda `estado='aplicada'`, si `sum(monto)` de abonos aplicados de ese `pago_id` ≥ `monto` del pago y está `pendiente` → `pago_estado='pagado', pagado_en=now(), pagado_por=new.verificado_por`.
  - Vista `saldos_clientes` recreada con las mismas columnas, excluyendo cargos con `pago_estado = 'cancelado'`.
  - Política `movimientos_crea_personal` = `es_personal() and (es_dueno() or (tipo = 'cargo' and puede_seccion('clientes')) or estado = 'por-verificar')`.
  - Bitácora: `bitacora_formas_cobro_tg after insert on formas_cobro → bitacora_desde_la_base()`.

- [ ] **Step 1: Escribir los casos en `candados.mjs`** (con `debePasar`/`debeFallar`, datos de `cli1`/`cli2`/`U`):
  - `dueno` inserta forma de cobro de `cli1` (`creado_por = U.dueno`) → pasa (1 fila).
  - `admin` sin permiso `precios` en sus `permisos` sueltos — usar un perfil admin con rol sin `precios` (crear rol de prueba sin `precios` y asignarlo) → falla.
  - `cliente` hace `select * from formas_cobro` → 0 filas; `select * from mi_forma_cobro()` → 1 fila con `monto` y sin columna `nota`.
  - `dueno` hace `update formas_cobro set monto = 1` → falla.
  - `dueno` inserta cargo-pago de `cli1` (`tipo='cargo', estado='aplicada', pago_estado='pendiente', monto=1160, subtotal=1000, iva=160, fecha_limite=current_date+7, clave_envio=gen_random_uuid()`) → pasa.
  - `dueno` `update ... set monto = 1` sobre ese pago → falla; `set pago_estado='pendiente'` desde `pagado` (después de pagarlo) → falla; `set pago_estado='cancelado'` sin motivo → falla.
  - `otro` (cliente de `cli2`) inserta abono `por-verificar` con `pago_id` = pago de `cli1` → falla.
  - `cliente` inserta abono `por-verificar` de 500 con `pago_id` del pago → pasa; `dueno` lo aplica → `select pago_estado` = `pendiente`; segundo abono 660 aplicado → `pagado`.
  - Pago cancelado no cuenta: `select cargos from saldos_clientes where cliente_id = cli1` antes/después de cancelar baja en `monto`.

- [ ] **Step 2: Correr y ver que fallan**
  Run: `cd Web && npm run test:db`
  Expected: los casos nuevos marcan `✖` (tabla/columnas no existen).

- [ ] **Step 3: Escribir `Web/db/035-forma-de-cobro.sql`** (`begin; … commit;`, encabezado con fecha 18-dic-2026, "Se corre DESPUÉS de 034", `if not exists`/`drop … if exists` para que sea re-ejecutable; las funciones nuevas con `revoke … from public, anon`).

- [ ] **Step 4: Correr y ver que pasan**
  Run: `cd Web && npm run test:db`
  Expected: `✓ 035-forma-de-cobro.sql` y todos los casos (viejos y nuevos) en `✓`, 0 fallas.

- [ ] **Step 5: Commit** — `git add Web/db/035-forma-de-cobro.sql Web/tests-db/candados.mjs && git commit -m "035: formas de cobro y pagos con fecha límite"`

---

### Task 2: Lógica pura — `Web/lib/cobro.mjs`

**Files:**
- Create: `Web/lib/cobro.mjs`
- Test: `Web/tests/cobro.test.mjs`

**Interfaces:**
- Consumes: `redondear`, `leerMonto`, `IVA_FACTURA` de `lib/precios.mjs`.
- Produces:
  - `MODALIDADES_COBRO` `{ "por-recoleccion": "Por recolección", semanal: "Semanal", quincenal: "Quincenal", mensual: "Mensual" }`; `FORMAS_PAGO` `{ transferencia: "Transferencia", efectivo: "Efectivo", cualquiera: "Transferencia o efectivo" }`.
  - `hoyEnReynosa(ahora?: Date) → "AAAA-MM-DD"`; `sumarDias(iso, n) → iso`.
  - `validarFormaCobro({ modalidad, monto, recolecciones_semana, forma_pago, nota }) → { ok: true, limpio } | { ok: false, motivo }` (`monto` acepta texto vía `leerMonto`).
  - `formaVigente(renglones, en?: Date) → renglón | null`.
  - `periodoPorDefecto({ modalidad, ultimoHasta, hoy }) → { desde, hasta }`.
  - `contarCompletadas(solicitudes, { desde, hasta }) → { cantidad, folios }` (solo `estado === "completada"`, fecha = `fecha_confirmada ?? fecha_pedida`, ambos extremos incluidos).
  - `totalesDe(subtotal, requiereFactura) → { subtotal, iva, total }`.
  - `proponerPago({ forma, requiereFactura, diasCredito, periodo, solicitudes, hoy, periodos = 1 }) → { modo: "calculado"|"manual", unitario, cantidad, folios, esperadas, subtotal, iva, total, fechaLimite, concepto }`.
  - `validarPago(entrada, { requiereFactura, hoy }) → { ok: true, limpio: { concepto, subtotal, iva, monto, periodo_desde, periodo_hasta, fecha_limite, clave_envio, detalle } } | { ok: false, motivo }`.
  - `estadoDePago(pago, hoy) → "pendiente"|"vencido"|"pagado"|"cancelado"|null` (`null` si no es pago).
  - `resumenAbonos(pago, abonos) → { abonado, falta }` (solo abonos `aplicada` con `pago_id === pago.id`).
  - `traslapa({ desde, hasta }, pagos) → pago | null` (ignora cancelados).
  - `mensajePushPago({ id, total, fechaLimite }) → { titulo, cuerpo, datos: { tipo: "pago", id } }`.

- [ ] **Step 1: Escribir `Web/tests/cobro.test.mjs`** con estos casos (valores exactos):
  - `hoyEnReynosa(new Date("2026-12-19T05:30:00Z"))` → `"2026-12-18"`.
  - `validarFormaCobro({ modalidad: "semanal", monto: "1,500.50", recolecciones_semana: 2, forma_pago: "efectivo" })` → `limpio.monto === 1500.5`; `recolecciones_semana: 15` → `ok:false`; `modalidad: "diaria"` → `ok:false`; `nota` de 501 caracteres → `ok:false`.
  - `periodoPorDefecto({ modalidad: "por-recoleccion", ultimoHasta: null, hoy: "2026-12-18" })` → `{ desde: "2026-12-01", hasta: "2026-12-18" }`; con `ultimoHasta: "2026-12-10"` → `desde: "2026-12-11"`; `semanal` desde `2026-12-11` → `hasta: "2026-12-17"`; `quincenal` → `"2026-12-25"`; `mensual` desde `2026-01-31` → `hasta: "2026-02-27"` (un mes menos un día, con fin de mes acotado); `ultimoHasta` ≥ hoy en por-recolección → `desde = hasta = hoy`.
  - `contarCompletadas` con 3 solicitudes (`completada` 2026-12-05, `completada` con `fecha_confirmada` 2026-12-18 y `fecha_pedida` 2026-11-30, `confirmada` 2026-12-06) en `2026-12-01..2026-12-18` → `cantidad: 2`.
  - `proponerPago` por-recolección, `monto: 350`, 4 completadas, `requiereFactura: true`, `diasCredito: 0`, hoy `2026-12-18` → `subtotal 1400, iva 224, total 1624, fechaLimite "2026-12-25"`; mensual `monto 6200`, sin factura, `diasCredito 15` → `total 6200, fechaLimite "2027-01-02"`; `forma: null` → `modo: "manual", subtotal: 0`. `concepto` empieza con `"Servicio de recolección · "`.
  - `validarPago` con `subtotal 0` → `ok:false`; `periodo_desde > periodo_hasta` → `ok:false`; `fecha_limite` antes de hoy → `ok:false`; `clave_envio` no-UUID → `ok:false`; válido con factura → `iva` y `monto` recalculados en el servidor (ignora `iva`/`monto` que mande la pantalla).
  - `estadoDePago({ tipo: "cargo", pago_estado: "pendiente", fecha_limite: "2026-12-17" }, "2026-12-18")` → `"vencido"`; misma con `"2026-12-18"` → `"pendiente"`; abono → `null`.
  - `resumenAbonos({ id: "p", monto: 1160 }, [{ pago_id: "p", estado: "aplicada", monto: 500 }, { pago_id: "p", estado: "por-verificar", monto: 660 }])` → `{ abonado: 500, falta: 660 }`.
  - `traslapa({ desde: "2026-12-10", hasta: "2026-12-20" }, [{ periodo_desde: "2026-12-01", periodo_hasta: "2026-12-10", pago_estado: "pendiente" }])` → ese pago; mismo con `pago_estado: "cancelado"` → `null`.
  - `mensajePushPago({ id: "p", total: 1624, fechaLimite: "2026-12-25" })` → `titulo: "Tienes un pago de $1,624.00"`, `cuerpo` contiene `"25 de diciembre"`, `datos: { tipo: "pago", id: "p" }`.

- [ ] **Step 2: Correr y ver que falla** — Run: `cd Web && node --test tests/cobro.test.mjs` · Expected: FAIL (no existe `../lib/cobro.mjs`).

- [ ] **Step 3: Implementar `Web/lib/cobro.mjs`** con las firmas de arriba. `hoyEnReynosa` con `Intl.DateTimeFormat("en-CA", { timeZone: "America/Matamoros" })`. Las fechas se manejan como texto `AAAA-MM-DD` con aritmética en UTC (`Date.UTC`) para no depender de la zona del servidor. Sin imports de Next ni Supabase.

- [ ] **Step 4: Correr y ver que pasa** — Run: `cd Web && node --test tests/cobro.test.mjs` · Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "cobro.mjs: cálculo y validación de forma de cobro y pagos"`

---

### Task 3: Servidor — `Web/lib/pagos-servidor.mjs` + correo

**Files:**
- Create: `Web/lib/pagos-servidor.mjs`
- Modify: `Web/lib/correo.js` (nueva `correoPagoGenerado`)
- Test: `Web/tests/pagos-servidor.test.mjs` (Supabase falso con el patrón de `tests/clientes-servidor.test.mjs`)

**Interfaces:**
- Consumes: Task 2 completa; `usuariosClienteDe`, `tokensDeUsuarios`, `enviarPush` de `lib/push.mjs`.
- Produces (todas reciben `ctx = { sb, anotar, actor: { id, correo }, deps }` con `deps = { hayResend, correoPagoGenerado, enviarPush, tokensDeUsuarios, usuariosClienteDe, ahora?: () => Date, log? }`; `sb` = llave de servicio; el permiso ya se revisó en la acción):
  - `cobroDeClienteCon(ctx, { clienteId }) → { ok, formas: [...historial desc], vigente, pagos: [...con estado y resumenAbonos], hoy }`.
  - `prepararPagoCon(ctx, { clienteId }) → { ok, propuesta, periodo, traslape: pago|null, cliente: { requiere_factura, dias_credito } }`.
  - `generarPagoCon(ctx, { clienteId, entrada }) → { ok, pago, avisos: { correo: bool, push: number, error?: string }, yaEstaba?: true }`.
  - `reenviarAvisoPagoCon(ctx, { clienteId, pagoId }) → { ok, avisos }`.
  - `marcarPagadoCon(ctx, { clienteId, pagoId, nota }) → { ok, yaEstaba? }` — inserta abono `estado='aplicada'`, `pago_id`, monto = `falta`, concepto `"Pago registrado por la oficina"`, `verificado_por = actor.id`; el trigger de la base lo deja `pagado`.
  - `cancelarPagoCon(ctx, { clienteId, pagoId, motivo }) → { ok }` — solo si `pendiente` y sin abonos aplicados; motivo ≥ 3 caracteres.
  - `correoPagoGenerado({ correo, empresa, concepto, periodo, subtotal, iva, total, fechaLimite, formaPago, enlace }) → Promise` en `lib/correo.js` (mismo estilo que `correoSaldoResuelto`; botón "Ver mi pago" a `${enlace}/portal`).

- [ ] **Step 1: Escribir las pruebas**:
  - `generarPagoCon` inserta `movimientos_saldo` con `tipo:"cargo", estado:"aplicada", pago_estado:"pendiente"`, `monto`/`iva` calculados en el servidor, `enviado_por = actor.id`, y llama `correoPagoGenerado` 1 vez y `enviarPush` 1 vez con `datos.tipo === "pago"`.
  - Mismo `clave_envio` por segunda vez (el falso devuelve error `duplicate key … clave_envio`) → `{ ok: true, yaEstaba: true }`, **sin** segundo correo ni push.
  - Cliente sin correo y `usuariosClienteDe` → `[]` → `ok: true`, `avisos.correo === false`, `avisos.push === 0`, y hace `update` de `aviso_error` = `"No se avisó: el cliente no tiene correo ni app."`.
  - Resend lanza → `ok: true` y `aviso_error` guardado (nunca `ok:false` por un aviso).
  - `cancelarPagoCon` con motivo `"x"` → `ok:false`; sobre un pago con abono aplicado → `ok:false` ("ya tiene pagos aplicados").
  - `marcarPagadoCon` sobre `pagado` → `{ ok: true, yaEstaba: true }` sin insertar.
  - `prepararPagoCon` usa el `periodo_hasta` del último pago **no cancelado** como `ultimoHasta`.

- [ ] **Step 2: Correr y ver que falla** — Run: `cd Web && node --test tests/pagos-servidor.test.mjs` · Expected: FAIL.

- [ ] **Step 3: Implementar `pagos-servidor.mjs` y `correoPagoGenerado`.** Cada operación anota en bitácora (`anotar({ accion: "pago_generado"|"pago_reenviado"|"pago_marcado"|"pago_cancelado", tabla: "movimientos_saldo", registroId, detalle })`). Los pagos de la lista se ordenan: pendientes/vencidos primero por `fecha_limite` asc, luego el resto por `creado` desc.

- [ ] **Step 4: Correr todo** — Run: `cd Web && npm test` · Expected: PASS (todas, viejas y nuevas).

- [ ] **Step 5: Commit** — `git commit -m "Pagos en el servidor: generar, avisar, reenviar, marcar pagado, cancelar"`

---

### Task 4: Panel — acciones, botón Editar y "Forma de cobro"

**Files:**
- Create: `Web/app/acciones-cobro.js`, `Web/components/admin/FichaFormaCobro.js`
- Modify: `Web/app/(admin)/admin/clientes/page.js` (botón Editar + pastilla "Pago vencido"), `Web/app/(admin)/admin/clientes/[id]/page.js` (lee `?editar=1`, monta las secciones), `Web/lib/apps-servidor.js` (`fichaClienteCon` devuelve también `puedeCobrar: puede({rol,permisos},"precios")`)

**Interfaces:**
- Consumes: Task 3 (`cobroDeClienteCon`, etc.), `exigirSeccion` de `lib/permisos-servidor`, `supabaseSesion` de `lib/supabase-sesion`, `supabaseServidor` de `lib/supabase`.
- Produces (`"use server"`, todas devuelven `{ ok, ... } | { ok:false, motivo }`):
  - `cobroDeClienteAccion(clienteId)` — sección `clientes`.
  - `guardarFormaCobroAccion({ clienteId, forma })` — `exigirSeccion("precios")`; inserta con **la sesión del usuario** (`supabaseSesion()`, el RLS decide) tras `validarFormaCobro`; si cambian `requiere_factura` o `dias_credito`, los actualiza en `clientes` en la misma acción (factura con sesión; plazo vía `editarClienteCon`).
  - `prepararPagoAccion(clienteId)`, `generarPagoAccion({ clienteId, entrada })`, `reenviarAvisoPagoAccion({ clienteId, pagoId })` — sección `clientes`.
  - `marcarPagadoAccion({ clienteId, pagoId, nota })`, `cancelarPagoAccion({ clienteId, pagoId, motivo })` — `exigirSeccion("precios")` (dueño siempre pasa).
  - Para `listarClientes()` (pastilla): `datos-clientes.js` agrega `vencidos` por cliente leyendo `movimientos_saldo` con `pago_estado = 'pendiente'` y `fecha_limite < hoyEnReynosa()`.

- [ ] **Step 1:** En `clientes/page.js`, en cada renglón, botón `<Link className="pt-btn" href={`/admin/clientes/${c.uuid}?editar=1`}><PencilSimple /> Editar</Link>` junto a "Precios", y `<span className="pt-badge mal">Pago vencido</span>` bajo el nombre si `c.vencidos > 0`.
- [ ] **Step 2:** En la ficha, `useSearchParams()`: si `editar=1` y ya cargó `f`, abrir Datos en edición una sola vez y hacer `scrollIntoView` de esa tarjeta.
- [ ] **Step 3:** `FichaFormaCobro({ clienteId, cliente, puedeEditar, onCambio })`: vista (monto con "+ IVA" si factura, modalidad, recolecciones/semana, forma de pago, plazo "N días", nota interna en gris) · botón "Editar forma de cobro" solo si `puedeEditar` · formulario (monto, select modalidad, número 0–14, select forma de pago, casilla factura, plazo días, nota) · "Historial" plegable (fecha, quién, monto, modalidad). Sin forma: "Este cliente aún no tiene forma de cobro." + botón capturar.
- [ ] **Step 4:** Verificación manual con `npm run dev` **en segundo plano y oculto** (sin Supabase = modo demostración: las acciones devuelven `demo`), revisar `/admin/clientes` y la ficha con `/browse` o capturas; luego **matar el servidor por su PID**.
  Expected: botón Editar en cada renglón abre la ficha en edición; sección Forma de cobro visible.
- [ ] **Step 5:** `cd Web && npm test && npm run build` · Expected: PASS y build OK.
- [ ] **Step 6: Commit** — `git commit -m "Panel: botón Editar por cliente y forma de cobro en la ficha"`

---

### Task 5: Panel — sección "Pagos" y "Generar pago"

**Files:**
- Create: `Web/components/admin/FichaPagos.js`
- Modify: `Web/app/(admin)/admin/clientes/[id]/page.js` (monta `FichaPagos` debajo de Forma de cobro)

**Interfaces:**
- Consumes: acciones de Task 4; `estadoDePago`, `resumenAbonos`, `MODALIDADES_COBRO`, `FORMAS_PAGO` de `lib/cobro.mjs`.

- [ ] **Step 1:** `FichaPagos({ clienteId, cliente, puedeCobrar })`: lista (folio, concepto, periodo, total, fecha límite, pastilla Pendiente/Vencido en rojo/Pagado/Cancelado, "abonado $X · faltan $Y" si aplica, aviso "No se avisó: …" con botón **Reenviar aviso**) · botones **Marcar pagado** (pide nota opcional) y **Cancelar** (pide motivo) solo si `puedeCobrar` y `pendiente`.
- [ ] **Step 2:** Botón **Generar pago** → llama `prepararPagoAccion` y abre un formulario prellenado: concepto, periodo desde/hasta, número de periodos (solo modalidades fijas), subtotal editable, IVA y total calculados en vivo con `totalesDe`, fecha límite, y a un lado "Esperadas por plan: N · Hechas: M (folios)". Si `traslape`, aviso ámbar "Este periodo se cruza con el pago <folio>". La `clave_envio` se crea con `crypto.randomUUID()` **al abrir** el formulario (no al pulsar) para que un doble clic reuse la misma. Botón "Mandar pago" se deshabilita mientras envía; al terminar muestra "Pago mandado. Se avisó por correo y a N teléfonos." o el aviso de lo que no salió.
- [ ] **Step 3:** Verificación manual igual que Task 4 Step 4 (servidor oculto, matar por PID). Expected: formulario calcula IVA en vivo; doble clic no duplica (en demo, revisar que se llama una sola vez).
- [ ] **Step 4:** `cd Web && npm test && npm run build` · Expected: PASS y build OK.
- [ ] **Step 5: Commit** — `git commit -m "Panel: generar, reenviar, marcar pagado y cancelar pagos"`

---

### Task 6: Portal del cliente + Hold

**Files:**
- Modify: `Web/lib/estado-sistema.js` (texto del Hold), `Web/lib/datos-clientes.js` (`misPagos()`, `miFormaCobro()`, `reportarDeposito` acepta `pagoId`), `Web/app/(portal)/portal/page.js`, `Web/app/(portal)/portal/agregar-saldo/page.js`, `Web/app/(portal)/portal/cuenta/page.js`, `Web/app/(admin)/admin/clientes/page.js` (columna Saldo ya no depende del Hold)
- Create: `Web/components/portal/TarjetaPagos.js`

**Interfaces:**
- Consumes: `estadoDePago`, `resumenAbonos`, `FORMAS_PAGO`, `MODALIDADES_COBRO`, `hoyEnReynosa` de `lib/cobro.mjs`; RPC `mi_forma_cobro()` (Task 1).
- Produces: `misPagos() → [{ id, folio, concepto, total, fecha_limite, periodo_desde, periodo_hasta, estado, abonado, falta }]` (solo `pago_estado` no nulo y ≠ `cancelado`; lee `movimientos_saldo` con la sesión del cliente); `miFormaCobro() → objeto | null`; `reportarDeposito({ ..., pagoId })` manda `pago_id`.

- [ ] **Step 1:** `HOLD.motivo` = `"Estamos afinando la lista general de precios. El cotizador estará disponible muy pronto."` (el test de `estado-sistema` sigue pasando). En portal inicio, agregar-saldo y la columna Saldo de `/admin/clientes`: quitar las condiciones `enHold()` que ocultan **saldo, por pagar y movimientos**; se quedan las del cotizador, `AvisoPrecios` y `/portal/reportes`.
- [ ] **Step 2:** `TarjetaPagos({ pagos })` en el inicio del portal, arriba del saldo, solo si hay pendientes/vencidos: "Tienes un pago pendiente" (o "N pagos pendientes · total $X"), por pago: concepto, total, "vence el 25 de diciembre" (rojo "venció el …" si vencido), "faltan $Y" si hay abono; botón **Pagar** → `/portal/agregar-saldo?pago=<id>`.
- [ ] **Step 3:** En agregar-saldo: select "¿A qué pago corresponde?" (pendientes + "Ninguno / saldo a favor"), prellenado con `?pago=` y monto prellenado con `falta`; se manda `pagoId`.
- [ ] **Step 4:** En Mi cuenta: tarjeta "Cómo se te cobra" con `miFormaCobro()` (monto + "más IVA" si factura, modalidad, recolecciones por semana, forma de pago, plazo). Sin forma: no se muestra.
- [ ] **Step 5:** Verificación manual (servidor oculto, matar por PID) y `cd Web && npm test && npm run build` · Expected: PASS y build OK.
- [ ] **Step 6: Commit** — `git commit -m "Portal: pagos pendientes, pagar un pago, forma de cobro; el Hold ya no oculta el saldo"`

---

### Task 7: Apps iOS y Android (EAS Update)

**Files:**
- Modify (las dos): `App IOS/src/datos-remoto.js` y `App Android/src/datos-remoto.js` (`misPagos()`, `reportarDeposito` con `pagoId`); `App IOS/src/pantallas/Inicio.js` y `App Android/src/pantallas/Inicio.js` (tarjeta + saldo sin Hold); `App IOS/src/pantallas/AgregarSaldo.js` y `App Android/src/pantallas/AgregarSaldo.js` (selector de pago, saldo sin Hold); `App IOS/App.js` y `App Android/App.js` (toque de push `tipo: "pago"` → abre AgregarSaldo con ese pago)
- Create (las dos): `App IOS/src/pagos-logica.mjs` y `App Android/src/pagos-logica.js` — copia de `estadoDePago`, `resumenAbonos` de `Web/lib/cobro.mjs`
- Test: `App IOS/tests/pagos-logica.test.mjs`, `App Android/tests/pagos-logica.test.mjs` (mismos casos de esas dos funciones que en Task 2)

**Interfaces:**
- Consumes: columnas de Task 1; misma forma de `misPagos()` que en Task 6.

- [ ] **Step 1:** Pruebas de `pagos-logica` en las dos apps (copiar los casos de `estadoDePago` y `resumenAbonos` de Task 2) → correr `npm test` en cada app → FAIL.
- [ ] **Step 2:** Crear `pagos-logica` en las dos → `npm test` en cada una → PASS. Si existe una prueba de copias idénticas (`Web/tests/apps-copias.test.mjs`), agregar estos archivos ahí.
- [ ] **Step 3:** Tarjeta de pagos en Inicio (mismo texto que el portal), saldo visible aunque el Hold esté encendido, selector de pago en AgregarSaldo, y en `alTocarNotificacion` de `App.js`: `datos?.tipo === "pago"` → navegar a AgregarSaldo con `pagoId`.
- [ ] **Step 4:** Compatibilidad: confirmar con `git grep` que ninguna consulta de las apps 1.2.0 en tiendas usa `select("*")` sobre `movimientos_saldo` de forma que un cargo nuevo las rompa, y que `saldos_clientes` conserva columnas. `npx expo export` en las dos apps → OK.
- [ ] **Step 5:** `npm test` en `Web/`, `App IOS/`, `App Android/` → PASS.
- [ ] **Step 6: Commit** — `git commit -m "Apps: pagos pendientes, pagar un pago y abrir desde la notificación"`. **No** correr `eas update`: lo autoriza Andrei después del push a main.

---

### Task 8: Cierre — manuales, revisión y entrega

**Files:**
- Modify: el manual del panel / documentos de entregables que describen Clientes y Saldos (buscar con `git grep -l "Agregar saldo\|Saldos de clientes" docs`), `docs/superpowers/specs/2026-12-18-forma-de-cobro-y-pagos-design.md` (anotar desviaciones si las hubo)

- [ ] **Step 1:** Actualizar manuales: cómo capturar la forma de cobro, generar pago, marcar pagado, cancelar; y en el del cliente, cómo pagar un pago.
- [ ] **Step 2:** Verificación completa: `cd Web && npm test && npm run test:db && npm run build`; `npm test` en las dos apps. Expected: todo PASS.
- [ ] **Step 3:** Comprobar que no quedó nada corriendo (servidores `next dev`, navegadores) y matar por PID lo propio.
- [ ] **Step 4:** Commit final y `git push origin forma-cobro` (rama, **no** main) para la vista previa de Vercel.
- [ ] **Step 5:** Entregar a Andrei la lista de salida: (1) correr `Web/db/035-forma-de-cobro.sql` en el SQL Editor de Supabase; (2) probar en la vista previa con un cliente de prueba (forma de cobro → generar pago → verlo en el portal → subir comprobante ligado → aplicarlo en Saldos → pagado); (3) `push <sha>:main`; (4) `eas update` de las dos apps con su OK; (5) capturar la forma de cobro y el correo de 4 Hermanos.
