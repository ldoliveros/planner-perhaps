-- Prueba de supabase/rollback/scheduled-status/ con publicaciones YA Programadas. Requiere 20261214000001 aplicada.
--   node supabase/qa/v1.6/qa-db.mjs security-checks --suite scheduled-rollback --confirm wxkbkdoaohywqabmyqjk
-- El guard reemplaza las dos marcas @@ por los scripts reales. NO DEJA RASTRO: todo termina en ROLLBACK.
begin;

create temp table sr (name text primary key, id uuid not null, expected text not null) on commit drop;

do $$
declare
  v_client uuid; v_calendar uuid; v_ct uuid; v_account uuid; v_pub uuid; v_am uuid;
  r record;
begin
  select id into v_client from public.clients where slug = 'qa-sandbox';
  select id into v_calendar from public.calendars where client_id = v_client and name = 'QA General';
  select id into v_ct from public.content_types order by sort_order limit 1;
  select id into v_account from public.client_accounts where client_id = v_client order by sort_order limit 1;
  select id into v_am from public.profiles where email = 'qa-account-manager@perhaps-planner-qa.com';
  perform set_config('request.jwt.claims', json_build_object('sub', v_am, 'role', 'authenticated')::text, true);

  -- name, estado inicial, estado esperado tras la conversión
  for r in select * from (values
    ('borrador', 'draft', 'draft'), ('revision', 'in_review', 'in_review'), ('aprobada', 'approved', 'approved'),
    ('aprobada_editada', 'approved', 'in_review'), ('aprobada_destinos', 'approved', 'in_review'),
    ('aprobada_fecha', 'approved', 'approved'), ('nace_programada', 'scheduled', 'draft'),
    ('archivada', 'approved', 'approved'), ('ya_publicada', 'approved', 'published')
  ) t(name, initial, expected) loop
    insert into public.publications (calendar_id, client_id, title, publication_date, content_type_id, status_id, copy)
    values (v_calendar, v_client, 'QA SR ' || r.name, date '2026-12-01', v_ct, (select id from public.statuses where key = r.initial), 'texto')
    returning id into v_pub;
    insert into sr values (r.name, v_pub, r.expected);
    if r.initial <> 'scheduled' then
      -- now() es fijo en la transacción: el paso a Programado y su historial quedan con fecha real y anterior a lo demás.
      update public.publications set status_id = (select id from public.statuses where key = 'scheduled') where id = v_pub;
    end if;
    update public.publication_status_events set created_at = now() - interval '2 hours' where publication_id = v_pub;
    update public.publication_activity set created_at = now() - interval '2 hours', updated_at = now() - interval '2 hours', save_key = 'sr:' || id where publication_id = v_pub;
    -- El historial distingue el alta del paso a Programado.
    update public.publication_status_events set created_at = now() - interval '3 hours'
    where publication_id = v_pub and from_status_id is null and r.initial <> 'scheduled';
  end loop;
  -- Cambios posteriores a programar (otro guardado).
  perform set_config('request.headers', json_build_object('x-planner-save-id', gen_random_uuid())::text, true);
  update public.publications set copy = 'otro' where id = (select id from sr where name = 'aprobada_editada');
  insert into public.publication_destinations (publication_id, client_account_id) select id, v_account from sr where name = 'aprobada_destinos';
  update public.publications set publication_date = date '2026-12-05' where id = (select id from sr where name = 'aprobada_fecha');
  update public.publications set archived_at = now(), archived_by = v_am where id = (select id from sr where name = 'archivada');
  update public.publications set status_id = (select id from public.statuses where key = 'published') where id = (select id from sr where name = 'ya_publicada');
  perform set_config('request.jwt.claims', '', true);
  perform set_config('sr.notif', (select count(*)::text from public.notifications where type <> 'scheduled'), true);
  perform set_config('sr.activity', (select count(*)::text from public.publication_activity), true);
  perform set_config('sr.others', (select md5(string_agg(id::text || status_id::text || updated_at::text, ',' order by id)) from public.publications where id not in (select id from sr)), true);
end $$;

-- SR1: rollback.sql se niega si el estado ya se usó.
do $sr1$
begin
  begin
    execute $srb$@@ROLLBACK@@$srb$;
    raise exception 'FAIL SR1: rollback.sql no se detuvo con Programado en uso';
  exception when raise_exception then
    if sqlerrm not like 'rollback scheduled_status:%' then raise; end if;
  end;
end $sr1$;

-- SR2: rollback_in_use.sql convierte y quita el estado.
@@ROLLBACK_IN_USE@@

do $$
declare
  v_bad text;
begin
  select string_agg(sr.name || ': ' || s.key || ' (esperado ' || sr.expected || ')', ', ') into v_bad
  from sr join public.publications p on p.id = sr.id join public.statuses s on s.id = p.status_id where s.key <> sr.expected;
  if v_bad is not null then raise exception 'FAIL SR2: %', v_bad; end if;
  if (select string_agg(key || ':' || sort_order, ', ' order by sort_order) from public.statuses) <> 'draft:1, in_review:2, approved:3, published:4, discarded:5' then
    raise exception 'FAIL SR3: catálogo';
  end if;
  if (select count(*)::text from public.notifications) <> current_setting('sr.notif') then raise exception 'FAIL SR4: la conversión creó o borró otros avisos'; end if;
  if (select count(*)::text from public.publication_activity) <> current_setting('sr.activity') then raise exception 'FAIL SR5: cambió la actividad'; end if;
  if (select md5(string_agg(id::text || status_id::text || updated_at::text, ',' order by id)) from public.publications where id not in (select id from sr)) <> current_setting('sr.others') then
    raise exception 'FAIL SR6: tocó otras publicaciones';
  end if;
  if not exists (select 1 from public.publication_status_events e join public.statuses f on f.id = e.from_status_id join public.statuses t on t.id = e.to_status_id
                 where e.publication_id = (select id from sr where name = 'ya_publicada') and f.key = 'approved' and t.key = 'published') then
    raise exception 'FAIL SR7: el historial de la ya publicada no quedó Aprobado -> Publicado';
  end if;
  if exists (select 1 from pg_trigger where tgrelid = 'public.publications'::regclass and not tgisinternal and tgenabled <> 'O') then
    raise exception 'FAIL SR8: quedaron triggers deshabilitados';
  end if;
  if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and prosrc like '%''scheduled''%') then
    raise exception 'FAIL SR9: quedaron funciones con scheduled';
  end if;
end $$;
rollback;
