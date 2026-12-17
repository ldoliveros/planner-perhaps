-- Estado "Programado" (key `scheduled`), entre Aprobado y Publicado.
--
-- Reglas: lo eligen el staff y el Cliente Editor (misma RLS de siempre), desde cualquier estado y sin exigir aprobación;
-- cambiar el contenido NO lo saca de Programado (la invalidación de 20261126000004 solo mira Aprobado); se puede
-- comentar y reaccionar; pasar a Programado avisa a los usuarios cliente y al equipo asignado, nunca al actor.
--
-- Solo agrega una fila al catálogo, un tipo de aviso y reemplaza cuatro funciones (misma firma y grants). No toca
-- publicaciones, RLS ni emails. Requiere 20261126000004. Reversión: supabase/rollback/scheduled-status/.

do $$
declare
  v_catalog text;
begin
  select string_agg(key || ':' || sort_order, ', ' order by sort_order) into v_catalog from public.statuses;
  if v_catalog is distinct from 'draft:1, in_review:2, approved:3, published:4, discarded:5' then
    raise exception 'scheduled_status: catálogo inesperado (%); abortado.', v_catalog;
  end if;
  if to_regprocedure('public.notify_publication_change()') is null then
    raise exception 'scheduled_status: falta 20261126000004_notification_rules; abortado.';
  end if;
end $$;

update public.statuses set sort_order = sort_order + 1 where key in ('published', 'discarded');
insert into public.statuses (key, label, color, sort_order, is_default)
values ('scheduled', 'Programado', '#3B82F6', 4, false);

alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in (
  'comment', 'mention', 'reply', 'review_requested', 'approved_by_client', 'approved_by_agency', 'published',
  'discarded', 'rescheduled', 'approval_invalidated', 'created_by_client', 'scheduled'
));

-- Comentarios y reacciones: Programado se comporta como Aprobado.
create or replace function public.comments_open_for_status(p_status_key text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select coalesce(p_status_key in ('draft', 'in_review', 'approved', 'scheduled', 'discarded'), false);
$fn$;

create or replace function public.set_comment_reaction(p_comment_id uuid, p_emoji text, p_active boolean)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_client_id uuid;
  v_deleted_at timestamptz;
  v_status_key text;
  v_result boolean;
begin
  if v_uid is null then
    raise exception 'No autenticado.' using errcode = '42501';
  end if;
  if p_active is null then
    raise exception 'Falta el estado de la reacción.' using errcode = '22023';
  end if;
  if p_emoji is null or p_emoji not in ('👍', '❤️', '👏', '🎉', '😂', '👀') then
    raise exception 'Reacción no válida.' using errcode = '22023';
  end if;

  select c.client_id, c.deleted_at, s.key into v_client_id, v_deleted_at, v_status_key
  from public.publication_comments c
  join public.publications p on p.id = c.publication_id
  join public.statuses s on s.id = p.status_id
  where c.id = p_comment_id;

  -- Mismo criterio de acceso que para leer el comentario. IS NOT TRUE: NULL = sin acceso.
  if v_client_id is null or public.can_view_client(v_client_id) is not true or public.is_active_user(v_uid) is not true then
    raise exception 'Comentario no encontrado o sin permisos.' using errcode = '42501';
  end if;
  if v_deleted_at is not null then
    raise exception 'No se puede reaccionar a un comentario eliminado.' using errcode = 'P0001';
  end if;
  if coalesce(v_status_key, '') not in ('draft', 'in_review', 'approved', 'scheduled', 'published', 'discarded') then
    raise exception 'Reacción no disponible para el estado de la publicación.' using errcode = 'P0001';
  end if;

  -- publication_id / client_id los completa el trigger BEFORE desde el comentario (NOT NULL se verifica después
  -- de los triggers BEFORE).
  insert into public.publication_comment_reactions (comment_id, user_id, emoji, active)
  values (p_comment_id, v_uid, p_emoji, p_active)
  on conflict (comment_id, user_id, emoji) do update set active = excluded.active
    where public.publication_comment_reactions.active is distinct from excluded.active
  returning active into v_result;
  -- Sin cambio (ya estaba en ese estado): devolver el estado vigente.
  return coalesce(v_result, p_active);
end;
$$;

-- Avisos: 'scheduled' (mismo rango que published).
create or replace function public.notification_rank(p_type text)
returns integer
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_type
    when 'approval_invalidated' then 60
    when 'review_requested' then 50
    when 'approved_by_client' then 40
    when 'approved_by_agency' then 40
    when 'published' then 30
    when 'scheduled' then 30
    when 'discarded' then 30
    when 'created_by_client' then 20
    when 'rescheduled' then 10
    else 0
  end;
$$;

create or replace function public.notify_publication_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_actor_role text;
  v_actor_name text;
  v_actor_avatar text;
  v_is_client boolean;
  v_old_key text;
  v_new_key text;
  v_status_type text;
  v_status_target text;
  v_created boolean := false;
  v_schedule jsonb;
  v_details jsonb := '{}'::jsonb;
  v_header text;
  v_save_key text;
  v_event_key text;
  v_type text;
  r record;
begin
  begin
    -- Archivar: sus avisos pendientes salen de pendientes (sin marcarlos leídos). Restaurar no los reactiva.
    if tg_op = 'UPDATE' and new.archived_at is not null and old.archived_at is null then
      update public.notifications
      set suppressed_at = now()
      where publication_id = new.id and read_at is null and suppressed_at is null;
      return null;
    end if;
    if new.archived_at is not null or (tg_op = 'UPDATE' and old.archived_at is not null) then
      return null;
    end if;
    if public.notifications_enabled_for(new.client_id) is not true then
      return null;
    end if;

    if v_actor is not null then
      select p.role, public.profile_display_name(p.full_name, p.role), p.avatar_url
        into v_actor_role, v_actor_name, v_actor_avatar
      from public.profiles p where p.id = v_actor;
    end if;
    v_is_client := v_actor_role = 'client';

    select key into v_new_key from public.statuses where id = new.status_id;
    if tg_op = 'UPDATE' then
      select key into v_old_key from public.statuses where id = old.status_id;
      if new.publication_date is distinct from old.publication_date
         or new.publication_time is distinct from old.publication_time then
        v_schedule := jsonb_build_object('date', new.publication_date, 'time', to_char(new.publication_time, 'HH24:MI'));
      end if;
    else
      v_created := v_is_client;
    end if;

    if tg_op = 'INSERT' or v_old_key is distinct from v_new_key then
      if tg_op = 'UPDATE' and v_old_key = 'approved' and v_new_key in ('in_review', 'draft') then
        v_status_type := 'approval_invalidated';
        v_status_target := 'all';
        v_details := jsonb_build_object(
          'reason', case
            when current_setting('planner.approval_invalidated', true) = new.id::text
              or new.title is distinct from old.title
              or new.copy is distinct from old.copy
              or new.drive_folder_url is distinct from old.drive_folder_url then 'content'
            else 'status'
          end,
          'status', v_new_key
        );
      elsif v_new_key = 'in_review' then
        v_status_type := 'review_requested';
        v_status_target := case when v_is_client then 'team' else 'clients' end;
      elsif v_new_key = 'approved' then
        v_status_type := case when v_is_client then 'approved_by_client' else 'approved_by_agency' end;
        v_status_target := case when v_is_client then 'team' else 'clients' end;
      elsif v_new_key in ('published', 'discarded') then
        v_status_type := v_new_key;
        v_status_target := 'clients';
      elsif v_new_key = 'scheduled' then
        v_status_type := 'scheduled';
        v_status_target := 'all';
        -- El aviso siempre dice para cuándo, aunque este guardado no haya cambiado la fecha.
        if new.publication_date is not null then
          v_schedule := jsonb_build_object('date', new.publication_date, 'time', to_char(new.publication_time, 'HH24:MI'));
        end if;
      end if;
    end if;

    if v_status_type is null and not v_created and v_schedule is null then
      return null;
    end if;
    if v_schedule is not null then
      v_details := v_details || jsonb_build_object('schedule', v_schedule);
    end if;

    begin
      v_header := nullif(current_setting('request.headers', true), '')::json ->> 'x-planner-save-id';
    exception when others then
      v_header := null;
    end;
    v_save_key := case
      when v_header ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then 'save:' || v_header
      else 'tx:' || txid_current()::text
    end;
    v_event_key := 'pub:' || new.id || ':' || coalesce(v_actor::text, 'system') || ':' || v_save_key;

    for r in
      select p.id,
             (p.role = 'client' and p.client_id = new.client_id) as is_client_user,
             (p.role in ('super_admin', 'account_manager')) as is_team
      from public.profiles p
      where p.id is distinct from v_actor
        and (
          (p.role = 'client' and p.client_id = new.client_id)
          or (
            p.role in ('super_admin', 'account_manager')
            and exists (select 1 from public.user_client_assignments a where a.user_id = p.id and a.client_id = new.client_id)
          )
        )
        and public.is_active_user(p.id)
      order by p.id
    loop
      v_type := null;
      if v_status_type is not null and (
        v_status_target = 'all'
        or (v_status_target = 'clients' and r.is_client_user)
        or (v_status_target = 'team' and r.is_team)
      ) then
        v_type := v_status_type;
      elsif v_created and r.is_team then
        v_type := 'created_by_client';
      elsif v_schedule is not null then
        v_type := 'rescheduled';
      end if;
      continue when v_type is null;

      perform public.upsert_publication_notification(
        r.id, new.client_id, new.id, v_type,
        case when v_type = 'approval_invalidated' then v_details else v_details - 'reason' - 'status' end,
        v_actor, v_actor_name, v_actor_avatar, new.title, v_event_key
      );
    end loop;
  exception when others then
    raise warning 'notify_publication_change: avisos omitidos para %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;
