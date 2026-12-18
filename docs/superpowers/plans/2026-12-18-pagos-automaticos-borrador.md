# Pagos automáticos en borrador — plan de trabajo

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un interruptor por cliente hace que, al terminar cada periodo, se arme solo un borrador de pago que la oficina aprueba (o descarta) antes de que le llegue al cliente.

**Architecture:** Tabla propia `borradores_pago` (migración 036) que el cliente no lee y que no entra al saldo. Una tarea diaria de Vercel (`/api/tareas/borradores-pago`) arma los borradores con funciones puras de `cobro.mjs`. Aprobar reutiliza `generarPagoCon` con `clave_envio = borrador.id`.

**Tech Stack:** Next.js 16 (`Web/`), Supabase Postgres + RLS, `node --test`, PGlite (`npm run test:db`).

**Spec:** `docs/superpowers/specs/2026-12-18-pagos-automaticos-borrador-design.md`

## Global Constraints

- Hora de Reynosa para "hoy": `hoyEnReynosa()` / `hoyDe(deps)`; nunca UTC.
- Cobro **mes vencido**: un borrador solo se arma si `periodo_hasta < hoy`.
- Periodo mensual y por recolección = `finDeMes(desde)` (regla de "Generar pago"); semanal +6; quincenal +14.
- `clave_envio` es UUID → al aprobar se usa `borrador.id`.
- Aprobar/Descartar = sección `clientes`; interruptor = `precios`.
- El cliente nunca lee `borradores_pago`; sin `anon`.
- `Web/lib/cobro.mjs` tiene copias exactas en `App IOS/src/web/cobro.mjs` y `App Android/src/web/cobro.mjs` (cabecera de 2 líneas); `tests/apps-copias.test.mjs` las vigila. Las apps no usan lo nuevo: **no hace falta `eas update`**.
- Textos en español, tono de los existentes. Leer `Web/AGENTS.md` antes de tocar Next.
- Al terminar: no dejar procesos vivos.

## Review Focus

1. La tarea corre dos veces el mismo día (o dos instancias a la vez) → ningún borrador duplicado (único `cliente_id, periodo_desde`; el insert duplicado se cuenta como "omitido", no error).
2. Interruptor apagado meses y vuelto a prender → no arma los meses apagados (`inicio` = mes del último encendido).
3. Aprobar dos veces / doble clic / red caída → un solo pago (`clave_envio = borrador.id` → `yaEstaba`) y el borrador queda `aprobado` con `pago_id`.
4. Un pago manual ya cubre el periodo siguiente → la tarea no arma ese periodo (ultimoHasta toma pagos no cancelados).
5. Editar la forma de cobro (monto) con el interruptor prendido no lo apaga (el formulario manda `automatico`).

---

### Task 1: Migración 036 y candados de base

**Files:**
- Create: `Web/db/036-pagos-automaticos.sql`
- Modify: `Web/tests-db/candados.mjs` (bloque nuevo "29 · 036" tras el de 035)

**Interfaces:**
- Produces: `formas_cobro.automatico boolean not null default false`; `mi_forma_cobro()` sin cambios. Tabla `borradores_pago(id uuid pk default gen_random_uuid(), cliente_id uuid not null → clientes on delete cascade, periodo_desde date, periodo_hasta date (check ≥ desde), modalidad text (mismo check que formas_cobro), subtotal numeric(12,2) ≥0, iva numeric(12,2) ≥0, monto numeric(12,2) ≥0, recolecciones int ≥0 default 0, detalle jsonb default '{}', estado text check in ('por-aprobar','aprobado','descartado') default 'por-aprobar', pago_id uuid → movimientos_saldo, motivo text default '' (≤300), resuelto_por uuid → perfiles, resuelto_en timestamptz, creado timestamptz default now(), unique (cliente_id, periodo_desde))`, índice `(estado, creado)`.
- RLS: `select` → `es_personal()`; `update` → `tiene_permiso('clientes')` con `using (estado = 'por-aprobar')`; sin policy de insert/delete para `authenticated`; `revoke all … from anon`.
- Trigger `borradores_candado` (before update): no cambian `cliente_id, periodo_desde, periodo_hasta, modalidad, subtotal, iva, monto, recolecciones, creado`; `estado` solo de `por-aprobar` a `aprobado` (exige `pago_id` no nulo y que ese pago sea del mismo cliente) o a `descartado` (exige `length(trim(motivo)) > 0`); pone `resuelto_por = auth.uid()`, `resuelto_en = now()`. La llave de servicio (`auth.uid()` nulo) puede insertar ya `descartado` (caso sin recolecciones) — el trigger es solo de update.
- Bitácora: el trigger de bitácora existente se engancha a `borradores_pago` igual que a `formas_cobro` en 035.
- Todo entre `begin;` y `commit;`, re-ejecutable (`if not exists`, `drop … if exists`).

- [ ] **Step 1: Escribir las pruebas de base** (bloque nuevo en `candados.mjs`, insertando el borrador como postgres con `db.query`):
  - `debePasar` dueño y admin (sección clientes) leen `borradores_pago` (1 fila).
  - `debeFallar` cliente, otro y anon leen (0 filas / error).
  - `debeFallar` admin inserta un borrador (sin policy).
  - `debeFallar` duplicado mismo `cliente_id, periodo_desde` (try/catch como el de clave_envio).
  - `debeFallar` dueño cambia `monto`; `debeFallar` descartar sin motivo; `debePasar` admin descarta con motivo; `debeFallar` volver un descartado a `por-aprobar`.
  - `debeFallar` aprobar sin `pago_id`; `debeFallar` aprobar con `pago_id` de otra empresa; `debePasar` aprobar con un pago de `cli1` (usar `PAGO`) → `resuelto_por = U.dueno`.
  - `debeFallar` adminRutas descarta.
  - `debePasar` dueño inserta forma de cobro con `automatico = true`; `igual` default de `automatico` es `false`.
  - `igual` bitácora tiene renglones de `tabla = 'borradores_pago'`.
- [ ] **Step 2:** `cd Web && npm run test:db` → Expected: FALLA (la tabla no existe).
- [ ] **Step 3:** Escribir `036-pagos-automaticos.sql`.
- [ ] **Step 4:** `npm run test:db` → Expected: "✓ TODO BIEN" (y correrlo dos veces la migración sigue bien: el banco ya corre todas; agregar al final `await correr("036 otra vez", …)` como hace la 035 si existe ese patrón; si no, ruling).
- [ ] **Step 5:** Commit "036: borradores de pago y cobro automático".

### Task 2: Cálculo puro en `cobro.mjs`

**Files:**
- Modify: `Web/lib/cobro.mjs`; copias `App IOS/src/web/cobro.mjs`, `App Android/src/web/cobro.mjs`
- Test: `Web/tests/cobro.test.mjs`

**Interfaces:**
- Produces:
  - `validarFormaCobro(...)` acepta `automatico` y devuelve `limpio.automatico: Boolean(automatico)`.
  - `inicioAutomatico(formas) → "YYYY-MM-01" | null`: recorre el historial por `vale_desde` ascendente; toma el renglón donde `automatico` pasó de no-true a true por última vez; devuelve el día 1 de su mes en hora de Reynosa (`fechaDeInstante`). `null` si la vigente no es automática.
  - `siguientePeriodoAuto({ modalidad, ultimoHasta, inicio }) → { desde, hasta }`: `desde = max(sumarDias(ultimoHasta,1), inicio)` (si no hay `ultimoHasta`, `inicio`); `hasta` por modalidad (mensual y por-recoleccion → `finDeMes(desde)`).
  - `periodosPorArmar({ modalidad, ultimoHasta, inicio, hoy, tope = 6 }) → [{desde,hasta}]`: encadena `siguientePeriodoAuto` mientras `hasta < hoy`, máximo `tope`.
  - `ultimoHastaDe(pagos, borradores) → string|null`: mayor `periodo_hasta` de pagos con `pago_estado !== "cancelado"` y de borradores en cualquier estado.

- [ ] **Step 1: Pruebas** (nombres y valores):
  - `validarFormaCobro conserva automatico` → `{…, automatico:true}`; sin campo → `false`.
  - `inicioAutomatico: prendido 18-dic → 2026-12-01`; `apagado en la vigente → null`; `prendido en mar, apagado abr, prendido dic → 2026-12-01`; `editar el monto con el interruptor prendido no mueve el inicio` (renglones mar true, jun true → `2026-03-01`).
  - `siguientePeriodoAuto mensual sin pagos desde 2026-12-01 → 01→31 dic`; `último cerró 2027-01-10 → 11-ene→10-feb`; `inicio posterior al último (apagado meses) → arranca en inicio`; `semanal → +6`; `quincenal → +14`; `por-recoleccion → mes`.
  - `periodosPorArmar hoy 2027-01-01 mensual desde dic → [dic]`; `hoy 2026-12-31 → []` (el periodo no terminó); `semanal atrasado 3 semanas → 3`; `tope 6`.
  - `ultimoHastaDe ignora pagos cancelados y cuenta borradores descartados`.
- [ ] **Step 2:** `npm test` → FALLA por funciones no definidas.
- [ ] **Step 3:** Implementar; copiar a las dos apps conservando su cabecera de 2 líneas.
- [ ] **Step 4:** `npm test` (Web) → todo verde, incluido `apps-copias`.
- [ ] **Step 5:** Commit "Cobro automático: periodos por armar".

### Task 3: Servidor de borradores

**Files:**
- Create: `Web/lib/borradores-servidor.mjs`, `Web/tests/borradores-servidor.test.mjs`
- Create: `Web/tests/_supabase-falso.mjs` (mover `falso()` de `pagos-servidor.test.mjs` y reimportarlo allá; agregar `upsert` no hace falta)
- Modify: `Web/lib/correo.js` (`correoBorradoresListos({ n, clientes })` → a `CORREO_AVISOS`, botón a `/admin/saldos`), `Web/lib/pagos-servidor.mjs` (exportar `leerCliente`, `formasDe`, `pagosDe` si no lo están; `prepararPagoCon` acepta `borradorId`)
- Modify: `Web/lib/bitacora.js` (`borrador_aprobado: "Aprobó un pago automático"`, `borrador_descartado: "Descartó un pago automático"`, `borradores_armados: "Se armaron pagos automáticos por aprobar"`)

**Interfaces:**
- Consumes: Task 2; `generarPagoCon(ctx,{clienteId, entrada})`, `proponerPago`, `formaVigente`, `hoyDe`.
- Produces:
  - `armarBorradoresCon({ sb, anotar, deps }) → { ok, creados:[{cliente, periodo, monto}], omitidos, errores }`. Lee clientes activos (`estado` activo, como lo use `listarClientes`), `formas_cobro`, pagos (`movimientos_saldo` con `pago_estado` no nulo) y `borradores_pago`; por cliente con vigente `automatico && monto > 0`: `periodosPorArmar`, cuenta solicitudes completadas (misma consulta que `prepararPagoCon`), `proponerPago` (sin fecha límite), inserta; si `modalidad === "por-recoleccion"` y `cantidad === 0` → inserta `estado:'descartado', motivo:'Sin recolecciones en el periodo'`. Error de único → `omitidos++`. Si `creados` (por aprobar) > 0: `deps.correoBorradoresListos`, push a `deps.usuariosOficina` → `tokensDeUsuarios` → `enviarPush({ titulo:"Pagos por aprobar", cuerpo:"Hay N pagos automáticos esperando tu revisión.", datos:{ tipo:"borradores" } })`; anota `borradores_armados`. Nunca lanza.
  - `listarBorradoresCon({ sb }) → { ok, borradores:[{…fila, cliente:{id, folio, empresa, activo}}] }` solo `por-aprobar`, más viejo primero.
  - `descartarBorradorCon(ctx, { borradorId, motivo })` → motivo obligatorio (≤300); update; anota `borrador_descartado`.
  - `aprobarBorradorCon(ctx, { borradorId, entrada })` → lee borrador; si `aprobado` → `{ ok:true, yaEstaba:true }`; si `descartado` → error; `generarPagoCon` con `entrada.clave_envio = borrador.id`, periodo del borrador; luego update `estado:'aprobado', pago_id`; anota `borrador_aprobado`.
  - `prepararPagoCon(ctx, { clienteId, borradorId })`: con `borradorId`, `periodo` = el del borrador, `propuesta.subtotal` = `borrador.subtotal`, y devuelve `borrador` + `cambioForma: { antes, ahora } | null` (si la forma vigente cambió de monto/modalidad después de `borrador.creado`, `propuesta.subtotal` = el recalculado y `antes` = el del borrador).

- [ ] **Step 1: Pruebas** (`borradores-servidor.test.mjs`, hoy = `2027-01-01` Reynosa):
  - `arma el borrador de diciembre de un mensual prendido` (monto 1000, factura → subtotal 1000, iva 160, monto 1160).
  - `no arma nada si el interruptor está apagado`; `ni a un cliente inactivo`; `ni si un pago manual ya cubrió diciembre`.
  - `correr dos veces no duplica` (error de único simulado en el 2.º insert → omitidos 1, creados 0, sin aviso).
  - `por recolección sin recolecciones queda descartado y no avisa`.
  - `avisa a la oficina una vez con el número de borradores`.
  - `un cliente que falla no detiene a los demás`.
  - `aprobar crea el pago con clave = borrador.id y marca aprobado con pago_id`; `aprobar dos veces no crea otro pago`; `aprobar un descartado se niega`.
  - `descartar pide motivo`.
  - `prepararPagoCon con borrador avisa si cambió la forma de cobro`.
- [ ] **Step 2:** `npm test` → FALLA.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npm test` → verde (incluye `pagos-servidor` tras mover `falso`).
- [ ] **Step 5:** Commit "Borradores: armar, aprobar y descartar".

### Task 4: Tarea diaria y acciones

**Files:**
- Create: `Web/app/api/tareas/borradores-pago/route.js` (mismo candado `CRON_SECRET` y modo demo que `purgar-empleo`; `supabaseServidor()`; `anotar: registrar`; responde el resultado de `armarBorradoresCon`)
- Modify: `Web/vercel.json` → agregar `{ "path": "/api/tareas/borradores-pago", "schedule": "0 12 * * *" }`
- Modify: `Web/app/acciones-cobro.js` → `listarBorradoresAccion()` y `descartarBorradorAccion`, `aprobarBorradorAccion`, `prepararPagoAccion(clienteId, borradorId?)`, todas con `puerta("clientes")`; `guardarFormaCobroAccion` pasa `automatico`.
- Test: `Web/tests/borradores-ruta.test.mjs` (lee el código fuente como `pagos-cancelados.test.mjs`: la ruta exige `CRON_SECRET` y compara `Bearer`; `vercel.json` trae la tarea a las 12 UTC).

- [ ] **Step 1:** Prueba → **Step 2:** FALLA → **Step 3:** implementar → **Step 4:** `npm test` verde y `npm run build` OK → **Step 5:** Commit "Tarea diaria de pagos automáticos".

### Task 5: Panel

**Files:**
- Modify: `Web/components/admin/FichaFormaCobro.js` — casilla "Armar el pago solo al terminar cada periodo (queda en borrador para aprobar)" dentro del editor; el estado inicial sale de `vigente.automatico`; se manda siempre en `guardarFormaCobroAccion`; en la vista, línea "Pago automático: Sí, en borrador / No". Deshabilitada si monto 0.
- Modify: `Web/components/admin/FichaPagos.js` — arriba de la lista, borradores `por-aprobar` del cliente (de `cobroDeClienteCon`, que suma `borradores`) con **Revisar y aprobar** (abre el cuadro de Generar pago con `prepararPagoAccion(cliente.id, borrador.id)`, `clave_envio = borrador.id`, y manda con `aprobarBorradorAccion`) y **Descartar** (pide motivo). Muestra el aviso `cambioForma`. Abre solo con `?borrador=<id>`.
- Modify: `Web/lib/pagos-servidor.mjs` `cobroDeClienteCon` → incluye `borradores` por aprobar del cliente.
- Modify: `Web/app/(admin)/admin/saldos/page.js` — tarjeta "Pagos por aprobar (N)" arriba: cliente, periodo, recolecciones, monto, etiqueta "Cliente inactivo"; **Revisar y aprobar** = enlace a `/admin/clientes/<id>?borrador=<borradorId>`; **Descartar** con motivo; sin permiso `clientes` (la acción responde error) se ve sin botones.
- Modify: `Web/app/(admin)/admin/page.js` — si N > 0, tarjeta "N pagos por aprobar" con enlace a `/admin/saldos`.

- [ ] **Step 1:** Prueba en `pagos-servidor.test.mjs`: `cobroDeClienteCon trae los borradores por aprobar del cliente` → FALLA → implementar → verde.
- [ ] **Step 2:** UI; `npm run build` OK; revisar en `npm run dev` (oculto, por PID) que las tres pantallas cargan en modo demostración sin errores de consola; matar el proceso.
- [ ] **Step 3:** Commit "Panel: pagos por aprobar".

### Task 6: Manual, verificación y entrega

**Files:** `docs/manual-empresa.md` (sección "Pagos automáticos").

- [ ] **Step 1:** Manual.
- [ ] **Step 2:** `npm test`, `npm run test:db`, `npm run build` en Web; `npm test` en las dos apps (solo cambia la copia de `cobro.mjs`) → mismos resultados que antes (la única falla conocida es la del gafete).
- [ ] **Step 3:** Commit, revisión final de toda la rama, correcciones, `git push origin forma-cobro`.
- [ ] **Step 4:** Lista para Andrei: correr 036 en Supabase **antes** del push a main; confirmar que `CRON_SECRET` existe en Vercel (ya lo usa `purgar-empleo`); probar en la vista previa; push a main; prender el interruptor a 4 Hermanos.
