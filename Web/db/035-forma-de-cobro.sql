-- =====================================================================
-- 035 · FORMA DE COBRO POR CLIENTE Y PAGOS CON FECHA LÍMITE (18-dic-2026)
--
-- Se corre DESPUÉS de 034. Se puede correr dos veces sin romperse.
--
--  1. formas_cobro: cuánto se le cobra a cada cliente, cada cuánto, cuántas
--     recolecciones por semana y cómo paga. Solo se agregan renglones (como
--     precios): cambiarla = capturar una nueva; queda el historial.
--  2. mi_forma_cobro(): lo que el cliente ve de la suya (sin la nota interna).
--  3. Pagos: un "pago" es un cargo de movimientos_saldo con pago_estado.
--     La base cuida que su monto no cambie, que solo pase de pendiente a
--     pagado o cancelado, que un depósito solo se ligue a un pago pendiente
--     de SU empresa, y lo marca pagado sola cuando los depósitos aplicados
--     ligados lo cubren.
--  4. El saldo deja de contar los pagos cancelados.
-- =====================================================================
begin;

-- ---------------------------------------------------------- 1 · formas_cobro
create table if not exists public.formas_cobro (
  id                   uuid primary key default gen_random_uuid(),
  cliente_id           uuid not null references public.clientes (id) on delete cascade,
  modalidad            text not null check (modalidad in ('por-recoleccion', 'semanal', 'quincenal', 'mensual')),
  monto                numeric(12,2) not null check (monto >= 0),
  recolecciones_semana integer not null default 0 check (recolecciones_semana between 0 and 14),
  forma_pago           text not null default 'cualquiera' check (forma_pago in ('transferencia', 'efectivo', 'cualquiera')),
  nota                 text not null default '' check (length(nota) <= 500),
  vale_desde           timestamptz not null default now(),
  creado_por           uuid references public.perfiles (id) on delete set null,
  creado               timestamptz not null default now()
);
create index if not exists formas_cobro_cliente_idx on public.formas_cobro (cliente_id, vale_desde desc);
alter table public.formas_cobro enable row level security;
revoke all on public.formas_cobro from anon;

-- La tabla es solo del personal: trae la nota interna. El cliente ve la suya
-- con mi_forma_cobro().
drop policy if exists formas_cobro_leen on public.formas_cobro;
create policy formas_cobro_leen on public.formas_cobro for select to authenticated
  using (es_personal());
drop policy if exists formas_cobro_insertan on public.formas_cobro;
create policy formas_cobro_insertan on public.formas_cobro for insert to authenticated
  with check (tiene_permiso('precios') and creado_por = auth.uid()
              and vale_desde >= now() - interval '1 minute');

create or replace function public.formas_cobro_no_se_tocan()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- pg_trigger_depth() > 1: lo dispara una llave foránea (borrar un cliente o
  -- una cuenta), no una persona.
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  raise exception 'La forma de cobro no se edita: captura una nueva.';
end;
$$;
drop trigger if exists formas_cobro_no_se_tocan_tg on public.formas_cobro;
create trigger formas_cobro_no_se_tocan_tg before update or delete on public.formas_cobro
  for each row execute function public.formas_cobro_no_se_tocan();

drop trigger if exists bitacora_formas_cobro_tg on public.formas_cobro;
create trigger bitacora_formas_cobro_tg after insert on public.formas_cobro
  for each row execute function public.bitacora_desde_la_base();

-- ---------------------------------------------------------- 2 · lo que ve el cliente
create or replace function public.mi_forma_cobro()
returns table (modalidad text, monto numeric, recolecciones_semana integer, forma_pago text,
               vale_desde timestamptz, requiere_factura boolean, dias_credito integer)
language sql stable security definer set search_path = public as $$
  select f.modalidad, f.monto, f.recolecciones_semana, f.forma_pago, f.vale_desde,
         coalesce(c.requiere_factura, false), coalesce(c.dias_credito, 0)::integer
  from public.formas_cobro f
  join public.clientes c on c.id = f.cliente_id
  where f.cliente_id = mi_cliente() and f.vale_desde <= now()
  order by f.vale_desde desc, f.creado desc
  limit 1
$$;
revoke all on function public.mi_forma_cobro() from public, anon;
grant execute on function public.mi_forma_cobro() to authenticated, service_role;

-- ---------------------------------------------------------- 3 · pagos
alter table public.movimientos_saldo
  add column if not exists fecha_limite     date,
  add column if not exists periodo_desde    date,
  add column if not exists periodo_hasta    date,
  add column if not exists subtotal         numeric(12,2),
  add column if not exists iva              numeric(12,2),
  add column if not exists detalle          jsonb,
  add column if not exists pago_estado      text,
  add column if not exists pagado_en        timestamptz,
  add column if not exists pagado_por       uuid references public.perfiles (id) on delete set null,
  add column if not exists cancelado_motivo text,
  add column if not exists enviado_por      uuid references public.perfiles (id) on delete set null,
  add column if not exists clave_envio      uuid,
  add column if not exists pago_id          uuid references public.movimientos_saldo (id) on delete restrict,
  add column if not exists avisado_en       timestamptz,
  add column if not exists aviso_error      text;

alter table public.movimientos_saldo drop constraint if exists movimientos_pago_estado_chk;
alter table public.movimientos_saldo add constraint movimientos_pago_estado_chk
  check (pago_estado is null or (tipo = 'cargo' and pago_estado in ('pendiente', 'pagado', 'cancelado')));
alter table public.movimientos_saldo drop constraint if exists movimientos_pago_id_chk;
alter table public.movimientos_saldo add constraint movimientos_pago_id_chk
  check (pago_id is null or tipo = 'abono');
alter table public.movimientos_saldo drop constraint if exists movimientos_cancelado_motivo_chk;
alter table public.movimientos_saldo add constraint movimientos_cancelado_motivo_chk
  check (pago_estado is distinct from 'cancelado' or length(trim(coalesce(cancelado_motivo, ''))) >= 3);
alter table public.movimientos_saldo drop constraint if exists movimientos_clave_envio_key;
alter table public.movimientos_saldo add constraint movimientos_clave_envio_key unique (clave_envio);
create index if not exists movimientos_pago_estado_idx on public.movimientos_saldo (cliente_id, pago_estado);
create index if not exists movimientos_pago_id_idx on public.movimientos_saldo (pago_id);

-- Un pago no cambia su dinero ni su dueño; solo pasa de pendiente a pagado o
-- a cancelado. Un cargo de antes no se vuelve pago.
create or replace function public.pagos_candado()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.pago_estado is null then
    if new.pago_estado is not null then
      raise exception 'Un movimiento que ya existe no se vuelve pago.';
    end if;
    return new;
  end if;
  if new.monto is distinct from old.monto or new.subtotal is distinct from old.subtotal
     or new.iva is distinct from old.iva or new.cliente_id is distinct from old.cliente_id
     or new.tipo is distinct from old.tipo or new.estado is distinct from old.estado
     or new.concepto is distinct from old.concepto
     or new.periodo_desde is distinct from old.periodo_desde
     or new.periodo_hasta is distinct from old.periodo_hasta
     or new.clave_envio is distinct from old.clave_envio then
    raise exception 'El monto, la empresa y el periodo de un pago no se cambian: cancélalo y genera otro.';
  end if;
  if new.pago_estado is distinct from old.pago_estado
     and not (old.pago_estado = 'pendiente' and new.pago_estado in ('pagado', 'cancelado')) then
    raise exception 'Un pago % ya no cambia de estado.', old.pago_estado;
  end if;
  if old.pago_estado <> 'pendiente' and new.fecha_limite is distinct from old.fecha_limite then
    raise exception 'La fecha límite solo se cambia mientras el pago está pendiente.';
  end if;
  return new;
end;
$$;
drop trigger if exists pagos_candado_tg on public.movimientos_saldo;
create trigger pagos_candado_tg before update on public.movimientos_saldo
  for each row execute function public.pagos_candado();

-- Un depósito solo se liga a un pago pendiente de la misma empresa.
create or replace function public.abono_de_su_pago()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.pago_id is not null and not exists (
    select 1 from public.movimientos_saldo p
    where p.id = new.pago_id and p.tipo = 'cargo' and p.pago_estado = 'pendiente'
      and p.cliente_id = new.cliente_id
  ) then
    raise exception 'Ese pago no es de tu empresa o ya no está pendiente.';
  end if;
  return new;
end;
$$;
drop trigger if exists abono_de_su_pago_tg on public.movimientos_saldo;
create trigger abono_de_su_pago_tg before insert or update of pago_id on public.movimientos_saldo
  for each row execute function public.abono_de_su_pago();

-- Cuando los depósitos aplicados ligados cubren el pago, queda pagado solo.
create or replace function public.pago_se_cubre()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  abonado numeric;
begin
  if new.pago_id is null or new.estado <> 'aplicada' then
    return null;
  end if;
  select coalesce(sum(monto), 0) into abonado from public.movimientos_saldo
  where pago_id = new.pago_id and tipo = 'abono' and estado = 'aplicada';
  update public.movimientos_saldo
     set pago_estado = 'pagado', pagado_en = now(), pagado_por = new.verificado_por
   where id = new.pago_id and pago_estado = 'pendiente' and monto <= abonado;
  return null;
end;
$$;
drop trigger if exists pago_se_cubre_tg on public.movimientos_saldo;
create trigger pago_se_cubre_tg after insert or update of estado on public.movimientos_saldo
  for each row execute function public.pago_se_cubre();

revoke all on function public.pagos_candado() from public, anon;
revoke all on function public.abono_de_su_pago() from public, anon;
revoke all on function public.pago_se_cubre() from public, anon;
revoke all on function public.formas_cobro_no_se_tocan() from public, anon;

-- Quién crea movimientos: lo de antes (sección Saldos) y, además, los pagos
-- generados desde la ficha del cliente (sección Clientes).
drop policy if exists movimientos_crea_personal on public.movimientos_saldo;
create policy movimientos_crea_personal on public.movimientos_saldo for insert to authenticated
  with check (
    (puede_seccion('saldos') and (es_dueno() or tipo = 'cargo' or estado = 'por-verificar'))
    or (tipo = 'cargo' and pago_estado = 'pendiente' and puede_seccion('clientes'))
  );

-- ---------------------------------------------------------- 4 · saldo sin cancelados
create or replace view public.saldos_clientes
with (security_invoker = true) as
  select
    c.id as cliente_id,
    c.folio,
    c.empresa,
    coalesce(sum(m.monto) filter (where m.tipo = 'abono' and m.estado = 'aplicada'), 0::numeric)
      - coalesce(sum(m.monto) filter (where m.tipo = 'cargo' and m.pago_estado is distinct from 'cancelado'), 0::numeric) as saldo,
    coalesce(sum(m.monto) filter (where m.tipo = 'cargo' and m.pago_estado is distinct from 'cancelado'), 0::numeric) as cargos,
    coalesce(sum(m.monto) filter (where m.tipo = 'abono' and m.estado = 'por-verificar'), 0::numeric) as por_verificar
  from public.clientes c
  left join public.movimientos_saldo m on m.cliente_id = c.id
  where public.es_personal() or c.id = public.mi_cliente()
  group by c.id, c.folio, c.empresa;

commit;
