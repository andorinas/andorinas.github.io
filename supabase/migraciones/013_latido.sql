-- ControlAr · 013 · Latido: actividad real en la base para que el plan gratis no la pause (re-ejecutable)
--
-- Supabase pausa los proyectos gratuitos que no tienen "actividad de usuarios en la base" durante 7 días.
-- El ping anterior (select true) no tocaba ninguna tabla y no alcanzó: la base se pausó igual en diciembre de 2026.
-- Ahora ping() actualiza una fila fija de la tabla 'latido' y lee una tabla real. No recibe datos de afuera,
-- así que llamarla sin sesión sólo puede escribir esa única fila. Nadie puede leer ni tocar 'latido' directamente.

create table if not exists public.latido (
  id       smallint primary key default 1 check (id = 1),
  ultimo   timestamptz not null default now(),
  cantidad bigint not null default 0
);
alter table public.latido enable row level security;
revoke all on public.latido from anon, authenticated;

insert into public.latido (id) values (1) on conflict (id) do nothing;

-- Reemplaza la versión de 003 (sql/stable, sin tocar tablas).
create or replace function public.ping() returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare v_obras bigint;
begin
  update latido set ultimo = now(), cantidad = cantidad + 1 where id = 1;
  select count(*) into v_obras from obras;
  return v_obras >= 0;
end $$;

revoke all on function public.ping() from public;
grant execute on function public.ping() to anon, authenticated;
