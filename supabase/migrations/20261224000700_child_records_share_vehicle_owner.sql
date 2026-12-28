-- A RECORD AND ITS VEHICLE HAVE THE SAME OWNER, and the foreign key says so.
--
-- Eight tables carry both a `user_id` and a `vehicle_id`. Each now references
-- vehicles (id, user_id) with the pair, against a unique key over the same two
-- columns, so the rule holds for every writer - a rider, a function or the
-- service role - and does not depend on each policy restating it. This is the
-- shape `ai_request_text` already uses for its parent request (20260924001700).
--
-- service_books also references a vehicle and is not here: it has no `user_id`,
-- so its owner is its vehicle's owner by definition.
--
-- The new key REPLACES the single-column one instead of joining it. It implies
-- the old one, and two foreign keys between the same tables would make a Data
-- API embed of `vehicles` ambiguous. Deleting a vehicle still cascades to its
-- records, as before. `product_events.vehicle_id` may be null, and a row naming
-- no vehicle is not checked, as before.
--
-- IT NEVER DELETES OR CHANGES A ROW. If any record names a vehicle with another
-- owner, it stops with the count per table and leaves the schema as it was.
-- "Hold records to their vehicle's owner, by hand" in docs/beta-runbook.md has a
-- read-only query that lists them. It also stops unless a table's only foreign
-- key to vehicles is single-column and cascading, because replacing any other
-- would change what a delete does, and a second one would be left beside the new.
--
-- One block, so it is one transaction however it is run, and running it again
-- does nothing: a table is skipped only when its one key to vehicles already has
-- that definition, whatever the key is called. The locks are taken up front: a
-- row written between the check and the new keys would otherwise fail without
-- the message.
do $$
declare
  v_tables constant text[] := array[
    'sessions', 'vehicle_baselines', 'session_changes', 'session_feedback',
    'ai_recommendations', 'race_engineer_memory', 'telemetry_summaries', 'product_events'
  ];
  v_table text;
  v_old_keys text[];
  v_replaceable boolean;
  v_in_place boolean;
  v_count bigint;
  v_mismatches text[] := '{}';
begin
  lock table public.vehicles, public.sessions, public.vehicle_baselines, public.session_changes,
    public.session_feedback, public.ai_recommendations, public.race_engineer_memory,
    public.telemetry_summaries, public.product_events
    in access exclusive mode;

  foreach v_table in array v_tables loop
    execute format(
      'select count(*) from public.%I c join public.vehicles v on v.id = c.vehicle_id where v.user_id is distinct from c.user_id',
      v_table
    ) into v_count;
    if v_count > 0 then
      v_mismatches := v_mismatches || format('%s (%s)', v_table, v_count);
    end if;
  end loop;

  if cardinality(v_mismatches) > 0 then
    raise exception 'records whose vehicle has a different owner: %. Nothing was changed.', array_to_string(v_mismatches, ', ')
      using errcode = '23503',
            hint = 'List them with the precheck in docs/beta-runbook.md, "Hold records to their vehicle''s owner, by hand", and decide what each one should be before running this again.';
  end if;

  create unique index if not exists vehicles_id_user_id_key on public.vehicles (id, user_id);

  foreach v_table in array v_tables loop
    select array_agg(k.conname::text),
           bool_and(k.confdeltype = 'c' and cardinality(k.conkey) = 1),
           bool_and(pg_get_constraintdef(k.oid) like 'FOREIGN KEY (vehicle_id, user_id) REFERENCES %vehicles(id, user_id) ON DELETE CASCADE')
      into v_old_keys, v_replaceable, v_in_place
      from pg_catalog.pg_constraint k
     where k.conrelid = format('public.%I', v_table)::regclass
       and k.confrelid = 'public.vehicles'::regclass
       and k.contype = 'f';
    continue when cardinality(v_old_keys) = 1 and v_in_place;
    if v_old_keys is null or cardinality(v_old_keys) <> 1 or not v_replaceable then
      raise exception 'public.% should have one foreign key to vehicles, single-column and cascading. Found: %. Nothing was changed.',
        v_table, coalesce(array_to_string(v_old_keys, ', '), 'none');
    end if;

    execute format('alter table public.%I drop constraint %I', v_table, v_old_keys[1]);
    execute format(
      'alter table public.%I add constraint %I foreign key (vehicle_id, user_id) references public.vehicles (id, user_id) on delete cascade',
      v_table, v_table || '_vehicle_owner_fkey'
    );
  end loop;
end;
$$;
