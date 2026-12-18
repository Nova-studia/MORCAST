# Pagos automáticos en borrador — diseño

Fecha: 18-dic-2026 · Rama: `forma-cobro` (sobre main `ff5e655`) · Migración: **036**

## Intención

Andrei: "que los pagos se generen solos cada mes (con opción de activar y
desactivar) porque a lo mejor hay clientes que sí pagan la misma cantidad por
mes y otros no". Eligió **borrador**: el sistema arma el pago y la oficina lo
aprueba "monto por monto" antes de que le llegue al cliente. A todos se les
cobra **mes vencido**: "primero se da el servicio y después se procede al pago".

Éxito: cada día 1 (o al cerrar el periodo de cada cliente) la oficina abre una
lista, revisa, corrige si hace falta y aprueba; nadie tiene que acordarse de
qué clientes cobrar.

## Metas / no metas / anti-metas

- **Metas:** interruptor por cliente; borrador al terminar cada periodo; lista
  "Pagos por aprobar"; aprobar (con monto y fecha límite editables) = mismo
  pago y mismo aviso que "Generar pago"; descartar con motivo; aviso a la
  oficina cuando hay borradores nuevos.
- **No metas (después):** mandar sin aprobar; recordatorios antes del
  vencimiento; cambios en las apps (el cliente nunca ve borradores).
- **Anti-metas:** que un borrador llegue al cliente o mueva su saldo; cobrar
  dos veces el mismo periodo; que una tarea repetida o atrasada duplique
  borradores.

## Enfoques (Andrei eligió A)

- **A) Tabla propia de borradores + tarea diaria de Vercel.** El cliente no
  puede leerla y no entra al saldo. Aprobar reutiliza `generarPagoCon`. Mismo
  patrón que la tarea `purgar-empleo`. ✅
- B) Borrador como fila de `movimientos_saldo` "sin mandar": menos código, pero
  esa tabla la leen el portal, las dos apps y la vista de saldo; un descuido =
  cobro que nadie aprobó.
- C) Generación dentro de Postgres (pg_cron): no puede mandar el aviso y sería
  la única pieza programada fuera de Vercel.

## Diseño

### Base (036)

- `formas_cobro.automatico boolean not null default false`. Como la tabla es
  de historial (solo inserts), prender o apagar = renglón nuevo con los mismos
  datos: queda quién y cuándo lo cambió.
- Tabla `borradores_pago`: `id uuid`, `cliente_id` (cascade), `periodo_desde`,
  `periodo_hasta`, `modalidad`, `subtotal`, `iva`, `monto`, `recolecciones`
  (int), `detalle`, `estado` (`por-aprobar` | `aprobado` | `descartado`),
  `pago_id` → `movimientos_saldo`, `motivo` (descarte), `resuelto_por`,
  `resuelto_en`, `creado`. **Único (`cliente_id`, `periodo_desde`)**: la tarea
  puede correr dos veces sin duplicar.
- RLS: solo personal lee; actualizar solo con permiso `clientes` y solo desde
  `por-aprobar`; insertar solo la llave de servicio (la tarea). Sin `anon`.
  Candado: monto/periodo no cambian una vez resuelto.

### Cálculo (puro, en `cobro.mjs`, con pruebas)

- `siguientePeriodoAuto({ modalidad, ultimoHasta, inicio })`:
  `desde` = día siguiente de `ultimoHasta`; si no hay, `inicio`.
  Mensual y **por recolección → un mes** con la misma regla que ya usa
  "Generar pago" (`finDeMes`: de `desde` al mismo día del mes siguiente menos
  uno; si arranca el día 1, es el mes calendario); semanal +6; quincenal +14.
  Así un cliente cuyo último pago manual cerró el día 10 sigue en ciclos del
  11 al 10, siempre con el monto completo, sin prorrateos.
- `ultimoHasta` = el mayor `periodo_hasta` entre pagos no cancelados **y**
  borradores en cualquier estado (un descartado no se vuelve a armar).
- `inicio` = día 1 del mes en que se prendió el interruptor **por última vez**
  (el renglón de `formas_cobro` con `automatico = true` más reciente cuyo
  renglón anterior tenía `false`, o el primero). `desde` = el mayor entre
  "día siguiente de `ultimoHasta`" e `inicio`: si estuvo apagado meses, al
  prenderlo no se arman los meses en que estuvo apagado.
- Se arma solo si `hasta < hoy` (Reynosa): el periodo ya terminó. Si la tarea
  se atrasó, arma todos los periodos cerrados pendientes (tope 6 por cliente
  por corrida).
- **Por recolección con 0 completadas:** el borrador se guarda ya
  `descartado` con motivo "Sin recolecciones en el periodo". Consume el
  periodo, no estorba en la lista y queda en el historial.
- Monto: `proponerPago` (el mismo de "Generar pago": por recolección = monto ×
  completadas del periodo; fijo = monto; + IVA si factura).

### Tarea diaria

- `GET /api/tareas/borradores-pago`, `Bearer CRON_SECRET` (igual que
  `purgar-empleo`), en `vercel.json` a las **12:00 UTC (6 am Reynosa)**.
- Clientes **activos** (los inactivos se saltan; sus borradores ya armados
  siguen en la lista con la etiqueta "Cliente inactivo") cuya forma vigente tiene `automatico = true` y monto > 0.
- Si armó ≥1: push a la oficina (`usuariosOficina`) y correo a `CORREO_AVISOS`
  ("Hay N pagos por aprobar"). Devuelve `{ ok, creados, omitidos, errores }`;
  un cliente con error no detiene a los demás.

### Panel

- **Forma de cobro** (ficha): interruptor "Armar el pago solo al terminar cada
  periodo (queda en borrador para aprobar)". Mismo permiso que editar la forma
  (`precios`). Si no hay forma de cobro o el monto es 0, deshabilitado.
- **Permisos:** ver la lista = quien entra a Saldos; **Aprobar y Descartar =
  permiso `clientes`** (el mismo de "Generar pago"); sin él, la lista se ve sin
  botones. El interruptor = permiso `precios` (el de editar la forma de cobro).
  La RLS de `borradores_pago` sigue esto: lee el personal, actualiza
  `tiene_permiso('clientes')`.
- **Saldos de clientes**: sección arriba "Pagos por aprobar (N)": cliente,
  periodo, recolecciones, monto. **Aprobar** abre el mismo cuadro de "Generar
  pago" prellenado (subtotal y detalle editables; el IVA se recalcula como hoy
  según factura, no se escribe a mano; fecha límite = hoy + plazo
  del cliente, recalculada el día que se aprueba). **Descartar** pide motivo.
- Ficha del cliente: en Pagos, línea "Borrador por aprobar" con los mismos
  botones.
- Inicio del panel: tarjeta/contador "N pagos por aprobar" que lleva a Saldos.

### Aprobar

`aprobarBorradorCon(ctx, { borradorId, entrada })`: valida que siga
`por-aprobar`, llama `generarPagoCon` con `clave_envio = borrador.id` (si se
repite, `yaEstaba`, no duplica), luego marca `aprobado` + `pago_id`. Si el
periodo se traslapa con un pago ya hecho a mano, avisa (no bloquea), igual que
hoy. Si la forma de cobro cambió después de armar el borrador, el cuadro lo
avisa ("La forma de cobro cambió: antes $X, ahora $Y") y propone el monto
nuevo; el borrador guarda lo que se calculó. Si el pago aprobado se cancela
después, el periodo **no** se vuelve a armar solo: se cobra con "Generar
pago" a mano (que ya propone ese periodo porque ignora los cancelados).
Bitácora: `borrador_aprobado`, `borrador_descartado`,
`cobro_automatico_cambiado`.

## Decisiones mías (Andrei puede corregir)

1. El interruptor sirve para cualquier modalidad; por recolección se agrupa por
   mes calendario.
2. La fecha límite se calcula al aprobar, no al armar el borrador.
3. Las recolecciones se cuentan al armar el borrador; si se confirma una tarde,
   se corrige el monto a mano al aprobar.
4. Apagar el interruptor no borra los borradores ya armados.
5. Aviso a la oficina por push (dueño y admin) + correo a contacto@morcast.mx.
6. Periodo mensual = la misma regla de "Generar pago" (sin prorrateos).
7. Al volver a prender el interruptor no se cobran los meses en que estuvo
   apagado.
8. Por recolección sin recolecciones: borrador ya descartado, no aparece en la
   lista.
9. Aprobar/Descartar = permiso `clientes`; interruptor = `precios`.
10. IVA no editable a mano (se recalcula); el subtotal sí.
11. Cliente inactivo: la tarea lo salta; sus borradores pendientes se ven
    marcados.
12. Un pago aprobado y luego cancelado no se vuelve a armar solo.

## Lo que queda al constructor

Textos exactos de los botones, orden de la lista, forma del contador en el
inicio, nombres internos de funciones de servidor siguiendo `*Con(ctx)`.
