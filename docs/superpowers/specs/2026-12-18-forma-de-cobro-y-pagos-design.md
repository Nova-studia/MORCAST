# Forma de cobro por cliente + "Generar pago" — diseño

Fecha: 18-dic-2026 · Pedido de Andrei · Rama `forma-cobro` (worktree `C:\Users\PC\morcast-wt\forma-cobro`, sobre origin/main 5e41c69)

## Por qué

Morcast va a empezar a dar acceso al portal a sus clientes y a usarlo de verdad.
La empresa cobra distinto a cada cliente ("unos son por recolección, otros por mes,
otros por semana, unos se facturan, otros son dinero efectivo", 7-oct). Hoy:

- La oficina no encuentra dónde capturar un correo que le dieron (ej. **4 Hermanos**,
  que no tenía). La ficha del cliente con "Editar" ya existe, pero solo se abre
  pulsando el nombre de la empresa en la lista y nadie lo nota.
- No hay dónde anotar **cuánto se le cobra a cada cliente, cada cuánto paga y
  cuántas recolecciones le hacen por semana**. El cajón "Precios" (db/027) guarda
  un precio especial por *concepto del catálogo*, que no es como piensa la oficina.
- No hay forma de **mandarle un pago al cliente**: un monto con fecha límite que
  le llegue y que vea en su portal.

Esto es además la base del ciclo de saldo mensual (pendiente desde agosto): primero
cada cliente tiene su forma de cobro y los pagos se generan a mano; después se
podrán generar solos.

## Metas

1. Botón **Editar** visible en cada renglón de `/admin/clientes` que abre la ficha
   con los datos ya en modo edición (correo, teléfono, contacto, RFC, crédito, nota).
2. Sección **Forma de cobro** en la ficha del cliente:
   - **Monto** (sin IVA, en pesos).
   - **Cómo se cobra** (modalidad): por recolección · semanal · quincenal · mensual.
   - **Recolecciones por semana** (entero, 0–14; 0 = solo cuando lo pide).
   - **¿Requiere factura?** (ya existe: `clientes.requiere_factura`; se muestra y
     edita aquí también, mismo candado).
   - **Forma de pago**: transferencia · efectivo · cualquiera.
   - **Plazo para pagar (días)**: es el `dias_credito` que ya existe; aquí se rotula así.
   - **Nota** libre (ej. "paga los viernes en efectivo al chofer").
   - Historial: cada cambio es un renglón nuevo con fecha y quién lo hizo
     (mismo patrón de solo-inserción que `precios`).
3. Botón **Generar pago** en la ficha:
   - Propone periodo, monto e IVA a partir de la forma de cobro vigente (cálculo abajo).
   - La oficina puede corregir monto, periodo, fecha límite y concepto antes de mandar.
   - Al mandar: se crea el cargo, le llega **correo** y **notificación al teléfono**
     a los usuarios del cliente, y lo ve en su **portal** como "Pago pendiente" con
     fecha límite.
4. Lista **Pagos** en la ficha: pendientes, vencidos (pendiente con fecha límite
   pasada), pagados y cancelados; con **Marcar pagado** (efectivo / ya se vio el
   depósito) y **Cancelar** (mandado por error, con motivo).
5. Portal del cliente:
   - En el inicio, tarjeta **"Tienes un pago pendiente"** (monto, concepto, fecha
     límite; en rojo si venció) con botón **Pagar** → `/portal/agregar-saldo`.
   - En `/portal/agregar-saldo`, al subir un comprobante puede elegir **a qué pago**
     corresponde (prellenado si viene del botón Pagar). Cuando la oficina **aplica**
     ese depósito en `/admin/saldos`, el pago queda **pagado** solo.
6. Apps (iOS y Android): tarjeta de pago pendiente en Inicio del cliente, por
   **EAS Update** (solo JS; sin build nuevo). La notificación push abre la app.

## No metas (por ahora)

- Generar pagos automáticos cada mes / recordatorios programados antes del
  vencimiento / suspender por falta de pago → es el **ciclo de saldo mensual**,
  siguiente proyecto, que se apoya en esto.
- Marcar atrasados con "Contactar" en `/admin/saldos` (también del ciclo mensual).
- Facturación electrónica (CFDI). Solo se marca si requiere factura y se suma el IVA.
- Pagos en línea (tarjeta/OXXO). El flujo sigue siendo: transfiere/paga y sube comprobante,
  o paga en efectivo y la oficina lo marca.
- Tocar el catálogo de Precios (db/027) o el cotizador: siguen como están.

## Anti-metas (sería un fracaso aunque funcione)

- Que un cliente vea la forma de cobro o los pagos de **otro** cliente.
- Que un pago mandado por error no se pueda deshacer, o que borrarlo borre el rastro:
  se **cancela** con motivo, nunca se borra; el saldo deja de contarlo.
- Que se cobre dos veces la misma recolección por traslapar periodos sin aviso.
- Que alguien sin permiso cambie cuánto se le cobra a un cliente.
- Que el correo o la notificación salgan dos veces por un doble clic.

## Restricciones (del proyecto)

- Next.js en `Web/` (Vercel, despliega de `main` de Nova-studia/MORCAST), Supabase
  (Postgres + RLS), apps Expo en `App IOS/` y `App Android/` (código casi gemelo).
- Las migraciones van en `Web/db/NNN-*.sql`; la siguiente es **035**. Claude no
  puede leer ni escribir producción: **Andrei corre la 035 en Supabase ANTES del
  push a main**, con un script `correr-035.cjs` (patrón de `correr-027.cjs`, usa `pg`).
- Claude no hace `git push` a main: lo autoriza Andrei; antes, vista previa de Vercel.
- Patrón de la casa: lógica pura en `Web/lib/*.mjs` probada con `node --test`;
  acciones de servidor en `Web/app/acciones-*.js` con `exigirPersonal(seccion)`;
  pantallas que solo pintan. La base decide permisos (RLS + triggers) además del servidor.
- Dinero: `numeric(12,2)`; IVA 16 % **solo** si `requiere_factura` (función
  `iva_de_cliente` de db/027 es la fuente). Montos se capturan **sin IVA**.
- Bitácora: triggers `bitacora_desde_la_base()` en tablas nuevas.
- Correo con Resend (`lib/correo.js`), push con Expo (`lib/push.mjs`:
  `usuariosClienteDe` + `tokensDeUsuarios` + `enviarPush`, nunca lanza).
- Las apps 1.2.0 están en tiendas; leer `morcast-apps-al-100` antes de `eas update`.
- Cuentas `es_prueba` (MOR-DEMO-*, revisores de Apple/Google) no cuentan en totales.

## Enfoques considerados

- **A) Forma de cobro propia de cada cliente + "Generar pago" como cargo — ELEGIDO por Andrei (18-dic).**
  Una forma de cobro por cliente (monto, modalidad, recolecciones/semana, factura,
  forma de pago, plazo) con historial; el pago es un cargo en `movimientos_saldo`
  con fecha límite, que reutiliza la vista de saldo, el portal de comprobantes y
  la verificación que ya existen. Es como piensa la oficina y deja la base para el
  ciclo mensual automático.
- B) Usar el catálogo de Precios por concepto (db/027) y sumar conceptos × recolecciones.
  Más exacto por tipo de servicio, pero depende de capturar la lista completa y cada
  cliente tendría varios renglones; más lento de operar. Descartado.
- C) Pago 100 % a mano (monto y fecha cada vez, sin forma de cobro). Rápido de hacer
  pero no estima nada ni sirve al ciclo mensual. Descartado.

## Diseño

### Datos (migración 035)

**`formas_cobro`** (solo inserción, como `precios`):
`id, cliente_id → clientes (on delete cascade), modalidad ('por-recoleccion','semanal','quincenal','mensual'),
monto numeric(12,2) >= 0, recolecciones_semana int 0–14, forma_pago ('transferencia','efectivo','cualquiera'),
nota text, vale_desde timestamptz default now(), creado_por → perfiles, creado`.
Vigente = la más reciente con `vale_desde <= now()`. Trigger que impide update/delete
(salvo cascada, igual que `precios_no_se_tocan`). RLS: lee personal o el propio cliente
(el cliente ve su forma de cobro en "Mi cuenta"); inserta solo `tiene_permiso('precios')`.
Plazo y factura **no** se duplican: siguen en `clientes.dias_credito` y `clientes.requiere_factura`.

**`movimientos_saldo`** (cargos = pagos generados), columnas nuevas:
`fecha_limite date, periodo_desde date, periodo_hasta date, subtotal numeric(12,2), iva numeric(12,2),
detalle jsonb (cómo se calculó: modalidad, monto unitario, recolecciones contadas, folios),
pago_estado text ('pendiente','pagado','cancelado') — solo en cargos generados,
pagado_en timestamptz, pagado_por → perfiles, cancelado_motivo text,
enviado_por → perfiles, clave_envio uuid unique (idempotencia del doble clic),
pago_id uuid → movimientos_saldo (en abonos: a qué pago corresponde)`.
`monto` del cargo = subtotal + iva. Vencido **no** se guarda: se deriva
(`pago_estado = 'pendiente' and fecha_limite < hoy`, hora de Reynosa).
La vista `saldos_clientes` excluye cargos `cancelado`.
Al **aplicar** un abono con `pago_id` (`saldos-resolver.mjs`), ese cargo pasa a `pagado`.
RLS: el cliente lee sus cargos; solo el personal con sección `clientes` crea/marca/cancela.

### Cálculo del pago propuesto (`Web/lib/cobro.mjs`, puro y probado)

- **Periodo por defecto**: desde el día siguiente al `periodo_hasta` del último pago no
  cancelado del cliente (o el día 1 del mes en curso si no hay) hasta hoy; en semanal /
  quincenal / mensual, la duración natural (7 / 15 días / mes calendario) desde ese inicio.
- **Por recolección**: monto × solicitudes `completada` del cliente cuya fecha
  (`fecha_confirmada`, o `fecha_pedida` si no hay) cae en el periodo; se listan los folios.
  Regla de Andrei (26-ago): lo recolectado después del periodo ya cobrado va al siguiente.
- **Semanal / quincenal / mensual**: monto fijo por periodo (1 periodo; se puede escribir otro número).
- Se muestra a un lado lo esperado por plan (recolecciones/semana × semanas) contra lo real, solo informativo.
- **IVA** 16 % si `requiere_factura`; total = subtotal + IVA, redondeo a centavos.
- **Fecha límite** por defecto = hoy + `dias_credito` (si es 0, hoy + 7 — decisión de Claude).
- **Concepto** por defecto: "Servicio de recolección · <periodo legible>".
- Si el periodo **se traslapa** con otro pago no cancelado, aviso amarillo antes de mandar.

### Panel

- `/admin/clientes`: botón **Editar** por renglón → `/admin/clientes/<id>?editar=1` (abre Datos en edición).
  En el renglón, una pastilla si tiene pago **vencido**.
- Ficha `/admin/clientes/[id]`: secciones Estado · Datos · **Forma de cobro** (ver / editar / historial)
  · **Pagos** (Generar pago, lista, Marcar pagado, Cancelar) · Puntos · Usuarios · historial.
  Sin forma de cobro capturada, "Generar pago" sigue disponible en modo manual.
- Permisos: editar forma de cobro = permiso `precios` (dueño o a quien se lo dé); generar /
  marcar / cancelar pagos = sección `clientes`.

### Lo que le llega al cliente

- **Correo** `correoPagoGenerado` (empresa, concepto, periodo, subtotal, IVA, total, fecha límite,
  cómo pagar, botón al portal). Solo al correo del cliente (`clientes.correo`) y a sus usuarios con acceso.
- **Push** a los usuarios del cliente: "Tienes un pago de $X · vence <fecha>".
- **Portal**: tarjeta en inicio + selector de pago en Agregar saldo; "Mi cuenta" muestra su forma de cobro.
- Si un envío falla (sin correo, Resend caído), el pago **sí** se crea y la ficha dice qué no salió.

### Hold

`HOLD.activo = true` hoy oculta todas las cifras al cliente ("Todavía no se generan cobros").
**Decisión de Andrei (18-dic): opción A.** Los pagos generados, el saldo y la forma de cobro del
cliente **se muestran aunque el Hold siga encendido** (portal y apps). El Hold queda solo para el
cotizador y la lista general de precios (cotizador, PDF de cotización, aviso de precios del catálogo).
El texto del Hold deja de decir "Todavía no se generan cobros" (p. ej. "Estamos afinando la lista
general de precios; el cotizador estará disponible pronto."). En las apps, el Hold que llega por
`/api/app/precios` sigue aplicando solo al cotizador; la tarjeta de pago no lo consulta.

### Decisiones tomadas tras la revisión (decisión de Claude, Andrei puede corregir)

1. **Qué es el saldo.** Cuenta corriente: saldo = abonos aplicados − cargos no cancelados
   (la vista ya lo calcula así). Un pago generado es un cargo; mientras no se pague, el saldo
   queda negativo = lo que debe. Hoy no existe ningún cargo real en la base (solo datos de muestra
   en `portal-datos.js` / `cuenta-muestra.js`), así que no hay convivencia que resolver.
2. **Los cargos generados nacen con `estado = 'aplicada'`** (cuentan en el saldo) y
   `pago_estado = 'pendiente'`. `pago_estado` null = movimiento de antes (abonos y cualquier cargo viejo).
3. **Marcar pagado** (efectivo o depósito visto) crea un **abono aplicado** ligado (`pago_id`) por el
   monto que falte, con concepto "Pago en efectivo"/"Pago registrado por la oficina", y deja el cargo
   `pagado`. Así el saldo vuelve a cuadrar.
4. **Quién.** Generar pago y reenviar aviso: personal con sección `clientes`. **Marcar pagado y
   cancelar: solo el dueño** (o quien tenga permiso `precios`), igual que hoy aplicar depósitos es solo
   del dueño (`movimientos_verifica_dueno`). La 035 ajusta RLS/trigger para que la base lo exija
   columna por columna; el insert de cargos se limita a `puede_seccion('clientes')`.
5. **Pagos parciales.** Un depósito se liga a **un** pago. El pago queda `pagado` cuando la suma de
   abonos aplicados ligados ≥ su monto; si es menor, sigue pendiente y muestra "abonado $X · faltan $Y".
   Lo que sobre queda como saldo a favor.
6. **Periodo.** "Hasta hoy" incluye hoy (hora de Reynosa). `fecha_pedida` es NOT NULL, así que toda
   solicitud completada tiene fecha. Los pagos cancelados no cuentan: su periodo se puede volver a
   cobrar (para eso se cancela). El traslape **solo avisa**, no bloquea.
7. **Varios pagos pendientes** a la vez están permitidos; la tarjeta del portal/app muestra el total
   pendiente y la lista (el más próximo a vencer primero).
8. **Reenviar aviso**: botón por pago pendiente (vuelve a mandar correo + push, no crea cargo). La ficha
   guarda cuándo se avisó y qué falló.
9. **Nota interna vs. lo que ve el cliente.** `formas_cobro.nota` es interna. El cliente ve su forma de
   cobro (monto, modalidad, recolecciones/semana, forma de pago, plazo, factura) por una función
   `security definer` que omite la nota; la tabla queda solo para personal.
10. **Apps.** Leen los pagos de Supabase directo como ya leen `movimientos_saldo` (`datos-remoto.js`);
    el push lleva `{ pantalla: 'saldo' }`. Antes del `eas update` se comprueba que 1.2.0 no se rompe
    con cargos nuevos (columnas explícitas en sus consultas) — ver memoria `morcast-apps-al-100`.

## Lo que queda al constructor

Nombres de funciones y componentes, orden de tareas, forma exacta de las pantallas dentro
del estilo `pt-*` existente, textos finales del correo, pruebas (lógica de `cobro.mjs`
completa, acciones con piezas de mentira como las demás).

## Preguntas abiertas para Andrei

Ninguna. El Hold se decidió (opción A, arriba); las decisiones menores están en
"Decisiones tomadas tras la revisión" para que Andrei las revise.
