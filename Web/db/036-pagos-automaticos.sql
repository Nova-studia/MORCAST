-- =====================================================================
-- 036 · PAGOS AUTOMÁTICOS EN BORRADOR (18-dic-2026)
--
--  1. formas_cobro.automatico: el interruptor "armar el pago solo al terminar
--     cada periodo". Como la tabla es de historial, prenderlo o apagarlo es
--     capturar un renglón nuevo: queda quién y cuándo.
--  2. borradores_pago: lo que la tarea diaria arma y la oficina aprueba o
--     descarta. El cliente NO la lee y NO entra a su saldo: hasta que se
--     aprueba, no existe un cobro (aprobar crea el pago de movimientos_saldo).
--     Solo la llave de servicio (la tarea) inserta; nadie borra.
--
-- Se puede correr dos veces sin romper nada.
-- =====================================================================
begin;

-- ---------------------------------------------------------- 1 · interruptor
alter table public.formas_cobro
  add column if not exists automatico boolean not null default false;

-- ---------------------------------------------------------- 2 · borradores
create table if not exists public.borradores_pago (
  id             uuid primary key default gen_random_uuid(),
  cliente_id     uuid not null references public.clientes (id) on delete cascade,
  periodo_desde  date not null,
  periodo_hasta  date not null,
  modalidad      text not null check (modalidad in ('por-recoleccion', 'semanal', 'quincenal', 'mensual')),
  subtotal       numeric(12,2) not null default 0 check (subtotal >= 0),
  iva            numeric(12,2) not null default 0 check (iva >= 0),
  monto          numeric(12,2) not null default 0 check (monto >= 0),
  recolecciones  integer not null default 0 check (recolecciones >= 0),
  detalle        jsonb not null default '{}'::jsonb,
  estado         text not null default 'por-aprobar' check (estado in ('por-aprobar', 'aprobado', 'descartado')),
  pago_id        uuid references public.movimientos_saldo (id) on delete set null,
  motivo         text not null default '' check (length(motivo) <= 300),
  resuelto_por   uuid references public.perfiles (id) on delete set null,
  resuelto_en    timestamptz,
  creado         timestamptz not null default now(),
  constraint borradores_pago_periodo check (periodo_hasta >= periodo_desde),
  constraint borradores_pago_un_periodo unique (cliente_id, periodo_desde)
);
create index if not exists borradores_pago_estado_idx on public.borradores_pago (estado, creado);
alter table public.borradores_pago enable row level security;
revoke all on public.borradores_pago from anon;

-- Lee el personal; resuelve (aprobar / descartar) quien puede generar pagos.
-- Sin política de insert ni delete: solo la tarea (llave de servicio) arma.
drop policy if exists borradores_pago_leen on public.borradores_pago;
create policy borradores_pago_leen on public.borradores_pago for select to authenticated
  using (es_personal());
drop policy if exists borradores_pago_resuelven on public.borradores_pago;
create policy borradores_pago_resuelven on public.borradores_pago for update to authenticated
  using (estado = 'por-aprobar' and puede_seccion('clientes'))
  with check (puede_seccion('clientes'));

-- El borrador solo se resuelve una vez: aprobado (con un pago de SU empresa)
-- o descartado (con motivo). Lo calculado no se toca.
create or replace function public.borradores_candado()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Lo que hace Postgres solo (on delete set null al borrar un perfil o un
  -- pago) no es una edición: no se traba (igual que en la 035).
  if pg_trigger_depth() > 1 then
    return new;
  end if;
  if new.cliente_id <> old.cliente_id or new.periodo_desde <> old.periodo_desde
     or new.periodo_hasta <> old.periodo_hasta or new.modalidad <> old.modalidad
     or new.subtotal <> old.subtotal or new.iva <> old.iva or new.monto <> old.monto
     or new.recolecciones <> old.recolecciones or new.creado <> old.creado then
    raise exception 'Lo calculado de un borrador no se cambia: se corrige al aprobarlo.';
  end if;
  if old.estado <> 'por-aprobar' then
    raise exception 'Un borrador % ya no cambia.', old.estado;
  end if;
  if new.estado = 'aprobado' then
    if new.pago_id is null or not exists (
      select 1 from public.movimientos_saldo m
      where m.id = new.pago_id and m.cliente_id = new.cliente_id and m.tipo = 'cargo' and m.pago_estado is not null
    ) then
      raise exception 'Para aprobar un borrador hace falta el pago de esa misma empresa.';
    end if;
  elsif new.estado = 'descartado' then
    if length(trim(coalesce(new.motivo, ''))) = 0 then
      raise exception 'Escribe por qué se descarta.';
    end if;
  end if;
  if new.estado <> old.estado then
    -- Con sesión firma quien entró; el servidor (llave de servicio, sin
    -- sesión) manda la firma de quien le dio al botón.
    new.resuelto_por := coalesce(auth.uid(), new.resuelto_por);
    new.resuelto_en := now();
  end if;
  return new;
end;
$$;
drop trigger if exists borradores_candado_tg on public.borradores_pago;
create trigger borradores_candado_tg before update on public.borradores_pago
  for each row execute function public.borradores_candado();
revoke all on function public.borradores_candado() from public, anon;

drop trigger if exists bitacora_borradores_pago_tg on public.borradores_pago;
create trigger bitacora_borradores_pago_tg after insert or update on public.borradores_pago
  for each row execute function public.bitacora_desde_la_base();

commit;
