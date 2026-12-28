-- ControlAr · 014 · Contratos y adendas con firma electrónica de la empresa y del cliente (re-ejecutable)
--
-- Circuito: el administrador sube el PDF (la app calcula su huella SHA-256) → firma la empresa → firma el cliente.
--  * Estados: borrador → firmado_empresa → firmado. Antes de la firma del cliente se puede anular (con motivo).
--  * Cada firma guarda nombre, DNI, email de la cuenta, imagen de la firma, fecha y hora, IP y navegador, y la huella
--    del PDF que el firmante tenía abierto: si no coincide con la del contrato, la firma se rechaza.
--  * El cliente confirma con un código que le llega al email en ese momento: la base exige que su sesión haya
--    verificado un código hace menos de 15 minutos (claim 'amr' del token de Supabase Auth).
--  * Lo firmado no se puede modificar ni borrar (ni siquiera eliminando la obra). Los cambios se hacen con adendas.
--  * El cliente sólo ve los contratos de su obra que la empresa ya firmó. Todo queda en auditoría.
--  * El PDF firmado (original + hoja de constancia) se arma en el navegador a partir de estos datos.

-- ── Tablas ──────────────────────────────────────────────────────────────────
create table if not exists public.contratos (
  id                bigint generated always as identity primary key,
  obra_id           bigint not null references public.obras(id) on delete cascade,
  adjunto_id        bigint not null references public.adjuntos(id) on delete cascade,
  tipo              text not null check (tipo in ('contrato', 'adenda')),
  titulo            text not null,
  huella            text not null check (huella ~ '^[0-9a-f]{64}$'),
  estado            text not null default 'borrador' check (estado in ('borrador', 'firmado_empresa', 'firmado', 'anulado')),
  motivo_anulacion  text,
  creado_por        uuid references public.perfiles(id),
  creado_en         timestamptz not null default now(),
  actualizado_en    timestamptz not null default now()
);
create index if not exists contratos_obra on public.contratos (obra_id);

create table if not exists public.contrato_firmas (
  id           bigint generated always as identity primary key,
  contrato_id  bigint not null references public.contratos(id) on delete cascade,
  parte        text not null check (parte in ('empresa', 'cliente')),
  usuario_id   uuid not null references public.perfiles(id),
  nombre       text not null,
  dni          text not null,
  email        text not null,
  firma        text not null,            -- imagen PNG (data URL) de la firma dibujada
  huella       text not null check (huella ~ '^[0-9a-f]{64}$'),
  metodo       text not null check (metodo in ('sesion', 'codigo_email')),
  ip           text,
  navegador    text,
  firmado_en   timestamptz not null default now(),
  unique (contrato_id, parte)
);

alter table public.contratos enable row level security;
alter table public.contrato_firmas enable row level security;
-- Sin acceso directo: se leen con contratos_obra() y se escriben sólo con las funciones de abajo.
revoke all on public.contratos, public.contrato_firmas from anon, authenticated;

-- ── Lo firmado no se toca ───────────────────────────────────────────────────
create or replace function public._proteger_contrato() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.estado = 'firmado' then raise exception 'Hay contratos firmados en esta obra: no se pueden borrar'; end if;
    return old;
  end if;
  if old.estado = 'firmado' then raise exception 'El contrato ya está firmado: no se puede modificar'; end if;
  if old.estado <> 'borrador' and (new.adjunto_id, new.huella, new.titulo, new.tipo, new.obra_id)
       is distinct from (old.adjunto_id, old.huella, old.titulo, old.tipo, old.obra_id) then
    raise exception 'El contrato ya tiene firmas: no se puede cambiar el archivo ni sus datos';
  end if;
  return new;
end $$;
drop trigger if exists contratos_proteger on public.contratos;
create trigger contratos_proteger before update or delete on public.contratos
  for each row execute function public._proteger_contrato();

create or replace function public._proteger_firma() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then raise exception 'Las firmas no se pueden modificar'; end if;
  return old; -- el borrado sólo llega en cascada desde un contrato no firmado (lo controla el trigger de contratos)
end $$;
drop trigger if exists contrato_firmas_proteger on public.contrato_firmas;
create trigger contrato_firmas_proteger before update or delete on public.contrato_firmas
  for each row execute function public._proteger_firma();

-- ── Ayudantes ───────────────────────────────────────────────────────────────
-- ¿La sesión actual verificó un código enviado por email hace menos de 15 minutos?
create or replace function public._codigo_email_reciente() returns boolean language sql stable as $$
  select coalesce((
    select bool_or(e ->> 'method' in ('otp', 'email', 'magiclink')
                   and to_timestamp((e ->> 'timestamp')::double precision) > now() - interval '15 minutes')
    from jsonb_array_elements(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb -> 'amr', '[]'::jsonb)) e
  ), false);
$$;

-- IP y navegador del pedido (los pasa la API de Supabase); vacío si no están.
create or replace function public._dato_pedido(p_header text) returns text language sql stable as $$
  select left(nullif(trim(split_part(coalesce(nullif(current_setting('request.headers', true), '')::jsonb ->> p_header, ''), ',', 1)), ''), 300);
$$;

create or replace function public._validar_firma(p jsonb, c contratos) returns void language plpgsql as $$
declare v_dni text := regexp_replace(coalesce(p ->> 'dni', ''), '[^0-9]', '', 'g'); v_firma text := coalesce(p ->> 'firma', '');
begin
  if length(trim(coalesce(p ->> 'nombre', ''))) < 3 then perform _error('Escribí tu nombre y apellido'); end if;
  if length(v_dni) < 6 or length(v_dni) > 11 then perform _error('Escribí un DNI válido (sólo números)'); end if;
  if v_firma !~ '^data:image/png;base64,[A-Za-z0-9+/=]+$' or length(v_firma) < 200 then perform _error('Dibujá tu firma'); end if;
  if length(v_firma) > 400000 then perform _error('La imagen de la firma es demasiado grande'); end if;
  if coalesce(p ->> 'huella', '') <> c.huella then
    perform _error('El archivo que abriste no coincide con el del contrato. Volvé a abrir el contrato y reintentá.');
  end if;
end $$;

-- ¿El cliente puede abrir este archivo? Sólo el PDF de un contrato de su obra que la empresa ya firmó.
create or replace function public.ve_contrato_archivo(p_ruta text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.es_cliente() and exists (select 1 from adjuntos a join contratos c on c.adjunto_id = a.id
    where a.ruta = p_ruta and c.estado in ('firmado_empresa', 'firmado') and public.cliente_en_obra(c.obra_id));
$$;

-- Igual que en 009, más los contratos del cliente.
create or replace function public.puede_leer_archivo(p_ruta text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.puede_ver_obra(public._obra_de_ruta(p_ruta))
    or ((public.es_gremio() or public.es_cliente()) and exists (select 1 from adjuntos a join fotos f on f.adjunto_id = a.id
                                       where a.ruta = p_ruta and public.ve_foto(f.id)))
    or public.ve_documento_archivo(p_ruta)
    or public.ve_contrato_archivo(p_ruta);
$$;

drop policy if exists adjuntos_leer on public.adjuntos;
create policy adjuntos_leer on public.adjuntos for select to authenticated
  using (public.puede_ver_obra(obra_id)
         or ((public.es_gremio() or public.es_cliente())
             and exists (select 1 from fotos f where f.adjunto_id = adjuntos.id and public.ve_foto(f.id)))
         or public.ve_documento_archivo(ruta)
         or public.ve_contrato_archivo(ruta));

-- ── Funciones ───────────────────────────────────────────────────────────────
-- p: {adjunto_id, tipo ('contrato'|'adenda'), titulo, huella}. El PDF se sube antes con registrar_adjunto. Administrador.
create or replace function public.crear_contrato(p_obra bigint, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_adj bigint := nullif(p ->> 'adjunto_id', '')::bigint; v_tipo text := coalesce(p ->> 'tipo', '');
begin
  perform _exigir_admin(); perform _exigir_obra(p_obra);
  if v_adj is null or not exists (select 1 from adjuntos where id = v_adj and obra_id = p_obra and mime = 'application/pdf') then
    perform _error('Subí el contrato en PDF');
  end if;
  if v_tipo not in ('contrato', 'adenda') then perform _error('Elegí si es el contrato o una adenda'); end if;
  if coalesce(p ->> 'huella', '') !~ '^[0-9a-f]{64}$' then perform _error('No se pudo calcular la huella del archivo'); end if;
  insert into contratos (obra_id, adjunto_id, tipo, titulo, huella, creado_por)
  values (p_obra, v_adj, v_tipo, _texto(p, 'titulo', 'Título', 150), p ->> 'huella', auth.uid())
  returning id into v_id;
  perform _auditar(p_obra, 'contrato', v_id, 'alta', null, p);
  return jsonb_build_object('id', v_id);
end $$;

-- p: {nombre, dni, firma, huella}. Firma la empresa (administrador con sesión iniciada).
create or replace function public.firmar_contrato_empresa(p_id bigint, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare c contratos;
begin
  perform _exigir_admin();
  select * into c from contratos where id = p_id for update;
  if not found or not puede_ver_obra(c.obra_id) then perform _error('Contrato inexistente o sin acceso'); end if;
  if c.estado <> 'borrador' then perform _error('Este contrato ya no está esperando la firma de la empresa'); end if;
  perform _validar_firma(p, c);
  insert into contrato_firmas (contrato_id, parte, usuario_id, nombre, dni, email, firma, huella, metodo, ip, navegador)
  values (p_id, 'empresa', auth.uid(), left(trim(p ->> 'nombre'), 150), regexp_replace(p ->> 'dni', '[^0-9]', '', 'g'),
          (select email from perfiles where id = auth.uid()), p ->> 'firma', p ->> 'huella', 'sesion',
          _dato_pedido('x-forwarded-for'), _dato_pedido('user-agent'));
  update contratos set estado = 'firmado_empresa', actualizado_en = now() where id = p_id;
  perform _auditar(c.obra_id, 'contrato', p_id, 'firma_empresa', null,
    jsonb_build_object('nombre', p ->> 'nombre', 'huella', p ->> 'huella', 'ip', _dato_pedido('x-forwarded-for')));
end $$;

-- p: {nombre, dni, firma, huella}. Firma el cliente de la obra, con un código de email verificado hace < 15 min.
create or replace function public.firmar_contrato_cliente(p_id bigint, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare c contratos;
begin
  select * into c from contratos where id = p_id for update;
  if not found or not (es_cliente() and cliente_en_obra(c.obra_id)) or c.estado not in ('firmado_empresa', 'firmado') then
    perform _error('Contrato inexistente o sin acceso');
  end if;
  if c.estado = 'firmado' then perform _error('Este contrato ya está firmado'); end if;
  if not _codigo_email_reciente() then perform _error('Confirmá la firma con el código que te enviamos por email'); end if;
  perform _validar_firma(p, c);
  insert into contrato_firmas (contrato_id, parte, usuario_id, nombre, dni, email, firma, huella, metodo, ip, navegador)
  values (p_id, 'cliente', auth.uid(), left(trim(p ->> 'nombre'), 150), regexp_replace(p ->> 'dni', '[^0-9]', '', 'g'),
          (select email from perfiles where id = auth.uid()), p ->> 'firma', p ->> 'huella', 'codigo_email',
          _dato_pedido('x-forwarded-for'), _dato_pedido('user-agent'));
  update contratos set estado = 'firmado', actualizado_en = now() where id = p_id;
  perform _auditar(c.obra_id, 'contrato', p_id, 'firma_cliente', null,
    jsonb_build_object('nombre', p ->> 'nombre', 'huella', p ->> 'huella', 'ip', _dato_pedido('x-forwarded-for')));
end $$;

-- Anular antes de que firme el cliente (queda en la lista como anulado, con el motivo). Administrador.
create or replace function public.anular_contrato(p_id bigint, p_motivo text) returns void
language plpgsql security definer set search_path = public as $$
declare c contratos;
begin
  perform _exigir_admin();
  select * into c from contratos where id = p_id for update;
  if not found or not puede_ver_obra(c.obra_id) then perform _error('Contrato inexistente o sin acceso'); end if;
  if c.estado = 'firmado' then perform _error('El contrato ya está firmado por las dos partes: no se puede anular. Hacé una adenda.'); end if;
  if c.estado = 'anulado' then perform _error('El contrato ya estaba anulado'); end if;
  if length(trim(coalesce(p_motivo, ''))) < 3 then perform _error('Indicá el motivo de la anulación'); end if;
  update contratos set estado = 'anulado', motivo_anulacion = left(trim(p_motivo), 300), actualizado_en = now() where id = p_id;
  perform _auditar(c.obra_id, 'contrato', p_id, 'anulacion', jsonb_build_object('estado', c.estado), null, left(trim(p_motivo), 300));
end $$;

-- Contratos de la obra con sus firmas. La empresa ve todos; el cliente, sólo los de su obra que la empresa ya firmó.
create or replace function public.contratos_obra(p_obra bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_empresa boolean := puede_ver_obra(p_obra);
begin
  if not (v_empresa or cliente_en_obra(p_obra)) then perform _error('No tenés acceso a esta obra o no existe'); end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'obra_id', c.obra_id, 'obra', o.nombre, 'tipo', c.tipo, 'titulo', c.titulo, 'huella', c.huella, 'estado', c.estado,
      'motivo_anulacion', c.motivo_anulacion, 'creado_en', c.creado_en, 'actualizado_en', c.actualizado_en,
      'ruta', a.ruta, 'nombre_archivo', a.nombre, 'tamano', a.tamano,
      'firmas', coalesce((select jsonb_agg(jsonb_build_object('parte', f.parte, 'nombre', f.nombre, 'dni', f.dni, 'email', f.email,
                    'firma', f.firma, 'huella', f.huella, 'metodo', f.metodo, 'ip', f.ip, 'navegador', f.navegador, 'firmado_en', f.firmado_en)
                    order by case f.parte when 'empresa' then 0 else 1 end)
                  from contrato_firmas f where f.contrato_id = c.id), '[]'::jsonb))
      order by c.creado_en, c.id)
    from contratos c join adjuntos a on a.id = c.adjunto_id join obras o on o.id = c.obra_id
    where c.obra_id = p_obra and (v_empresa or c.estado in ('firmado_empresa', 'firmado'))
  ), '[]'::jsonb);
end $$;

-- Respaldo descargable: igual que en 009, más contratos y firmas.
create or replace function public.exportar_respaldo() returns jsonb
language plpgsql security definer set search_path = public as $$
declare t text; v jsonb; res jsonb := jsonb_build_object('generado', now(), 'version', 3);
begin
  perform _exigir_admin();
  foreach t in array array['perfiles','obras','obra_usuarios','rubros_catalogo','rubros','tipos_gasto','proveedores','cotizaciones',
    'adjuntos','presupuestos','compromisos','pagos','avances','auditoria',
    'gremio_rubros','partes_avance','reclamos','reclamo_mensajes','fotos',
    'obra_clientes','partes_diarios','novedades','documentos','contratos','contrato_firmas'] loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from public.%I x', t) into v;
    res := res || jsonb_build_object(t, v);
  end loop;
  perform _auditar(null, 'sistema', 0, 'descarga_respaldo');
  return res;
end $$;

-- ── Permisos de ejecución ───────────────────────────────────────────────────
revoke execute on function public._proteger_contrato(), public._proteger_firma(), public._codigo_email_reciente(),
  public._dato_pedido(text), public._validar_firma(jsonb, contratos) from public, anon, authenticated;
revoke execute on function public.ve_contrato_archivo(text), public.puede_leer_archivo(text), public.crear_contrato(bigint, jsonb),
  public.firmar_contrato_empresa(bigint, jsonb), public.firmar_contrato_cliente(bigint, jsonb), public.anular_contrato(bigint, text),
  public.contratos_obra(bigint), public.exportar_respaldo()
  from public, anon;
grant execute on function public.ve_contrato_archivo(text), public.puede_leer_archivo(text), public.crear_contrato(bigint, jsonb),
  public.firmar_contrato_empresa(bigint, jsonb), public.firmar_contrato_cliente(bigint, jsonb), public.anular_contrato(bigint, text),
  public.contratos_obra(bigint), public.exportar_respaldo()
  to authenticated;
