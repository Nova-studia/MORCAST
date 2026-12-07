-- =====================================================================
--  034 · CHIP EXTRA POR GAFETE (7-dic-2026)
--  Se corre DESPUÉS de 033.
--
--  Morcast pidió una tarjeta de repuesto por empleado (por si se pierde la
--  otra), impresa igual y con el chip grabado con el MISMO enlace
--  (/g/<código>). Cada chip tiene su propia serie, así que el gafete ahora
--  guarda hasta dos:
--
--  · `gafetes.chip_serie`   el chip principal (ya existía, db/033).
--  · `gafetes.chip_serie_2` el chip extra. Se guarda solo la primera vez que
--    el empleado vincula su teléfono acercando ESE chip (en la app: Mi cuenta
--    → Volver a vincular mi gafete). Vincular exige la sesión de su cuenta.
--
--  El panel (Personal → ficha → Chips del gafete) quita cualquiera de los dos
--  si se pierde esa tarjeta. Sin políticas nuevas: igual que db/033, lee y
--  escribe solo el servidor con la llave de servicio.
--
--  Compatible con lo que hay en producción: la web vieja ignora la columna.
-- =====================================================================
begin;

alter table public.gafetes add column if not exists chip_serie_2 text;

alter table public.gafetes drop constraint if exists gafetes_chip_serie_2_forma;
alter table public.gafetes add constraint gafetes_chip_serie_2_forma
  check (chip_serie_2 ~ '^[0-9A-F]{8,20}$');

alter table public.gafetes drop constraint if exists gafetes_chips_distintos;
alter table public.gafetes add constraint gafetes_chips_distintos
  check (chip_serie_2 is null or chip_serie is null or chip_serie_2 <> chip_serie);

commit;
