# Founding Beta Runbook

## Launch Checklist

1. A deployment standing up its own database applies every file in
   `supabase/migrations/` in Supabase CLI order, not just the beta ones: the
   baseline `20260223000000` first, then everything between it and the tail,
   including `20260224000100`, `20260228000200` and `20260422000400`. `supabase
   start` and `db push` do this for you; the point is that no file in that range
   is optional. See "Building a database from nothing" in
   `.agents/skills/trackday-database/SKILL.md`.
   The beta-specific tail of that same order is `20260716000800` (session
   outcomes), `20260717000900` (session laps), `20260718001000` (beta
   foundation), then `20260719001100` (the Data API grants), then
   `20260816001200`, which is not beta-specific but installs the trigger that
   gives every signup path a `profiles` row - without it a rider who did not
   arrive through the invite route can never subscribe - then
   `20260824001300`, the owner-scoped write policies on the `vehicle-photos`
   bucket, then `20260901001400`, the lap-count guard on `replace_session_laps`,
   and finally `20260903001500`, which replaces that count with a comparison of
   the laps themselves. On a deployment whose database already predates this
   work, those eight are what is left to apply; run the check below before
   `20260816001200` and the audit below after it. On a deployment whose database
   has no migration history at all, `20260719001100` is applied in the SQL editor
   by hand - see "Apply the Data API grants by hand" below, and do that first:
   until it is done any rider can set their own tier to `pro`.
   Migrations build the schema and the storage policies, not the storage buckets:
   the CLI provisions buckets from `[storage.buckets.*]` in `supabase/config.toml`,
   so on a deployment standing up its own project, `npx supabase seed buckets
   --linked` after `supabase link` is what creates `vehicle-photos` and
   `session-photos`. Without it, adding a vehicle with a photo fails with "Photo
   upload failed: Bucket not found". See "Local Run" in docs/local-development.md.
   `20260901001400` and `20260903001500` are the migrations in that list carrying
   a **deploy-ordering requirement**: each changes the signature of
   `replace_session_laps`, so apply them *before* the release that calls it goes
   live. Migrations here are applied by hand while Vercel deploys on merge, so on
   an existing deployment that means applying them before merging the pull
   request that ships the matching caller. Either order leaves a window and both
   were walked in a browser: the mismatched call gets `PGRST202` from PostgREST,
   nothing is saved and nothing stored is lost. The rider no longer reads that
   `PGRST202`: `replaceSessionLaps` (`lib/actions/sessions.ts`) and
   `lib/sessions/create.ts` pass through only their functions' own domain
   rejections and answer everything else with a sentence saying the save did not
   happen, sending the real error to `reportError`. So the window is quiet on
   screen, and what names it is the deployment's own `/api/health` - its
   `schema_contract` check resolves `replace_session_laps` by parameter name and
   fails on exactly this drift (see `docs/monitoring.md`).
   Saving laps *and* logging a session are both down for that window -
   `create_session_with_laps` calls the function even for a session with no
   laps - while reading is unaffected. Each migration's own header carries the detail.
   `20260924001700` (retained AI question text and its 90-day purge) also goes
   in by hand on a project with no migration history, and also before the
   release that ships it - see "Apply the AI question-text table by hand" below.
   `20260926002000` (the session photo column, the `session-photos` bucket and
   its policies) goes in by hand the same way, bucket included, and is applied
   and verified before the release that ships it deploys: deleting a session or
   a bike on the website reads `sessions.photo_url`, so without the column
   every session delete fails, the bike delete confirmation cannot load, and
   no bike can be deleted - see "Apply session photos by hand" below.
   `20260926002100` (`delete_vehicle_if_sessions_unchanged`) follows it by hand
   in the same window: deleting a bike calls that function, so without it every
   bike delete fails with `PGRST202` and `/api/health`'s `schema_contract`
   check names it - see "Guard bike deletes by hand" below.
   `20261010000100` and `20261010000200` (the service book) go in by hand
   together, in one paste, before the release that ships the service book
   deploys: the dashboard, the garage and every session page read them - see
   "Apply the service book tables by hand" below.
2. Set `BETA_INVITE_ONLY=true`, a long random `BETA_INVITE_SECRET`, and a distinct
   `BETA_FORM_RATE_LIMIT_SECRET` in the deployment environment.
3. Deploy and verify the public home page, waitlist, invitation signup, session
   capture, comparison, and outcome flows.
4. Recruit twelve motorcycle track-day riders who expect at least two track dates
   in the next 90 days.

Never change `BETA_INVITE_SECRET` while active invitations exist; invitation hashes
cannot be recovered after rotation.

### Check the hosted schema for drift

The audit (`scripts/sql/audit-migrations-against-database.sql`) answers which
migrations a database has, one sentinel object each. It cannot see the rest of
what a migration makes, or anything made by hand that no migration describes -
a missing column beside a present function, a dashboard-made trigger function,
a grant that never ran. `scripts/sql/schema-inventory.sql` lists all of it, one
object per line, so the hosted project can be diffed against a database built
from `supabase/migrations/`. Run it before and after any hand-apply block below.

It is one read-only `select` over the system catalogues: no DDL, no writes, no
`set role`, and no row from any application table. The only non-catalogue
source is `storage.buckets`, configuration columns only.

1. Paste `scripts/sql/schema-inventory.sql` into the hosted SQL editor and run
   it. Save the result with **Download CSV**, not by copying rows out of the
   grid.
2. Build the reference: a local stack from this checkout's migrations and
   nothing else (`npx supabase db reset`, or a fresh `npx supabase start`).
   A stack carrying another branch's migrations is a different reference.
3. `npm run db:drift -- <downloaded.csv>`. It runs the same file against the
   local stack and prints every line that differs: `-` for what the migrations
   make and hosted does not have, `+` for what hosted has and the migrations do
   not make. An object defined differently on the two sides appears once under
   each. Exit 0 means the two agree, 1 means drift, 2 means a side could not be
   read - an empty or wrong file is refused, never reported as agreement.

Drift means a difference in what the migrations control, and only that makes
the command exit 1. Two kinds of line are printed but never counted, so a fully
caught-up hosted project still exits 0:

- **Platform-managed, informational.** Lines Supabase owns rather than the
  migrations, which hosted and a local stack each carry their own version of:
  an `EXTENSION` whose version differs while the extension is on both sides,
  a `TRIGGER storage.objects` whose function is not in `public` (the storage
  service's own, which moves with its API version), and a `DEFACL` row for
  `schema=<all>` or owner `supabase_admin`. An extension missing from one side
  altogether is still drift, since a migration creates it.
- **`MIGRATIONS table_exists`**, which differs because the CLI has never
  recorded a history on hosted.

Everything under the `-` and `+` headings is drift. A `-` line
names the migration to look at - search `supabase/migrations/` for the object's
name - and the hand-apply blocks below are how it is closed. A `+` line was made
outside the migrations and needs a decision rather than a paste: a
`FUNCGRANT ... <default acl: EXECUTE to PUBLIC>` on a function the migrations
lock down is a grant that never ran, and a trigger on `auth.users` that no
migration names fires alongside the one that does.

### List stored bike photos nothing uses

`scripts/sql/unused-vehicle-photos.sql` lists the objects in the public
`vehicle-photos` bucket that no bike or session points at, with their size. It
is one read-only `select` and deletes nothing. It does read application rows
(the photo addresses and open handovers) and the bucket's object list.

**The result is private.** A path holds a rider's account id and the name of
the file they picked. Do not paste the result, or a path from it, into an issue
or a pull request.

1. Paste the file into the hosted SQL editor, run as `postgres`, with the row
   limit set to **No limit**. The three count rows come last, so a result
   without them was cut short.
2. Read the `result` column:
   - `leftover` - no use found, and stored more than a day ago.
   - `check by hand` - a use could not be ruled out, and `note` says why. Do not
     treat it as a leftover.
   - `total: leftover` and `total: check by hand` - how many, and their size.
   - `left out: newer than a day` - counted but not listed, because an upload
     may still be on its way to its bike.

An error naming a missing table or column means the session photo or handover
migration has not been applied, so there is no answer yet. Run it again before
acting on an older result: a bike can start using a photo at any time.

### Before applying the profiles trigger: confirm the hosted table takes its insert

`20260816001200` puts a `profiles` insert on the path of **every** signup,
including the invite route that is the only live path today, and the insert is
deliberately not wrapped in an exception handler - swallowing a failure would
recreate the exact bug it fixes. So a hosted `public.profiles` that will not
accept it fails all signups rather than only the new path.

That is worth checking rather than assuming, because these four tables were
originally made by hand in the dashboard and `npm run db:status` compares
recorded migration versions, not schema - it cannot see a column added or
tightened in the dashboard afterwards (see `.agents/skills/trackday-database/SKILL.md`). The trigger supplies `id`
and `tier` and nothing else, so two things can stop its insert, and each has a
query.

First, a column the insert never supplies that the table demands:

```sql
select column_name, data_type
from information_schema.columns
where table_schema = 'public'
and table_name = 'profiles'
and column_name not in ('id', 'tier')
and is_nullable = 'NO'
and column_default is null
and is_identity = 'NO'
and is_generated = 'NEVER'
order by ordinal_position;
```

The expected result is zero rows. Any row it returns is a column the trigger's
insert never sets and the table will not default, so applying the migration would
make **every** signup fail - including the invite route, which is the only live
path today. That is the whole reason this check exists.

The last two conditions are not padding, and each was watched mattering rather
than reasoned about. An identity column reports `column_default` as null even
though the server supplies its value from an implicit sequence, and a generated
column declared `not null` reports null there too because it is computed rather
than defaulted. An unqualified generated column is already excluded, since
`information_schema` reports it nullable. Drop either condition and a table
carrying such a column comes back non-empty, while with both in place it still
takes the trigger's `insert into public.profiles (id, tier)` exactly as written.
A check whose documented answer is "zero rows, otherwise stop and escalate" has
to be right in both directions: a false row here halts a deployment that would
have been fine.

Second, the check constraint on `tier` no longer admitting `'free'`:

```sql
select conname, pg_get_constraintdef(oid)
from pg_constraint
where conrelid = 'public.profiles'::regclass and contype = 'c';
```

Expect a check on `tier` that admits `'free'` - the baseline writes it as
`check (tier in ('free', 'pro'))`. One narrowed by hand to exclude `'free'`
rejects every row the trigger writes.

Those two queries are the narrow, decisive version of the question for this one
insert. `npx supabase db diff --linked` sits beside them as the broader drift
check: it prints the SQL that would reconcile the live schema with the migration
files, so read what it says about `public.profiles`. Empty output means no
difference *the diff engine models* was found, not proof the two are identical.

If either query does not come back as described, **STOP and escalate rather than
improvising** - reshaping a live table is a product-owner decision, and this
runbook prescribes none.

### Audit accounts that predate the profiles trigger

`20260816001200` installs an `after insert` trigger on `auth.users`, so it only
fires on future signups. Applying it fixes every signup from that moment on and
changes nothing about accounts that already exist: an account created before it
was applied that has no `profiles` row still has none, and still cannot
subscribe. Settle whether any such account exists with:

```sql
select u.id, u.email, u.created_at
from auth.users u
left join public.profiles p on p.id = u.id
where p.id is null
order by u.created_at;
```

The expected result is zero rows, because every rider so far arrived through the
beta invite route, which creates the profile itself. **That expectation has not
been verified against the hosted project** - this repository carries no linked
project ref or hosted credentials, and `supabase login` / `supabase link` are the
operator's interactive steps rather than an agent's (see `.agents/skills/trackday-database/SKILL.md`). Treat it as
an open check, not a confirmed "none".

Two paths leave an `auth.users` row with no profile, so the query is worth
running rather than assumed: an account created by hand in the Supabase
dashboard, and the cleanup path in `app/api/beta/signup/route.ts`, which logs a
failed `deleteUser` and leaves the auth user behind.

If the query returns rows, **escalate rather than improvising**. What to do about
an existing account with no profile is a product-owner decision, and this runbook
deliberately prescribes no backfill.

### Apply the Data API grants by hand on a project with no migration history

`20260719001100` is what stops a rider granting themselves paid access. It
replaces the platform's legacy `grant all` to the Data API roles with a grant
per role and per table, and leaves `authenticated` with SELECT only on
`profiles`. Postgres RLS chooses which ROW a policy admits and cannot restrict
which COLUMN is written, so with UPDATE on that table a rider's own session can
set `tier`, `beta_access_expires_at` and the Stripe identifiers on their own
row - `lib/access.ts` reads the first two as Pro, and the checkout and portal
routes trust the third. On 2026-08-25 the hosted project still answered that
request with 200 and the elevated values: its schema was never applied through
the CLI, there is no `supabase_migrations.schema_migrations` there for
`db push` to compare against, so the grants have to be applied in the SQL editor
by hand. **Nothing in this repository can do that step; the owner runs it and
verifies it.** A database that does apply migrations through the CLI gets the
same statements from the migration itself (`npm run db:push`, with
`--include-all` because the baseline is dated before files the remote may
already record) and must not be given this block.

Whether a project needs it is one query in the SQL editor:

```sql
select
  has_table_privilege('authenticated', 'public.profiles', 'update')
  or has_any_column_privilege('authenticated', 'public.profiles', 'update')
    as rider_can_update_profiles;
```

`true` means the escalation is open. `false` means this rider can no longer
`update` `profiles` by any grant, table-level or column-level, so the paid-tier
escalation is closed - which is what this section exists to close. It checks
`update` because that is the escalation (the rider rewrites `tier` on their own
existing row); a stray `insert` or `delete` grant is a different shape and is
not what this line tests - the full-surface query under "Verify" below is what
would surface one. It does not by itself prove the whole grants
migration ran: a project could have had `profiles` write revoked by hand while
other parts of `20260719001100` are still missing. The full-surface query under
"Verify" below confirms two of those, the `anon` revokes and the `authenticated`
table grants, and nothing more: it reads `role_table_grants` for those two roles
only. The remaining pieces of the migration - the `service_role` grants, the
sequence privileges and the default privileges - are what make the Data API
work rather than part of this escalation, so this section does not verify
them (the per-column query's `server_update` column is the one glimpse of
`service_role`, and only on `profiles`); on a CLI-managed database they come
from applying the migration itself. The
`has_any_column_privilege` half is not redundant: `has_table_privilege(...,
'update')` returns false for an `update` granted only on a column, so a stray
`grant update (tier) on profiles` would read as closed while leaving the paid
tier writable. The two together are true if the rider can write any column by
any grant. A table-level grant to `public` also shows here, because
`authenticated` inherits it - so this catches a `public`-inherited grant even
though the block, mirroring the migration, revokes only from `anon` and
`authenticated` (see the note under "Verify").

**1. Confirm every table and function the block names exists.** The block runs
as one transaction, so one missing object fails all of it. The two are handled
differently. A table this app reads being absent is its own finding - stop and
escalate rather than editing a line out.

```sql
-- hosted-grants-tables: the tables 20260719001100 grants to authenticated
select count(*) as granted_tables
from information_schema.tables
where table_schema = 'public'
  and table_name in (
    'profiles', 'vehicles', 'tracks', 'sessions', 'session_environment',
    'session_changes', 'vehicle_baselines', 'sag_entries', 'session_laps',
    'telemetry_summaries', 'session_feedback', 'race_engineer_memory',
    'ai_recommendations', 'beta_feedback', 'product_events'
  );
```

Expect `15`. Then the functions, by their identity arguments, because a function
of the same name with other arguments is a different function and the block's
statements do not reach it:

```sql
-- hosted-grants-functions: the functions 20260719001100 decides execute on
select
  signature,
  to_regprocedure(signature) is not null as present,
  has_function_privilege('anon', to_regprocedure(signature), 'execute') as anon_can_execute,
  has_function_privilege('authenticated', to_regprocedure(signature), 'execute') as authenticated_can_execute
from (values
  ('public.record_race_engineer_memory_feedback(uuid, uuid, uuid, uuid, text, date, text, text[], text)'),
  ('public.save_session_outcome(uuid, uuid, uuid, uuid, text, smallint, text[], text, smallint)')
) as named(signature)
order by signature;
```

Expect two rows, both with `present` true. Only `present` matters at this step;
the two execute columns are read in step 3, after the block has set them, and
are null for a function that is not present.

A row with `present` false means the hosted schema is behind the repository: the
migration that creates that function has not been applied there in full.
`20260422000400_add_adaptive_race_engineer.sql` creates
`record_race_engineer_memory_feedback`, and
`20260716000800_add_session_outcomes.sql` creates `save_session_outcome`. That
does not have to hold up the rest of the grants:

- In step 2, drop the pair of each function reported missing: its
  `revoke execute on function` and its `grant execute on function`. Keep the pair
  of any function that is present, and always keep every table, sequence and
  default-privilege statement.
- Report each missing function, and check what else the schema is behind on with
  "Check the hosted schema for drift" above.
- Keep each dropped pair. The migration that creates the function does not decide
  its execute privilege; the pair does. Run the pair straight after that
  migration is applied, then run this query again and expect `present` true,
  `anon_can_execute` false and `authenticated_can_execute` true for that
  function.

**2. Run this block in the SQL editor**, whole unless step 1 reported a missing
function. It is
`supabase/migrations/20260719001100_grant_data_api_access.sql` with its
comments removed, in the order that file runs, inside a transaction so an error
anywhere applies nothing. `tests/unit/hosted-grants-runbook.test.ts` fails if
the two ever differ. `alter default privileges` binds to the role running it,
which in the SQL editor is `postgres` - the same role the CLI applies
migrations as, so the defaults land where a table created from the dashboard
or a later hand-applied migration will pick them up.

```sql
-- hosted-grants: mirror of supabase/migrations/20260719001100_grant_data_api_access.sql
begin;
grant usage on schema public to anon, authenticated, service_role;
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public
  revoke all on tables from anon, authenticated;
alter default privileges in schema public
  revoke all on sequences from anon, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select, update on all sequences in schema public to service_role;
grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.vehicles to authenticated;
grant select, insert, update, delete on public.tracks to authenticated;
grant select, insert, update, delete on public.sessions to authenticated;
grant select, insert, update, delete on public.session_environment to authenticated;
grant select, insert, update, delete on public.session_changes to authenticated;
grant select, insert, update, delete on public.vehicle_baselines to authenticated;
grant select, insert, update, delete on public.sag_entries to authenticated;
grant select, insert, update, delete on public.session_laps to authenticated;
grant select, insert, update, delete on public.telemetry_summaries to authenticated;
grant select, insert, update, delete on public.session_feedback to authenticated;
grant select, insert, update on public.race_engineer_memory to authenticated;
grant select, update on public.ai_recommendations to authenticated;
grant select, insert, update on public.beta_feedback to authenticated;
grant select, insert on public.product_events to authenticated;
alter default privileges in schema public
  grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public
  grant usage, select, update on sequences to service_role;
alter default privileges in schema public
  revoke execute on routines from public;
revoke execute on function public.save_session_outcome(
  uuid, uuid, uuid, uuid, text, smallint, text[], text, smallint
) from public, anon, authenticated;
grant execute on function public.save_session_outcome(
  uuid, uuid, uuid, uuid, text, smallint, text[], text, smallint
) to authenticated;
revoke execute on function public.record_race_engineer_memory_feedback(
  uuid, uuid, uuid, uuid, text, date, text, text[], text
) from public, anon, authenticated;
grant execute on function public.record_race_engineer_memory_feedback(
  uuid, uuid, uuid, uuid, text, date, text, text[], text
) to authenticated;
commit;
```

What it deliberately leaves alone: `service_role` keeps whatever the platform
already gave it (it is the trusted server identity and bypasses RLS either
way), the legacy default privilege on *functions* for the Data API roles is
not withdrawn (a new function's own migration decides its execute, exactly as
`.agents/skills/trackday-database/SKILL.md` requires), and no function other than the two named changes hands.
A `function ... does not exist` error on one of those two means the block
applied nothing: go back to the function check in step 1, which says which
statements to drop, and run the block again.

**3. Verify.** The first query is the one that was `true` on 2026-08-25:

```sql
select
  has_table_privilege('authenticated', 'public.profiles', 'update') as rider_can_update_profiles,
  has_table_privilege('authenticated', 'public.profiles', 'select') as rider_can_read_profiles,
  has_table_privilege('anon', 'public.profiles', 'select') as nobody_can_read_profiles,
  has_table_privilege('anon', 'public.sessions', 'truncate') as nobody_can_truncate_sessions;
```

Expect `false, true, false, false`. Then every column, because a column-level
grant would pass the table check and reopen one column:

```sql
select
  column_name,
  has_column_privilege('authenticated', 'public.profiles', column_name, 'update') as rider_update,
  has_column_privilege('service_role', 'public.profiles', column_name, 'update') as server_update
from information_schema.columns
where table_schema = 'public' and table_name = 'profiles'
order by ordinal_position;
```

Expect `rider_update` to be `false` and `server_update` to be `true` on every
row - `tier`, `beta_cohort`, `beta_access_started_at`, `beta_access_expires_at`,
`stripe_customer_id`, `stripe_subscription_id`, `stripe_price_id` and
`stripe_current_period_end` included. Then the whole surface:

```sql
select grantee, table_name, string_agg(privilege_type, ', ' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon', 'authenticated')
group by grantee, table_name
order by grantee, table_name;
```

Expect no `anon` row at all, and exactly the fifteen listed below for
`authenticated`. Then run the function query from step 1 again. For each function
whose pair was run, expect `present` true, `anon_can_execute` false and
`authenticated_can_execute` true. `anon` inherits a grant to `public`, so the
false covers that too.

If `rider_can_update_profiles` still reads `true` after the block, the residual
grant is not one the block reaches. The block mirrors the migration, which
revokes from `anon` and `authenticated` only; a privilege granted to `public`
survives it, and `authenticated` inherits it. Supabase's legacy defaults grant
to `anon`, `authenticated` and `service_role`, not `public`, so this was not the
hosted state on 2026-08-25 and the block closed it in full - but a project that
does carry a `public` grant needs `revoke all on public.profiles from public`
(or `... on all tables in schema public from public`) as well, which is outside
this block precisely because no migration issues it. The e2e proof below is the
decisive check either way: it returns 200 with the elevated row for any residual
write grant, whatever role holds it.

The fifteen `authenticated` rows:

| table                  | privileges                     |
| ---------------------- | ------------------------------ |
| `ai_recommendations`   | SELECT, UPDATE                 |
| `beta_feedback`        | INSERT, SELECT, UPDATE         |
| `product_events`       | INSERT, SELECT                 |
| `profiles`             | SELECT                         |
| `race_engineer_memory` | INSERT, SELECT, UPDATE         |
| `sag_entries`          | DELETE, INSERT, SELECT, UPDATE |
| `session_changes`      | DELETE, INSERT, SELECT, UPDATE |
| `session_environment`  | DELETE, INSERT, SELECT, UPDATE |
| `session_feedback`     | DELETE, INSERT, SELECT, UPDATE |
| `session_laps`         | DELETE, INSERT, SELECT, UPDATE |
| `sessions`             | DELETE, INSERT, SELECT, UPDATE |
| `telemetry_summaries`  | DELETE, INSERT, SELECT, UPDATE |
| `tracks`               | DELETE, INSERT, SELECT, UPDATE |
| `vehicle_baselines`    | DELETE, INSERT, SELECT, UPDATE |
| `vehicles`             | DELETE, INSERT, SELECT, UPDATE |

The end-to-end proof is the request the escalation was reported through, and
`tests/e2e/profile-entitlement-columns.spec.ts` sends it. Pointed at the hosted
project it creates one throwaway auth user through the admin API, tries every
entitlement and billing column as that rider and as nobody, checks the rider's
own reads and garage writes and the service-role customer link still work, and
deletes the user again:

```bash
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co \
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key> \
SUPABASE_SERVICE_ROLE_KEY=<service role key> \
PW_SKIP_WEBSERVER=1 \
npx playwright test tests/e2e/profile-entitlement-columns.spec.ts --project=desktop-chrome
```

Against a project still in the legacy state it fails 13 of 15, with the first
failure printing `status: 200` and the row carrying `tier: "pro"`; against one
the block has been applied to it passes 15 of 15.

**4. Rollback, only to recover an app the block broke.** This reopens the
escalation, so it is a way back to a working app while the cause is found, not
a state to stay in. It restores the four data privileges to `authenticated`
only, on every table and sequence. `anon` is left as the block set it: the app
never reads or writes any table as anon, since every unauthenticated write goes
through the service client, so restoring it would reopen surface without
recovering anything. Truncate, references and trigger are not restored because
nothing uses them. Function privileges are left alone too: `authenticated` still
holds execute on each function whose pair was run, and a pair dropped in step 2
is not part of the rollback.

```sql
-- hosted-grants-rollback: reopens the escalation on profiles; recover the app, then come back
begin;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select, update on all sequences in schema public to authenticated;
alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public
  grant usage, select, update on sequences to authenticated;
commit;
```

### Apply the AI question-text table by hand on a project with no migration history

`20260924001700` creates `ai_request_text`, where the text of a rider's Race
Engineer question (and a Morning Plan's track name, conditions and date) is kept
for 90 days so it can be replayed through new versions of the guards. It also
schedules the daily `pg_cron` job that deletes that text on time, adds the
four `profiles` columns that record whether a rider's text may be kept, and adds
`ai_requests.app_commit`. The routes write the table only for a rider who has
turned question history on (see "Confirm question capture after the deploy"
below). The hosted project has no CLI history,
so this block is how it gets there, and the owner runs it.

Apply it **before** merging the pull request that ships it. That release adds
the `ai_text_retention` check to `/api/health`, which reads the table and
answers `503` with `SupabaseError:PGRST205` on a database without it.

**Applying this block PERMANENTLY DELETES every existing
`ai_requests.prompt_redacted_preview`.** Nothing of a rider's is kept until they
have seen the retention notice, the preview is question text too, and when the
block runs no rider has seen the notice yet - so every preview there is gets
nulled, recent ones included. There is no undo: the rollback below does not
bring them back. The owner decided this on 2026-09-24, accepting the loss of
recent operational preview data (`npm run ai:requests` prints `-` for them). The
`ai_requests` rows, their fingerprints and verdicts are kept.

After that, the daily job keeps both rules: it nulls every preview older than 90
days, and every preview of a rider whose text may not be kept - one who has not
seen the notice, has opted out, or signed up where keeping starts off and has
not opted in. Consent is judged as of when the preview was written, so a preview
from before the rider saw the notice, or before their latest opt-in, goes too.
The `ai_requests_unretainable_previews` view is the one place that
rule is written, and the block's own clear, the job and `/api/health` all read
it. The routes write a preview only for a rider who has turned question history
on, so the job is the backstop rather than the gate: a preview that becomes
unretainable after it was written - the rider turned keeping off and the
delete missed one - lives until the next 04:17 UTC run, under a day, and
`/api/health` fails `ai_text_retention` if one survives 36 hours. Before the
capture change shipped every request wrote one, and this job was what kept the
rule.

The block also installs a trigger that stamps every new `ai_request_text` row
with the time it is inserted and caps its `retain_until` at 90 days after that,
whatever the writer passes, so no writer can keep text longer by dating a row
ahead.

**1. Confirm the project can take it.**

```sql
select
  to_regclass('public.ai_requests') is not null as has_ai_requests,
  exists (select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'ai_requests'
            and column_name = 'prompt_redacted_preview') as has_preview,
  exists (select 1 from pg_available_extensions where name = 'pg_cron')
    as pg_cron_available;
```

Expect `true` three times. A `false` in either of the first two is a missing
earlier migration - run the audit (`scripts/sql/audit-migrations-against-database.sql`)
and stop. `pg_cron_available` false means the purge cannot live in the database
on this project, and the owner's fallback is a daily Vercel Cron calling the same
function; that is not built yet, so stop and say so rather than applying the
table without its purge.

**2. Run this block, whole, in the SQL editor.** It is
`supabase/migrations/20260924001700_add_ai_request_text.sql` with its comments
removed, in the order that file runs, inside a transaction so an error anywhere
applies nothing. `tests/unit/hosted-ai-request-text-runbook.test.ts` fails if the
two ever differ. The migration revokes before it grants because this project
still carries Supabase's legacy defaults, which hand a new table to `anon` and
`authenticated` with `grant all`.

```sql
-- hosted-ai-request-text: mirror of supabase/migrations/20260924001700_add_ai_request_text.sql
begin;
create unique index if not exists ai_requests_request_id_user_id_key
  on public.ai_requests(request_id, user_id);
create table if not exists public.ai_request_text (
  request_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  route text not null check (route in ('tuning_advice', 'day_plan')),
  submitted jsonb not null check (jsonb_typeof(submitted) = 'object'),
  redaction_version smallint not null,
  created_at timestamptz not null default now(),
  retain_until timestamptz not null default now() + interval '90 days',
  constraint ai_request_text_request_owner_fkey
    foreign key (request_id, user_id)
    references public.ai_requests(request_id, user_id) on delete cascade,
  constraint ai_request_text_retain_until_within_90_days
    check (retain_until <= created_at + interval '90 days')
);
create or replace function public.ai_request_text_pin_retention()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.created_at := now();
  new.retain_until := least(new.retain_until, new.created_at + interval '90 days');
  return new;
end;
$$;
create or replace trigger ai_request_text_pin_retention
  before insert on public.ai_request_text
  for each row execute function public.ai_request_text_pin_retention();
create index if not exists ai_request_text_user_created_idx
  on public.ai_request_text(user_id, created_at desc);
create index if not exists ai_request_text_retain_until_idx
  on public.ai_request_text(retain_until);
alter table public.ai_request_text enable row level security;
create policy "ai_request_text: select own"
  on public.ai_request_text for select
  using (auth.uid() = user_id);
create policy "ai_request_text: delete own"
  on public.ai_request_text for delete
  using (auth.uid() = user_id);
revoke all on public.ai_request_text from public, anon, authenticated;
grant select, delete on public.ai_request_text to authenticated;
alter table public.ai_requests
  add column if not exists app_commit text;
alter table public.profiles
  add column if not exists ai_question_retention_notice_seen_at timestamptz,
  add column if not exists ai_question_retention_opted_out_at timestamptz,
  add column if not exists ai_question_retention_opted_in_at timestamptz,
  add column if not exists ai_question_retention_requires_opt_in boolean not null default false;
create or replace view public.ai_requests_unretainable_previews
  with (security_invoker = true)
as
select r.request_id, r.created_at
  from public.ai_requests r
 where r.prompt_redacted_preview is not null
   and not exists (
     select 1 from public.profiles p
      where p.id = r.user_id
        and p.ai_question_retention_notice_seen_at is not null
        and p.ai_question_retention_opted_out_at is null
        and (not p.ai_question_retention_requires_opt_in
             or p.ai_question_retention_opted_in_at is not null)
        and r.created_at >= greatest(p.ai_question_retention_notice_seen_at,
                                     p.ai_question_retention_opted_in_at)
   );
revoke all on public.ai_requests_unretainable_previews from public, anon, authenticated;
grant select on public.ai_requests_unretainable_previews to service_role;
update public.ai_requests r
   set prompt_redacted_preview = null
  from public.ai_requests_unretainable_previews v
 where v.request_id = r.request_id;
create or replace function public.purge_expired_ai_request_text()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  delete from public.ai_request_text where retain_until < now();
  get diagnostics removed = row_count;
  update public.ai_requests
     set prompt_redacted_preview = null
   where prompt_redacted_preview is not null
     and created_at < now() - interval '90 days';
  update public.ai_requests r
     set prompt_redacted_preview = null
    from public.ai_requests_unretainable_previews v
   where v.request_id = r.request_id;
  return removed;
end;
$$;
create index if not exists ai_requests_preview_created_idx
  on public.ai_requests(created_at)
  where prompt_redacted_preview is not null;
revoke all on function public.purge_expired_ai_request_text() from public, anon, authenticated;
grant execute on function public.purge_expired_ai_request_text() to service_role;
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
select cron.schedule(
  'purge-expired-ai-request-text',
  '17 4 * * *',
  $$select public.purge_expired_ai_request_text()$$
);
commit;
```

**3. Verify.**

```sql
select jobname, schedule, command, active
from cron.job
where jobname = 'purge-expired-ai-request-text';
```

Expect one row, `17 4 * * *`, active.

```sql
select grantee, string_agg(privilege_type, ', ' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'ai_request_text'
  and grantee in ('anon', 'authenticated', 'PUBLIC')
group by grantee;
```

Expect exactly one row: `authenticated | DELETE, SELECT`. Anything else - an
`anon` row, or `INSERT` or `UPDATE` for `authenticated` - means a rider can
plant text or keep it past 90 days by moving `retain_until`; stop.

```sql
select
  has_function_privilege('anon', 'public.purge_expired_ai_request_text()', 'execute') as anon_can_purge,
  has_function_privilege('authenticated', 'public.purge_expired_ai_request_text()', 'execute') as rider_can_purge;
```

Expect `false`, `false`.

```sql
select grantee, string_agg(privilege_type, ', ' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'ai_requests_unretainable_previews'
group by grantee;

select count(*) as previews_left
from public.ai_requests
where prompt_redacted_preview is not null
  and created_at < '<when you ran the block>'::timestamptz;
```

Expect no `anon`, `authenticated` or `PUBLIC` row for the view (it lists request
ids for the health check, and `service_role` is the only reader), and
`previews_left` of `0`. The time bound is there because a request made since
the block can add one - every request did before the capture change, and a
rider who has turned question history on still does - and those are either
kept on purpose or cleared by the next 04:17 UTC run.

With no older preview left there is nothing for the first run to catch up on, so
`curl -s https://<your-app>/api/health` after the deploy should list
`{"name":"ai_text_retention","status":"ok",...,"detail":"0 overdue"}`.

**4. The day after, read whether the job ran.** `/api/health` notices a job that
never fires once a preview it should have nulled is 36 hours overdue, which on a
project serving AI requests every day is within a day or two. Reading the runs
answers sooner:

```sql
select status, return_message, start_time
from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'purge-expired-ai-request-text')
order by start_time desc
limit 5;
```

Expect a `succeeded` row from 04:17 UTC.

**5. Rollback, only before any rider's choice or text has been stored.** It
drops the table and the four consent columns, so once the settings screen or
capture has shipped it destroys records a rider made. Until then nothing writes
any of it.

```sql
-- hosted-ai-request-text-rollback: only before the notice and controls ship
begin;
select cron.unschedule('purge-expired-ai-request-text');
drop function if exists public.purge_expired_ai_request_text();
drop view if exists public.ai_requests_unretainable_previews;
drop table if exists public.ai_request_text;
drop function if exists public.ai_request_text_pin_retention();
alter table public.profiles
  drop column if exists ai_question_retention_notice_seen_at,
  drop column if exists ai_question_retention_opted_out_at,
  drop column if exists ai_question_retention_opted_in_at,
  drop column if exists ai_question_retention_requires_opt_in;
alter table public.ai_requests drop column if exists app_commit;
drop index if exists public.ai_requests_preview_created_idx;
drop index if exists public.ai_requests_request_id_user_id_key;
commit;
```

### Make question retention opt-in for every rider, by hand

`20260925001800` carries the owner's decision of 2026-09-25: for the beta, no
rider's question text is kept until they turn it on, and no jurisdiction is
detected. It makes `profiles.ai_question_retention_requires_opt_in` true for
every existing rider and the default for new ones, so the keep rule
`20260924001700` already states - through the `ai_requests_unretainable_previews`
view - keeps nothing for a rider until `opted_in_at` is set. It clears any
preview that stops being retainable, for the same `/api/health` reason as the
block above. Apply it after that block, and before merging the pull request that
ships the notice and controls.

**1. Apply.**

```sql
-- hosted-question-retention-opt-in: mirror of supabase/migrations/20260925001800_question_retention_opt_in_for_everyone.sql
begin;
alter table public.profiles
  alter column ai_question_retention_requires_opt_in set default true;

update public.profiles
   set ai_question_retention_requires_opt_in = true
 where not ai_question_retention_requires_opt_in;

update public.ai_requests r
   set prompt_redacted_preview = null
  from public.ai_requests_unretainable_previews v
 where v.request_id = r.request_id;
commit;
```

**2. Verify.**

```sql
select
  (select column_default from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'ai_question_retention_requires_opt_in') as default_value,
  (select count(*) from public.profiles
    where not ai_question_retention_requires_opt_in) as riders_keeping_by_default,
  (select count(*) from public.ai_requests_unretainable_previews) as previews_left;
```

Expect `true`, `0`, `0`.

**3. Rollback.** Only the default can be put back; which riders were `false`
before is not recorded, and under the earlier rule that was every rider.

```sql
-- hosted-question-retention-opt-in-rollback
alter table public.profiles
  alter column ai_question_retention_requires_opt_in set default false;
```

### Re-check the keep rule when capture writes, by hand

`20260926001900` makes the database ask again, at insert, whether the rider is
keeping: an `ai_request_text` row is dropped and an `ai_requests` preview is
written as null unless the notice has been seen, `opted_out_at` is null and
`opted_in_at` is set. It closes the window where a rider turns keeping off while
a question is in flight, which would otherwise leave a text row behind the
delete that turning it off runs. Apply it after the two blocks above, and before
merging the pull request that ships capture.

**1. Apply.**

```sql
-- hosted-capture-keep-rule: mirror of supabase/migrations/20260926001900_guard_rider_text_capture_at_write.sql
begin;
create or replace function public.enforce_rider_text_keep_rule()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1
     from public.profiles p
    where p.id = new.user_id
      and p.ai_question_retention_notice_seen_at is not null
      and p.ai_question_retention_opted_out_at is null
      and p.ai_question_retention_opted_in_at is not null
      for share;

  if found then
    return new;
  end if;

  if tg_table_name = 'ai_requests' then
    new.prompt_redacted_preview := null;
    return new;
  end if;

  return null;
end;
$$;

create or replace trigger ai_request_text_enforce_keep_rule
  before insert on public.ai_request_text
  for each row execute function public.enforce_rider_text_keep_rule();

create or replace trigger ai_requests_enforce_keep_rule
  before insert on public.ai_requests
  for each row
  when (new.prompt_redacted_preview is not null)
  execute function public.enforce_rider_text_keep_rule();
commit;
```

**2. Verify.**

```sql
select tgname, tgrelid::regclass as on_table, tgenabled
from pg_trigger
where tgname in ('ai_request_text_enforce_keep_rule', 'ai_requests_enforce_keep_rule')
order by tgname;
```

Expect two rows, `ai_request_text_enforce_keep_rule` on `ai_request_text` and
`ai_requests_enforce_keep_rule` on `ai_requests`, each with `tgenabled` `O`.

**3. Rollback.**

```sql
-- hosted-capture-keep-rule-rollback
begin;
drop trigger if exists ai_request_text_enforce_keep_rule on public.ai_request_text;
drop trigger if exists ai_requests_enforce_keep_rule on public.ai_requests;
drop function if exists public.enforce_rider_text_keep_rule();
commit;
```

### Confirm question capture after the deploy

The capture change writes `ai_request_text` and needs no SQL beyond the three
blocks above, which must already be applied, since the routes insert
`ai_requests.app_commit` and the text table. A route whose text insert fails still answers the rider and
reports the failure through `reportError`, so a missing table shows up in the
logs rather than as broken advice. After the deploy, sign in as a rider with Pro
access and:

1. Turn question history on under Settings > Race Engineer question history.
2. Ask Race Engineer one question containing a made-up phone number and link,
   such as `Front pushes on entry, call 555 123 4567 or see example.com`.
3. Reload Settings. The question is listed, reading `[phone]` and `[url]` where
   the number and link were, with a delete date 90 days out.
4. Delete it from the list, and confirm it is gone after a reload.

`npm run ai:requests` shows the matching `ai_requests` row with its preview, and
`select app_commit from public.ai_requests order by created_at desc limit 1` in
the SQL editor returns the deployed commit. Turn keeping off and ask again: the
new row's preview prints `-` and nothing is listed.

### Apply the replay export view by hand

`20260927002000` creates `ai_replay_export`, the one view
`npm run ai:export-replay` reads (docs/ai-replay-export.md). It is where the rule
for what may leave the database is written: text a rider is keeping now,
written after their latest opt-in and not yet past its `retain_until`, with no
`user_id`, `session_id` or `vehicle_id`. It reads `ai_request_text`, `ai_requests` and the
`profiles` retention columns and changes none of them, so applying it touches no
rider's data. Apply it after the three blocks above, and **before the first
export**: without it the script fails with `PGRST205` and writes nothing.

**1. Confirm the project can take it.** Read-only.

```sql
select
  to_regclass('public.ai_request_text') is not null as has_text_table,
  exists (select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'ai_requests'
            and column_name = 'app_commit') as has_app_commit,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name in ('ai_question_retention_notice_seen_at',
                          'ai_question_retention_opted_out_at',
                          'ai_question_retention_opted_in_at')) as retention_columns,
  case
    when to_regclass('public.ai_replay_export') is null then 'absent'
    when md5(regexp_replace(pg_get_viewdef(to_regclass('public.ai_replay_export')), '\s+', ' ', 'g'))
           = 'cbfa456413cb4c7db8a026cbd2fdc7b0'
     and (select reloptions from pg_class
           where oid = to_regclass('public.ai_replay_export')) = array['security_invoker=true']
      then 'as in 20260927002000'
    else 'DIFFERENT - stop'
  end as existing_view;
```

Expect `true`, `true`, `3`, `absent`. A `false` or a count under 3 means an
earlier block is missing; apply it first. `as in 20260927002000` means this
block already ran with exactly this definition, and re-running it is harmless.

**`DIFFERENT - stop` means a view of this name is already there and is not this
one. Stop.** Existence proves nothing about what a view exports: one with the
same columns and grants but without the opt-in or `retain_until` conditions
would export text no rider agreed to share. Read it with
`select pg_get_viewdef('public.ai_replay_export'::regclass)`, find out where it
came from, and compare it with the definition below before deciding anything.
The apply block would replace it, so do not run it until that is understood.

The check compares a hash of Postgres's own rendering of the view - the text
below, whitespace folded - taken on Postgres 17 (`major_version` in
`supabase/config.toml`) with `public` on the search path, as the SQL editor has
it. A different major version can render the same view differently; that also
reads `DIFFERENT - stop`, and comparing the text settles it. If the view in
`20260927002000` changes, regenerate the hash on a local stack with
`select md5(regexp_replace(pg_get_viewdef('public.ai_replay_export'::regclass), '\s+', ' ', 'g'))`
and replace it in both queries here.

```text
 SELECT t.request_id,
    t.route,
    t.created_at,
    t.retain_until,
    t.submitted,
    t.redaction_version,
    encode(sha256(convert_to((t.user_id)::text, 'UTF8'::name)), 'hex'::text) AS rider_key,
    r.app_commit,
    r.status,
    r.refusal_reason,
    r.policy_result,
    r.policy_violations,
    r.classifier_stage,
    r.model
   FROM ((ai_request_text t
     JOIN ai_requests r ON (((r.request_id = t.request_id) AND (r.user_id = t.user_id))))
     JOIN profiles p ON ((p.id = t.user_id)))
  WHERE ((t.retain_until > now()) AND (p.ai_question_retention_notice_seen_at IS NOT NULL) AND (p.ai_question_retention_opted_out_at IS NULL) AND (p.ai_question_retention_opted_in_at IS NOT NULL) AND (t.created_at >= GREATEST(p.ai_question_retention_notice_seen_at, p.ai_question_retention_opted_in_at)));
```

**2. Apply.**

```sql
-- hosted-ai-replay-export: mirror of supabase/migrations/20260927002000_add_ai_replay_export_view.sql
begin;
create or replace view public.ai_replay_export
  with (security_invoker = true)
as
select t.request_id,
       t.route,
       t.created_at,
       t.retain_until,
       t.submitted,
       t.redaction_version,
       encode(sha256(convert_to(t.user_id::text, 'UTF8')), 'hex') as rider_key,
       r.app_commit,
       r.status,
       r.refusal_reason,
       r.policy_result,
       r.policy_violations,
       r.classifier_stage,
       r.model
  from public.ai_request_text t
  join public.ai_requests r
    on r.request_id = t.request_id
   and r.user_id = t.user_id
  join public.profiles p
    on p.id = t.user_id
 where t.retain_until > now()
   and p.ai_question_retention_notice_seen_at is not null
   and p.ai_question_retention_opted_out_at is null
   and p.ai_question_retention_opted_in_at is not null
   and t.created_at >= greatest(p.ai_question_retention_notice_seen_at,
                                p.ai_question_retention_opted_in_at);

revoke all on public.ai_replay_export from public, anon, authenticated;
grant select on public.ai_replay_export to service_role;
commit;
```

**3. Verify.**

```sql
select
  case
    when to_regclass('public.ai_replay_export') is null then 'absent'
    when md5(regexp_replace(pg_get_viewdef(to_regclass('public.ai_replay_export')), '\s+', ' ', 'g'))
           = 'cbfa456413cb4c7db8a026cbd2fdc7b0'
     and (select reloptions from pg_class
           where oid = to_regclass('public.ai_replay_export')) = array['security_invoker=true']
      then 'as in 20260927002000'
    else 'DIFFERENT - stop'
  end as definition,
  has_table_privilege('anon', 'public.ai_replay_export', 'select') as anon_reads,
  has_table_privilege('authenticated', 'public.ai_replay_export', 'select') as rider_reads,
  has_table_privilege('service_role', 'public.ai_replay_export', 'select') as service_reads,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'ai_replay_export'
      and column_name in ('user_id', 'session_id', 'vehicle_id')) as identifying_columns,
  (select count(*) from public.ai_replay_export) as exportable_rows;
```

Expect `as in 20260927002000`, `false`, `false`, `true`, `0`, and
`exportable_rows` no more than
`select count(*) from public.ai_request_text` - zero until a rider has turned
question history on and asked something. `definition` is what proves the
opt-in, latest-opt-in and `retain_until` conditions and `security_invoker` are
the ones in the migration; the grant and column checks alone would pass a view
that exports every row. Anything but `as in 20260927002000` there: run the
rollback below and stop.

**4. Rollback.** Nothing depends on the view but the export script.

```sql
-- hosted-ai-replay-export-rollback
drop view if exists public.ai_replay_export;
```

### Apply session photos by hand

`20260926002000` carries the owner's decisions D2 and D3 of 2026-09-26 for the
mobile app. It adds `sessions.photo_url` (text, null until a photo is set), and
four owner-scoped policies on `storage.objects` for a public `session-photos`
bucket, the same four `vehicle-photos` has: a rider writes and deletes only under
their own `<user id>/` folder, and anyone holding the URL can view. The bucket
itself comes from `[storage.buckets.session-photos]` in `supabase/config.toml`,
which the SQL editor cannot read, so step 2 creates it with the same settings;
on a linked project `npx supabase seed buckets --linked` does the same. Hot tire
pressures (D2) need nothing here: they are optional keys inside the existing
`sessions.tires` JSON.

Apply and verify it before merging the pull request that adds the migration,
because the website reads the column from that deploy on. `deleteSession`
reads a session's `photo_url` and `deleteVehicle` reads it off every session on
the bike, to remove each photo from the public bucket before the rows go - a
row whose photo Storage did not confirm removing is kept, and the rider is told
to try again. On a database without the column PostgREST rejects those reads
with `42703`: every session delete fails, the bike delete confirmation cannot
load, and no bike can be deleted. The mobile app writes the column too. The
bike delete also needs the function in the next section.

The photo of a session is always the object `<user id>/<session id>.jpg`. After
a delete succeeds the website removes that path once more for every session it
deleted, which catches a phone upload that landed during the delete without
changing `photo_url` - a replacement under the same URL, or a first photo on a
session that had none. That second removal is best effort: a failure is
reported and the delete stands, and after a bike delete the rider is also told
a photo may still be online. It cannot see an upload that finishes after it,
so the mobile app carries the other half: upload with upsert to that path, then
set `photo_url`, and if that update affects zero rows - the session is gone -
remove the object it just uploaded.

**1. Precheck (read-only).**

```sql
select
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'sessions'
             and column_name = 'photo_url') as photo_url_column,
  (select count(*) from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (policyname like 'session-photos:%'
           or coalesce(qual, '') || coalesce(with_check, '') like '%session-photos%'))
    as session_photo_policies,
  (select count(*) from storage.buckets where id = 'session-photos') as bucket_rows,
  (select public from storage.buckets where id = 'session-photos') as bucket_public,
  (select allowed_mime_types from storage.buckets where id = 'session-photos') as bucket_mime_types,
  has_table_privilege('authenticated', 'public.sessions', 'update') as rider_can_update_sessions;
```

Expect `false`, `0`, then either `0` with two nulls (no bucket yet) or `1` with
the bucket's current settings (`npx supabase seed buckets --linked` already ran,
which the launch checklist and docs/local-development.md both allow), then `true`.

- `photo_url_column` `true`, or `session_photo_policies` above `0`, means part of
  the migration is already there: stop and compare against the migration rather
  than applying over it, because `create policy` is not idempotent and the
  transaction below would roll back on the first duplicate.
- An existing bucket is fine whatever its settings. Step 2 upserts it, so a
  bucket reading anything but `true` and `{image/*}` is brought into line there,
  and step 3 checks that it was.
- `rider_can_update_sessions` must be `true` - it is the grant that lets a rider
  set `photo_url` on their own session (`20260719001100`); if it is `false`, that
  section of this runbook comes first.

**2. Apply.**

```sql
-- hosted-session-photos: mirror of supabase/migrations/20260926002000_add_session_photos.sql
-- plus the bucket that supabase/config.toml declares
begin;
alter table public.sessions add column if not exists photo_url text;

create policy "session-photos: select own"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'session-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "session-photos: insert own"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'session-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "session-photos: update own"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'session-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'session-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "session-photos: delete own"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'session-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

insert into storage.buckets (id, name, public, allowed_mime_types)
values ('session-photos', 'session-photos', true, array['image/*'])
on conflict (id) do update
  set public = excluded.public,
      allowed_mime_types = excluded.allowed_mime_types;
commit;
```

**3. Verify.**

```sql
with expected(policyname, cmd, has_using, has_check) as (
  values ('session-photos: select own', 'SELECT', true, false),
         ('session-photos: insert own', 'INSERT', false, true),
         ('session-photos: update own', 'UPDATE', true, true),
         ('session-photos: delete own', 'DELETE', true, false)
)
select
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'sessions'
             and column_name = 'photo_url') as photo_url_column,
  (select count(*) from pg_policies p join expected e using (policyname)
    where p.schemaname = 'storage' and p.tablename = 'objects'
      and p.cmd = e.cmd
      and p.permissive = 'PERMISSIVE'
      and p.roles = array['authenticated']::name[]
      and p.qual is not distinct from
            case when e.has_using then '((bucket_id = ''session-photos''::text) AND ((storage.foldername(name))[1] = (auth.uid())::text))' end
      and p.with_check is not distinct from
            case when e.has_check then '((bucket_id = ''session-photos''::text) AND ((storage.foldername(name))[1] = (auth.uid())::text))' end)
    as owner_scoped_policies,
  (select count(*) from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname not in (select policyname from expected)
      and (policyname like 'session-photos:%'
           or coalesce(qual, '') || coalesce(with_check, '') like '%session-photos%'))
    as other_session_photo_policies,
  (select public from storage.buckets where id = 'session-photos') as bucket_public,
  (select allowed_mime_types from storage.buckets where id = 'session-photos') as bucket_mime_types;
```

Expect `true`, `4`, `0`, `true`, `{image/*}`.

`owner_scoped_policies` counts a policy only when its command, role
(`authenticated` alone), and its `using` and `with check` expressions are exactly
the migration's - the bucket and the rider's own first folder, as Postgres
prints them back. A policy with the right name but a weaker predicate, a wider
role or a missing clause reads below `4`. `other_session_photo_policies` catches
an extra policy naming the bucket, which could widen access beside the four; a
policy on `storage.objects` that names no bucket at all is outside what it can
see. Row 22 of `scripts/sql/audit-migrations-against-database.sql` applies the
same exact comparison and then reads `present`.

**4. Rollback.** Dropping the column discards every `photo_url`, so this is for
before any photo is stored, and before the release that reads it deploys - once
it has, dropping the column breaks session and bike deletes as above. Storage refuses a delete from `storage.buckets` in
SQL ("Direct deletion from storage tables is not allowed"), so after this block
delete the `session-photos` bucket from the dashboard's Storage page, emptying it
first if it holds anything.

```sql
-- hosted-session-photos-rollback
begin;
drop policy if exists "session-photos: select own" on storage.objects;
drop policy if exists "session-photos: insert own" on storage.objects;
drop policy if exists "session-photos: update own" on storage.objects;
drop policy if exists "session-photos: delete own" on storage.objects;
alter table public.sessions drop column if exists photo_url;
commit;
```

### Guard bike deletes by hand

`20260926002100` adds `public.delete_vehicle_if_sessions_unchanged(uuid, jsonb)`,
which `deleteVehicle` calls instead of a plain delete. The website removes the
photos of every session on the bike, and the bike's own, first, then calls it
with the sessions it read; the function locks the bike and those sessions, and
deletes only if they are still exactly those - a session, or a session photo
under a new URL, synced from a phone in between raises `TT409`, the bike stays,
and the rider is asked to reload. A photo uploaded to a session's existing path
does not change its URL and passes; the website removes every cascaded session's
path again after the delete for that case (see the section above). It is
`security invoker`, so RLS applies as for any rider query. Apply it right after
"Apply session photos by hand", and before merging the pull request that adds
it: without it every bike delete fails.

**1. Precheck (read-only).**

```sql
select to_regprocedure('public.delete_vehicle_if_sessions_unchanged(uuid,jsonb)') is not null
  as function_exists;
```

Expect `false`. `true` means it is already there: compare it with the migration
rather than applying over it (the block is `create or replace`, so re-running it
is harmless, but a different definition is a finding).

**2. Apply.**

```sql
-- hosted-delete-vehicle-guard: mirror of supabase/migrations/20260926002100_delete_vehicle_if_sessions_unchanged.sql
begin;
create or replace function public.delete_vehicle_if_sessions_unchanged(
  p_vehicle_id uuid,
  p_expected_sessions jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_photo_url text;
begin
  if jsonb_typeof(p_expected_sessions) is distinct from 'array' then
    raise exception 'p_expected_sessions must be an array' using errcode = '22023';
  end if;

  select v.photo_url
    into v_photo_url
    from public.vehicles v
   where v.id = p_vehicle_id
     and v.user_id = auth.uid()
     for update;

  if not found then
    return null;
  end if;

  perform 1
     from public.sessions s
    where s.vehicle_id = p_vehicle_id
      for update;

  if exists (
    (select s.id::text, s.photo_url
       from public.sessions s
      where s.vehicle_id = p_vehicle_id
     except
     select e ->> 'id', e ->> 'photo_url'
       from jsonb_array_elements(p_expected_sessions) e)
    union all
    (select e ->> 'id', e ->> 'photo_url'
       from jsonb_array_elements(p_expected_sessions) e
     except
     select s.id::text, s.photo_url
       from public.sessions s
      where s.vehicle_id = p_vehicle_id)
  ) then
    raise exception 'the sessions on this vehicle changed since they were read'
      using errcode = 'TT409';
  end if;

  delete from public.vehicles
   where id = p_vehicle_id
     and user_id = auth.uid();

  return jsonb_build_object('id', p_vehicle_id, 'photo_url', v_photo_url);
end;
$$;

revoke all on function public.delete_vehicle_if_sessions_unchanged(uuid, jsonb) from public, anon;
grant execute on function public.delete_vehicle_if_sessions_unchanged(uuid, jsonb) to authenticated;
commit;
```

**3. Verify.**

```sql
select
  p.prosecdef as security_definer,
  p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as rider_can_execute,
  has_function_privilege('anon', p.oid, 'execute') as anon_can_execute
from pg_proc p
where p.oid = to_regprocedure('public.delete_vehicle_if_sessions_unchanged(uuid,jsonb)');
```

Expect one row: `false`, `{"search_path=\"\""}` (an empty `search_path`, as Postgres quotes it), `true`, `false`. Row 23 of
`scripts/sql/audit-migrations-against-database.sql` then reads `present`, and
`/api/health`'s `schema_contract` check stops naming the function.

**4. Rollback.** Only together with a rollback of the release that calls it,
since every bike delete fails without it.

```sql
-- hosted-delete-vehicle-guard-rollback
begin;
drop function if exists public.delete_vehicle_if_sessions_unchanged(uuid, jsonb);
commit;
```

### Apply the session create function by hand

`20260927002200` adds `public.create_session_with_laps(uuid, jsonb, jsonb, jsonb)`,
which `POST /api/mobile/sessions` writes every session through. It inserts the
session row, its laps (through `replace_session_laps`) and its environment in
one transaction, so a failure leaves none of them, and it is idempotent on the
session id the phone minted: a session of the rider's with that id is answered
as a replay and nothing is written. It refuses, before writing anything, a
vehicle that is not the rider's (`TT404`, which the route answers 400 so the
phone parks it). It is `security invoker`, so RLS applies as
for any rider query. Apply it before merging the pull request that adds it:
without it every session the phone sends is answered 503 and retried.

The website form writes through it too since the session writers were made one:
its server action mints an id per save and makes the same call. So on a project
without this function no session can be saved from the website either, and on
one without "Close session ownership, deleted-session replays and the free-plan
race by hand" below the form saves with no free-plan cap at all, since that
block is where the cap is counted. Confirm both are applied (each block's own
verification) before deploying that release.

**1. Precheck (read-only).**

```sql
select to_regprocedure('public.create_session_with_laps(uuid,jsonb,jsonb,jsonb)') is not null
  as function_exists;
```

Expect `false`. `true` means it is already there: compare it with the migration
rather than applying over it (the block is `create or replace`, so re-running it
is harmless, but a different definition is a finding).

**2. Apply.**

```sql
-- hosted-session-create: mirror of supabase/migrations/20260927002200_add_create_session_with_laps.sql
begin;
create or replace function public.create_session_with_laps(
  p_session_id uuid,
  p_session jsonb,
  p_laps jsonb,
  p_environment jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_session public.sessions;
begin
  if auth.uid() is null then
    raise exception 'create_session_with_laps needs a signed-in rider' using errcode = '42501';
  end if;

  select s.* into v_session
    from public.sessions s
   where s.id = p_session_id
     and s.user_id = auth.uid();

  if found then
    return jsonb_build_object('replayed', true, 'session', to_jsonb(v_session));
  end if;

  if not exists (
    select 1
      from public.vehicles v
     where v.id = (p_session ->> 'vehicle_id')::uuid
       and v.user_id = auth.uid()
  ) then
    raise exception 'the vehicle this session names is not one of this rider''s'
      using errcode = 'TT404';
  end if;

  begin
    insert into public.sessions (
      id, user_id, vehicle_id, track_id, track_name, layout_id, layout_name,
      date, start_time, session_number, conditions, tires, suspension,
      alignment, enabled_modules, extra_modules, notes
    )
    select
      p_session_id, auth.uid(), r.vehicle_id, r.track_id, r.track_name, r.layout_id, r.layout_name,
      r.date, r.start_time, r.session_number, r.conditions, r.tires, r.suspension,
      r.alignment, coalesce(r.enabled_modules, '{}'::jsonb), r.extra_modules, r.notes
    from jsonb_populate_record(null::public.sessions, p_session) r
    returning * into v_session;
  exception when unique_violation then
    select s.* into v_session
      from public.sessions s
     where s.id = p_session_id
       and s.user_id = auth.uid();

    if found then
      return jsonb_build_object('replayed', true, 'session', to_jsonb(v_session));
    end if;

    raise;
  end;

  perform public.replace_session_laps(auth.uid(), p_session_id, p_laps, '[]'::jsonb);

  if p_environment is not null then
    insert into public.session_environment (
      user_id, session_id, ambient_temperature_c, track_temperature_c,
      humidity_percent, weather_condition, surface_condition, source
    )
    select
      auth.uid(), p_session_id, r.ambient_temperature_c, r.track_temperature_c,
      r.humidity_percent, r.weather_condition, r.surface_condition, coalesce(r.source, 'manual')
    from jsonb_populate_record(null::public.session_environment, p_environment) r;
  end if;

  return jsonb_build_object('replayed', false, 'session', to_jsonb(v_session));
end;
$$;

revoke all on function public.create_session_with_laps(uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_session_with_laps(uuid, jsonb, jsonb, jsonb) to authenticated;
commit;
```

**3. Verify.**

```sql
-- hosted-session-create-verify
select
  p.prosecdef as security_definer,
  p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as rider_can_execute,
  has_function_privilege('anon', p.oid, 'execute') as anon_can_execute,
  md5(p.prosrc) = '8c9d41c909128fbf696780c5b0c0d5ce' as definition_is_the_migration
from pg_proc p
where p.oid = to_regprocedure('public.create_session_with_laps(uuid,jsonb,jsonb,jsonb)');
```

Expect one row: `false`, `{"search_path=\"\""}` (an empty `search_path`, as Postgres quotes it), `true`, `false`, `true`.
The last column compares the md5 of the installed function body with the body
in the migration, so it is `true` only when what is installed is exactly the
block above: an older copy, a hand edit or a partial paste all read `false`. If
it reads `false`, run the apply block again rather than editing the function in
place - unless "Close session ownership, deleted-session replays and the
free-plan race by hand" below has been applied, which replaces the body on
purpose; its own verify query is then the one to read. Row 25 of
`scripts/sql/audit-migrations-against-database.sql` then reads `present`, and
`/api/health`'s `schema_contract` check stops naming the function.

**4. Rollback.** Only together with a rollback of the release that calls it,
since every session the phone sends fails without it.

```sql
-- hosted-session-create-rollback
begin;
drop function if exists public.create_session_with_laps(uuid, jsonb, jsonb, jsonb);
commit;
```

### Close session ownership, deleted-session replays and the free-plan race by hand

`20260928002300` makes three changes to how a session is written, and they are
applied together so one paste takes all three:

- **A session's vehicle has to be the rider's.** `sessions: insert own` and
  `sessions: update own` now also require `vehicle_id` to name one of the
  rider's own vehicles, so no path - the website form, the phone, or a request
  crafted against the Data API - can store a session on, or move one onto,
  someone else's vehicle. The website form answers the refusal with "not in
  your garage"; the phone already had its own check and keeps it.
- **A deleted session stays deleted.** A new table, `deleted_sessions`, records
  the id of every deleted session through a trigger on `sessions`, and
  `create_session_with_laps` answers a create on a recorded id as a replay that
  wrote nothing, so a phone retrying a save whose answer was lost cannot bring
  back a session the rider has since deleted. Riders can read their own rows
  and write none.
- **The free-plan cap holds when two saves arrive together.**
  `create_session_with_laps` now counts a free rider's sessions itself, under a
  per-rider lock, and refuses the eleventh as `TT402` (answered 402, which the
  phone parks). Its signature is unchanged.

Apply it before merging the pull request that adds it. The release must not
deploy first: it reads `deleted_sessions` before every phone save, so every
phone save would be answered 503 until the table exists. Until the release
deploys, the release before it keeps working: its phone path counts first, as
it always did, and a save that loses the race is answered 503 and retried
rather than stored. A replay of a deleted session in that window is also
answered 503 and retried, and is answered as handled once the release is out.

**1. Precheck (read-only).**

```sql
-- hosted-session-ownership-precheck
select
  to_regclass('public.deleted_sessions') is not null as tombstones_exist,
  to_regprocedure('public.record_deleted_session()') is not null as trigger_function_exists,
  (select md5(p.prosrc) = '8c9d41c909128fbf696780c5b0c0d5ce'
     from pg_proc p
    where p.oid = to_regprocedure('public.create_session_with_laps(uuid,jsonb,jsonb,jsonb)'))
    as create_function_is_20260927002200,
  (select count(*)
     from public.sessions s
     join public.vehicles v on v.id = s.vehicle_id
    where v.user_id <> s.user_id) as sessions_on_another_riders_vehicle,
  (select count(*) from pg_policies p
     join (values
       ('sessions: select own', 'Users can select own sessions', 'SELECT', '(auth.uid() = user_id)', null),
       ('sessions: insert own', 'Users can insert own sessions', 'INSERT', null, '(auth.uid() = user_id)'),
       ('sessions: update own', 'Users can update own sessions', 'UPDATE', '(auth.uid() = user_id)', '(auth.uid() = user_id)'),
       ('sessions: delete own', 'Users can delete own sessions', 'DELETE', '(auth.uid() = user_id)', null)
     ) as e(repo_name, hosted_name, cmd, qual, with_check)
       on p.policyname in (e.repo_name, e.hosted_name)
    where p.schemaname = 'public' and p.tablename = 'sessions'
      and p.cmd = e.cmd
      and p.permissive = 'PERMISSIVE'
      and p.roles = array['public']::name[]
      and p.qual is not distinct from e.qual
      and p.with_check is not distinct from e.with_check) = 4
  and (select count(*) from pg_policies p
        where p.schemaname = 'public' and p.tablename = 'sessions') = 4
    as session_policies_are_a_known_baseline;

select tablename, policyname, cmd, permissive, roles, qual, with_check
  from pg_policies
 where schemaname = 'public' and tablename in ('sessions', 'deleted_sessions')
 order by tablename, policyname;
```

Expect `false`, `false`, `true`, `0`, `true` from the first query. `true` in either of
the first two means some of this is already there: run the verify query below
rather than applying over it. `false` in the third means the installed function
is not the one "Apply the session create function by hand" installs - apply
that section first. A count above `0` in the last column is a finding to decide
before going on: those sessions sit on another rider's vehicle, their own rider
could no longer edit them once the update policy checks the vehicle, and the
vehicle's owner deleting it would take them.

The last column is `true` when `sessions` has exactly four policies and each
is one the apply block knows: `PERMISSIVE` for `{public}`, the command its name
says, and `(auth.uid() = user_id)` as `qual` on select, update and delete and
as `with_check` on insert and update. **The hosted project names them
differently from the repository**: "Users can select own sessions", "Users can
insert own sessions", "Users can update own sessions" and "Users can delete own
sessions", where the baseline migration says "sessions: select own" and so on,
because the baseline was reconstructed rather than read off the project. Both
sets pass this column. The apply block renames the hosted ones to the
repository's names before it changes them, so after it the hosted project
carries the names the verify query and every later migration expect. `false`
is a finding to decide before going on: the second query lists each policy
with its command, roles and expressions so the difference can be read off.

**2. Apply.**

```sql
-- hosted-session-ownership: mirror of supabase/migrations/20260928002300_session_vehicle_ownership_and_deleted_sessions.sql
begin;
create table if not exists public.deleted_sessions (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  deleted_at timestamptz not null default now(),
  primary key (user_id, session_id)
);

alter table public.deleted_sessions enable row level security;

create policy "deleted_sessions: select own"
  on public.deleted_sessions for select
  using (auth.uid() = user_id);

-- A rider reads their own - `create_session_with_laps` is security invoker - and
-- writes none: only the trigger does. The revoke comes first because the hosted
-- project's legacy default privileges hand every new table to anon and
-- authenticated with `grant all`.
revoke all on public.deleted_sessions from public, anon, authenticated;
grant select on public.deleted_sessions to authenticated;

-- security definer because it writes a table no rider may insert into, and
-- because an account delete runs as the auth service, which holds no grant on
-- it. It cannot be called directly - it returns `trigger` - but the execute
-- decision is written down here as for every security definer function.
create or replace function public.record_deleted_session()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from auth.users u where u.id = old.user_id) then
    insert into public.deleted_sessions (user_id, session_id)
    values (old.user_id, old.id)
    on conflict do nothing;
  end if;
  return old;
end;
$$;

revoke all on function public.record_deleted_session() from public, anon, authenticated;

drop trigger if exists sessions_record_deleted on public.sessions;
create trigger sessions_record_deleted
  after delete on public.sessions
  for each row execute function public.record_deleted_session();

do $$
declare
  v_policy record;
begin
  for v_policy in
    select r.hosted_name, r.repo_name
      from (values
        ('Users can select own sessions', 'sessions: select own'),
        ('Users can insert own sessions', 'sessions: insert own'),
        ('Users can update own sessions', 'sessions: update own'),
        ('Users can delete own sessions', 'sessions: delete own')
      ) as r(hosted_name, repo_name)
     where exists (
       select 1
         from pg_catalog.pg_policies p
        where p.schemaname = 'public'
          and p.tablename = 'sessions'
          and p.policyname = r.hosted_name
     )
  loop
    execute pg_catalog.format('alter policy %I on public.sessions rename to %I', v_policy.hosted_name, v_policy.repo_name);
  end loop;
end;
$$;

alter policy "sessions: insert own"
  on public.sessions
  with check (
    auth.uid() = user_id
    and exists (
      select 1
        from public.vehicles v
       where v.id = sessions.vehicle_id
         and v.user_id = auth.uid()
    )
  );

alter policy "sessions: update own"
  on public.sessions
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (
      select 1
        from public.vehicles v
       where v.id = sessions.vehicle_id
         and v.user_id = auth.uid()
    )
  );

create or replace function public.create_session_with_laps(
  p_session_id uuid,
  p_session jsonb,
  p_laps jsonb,
  p_environment jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_session public.sessions;
  v_unlimited boolean;
begin
  if auth.uid() is null then
    raise exception 'create_session_with_laps needs a signed-in rider' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('create_session_with_laps:' || auth.uid()::text, 0));

  select s.* into v_session
    from public.sessions s
   where s.id = p_session_id
     and s.user_id = auth.uid();

  if found then
    return jsonb_build_object('replayed', true, 'session', to_jsonb(v_session));
  end if;

  if exists (
    select 1
      from public.deleted_sessions d
     where d.user_id = auth.uid()
       and d.session_id = p_session_id
  ) then
    return jsonb_build_object('replayed', true, 'deleted', true, 'session', null);
  end if;

  select p.tier = 'pro'
         or (p.beta_access_expires_at > now()
             and (p.beta_access_started_at is null or p.beta_access_started_at <= now()))
    into v_unlimited
    from public.profiles p
   where p.id = auth.uid();

  if not coalesce(v_unlimited, false)
     and (select count(*) from public.sessions s where s.user_id = auth.uid()) >= 10 then
    raise exception 'the free plan holds 10 sessions' using errcode = 'TT402';
  end if;

  if not exists (
    select 1
      from public.vehicles v
     where v.id = (p_session ->> 'vehicle_id')::uuid
       and v.user_id = auth.uid()
  ) then
    raise exception 'the vehicle this session names is not one of this rider''s'
      using errcode = 'TT404';
  end if;

  begin
    insert into public.sessions (
      id, user_id, vehicle_id, track_id, track_name, layout_id, layout_name,
      date, start_time, session_number, conditions, tires, suspension,
      alignment, enabled_modules, extra_modules, notes
    )
    select
      p_session_id, auth.uid(), r.vehicle_id, r.track_id, r.track_name, r.layout_id, r.layout_name,
      r.date, r.start_time, r.session_number, r.conditions, r.tires, r.suspension,
      r.alignment, coalesce(r.enabled_modules, '{}'::jsonb), r.extra_modules, r.notes
    from jsonb_populate_record(null::public.sessions, p_session) r
    returning * into v_session;
  exception when unique_violation then
    select s.* into v_session
      from public.sessions s
     where s.id = p_session_id
       and s.user_id = auth.uid();

    if found then
      return jsonb_build_object('replayed', true, 'session', to_jsonb(v_session));
    end if;

    raise;
  end;

  perform public.replace_session_laps(auth.uid(), p_session_id, p_laps, '[]'::jsonb);

  if p_environment is not null then
    insert into public.session_environment (
      user_id, session_id, ambient_temperature_c, track_temperature_c,
      humidity_percent, weather_condition, surface_condition, source
    )
    select
      auth.uid(), p_session_id, r.ambient_temperature_c, r.track_temperature_c,
      r.humidity_percent, r.weather_condition, r.surface_condition, coalesce(r.source, 'manual')
    from jsonb_populate_record(null::public.session_environment, p_environment) r;
  end if;

  return jsonb_build_object('replayed', false, 'session', to_jsonb(v_session));
end;
$$;

revoke all on function public.create_session_with_laps(uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_session_with_laps(uuid, jsonb, jsonb, jsonb) to authenticated;
commit;
```

The block is one transaction, so a failure applies none of it. It is not
re-runnable once it has succeeded - `create policy` has no `if not exists` -
and a second paste fails on that statement and changes nothing.

**3. Verify.**

```sql
-- hosted-session-ownership-verify
select
  (select md5(p.prosrc) = 'd511ff7c7be1ab357c5a1dd207c639ab'
          and not p.prosecdef
          and p.proconfig = array['search_path=""']
          and has_function_privilege('authenticated', p.oid, 'execute')
          and not has_function_privilege('anon', p.oid, 'execute')
     from pg_proc p
    where p.oid = to_regprocedure('public.create_session_with_laps(uuid,jsonb,jsonb,jsonb)'))
    as create_function_is_the_migration,
  (select md5(p.prosrc) = 'f683960a5a0bd7344368cc936e3120b4'
          and p.prosecdef
          and p.proconfig = array['search_path=""']
          and not has_function_privilege('authenticated', p.oid, 'execute')
          and not has_function_privilege('anon', p.oid, 'execute')
     from pg_proc p
    where p.oid = to_regprocedure('public.record_deleted_session()'))
    as trigger_function_is_the_migration,
  (exists (select 1 from pg_trigger t
            where t.tgrelid = to_regclass('public.sessions')
              and t.tgname = 'sessions_record_deleted'
              and t.tgfoid = to_regprocedure('public.record_deleted_session()')
              and t.tgtype = 9
              and t.tgenabled = 'O'
              and t.tgnargs = 0
              and t.tgqual is null
              and not t.tgisinternal)
   and (select count(*) from pg_trigger t
         where t.tgfoid = to_regprocedure('public.record_deleted_session()')) = 1)
    as trigger_is_exact,
  case when to_regclass('public.deleted_sessions') is null then false
       else (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.deleted_sessions'))
            and has_table_privilege('authenticated', 'public.deleted_sessions', 'select')
            and not has_table_privilege('authenticated', 'public.deleted_sessions', 'insert, update, delete')
            and not has_table_privilege('anon', 'public.deleted_sessions', 'select, insert, update, delete')
  end as tombstones_are_read_only_to_riders,
  (select count(*) from pg_policies p
     join (values
       ('sessions', 'sessions: select own', 'SELECT', '(auth.uid() = user_id)', null),
       ('sessions', 'sessions: insert own', 'INSERT', null, '7c9b3da91045db80e54e45052117e6e2'),
       ('sessions', 'sessions: update own', 'UPDATE', '(auth.uid() = user_id)', '7c9b3da91045db80e54e45052117e6e2'),
       ('sessions', 'sessions: delete own', 'DELETE', '(auth.uid() = user_id)', null),
       ('deleted_sessions', 'deleted_sessions: select own', 'SELECT', '(auth.uid() = user_id)', null)
     ) as e(tablename, policyname, cmd, qual, with_check_md5)
       on e.tablename = p.tablename and e.policyname = p.policyname
    where p.schemaname = 'public'
      and p.cmd = e.cmd
      and p.permissive = 'PERMISSIVE'
      and p.roles = array['public']::name[]
      and p.qual is not distinct from e.qual
      and md5(replace(p.with_check, 'public.vehicles', 'vehicles')) is not distinct from e.with_check_md5)
    as exact_policies,
  (select count(*) from pg_policies p
    where p.schemaname = 'public' and p.tablename in ('sessions', 'deleted_sessions'))
    as all_policies;
```

Expect one row: `true`, `true`, `true`, `true`, `5`, `5`. Every column proves
an object by what it is, not by its name:

- The two md5 columns compare each installed function body with the
  migration's, so an older copy, a hand edit or a partial paste reads `false`.
- `trigger_is_exact` is `true` only for an `AFTER DELETE ... FOR EACH ROW`
  trigger on `sessions` that calls `record_deleted_session()`, is enabled, has
  no `WHEN` clause and no arguments, and is the only trigger calling that
  function. One that kept the name but fires per statement, on another event
  or into another function writes no record, and a phone retry would then
  bring a deleted session back.
- `exact_policies` counts the policies on `sessions` and `deleted_sessions`
  whose whole definition matches: name, command, `PERMISSIVE`, role `public`,
  `using`, and `with check`. The apply block's `alter policy` cannot change a
  policy's command, so a policy of the right name made `for all` by hand
  survives the paste and is caught only here. The vehicle check is compared by
  its md5 as `pg_policies` prints it; the `replace` takes out the one
  qualifier that depends on the reader's `search_path`, so it reads the same in
  the SQL editor as anywhere else.
- `all_policies` counts every policy on the two tables. Permissive policies
  are combined with OR, so a sixth one - added by hand in the dashboard, say -
  can let through a row the vehicle check refuses, or show riders each other's
  records, while all five named ones still match.

Any other value is a finding: run the precheck's second query to see which
policy differs. Row 26 of `scripts/sql/audit-migrations-against-database.sql`
applies the same checks and then reads `present`, and row 25 still does.

**4. Rollback.** Only together with a rollback of the release that expects it:
that release reads `deleted_sessions` before every phone save, so without the
table every phone save is answered 503 and retried, for every rider; and it no
longer counts a phone save's sessions itself, so without the function's cap a
free rider's phone saves would not be capped at all. It restores the
20260927002200 function, the baseline's two policy expressions, and drops the
trigger and the table - with every id recorded in it. It keeps the policy names
the apply block gave the hosted project ("sessions: insert own" and so on)
rather than renaming them back to "Users can ... own sessions": nothing reads a
policy by name except these blocks and the migrations, all of which use the
repository's names, and the apply block renames only what it finds, so it can
be pasted again after a rollback either way.

```sql
-- hosted-session-ownership-rollback
begin;
create or replace function public.create_session_with_laps(
  p_session_id uuid,
  p_session jsonb,
  p_laps jsonb,
  p_environment jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_session public.sessions;
begin
  if auth.uid() is null then
    raise exception 'create_session_with_laps needs a signed-in rider' using errcode = '42501';
  end if;

  select s.* into v_session
    from public.sessions s
   where s.id = p_session_id
     and s.user_id = auth.uid();

  if found then
    return jsonb_build_object('replayed', true, 'session', to_jsonb(v_session));
  end if;

  if not exists (
    select 1
      from public.vehicles v
     where v.id = (p_session ->> 'vehicle_id')::uuid
       and v.user_id = auth.uid()
  ) then
    raise exception 'the vehicle this session names is not one of this rider''s'
      using errcode = 'TT404';
  end if;

  begin
    insert into public.sessions (
      id, user_id, vehicle_id, track_id, track_name, layout_id, layout_name,
      date, start_time, session_number, conditions, tires, suspension,
      alignment, enabled_modules, extra_modules, notes
    )
    select
      p_session_id, auth.uid(), r.vehicle_id, r.track_id, r.track_name, r.layout_id, r.layout_name,
      r.date, r.start_time, r.session_number, r.conditions, r.tires, r.suspension,
      r.alignment, coalesce(r.enabled_modules, '{}'::jsonb), r.extra_modules, r.notes
    from jsonb_populate_record(null::public.sessions, p_session) r
    returning * into v_session;
  exception when unique_violation then
    select s.* into v_session
      from public.sessions s
     where s.id = p_session_id
       and s.user_id = auth.uid();

    if found then
      return jsonb_build_object('replayed', true, 'session', to_jsonb(v_session));
    end if;

    raise;
  end;

  perform public.replace_session_laps(auth.uid(), p_session_id, p_laps, '[]'::jsonb);

  if p_environment is not null then
    insert into public.session_environment (
      user_id, session_id, ambient_temperature_c, track_temperature_c,
      humidity_percent, weather_condition, surface_condition, source
    )
    select
      auth.uid(), p_session_id, r.ambient_temperature_c, r.track_temperature_c,
      r.humidity_percent, r.weather_condition, r.surface_condition, coalesce(r.source, 'manual')
    from jsonb_populate_record(null::public.session_environment, p_environment) r;
  end if;

  return jsonb_build_object('replayed', false, 'session', to_jsonb(v_session));
end;
$$;

revoke all on function public.create_session_with_laps(uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_session_with_laps(uuid, jsonb, jsonb, jsonb) to authenticated;

alter policy "sessions: insert own"
  on public.sessions
  with check (auth.uid() = user_id);

alter policy "sessions: update own"
  on public.sessions
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists sessions_record_deleted on public.sessions;
drop function if exists public.record_deleted_session();
drop table if exists public.deleted_sessions;
commit;
```

### Take back a refused save's track safely, by hand

`20260930002400` adds `public.delete_auto_created_track_if_unused(uuid)`. A
session save that names a circuit the rider has never logged creates their own
track first and then calls `create_session_with_laps`; when that call is refused
(the free-plan cap, a vehicle that is not theirs, a constraint) the save takes
the track back. It used to do that with a plain delete, which could take the
track out from under a session another save had just stored against it, leaving
that session with a name and no track. The function locks the track row, and
deletes it only when it is the caller's own unseeded track and no session
references it. Apply it before merging the pull request that calls it.

Without it nothing is refused that would otherwise save: the save's take-back
call fails, is reported to Sentry as `session-track-rollback`, and leaves a
stray custom track in that rider's list - which on the free plan spends one of
their three slots. `/api/health`'s `schema_contract` names the function until it
is applied.

**1. Precheck (read-only).**

```sql
-- hosted-auto-track-rollback-precheck
select
  to_regprocedure('public.delete_auto_created_track_if_unused(uuid)') is not null as function_exists,
  has_table_privilege('authenticated', 'public.tracks', 'update') as rider_can_lock_tracks;
```

Expect `false`, `true`. `function_exists = true` means it is already there:
compare it with the migration rather than applying over it (the block is
`create or replace`, so re-running it is harmless, but a different definition is
a finding). `rider_can_lock_tracks = false` stops here: the function locks the
track `for update` as the rider, which needs that privilege
(`20260719001100`), and would fail on every call without it.

**2. Apply.**

```sql
-- hosted-auto-track-rollback: mirror of supabase/migrations/20260930002400_delete_auto_created_track_if_unused.sql
begin;
create or replace function public.delete_auto_created_track_if_unused(p_track_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1
     from public.tracks t
    where t.id = p_track_id
      and t.created_by = auth.uid()
      and not t.is_seeded
      for update;

  if not found then
    return false;
  end if;

  if exists (select 1 from public.sessions s where s.track_id = p_track_id) then
    return false;
  end if;

  delete from public.tracks t
   where t.id = p_track_id
     and t.created_by = auth.uid()
     and not t.is_seeded;

  return true;
end;
$$;

revoke all on function public.delete_auto_created_track_if_unused(uuid) from public, anon;
grant execute on function public.delete_auto_created_track_if_unused(uuid) to authenticated;
commit;
```

**3. Verify.**

```sql
-- hosted-auto-track-rollback-verify
select
  p.prosecdef as security_definer,
  p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as rider_can_execute,
  has_function_privilege('anon', p.oid, 'execute') as anon_can_execute,
  md5(p.prosrc) = '7f101aee6dea2c710011d0684e0faa13' as definition_is_the_migration
from pg_proc p
where p.oid = to_regprocedure('public.delete_auto_created_track_if_unused(uuid)');
```

Expect one row: `false`, `{"search_path=\"\""}` (an empty `search_path`, as Postgres quotes it), `true`, `false`, `true`.
The last column compares the md5 of the installed function body with the body
in the migration, so it is `true` only when what is installed is exactly the
block above. If it reads `false`, run the apply block again rather than editing
the function in place - unless "Let the track take-back see every rider's
sessions, by hand" below has been applied, which replaces the body on purpose;
its own verify query is then the one to read. Row 27 of
`scripts/sql/audit-migrations-against-database.sql` then reads `present`, and
`/api/health`'s `schema_contract` check stops naming the function.

**4. Rollback.** Harmless to the saves themselves: without the function a
refused save keeps the track it created, as described above.

```sql
-- hosted-auto-track-rollback-rollback
begin;
drop function if exists public.delete_auto_created_track_if_unused(uuid);
commit;
```

### Let the track take-back see every rider's sessions, by hand

`20261001002500` follows "Take back a refused save's track safely, by hand"
above and needs it applied first. That function checked "does any session use
this track?" as the rider, so it saw only their own sessions - and another
rider's session can point at a rider's custom track, since the foreign key does
not know the track is private. The take-back then deleted the track and cleared
that other rider's link. This adds `public.auto_created_track_is_referenced(uuid)`,
`security definer` so it sees every session, answering only for the caller's
own auto-created track (null for any other track, so it cannot be used to
probe), and makes the take-back call it. The take-back itself stays
`security invoker`. Apply it before merging the pull request that adds it.

**1. Precheck (read-only).**

```sql
-- hosted-track-reference-check-precheck
select
  (select md5(p.prosrc) = '7f101aee6dea2c710011d0684e0faa13'
     from pg_proc p
    where p.oid = to_regprocedure('public.delete_auto_created_track_if_unused(uuid)')) as take_back_is_20260930002400,
  to_regprocedure('public.auto_created_track_is_referenced(uuid)') is not null as check_exists;
```

Expect `true`, `false`. A null or `false` first column means the block above has
not been applied, or was changed: apply and verify it first. `check_exists =
true` means this block already ran; read its verify instead of applying again.

**2. Apply.**

```sql
-- hosted-track-reference-check: mirror of supabase/migrations/20261001002500_auto_created_track_reference_check_sees_every_session.sql
begin;
create or replace function public.auto_created_track_is_referenced(p_track_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
      from public.tracks t
     where t.id = p_track_id
       and t.created_by = auth.uid()
       and not t.is_seeded
  ) then
    return null;
  end if;

  return exists (select 1 from public.sessions s where s.track_id = p_track_id);
end;
$$;

revoke all on function public.auto_created_track_is_referenced(uuid) from public, anon, authenticated;
grant execute on function public.auto_created_track_is_referenced(uuid) to authenticated;

create or replace function public.delete_auto_created_track_if_unused(p_track_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1
     from public.tracks t
    where t.id = p_track_id
      and t.created_by = auth.uid()
      and not t.is_seeded
      for update;

  if not found then
    return false;
  end if;

  if public.auto_created_track_is_referenced(p_track_id) is not false then
    return false;
  end if;

  delete from public.tracks t
   where t.id = p_track_id
     and t.created_by = auth.uid()
     and not t.is_seeded;

  return true;
end;
$$;
commit;
```

**3. Verify.**

```sql
-- hosted-track-reference-check-verify
select
  p.proname as function,
  p.prosecdef as security_definer,
  p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as rider_can_execute,
  has_function_privilege('anon', p.oid, 'execute') as anon_can_execute,
  md5(p.prosrc) in ('8b42dbdda465b809e74afd84c9e21e2e', '65913c39a7070ab1b68c76b2fa3093fc') as definition_is_the_migration
from pg_proc p
where p.oid in (
  to_regprocedure('public.auto_created_track_is_referenced(uuid)'),
  to_regprocedure('public.delete_auto_created_track_if_unused(uuid)')
)
order by p.proname;
```

Expect two rows. `auto_created_track_is_referenced`: `true`, `{"search_path=\"\""}`, `true`, `false`, `true`.
`delete_auto_created_track_if_unused`: `false`, `{"search_path=\"\""}`, `true`, `false`, `true`.
A `false` in the last column means a body is not this migration's: run the apply
block again rather than editing in place. Rows 27 and 28 of
`scripts/sql/audit-migrations-against-database.sql` then read `present`. The
previous block's verify reads `false` in its last column from here on, by
design: this block replaces that body.

**4. Rollback.** Puts back the `20260930002400` take-back, which sees only the
rider's own sessions, and drops the check.

```sql
-- hosted-track-reference-check-rollback
begin;
create or replace function public.delete_auto_created_track_if_unused(p_track_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform 1
     from public.tracks t
    where t.id = p_track_id
      and t.created_by = auth.uid()
      and not t.is_seeded
      for update;

  if not found then
    return false;
  end if;

  if exists (select 1 from public.sessions s where s.track_id = p_track_id) then
    return false;
  end if;

  delete from public.tracks t
   where t.id = p_track_id
     and t.created_by = auth.uid()
     and not t.is_seeded;

  return true;
end;
$$;

drop function if exists public.auto_created_track_is_referenced(uuid);
commit;
```

### Refuse unverified Google sign-ins, by hand

`20261004002700` stops a Google sign-in - or any external provider's - whose
email the provider has NOT verified from being linked into the account that
already holds that address. Without it GoTrue links it whenever "Confirm email"
is off and hands the sign-in a session on that rider's account: an account
takeover through a Google Workspace domain whose admin creates the mailbox.
It is a `before insert` trigger on `auth.identities` that raises when the new
identity is external and its `email_verified` claim is not true. That includes
a brand-new account's first identity, because an unverified sign-in that created
an account for an unregistered address would have the real owner's later
verified sign-in linked into it. A verified sign-in still signs up and links, and
email and password signup is untouched. The refused sign-in gets no session,
no account is created or changed, and GoTrue sends the rider to `/auth/callback` with
`error_description=Error creating identity` and no code, which the callback turns
into `/login?error=provider_email_unverified` - copy telling them the provider has
not verified that email and to sign up or sign in with their email and password.
Apply it before merging the pull request that adds it.

**The hosted setting that also governs this.** Dashboard → Authentication →
Sign In / Providers → Email → **Confirm email**. When it is ON, GoTrue itself
refuses to link an unverified provider email (the sign-in answers
`provider_email_needs_verification` and no session is issued), so the hole is
closed with or without this trigger. When it is OFF - which is how
`supabase/config.toml` runs local development - only this trigger closes it.
Turning it on also makes every ordinary email signup confirm by mail, so it is a
product decision of its own; this block does not require it and works either
way.

**1. Precheck (read-only).**

```sql
-- hosted-unverified-identity-link-precheck
select
  exists (select 1 from pg_trigger
           where tgname = 'refuse_unverified_identity_link'
             and tgrelid = 'auth.identities'::regclass) as trigger_exists,
  has_table_privilege('auth.identities', 'trigger') as can_create_trigger,
  (select count(*)
     from auth.identities i
    where i.provider not in ('email', 'phone')
      and i.provider not like 'sso:%'
      and lower(coalesce(i.identity_data ->> 'email_verified', '')) <> 'true') as unverified_identities_already_present;
```

Expect `false`, `true`, `0`. `trigger_exists = true` means this block already
ran; read its verify instead. `can_create_trigger = false` means the SQL editor
role cannot add a trigger to `auth.identities` on this project: stop and report
it rather than working around it. A non-zero last column is an account that
already holds an unverified external identity - linked beside its own sign-in,
possibly an earlier takeover, or the account's only way in. The trigger does
not remove one; list them with the
same query selecting `i.user_id, i.provider, i.email, i.created_at` and decide
each before applying.

**2. Apply.**

```sql
-- hosted-unverified-identity-link: mirror of supabase/migrations/20261004002700_refuse_unverified_identity_link.sql
begin;
create or replace function public.refuse_unverified_identity_link()
returns trigger
language plpgsql
security invoker
-- It reads only the row being inserted, so it runs as whoever fires it -
-- supabase_auth_admin, the role GoTrue writes auth tables as. search_path is
-- pinned empty all the same.
set search_path = ''
as $$
begin
  if new.provider in ('email', 'phone') or new.provider like 'sso:%' then
    return new;
  end if;

  if lower(coalesce(new.identity_data ->> 'email_verified', '')) = 'true' then
    return new;
  end if;

  raise exception 'refusing an unverified % email', new.provider
    using errcode = 'TT403',
          hint = 'The provider did not verify this email address; sign up or sign in with email and password instead.';
end;
$$;

-- Not callable by anyone but the trigger. `public` is named because anon and
-- authenticated are members of it (CLAUDE.md, "Database Migrations").
revoke all on function public.refuse_unverified_identity_link() from public, anon, authenticated;

drop trigger if exists refuse_unverified_identity_link on auth.identities;
create trigger refuse_unverified_identity_link
  before insert on auth.identities
  for each row execute function public.refuse_unverified_identity_link();
commit;
```

**3. Verify.**

```sql
-- hosted-unverified-identity-link-verify
select
  t.tgenabled <> 'D' as trigger_enabled,
  p.prosecdef as security_definer,
  p.proconfig as settings,
  has_function_privilege('anon', p.oid, 'execute') as anon_can_execute,
  has_function_privilege('authenticated', p.oid, 'execute') as rider_can_execute,
  md5(p.prosrc) = '6f93a16bdd3860ce0e82db7faa9cb45b' as definition_is_the_migration
from pg_trigger t
join pg_proc p on p.oid = t.tgfoid
where t.tgname = 'refuse_unverified_identity_link'
  and t.tgrelid = 'auth.identities'::regclass;
```

Expect one row: `true`, `false`, `{"search_path=\"\""}`, `false`, `false`, `true`.
A `false` in the last column means the body is not this migration's: run the
apply block again rather than editing in place. Row 29 of
`scripts/sql/audit-migrations-against-database.sql` then reads `present`.

**4. Rollback.** Takes the gate away; GoTrue goes back to linking whatever
"Confirm email" allows.

```sql
-- hosted-unverified-identity-link-rollback
begin;
drop trigger if exists refuse_unverified_identity_link on auth.identities;
drop function if exists public.refuse_unverified_identity_link();
commit;
```

### Relink sessions that name a circuit but have no track, by hand

`20261004002800` adds `public.relink_legacy_session_tracks(uuid)` and runs it
once. It finds every session with a track name and no `track_id` - saved before
the circuit was seeded, saved at the free-plan custom-track cap or when the track
row could not be made, left behind when its custom track was deleted, or written
straight to the table - and links each to the one track its name resolves to by
the rules a new save uses (`lib/track-lookup.ts`): a track name, then an alias.
A name that matches both a track of the rider's own and a seeded circuit, by name
or by alias, is left alone and reported as `own_and_seeded`, because a save and
ADR 0001 decision 8 disagree on which wins; a name that two tracks of one kind
share is left alone and reported as `ambiguous`; a name that matches nothing is
left alone and reported as `unmatched`. It creates no track, never changes a session that
already has one, and leaves the stored `track_name` as it is. Nothing in the app
calls the function, so it can go in before or after any deploy.

**1. Precheck (read-only).**

```sql
-- hosted-relink-legacy-session-tracks-precheck
select
  to_regclass('public.track_aliases') is not null as aliases_exist,
  to_regprocedure('public.relink_legacy_session_tracks(uuid)') is not null as function_exists,
  (select count(*) from public.sessions s where s.track_id is null and nullif(btrim(s.track_name), '') is not null) as sessions_to_look_at;
```

Expect `true`, `false`, and a count. `aliases_exist = false` stops here: the
seeded circuits and their aliases (`20260916001600`) have to be in first, or the
function has nothing to match against and does not compile. `function_exists =
true` means this block already ran; read the verify below, and use step 3 to run
the relink again. `sessions_to_look_at` is the most step 3 can report; a name
made only of tabs or other unusual spacing is counted here and skipped there.

**2. Apply.** Installs the function. It changes no session yet.

```sql
-- hosted-relink-legacy-session-tracks: mirror of supabase/migrations/20261004002800_relink_legacy_session_tracks.sql
begin;
create or replace function public.relink_legacy_session_tracks(p_user_id uuid default null)
returns table (
  session_id uuid,
  user_id uuid,
  track_name text,
  outcome text,
  track_id uuid,
  candidate_track_ids uuid[]
)
language sql
volatile
security invoker
set search_path = ''
as $$
  with legacy as (
    select s.id, s.user_id, s.track_name,
           lower(btrim(regexp_replace(normalize(s.track_name, NFC),
             '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+', ' ', 'g'))) as name_key
      from public.sessions s
     where s.track_id is null
       and (p_user_id is null or s.user_id = p_user_id)
  ),
  named as (
    select * from legacy where name_key <> ''
  ),
  matches as (
    select l.id as session_id, t.id as track_id, t.is_seeded, true as by_name
      from named l
      join public.tracks t
        on (t.is_seeded or t.created_by = l.user_id)
       and lower(btrim(regexp_replace(normalize(t.name, NFC),
             '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+', ' ', 'g'))) = l.name_key
    union
    select l.id, t.id, t.is_seeded, false
      from named l
      join public.track_aliases a
        on lower(btrim(regexp_replace(normalize(a.alias, NFC),
             '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+', ' ', 'g'))) = l.name_key
      join public.tracks t
        on t.id = a.track_id
       and (t.is_seeded or t.created_by = l.user_id)
  ),
  grouped as (
    select m.session_id,
           bool_or(m.is_seeded) and bool_or(not m.is_seeded) as own_and_seeded,
           array_agg(distinct m.track_id order by m.track_id) as all_ids,
           array_agg(distinct m.track_id order by m.track_id) filter (where m.by_name) as name_ids,
           array_agg(distinct m.track_id order by m.track_id) filter (where not m.by_name) as alias_ids
      from matches m
     group by m.session_id
  ),
  resolved as (
    select l.id, l.user_id, l.track_name,
           coalesce(g.own_and_seeded, false) as own_and_seeded,
           case when g.own_and_seeded then g.all_ids
                else coalesce(g.name_ids, g.alias_ids, '{}'::uuid[]) end as track_ids
      from named l
      left join grouped g on g.session_id = l.id
  ),
  relinked as (
    update public.sessions s
       set track_id = r.track_ids[1]
      from resolved r
     where s.id = r.id
       and cardinality(r.track_ids) = 1
       and s.track_id is null
    returning s.id
  )
  select r.id,
         r.user_id,
         r.track_name,
         case
           when u.id is not null then 'relinked'
           when r.own_and_seeded then 'own_and_seeded'
           when cardinality(r.track_ids) > 1 then 'ambiguous'
           else 'unmatched'
         end,
         case when u.id is not null then r.track_ids[1] end,
         r.track_ids
    from resolved r
    left join relinked u on u.id = r.id
   -- A single match that was not written was linked by someone else between
   -- the read and the write; it is no longer a legacy row, so it is not reported.
   where u.id is not null or cardinality(r.track_ids) <> 1
   order by 4, r.user_id, r.track_name, r.id;
$$;

revoke all on function public.relink_legacy_session_tracks(uuid) from public, anon, authenticated;
grant execute on function public.relink_legacy_session_tracks(uuid) to service_role;
commit;
```

**3. Relink.** The migration's last statement, run on its own so the SQL editor
shows its result: one row per session it looked at, with its `outcome`
(`relinked`, `own_and_seeded`, `ambiguous` or `unmatched`), the `track_id` it
was linked to, and for one left alone the `candidate_track_ids`. **Download that result as CSV
before closing the tab** - the `relinked` rows are the only record of which
sessions moved, and the rollback below needs them.

```sql
-- hosted-relink-legacy-session-tracks-run
select * from public.relink_legacy_session_tracks();
```

It is safe to run again at any time: a relinked session has a track and is not
looked at twice, so a second run reports only what is still left alone, plus anything that has come to resolve since - a track the rider
added, or a session saved at the cap.

**4. Verify.**

```sql
-- hosted-relink-legacy-session-tracks-verify
select
  p.prosecdef as security_definer,
  p.proconfig as settings,
  has_function_privilege('service_role', p.oid, 'execute') as service_role_can_execute,
  has_function_privilege('authenticated', p.oid, 'execute') as rider_can_execute,
  has_function_privilege('anon', p.oid, 'execute') as anon_can_execute,
  md5(p.prosrc) = '6c0b3c643a5a2fa2185b9ca3f8693bcd' as definition_is_the_migration,
  (select count(*) from public.sessions s where s.track_id is null and nullif(btrim(s.track_name), '') is not null) as sessions_still_unlinked
from pg_proc p
where p.oid = to_regprocedure('public.relink_legacy_session_tracks(uuid)');
```

Expect one row: `false`, `{"search_path=\"\""}`, `true`, `false`, `false`, `true`,
and `sessions_still_unlinked` equal to the `own_and_seeded`, `ambiguous` and
`unmatched` rows step 3 returned (more only by the spacing-only names the precheck mentions, or by a
session saved since). A `false` in `definition_is_the_migration` means the body
is not this migration's: run the apply block again rather than editing in place.
Row 30 of `scripts/sql/audit-migrations-against-database.sql` then reads
`present`.

The `own_and_seeded` and `ambiguous` rows are for a person to settle: each names
the tracks it could mean. An `own_and_seeded` row is a rider's custom track
sharing a name with a seeded circuit, which ADR 0001 decision 9 resolves only
with that rider's yes; an `ambiguous` one is almost always two custom tracks of
one rider whose names fold together. Nothing is lost by leaving them.

**5. Rollback.** Unlinks only the sessions step 3 relinked and that still point
where it put them, then drops the function. Fill the `values` list from the CSV's
`relinked` rows - the block does not parse until it is filled in.

```sql
-- hosted-relink-legacy-session-tracks-rollback
begin;
update public.sessions s
   set track_id = null
  from (values
    -- ('<session_id>'::uuid, '<track_id>'::uuid),  one line per relinked row
  ) as r(session_id, track_id)
 where s.id = r.session_id
   and s.track_id = r.track_id;
drop function if exists public.relink_legacy_session_tracks(uuid);
commit;
```

### Apply the service book tables by hand

`20261010000100` and `20261010000200` are the schema of the digital service book
(owner's go-ahead 2026-10-08): one book per bike, its maintenance items, the
entries a rider logs, every entry's edit history, the hour-meter and odometer
readings, and the rider's per-session usage weights and due-date overrides. They
are applied together, in one transaction. Apply and verify them before the
release that ships the service book deploys: besides the book's own screens,
the service reminders read them on the dashboard, the garage and every session
page. Without them those pages still render, with no reminders, but every load
reports a `service-due-read` error.

What the paste puts in place, beyond the tables: an entry's `logged_at` is the
server's (no rider grant reaches it, and a trigger pins it for the service role
too), its `logged_by` is the rider who wrote it and never changes, every change to an entry writes a revision that
no API role can change or remove, `delete` on entries is granted to nobody (a
rider removes one by setting `deleted_at`), an entry carrying a reading
writes a `vehicle_readings` row, and a rider's reading is never changed - a
correction is a new reading that supersedes it. Each table revokes before it grants, because
the hosted project still hands every new table to `anon` and `authenticated`
with Supabase's legacy `grant all` defaults.

**1. Precheck (read-only).**

```sql
-- hosted-service-book-precheck
select
  to_regclass('public.service_books') is not null as service_books_exists,
  to_regclass('public.session_usage_weights') is not null as usage_weights_exists,
  to_regprocedure('public.service_book_owned(uuid)') is not null as owned_helper_exists,
  to_regprocedure('public.set_updated_at()') is not null as set_updated_at_exists,
  has_table_privilege('authenticated', 'public.vehicles', 'select') as rider_can_read_vehicles;
```

Expect `false`, `false`, `false`, `true`, `true`.

- Any of the first three `true` means part of this is already there: stop and
  compare against the migrations rather than applying over it, because
  `create policy` is not idempotent and the transaction below would roll back on
  the first duplicate.
- `set_updated_at_exists` `false` means `20260422000400` is missing, and every
  table here uses its trigger function: that comes first.
- `rider_can_read_vehicles` `false` means the Data API grants are missing, and
  every policy here reads `vehicles` as the rider: apply "Apply the Data API
  grants by hand" first.

**2. Apply.**

```sql
-- hosted-service-book: mirror of supabase/migrations/20261010000100_add_service_book.sql
-- and supabase/migrations/20261010000200_add_service_usage_overrides.sql
begin;
-- The digital service book, slice 1: one book per bike, its maintenance items,
-- the entries a rider logs against them, the edit history of every entry, and
-- the hour-meter / odometer readings the due math will read.
--
-- Owner decisions, 2026-10-08 (the service book grill). The ones this schema
-- carries:
--
-- - HONEST HISTORY. An entry records when it was actually logged, apart from the
--   service date the rider types. `logged_at` is the server's clock and nothing
--   a rider sends can move it: it is not in the columns `authenticated` may
--   insert or update, and a trigger pins it on insert and keeps it on every
--   update, so even the service role cannot date an entry ahead or behind.
--   `logged_by` is the rider's own id on a rider's insert and is kept on every
--   update; the service role, which has no rider, supplies it on insert. A buyer
--   reads a back-filled entry labelled as back-filled, worked out from these two
--   dates.
-- - EDITS ARE KEPT. Every change to an entry, its items or its parts writes a
--   snapshot to `service_entry_revisions`, from a trigger, so a write through
--   PostgREST cannot skip the record. A rider reads their history and writes
--   none of it; not even the service role may change or remove a revision.
--   One transaction is one revision: an entry saved together with its items is
--   revision 1, not three, and a save that changes nothing is none, so "edited
--   N times" counts edits a rider made.
-- - DELETE IS SOFT. A rider removes an entry by setting `deleted_at`, which
--   writes a `deleted` revision; `delete` is granted to no API role, the service
--   role included, so an entry is hard-deleted only by a cascade: its vehicle's,
--   or its book's, which the service role can still delete. The buyer's view will
--   show "N entries removed by the owner" without the content.
-- - THE RIDER SHAPES THE BOOK. `service_book_fields` is the entry layout a rider
--   adjusts - built-in fields switched off, custom fields added - and custom
--   values live in `service_entries.custom_fields`, keyed by field id.
-- - READINGS ARE THE TRUTH. An entry carrying a reading also writes a
--   `vehicle_readings` row (`source = 'entry'`), through a trigger, so the usage
--   math has one table to read; estimates from logged sessions are only the
--   fallback between readings and are not stored here. A rider's own reading is
--   never changed: a correction is a new reading naming the one it
--   `supersedes_id`, so the old value stays in the history, and the bike's usage
--   is the latest reading nothing supersedes.
--
-- OWNERSHIP RUNS THROUGH THE BOOK, NOT A user_id. A book belongs to whoever owns
-- its vehicle, and every child row reaches that through `service_book_owned`,
-- written once so every policy reads the same rule. It and
-- `service_entry_owned` are security invoker, so RLS on `vehicles` still applies
-- inside them and the grant is not the access control.
--
-- SHAPED FOR A LATER TRANSFER, WHICH THIS DOES NOT BUILD. The owner's rule
-- (2026-10-08): at handover the bike's history is COPIED to the buyer, the
-- seller keeps theirs, and after that the two copies diverge. So a book is never
-- moved between riders; the buyer gets a new book on their own vehicle row,
-- `transferred_from_book_id` and `transferred_at` say where it came from, a
-- copied entry carries `copied_from_entry_id`, and a reading carried over is
-- `source = 'transfer'`. None of those is writable by a rider; on
-- `service_books` that is the grants alone, with no pin, so the service role
-- can set a book's transfer origin. For the copy to
-- keep the seller's dates honest, the pins below apply to the Data API roles
-- only: a function running as the owner (the transfer's `security definer`
-- copy) may carry `logged_at`, `logged_by` and `read_at` forward unchanged.
-- `logged_by` and `changed_by` have no foreign key to auth.users for the same
-- reason: the seller deleting their account must not take the buyer's copy with
-- it.
--
-- Grants are per column where a column is a claim about the record rather than
-- the rider's own data, because RLS chooses the row and never the column (the
-- `profiles` argument, CLAUDE.md). Every table revokes from public, anon and
-- authenticated first, because the hosted project still carries Supabase's
-- legacy `grant all` defaults. anon gets nothing.

-- THE BOOK

create table if not exists public.service_books (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null unique references public.vehicles(id) on delete cascade,
  tracks_hours boolean not null default true,
  tracks_distance boolean not null default false,
  distance_unit text not null default 'mi' check (distance_unit in ('mi', 'km')),
  default_session_minutes integer not null default 20 check (default_session_minutes > 0),
  default_session_distance numeric check (default_session_distance >= 0),
  transferred_from_book_id uuid references public.service_books(id) on delete set null,
  transferred_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The entry layout a rider adjusts (owner, Q3). A built-in field is one of the
-- entry's own columns and has its shape already, so it carries no field_type; a
-- custom field is the rider's own and must say what it holds.
create table if not exists public.service_book_fields (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.service_books(id) on delete cascade,
  builtin_key text check (builtin_key in ('reading', 'performed_by', 'shop_name', 'cost', 'parts', 'notes', 'attachments')),
  label text not null check (length(btrim(label)) > 0),
  field_type text check (field_type in ('text', 'number', 'money', 'choice', 'date')),
  options jsonb check (options is null or jsonb_typeof(options) = 'array'),
  enabled boolean not null default true,
  required boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint service_book_fields_type_matches_kind
    check ((builtin_key is null) = (field_type is not null)),
  constraint service_book_fields_builtin_once unique (book_id, builtin_key)
);

-- The maintenance items a book tracks. Starter items (lib/service-book/starter-items.ts)
-- ship with no intervals; the rider types them, or a later slice reads them off
-- a photographed manual page. Archived rather than deleted, because entries name
-- them.
create table if not exists public.service_items (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.service_books(id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  interval_hours numeric check (interval_hours > 0),
  interval_distance numeric check (interval_distance > 0),
  interval_days integer check (interval_days > 0),
  source text not null default 'typed' check (source in ('starter', 'typed', 'manual_photo')),
  source_attachment_id uuid,
  sort_order integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists service_items_book_idx on public.service_items(book_id);

-- ENTRIES

create table if not exists public.service_entries (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.service_books(id) on delete cascade,
  service_date date not null,
  reading_hours numeric check (reading_hours >= 0),
  reading_distance numeric check (reading_distance >= 0),
  performed_by text check (performed_by in ('self', 'shop')),
  shop_name text,
  cost_cents integer check (cost_cents >= 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  notes text,
  custom_fields jsonb not null default '{}'::jsonb check (jsonb_typeof(custom_fields) = 'object'),
  origin text not null default 'typed' check (origin in ('typed', 'photo_draft')),
  logged_at timestamptz not null default now(),
  logged_by uuid not null,
  revision integer not null default 1,
  deleted_at timestamptz,
  copied_from_entry_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists service_entries_book_date_idx
  on public.service_entries(book_id, service_date desc);

-- One row per item an entry covers; each is what resets that item's interval.
-- `label` is the item's name as it was when logged, so the history reads the
-- same after a rename, and is the whole item when `item_id` is null (free text).
create table if not exists public.service_entry_items (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.service_entries(id) on delete cascade,
  item_id uuid references public.service_items(id) on delete set null,
  label text not null check (length(btrim(label)) > 0),
  created_at timestamptz not null default now()
);

create index if not exists service_entry_items_entry_idx on public.service_entry_items(entry_id);
create index if not exists service_entry_items_item_idx on public.service_entry_items(item_id);

create table if not exists public.service_entry_parts (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.service_entries(id) on delete cascade,
  entry_item_id uuid references public.service_entry_items(id) on delete set null,
  brand text,
  part_number text,
  quantity numeric check (quantity > 0),
  unit_cost_cents integer check (unit_cost_cents >= 0),
  created_at timestamptz not null default now()
);

create index if not exists service_entry_parts_entry_idx on public.service_entry_parts(entry_id);

-- Append-only. `snapshot` is the entry row with its items and parts as they
-- stood after the change. `transaction_id` is what folds every write of one
-- transaction into one revision.
create table if not exists public.service_entry_revisions (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.service_entries(id) on delete cascade,
  revision integer not null,
  kind text not null check (kind in ('created', 'edited', 'deleted', 'restored', 'transferred')),
  snapshot jsonb not null,
  changed_at timestamptz not null default now(),
  changed_by uuid,
  transaction_id bigint not null,
  constraint service_entry_revisions_once unique (entry_id, revision)
);

-- READINGS

create table if not exists public.vehicle_readings (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.service_books(id) on delete cascade,
  reading_date date not null,
  read_at timestamptz not null default now(),
  hours numeric check (hours >= 0),
  distance numeric check (distance >= 0),
  source text not null default 'rider' check (source in ('rider', 'entry', 'transfer')),
  entry_id uuid unique references public.service_entries(id) on delete cascade,
  supersedes_id uuid unique references public.vehicle_readings(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint vehicle_readings_has_a_value check (hours is not null or distance is not null),
  constraint vehicle_readings_entry_matches_source check ((source = 'entry') = (entry_id is not null))
);

create index if not exists vehicle_readings_book_date_idx
  on public.vehicle_readings(book_id, reading_date desc);

-- OWNERSHIP

create or replace function public.service_book_owned(p_book_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
      from public.service_books b
      join public.vehicles v on v.id = b.vehicle_id
     where b.id = p_book_id
       and v.user_id = auth.uid()
  );
$$;

create or replace function public.service_entry_owned(p_entry_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1
      from public.service_entries e
     where e.id = p_entry_id
       and public.service_book_owned(e.book_id)
  );
$$;

revoke all on function public.service_book_owned(uuid) from public, anon, authenticated;
grant execute on function public.service_book_owned(uuid) to authenticated, service_role;
revoke all on function public.service_entry_owned(uuid) from public, anon, authenticated;
grant execute on function public.service_entry_owned(uuid) to authenticated, service_role;

-- An entry as its history records it: the row less its bookkeeping, with its
-- items and parts. The history stores it, and the pin compares against it to
-- tell an edit from a save that changed nothing. security invoker: it reads
-- only what its caller may.
create or replace function public.service_entry_snapshot(p_entry jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select (p_entry - 'revision' - 'updated_at') || jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'item_id', i.item_id, 'label', i.label)
                       order by i.created_at, i.id)
        from public.service_entry_items i
       where i.entry_id = (p_entry ->> 'id')::uuid
    ), '[]'::jsonb),
    'parts', coalesce((
      select jsonb_agg(jsonb_build_object(
                         'id', p.id, 'entry_item_id', p.entry_item_id, 'brand', p.brand,
                         'part_number', p.part_number, 'quantity', p.quantity,
                         'unit_cost_cents', p.unit_cost_cents)
                       order by p.created_at, p.id)
        from public.service_entry_parts p
       where p.entry_id = (p_entry ->> 'id')::uuid
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.service_entry_snapshot(jsonb) from public, anon, authenticated;
grant execute on function public.service_entry_snapshot(jsonb) to authenticated, service_role;

-- THE PINS
--
-- On insert from a Data API role, the clock and the rider are the server's. On
-- every update, by anyone, what says who logged the entry, when, into which
-- book and from where cannot change, and the revision counter moves once per
-- transaction, and not at all for a save that changes nothing in the entry's
-- snapshot. security invoker on purpose: `current_user` is what tells a
-- rider's write from the owner-run transfer copy, and a definer function would
-- always read its owner.
create or replace function public.service_entries_pin()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if current_user in ('anon', 'authenticated', 'service_role') then
      new.logged_at := now();
      new.logged_by := coalesce(auth.uid(), new.logged_by);
      new.copied_from_entry_id := null;
      if new.deleted_at is not null then
        new.deleted_at := now();
      end if;
    end if;
    new.revision := 1;
    return new;
  end if;

  new.book_id := old.book_id;
  new.logged_at := old.logged_at;
  new.logged_by := old.logged_by;
  new.origin := old.origin;
  new.copied_from_entry_id := old.copied_from_entry_id;
  new.created_at := old.created_at;
  if old.deleted_at is not null and new.deleted_at is not null then
    new.deleted_at := old.deleted_at;
  elsif old.deleted_at is null and new.deleted_at is not null then
    new.deleted_at := now();
  end if;

  if exists (
    select 1
      from public.service_entry_revisions r
     where r.entry_id = old.id
       and r.transaction_id = txid_current()
  ) or public.service_entry_snapshot(to_jsonb(new)) = (
    select r.snapshot
      from public.service_entry_revisions r
     where r.entry_id = old.id
     order by r.revision desc
     limit 1
  ) then
    new.revision := old.revision;
  else
    new.revision := old.revision + 1;
  end if;

  return new;
end;
$$;

create or replace trigger service_entries_pin
  before insert or update on public.service_entries
  for each row execute function public.service_entries_pin();

create or replace trigger service_entries_set_updated_at
  before update on public.service_entries
  for each row execute function public.set_updated_at();

create or replace function public.vehicle_readings_pin()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if current_user in ('anon', 'authenticated', 'service_role') then
      new.read_at := now();
    end if;
    return new;
  end if;

  new.book_id := old.book_id;
  new.read_at := old.read_at;
  new.source := old.source;
  new.entry_id := old.entry_id;
  new.created_at := old.created_at;
  return new;
end;
$$;

create or replace trigger vehicle_readings_pin
  before insert or update on public.vehicle_readings
  for each row execute function public.vehicle_readings_pin();

create or replace trigger vehicle_readings_set_updated_at
  before update on public.vehicle_readings
  for each row execute function public.set_updated_at();

create or replace trigger service_books_set_updated_at
  before update on public.service_books
  for each row execute function public.set_updated_at();

create or replace trigger service_book_fields_set_updated_at
  before update on public.service_book_fields
  for each row execute function public.set_updated_at();

create or replace trigger service_items_set_updated_at
  before update on public.service_items
  for each row execute function public.set_updated_at();

-- THE EDIT HISTORY
--
-- After every insert or update of an entry, its snapshot is written as the
-- entry's current revision: a new row for the first write of a transaction, the
-- same row refreshed for every later one, so the revision holds the state the
-- transaction committed. A transaction that created the entry stays `created`.
-- Its kind is the transaction's net change, read against the revision before it
-- rather than the row event: a delete followed by an item edit is `deleted`, and
-- a delete undone in the same transaction is `edited`. An update the pin left
-- at the same revision without one in this transaction changed nothing, and
-- writes none.
--
-- security definer because it writes a table no API role may write. It cannot
-- be called directly - it returns `trigger` - but the execute decision is
-- written down here as for every security definer function.
create or replace function public.record_service_entry_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_was_deleted boolean;
  v_snapshot jsonb;
begin
  if tg_op = 'INSERT' then
    v_kind := 'created';
  else
    select r.snapshot ->> 'deleted_at' is not null
      into v_was_deleted
      from public.service_entry_revisions r
     where r.entry_id = new.id
       and r.transaction_id <> txid_current()
     order by r.revision desc
     limit 1;

    if not v_was_deleted and new.deleted_at is not null then
      v_kind := 'deleted';
    elsif v_was_deleted and new.deleted_at is null then
      v_kind := 'restored';
    else
      v_kind := 'edited';
    end if;
  end if;

  v_snapshot := public.service_entry_snapshot(to_jsonb(new));

  update public.service_entry_revisions r
     set snapshot = v_snapshot,
         kind = case when r.kind = 'created' then r.kind else v_kind end
   where r.entry_id = new.id
     and r.transaction_id = txid_current();

  if not found and (tg_op = 'INSERT' or new.revision <> old.revision) then
    insert into public.service_entry_revisions (entry_id, revision, kind, snapshot, changed_by, transaction_id)
    values (new.id, new.revision, v_kind, v_snapshot, auth.uid(), txid_current());
  end if;

  return null;
end;
$$;

revoke all on function public.record_service_entry_revision() from public, anon, authenticated;

create or replace trigger service_entries_record_revision
  after insert or update on public.service_entries
  for each row execute function public.record_service_entry_revision();

-- A change to an entry's items or parts is a change to the entry: touching the
-- entry row sends it through the pin and the history above, so there is one
-- path that writes a revision. security definer because the rider holds no
-- update on `updated_at`; the row it touches is one the rider's own write on the
-- child already had to own. When the entry itself is going (its vehicle's
-- cascade), the update finds no row and writes nothing.
create or replace function public.touch_service_entry()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    update public.service_entries set updated_at = now() where id = old.entry_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.entry_id is distinct from old.entry_id) then
    update public.service_entries set updated_at = now() where id = new.entry_id;
  end if;
  return null;
end;
$$;

revoke all on function public.touch_service_entry() from public, anon, authenticated;

create or replace trigger service_entry_items_touch_entry
  after insert or update or delete on public.service_entry_items
  for each row execute function public.touch_service_entry();

create or replace trigger service_entry_parts_touch_entry
  after insert or update or delete on public.service_entry_parts
  for each row execute function public.touch_service_entry();

-- An entry's reading is a reading. It follows the entry: written with it,
-- changed with it, and gone while the entry is removed or carries no reading,
-- so a soft-deleted entry stops counting as the truth about the bike's usage.
-- security definer because a rider may not write `source = 'entry'` rows.
create or replace function public.sync_service_entry_reading()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.deleted_at is not null or (new.reading_hours is null and new.reading_distance is null) then
    delete from public.vehicle_readings where entry_id = new.id;
    return null;
  end if;

  insert into public.vehicle_readings (book_id, reading_date, read_at, hours, distance, source, entry_id)
  values (new.book_id, new.service_date, new.logged_at, new.reading_hours, new.reading_distance, 'entry', new.id)
  on conflict (entry_id) do update
    set reading_date = excluded.reading_date,
        hours = excluded.hours,
        distance = excluded.distance;

  return null;
end;
$$;

revoke all on function public.sync_service_entry_reading() from public, anon, authenticated;

create or replace trigger service_entries_sync_reading
  after insert or update on public.service_entries
  for each row execute function public.sync_service_entry_reading();

-- ROW LEVEL SECURITY

alter table public.service_books enable row level security;
alter table public.service_book_fields enable row level security;
alter table public.service_items enable row level security;
alter table public.service_entries enable row level security;
alter table public.service_entry_items enable row level security;
alter table public.service_entry_parts enable row level security;
alter table public.service_entry_revisions enable row level security;
alter table public.vehicle_readings enable row level security;

-- The book's own policies read the vehicle directly: `service_book_owned`
-- reads this table, so using it here would recurse.
create policy "service_books: select own"
  on public.service_books for select
  using (exists (select 1 from public.vehicles v where v.id = service_books.vehicle_id and v.user_id = auth.uid()));

create policy "service_books: insert own"
  on public.service_books for insert
  with check (exists (select 1 from public.vehicles v where v.id = service_books.vehicle_id and v.user_id = auth.uid()));

create policy "service_books: update own"
  on public.service_books for update
  using (exists (select 1 from public.vehicles v where v.id = service_books.vehicle_id and v.user_id = auth.uid()))
  with check (exists (select 1 from public.vehicles v where v.id = service_books.vehicle_id and v.user_id = auth.uid()));

create policy "service_book_fields: select own"
  on public.service_book_fields for select
  using (public.service_book_owned(book_id));

create policy "service_book_fields: insert own"
  on public.service_book_fields for insert
  with check (public.service_book_owned(book_id));

create policy "service_book_fields: update own"
  on public.service_book_fields for update
  using (public.service_book_owned(book_id))
  with check (public.service_book_owned(book_id));

create policy "service_items: select own"
  on public.service_items for select
  using (public.service_book_owned(book_id));

create policy "service_items: insert own"
  on public.service_items for insert
  with check (public.service_book_owned(book_id));

create policy "service_items: update own"
  on public.service_items for update
  using (public.service_book_owned(book_id))
  with check (public.service_book_owned(book_id));

create policy "service_entries: select own"
  on public.service_entries for select
  using (public.service_book_owned(book_id));

create policy "service_entries: insert own"
  on public.service_entries for insert
  with check (public.service_book_owned(book_id));

create policy "service_entries: update own"
  on public.service_entries for update
  using (public.service_book_owned(book_id))
  with check (public.service_book_owned(book_id));

-- An entry's item must be one of the same book's items, or an entry could
-- reset another bike's interval.
create policy "service_entry_items: select own"
  on public.service_entry_items for select
  using (public.service_entry_owned(entry_id));

create policy "service_entry_items: insert own"
  on public.service_entry_items for insert
  with check (
    public.service_entry_owned(entry_id)
    and (service_entry_items.item_id is null or exists (
      select 1
        from public.service_items i
        join public.service_entries e on e.book_id = i.book_id
       where i.id = service_entry_items.item_id
         and e.id = service_entry_items.entry_id
    ))
  );

create policy "service_entry_items: update own"
  on public.service_entry_items for update
  using (public.service_entry_owned(entry_id))
  with check (
    public.service_entry_owned(entry_id)
    and (service_entry_items.item_id is null or exists (
      select 1
        from public.service_items i
        join public.service_entries e on e.book_id = i.book_id
       where i.id = service_entry_items.item_id
         and e.id = service_entry_items.entry_id
    ))
  );

create policy "service_entry_items: delete own"
  on public.service_entry_items for delete
  using (public.service_entry_owned(entry_id));

create policy "service_entry_parts: select own"
  on public.service_entry_parts for select
  using (public.service_entry_owned(entry_id));

create policy "service_entry_parts: insert own"
  on public.service_entry_parts for insert
  with check (
    public.service_entry_owned(entry_id)
    and (service_entry_parts.entry_item_id is null or exists (
      select 1
        from public.service_entry_items i
       where i.id = service_entry_parts.entry_item_id
         and i.entry_id = service_entry_parts.entry_id
    ))
  );

create policy "service_entry_parts: update own"
  on public.service_entry_parts for update
  using (public.service_entry_owned(entry_id))
  with check (
    public.service_entry_owned(entry_id)
    and (service_entry_parts.entry_item_id is null or exists (
      select 1
        from public.service_entry_items i
       where i.id = service_entry_parts.entry_item_id
         and i.entry_id = service_entry_parts.entry_id
    ))
  );

create policy "service_entry_parts: delete own"
  on public.service_entry_parts for delete
  using (public.service_entry_owned(entry_id));

create policy "service_entry_revisions: select own"
  on public.service_entry_revisions for select
  using (public.service_entry_owned(entry_id));

create policy "vehicle_readings: select own"
  on public.vehicle_readings for select
  using (public.service_book_owned(book_id));

-- A correction supersedes one of the same book's rider readings. A reading an
-- entry wrote is corrected by editing the entry.
create policy "vehicle_readings: insert own"
  on public.vehicle_readings for insert
  with check (
    public.service_book_owned(book_id)
    and (vehicle_readings.supersedes_id is null or exists (
      select 1
        from public.vehicle_readings r
       where r.id = vehicle_readings.supersedes_id
         and r.book_id = vehicle_readings.book_id
         and r.source = 'rider'
    ))
  );

-- GRANTS
--
-- No delete on entries or readings for any API role, and no update on a
-- reading: a rider corrects one by superseding it. Items and parts of an
-- entry may be removed while editing it, because the revision written by that
-- edit keeps what they were. No grant reaches the provenance columns: a book's
-- transfer origin, an entry's `logged_at`, `logged_by`, `revision` and copy
-- origin, a reading's `read_at`, `source` and `entry_id`.
revoke all on public.service_books from public, anon, authenticated;
grant select on public.service_books to authenticated;
grant insert (id, vehicle_id, tracks_hours, tracks_distance, distance_unit, default_session_minutes, default_session_distance)
  on public.service_books to authenticated;
grant update (tracks_hours, tracks_distance, distance_unit, default_session_minutes, default_session_distance)
  on public.service_books to authenticated;

revoke all on public.service_book_fields from public, anon, authenticated;
grant select on public.service_book_fields to authenticated;
grant insert (id, book_id, builtin_key, label, field_type, options, enabled, required, sort_order)
  on public.service_book_fields to authenticated;
grant update (label, options, enabled, required, sort_order)
  on public.service_book_fields to authenticated;

revoke all on public.service_items from public, anon, authenticated;
grant select on public.service_items to authenticated;
grant insert (id, book_id, name, interval_hours, interval_distance, interval_days, source, sort_order, archived_at)
  on public.service_items to authenticated;
grant update (name, interval_hours, interval_distance, interval_days, sort_order, archived_at)
  on public.service_items to authenticated;

revoke all on public.service_entries from public, anon, authenticated;
grant select on public.service_entries to authenticated;
grant insert (id, book_id, service_date, reading_hours, reading_distance, performed_by, shop_name, cost_cents, currency, notes, custom_fields, origin)
  on public.service_entries to authenticated;
grant update (service_date, reading_hours, reading_distance, performed_by, shop_name, cost_cents, currency, notes, custom_fields, deleted_at)
  on public.service_entries to authenticated;

revoke all on public.service_entry_items from public, anon, authenticated;
grant select, delete on public.service_entry_items to authenticated;
grant insert (id, entry_id, item_id, label) on public.service_entry_items to authenticated;
grant update (item_id, label) on public.service_entry_items to authenticated;

revoke all on public.service_entry_parts from public, anon, authenticated;
grant select, delete on public.service_entry_parts to authenticated;
grant insert (id, entry_id, entry_item_id, brand, part_number, quantity, unit_cost_cents)
  on public.service_entry_parts to authenticated;
grant update (entry_item_id, brand, part_number, quantity, unit_cost_cents)
  on public.service_entry_parts to authenticated;

revoke all on public.vehicle_readings from public, anon, authenticated;
grant select on public.vehicle_readings to authenticated;
grant insert (id, book_id, reading_date, hours, distance, supersedes_id) on public.vehicle_readings to authenticated;

-- The history, the entries it describes and the readings are closed to the
-- service role too, which otherwise holds everything through the default
-- privileges (20260719001100). The triggers write the history and an entry's
-- reading as the owner, and a vehicle's cascade deletes as the owner, so none
-- of them needs these.
revoke all on public.service_entry_revisions from public, anon, authenticated, service_role;
grant select on public.service_entry_revisions to authenticated, service_role;
revoke delete, truncate on public.service_entries from service_role;
revoke update, delete, truncate on public.vehicle_readings from service_role;

-- Where the rider overrides the service book's suggestions (owner, 2026-10-08):
-- "Sometimes doing a day at a smaller track won't warrant an oil change but a
-- big day somewhere like cota would. But allow the user to make that decision."
--
-- Usage estimated from logged sessions and the due state worked out from it are
-- suggestions. Two tables hold the rider's word on them; the rules that read
-- these are application code in a later change, and nothing here computes a due
-- date.
--
-- `session_usage_weights`: how much one logged session counts toward a book's
-- usage estimate. Weight 0 is "this day does not count", 2 is a big day; the
-- minutes and distance overrides replace the estimate for that session outright.
-- The session must be on the book's own vehicle, so a weight cannot count a
-- session from another bike, or another rider, toward this one.
--
-- `service_due_overrides`: a snooze, a skipped cycle, or a next-due the rider
-- set by hand, per item. The newest per item wins, which is why `created_at` is
-- the server's: a row dated ahead would win for good.

create table if not exists public.session_usage_weights (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.service_books(id) on delete cascade,
  session_id uuid not null references public.sessions(id) on delete cascade,
  weight numeric not null default 1 check (weight >= 0 and weight <= 3),
  minutes_override integer check (minutes_override >= 0),
  distance_override numeric check (distance_override >= 0),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint session_usage_weights_once unique (book_id, session_id)
);

create index if not exists session_usage_weights_session_idx
  on public.session_usage_weights(session_id);

create or replace trigger session_usage_weights_set_updated_at
  before update on public.session_usage_weights
  for each row execute function public.set_updated_at();

create table if not exists public.service_due_overrides (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.service_books(id) on delete cascade,
  item_id uuid not null references public.service_items(id) on delete cascade,
  kind text not null check (kind in ('snooze', 'skip_cycle', 'set_next_due')),
  until_date date,
  until_hours numeric check (until_hours >= 0),
  until_distance numeric check (until_distance >= 0),
  anchor_hours numeric check (anchor_hours >= 0),
  anchor_distance numeric check (anchor_distance >= 0),
  note text,
  created_at timestamptz not null default now()
);

create index if not exists service_due_overrides_item_created_idx
  on public.service_due_overrides(item_id, created_at desc);

alter table public.session_usage_weights enable row level security;
alter table public.service_due_overrides enable row level security;

create policy "session_usage_weights: select own"
  on public.session_usage_weights for select
  using (public.service_book_owned(book_id));

create policy "session_usage_weights: insert own"
  on public.session_usage_weights for insert
  with check (
    public.service_book_owned(book_id)
    and exists (
      select 1
        from public.sessions s
        join public.service_books b on b.vehicle_id = s.vehicle_id
       where s.id = session_usage_weights.session_id
         and b.id = session_usage_weights.book_id
         and s.user_id = auth.uid()
    )
  );

create policy "session_usage_weights: update own"
  on public.session_usage_weights for update
  using (public.service_book_owned(book_id));

create policy "session_usage_weights: delete own"
  on public.session_usage_weights for delete
  using (public.service_book_owned(book_id));

create policy "service_due_overrides: select own"
  on public.service_due_overrides for select
  using (public.service_book_owned(book_id));

-- The item must be one of the same book's, or an override could quiet another
-- bike's reminder.
create policy "service_due_overrides: insert own"
  on public.service_due_overrides for insert
  with check (
    public.service_book_owned(book_id)
    and exists (
      select 1
        from public.service_items i
       where i.id = service_due_overrides.item_id
         and i.book_id = service_due_overrides.book_id
    )
  );

create policy "service_due_overrides: update own"
  on public.service_due_overrides for update
  using (public.service_book_owned(book_id));

-- The book and session a weight names, and the book and item an override names,
-- are fixed once written: a correction is a new row, so neither column is in an
-- update grant. Withdrawing a weight is deleting it; an override is superseded
-- by a newer one rather than removed.
revoke all on public.session_usage_weights from public, anon, authenticated;
grant select, delete on public.session_usage_weights to authenticated;
grant insert (id, book_id, session_id, weight, minutes_override, distance_override, note)
  on public.session_usage_weights to authenticated;
grant update (weight, minutes_override, distance_override, note)
  on public.session_usage_weights to authenticated;

revoke all on public.service_due_overrides from public, anon, authenticated;
grant select on public.service_due_overrides to authenticated;
grant insert (id, book_id, item_id, kind, until_date, until_hours, until_distance, anchor_hours, anchor_distance, note)
  on public.service_due_overrides to authenticated;
grant update (until_date, until_hours, until_distance, anchor_hours, anchor_distance, note)
  on public.service_due_overrides to authenticated;
commit;
```

**3. Verify.**

```sql
-- hosted-service-book-verify
with service_tables(name) as (
  values
    ('service_books'),
    ('service_book_fields'),
    ('service_items'),
    ('service_entries'),
    ('service_entry_items'),
    ('service_entry_parts'),
    ('service_entry_revisions'),
    ('vehicle_readings'),
    ('session_usage_weights'),
    ('service_due_overrides')
)
select
  (select count(*) from service_tables t
     join pg_class c on c.oid = to_regclass('public.' || t.name)
    where c.relrowsecurity) as tables_with_rls,
  (select count(*) from service_tables t
    where has_any_column_privilege('anon', 'public.' || t.name, 'select, insert, update')
       or has_table_privilege('anon', 'public.' || t.name, 'delete')) as anon_tables,
  (select count(*) from pg_policies p
     join service_tables t on t.name = p.tablename
    where p.schemaname = 'public') as policies,
  has_table_privilege('authenticated', 'public.service_entries', 'delete') as rider_can_delete_entries,
  has_table_privilege('service_role', 'public.service_entries', 'delete') as service_can_delete_entries,
  has_any_column_privilege('authenticated', 'public.service_entry_revisions', 'insert, update')
    or has_table_privilege('authenticated', 'public.service_entry_revisions', 'delete') as rider_can_write_history,
  has_any_column_privilege('service_role', 'public.service_entry_revisions', 'insert, update')
    or has_table_privilege('service_role', 'public.service_entry_revisions', 'delete') as service_can_write_history,
  has_column_privilege('authenticated', 'public.service_entries', 'logged_at', 'insert, update') as rider_can_set_logged_at,
  has_any_column_privilege('authenticated', 'public.vehicle_readings', 'update')
    or has_table_privilege('authenticated', 'public.vehicle_readings', 'delete') as rider_can_change_readings,
  has_any_column_privilege('service_role', 'public.vehicle_readings', 'update')
    or has_table_privilege('service_role', 'public.vehicle_readings', 'delete') as service_can_change_readings,
  has_function_privilege('anon', 'public.service_book_owned(uuid)', 'execute') as anon_can_call_owned,
  (select count(*) from pg_proc p
    where p.oid in (
      to_regprocedure('public.service_entries_pin()'),
      to_regprocedure('public.record_service_entry_revision()'),
      to_regprocedure('public.touch_service_entry()'),
      to_regprocedure('public.sync_service_entry_reading()'),
      to_regprocedure('public.service_entry_snapshot(jsonb)')
    )
      and md5(p.prosrc) in (
        '45f9566e5babe570149dad981e5d1e6e',
        '6d6a5676ad5cdbaedb3b03f923987a2e',
        'db3a88e2ea61179ccaefa5bed2007b11',
        'a054c4eeadd645b5206f678f2528796d',
        'db5b07d99d872cfbb26237e4a654c631'
      )) as function_bodies_match;
```

Expect `10`, `0`, `30`, then eight `false`, then `5`.

`policies` counts every policy on the ten tables, so a policy added by hand
beside the migration's reads above `30`. `function_bodies_match` reads below `5`
when a trigger function or the snapshot helper is not byte for byte the
migration's: run the apply block's `create or replace function` statements again
rather than editing in place. Rows 31 and 32 of `scripts/sql/audit-migrations-against-database.sql`
then read `present`.

**4. Rollback.** Drops every table and function above, **with every book,
entry and revision in them**, so this is for before any rider has written one.

```sql
-- hosted-service-book-rollback
begin;
drop table if exists public.service_due_overrides;
drop table if exists public.session_usage_weights;
drop table if exists public.vehicle_readings;
drop table if exists public.service_entry_revisions;
drop table if exists public.service_entry_parts;
drop table if exists public.service_entry_items;
drop table if exists public.service_entries;
drop table if exists public.service_items;
drop table if exists public.service_book_fields;
drop table if exists public.service_books;
drop function if exists public.sync_service_entry_reading();
drop function if exists public.touch_service_entry();
drop function if exists public.record_service_entry_revision();
drop function if exists public.vehicle_readings_pin();
drop function if exists public.service_entries_pin();
drop function if exists public.service_entry_snapshot(jsonb);
drop function if exists public.service_entry_owned(uuid);
drop function if exists public.service_book_owned(uuid);
commit;
```

### Save a service entry in one transaction, by hand

`20261013000300` adds `save_service_entry`, the one write the service book's
entry form makes. 20261010000100 records a revision per committed transaction
that changes an entry's snapshot, and PostgREST writes one table per request, so
an entry saved with its items and parts from the website was three transactions
and read "Edited 2 times" the moment it was saved. The function writes the three
in one, as the rider (`security invoker`), so RLS and the per-column grants
still decide what is written and a save is one revision. **Apply after "Apply
the service book tables by hand" and before merging the pull request that adds
the screens**: the form calls nothing else, so a deploy ahead of this paste
answers every Save with `PGRST202`, which `/api/health`'s `schema_contract` then
reports.

**1. Precheck (read-only).**

```sql
-- hosted-save-service-entry-precheck
select
  to_regprocedure('public.save_service_entry(uuid,uuid,jsonb,jsonb,jsonb)') is not null as function_exists,
  to_regclass('public.service_entry_parts') is not null as service_book_exists,
  to_regprocedure('public.service_book_owned(uuid)') is not null as owned_helper_exists;
```

Expect `false`, `true`, `true`. `function_exists` `true` means it is already
there: run the verify query instead, and re-run the apply block only if the body
no longer matches. Either of the others `false` means the service book tables
are missing: apply "Apply the service book tables by hand" first.

**2. Apply.**

```sql
-- hosted-save-service-entry: mirror of supabase/migrations/20261013000300_add_save_service_entry.sql
begin;
-- One save of a service entry is one transaction, so it is one revision.
--
-- 20261010000100 records a revision for every committed transaction that
-- changes an entry's snapshot, and the snapshot holds the entry's items and
-- parts. PostgREST writes one table per request and supabase-js has no
-- transactions, so an entry saved from the website with its items and parts was
-- three requests - and read "Edited 2 times" on the book page the moment it was
-- saved, measured against a stack built from these migrations. The owner's
-- honest-history rule (2026-10-08, Q4) is that "unedited" and "edited N times"
-- are what a buyer reads, so a save has to be one transaction, and the only
-- place that exists is a SQL function.
--
-- `security invoker`, on purpose: it runs as the rider, so RLS still chooses
-- the rows and the per-column grants of 20261010000100 still decide what may be
-- written - `logged_at`, `logged_by`, `revision` and `deleted_at` are not
-- reachable here any more than through PostgREST - and the pin, the history and
-- the reading triggers run exactly as they do for a plain insert. It widens
-- nothing; it only joins three writes into one transaction.
--
-- Items and parts are RECONCILED rather than replaced: a stored row that the
-- save still wants is kept, so its id stays and a save that changes nothing
-- leaves the snapshot byte for byte what it was, which the pin reads as no
-- edit. Deleting and re-inserting would give every row a new id and turn each
-- untouched Save into an edit. A book item already on the entry is matched by
-- its item and keeps the label it was logged with; only an item the save adds
-- takes the item's name as it stands now, so the history reads the same after
-- a rename.
--
-- `p_entry_id` null creates the entry; otherwise it edits that entry of that
-- book, and a removed or foreign entry raises TT404. `p_items` must name at
-- least one item: an entry has to say what was done. Returns the entry's id.

create or replace function public.save_service_entry(
  p_book_id uuid,
  p_entry_id uuid,
  p_entry jsonb,
  p_items jsonb,
  p_parts jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_items jsonb;
  v_parts jsonb;
begin
  if auth.uid() is null then
    raise exception 'save_service_entry needs a signed-in rider' using errcode = '42501';
  end if;

  if not public.service_book_owned(p_book_id) then
    raise exception 'this service book is not one of this rider''s' using errcode = 'TT404';
  end if;

  if jsonb_typeof(p_entry) is distinct from 'object' then
    raise exception 'p_entry must be an object' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'an entry has to name at least one item that was done' using errcode = '22023';
  end if;
  if p_parts is not null and jsonb_typeof(p_parts) is distinct from 'array' then
    raise exception 'p_parts must be an array or null' using errcode = '22023';
  end if;

  if p_entry_id is null then
    insert into public.service_entries (
      book_id, service_date, reading_hours, reading_distance, performed_by,
      shop_name, cost_cents, currency, notes, custom_fields
    )
    values (
      p_book_id,
      (p_entry ->> 'service_date')::date,
      (p_entry ->> 'reading_hours')::numeric,
      (p_entry ->> 'reading_distance')::numeric,
      p_entry ->> 'performed_by',
      p_entry ->> 'shop_name',
      (p_entry ->> 'cost_cents')::integer,
      coalesce(p_entry ->> 'currency', 'USD'),
      p_entry ->> 'notes',
      coalesce(p_entry -> 'custom_fields', '{}'::jsonb)
    )
    returning id into v_id;
  else
    update public.service_entries e
       set service_date = (p_entry ->> 'service_date')::date,
           reading_hours = (p_entry ->> 'reading_hours')::numeric,
           reading_distance = (p_entry ->> 'reading_distance')::numeric,
           performed_by = p_entry ->> 'performed_by',
           shop_name = p_entry ->> 'shop_name',
           cost_cents = (p_entry ->> 'cost_cents')::integer,
           currency = coalesce(p_entry ->> 'currency', e.currency),
           notes = p_entry ->> 'notes',
           custom_fields = coalesce(p_entry -> 'custom_fields', '{}'::jsonb)
     where e.id = p_entry_id
       and e.book_id = p_book_id
       and e.deleted_at is null
    returning e.id into v_id;

    if v_id is null then
      raise exception 'entry not found in this service book' using errcode = 'TT404';
    end if;
  end if;

  -- The items the save wants: a book item by its current name, which only an
  -- item new to the entry is stored with, and a typed item by its label.
  select coalesce(jsonb_agg(distinct jsonb_build_object('item_id', x.item_id, 'label', x.label)), '[]'::jsonb)
    into v_items
    from (
      select (e ->> 'item_id')::uuid as item_id,
             case
               when e ->> 'item_id' is null then nullif(btrim(e ->> 'label'), '')
               else (select i.name from public.service_items i where i.id = (e ->> 'item_id')::uuid and i.book_id = p_book_id)
             end as label
        from jsonb_array_elements(p_items) e
    ) x;

  if exists (select 1 from jsonb_array_elements(v_items) w where w ->> 'label' is null) then
    raise exception 'an item has to be one of this book''s items or a typed label' using errcode = 'TT404';
  end if;

  delete from public.service_entry_items i
   where i.entry_id = v_id
     and not exists (
       select 1 from jsonb_array_elements(v_items) w
        where (w ->> 'item_id')::uuid is not distinct from i.item_id
          and (i.item_id is not null or w ->> 'label' = i.label)
     );

  insert into public.service_entry_items (entry_id, item_id, label)
  select v_id, (w ->> 'item_id')::uuid, w ->> 'label'
    from jsonb_array_elements(v_items) w
   where not exists (
     select 1 from public.service_entry_items i
      where i.entry_id = v_id
        and i.item_id is not distinct from (w ->> 'item_id')::uuid
        and (i.item_id is not null or i.label = w ->> 'label')
   );

  select coalesce(jsonb_agg(jsonb_build_object(
           'brand', x.brand, 'part_number', x.part_number, 'quantity', x.quantity,
           'unit_cost_cents', x.unit_cost_cents, 'n', x.n
         )), '[]'::jsonb)
    into v_parts
    from (
      select y.*,
             row_number() over (partition by y.brand, y.part_number, y.quantity, y.unit_cost_cents) as n
        from (
          select nullif(btrim(e ->> 'brand'), '') as brand,
                 nullif(btrim(e ->> 'part_number'), '') as part_number,
                 (e ->> 'quantity')::numeric as quantity,
                 (e ->> 'unit_cost_cents')::integer as unit_cost_cents
            from jsonb_array_elements(coalesce(p_parts, '[]'::jsonb)) e
        ) y
    ) x;

  delete from public.service_entry_parts p
   using (
     select s.id,
            row_number() over (partition by s.brand, s.part_number, s.quantity, s.unit_cost_cents order by s.id) as n
       from public.service_entry_parts s
      where s.entry_id = v_id
   ) s
   where p.id = s.id
     and not exists (
       select 1 from jsonb_array_elements(v_parts) w
        where (w ->> 'brand') is not distinct from p.brand
          and (w ->> 'part_number') is not distinct from p.part_number
          and (w ->> 'quantity')::numeric is not distinct from p.quantity
          and (w ->> 'unit_cost_cents')::integer is not distinct from p.unit_cost_cents
          and (w ->> 'n')::bigint = s.n
     );

  insert into public.service_entry_parts (entry_id, brand, part_number, quantity, unit_cost_cents)
  select v_id, w ->> 'brand', w ->> 'part_number', (w ->> 'quantity')::numeric, (w ->> 'unit_cost_cents')::integer
    from jsonb_array_elements(v_parts) w
   where (w ->> 'n')::bigint > (
     select count(*) from public.service_entry_parts p
      where p.entry_id = v_id
        and p.brand is not distinct from (w ->> 'brand')
        and p.part_number is not distinct from (w ->> 'part_number')
        and p.quantity is not distinct from (w ->> 'quantity')::numeric
        and p.unit_cost_cents is not distinct from (w ->> 'unit_cost_cents')::integer
   );

  return v_id;
end;
$$;

-- A rider calls it; nobody else needs to. The service role has no auth.uid()
-- and the pin would refuse its insert without a logged_by, so it is not granted
-- - and it is revoked by name, because the hosted project's default privileges
-- hand execute on every new public function to service_role, which the
-- hand-paste's verify query found still true after a revoke naming only
-- public, anon and authenticated (2026-10-14). The local stack does not
-- reproduce that default.
revoke all on function public.save_service_entry(uuid, uuid, jsonb, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_service_entry(uuid, uuid, jsonb, jsonb, jsonb) to authenticated;
commit;
```

**3. Verify.**

```sql
-- hosted-save-service-entry-verify
select
  (select md5(p.prosrc) = '686bb4ee3ad4d17d3292b6a22b25b30d'
          and not p.prosecdef
          and p.proconfig = array['search_path=""']
     from pg_proc p
    where p.oid = to_regprocedure('public.save_service_entry(uuid,uuid,jsonb,jsonb,jsonb)')) as function_matches,
  has_function_privilege('authenticated', 'public.save_service_entry(uuid,uuid,jsonb,jsonb,jsonb)', 'execute') as rider_can_call,
  has_function_privilege('anon', 'public.save_service_entry(uuid,uuid,jsonb,jsonb,jsonb)', 'execute') as anon_can_call,
  has_function_privilege('service_role', 'public.save_service_entry(uuid,uuid,jsonb,jsonb,jsonb)', 'execute') as service_can_call;
```

Expect `true`, `true`, `false`, `false`. `function_matches` `false` means the
body on hosted is not byte for byte the migration's: run the apply block's
`create or replace function` again rather than editing in place. Row 33 of
`scripts/sql/audit-migrations-against-database.sql` then reads `present`.

**4. Rollback.** Drops the function only; every entry it wrote stays.

```sql
-- hosted-save-service-entry-rollback
begin;
drop function if exists public.save_service_entry(uuid, uuid, jsonb, jsonb, jsonb);
commit;
```

### Apply service book attachments by hand

`20261014000400` adds receipts, invoices and photos to service book entries
(owner, 2026-10-08: Q3, Q7 and PQ3). It creates `service_attachments`, the
`reserve_service_attachment` and `confirm_service_attachment` functions the
entry page calls, `service_attachment_allowance` (25 per bike and 10 MB per file
on the free plan, unlimited and 25 MB on Pro), and a daily `pg_cron` job,
`purge-stale-service-attachments`, that deletes reservations nobody confirmed
within a day, and `service_attachment_orphan_objects`, which lists the files
`/api/monitoring/service-attachment-sweep` then removes through the Storage API. The files live in a **private** `service-book` bucket that no
storage policy opens to a rider: the server signs every upload and every read.
The bucket comes from `[storage.buckets.service-book]` in
`supabase/config.toml`, which the SQL editor cannot read, so step 2 creates it
with the same settings; on a linked project `npx supabase seed buckets --linked`
does the same. **Apply after "Save a service entry in one transaction, by hand"
and before merging the pull request that adds attachments**: the entry page
reads `service_attachments` on every load, so a deploy ahead of this paste
fails every book page with `PGRST205`, and `/api/health` reports
`attachment_sweep` and `schema_contract` red.

**1. Precheck (read-only).**

```sql
-- hosted-service-attachments-precheck
select
  to_regclass('public.service_attachments') is not null as table_exists,
  to_regclass('public.service_entries') is not null as service_book_exists,
  to_regprocedure('public.save_service_entry(uuid,uuid,jsonb,jsonb,jsonb)') is not null as entry_save_exists,
  exists (select 1 from pg_available_extensions where name = 'pg_cron') as pg_cron_available,
  (select count(*) from storage.buckets where id = 'service-book') as bucket_rows,
  (select count(*) from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and coalesce(qual, '') || coalesce(with_check, '') like '%service-book%') as service_book_policies;
```

Expect `false`, `true`, `true`, `true`, then `0` or `1` (the bucket may already
have been seeded with `npx supabase seed buckets --linked`), then `0`.

- `table_exists` `true` means it is already there: run the verify query instead,
  and re-run only the `create or replace function` statements if a body no
  longer matches. `create policy` is not idempotent, so the whole block would
  roll back on the duplicate.
- `service_book_exists` or `entry_save_exists` `false` means an earlier block is
  missing: apply "Apply the service book tables by hand" and "Save a service
  entry in one transaction, by hand" first.
- `pg_cron_available` `false` means the sweep cannot live in the database on this
  project. Stop and say so rather than applying the table without its sweep: a
  free rider's abandoned uploads would hold their slots for good.
- `service_book_policies` above `0` means somebody opened the bucket to riders
  by hand. Stop: the design is that no policy names it, and the verify query
  will read it as a failure.

**2. Apply.** The migration, whole, then the bucket, in one transaction.
`tests/unit/hosted-service-attachments-runbook.test.ts` fails if this block and
the migration ever differ, or if the bucket's settings differ from
`supabase/config.toml`.

```sql
-- hosted-service-attachments: mirror of supabase/migrations/20261014000400_add_service_attachments.sql
-- plus the bucket that supabase/config.toml declares
begin;
-- Receipts, invoices and photos on a service book entry.
--
-- Owner decisions, 2026-10-08: an entry can carry attachments for receipts,
-- invoices and photos (Q3); the core book is free with a reasonable attachment
-- allowance and Pro gets unlimited attachments (Q7); and on the Supabase free
-- plan (1 GB storage, 5 GB egress) the free allowance is 25 attachments per bike
-- at 10 MB each (PQ3). Pro is held only to the bucket's 25 MB per file.
--
-- THE BUCKET IS PRIVATE AND NO RIDER POLICY TOUCHES IT. `service-book` is
-- declared `public = false` in supabase/config.toml, and this file writes no
-- policy on storage.objects for it, so neither `anon` nor `authenticated` can
-- read, list or write an object there through the Storage API. Every write is
-- a signed upload URL the server mints for a path this file chose, and every
-- read is a signed URL the server mints after the rider's own select of the
-- row - so who may see a receipt is decided by the row's RLS, once.
--
-- A WRITE IS RESERVED, UPLOADED, THEN CONFIRMED:
--
-- 1. `reserve_service_attachment` takes a per-book lock, checks the rider owns
--    the book and the entry, counts the book's attachments against the
--    allowance, and inserts a `pending` row whose object path it mints:
--    `<book id>/<attachment id>.jpg` (with `.thumb.jpg` beside it) or `.pdf`.
--    Over the count is TT402 and over the per-file size TT413. The count holds
--    every `ready` row and every `pending` row younger than a day, so two
--    reserves racing for the last slot cannot both get it: the second waits on
--    the lock and then counts the first.
-- 2. The server mints a signed upload URL for each path and the browser uploads
--    straight to storage, resized first, so no photo passes through a function.
-- 3. `confirm_service_attachment` flips the row to `ready` only once the object
--    is really there: it reads storage.objects for the path, and refuses an
--    object missing, of another type, or over the rider's per-file size, a
--    thumbnail missing or not a JPEG of at most 1 MB, and a reservation a day
--    old, which the count no longer holds. The
--    size kept on the row is the stored object's, not the one the browser
--    declared. `uploaded_at` is set here and nowhere else, and it is what the
--    "Receipt attached when logged" label reads.
--
-- A reservation nobody confirms - a closed tab, a failed upload - is swept: a
-- daily pg_cron job deletes `pending` rows older than a day, and /api/health's
-- `attachment_sweep` check fails when one is more than two days old, which is
-- what proves the job runs. A signed upload URL lives two hours, so nothing can
-- arrive for a row once it is old enough to sweep. SQL cannot delete the object
-- itself (storage.objects refuses a direct delete), so the objects go through
-- the Storage API instead: the app removes those of an upload it sees fail, and
-- a scheduled route (/api/monitoring/service-attachment-sweep) removes every
-- object more than a day old that no `ready` row names, which
-- `service_attachment_orphan_objects` lists. That object sweep is what catches
-- an upload abandoned before confirm, the files of a deleted bike, and an
-- upload sent to a signed URL after its reservation was discarded - a signed
-- upload token cannot be revoked. /api/health's `attachment_sweep` fails when
-- such an object is more than two days old.
--
-- An attachment is not part of the entry's snapshot, so adding one writes no
-- revision and an entry stays "Unedited". `entry_id` is required for the kinds
-- this file accepts; `manual_page` and `book_page` are in the check for the
-- photo-reading slice, which writes them through a function of its own.

create table if not exists public.service_attachments (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.service_books(id) on delete cascade,
  entry_id uuid references public.service_entries(id) on delete cascade,
  kind text not null check (kind in ('receipt', 'invoice', 'photo', 'manual_page', 'book_page')),
  object_path text not null unique,
  thumb_path text unique,
  mime text not null check (mime in ('image/jpeg', 'application/pdf')),
  bytes integer not null check (bytes > 0),
  status text not null default 'pending' check (status in ('pending', 'ready')),
  uploaded_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  constraint service_attachments_ready_is_uploaded check ((status = 'ready') = (uploaded_at is not null))
);

create index if not exists service_attachments_book_idx on public.service_attachments(book_id, status);
create index if not exists service_attachments_entry_idx on public.service_attachments(entry_id);
create index if not exists service_attachments_pending_idx
  on public.service_attachments(created_at)
  where status = 'pending';

alter table public.service_attachments enable row level security;

create policy "service_attachments: select own"
  on public.service_attachments for select
  using (public.service_book_owned(book_id));

-- Reads only: every write goes through the functions below.
revoke all on public.service_attachments from public, anon, authenticated;
grant select on public.service_attachments to authenticated;

-- What the calling rider may attach: how many per bike (null is unlimited) and
-- how large one file may be. Pro is the rule `resolveUserAccess` (lib/access.ts)
-- applies and create_session_with_laps (20260928002300) mirrors; 25 and the two
-- sizes are the numbers lib/plans.ts prints. tests/db/service-attachments.spec.ts
-- holds this to both, on a real database. security invoker: it reads only the
-- rider's own profile.
create or replace function public.service_attachment_allowance(out max_count integer, out max_bytes integer)
language sql
stable
security invoker
set search_path = ''
as $$
  select case when a.unlimited then null else 25 end,
         case when a.unlimited then 26214400 else 10485760 end
    from (
      select coalesce((
        select p.tier = 'pro'
               or (p.beta_access_expires_at > now()
                   and (p.beta_access_started_at is null or p.beta_access_started_at <= now()))
          from public.profiles p
         where p.id = auth.uid()
      ), false) as unlimited
    ) a;
$$;

revoke all on function public.service_attachment_allowance() from public, anon, authenticated, service_role;
grant execute on function public.service_attachment_allowance() to authenticated;

-- security definer because a rider holds no insert on the table, so the cap
-- cannot be skipped by inserting directly. It acts only for `auth.uid()`, on a
-- book and a live entry that rider owns. Returns the row's id and paths.
create or replace function public.reserve_service_attachment(
  p_book_id uuid,
  p_entry_id uuid,
  p_kind text,
  p_mime text,
  p_bytes integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowance record;
  v_id uuid := gen_random_uuid();
  v_object_path text;
  v_thumb_path text;
begin
  if auth.uid() is null then
    raise exception 'reserve_service_attachment needs a signed-in rider' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('reserve_service_attachment:' || p_book_id::text, 0));

  if not public.service_book_owned(p_book_id) then
    raise exception 'this service book is not one of this rider''s' using errcode = 'TT404';
  end if;
  if not exists (
    select 1
      from public.service_entries e
     where e.id = p_entry_id
       and e.book_id = p_book_id
       and e.deleted_at is null
  ) then
    raise exception 'entry not found in this service book' using errcode = 'TT404';
  end if;

  if p_kind is null or p_kind not in ('receipt', 'invoice', 'photo') then
    raise exception 'an entry attachment is a receipt, an invoice or a photo' using errcode = '22023';
  end if;
  if p_mime is null or p_mime not in ('image/jpeg', 'application/pdf') then
    raise exception 'an attachment is a JPEG image or a PDF' using errcode = '22023';
  end if;
  if p_bytes is null or p_bytes <= 0 then
    raise exception 'an attachment has a size' using errcode = '22023';
  end if;

  select * into v_allowance from public.service_attachment_allowance();

  if p_bytes > v_allowance.max_bytes then
    raise exception 'one attachment may be at most % bytes', v_allowance.max_bytes using errcode = 'TT413';
  end if;

  if v_allowance.max_count is not null and (
    select count(*)
      from public.service_attachments a
     where a.book_id = p_book_id
       and (a.status = 'ready' or a.created_at > now() - interval '1 day')
  ) >= v_allowance.max_count then
    raise exception 'the free plan holds % attachments per bike', v_allowance.max_count using errcode = 'TT402';
  end if;

  if p_mime = 'image/jpeg' then
    v_object_path := p_book_id::text || '/' || v_id::text || '.jpg';
    v_thumb_path := p_book_id::text || '/' || v_id::text || '.thumb.jpg';
  else
    v_object_path := p_book_id::text || '/' || v_id::text || '.pdf';
  end if;

  insert into public.service_attachments (id, book_id, entry_id, kind, object_path, thumb_path, mime, bytes, created_by)
  values (v_id, p_book_id, p_entry_id, p_kind, v_object_path, v_thumb_path, p_mime, p_bytes, auth.uid());

  return jsonb_build_object('id', v_id, 'object_path', v_object_path, 'thumb_path', v_thumb_path);
end;
$$;

-- A rider calls it; nobody else may. Revoked from service_role by name, because
-- the hosted project hands execute on every new public function to it.
revoke all on function public.reserve_service_attachment(uuid, uuid, text, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.reserve_service_attachment(uuid, uuid, text, text, integer) to authenticated;

-- security definer because it writes a row a rider holds no update on, and
-- reads storage.objects, which no rider policy reaches in this bucket. It
-- confirms only a pending row of a book the caller owns that still counts
-- toward the allowance, and only what storage actually holds. Returns the
-- confirmed row.
create or replace function public.confirm_service_attachment(p_attachment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.service_attachments;
  v_size bigint;
  v_mime text;
  v_thumb_size bigint;
  v_thumb_mime text;
  v_max_bytes integer;
begin
  if auth.uid() is null then
    raise exception 'confirm_service_attachment needs a signed-in rider' using errcode = '42501';
  end if;

  select a.* into v_row
    from public.service_attachments a
   where a.id = p_attachment_id
     and public.service_book_owned(a.book_id)
   for update;

  if not found then
    raise exception 'attachment not found' using errcode = 'TT404';
  end if;
  if v_row.status = 'ready' then
    return to_jsonb(v_row);
  end if;
  if v_row.created_at <= now() - interval '1 day' then
    raise exception 'the reservation has expired' using errcode = 'TT404';
  end if;

  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
    into v_size, v_mime
    from storage.objects o
   where o.bucket_id = 'service-book'
     and o.name = v_row.object_path;

  if v_size is null then
    raise exception 'the upload has not arrived' using errcode = 'TT404';
  end if;
  if v_row.thumb_path is not null then
    select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
      into v_thumb_size, v_thumb_mime
      from storage.objects o
     where o.bucket_id = 'service-book'
       and o.name = v_row.thumb_path;

    if v_thumb_size is null then
      raise exception 'the thumbnail has not arrived' using errcode = 'TT404';
    end if;
  end if;
  if v_mime is distinct from v_row.mime then
    raise exception 'the upload is not the type that was reserved' using errcode = '22023';
  end if;
  if v_row.thumb_path is not null and (v_thumb_mime is distinct from 'image/jpeg' or v_thumb_size > 1048576) then
    raise exception 'the thumbnail is not a JPEG of at most 1 MB' using errcode = '22023';
  end if;

  select a.max_bytes into v_max_bytes from public.service_attachment_allowance() a;
  if v_size > v_max_bytes then
    raise exception 'one attachment may be at most % bytes', v_max_bytes using errcode = 'TT413';
  end if;

  update public.service_attachments a
     set status = 'ready',
         uploaded_at = now(),
         bytes = v_size
   where a.id = v_row.id
  returning a.* into v_row;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.confirm_service_attachment(uuid) from public, anon, authenticated, service_role;
grant execute on function public.confirm_service_attachment(uuid) to authenticated;

-- Deletes every reservation nobody confirmed within a day. security definer so
-- the cron job needs no grant on the table. Returns how many rows it removed.
create or replace function public.purge_stale_service_attachments()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  delete from public.service_attachments
   where status = 'pending'
     and created_at < now() - interval '1 day';
  get diagnostics removed = row_count;
  return removed;
end;
$$;

revoke all on function public.purge_stale_service_attachments() from public, anon, authenticated, service_role;
grant execute on function public.purge_stale_service_attachments() to service_role;

-- The objects the scheduled route removes through the Storage API: every
-- `service-book` object more than a day old that no `ready` attachment names,
-- oldest first, at most `p_limit` of them (the route asks for what one Storage
-- `remove` call takes). A day is the reservation window, and an object is never
-- older than its row, so nothing listed can still be confirmed. security
-- definer so the route needs no grant on storage.objects.
create or replace function public.service_attachment_orphan_objects(p_limit integer)
returns table (name text, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select o.name, o.created_at
    from storage.objects o
   where o.bucket_id = 'service-book'
     and o.created_at < now() - interval '1 day'
     and not exists (
       select 1
         from public.service_attachments a
        where a.status = 'ready'
          and (a.object_path = o.name or a.thumb_path = o.name)
     )
   order by o.created_at
   limit p_limit;
$$;

revoke all on function public.service_attachment_orphan_objects(integer) from public, anon, authenticated, service_role;
grant execute on function public.service_attachment_orphan_objects(integer) to service_role;

-- cron.schedule with a job name replaces a job of that name, so re-running this
-- file leaves one job rather than two.
create extension if not exists pg_cron with schema pg_catalog;

grant usage on schema cron to postgres;

select cron.schedule(
  'purge-stale-service-attachments',
  '41 4 * * *',
  $$select public.purge_stale_service_attachments()$$
);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('service-book', 'service-book', false, 26214400, array['image/jpeg', 'application/pdf'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
commit;
```

If the SQL editor refuses the `storage.buckets` insert, create the bucket in
the dashboard instead: **Storage → New bucket**, name `service-book`, **Public
bucket off**, **Restrict file size** on at `25 MB`, **Restrict MIME types** on
with `image/jpeg, application/pdf`, then **Save**. Add no policy to it. The
verify query below reads the same four settings either way.

**3. Verify.**

```sql
-- hosted-service-attachments-verify
select
  (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.service_attachments')) as rls_on,
  has_table_privilege('authenticated', 'public.service_attachments', 'select') as rider_reads,
  has_any_column_privilege('authenticated', 'public.service_attachments', 'insert, update')
    or has_table_privilege('authenticated', 'public.service_attachments', 'delete') as rider_writes,
  has_table_privilege('anon', 'public.service_attachments', 'select') as anon_reads,
  (select md5(p.prosrc) = 'df08a489fe80ce5fb364a5aa8dc3844c' and p.prosecdef
     from pg_proc p where p.oid = to_regprocedure('public.reserve_service_attachment(uuid,uuid,text,text,integer)')) as reserve_matches,
  (select md5(p.prosrc) = '1cb3514415cafd0d9a09a357be7e3558' and p.prosecdef
     from pg_proc p where p.oid = to_regprocedure('public.confirm_service_attachment(uuid)')) as confirm_matches,
  (select md5(p.prosrc) = 'c60c406ee407e8cef198e650525e0301' and not p.prosecdef
     from pg_proc p where p.oid = to_regprocedure('public.service_attachment_allowance()')) as allowance_matches,
  (select md5(p.prosrc) = '30e3f287f11bcb962a4b40cf8f6cd7e5' and p.prosecdef
     from pg_proc p where p.oid = to_regprocedure('public.purge_stale_service_attachments()')) as sweep_matches,
  (select md5(p.prosrc) = 'e35e8630e5645e613af9b03a2ae7fb00' and p.prosecdef
     from pg_proc p where p.oid = to_regprocedure('public.service_attachment_orphan_objects(integer)')) as orphan_list_matches,
  has_function_privilege('authenticated', 'public.reserve_service_attachment(uuid,uuid,text,text,integer)', 'execute')
    and has_function_privilege('authenticated', 'public.confirm_service_attachment(uuid)', 'execute') as rider_can_call,
  has_function_privilege('anon', 'public.reserve_service_attachment(uuid,uuid,text,text,integer)', 'execute')
    or has_function_privilege('anon', 'public.confirm_service_attachment(uuid)', 'execute')
    or has_function_privilege('service_role', 'public.reserve_service_attachment(uuid,uuid,text,text,integer)', 'execute')
    or has_function_privilege('service_role', 'public.confirm_service_attachment(uuid)', 'execute') as others_can_call,
  has_function_privilege('service_role', 'public.purge_stale_service_attachments()', 'execute')
    and has_function_privilege('service_role', 'public.service_attachment_orphan_objects(integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.purge_stale_service_attachments()', 'execute')
    and not has_function_privilege('authenticated', 'public.service_attachment_orphan_objects(integer)', 'execute')
    and not has_function_privilege('anon', 'public.service_attachment_orphan_objects(integer)', 'execute') as only_service_role_sweeps,
  (select b.public from storage.buckets b where b.id = 'service-book') as bucket_public,
  (select b.file_size_limit from storage.buckets b where b.id = 'service-book') as bucket_size_limit,
  (select b.allowed_mime_types from storage.buckets b where b.id = 'service-book') as bucket_mime_types,
  (select count(*) from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and coalesce(qual, '') || coalesce(with_check, '') like '%service-book%') as service_book_policies,
  (select count(*) from cron.job where jobname = 'purge-stale-service-attachments') as sweep_jobs;
```

Expect `true`, `true`, `false`, `false`, `true`, `true`, `true`, `true`,
`true`, `true`, `false`, `true`, `false`, `26214400`,
`{image/jpeg,application/pdf}`, `0`, `1`. A `*_matches` `false` means a body on hosted is not byte for byte the
migration's: run that `create or replace function` again rather than editing
in place. `others_can_call` `true` is the hosted default handing execute to
`service_role`; re-run the function's `revoke`. Row 34 of
`scripts/sql/audit-migrations-against-database.sql` then reads `present`.
Whether both sweeps have actually run is `/api/health`'s `attachment_sweep`.

**4. Rollback.** Before any receipt is stored: dropping the table discards every
attachment row, and the objects stay in the bucket with nothing pointing at
them. Storage refuses a delete from `storage.buckets` in SQL, so after this
block delete the `service-book` bucket from the dashboard's Storage page,
emptying it first if it holds anything.

```sql
-- hosted-service-attachments-rollback
begin;
select cron.unschedule('purge-stale-service-attachments');
drop function if exists public.service_attachment_orphan_objects(integer);
drop function if exists public.purge_stale_service_attachments();
drop function if exists public.confirm_service_attachment(uuid);
drop function if exists public.reserve_service_attachment(uuid, uuid, text, text, integer);
drop function if exists public.service_attachment_allowance();
drop table if exists public.service_attachments;
commit;
```

### Share a service book by link, by hand

`20261016000500` adds share links to the service book (owner, 2026-10-08 and
2026-10-16: Q4, Q5 and PQ6). It creates `service_book_shares` - one row per
link, holding only the SHA-256 of its token, with a revoke the server dates and
never undoes - the `open_service_book_share` lookup the public `/book/<token>`
page calls with the service role, which holds a link to 120 uses an hour
through `consume_beta_rate_limit` and counts each page view, and
`service_books.owner_time_zone`, the owner's zone a shared book is labelled in,
written by the owner's browser the first time they open their book or make a
link and kept from then on by the `service_books_pin_owner_time_zone` trigger,
so a later visit from another zone relabels nothing.
**Apply after "Apply service book attachments by hand" and before merging the
pull request that adds share links**: a deploy ahead of this paste reads no
`owner_time_zone` at all, so the book page never records one and the owner's
labels stay in their browser's zone, every "Create share link" fails, and every
`/book/<token>` page answers "could not be loaded" while `/api/health` reports
`schema_contract` red.

**1. Precheck (read-only).**

```sql
-- hosted-service-book-sharing-precheck
select
  to_regclass('public.service_book_shares') is not null as table_exists,
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'service_books' and column_name = 'owner_time_zone') as zone_column_exists,
  to_regclass('public.service_attachments') is not null as attachments_exist,
  to_regprocedure('public.consume_beta_rate_limit(text,integer,integer)') is not null as rate_limit_exists,
  to_regprocedure('public.service_book_owned(uuid)') is not null as owned_helper_exists;
```

Expect `false`, `false`, `true`, `true`, `true`. `table_exists` `true` means it
is already there: run the verify query instead. `attachments_exist` or
`owned_helper_exists` `false` means an earlier service book block is missing;
apply those first. `rate_limit_exists` `false` means the beta tables were never
applied, and the share page cannot rate limit without them.

**2. Apply.** The policies are not idempotent, so re-run this block only after
the rollback below.

```sql
-- hosted-service-book-sharing: mirror of supabase/migrations/20261016000500_add_service_book_sharing.sql
begin;
-- A service book shared by link, and the owner's time zone that a shared book is
-- labelled in.
--
-- Owner decisions, 2026-10-08 and 2026-10-16: a seller can share a read-only
-- copy of a bike's book that anyone holding the link can view, with no account
-- (Q5); that view labels every entry honestly - logged the day of service or
-- back-filled later, edited or not (Q4); and an entry the owner removed shows
-- there only as "N entries removed by the owner", never its content (PQ6).
--
-- A LINK IS A TOKEN NOBODY STORES. The server makes 32 random bytes, shows the
-- link to the owner once, and keeps only the SHA-256 of it, as the beta invites
-- do, so a read of this table cannot open a book. A link is revoked, never
-- deleted: `revoked_at` is dated by the server and, once set, never cleared, so
-- a revoked link stays revoked whoever writes the row. The view count and the
-- last view are the server's; a rider writes neither.
--
-- THE SHARED PAGE READS THROUGH THE SERVICE ROLE, AND ONLY THROUGH
-- `open_service_book_share`. anon gets nothing here: the page hashes the token,
-- and this function answers which book an unrevoked link opens, after holding
-- that link to a rate limit (a leaked link must not run up the storage egress
-- every page view costs), and counts the view. The page then reads that one
-- book with the service role and prints only what a buyer may see.
--
-- THE OWNER'S ZONE. "Logged the day of service" means the day in the zone of
-- whoever logged it, and the app stored no zone for a rider. A buyer's browser
-- is somewhere else, so every screen - the owner's own and a shared book - labels
-- entries in `owner_time_zone`, which the owner's browser writes the first time
-- they open their book or make a link; the owner's screens use the browser's
-- zone only until one is stored.
-- Once set it is never changed, by anyone (owner, 2026-10-16): a label must
-- never move after the fact without an edit, and relabelling every entry in
-- whatever zone the owner last opened the book from would do exactly that.
-- The check holds only the shape of an IANA name; the server checks the zone is
-- one its clock knows before writing it, and the shared page treats a stored
-- zone it cannot use as absent rather than labelling in another one.

alter table public.service_books
  add column if not exists owner_time_zone text
    check (owner_time_zone is null or owner_time_zone ~ '^[A-Za-z0-9_+/-]{1,64}$');

grant update (owner_time_zone) on public.service_books to authenticated;

-- Keeps a set zone on every update, whoever writes it.
create or replace function public.service_books_pin_owner_time_zone()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.owner_time_zone is not null then
    new.owner_time_zone := old.owner_time_zone;
  end if;
  return new;
end;
$$;

create or replace trigger service_books_pin_owner_time_zone
  before update on public.service_books
  for each row execute function public.service_books_pin_owner_time_zone();

-- A trigger function, like the shares pin below: the decision is written down.
revoke all on function public.service_books_pin_owner_time_zone() from public, anon, authenticated, service_role;

create table if not exists public.service_book_shares (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.service_books(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  view_count integer not null default 0 check (view_count >= 0),
  last_viewed_at timestamptz
);

create index if not exists service_book_shares_book_idx on public.service_book_shares(book_id);

-- On a rider's insert the clock, the rider and the counters are the server's.
-- On every update, by anyone, the link's book, token and maker cannot change,
-- and a revoke is dated by the server and never undone. security invoker on
-- purpose: `current_user` is what tells a Data API write from the owner's.
create or replace function public.service_book_shares_pin()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if current_user in ('anon', 'authenticated', 'service_role') then
      new.created_at := now();
      new.created_by := coalesce(auth.uid(), new.created_by);
      new.view_count := 0;
      new.last_viewed_at := null;
      if new.revoked_at is not null then
        new.revoked_at := now();
      end if;
    end if;
    return new;
  end if;

  new.book_id := old.book_id;
  new.token_hash := old.token_hash;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  if old.revoked_at is not null then
    new.revoked_at := old.revoked_at;
  elsif new.revoked_at is not null then
    new.revoked_at := now();
  end if;
  return new;
end;
$$;

create or replace trigger service_book_shares_pin
  before insert or update on public.service_book_shares
  for each row execute function public.service_book_shares_pin();

alter table public.service_book_shares enable row level security;

create policy "service_book_shares: select own"
  on public.service_book_shares for select
  using (public.service_book_owned(book_id));

create policy "service_book_shares: insert own"
  on public.service_book_shares for insert
  with check (public.service_book_owned(book_id));

create policy "service_book_shares: update own"
  on public.service_book_shares for update
  using (public.service_book_owned(book_id))
  with check (public.service_book_owned(book_id));

-- A rider makes a link and revokes it; nothing else. No delete for any API
-- role but the service role, which the book's cascade does not need either.
revoke all on public.service_book_shares from public, anon, authenticated;
grant select on public.service_book_shares to authenticated;
grant insert (book_id, token_hash) on public.service_book_shares to authenticated;
grant update (revoked_at) on public.service_book_shares to authenticated;

-- Which book an unrevoked link opens, or null for a link that is not one. A
-- link that opens a book is held to `p_limit` uses per `p_window_seconds`
-- (consume_beta_rate_limit, keyed on the token's hash so no address is
-- stored); over it, `rate_limited` is true and no book is named. A use within
-- the limit counts as a view when `p_count_view` is true - the page - and not
-- when it is false - a tap on one of its attachments, which spends the same
-- budget. A link that opens nothing writes nothing, so a guessed token leaves
-- no row behind. security invoker: only the service role calls it, and it
-- holds the table already.
create or replace function public.open_service_book_share(
  p_token_hash text,
  p_count_view boolean,
  p_limit integer,
  p_window_seconds integer
)
returns table (book_id uuid, rate_limited boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_share_id uuid;
  v_book_id uuid;
begin
  select s.id, s.book_id
    into v_share_id, v_book_id
    from public.service_book_shares s
   where s.token_hash = p_token_hash
     and s.revoked_at is null;

  if v_share_id is null then
    return;
  end if;

  if public.consume_beta_rate_limit('service-book-share:' || p_token_hash, p_limit, p_window_seconds) then
    book_id := null;
    rate_limited := true;
    return next;
    return;
  end if;

  if p_count_view then
    update public.service_book_shares s
       set view_count = s.view_count + 1,
           last_viewed_at = now()
     where s.id = v_share_id;
  end if;

  book_id := v_book_id;
  rate_limited := false;
  return next;
end;
$$;

-- The shared page calls it with the service role; no rider and no visitor may.
-- Revoked from service_role by name first, because the hosted project hands
-- execute on every new public function to it, so the grant below is the
-- decision rather than a default.
revoke all on function public.open_service_book_share(text, boolean, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.open_service_book_share(text, boolean, integer, integer) to service_role;

-- The pin cannot be called directly - it returns `trigger` - but the execute
-- decision is written down here as for every function this file creates.
revoke all on function public.service_book_shares_pin() from public, anon, authenticated, service_role;
commit;
```

**3. Verify.**

```sql
-- hosted-service-book-sharing-verify
select
  (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.service_book_shares')) as rls_on,
  has_table_privilege('authenticated', 'public.service_book_shares', 'select') as rider_reads,
  has_column_privilege('authenticated', 'public.service_book_shares', 'token_hash', 'insert')
    and has_column_privilege('authenticated', 'public.service_book_shares', 'revoked_at', 'update') as rider_makes_and_revokes,
  has_column_privilege('authenticated', 'public.service_book_shares', 'view_count', 'update')
    or has_column_privilege('authenticated', 'public.service_book_shares', 'created_at', 'insert')
    or has_table_privilege('authenticated', 'public.service_book_shares', 'delete') as rider_writes_more,
  has_table_privilege('anon', 'public.service_book_shares', 'select')
    or has_any_column_privilege('anon', 'public.service_book_shares', 'insert, update') as anon_reaches,
  has_column_privilege('authenticated', 'public.service_books', 'owner_time_zone', 'update') as rider_sets_zone,
  (select md5(p.prosrc) = 'cf4e8a83ed1f298aa3807d7d382388eb' and not p.prosecdef
     from pg_proc p where p.oid = to_regprocedure('public.service_books_pin_owner_time_zone()')) as zone_pin_matches,
  (select count(*) from pg_trigger t
    where t.tgrelid = to_regclass('public.service_books')
      and t.tgfoid = to_regprocedure('public.service_books_pin_owner_time_zone()')
      and t.tgenabled = 'O') as zone_pin_triggers,
  (select md5(p.prosrc) = 'feb240ee229cf6b035bf9b133aac798c' and not p.prosecdef
     from pg_proc p where p.oid = to_regprocedure('public.service_book_shares_pin()')) as pin_matches,
  (select count(*) from pg_trigger t
    where t.tgrelid = to_regclass('public.service_book_shares')
      and t.tgfoid = to_regprocedure('public.service_book_shares_pin()')
      and t.tgenabled = 'O') as pin_triggers,
  (select md5(p.prosrc) = '62f3b6c839fad2727aecd99507de01f4' and not p.prosecdef
     from pg_proc p where p.oid = to_regprocedure('public.open_service_book_share(text,boolean,integer,integer)')) as open_matches,
  has_function_privilege('service_role', 'public.open_service_book_share(text,boolean,integer,integer)', 'execute') as server_can_open,
  has_function_privilege('anon', 'public.open_service_book_share(text,boolean,integer,integer)', 'execute')
    or has_function_privilege('authenticated', 'public.open_service_book_share(text,boolean,integer,integer)', 'execute') as others_can_open;
```

Expect `true`, `true`, `true`, `false`, `false`, `true`, `true`, `1`, `true`,
`1`, `true`, `true`, `false`. A `*_matches` `false` means a body on hosted is
not byte for byte the migration's: run that `create or replace function` again
rather than editing in place. `rider_writes_more` or `anon_reaches` `true` is the legacy
`grant all` default surviving: re-run the table's `revoke` and grants. Row 35 of
`scripts/sql/audit-migrations-against-database.sql` then reads `present`.

**4. Rollback.** Discards every share link, so every link handed out stops
opening (a 404, the same as a revoked one), and the owners' zones.

```sql
-- hosted-service-book-sharing-rollback
begin;
drop function if exists public.open_service_book_share(text, boolean, integer, integer);
drop table if exists public.service_book_shares;
drop function if exists public.service_book_shares_pin();
drop trigger if exists service_books_pin_owner_time_zone on public.service_books;
drop function if exists public.service_books_pin_owner_time_zone();
alter table public.service_books drop column if exists owner_time_zone;
commit;
```

### Hand a service book to a buyer, by hand

`20261017000600` is the buyer handover's schema and copy (owner, 2026-10-08
PQ2 and 2026-10-17 TQ1 to TQ6). It creates `service_book_transfers` - one row
per handover link, holding the buyer's email and only the SHA-256 of the link's
token - and the five functions a handover runs on: `create_service_book_transfer`
and `cancel_service_book_transfer` for the seller,
`prepare_service_book_transfer_accept` and `accept_service_book_transfer` for
the buyer (accept is the whole copy, in one transaction), and
`describe_service_book_transfer` for the link page, service role only. It adds
`vehicles.sold_at`, `sessions.copied_from_session_id`,
`sessions.original_user_id`, `service_attachments.copied_from_attachment_id`
and `service_books.transferred_removed_entry_count`, with triggers that keep a
rider from setting the first three and refuse a session on a sold bike (TT410).
It replaces six functions earlier blocks pasted - the entry pin and history, so
a copied entry keeps the seller's revisions under a `transferred` one;
`create_session_with_laps` and `reserve_service_attachment`, so copies count
toward no free cap unless they come back to the rider who logged them, and a
sold bike takes nothing; `save_service_entry` and
`confirm_service_attachment`, so a sold book refuses with a code - and puts
`service_book_writable` on twenty write policies of the service book's tables,
so the seller's copy is read-only once sold.

**Apply after "Share a service book by link, by hand" and before merging the
pull request that adds the handover schema.** Nothing in that release calls the
handover functions yet, but it reads the new columns: a deploy ahead of this
paste fails every service book page (its attachment read names
`copied_from_attachment_id`), and its session and vehicle counts fail and read
as zero, so a free rider at either cap is offered a form, and the garage's save
then lets a second vehicle through.

**1. Precheck (read-only).**

```sql
-- hosted-service-book-transfer-precheck
select
  to_regclass('public.service_book_transfers') is not null as table_exists,
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'service_books' and column_name = 'owner_time_zone') as sharing_applied,
  (select count(*)
     from (values
       ('service_entries_pin', '45f9566e5babe570149dad981e5d1e6e'),
       ('record_service_entry_revision', '6d6a5676ad5cdbaedb3b03f923987a2e'),
       ('create_session_with_laps', 'd511ff7c7be1ab357c5a1dd207c639ab'),
       ('save_service_entry', '686bb4ee3ad4d17d3292b6a22b25b30d'),
       ('reserve_service_attachment', 'df08a489fe80ce5fb364a5aa8dc3844c'),
       ('confirm_service_attachment', '1cb3514415cafd0d9a09a357be7e3558')
     ) as e(name, body)
     join pg_proc p on p.proname = e.name and p.pronamespace = 'public'::regnamespace and md5(p.prosrc) = e.body) as replaced_bodies_known,
  (select count(*) from pg_policies p
    where p.schemaname = 'public'
      and p.policyname in (
         'service_books: insert own',
         'service_books: update own',
         'service_book_fields: insert own',
         'service_book_fields: update own',
         'service_items: insert own',
         'service_items: update own',
         'service_entries: insert own',
         'service_entries: update own',
         'service_entry_items: insert own',
         'service_entry_items: update own',
         'service_entry_items: delete own',
         'service_entry_parts: insert own',
         'service_entry_parts: update own',
         'service_entry_parts: delete own',
         'vehicle_readings: insert own',
         'session_usage_weights: insert own',
         'session_usage_weights: update own',
         'session_usage_weights: delete own',
         'service_due_overrides: insert own',
         'service_due_overrides: update own'
      )) as policies_found;
```

Expect `false`, `true`, `6`, `20`. `table_exists` `true` means
it is already there: run the verify query instead. `sharing_applied` `false`
means the share link block is missing; apply it first. `replaced_bodies_known`
below 6 means a function this block replaces is not, byte for byte, the
body this repository last pasted: stop and compare it with its migration before
replacing it, because the rollback below restores the repository's body.
`policies_found` below 20 means a policy has another name on hosted, and
`alter policy` would fail on it: rename it first, as "Close session ownership,
deleted-session replays and the free-plan race by hand" did for `sessions`.

**2. Apply.** The table's policy is not idempotent, so re-run this block only
after the rollback below.

```sql
-- hosted-service-book-transfer: mirror of supabase/migrations/20261017000600_add_service_book_transfer.sql
begin;
-- Handing a bike to a buyer: the handover row, the copy, and the Sold state.
--
-- The owner's rule (decision PQ2, 2026-10-08, their words): "The seller keeps a
-- copy of the sessions and notes and the buyer gets the sessions and notes but
-- once its handed over. New data that gets added to the bike is severed from the
-- previous owner. The previous owner gets to keep the records he made up until
-- the bike changed hands." And their answers of 2026-10-17 (TQ1 to TQ6):
--
-- - TQ1: copied history does not count toward the buyer's free session and
--   attachment caps; only what the buyer adds counts.
-- - TQ2: the previous owner's entries are locked for the buyer - remove only,
--   labelled.
-- - TQ3: the seller's copy becomes read-only, marked Sold, and the sold bike
--   leaves the seller's free vehicle count.
-- - TQ4: a handover link lasts 14 days, one pending per bike, cancel to
--   reissue.
-- - TQ5: the seller's saved baseline setup is not copied (the sessions it came
--   from are).
-- - TQ6: receipts are copied as uploaded.
--
-- A HANDOVER IS A COPY, MADE AT ACCEPT. The buyer gets a NEW vehicle row, a NEW
-- service book on it, and a copy of every row that describes the bike as it
-- stands the moment they accept: the book's settings and field layout, its
-- items, every live entry with its items, parts, full edit history and
-- receipts, the rider readings, the session weights and due overrides, and
-- every session on the bike with its laps, environment, telemetry summary,
-- outcome and setup changes. The seller's rows are not touched except for
-- `vehicles.sold_at`. Not copied, because they are about the rider rather than
-- the bike: the Race Engineer's advice and memory, the saved baseline (TQ5),
-- AI question text and audit rows, product events and session tombstones. A
-- removed entry comes over only as `transferred_removed_entry_count`, never its
-- content (PQ6), and that count is the whole history's: the seller's removals
-- plus the ones their own book came with. After accept the two copies are two riders' private rows under
-- the RLS that already exists, and no policy here reaches across.
--
-- THE STEPS. `create_service_book_transfer` (the seller) stores the buyer's
-- email and the SHA-256 of a link token the server made, as share links do
-- (20261016000500). `prepare_service_book_transfer_accept` (the buyer) mints
-- the new vehicle and book ids and the ids of every session and ready
-- attachment, and returns which storage objects to copy where; the server
-- copies them through the Storage API, because SQL cannot write an object.
-- `accept_service_book_transfer` (the buyer) is the copy itself, one
-- transaction, and refuses with TT409 unless every object prepare named is
-- really in storage and every session and receipt of the bike is in the maps -
-- a session synced between the two calls is caught here, and pressing Accept
-- again re-prepares. Both are idempotent: a second accept returns the first
-- one's result and writes nothing. `cancel_service_book_transfer` (the seller)
-- and `describe_service_book_transfer` (the link page, service role) complete
-- the set. Prepare and accept take the raw token and hash it here, so the
-- stored hash - which no rider can read - is not itself a key.
--
-- HONEST HISTORY ON THE COPY. A copied entry keeps `logged_at`, `logged_by`,
-- `origin`, `created_at` and every revision the seller's history holds, with
-- its snapshot, date, author and transaction; the copy is the next revision, of
-- kind `transferred`, which the labels already do not count as an edit. That
-- needs two changes to 20261010000100's triggers, made here by `create or
-- replace`: the pin keeps a supplied `revision` on an owner-run insert of a
-- copied entry, and the history writes `transferred` for one. The buyer's book
-- carries the seller's `owner_time_zone`, so every copied label reads in the
-- zone it was logged in; the pin of 20261016000500 then keeps it.
--
-- WHAT ONLY A FUNCTION CAN WRITE. `vehicles.sold_at`,
-- `sessions.copied_from_session_id` and `sessions.original_user_id` sit on
-- tables `authenticated` holds table-level insert and update on
-- (20260719001100), so a trigger pins each: null on a Data API insert, kept on
-- every update. Without the session pins a rider could mark their own sessions
-- copied and escape the free cap.
-- `service_attachments.copied_from_attachment_id` and
-- `service_books.transferred_removed_entry_count` are in no rider grant and the
-- attachments table takes no API insert at all.
--
-- THE SELLER'S COPY IS READ-ONLY (TQ3), in SQL rather than only on screen.
-- `service_book_writable` is `service_book_owned` and the vehicle not sold, and
-- every insert, update and delete policy of the service book's tables now reads
-- it, while the select policies keep `service_book_owned`. The five write
-- functions refuse a sold book or bike with TT410 first, so the refusal has a
-- code a screen and the phone can name. A session cannot be logged on, or moved
-- onto, a sold bike: a trigger refuses it with TT410 on every path, which leaves
-- the session policies of 20260928002300 as they are. Share links keep working:
-- they show the seller their read-only copy.
--
-- THE PREVIOUS OWNER'S ENTRIES ARE LOCKED FOR THE BUYER (TQ2). A copied entry
-- may be removed (or restored) and nothing else: the pin refuses, from a Data
-- API role, any other change to an entry carrying `copied_from_entry_id` with
-- TT403, and its items and parts take no write through `service_entry_writable`.
-- `save_service_entry` refuses one with TT403 before either, and
-- `reserve_service_attachment` adds no attachment to one.
--
-- CAPS COUNT WHAT A RIDER LOGGED (TQ1, TQ7). `create_session_with_laps` counts
-- the rider's sessions with no `copied_from_session_id`, and
-- `reserve_service_attachment` the book's attachments with no
-- `copied_from_attachment_id` - and each also counts a copy the rider logged
-- themselves, come back to them on a bike handed back (TQ7), so two accounts
-- passing one bike between them gain nothing. A copied session carries the
-- rider who logged the first of its line in `original_user_id`, which accept
-- writes, because the earlier owner's rows are not the buyer's to read; a
-- copied attachment carries its uploader in `created_by` already. The vehicle cap counts vehicles not sold, which
-- prepare and accept apply to the buyer: a free buyer already holding an
-- unsold bike is TT402, the only cap that can refuse a handover.
--
-- Every new function decides its execute here, revoking from public, anon,
-- authenticated and service_role by name, because the hosted project hands
-- execute on every new public function to service_role.

-- COLUMNS

alter table public.vehicles add column if not exists sold_at timestamptz;

alter table public.service_books
  add column if not exists transferred_removed_entry_count integer not null default 0
    check (transferred_removed_entry_count >= 0);

alter table public.sessions add column if not exists copied_from_session_id uuid;

alter table public.sessions add column if not exists original_user_id uuid;

alter table public.service_attachments add column if not exists copied_from_attachment_id uuid;

-- THE HANDOVER

create table if not exists public.service_book_transfers (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.service_books(id) on delete cascade,
  from_user_id uuid not null references auth.users(id) on delete cascade,
  to_email_normalized text not null
    check (to_email_normalized = lower(btrim(to_email_normalized)) and to_email_normalized like '%_@_%'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'cancelled')),
  expires_at timestamptz not null default now() + interval '14 days',
  handover_hours numeric check (handover_hours >= 0),
  handover_distance numeric check (handover_distance >= 0),
  seller_time_zone text check (seller_time_zone is null or seller_time_zone ~ '^[A-Za-z0-9_+/-]{1,64}$'),
  summary jsonb not null check (jsonb_typeof(summary) = 'object'),
  new_vehicle_id uuid,
  new_book_id uuid,
  session_id_map jsonb not null default '{}'::jsonb check (jsonb_typeof(session_id_map) = 'object'),
  attachment_id_map jsonb not null default '{}'::jsonb check (jsonb_typeof(attachment_id_map) = 'object'),
  to_user_id uuid references auth.users(id) on delete set null,
  result jsonb,
  accepted_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  constraint service_book_transfers_accepted_is_dated check ((status = 'accepted') = (accepted_at is not null)),
  constraint service_book_transfers_cancelled_is_dated check ((status = 'cancelled') = (cancelled_at is not null))
);

-- One pending handover per book (TQ4): a new link needs the old one cancelled,
-- expired or not.
create unique index if not exists service_book_transfers_one_pending
  on public.service_book_transfers(book_id)
  where status = 'pending';

alter table public.service_book_transfers enable row level security;

create policy "service_book_transfers: select own"
  on public.service_book_transfers for select
  using (public.service_book_owned(book_id));

-- The seller reads their own handovers, less the token's hash; nobody writes
-- the table but the functions below, the service role included.
revoke all on public.service_book_transfers from public, anon, authenticated, service_role;
grant select (id, book_id, to_email_normalized, status, expires_at, handover_hours, handover_distance, summary, accepted_at, cancelled_at, created_at)
  on public.service_book_transfers to authenticated;
grant select on public.service_book_transfers to service_role;

-- WHO MAY WRITE A BOOK
--
-- security invoker, like service_book_owned: RLS on vehicles still applies
-- inside them. The bike's row is read `for key share`, so a write that meets a
-- running accept waits for it and then reads the bike sold, rather than
-- passing on the snapshot from before the sale and landing in the seller's
-- read-only copy.

create or replace function public.service_book_writable(p_book_id uuid)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_sold_at timestamptz;
begin
  select v.sold_at into v_sold_at
    from public.service_books b
    join public.vehicles v on v.id = b.vehicle_id
   where b.id = p_book_id
     and v.user_id = auth.uid()
   for key share of v;
  return found and v_sold_at is null;
end;
$$;

-- An entry's items and parts change only on an entry this book's rider logged:
-- a copied entry's are the previous owner's (TQ2).
create or replace function public.service_entry_writable(p_entry_id uuid)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $$
  select exists (
    select 1
      from public.service_entries e
     where e.id = p_entry_id
       and e.copied_from_entry_id is null
       and public.service_book_writable(e.book_id)
  );
$$;

revoke all on function public.service_book_writable(uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_book_writable(uuid) to authenticated, service_role;
revoke all on function public.service_entry_writable(uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_entry_writable(uuid) to authenticated, service_role;

alter policy "service_books: insert own"
  on public.service_books
  with check (exists (select 1 from public.vehicles v where v.id = service_books.vehicle_id and v.user_id = auth.uid() and v.sold_at is null));

alter policy "service_books: update own"
  on public.service_books
  using (public.service_book_writable(id))
  with check (exists (select 1 from public.vehicles v where v.id = service_books.vehicle_id and v.user_id = auth.uid() and v.sold_at is null));

alter policy "service_book_fields: insert own"
  on public.service_book_fields
  with check (public.service_book_writable(book_id));

alter policy "service_book_fields: update own"
  on public.service_book_fields
  using (public.service_book_writable(book_id))
  with check (public.service_book_writable(book_id));

alter policy "service_items: insert own"
  on public.service_items
  with check (public.service_book_writable(book_id));

alter policy "service_items: update own"
  on public.service_items
  using (public.service_book_writable(book_id))
  with check (public.service_book_writable(book_id));

alter policy "service_entries: insert own"
  on public.service_entries
  with check (public.service_book_writable(book_id));

alter policy "service_entries: update own"
  on public.service_entries
  using (public.service_book_writable(book_id))
  with check (public.service_book_writable(book_id));

alter policy "service_entry_items: insert own"
  on public.service_entry_items
  with check (
    public.service_entry_writable(entry_id)
    and (service_entry_items.item_id is null or exists (
      select 1
        from public.service_items i
        join public.service_entries e on e.book_id = i.book_id
       where i.id = service_entry_items.item_id
         and e.id = service_entry_items.entry_id
    ))
  );

alter policy "service_entry_items: update own"
  on public.service_entry_items
  using (public.service_entry_writable(entry_id))
  with check (
    public.service_entry_writable(entry_id)
    and (service_entry_items.item_id is null or exists (
      select 1
        from public.service_items i
        join public.service_entries e on e.book_id = i.book_id
       where i.id = service_entry_items.item_id
         and e.id = service_entry_items.entry_id
    ))
  );

alter policy "service_entry_items: delete own"
  on public.service_entry_items
  using (public.service_entry_writable(entry_id));

alter policy "service_entry_parts: insert own"
  on public.service_entry_parts
  with check (
    public.service_entry_writable(entry_id)
    and (service_entry_parts.entry_item_id is null or exists (
      select 1
        from public.service_entry_items i
       where i.id = service_entry_parts.entry_item_id
         and i.entry_id = service_entry_parts.entry_id
    ))
  );

alter policy "service_entry_parts: update own"
  on public.service_entry_parts
  using (public.service_entry_writable(entry_id))
  with check (
    public.service_entry_writable(entry_id)
    and (service_entry_parts.entry_item_id is null or exists (
      select 1
        from public.service_entry_items i
       where i.id = service_entry_parts.entry_item_id
         and i.entry_id = service_entry_parts.entry_id
    ))
  );

alter policy "service_entry_parts: delete own"
  on public.service_entry_parts
  using (public.service_entry_writable(entry_id));

alter policy "vehicle_readings: insert own"
  on public.vehicle_readings
  with check (
    public.service_book_writable(book_id)
    and (vehicle_readings.supersedes_id is null or exists (
      select 1
        from public.vehicle_readings r
       where r.id = vehicle_readings.supersedes_id
         and r.book_id = vehicle_readings.book_id
         and r.source = 'rider'
    ))
  );

alter policy "session_usage_weights: insert own"
  on public.session_usage_weights
  with check (
    public.service_book_writable(book_id)
    and exists (
      select 1
        from public.sessions s
        join public.service_books b on b.vehicle_id = s.vehicle_id
       where s.id = session_usage_weights.session_id
         and b.id = session_usage_weights.book_id
         and s.user_id = auth.uid()
    )
  );

alter policy "session_usage_weights: update own"
  on public.session_usage_weights
  using (public.service_book_writable(book_id));

alter policy "session_usage_weights: delete own"
  on public.session_usage_weights
  using (public.service_book_writable(book_id));

alter policy "service_due_overrides: insert own"
  on public.service_due_overrides
  with check (
    public.service_book_writable(book_id)
    and exists (
      select 1
        from public.service_items i
       where i.id = service_due_overrides.item_id
         and i.book_id = service_due_overrides.book_id
    )
  );

alter policy "service_due_overrides: update own"
  on public.service_due_overrides
  using (public.service_book_writable(book_id));

-- THE PINS

-- 20261010000100's pin, with two changes: an owner-run insert of a copied entry
-- keeps the revision it is given (the seller's last plus one, so the seller's
-- history fits under it), and a Data API role may change a copied entry's
-- `deleted_at` and nothing else (TQ2). Every other line is unchanged.
create or replace function public.service_entries_pin()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if current_user in ('anon', 'authenticated', 'service_role') then
      new.logged_at := now();
      new.logged_by := coalesce(auth.uid(), new.logged_by);
      new.copied_from_entry_id := null;
      if new.deleted_at is not null then
        new.deleted_at := now();
      end if;
    end if;
    if new.copied_from_entry_id is null then
      new.revision := 1;
    end if;
    return new;
  end if;

  new.book_id := old.book_id;
  new.logged_at := old.logged_at;
  new.logged_by := old.logged_by;
  new.origin := old.origin;
  new.copied_from_entry_id := old.copied_from_entry_id;
  new.created_at := old.created_at;
  if old.deleted_at is not null and new.deleted_at is not null then
    new.deleted_at := old.deleted_at;
  elsif old.deleted_at is null and new.deleted_at is not null then
    new.deleted_at := now();
  end if;

  if current_user in ('anon', 'authenticated', 'service_role')
     and old.copied_from_entry_id is not null
     and (to_jsonb(new) - 'deleted_at' - 'updated_at' - 'revision')
         is distinct from (to_jsonb(old) - 'deleted_at' - 'updated_at' - 'revision') then
    raise exception 'an entry the previous owner logged can be removed but not edited' using errcode = 'TT403';
  end if;

  if exists (
    select 1
      from public.service_entry_revisions r
     where r.entry_id = old.id
       and r.transaction_id = txid_current()
  ) or public.service_entry_snapshot(to_jsonb(new)) = (
    select r.snapshot
      from public.service_entry_revisions r
     where r.entry_id = old.id
     order by r.revision desc
     limit 1
  ) then
    new.revision := old.revision;
  else
    new.revision := old.revision + 1;
  end if;

  return new;
end;
$$;

-- 20261010000100's history, with one change: the revision an insert writes is
-- `transferred` for a copied entry and `created` otherwise, and a later write
-- in the same transaction keeps either. Every other line is unchanged.
create or replace function public.record_service_entry_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_was_deleted boolean;
  v_snapshot jsonb;
begin
  if tg_op = 'INSERT' then
    v_kind := case when new.copied_from_entry_id is null then 'created' else 'transferred' end;
  else
    select r.snapshot ->> 'deleted_at' is not null
      into v_was_deleted
      from public.service_entry_revisions r
     where r.entry_id = new.id
       and r.transaction_id <> txid_current()
     order by r.revision desc
     limit 1;

    if not v_was_deleted and new.deleted_at is not null then
      v_kind := 'deleted';
    elsif v_was_deleted and new.deleted_at is null then
      v_kind := 'restored';
    else
      v_kind := 'edited';
    end if;
  end if;

  v_snapshot := public.service_entry_snapshot(to_jsonb(new));

  update public.service_entry_revisions r
     set snapshot = v_snapshot,
         kind = case when r.kind in ('created', 'transferred') then r.kind else v_kind end
   where r.entry_id = new.id
     and r.transaction_id = txid_current();

  if not found and (tg_op = 'INSERT' or new.revision <> old.revision) then
    insert into public.service_entry_revisions (entry_id, revision, kind, snapshot, changed_by, transaction_id)
    values (new.id, new.revision, v_kind, v_snapshot, auth.uid(), txid_current());
  end if;

  return null;
end;
$$;

revoke all on function public.record_service_entry_revision() from public, anon, authenticated, service_role;

-- A rider cannot mark a sale. On a Data API insert `sold_at` is null; on every
-- Data API update it is what it was. Only accept, running as the owner, sets it.
create or replace function public.vehicles_pin_sold_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated', 'service_role') then
    if tg_op = 'INSERT' then
      new.sold_at := null;
    else
      new.sold_at := old.sold_at;
    end if;
  end if;
  return new;
end;
$$;

create or replace trigger vehicles_pin_sold_at
  before insert or update on public.vehicles
  for each row execute function public.vehicles_pin_sold_at();

revoke all on function public.vehicles_pin_sold_at() from public, anon, authenticated, service_role;

-- A rider cannot mark their own session copied, or name who logged it, either of
-- which would take it out of the free cap: null on a Data API insert, and kept
-- on every update by anyone.
create or replace function public.sessions_pin_transfer_origin()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if current_user in ('anon', 'authenticated', 'service_role') then
      new.copied_from_session_id := null;
      new.original_user_id := null;
    end if;
  else
    new.copied_from_session_id := old.copied_from_session_id;
    new.original_user_id := old.original_user_id;
  end if;
  return new;
end;
$$;

create or replace trigger sessions_pin_transfer_origin
  before insert or update on public.sessions
  for each row execute function public.sessions_pin_transfer_origin();

revoke all on function public.sessions_pin_transfer_origin() from public, anon, authenticated, service_role;

-- No session is logged on, or moved onto, a bike that was handed over (TQ3),
-- whoever writes it: the website form, the phone and a direct insert alike.
-- TT410 is what create_session_with_laps answers too. A session already on the
-- bike stays readable and editable; the delete of a sold bike cascades as ever.
-- The bike is read `for key share`, as service_book_writable reads it, so a
-- session synced while accept runs waits and is refused rather than landing
-- on the seller's copy after the buyer's was made.
create or replace function public.sessions_refuse_sold_vehicle()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_sold_at timestamptz;
begin
  if tg_op = 'INSERT' or new.vehicle_id is distinct from old.vehicle_id then
    select v.sold_at into v_sold_at
      from public.vehicles v
     where v.id = new.vehicle_id
       for key share;
    if v_sold_at is not null then
      raise exception 'this bike was handed over to a new owner, so no session can be logged on it'
        using errcode = 'TT410';
    end if;
  end if;
  return new;
end;
$$;

create or replace trigger sessions_refuse_sold_vehicle
  before insert or update on public.sessions
  for each row execute function public.sessions_refuse_sold_vehicle();

revoke all on function public.sessions_refuse_sold_vehicle() from public, anon, authenticated, service_role;

-- THE CAPS AND THE SOLD STATE IN THE WRITE FUNCTIONS

-- 20260928002300's function, with two changes: a sold bike is refused with
-- TT410, and the free cap counts only sessions the rider logged (TQ1, TQ7). The
-- signature is unchanged, so the phone and the schema contract call it as
-- before.
create or replace function public.create_session_with_laps(
  p_session_id uuid,
  p_session jsonb,
  p_laps jsonb,
  p_environment jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_session public.sessions;
  v_unlimited boolean;
begin
  if auth.uid() is null then
    raise exception 'create_session_with_laps needs a signed-in rider' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('create_session_with_laps:' || auth.uid()::text, 0));

  select s.* into v_session
    from public.sessions s
   where s.id = p_session_id
     and s.user_id = auth.uid();

  if found then
    return jsonb_build_object('replayed', true, 'session', to_jsonb(v_session));
  end if;

  if exists (
    select 1
      from public.deleted_sessions d
     where d.user_id = auth.uid()
       and d.session_id = p_session_id
  ) then
    return jsonb_build_object('replayed', true, 'deleted', true, 'session', null);
  end if;

  if exists (
    select 1
      from public.vehicles v
     where v.id = (p_session ->> 'vehicle_id')::uuid
       and v.user_id = auth.uid()
       and v.sold_at is not null
  ) then
    raise exception 'this bike was handed over to a new owner, so no session can be logged on it'
      using errcode = 'TT410';
  end if;

  select p.tier = 'pro'
         or (p.beta_access_expires_at > now()
             and (p.beta_access_started_at is null or p.beta_access_started_at <= now()))
    into v_unlimited
    from public.profiles p
   where p.id = auth.uid();

  if not coalesce(v_unlimited, false)
     and (
       select count(*)
         from public.sessions s
        where s.user_id = auth.uid()
          and (s.copied_from_session_id is null or s.original_user_id = auth.uid())
     ) >= 10 then
    raise exception 'the free plan holds 10 sessions' using errcode = 'TT402';
  end if;

  if not exists (
    select 1
      from public.vehicles v
     where v.id = (p_session ->> 'vehicle_id')::uuid
       and v.user_id = auth.uid()
  ) then
    raise exception 'the vehicle this session names is not one of this rider''s'
      using errcode = 'TT404';
  end if;

  begin
    insert into public.sessions (
      id, user_id, vehicle_id, track_id, track_name, layout_id, layout_name,
      date, start_time, session_number, conditions, tires, suspension,
      alignment, enabled_modules, extra_modules, notes
    )
    select
      p_session_id, auth.uid(), r.vehicle_id, r.track_id, r.track_name, r.layout_id, r.layout_name,
      r.date, r.start_time, r.session_number, r.conditions, r.tires, r.suspension,
      r.alignment, coalesce(r.enabled_modules, '{}'::jsonb), r.extra_modules, r.notes
    from jsonb_populate_record(null::public.sessions, p_session) r
    returning * into v_session;
  exception when unique_violation then
    select s.* into v_session
      from public.sessions s
     where s.id = p_session_id
       and s.user_id = auth.uid();

    if found then
      return jsonb_build_object('replayed', true, 'session', to_jsonb(v_session));
    end if;

    raise;
  end;

  perform public.replace_session_laps(auth.uid(), p_session_id, p_laps, '[]'::jsonb);

  if p_environment is not null then
    insert into public.session_environment (
      user_id, session_id, ambient_temperature_c, track_temperature_c,
      humidity_percent, weather_condition, surface_condition, source
    )
    select
      auth.uid(), p_session_id, r.ambient_temperature_c, r.track_temperature_c,
      r.humidity_percent, r.weather_condition, r.surface_condition, coalesce(r.source, 'manual')
    from jsonb_populate_record(null::public.session_environment, p_environment) r;
  end if;

  return jsonb_build_object('replayed', false, 'session', to_jsonb(v_session));
end;
$$;

revoke all on function public.create_session_with_laps(uuid, jsonb, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_session_with_laps(uuid, jsonb, jsonb, jsonb) to authenticated;

-- 20261013000300's save, with two refusals ahead of the write so each has a
-- code: a sold book is TT410 and a copied entry TT403. RLS and the pin refuse
-- both anyway; these only name the refusal.
create or replace function public.save_service_entry(
  p_book_id uuid,
  p_entry_id uuid,
  p_entry jsonb,
  p_items jsonb,
  p_parts jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_items jsonb;
  v_parts jsonb;
begin
  if auth.uid() is null then
    raise exception 'save_service_entry needs a signed-in rider' using errcode = '42501';
  end if;

  if not public.service_book_owned(p_book_id) then
    raise exception 'this service book is not one of this rider''s' using errcode = 'TT404';
  end if;

  if not public.service_book_writable(p_book_id) then
    raise exception 'this bike was handed over to a new owner, so its book no longer changes' using errcode = 'TT410';
  end if;

  if p_entry_id is not null and exists (
    select 1
      from public.service_entries e
     where e.id = p_entry_id
       and e.book_id = p_book_id
       and e.copied_from_entry_id is not null
  ) then
    raise exception 'an entry the previous owner logged can be removed but not edited' using errcode = 'TT403';
  end if;

  if jsonb_typeof(p_entry) is distinct from 'object' then
    raise exception 'p_entry must be an object' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'an entry has to name at least one item that was done' using errcode = '22023';
  end if;
  if p_parts is not null and jsonb_typeof(p_parts) is distinct from 'array' then
    raise exception 'p_parts must be an array or null' using errcode = '22023';
  end if;

  if p_entry_id is null then
    insert into public.service_entries (
      book_id, service_date, reading_hours, reading_distance, performed_by,
      shop_name, cost_cents, currency, notes, custom_fields
    )
    values (
      p_book_id,
      (p_entry ->> 'service_date')::date,
      (p_entry ->> 'reading_hours')::numeric,
      (p_entry ->> 'reading_distance')::numeric,
      p_entry ->> 'performed_by',
      p_entry ->> 'shop_name',
      (p_entry ->> 'cost_cents')::integer,
      coalesce(p_entry ->> 'currency', 'USD'),
      p_entry ->> 'notes',
      coalesce(p_entry -> 'custom_fields', '{}'::jsonb)
    )
    returning id into v_id;
  else
    update public.service_entries e
       set service_date = (p_entry ->> 'service_date')::date,
           reading_hours = (p_entry ->> 'reading_hours')::numeric,
           reading_distance = (p_entry ->> 'reading_distance')::numeric,
           performed_by = p_entry ->> 'performed_by',
           shop_name = p_entry ->> 'shop_name',
           cost_cents = (p_entry ->> 'cost_cents')::integer,
           currency = coalesce(p_entry ->> 'currency', e.currency),
           notes = p_entry ->> 'notes',
           custom_fields = coalesce(p_entry -> 'custom_fields', '{}'::jsonb)
     where e.id = p_entry_id
       and e.book_id = p_book_id
       and e.deleted_at is null
    returning e.id into v_id;

    if v_id is null then
      raise exception 'entry not found in this service book' using errcode = 'TT404';
    end if;
  end if;

  -- The items the save wants: a book item by its current name, which only an
  -- item new to the entry is stored with, and a typed item by its label.
  select coalesce(jsonb_agg(distinct jsonb_build_object('item_id', x.item_id, 'label', x.label)), '[]'::jsonb)
    into v_items
    from (
      select (e ->> 'item_id')::uuid as item_id,
             case
               when e ->> 'item_id' is null then nullif(btrim(e ->> 'label'), '')
               else (select i.name from public.service_items i where i.id = (e ->> 'item_id')::uuid and i.book_id = p_book_id)
             end as label
        from jsonb_array_elements(p_items) e
    ) x;

  if exists (select 1 from jsonb_array_elements(v_items) w where w ->> 'label' is null) then
    raise exception 'an item has to be one of this book''s items or a typed label' using errcode = 'TT404';
  end if;

  delete from public.service_entry_items i
   where i.entry_id = v_id
     and not exists (
       select 1 from jsonb_array_elements(v_items) w
        where (w ->> 'item_id')::uuid is not distinct from i.item_id
          and (i.item_id is not null or w ->> 'label' = i.label)
     );

  insert into public.service_entry_items (entry_id, item_id, label)
  select v_id, (w ->> 'item_id')::uuid, w ->> 'label'
    from jsonb_array_elements(v_items) w
   where not exists (
     select 1 from public.service_entry_items i
      where i.entry_id = v_id
        and i.item_id is not distinct from (w ->> 'item_id')::uuid
        and (i.item_id is not null or i.label = w ->> 'label')
   );

  select coalesce(jsonb_agg(jsonb_build_object(
           'brand', x.brand, 'part_number', x.part_number, 'quantity', x.quantity,
           'unit_cost_cents', x.unit_cost_cents, 'n', x.n
         )), '[]'::jsonb)
    into v_parts
    from (
      select y.*,
             row_number() over (partition by y.brand, y.part_number, y.quantity, y.unit_cost_cents) as n
        from (
          select nullif(btrim(e ->> 'brand'), '') as brand,
                 nullif(btrim(e ->> 'part_number'), '') as part_number,
                 (e ->> 'quantity')::numeric as quantity,
                 (e ->> 'unit_cost_cents')::integer as unit_cost_cents
            from jsonb_array_elements(coalesce(p_parts, '[]'::jsonb)) e
        ) y
    ) x;

  delete from public.service_entry_parts p
   using (
     select s.id,
            row_number() over (partition by s.brand, s.part_number, s.quantity, s.unit_cost_cents order by s.id) as n
       from public.service_entry_parts s
      where s.entry_id = v_id
   ) s
   where p.id = s.id
     and not exists (
       select 1 from jsonb_array_elements(v_parts) w
        where (w ->> 'brand') is not distinct from p.brand
          and (w ->> 'part_number') is not distinct from p.part_number
          and (w ->> 'quantity')::numeric is not distinct from p.quantity
          and (w ->> 'unit_cost_cents')::integer is not distinct from p.unit_cost_cents
          and (w ->> 'n')::bigint = s.n
     );

  insert into public.service_entry_parts (entry_id, brand, part_number, quantity, unit_cost_cents)
  select v_id, w ->> 'brand', w ->> 'part_number', (w ->> 'quantity')::numeric, (w ->> 'unit_cost_cents')::integer
    from jsonb_array_elements(v_parts) w
   where (w ->> 'n')::bigint > (
     select count(*) from public.service_entry_parts p
      where p.entry_id = v_id
        and p.brand is not distinct from (w ->> 'brand')
        and p.part_number is not distinct from (w ->> 'part_number')
        and p.quantity is not distinct from (w ->> 'quantity')::numeric
        and p.unit_cost_cents is not distinct from (w ->> 'unit_cost_cents')::integer
   );

  return v_id;
end;
$$;

revoke all on function public.save_service_entry(uuid, uuid, jsonb, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_service_entry(uuid, uuid, jsonb, jsonb, jsonb) to authenticated;

-- Where an attachment's file and thumbnail live: `<book id>/<attachment id>.jpg`
-- beside `.thumb.jpg`, or `.pdf` with no thumbnail. The one rule, read by the
-- reserve below and by the handover's copy, so a copied receipt sits where a
-- reserved one would. security invoker; no API role calls it.
create or replace function public.service_attachment_object_path(
  p_book_id uuid,
  p_attachment_id uuid,
  p_mime text,
  p_thumb boolean
)
returns text
language sql
immutable
security invoker
set search_path = ''
as $$
  select case
           when p_mime = 'image/jpeg' and p_thumb then p_book_id::text || '/' || p_attachment_id::text || '.thumb.jpg'
           when p_mime = 'image/jpeg' then p_book_id::text || '/' || p_attachment_id::text || '.jpg'
           when p_thumb then null
           else p_book_id::text || '/' || p_attachment_id::text || '.pdf'
         end;
$$;

revoke all on function public.service_attachment_object_path(uuid, uuid, text, boolean) from public, anon, authenticated, service_role;

-- 20261014000400's reserve, with three changes: a sold book is refused with
-- TT410, a copied entry takes no new attachment (TQ2, TT403), and the free
-- allowance counts only attachments the rider added (TQ1).
create or replace function public.reserve_service_attachment(
  p_book_id uuid,
  p_entry_id uuid,
  p_kind text,
  p_mime text,
  p_bytes integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowance record;
  v_id uuid := gen_random_uuid();
  v_object_path text;
  v_thumb_path text;
begin
  if auth.uid() is null then
    raise exception 'reserve_service_attachment needs a signed-in rider' using errcode = '42501';
  end if;

  if not public.service_book_owned(p_book_id) then
    raise exception 'this service book is not one of this rider''s' using errcode = 'TT404';
  end if;
  if not public.service_book_writable(p_book_id) then
    raise exception 'this bike was handed over to a new owner, so its book no longer changes' using errcode = 'TT410';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('reserve_service_attachment:' || p_book_id::text, 0));
  if not exists (
    select 1
      from public.service_entries e
     where e.id = p_entry_id
       and e.book_id = p_book_id
       and e.deleted_at is null
  ) then
    raise exception 'entry not found in this service book' using errcode = 'TT404';
  end if;
  if exists (select 1 from public.service_entries e where e.id = p_entry_id and e.copied_from_entry_id is not null) then
    raise exception 'an entry the previous owner logged can be removed but not edited' using errcode = 'TT403';
  end if;

  if p_kind is null or p_kind not in ('receipt', 'invoice', 'photo') then
    raise exception 'an entry attachment is a receipt, an invoice or a photo' using errcode = '22023';
  end if;
  if p_mime is null or p_mime not in ('image/jpeg', 'application/pdf') then
    raise exception 'an attachment is a JPEG image or a PDF' using errcode = '22023';
  end if;
  if p_bytes is null or p_bytes <= 0 then
    raise exception 'an attachment has a size' using errcode = '22023';
  end if;

  select * into v_allowance from public.service_attachment_allowance();

  if p_bytes > v_allowance.max_bytes then
    raise exception 'one attachment may be at most % bytes', v_allowance.max_bytes using errcode = 'TT413';
  end if;

  if v_allowance.max_count is not null and (
    select count(*)
      from public.service_attachments a
     where a.book_id = p_book_id
       and (a.copied_from_attachment_id is null or a.created_by = auth.uid())
       and (a.status = 'ready' or a.created_at > now() - interval '1 day')
  ) >= v_allowance.max_count then
    raise exception 'the free plan holds % attachments per bike', v_allowance.max_count using errcode = 'TT402';
  end if;

  v_object_path := public.service_attachment_object_path(p_book_id, v_id, p_mime, false);
  v_thumb_path := public.service_attachment_object_path(p_book_id, v_id, p_mime, true);

  insert into public.service_attachments (id, book_id, entry_id, kind, object_path, thumb_path, mime, bytes, created_by)
  values (v_id, p_book_id, p_entry_id, p_kind, v_object_path, v_thumb_path, p_mime, p_bytes, auth.uid());

  return jsonb_build_object('id', v_id, 'object_path', v_object_path, 'thumb_path', v_thumb_path);
end;
$$;

revoke all on function public.reserve_service_attachment(uuid, uuid, text, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.reserve_service_attachment(uuid, uuid, text, text, integer) to authenticated;

-- 20261014000400's confirm, with one change: an upload still in flight when the
-- bike was handed over is not added to the seller's read-only copy (TT410).
create or replace function public.confirm_service_attachment(p_attachment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.service_attachments;
  v_writable boolean;
  v_size bigint;
  v_mime text;
  v_thumb_size bigint;
  v_thumb_mime text;
  v_max_bytes integer;
begin
  if auth.uid() is null then
    raise exception 'confirm_service_attachment needs a signed-in rider' using errcode = '42501';
  end if;

  select public.service_book_writable(a.book_id) into v_writable
    from public.service_attachments a
   where a.id = p_attachment_id
     and public.service_book_owned(a.book_id);

  select a.* into v_row
    from public.service_attachments a
   where a.id = p_attachment_id
     and public.service_book_owned(a.book_id)
   for update;

  if not found then
    raise exception 'attachment not found' using errcode = 'TT404';
  end if;
  if v_row.status = 'ready' then
    return to_jsonb(v_row);
  end if;
  if not coalesce(v_writable, false) then
    raise exception 'this bike was handed over to a new owner, so its book no longer changes' using errcode = 'TT410';
  end if;
  if v_row.created_at <= now() - interval '1 day' then
    raise exception 'the reservation has expired' using errcode = 'TT404';
  end if;

  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
    into v_size, v_mime
    from storage.objects o
   where o.bucket_id = 'service-book'
     and o.name = v_row.object_path;

  if v_size is null then
    raise exception 'the upload has not arrived' using errcode = 'TT404';
  end if;
  if v_row.thumb_path is not null then
    select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
      into v_thumb_size, v_thumb_mime
      from storage.objects o
     where o.bucket_id = 'service-book'
       and o.name = v_row.thumb_path;

    if v_thumb_size is null then
      raise exception 'the thumbnail has not arrived' using errcode = 'TT404';
    end if;
  end if;
  if v_mime is distinct from v_row.mime then
    raise exception 'the upload is not the type that was reserved' using errcode = '22023';
  end if;
  if v_row.thumb_path is not null and (v_thumb_mime is distinct from 'image/jpeg' or v_thumb_size > 1048576) then
    raise exception 'the thumbnail is not a JPEG of at most 1 MB' using errcode = '22023';
  end if;

  select a.max_bytes into v_max_bytes from public.service_attachment_allowance() a;
  if v_size > v_max_bytes then
    raise exception 'one attachment may be at most % bytes', v_max_bytes using errcode = 'TT413';
  end if;

  update public.service_attachments a
     set status = 'ready',
         uploaded_at = now(),
         bytes = v_size
   where a.id = v_row.id
  returning a.* into v_row;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.confirm_service_attachment(uuid) from public, anon, authenticated, service_role;
grant execute on function public.confirm_service_attachment(uuid) to authenticated;

-- THE HANDOVER FUNCTIONS

-- The object a seller's stored photo URL names, when it is one: the URL has to
-- be the public object endpoint of `p_bucket` with the object in the owner's
-- folder (the anchor lib/storage-photo-removal.ts applies), and the object has
-- to be in storage. Null otherwise, and a photo that names nothing is not
-- copied. security invoker; only the handover functions, running as the owner,
-- call it.
create or replace function public.service_book_transfer_photo_source(p_url text, p_bucket text, p_owner_id uuid)
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_name text;
begin
  if p_url is null or p_owner_id is null then
    return null;
  end if;
  v_name := substring(p_url from '/storage/v1/object/public/' || p_bucket || '/(' || p_owner_id::text || '/[^/?#]+)(?:[?#].*)?$');
  if v_name is null or not exists (
    select 1 from storage.objects o where o.bucket_id = p_bucket and o.name = v_name
  ) then
    return null;
  end if;
  return v_name;
end;
$$;

revoke all on function public.service_book_transfer_photo_source(text, text, uuid) from public, anon, authenticated, service_role;

-- Where the buyer's copy of a photo goes: `<buyer id>/<new row id>` with the
-- source's extension, the folder the photo policies give the buyer.
create or replace function public.service_book_transfer_photo_destination(p_source text, p_buyer_id uuid, p_row_id uuid)
returns text
language sql
immutable
security invoker
set search_path = ''
as $$
  select case
           when p_source is null then null
           else p_buyer_id::text || '/' || p_row_id::text || coalesce(substring(p_source from '(\.[A-Za-z0-9]+)$'), '')
         end;
$$;

revoke all on function public.service_book_transfer_photo_destination(text, uuid, uuid) from public, anon, authenticated, service_role;

-- Whether the signed-in rider may take this handover now, raising when not:
-- TT404 for a link that is not pending or has expired, TT403 for the seller's
-- own account or an account not holding the email the seller typed, and TT402
-- for a free rider already holding a bike that is not sold (the free vehicle
-- cap, read by the rule resolveUserAccess applies). security invoker; only the
-- handover functions call it.
create or replace function public.service_book_transfer_admit(p_transfer public.service_book_transfers)
returns void
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_unlimited boolean;
begin
  if p_transfer.status <> 'pending' or p_transfer.expires_at <= now() then
    raise exception 'this handover link is not valid any more' using errcode = 'TT404';
  end if;
  if auth.uid() = p_transfer.from_user_id then
    raise exception 'a bike cannot be handed over to the account selling it' using errcode = 'TT403';
  end if;
  if lower(btrim(coalesce(auth.jwt() ->> 'email', ''))) <> p_transfer.to_email_normalized then
    raise exception 'this handover was sent to a different email address' using errcode = 'TT403';
  end if;

  select p.tier = 'pro'
         or (p.beta_access_expires_at > now()
             and (p.beta_access_started_at is null or p.beta_access_started_at <= now()))
    into v_unlimited
    from public.profiles p
   where p.id = auth.uid();

  if not coalesce(v_unlimited, false) and exists (
    select 1 from public.vehicles v where v.user_id = auth.uid() and v.sold_at is null
  ) then
    raise exception 'the free plan holds 1 vehicle' using errcode = 'TT402';
  end if;
end;
$$;

revoke all on function public.service_book_transfer_admit(public.service_book_transfers) from public, anon, authenticated, service_role;

-- The seller hands a book over: `p_token_hash` is the SHA-256 of the link's
-- token, which the server made and shows once, and `p_to_email` the address the
-- buyer will sign in with. Refuses a book that is not the caller's (TT404), a
-- sold bike (TT410), a second pending handover (TT409), the caller's own
-- address and a zone the server's clock does not know (22023). `summary` holds
-- the counts the handover screen showed, from the same rows the copy reads.
-- security definer because a rider holds no insert on the table. Returns the
-- handover's id.
create or replace function public.create_service_book_transfer(
  p_book_id uuid,
  p_to_email text,
  p_token_hash text,
  p_handover_hours numeric,
  p_handover_distance numeric,
  p_time_zone text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_email text := lower(btrim(coalesce(p_to_email, '')));
  v_vehicle public.vehicles;
begin
  if auth.uid() is null then
    raise exception 'create_service_book_transfer needs a signed-in rider' using errcode = '42501';
  end if;

  select v.* into v_vehicle
    from public.service_books b
    join public.vehicles v on v.id = b.vehicle_id
   where b.id = p_book_id
     and v.user_id = auth.uid()
   for update of b;

  if not found then
    raise exception 'this service book is not one of this rider''s' using errcode = 'TT404';
  end if;
  if v_vehicle.sold_at is not null then
    raise exception 'this bike was handed over already' using errcode = 'TT410';
  end if;
  if exists (select 1 from public.service_book_transfers t where t.book_id = p_book_id and t.status = 'pending') then
    raise exception 'this bike already has a handover link; cancel it to send a new one' using errcode = 'TT409';
  end if;
  if v_email !~ '^[^@\s]+@[^@\s]+$' then
    raise exception 'the buyer''s email is not an email address' using errcode = '22023';
  end if;
  if v_email = lower(btrim(coalesce(auth.jwt() ->> 'email', ''))) then
    raise exception 'a bike cannot be handed over to the account selling it' using errcode = '22023';
  end if;
  if p_time_zone is not null and not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_time_zone) then
    raise exception 'the time zone is not one the server knows' using errcode = '22023';
  end if;

  insert into public.service_book_transfers (
    book_id, from_user_id, to_email_normalized, token_hash, handover_hours,
    handover_distance, seller_time_zone, summary
  )
  values (
    p_book_id, auth.uid(), v_email, p_token_hash, p_handover_hours,
    p_handover_distance, p_time_zone,
    jsonb_build_object(
      'entries', (select count(*) from public.service_entries e where e.book_id = p_book_id and e.deleted_at is null),
      'removed_entries', (select b.transferred_removed_entry_count from public.service_books b where b.id = p_book_id)
        + (select count(*) from public.service_entries e where e.book_id = p_book_id and e.deleted_at is not null),
      'items', (select count(*) from public.service_items i where i.book_id = p_book_id),
      'readings', (select count(*) from public.vehicle_readings r where r.book_id = p_book_id and r.source in ('rider', 'transfer')),
      'attachments', (
        select count(*) from public.service_attachments a
          join public.service_entries e on e.id = a.entry_id
         where a.book_id = p_book_id and a.status = 'ready' and e.deleted_at is null
      ),
      'attachment_bytes', (
        select coalesce(sum(a.bytes), 0) from public.service_attachments a
          join public.service_entries e on e.id = a.entry_id
         where a.book_id = p_book_id and a.status = 'ready' and e.deleted_at is null
      ),
      'sessions', (select count(*) from public.sessions s where s.vehicle_id = v_vehicle.id),
      'laps', (
        select count(*) from public.session_laps l
          join public.sessions s on s.id = l.session_id
         where s.vehicle_id = v_vehicle.id
      ),
      'session_photos', (select count(*) from public.sessions s where s.vehicle_id = v_vehicle.id and s.photo_url is not null),
      'outcomes', (select count(*) from public.session_feedback f where f.vehicle_id = v_vehicle.id),
      'weights', (select count(*) from public.session_usage_weights w where w.book_id = p_book_id),
      'overrides', (select count(*) from public.service_due_overrides o where o.book_id = p_book_id)
    )
  )
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.create_service_book_transfer(uuid, text, text, numeric, numeric, text) from public, anon, authenticated, service_role;
grant execute on function public.create_service_book_transfer(uuid, text, text, numeric, numeric, text) to authenticated;

-- The seller withdraws a pending handover, expired or not, so a new one can be
-- sent (TQ4). security definer because a rider holds no update on the table.
-- Returns whether a pending handover of the caller's was cancelled.
create or replace function public.cancel_service_book_transfer(p_transfer_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'cancel_service_book_transfer needs a signed-in rider' using errcode = '42501';
  end if;

  update public.service_book_transfers t
     set status = 'cancelled',
         cancelled_at = now()
   where t.id = p_transfer_id
     and t.status = 'pending'
     and t.from_user_id = auth.uid()
     and public.service_book_owned(t.book_id);

  return found;
end;
$$;

revoke all on function public.cancel_service_book_transfer(uuid) from public, anon, authenticated, service_role;
grant execute on function public.cancel_service_book_transfer(uuid) to authenticated;

-- What the link page may show: the handover's state (`pending`, `expired`,
-- `accepted`, `cancelled` or `not_found`) and who the viewer is to it
-- (`signed_out`, `seller`, `recipient` - the account holding the address, or
-- the one that accepted - or `other`). The bike and the counts are returned
-- only to the recipient of a pending link, so a link reveals nothing to anyone
-- else. The page calls it with the service role, which holds no rider; it
-- passes the signed-in viewer's id and email. Writes nothing.
create or replace function public.describe_service_book_transfer(p_token text, p_viewer_id uuid, p_viewer_email text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_t public.service_book_transfers;
  v_status text;
  v_viewer text;
  v_bike jsonb;
begin
  select t.* into v_t
    from public.service_book_transfers t
   where t.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');

  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  v_status := case when v_t.status = 'pending' and v_t.expires_at <= now() then 'expired' else v_t.status end;
  v_viewer := case
                when p_viewer_id is null then 'signed_out'
                when p_viewer_id = v_t.from_user_id then 'seller'
                when v_t.status = 'accepted' then case when p_viewer_id = v_t.to_user_id then 'recipient' else 'other' end
                when lower(btrim(coalesce(p_viewer_email, ''))) = v_t.to_email_normalized then 'recipient'
                else 'other'
              end;

  if v_status = 'pending' and v_viewer = 'recipient' then
    select jsonb_build_object('nickname', v.nickname, 'type', v.type, 'year', v.year, 'make', v.make, 'model', v.model, 'photo_url', v.photo_url)
      into v_bike
      from public.service_books b
      join public.vehicles v on v.id = b.vehicle_id
     where b.id = v_t.book_id;

    return jsonb_build_object('status', v_status, 'viewer', v_viewer, 'bike', v_bike, 'summary', v_t.summary, 'expires_at', v_t.expires_at);
  end if;
  if v_status = 'accepted' and v_viewer = 'recipient' then
    return jsonb_build_object('status', v_status, 'viewer', v_viewer, 'vehicle_id', v_t.new_vehicle_id);
  end if;
  return jsonb_build_object('status', v_status, 'viewer', v_viewer);
end;
$$;

revoke all on function public.describe_service_book_transfer(text, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.describe_service_book_transfer(text, uuid, text) to service_role;

-- The buyer's first step: mint the new vehicle and book ids once, map every
-- session on the bike and every ready receipt of a live entry not yet mapped to
-- a fresh id (so a later call extends the maps rather than replacing them), and
-- return the storage copies the server makes before accept: each attachment's
-- file and thumbnail in `service-book`, each session photo in `session-photos`
-- and the bike photo in `vehicle-photos`, from the seller's object to the
-- buyer's. An accepted handover returns `accepted` and no copies. security
-- definer because the buyer can read none of the seller's rows.
create or replace function public.prepare_service_book_transfer_accept(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_t public.service_book_transfers;
  v_vehicle public.vehicles;
begin
  if auth.uid() is null then
    raise exception 'prepare_service_book_transfer_accept needs a signed-in rider' using errcode = '42501';
  end if;

  select t.* into v_t
    from public.service_book_transfers t
   where t.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
   for update;

  if not found then
    raise exception 'this handover link is not valid any more' using errcode = 'TT404';
  end if;
  if v_t.status = 'accepted' and v_t.to_user_id = auth.uid() then
    return jsonb_build_object('accepted', true, 'vehicle_id', v_t.new_vehicle_id, 'book_id', v_t.new_book_id,
                              'attachments', '[]'::jsonb, 'session_photos', '[]'::jsonb, 'vehicle_photo', null);
  end if;
  perform public.service_book_transfer_admit(v_t);

  select v.* into v_vehicle
    from public.service_books b
    join public.vehicles v on v.id = b.vehicle_id
   where b.id = v_t.book_id;

  update public.service_book_transfers t
     set new_vehicle_id = coalesce(t.new_vehicle_id, gen_random_uuid()),
         new_book_id = coalesce(t.new_book_id, gen_random_uuid()),
         session_id_map = t.session_id_map || coalesce((
           select jsonb_object_agg(s.id, gen_random_uuid())
             from public.sessions s
            where s.vehicle_id = v_vehicle.id
              and not (t.session_id_map ? s.id::text)
         ), '{}'::jsonb),
         attachment_id_map = t.attachment_id_map || coalesce((
           select jsonb_object_agg(a.id, gen_random_uuid())
             from public.service_attachments a
             join public.service_entries e on e.id = a.entry_id
            where a.book_id = v_t.book_id
              and a.status = 'ready'
              and e.deleted_at is null
              and not (t.attachment_id_map ? a.id::text)
         ), '{}'::jsonb)
   where t.id = v_t.id
  returning t.* into v_t;

  return jsonb_build_object(
    'accepted', false,
    'vehicle_id', v_t.new_vehicle_id,
    'book_id', v_t.new_book_id,
    'attachments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'attachment_id', n.id,
               'from_object', a.object_path,
               'to_object', public.service_attachment_object_path(v_t.new_book_id, n.id, a.mime, false),
               'from_thumb', a.thumb_path,
               'to_thumb', public.service_attachment_object_path(v_t.new_book_id, n.id, a.mime, true)
             ) order by a.created_at, a.id)
        from public.service_attachments a
        join public.service_entries e on e.id = a.entry_id
        cross join lateral (select (v_t.attachment_id_map ->> a.id::text)::uuid as id) n
       where a.book_id = v_t.book_id
         and a.status = 'ready'
         and e.deleted_at is null
    ), '[]'::jsonb),
    'session_photos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'session_id', p.id,
               'from_path', p.source,
               'to_path', public.service_book_transfer_photo_destination(p.source, auth.uid(), p.id)
             ) order by p.id)
        from (
          select (v_t.session_id_map ->> s.id::text)::uuid as id,
                 public.service_book_transfer_photo_source(s.photo_url, 'session-photos', v_t.from_user_id) as source
            from public.sessions s
           where s.vehicle_id = v_vehicle.id
        ) p
       where p.source is not null
    ), '[]'::jsonb),
    'vehicle_photo', (
      select case when p.source is null then null
                  else jsonb_build_object(
                         'from_path', p.source,
                         'to_path', public.service_book_transfer_photo_destination(p.source, auth.uid(), v_t.new_vehicle_id))
             end
        from (select public.service_book_transfer_photo_source(v_vehicle.photo_url, 'vehicle-photos', v_t.from_user_id) as source) p
    )
  );
end;
$$;

revoke all on function public.prepare_service_book_transfer_accept(text) from public, anon, authenticated, service_role;
grant execute on function public.prepare_service_book_transfer_accept(text) to authenticated;

-- THE COPY, in one transaction. `p_photo_urls` is
-- `{ "vehicle": <public URL>, "sessions": { "<new session id>": <public URL> } }`,
-- the URLs of the copies the server made from prepare's list. Refuses with
-- TT409 - writing nothing - unless prepare ran, every session on the bike and
-- every ready receipt of a live entry is in its maps, every mapped receipt's
-- file and thumbnail is in storage at the size the row records, and every photo
-- prepare named is in storage and passed here. A second accept by the same
-- rider returns the first one's result. Any raise rolls everything back; the
-- copied objects are then named by no row, and the object sweep of
-- 20261014000400 removes the service-book ones after a day.
create or replace function public.accept_service_book_transfer(p_token text, p_photo_urls jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_buyer uuid := auth.uid();
  v_t public.service_book_transfers;
  v_vehicle public.vehicles;
  v_book public.service_books;
  v_photos jsonb := coalesce(p_photo_urls, '{}'::jsonb);
  v_vehicle_photo text;
  v_session_map jsonb;
  v_field_map jsonb;
  v_item_map jsonb;
  v_entry_map jsonb;
  v_entry_item_map jsonb;
  v_reading_map jsonb;
  v_zone text;
  v_entries integer;
  v_sessions integer;
  v_attachments integer;
  v_result jsonb;
begin
  if v_buyer is null then
    raise exception 'accept_service_book_transfer needs a signed-in rider' using errcode = '42501';
  end if;
  if jsonb_typeof(v_photos) is distinct from 'object' then
    raise exception 'p_photo_urls must be an object' using errcode = '22023';
  end if;

  select t.* into v_t
    from public.service_book_transfers t
   where t.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
   for update;

  if not found then
    raise exception 'this handover link is not valid any more' using errcode = 'TT404';
  end if;
  if v_t.status = 'accepted' and v_t.to_user_id = v_buyer then
    return v_t.result;
  end if;
  perform public.service_book_transfer_admit(v_t);
  if v_t.new_vehicle_id is null then
    raise exception 'the handover has not been prepared' using errcode = 'TT409';
  end if;

  -- The seller's bike, locked: the sold check of a session insert and of every
  -- write to the book takes `for key share` on it, so each waits for this
  -- transaction and then reads the bike sold. The book's
  -- attachment lock holds a reserve off; the live entries are locked so an edit
  -- cannot slip a revision in under the copy.
  select v.* into v_vehicle
    from public.service_books b
    join public.vehicles v on v.id = b.vehicle_id
   where b.id = v_t.book_id
   for update of v;
  if v_vehicle.sold_at is not null then
    raise exception 'this bike was handed over already' using errcode = 'TT410';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('reserve_service_attachment:' || v_t.book_id::text, 0));
  select b.* into v_book from public.service_books b where b.id = v_t.book_id for update;
  perform 1 from public.service_entries e where e.book_id = v_book.id and e.deleted_at is null for update;

  if exists (
    select 1 from public.sessions s
     where s.vehicle_id = v_vehicle.id
       and not (v_t.session_id_map ? s.id::text)
  ) or exists (
    select 1 from public.service_attachments a
      join public.service_entries e on e.id = a.entry_id
     where a.book_id = v_book.id
       and a.status = 'ready'
       and e.deleted_at is null
       and not (v_t.attachment_id_map ? a.id::text)
  ) then
    raise exception 'the bike changed since the handover was prepared' using errcode = 'TT409';
  end if;

  if exists (
    select 1
      from public.service_attachments a
      join public.service_entries e on e.id = a.entry_id
      cross join lateral (select (v_t.attachment_id_map ->> a.id::text)::uuid as id) n
     where a.book_id = v_book.id
       and a.status = 'ready'
       and e.deleted_at is null
       and (
         not exists (
           select 1 from storage.objects o
            where o.bucket_id = 'service-book'
              and o.name = public.service_attachment_object_path(v_t.new_book_id, n.id, a.mime, false)
              and (o.metadata ->> 'size')::bigint = a.bytes
         )
         or (a.thumb_path is not null and not exists (
           select 1 from storage.objects o
            where o.bucket_id = 'service-book'
              and o.name = public.service_attachment_object_path(v_t.new_book_id, n.id, a.mime, true)
         ))
       )
  ) then
    raise exception 'a receipt has not been copied yet' using errcode = 'TT409';
  end if;

  select jsonb_object_agg(s.id, v_t.session_id_map -> s.id::text) into v_session_map
    from public.sessions s
   where s.vehicle_id = v_vehicle.id;
  v_session_map := coalesce(v_session_map, '{}'::jsonb);

  if exists (
    select 1
      from public.sessions s
      cross join lateral (
        select public.service_book_transfer_photo_destination(
                 public.service_book_transfer_photo_source(s.photo_url, 'session-photos', v_t.from_user_id),
                 v_buyer,
                 (v_session_map ->> s.id::text)::uuid) as path
      ) d
     where s.vehicle_id = v_vehicle.id
       and d.path is not null
       and (
         right(coalesce(v_photos -> 'sessions' ->> (v_session_map ->> s.id::text), ''), length(d.path) + 41)
           is distinct from '/storage/v1/object/public/session-photos/' || d.path
         or not exists (select 1 from storage.objects o where o.bucket_id = 'session-photos' and o.name = d.path)
       )
  ) then
    raise exception 'a session photo has not been copied yet' using errcode = 'TT409';
  end if;

  v_vehicle_photo := public.service_book_transfer_photo_destination(
    public.service_book_transfer_photo_source(v_vehicle.photo_url, 'vehicle-photos', v_t.from_user_id),
    v_buyer,
    v_t.new_vehicle_id);
  if v_vehicle_photo is not null and (
    right(coalesce(v_photos ->> 'vehicle', ''), length(v_vehicle_photo) + 41)
      is distinct from '/storage/v1/object/public/vehicle-photos/' || v_vehicle_photo
    or not exists (select 1 from storage.objects o where o.bucket_id = 'vehicle-photos' and o.name = v_vehicle_photo)
  ) then
    raise exception 'the bike photo has not been copied yet' using errcode = 'TT409';
  end if;

  -- The buyer's bike and book.
  insert into public.vehicles (id, user_id, nickname, type, year, make, model, photo_url)
  values (v_t.new_vehicle_id, v_buyer, v_vehicle.nickname, v_vehicle.type, v_vehicle.year, v_vehicle.make, v_vehicle.model,
          case when v_vehicle_photo is null then null else v_photos ->> 'vehicle' end);

  insert into public.service_books (
    id, vehicle_id, tracks_hours, tracks_distance, distance_unit, default_session_minutes,
    default_session_distance, transferred_from_book_id, transferred_at, transferred_removed_entry_count,
    owner_time_zone
  )
  values (
    v_t.new_book_id, v_t.new_vehicle_id, v_book.tracks_hours, v_book.tracks_distance, v_book.distance_unit,
    v_book.default_session_minutes, v_book.default_session_distance, v_book.id, now(),
    v_book.transferred_removed_entry_count
      + (select count(*) from public.service_entries e where e.book_id = v_book.id and e.deleted_at is not null),
    coalesce(v_book.owner_time_zone, v_t.seller_time_zone)
  );

  -- The layout and the items, each through a map from the seller's id to a new one.
  select coalesce(jsonb_object_agg(f.id, gen_random_uuid()), '{}'::jsonb) into v_field_map
    from public.service_book_fields f where f.book_id = v_book.id;
  insert into public.service_book_fields (id, book_id, builtin_key, label, field_type, options, enabled, required, sort_order, created_at, updated_at)
  select (v_field_map ->> f.id::text)::uuid, v_t.new_book_id, f.builtin_key, f.label, f.field_type, f.options,
         f.enabled, f.required, f.sort_order, f.created_at, f.updated_at
    from public.service_book_fields f where f.book_id = v_book.id;

  select coalesce(jsonb_object_agg(i.id, gen_random_uuid()), '{}'::jsonb) into v_item_map
    from public.service_items i where i.book_id = v_book.id;
  insert into public.service_items (id, book_id, name, interval_hours, interval_distance, interval_days, source, sort_order, archived_at, created_at, updated_at)
  select (v_item_map ->> i.id::text)::uuid, v_t.new_book_id, i.name, i.interval_hours, i.interval_distance, i.interval_days,
         i.source, i.sort_order, i.archived_at, i.created_at, i.updated_at
    from public.service_items i where i.book_id = v_book.id;

  -- Every live entry, carrying its provenance, at the seller's revision plus
  -- one: the triggers write that revision as `transferred` and the entry's
  -- reading on the seller's `logged_at`.
  select coalesce(jsonb_object_agg(e.id, gen_random_uuid()), '{}'::jsonb) into v_entry_map
    from public.service_entries e where e.book_id = v_book.id and e.deleted_at is null;
  insert into public.service_entries (
    id, book_id, service_date, reading_hours, reading_distance, performed_by, shop_name, cost_cents,
    currency, notes, custom_fields, origin, logged_at, logged_by, revision, copied_from_entry_id, created_at
  )
  select (v_entry_map ->> e.id::text)::uuid, v_t.new_book_id, e.service_date, e.reading_hours, e.reading_distance,
         e.performed_by, e.shop_name, e.cost_cents, e.currency, e.notes,
         (select coalesce(jsonb_object_agg(coalesce(v_field_map ->> c.key, c.key), c.value), '{}'::jsonb)
            from jsonb_each(e.custom_fields) c),
         e.origin, e.logged_at, e.logged_by, e.revision + 1, e.id, e.created_at
    from public.service_entries e
   where v_entry_map ? e.id::text
   order by e.created_at, e.id;
  get diagnostics v_entries = row_count;

  select coalesce(jsonb_object_agg(i.id, gen_random_uuid()), '{}'::jsonb) into v_entry_item_map
    from public.service_entry_items i where v_entry_map ? i.entry_id::text;
  insert into public.service_entry_items (id, entry_id, item_id, label, created_at)
  select (v_entry_item_map ->> i.id::text)::uuid, (v_entry_map ->> i.entry_id::text)::uuid,
         (v_item_map ->> i.item_id::text)::uuid, i.label, i.created_at
    from public.service_entry_items i where v_entry_map ? i.entry_id::text;

  insert into public.service_entry_parts (entry_id, entry_item_id, brand, part_number, quantity, unit_cost_cents, created_at)
  select (v_entry_map ->> p.entry_id::text)::uuid, (v_entry_item_map ->> p.entry_item_id::text)::uuid,
         p.brand, p.part_number, p.quantity, p.unit_cost_cents, p.created_at
    from public.service_entry_parts p where v_entry_map ? p.entry_id::text;

  -- The seller's history under it, verbatim: their snapshots name their own
  -- ids, as a record of what was.
  insert into public.service_entry_revisions (entry_id, revision, kind, snapshot, changed_at, changed_by, transaction_id)
  select (v_entry_map ->> r.entry_id::text)::uuid, r.revision, r.kind, r.snapshot, r.changed_at, r.changed_by, r.transaction_id
    from public.service_entry_revisions r where v_entry_map ? r.entry_id::text;

  -- Rider and handover readings; an entry's own reading came over with it.
  select coalesce(jsonb_object_agg(r.id, gen_random_uuid()), '{}'::jsonb) into v_reading_map
    from public.vehicle_readings r where r.book_id = v_book.id and r.source in ('rider', 'transfer');
  insert into public.vehicle_readings (id, book_id, reading_date, read_at, hours, distance, source, supersedes_id, created_at, updated_at)
  select (v_reading_map ->> r.id::text)::uuid, v_t.new_book_id, r.reading_date, r.read_at, r.hours, r.distance, r.source,
         (v_reading_map ->> r.supersedes_id::text)::uuid, r.created_at, r.updated_at
    from public.vehicle_readings r where v_reading_map ? r.id::text;

  if (select count(*) from public.vehicle_readings r where r.book_id = v_t.new_book_id and r.source = 'entry')
     <> (select count(*) from public.vehicle_readings r
           join public.service_entries e on e.id = r.entry_id
          where r.book_id = v_book.id and r.source = 'entry' and e.deleted_at is null) then
    raise exception 'the copied entries did not bring their readings' using errcode = 'P0001';
  end if;

  -- Every session on the bike and what hangs off it. A track the seller made
  -- is theirs and private, so a copied session keeps only the name of one;
  -- a seeded circuit and its layout are kept.
  insert into public.sessions (
    id, user_id, vehicle_id, track_id, track_name, layout_id, layout_name, date, start_time, session_number,
    conditions, tires, suspension, alignment, enabled_modules, extra_modules, notes, photo_url,
    copied_from_session_id, original_user_id, created_at, updated_at
  )
  select (v_session_map ->> s.id::text)::uuid, v_buyer, v_t.new_vehicle_id,
         case when t.is_seeded then s.track_id end, s.track_name,
         case when t.is_seeded then s.layout_id end, s.layout_name,
         s.date, s.start_time, s.session_number, s.conditions, s.tires, s.suspension, s.alignment,
         s.enabled_modules, s.extra_modules, s.notes,
         case
           when public.service_book_transfer_photo_source(s.photo_url, 'session-photos', v_t.from_user_id) is null then null
           else v_photos -> 'sessions' ->> (v_session_map ->> s.id::text)
         end,
         s.id, coalesce(s.original_user_id, s.user_id), s.created_at, s.updated_at
    from public.sessions s
    left join public.tracks t on t.id = s.track_id
   where s.vehicle_id = v_vehicle.id;
  get diagnostics v_sessions = row_count;

  insert into public.session_laps (user_id, session_id, lap_number, lap_time_ms, included, source, created_at, updated_at)
  select v_buyer, (v_session_map ->> l.session_id::text)::uuid, l.lap_number, l.lap_time_ms, l.included, l.source, l.created_at, l.updated_at
    from public.session_laps l where v_session_map ? l.session_id::text;

  insert into public.session_environment (
    user_id, session_id, ambient_temperature_c, track_temperature_c, humidity_percent,
    weather_condition, surface_condition, source, created_at, updated_at
  )
  select v_buyer, (v_session_map ->> x.session_id::text)::uuid, x.ambient_temperature_c, x.track_temperature_c,
         x.humidity_percent, x.weather_condition, x.surface_condition, x.source, x.created_at, x.updated_at
    from public.session_environment x where v_session_map ? x.session_id::text;

  insert into public.telemetry_summaries (user_id, session_id, vehicle_id, source, summary, metrics, created_at, updated_at)
  select v_buyer, (v_session_map ->> x.session_id::text)::uuid, v_t.new_vehicle_id, x.source, x.summary, x.metrics,
         x.created_at, x.updated_at
    from public.telemetry_summaries x where v_session_map ? x.session_id::text;

  -- The outcome a rider logged is theirs; the Race Engineer recommendation it
  -- rated was advice to the seller and stays with them.
  insert into public.session_feedback (
    user_id, session_id, vehicle_id, track_id, recommendation_id, outcome, rider_confidence, symptoms,
    notes, lap_time_delta_ms, reference_session_id, recommendation_helpfulness, created_at, updated_at
  )
  select v_buyer, (v_session_map ->> x.session_id::text)::uuid, v_t.new_vehicle_id,
         case when t.is_seeded then x.track_id end, null, x.outcome, x.rider_confidence, x.symptoms,
         x.notes, x.lap_time_delta_ms, (v_session_map ->> x.reference_session_id::text)::uuid, null,
         x.created_at, x.updated_at
    from public.session_feedback x
    left join public.tracks t on t.id = x.track_id
   where v_session_map ? x.session_id::text;

  insert into public.session_changes (
    user_id, session_id, vehicle_id, reference_kind, reference_session_id, reference_label,
    reference_date, changes, created_at, updated_at
  )
  select v_buyer, (v_session_map ->> x.session_id::text)::uuid, v_t.new_vehicle_id, x.reference_kind,
         (v_session_map ->> x.reference_session_id::text)::uuid, x.reference_label, x.reference_date,
         x.changes, x.created_at, x.updated_at
    from public.session_changes x where v_session_map ? x.session_id::text;

  -- The rider's word on the book: session weights and due overrides.
  insert into public.session_usage_weights (book_id, session_id, weight, minutes_override, distance_override, note, created_at, updated_at)
  select v_t.new_book_id, (v_session_map ->> w.session_id::text)::uuid, w.weight, w.minutes_override,
         w.distance_override, w.note, w.created_at, w.updated_at
    from public.session_usage_weights w
   where w.book_id = v_book.id and v_session_map ? w.session_id::text;

  insert into public.service_due_overrides (
    book_id, item_id, kind, until_date, until_hours, until_distance, anchor_hours, anchor_distance, note, created_at
  )
  select v_t.new_book_id, (v_item_map ->> o.item_id::text)::uuid, o.kind, o.until_date, o.until_hours,
         o.until_distance, o.anchor_hours, o.anchor_distance, o.note, o.created_at
    from public.service_due_overrides o where o.book_id = v_book.id;

  -- The receipts, as uploaded (TQ6), at the paths prepare named.
  insert into public.service_attachments (
    id, book_id, entry_id, kind, object_path, thumb_path, mime, bytes, status, uploaded_at, created_by,
    created_at, copied_from_attachment_id
  )
  select n.id, v_t.new_book_id, (v_entry_map ->> a.entry_id::text)::uuid, a.kind,
         public.service_attachment_object_path(v_t.new_book_id, n.id, a.mime, false),
         public.service_attachment_object_path(v_t.new_book_id, n.id, a.mime, true),
         a.mime, a.bytes, 'ready', a.uploaded_at, a.created_by, a.created_at, a.id
    from public.service_attachments a
    cross join lateral (select (v_t.attachment_id_map ->> a.id::text)::uuid as id) n
   where a.book_id = v_book.id
     and a.status = 'ready'
     and v_entry_map ? a.entry_id::text;
  get diagnostics v_attachments = row_count;

  -- The reading at handover closes the seller's copy and opens the buyer's,
  -- dated the day in the book's zone.
  if v_t.handover_hours is not null or v_t.handover_distance is not null then
    v_zone := coalesce(v_book.owner_time_zone, v_t.seller_time_zone, 'UTC');
    insert into public.vehicle_readings (book_id, reading_date, hours, distance, source)
    values (v_book.id, (now() at time zone v_zone)::date, v_t.handover_hours, v_t.handover_distance, 'transfer'),
           (v_t.new_book_id, (now() at time zone v_zone)::date, v_t.handover_hours, v_t.handover_distance, 'transfer');
  end if;

  update public.service_books b
     set owner_time_zone = v_t.seller_time_zone
   where b.id = v_book.id
     and b.owner_time_zone is null
     and v_t.seller_time_zone is not null;

  update public.vehicles v set sold_at = now() where v.id = v_vehicle.id;

  v_result := jsonb_build_object(
    'vehicle_id', v_t.new_vehicle_id,
    'book_id', v_t.new_book_id,
    'entries', v_entries,
    'sessions', v_sessions,
    'attachments', v_attachments
  );

  update public.service_book_transfers t
     set status = 'accepted',
         to_user_id = v_buyer,
         accepted_at = now(),
         result = v_result
   where t.id = v_t.id;

  return v_result;
end;
$$;

revoke all on function public.accept_service_book_transfer(text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.accept_service_book_transfer(text, jsonb) to authenticated;
commit;
```

**3. Verify.**

```sql
-- hosted-service-book-transfer-verify
select
  (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.service_book_transfers')) as rls_on,
  has_table_privilege('anon', 'public.service_book_transfers', 'select')
    or has_any_column_privilege('authenticated', 'public.service_book_transfers', 'insert, update')
    or has_table_privilege('authenticated', 'public.service_book_transfers', 'delete')
    or has_any_column_privilege('service_role', 'public.service_book_transfers', 'insert, update')
    or has_table_privilege('service_role', 'public.service_book_transfers', 'delete')
    or has_column_privilege('authenticated', 'public.service_book_transfers', 'token_hash', 'select') as transfers_open,
  (select count(*)
     from (values
       ('service_book_writable', 'e464ce67ddc0ac14328c945ea98231e9'),
       ('service_entry_writable', 'db2fe0cb20479777f10ff86e3b813983'),
       ('service_entries_pin', 'bf026fe0e674aa3b26e57e8400f0405d'),
       ('record_service_entry_revision', '15a7ab3838d9d4e1ea53ccf226213cf7'),
       ('vehicles_pin_sold_at', 'bfe6637963bebf35067addade3df0d1a'),
       ('sessions_pin_transfer_origin', 'ded283e1ae283972ab8083602ecccc33'),
       ('sessions_refuse_sold_vehicle', '2867f3235e6307c64060e4b0acc02e06'),
       ('create_session_with_laps', 'f0381d69193d09359802464d0d1f7444'),
       ('save_service_entry', 'c15fd7d406e3dd73ed479ef21d7c83e4'),
       ('service_attachment_object_path', '1b6cdf0b07b2af74f6c0f5405529442d'),
       ('reserve_service_attachment', '52a88f0325d65d966e5c3b9b9729869b'),
       ('confirm_service_attachment', 'fa38d6b1c35fb73180e79e293aa05b19'),
       ('service_book_transfer_photo_source', '1fe88504fa3336fe448ad08cb35a4dbd'),
       ('service_book_transfer_photo_destination', '9f496ec1d4e5470cd8d2be097fa2501b'),
       ('service_book_transfer_admit', '9ae3accdef2c0555c52eea74b544e49e'),
       ('create_service_book_transfer', 'e7a2babae6af034e1725bfb8bdd678e3'),
       ('cancel_service_book_transfer', '4cc8b4ccfbdf5cd01b7300155cd18b6a'),
       ('describe_service_book_transfer', '94acf7c4f500262b3eec070472d58788'),
       ('prepare_service_book_transfer_accept', '7689daf89e959c7f88d94e3615ddff3e'),
       ('accept_service_book_transfer', '7208dc0d69391aaba374d790b5155ba7')
     ) as e(name, body)
     join pg_proc p on p.proname = e.name and p.pronamespace = 'public'::regnamespace and md5(p.prosrc) = e.body) as bodies_match,
  (select count(*) from pg_trigger t
    where t.tgfoid in (to_regprocedure('public.vehicles_pin_sold_at()'),
                       to_regprocedure('public.sessions_pin_transfer_origin()'),
                       to_regprocedure('public.sessions_refuse_sold_vehicle()'))
      and t.tgenabled = 'O') as triggers_on,
  (select count(*) from pg_policies p
    where p.schemaname = 'public'
      and p.policyname in (
         'service_books: insert own',
         'service_books: update own',
         'service_book_fields: insert own',
         'service_book_fields: update own',
         'service_items: insert own',
         'service_items: update own',
         'service_entries: insert own',
         'service_entries: update own',
         'service_entry_items: insert own',
         'service_entry_items: update own',
         'service_entry_items: delete own',
         'service_entry_parts: insert own',
         'service_entry_parts: update own',
         'service_entry_parts: delete own',
         'vehicle_readings: insert own',
         'session_usage_weights: insert own',
         'session_usage_weights: update own',
         'session_usage_weights: delete own',
         'service_due_overrides: insert own',
         'service_due_overrides: update own'
      )
      and coalesce(p.qual, '') || coalesce(p.with_check, '') ~ '(service_book_writable|service_entry_writable|sold_at IS NULL)') as policies_guarded,
  has_function_privilege('authenticated', 'public.create_service_book_transfer(uuid,text,text,numeric,numeric,text)', 'execute')
    and has_function_privilege('authenticated', 'public.cancel_service_book_transfer(uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.prepare_service_book_transfer_accept(text)', 'execute')
    and has_function_privilege('authenticated', 'public.accept_service_book_transfer(text,jsonb)', 'execute') as riders_can_hand_over,
  has_function_privilege('service_role', 'public.describe_service_book_transfer(text,uuid,text)', 'execute') as page_can_describe,
  has_function_privilege('anon', 'public.accept_service_book_transfer(text,jsonb)', 'execute')
    or has_function_privilege('service_role', 'public.accept_service_book_transfer(text,jsonb)', 'execute')
    or has_function_privilege('service_role', 'public.prepare_service_book_transfer_accept(text)', 'execute')
    or has_function_privilege('service_role', 'public.create_service_book_transfer(uuid,text,text,numeric,numeric,text)', 'execute')
    or has_function_privilege('service_role', 'public.cancel_service_book_transfer(uuid)', 'execute')
    or has_function_privilege('authenticated', 'public.describe_service_book_transfer(text,uuid,text)', 'execute')
    or has_function_privilege('anon', 'public.describe_service_book_transfer(text,uuid,text)', 'execute') as others_can_call;
```

Expect `true`, `false`, `20`, `3`, `20`, `true`, `true`, `false`.
`bodies_match` below 20 means a body on hosted is not byte for byte the
migration's: run that `create or replace function` again rather than editing in
place. `transfers_open` or `others_can_call` `true` is the legacy `grant all`
default or the hosted default execute for `service_role` surviving: re-run that
object's `revoke`. Row 36 of `scripts/sql/audit-migrations-against-database.sql`
then reads `present`, and rows 25, 26, 31, 33 and 34 still do: they accept this
block's replacement bodies.

**4. Rollback.** Only together with a rollback of the release that expects it,
whose counts read the columns this drops. It discards every handover link, and
it does not undo a handover already accepted: the buyer's copy stays theirs as
ordinary rows, which then count toward their free caps, and the seller's sold
bike becomes writable again. It restores the six function bodies the earlier
blocks pasted and the twenty policies' earlier expressions, then drops what
this block made.

```sql
-- hosted-service-book-transfer-rollback
begin;
drop function if exists public.accept_service_book_transfer(text, jsonb);
drop function if exists public.prepare_service_book_transfer_accept(text);
drop function if exists public.describe_service_book_transfer(text, uuid, text);
drop function if exists public.cancel_service_book_transfer(uuid);
drop function if exists public.create_service_book_transfer(uuid, text, text, numeric, numeric, text);
drop function if exists public.service_book_transfer_admit(public.service_book_transfers);
drop table if exists public.service_book_transfers;
drop function if exists public.service_book_transfer_photo_destination(text, uuid, uuid);
drop function if exists public.service_book_transfer_photo_source(text, text, uuid);
create or replace function public.service_entries_pin()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if current_user in ('anon', 'authenticated', 'service_role') then
      new.logged_at := now();
      new.logged_by := coalesce(auth.uid(), new.logged_by);
      new.copied_from_entry_id := null;
      if new.deleted_at is not null then
        new.deleted_at := now();
      end if;
    end if;
    new.revision := 1;
    return new;
  end if;

  new.book_id := old.book_id;
  new.logged_at := old.logged_at;
  new.logged_by := old.logged_by;
  new.origin := old.origin;
  new.copied_from_entry_id := old.copied_from_entry_id;
  new.created_at := old.created_at;
  if old.deleted_at is not null and new.deleted_at is not null then
    new.deleted_at := old.deleted_at;
  elsif old.deleted_at is null and new.deleted_at is not null then
    new.deleted_at := now();
  end if;

  if exists (
    select 1
      from public.service_entry_revisions r
     where r.entry_id = old.id
       and r.transaction_id = txid_current()
  ) or public.service_entry_snapshot(to_jsonb(new)) = (
    select r.snapshot
      from public.service_entry_revisions r
     where r.entry_id = old.id
     order by r.revision desc
     limit 1
  ) then
    new.revision := old.revision;
  else
    new.revision := old.revision + 1;
  end if;

  return new;
end;
$$;
create or replace function public.record_service_entry_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_was_deleted boolean;
  v_snapshot jsonb;
begin
  if tg_op = 'INSERT' then
    v_kind := 'created';
  else
    select r.snapshot ->> 'deleted_at' is not null
      into v_was_deleted
      from public.service_entry_revisions r
     where r.entry_id = new.id
       and r.transaction_id <> txid_current()
     order by r.revision desc
     limit 1;

    if not v_was_deleted and new.deleted_at is not null then
      v_kind := 'deleted';
    elsif v_was_deleted and new.deleted_at is null then
      v_kind := 'restored';
    else
      v_kind := 'edited';
    end if;
  end if;

  v_snapshot := public.service_entry_snapshot(to_jsonb(new));

  update public.service_entry_revisions r
     set snapshot = v_snapshot,
         kind = case when r.kind = 'created' then r.kind else v_kind end
   where r.entry_id = new.id
     and r.transaction_id = txid_current();

  if not found and (tg_op = 'INSERT' or new.revision <> old.revision) then
    insert into public.service_entry_revisions (entry_id, revision, kind, snapshot, changed_by, transaction_id)
    values (new.id, new.revision, v_kind, v_snapshot, auth.uid(), txid_current());
  end if;

  return null;
end;
$$;
create or replace function public.create_session_with_laps(
  p_session_id uuid,
  p_session jsonb,
  p_laps jsonb,
  p_environment jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_session public.sessions;
  v_unlimited boolean;
begin
  if auth.uid() is null then
    raise exception 'create_session_with_laps needs a signed-in rider' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('create_session_with_laps:' || auth.uid()::text, 0));

  select s.* into v_session
    from public.sessions s
   where s.id = p_session_id
     and s.user_id = auth.uid();

  if found then
    return jsonb_build_object('replayed', true, 'session', to_jsonb(v_session));
  end if;

  if exists (
    select 1
      from public.deleted_sessions d
     where d.user_id = auth.uid()
       and d.session_id = p_session_id
  ) then
    return jsonb_build_object('replayed', true, 'deleted', true, 'session', null);
  end if;

  select p.tier = 'pro'
         or (p.beta_access_expires_at > now()
             and (p.beta_access_started_at is null or p.beta_access_started_at <= now()))
    into v_unlimited
    from public.profiles p
   where p.id = auth.uid();

  if not coalesce(v_unlimited, false)
     and (select count(*) from public.sessions s where s.user_id = auth.uid()) >= 10 then
    raise exception 'the free plan holds 10 sessions' using errcode = 'TT402';
  end if;

  if not exists (
    select 1
      from public.vehicles v
     where v.id = (p_session ->> 'vehicle_id')::uuid
       and v.user_id = auth.uid()
  ) then
    raise exception 'the vehicle this session names is not one of this rider''s'
      using errcode = 'TT404';
  end if;

  begin
    insert into public.sessions (
      id, user_id, vehicle_id, track_id, track_name, layout_id, layout_name,
      date, start_time, session_number, conditions, tires, suspension,
      alignment, enabled_modules, extra_modules, notes
    )
    select
      p_session_id, auth.uid(), r.vehicle_id, r.track_id, r.track_name, r.layout_id, r.layout_name,
      r.date, r.start_time, r.session_number, r.conditions, r.tires, r.suspension,
      r.alignment, coalesce(r.enabled_modules, '{}'::jsonb), r.extra_modules, r.notes
    from jsonb_populate_record(null::public.sessions, p_session) r
    returning * into v_session;
  exception when unique_violation then
    select s.* into v_session
      from public.sessions s
     where s.id = p_session_id
       and s.user_id = auth.uid();

    if found then
      return jsonb_build_object('replayed', true, 'session', to_jsonb(v_session));
    end if;

    raise;
  end;

  perform public.replace_session_laps(auth.uid(), p_session_id, p_laps, '[]'::jsonb);

  if p_environment is not null then
    insert into public.session_environment (
      user_id, session_id, ambient_temperature_c, track_temperature_c,
      humidity_percent, weather_condition, surface_condition, source
    )
    select
      auth.uid(), p_session_id, r.ambient_temperature_c, r.track_temperature_c,
      r.humidity_percent, r.weather_condition, r.surface_condition, coalesce(r.source, 'manual')
    from jsonb_populate_record(null::public.session_environment, p_environment) r;
  end if;

  return jsonb_build_object('replayed', false, 'session', to_jsonb(v_session));
end;
$$;
create or replace function public.save_service_entry(
  p_book_id uuid,
  p_entry_id uuid,
  p_entry jsonb,
  p_items jsonb,
  p_parts jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_items jsonb;
  v_parts jsonb;
begin
  if auth.uid() is null then
    raise exception 'save_service_entry needs a signed-in rider' using errcode = '42501';
  end if;

  if not public.service_book_owned(p_book_id) then
    raise exception 'this service book is not one of this rider''s' using errcode = 'TT404';
  end if;

  if jsonb_typeof(p_entry) is distinct from 'object' then
    raise exception 'p_entry must be an object' using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'an entry has to name at least one item that was done' using errcode = '22023';
  end if;
  if p_parts is not null and jsonb_typeof(p_parts) is distinct from 'array' then
    raise exception 'p_parts must be an array or null' using errcode = '22023';
  end if;

  if p_entry_id is null then
    insert into public.service_entries (
      book_id, service_date, reading_hours, reading_distance, performed_by,
      shop_name, cost_cents, currency, notes, custom_fields
    )
    values (
      p_book_id,
      (p_entry ->> 'service_date')::date,
      (p_entry ->> 'reading_hours')::numeric,
      (p_entry ->> 'reading_distance')::numeric,
      p_entry ->> 'performed_by',
      p_entry ->> 'shop_name',
      (p_entry ->> 'cost_cents')::integer,
      coalesce(p_entry ->> 'currency', 'USD'),
      p_entry ->> 'notes',
      coalesce(p_entry -> 'custom_fields', '{}'::jsonb)
    )
    returning id into v_id;
  else
    update public.service_entries e
       set service_date = (p_entry ->> 'service_date')::date,
           reading_hours = (p_entry ->> 'reading_hours')::numeric,
           reading_distance = (p_entry ->> 'reading_distance')::numeric,
           performed_by = p_entry ->> 'performed_by',
           shop_name = p_entry ->> 'shop_name',
           cost_cents = (p_entry ->> 'cost_cents')::integer,
           currency = coalesce(p_entry ->> 'currency', e.currency),
           notes = p_entry ->> 'notes',
           custom_fields = coalesce(p_entry -> 'custom_fields', '{}'::jsonb)
     where e.id = p_entry_id
       and e.book_id = p_book_id
       and e.deleted_at is null
    returning e.id into v_id;

    if v_id is null then
      raise exception 'entry not found in this service book' using errcode = 'TT404';
    end if;
  end if;

  -- The items the save wants: a book item by its current name, which only an
  -- item new to the entry is stored with, and a typed item by its label.
  select coalesce(jsonb_agg(distinct jsonb_build_object('item_id', x.item_id, 'label', x.label)), '[]'::jsonb)
    into v_items
    from (
      select (e ->> 'item_id')::uuid as item_id,
             case
               when e ->> 'item_id' is null then nullif(btrim(e ->> 'label'), '')
               else (select i.name from public.service_items i where i.id = (e ->> 'item_id')::uuid and i.book_id = p_book_id)
             end as label
        from jsonb_array_elements(p_items) e
    ) x;

  if exists (select 1 from jsonb_array_elements(v_items) w where w ->> 'label' is null) then
    raise exception 'an item has to be one of this book''s items or a typed label' using errcode = 'TT404';
  end if;

  delete from public.service_entry_items i
   where i.entry_id = v_id
     and not exists (
       select 1 from jsonb_array_elements(v_items) w
        where (w ->> 'item_id')::uuid is not distinct from i.item_id
          and (i.item_id is not null or w ->> 'label' = i.label)
     );

  insert into public.service_entry_items (entry_id, item_id, label)
  select v_id, (w ->> 'item_id')::uuid, w ->> 'label'
    from jsonb_array_elements(v_items) w
   where not exists (
     select 1 from public.service_entry_items i
      where i.entry_id = v_id
        and i.item_id is not distinct from (w ->> 'item_id')::uuid
        and (i.item_id is not null or i.label = w ->> 'label')
   );

  select coalesce(jsonb_agg(jsonb_build_object(
           'brand', x.brand, 'part_number', x.part_number, 'quantity', x.quantity,
           'unit_cost_cents', x.unit_cost_cents, 'n', x.n
         )), '[]'::jsonb)
    into v_parts
    from (
      select y.*,
             row_number() over (partition by y.brand, y.part_number, y.quantity, y.unit_cost_cents) as n
        from (
          select nullif(btrim(e ->> 'brand'), '') as brand,
                 nullif(btrim(e ->> 'part_number'), '') as part_number,
                 (e ->> 'quantity')::numeric as quantity,
                 (e ->> 'unit_cost_cents')::integer as unit_cost_cents
            from jsonb_array_elements(coalesce(p_parts, '[]'::jsonb)) e
        ) y
    ) x;

  delete from public.service_entry_parts p
   using (
     select s.id,
            row_number() over (partition by s.brand, s.part_number, s.quantity, s.unit_cost_cents order by s.id) as n
       from public.service_entry_parts s
      where s.entry_id = v_id
   ) s
   where p.id = s.id
     and not exists (
       select 1 from jsonb_array_elements(v_parts) w
        where (w ->> 'brand') is not distinct from p.brand
          and (w ->> 'part_number') is not distinct from p.part_number
          and (w ->> 'quantity')::numeric is not distinct from p.quantity
          and (w ->> 'unit_cost_cents')::integer is not distinct from p.unit_cost_cents
          and (w ->> 'n')::bigint = s.n
     );

  insert into public.service_entry_parts (entry_id, brand, part_number, quantity, unit_cost_cents)
  select v_id, w ->> 'brand', w ->> 'part_number', (w ->> 'quantity')::numeric, (w ->> 'unit_cost_cents')::integer
    from jsonb_array_elements(v_parts) w
   where (w ->> 'n')::bigint > (
     select count(*) from public.service_entry_parts p
      where p.entry_id = v_id
        and p.brand is not distinct from (w ->> 'brand')
        and p.part_number is not distinct from (w ->> 'part_number')
        and p.quantity is not distinct from (w ->> 'quantity')::numeric
        and p.unit_cost_cents is not distinct from (w ->> 'unit_cost_cents')::integer
   );

  return v_id;
end;
$$;
create or replace function public.reserve_service_attachment(
  p_book_id uuid,
  p_entry_id uuid,
  p_kind text,
  p_mime text,
  p_bytes integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowance record;
  v_id uuid := gen_random_uuid();
  v_object_path text;
  v_thumb_path text;
begin
  if auth.uid() is null then
    raise exception 'reserve_service_attachment needs a signed-in rider' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('reserve_service_attachment:' || p_book_id::text, 0));

  if not public.service_book_owned(p_book_id) then
    raise exception 'this service book is not one of this rider''s' using errcode = 'TT404';
  end if;
  if not exists (
    select 1
      from public.service_entries e
     where e.id = p_entry_id
       and e.book_id = p_book_id
       and e.deleted_at is null
  ) then
    raise exception 'entry not found in this service book' using errcode = 'TT404';
  end if;

  if p_kind is null or p_kind not in ('receipt', 'invoice', 'photo') then
    raise exception 'an entry attachment is a receipt, an invoice or a photo' using errcode = '22023';
  end if;
  if p_mime is null or p_mime not in ('image/jpeg', 'application/pdf') then
    raise exception 'an attachment is a JPEG image or a PDF' using errcode = '22023';
  end if;
  if p_bytes is null or p_bytes <= 0 then
    raise exception 'an attachment has a size' using errcode = '22023';
  end if;

  select * into v_allowance from public.service_attachment_allowance();

  if p_bytes > v_allowance.max_bytes then
    raise exception 'one attachment may be at most % bytes', v_allowance.max_bytes using errcode = 'TT413';
  end if;

  if v_allowance.max_count is not null and (
    select count(*)
      from public.service_attachments a
     where a.book_id = p_book_id
       and (a.status = 'ready' or a.created_at > now() - interval '1 day')
  ) >= v_allowance.max_count then
    raise exception 'the free plan holds % attachments per bike', v_allowance.max_count using errcode = 'TT402';
  end if;

  if p_mime = 'image/jpeg' then
    v_object_path := p_book_id::text || '/' || v_id::text || '.jpg';
    v_thumb_path := p_book_id::text || '/' || v_id::text || '.thumb.jpg';
  else
    v_object_path := p_book_id::text || '/' || v_id::text || '.pdf';
  end if;

  insert into public.service_attachments (id, book_id, entry_id, kind, object_path, thumb_path, mime, bytes, created_by)
  values (v_id, p_book_id, p_entry_id, p_kind, v_object_path, v_thumb_path, p_mime, p_bytes, auth.uid());

  return jsonb_build_object('id', v_id, 'object_path', v_object_path, 'thumb_path', v_thumb_path);
end;
$$;
create or replace function public.confirm_service_attachment(p_attachment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.service_attachments;
  v_size bigint;
  v_mime text;
  v_thumb_size bigint;
  v_thumb_mime text;
  v_max_bytes integer;
begin
  if auth.uid() is null then
    raise exception 'confirm_service_attachment needs a signed-in rider' using errcode = '42501';
  end if;

  select a.* into v_row
    from public.service_attachments a
   where a.id = p_attachment_id
     and public.service_book_owned(a.book_id)
   for update;

  if not found then
    raise exception 'attachment not found' using errcode = 'TT404';
  end if;
  if v_row.status = 'ready' then
    return to_jsonb(v_row);
  end if;
  if v_row.created_at <= now() - interval '1 day' then
    raise exception 'the reservation has expired' using errcode = 'TT404';
  end if;

  select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
    into v_size, v_mime
    from storage.objects o
   where o.bucket_id = 'service-book'
     and o.name = v_row.object_path;

  if v_size is null then
    raise exception 'the upload has not arrived' using errcode = 'TT404';
  end if;
  if v_row.thumb_path is not null then
    select (o.metadata ->> 'size')::bigint, o.metadata ->> 'mimetype'
      into v_thumb_size, v_thumb_mime
      from storage.objects o
     where o.bucket_id = 'service-book'
       and o.name = v_row.thumb_path;

    if v_thumb_size is null then
      raise exception 'the thumbnail has not arrived' using errcode = 'TT404';
    end if;
  end if;
  if v_mime is distinct from v_row.mime then
    raise exception 'the upload is not the type that was reserved' using errcode = '22023';
  end if;
  if v_row.thumb_path is not null and (v_thumb_mime is distinct from 'image/jpeg' or v_thumb_size > 1048576) then
    raise exception 'the thumbnail is not a JPEG of at most 1 MB' using errcode = '22023';
  end if;

  select a.max_bytes into v_max_bytes from public.service_attachment_allowance() a;
  if v_size > v_max_bytes then
    raise exception 'one attachment may be at most % bytes', v_max_bytes using errcode = 'TT413';
  end if;

  update public.service_attachments a
     set status = 'ready',
         uploaded_at = now(),
         bytes = v_size
   where a.id = v_row.id
  returning a.* into v_row;

  return to_jsonb(v_row);
end;
$$;
drop function if exists public.service_attachment_object_path(uuid, uuid, text, boolean);
alter policy "service_books: insert own"
  on public.service_books
  with check (exists (select 1 from public.vehicles v where v.id = service_books.vehicle_id and v.user_id = auth.uid()));
alter policy "service_books: update own"
  on public.service_books
  using (exists (select 1 from public.vehicles v where v.id = service_books.vehicle_id and v.user_id = auth.uid()))
  with check (exists (select 1 from public.vehicles v where v.id = service_books.vehicle_id and v.user_id = auth.uid()));
alter policy "service_book_fields: insert own"
  on public.service_book_fields
  with check (public.service_book_owned(book_id));
alter policy "service_book_fields: update own"
  on public.service_book_fields
  using (public.service_book_owned(book_id))
  with check (public.service_book_owned(book_id));
alter policy "service_items: insert own"
  on public.service_items
  with check (public.service_book_owned(book_id));
alter policy "service_items: update own"
  on public.service_items
  using (public.service_book_owned(book_id))
  with check (public.service_book_owned(book_id));
alter policy "service_entries: insert own"
  on public.service_entries
  with check (public.service_book_owned(book_id));
alter policy "service_entries: update own"
  on public.service_entries
  using (public.service_book_owned(book_id))
  with check (public.service_book_owned(book_id));
alter policy "service_entry_items: insert own"
  on public.service_entry_items
  with check (
    public.service_entry_owned(entry_id)
    and (service_entry_items.item_id is null or exists (
      select 1
        from public.service_items i
        join public.service_entries e on e.book_id = i.book_id
       where i.id = service_entry_items.item_id
         and e.id = service_entry_items.entry_id
    ))
  );
alter policy "service_entry_items: update own"
  on public.service_entry_items
  using (public.service_entry_owned(entry_id))
  with check (
    public.service_entry_owned(entry_id)
    and (service_entry_items.item_id is null or exists (
      select 1
        from public.service_items i
        join public.service_entries e on e.book_id = i.book_id
       where i.id = service_entry_items.item_id
         and e.id = service_entry_items.entry_id
    ))
  );
alter policy "service_entry_items: delete own"
  on public.service_entry_items
  using (public.service_entry_owned(entry_id));
alter policy "service_entry_parts: insert own"
  on public.service_entry_parts
  with check (
    public.service_entry_owned(entry_id)
    and (service_entry_parts.entry_item_id is null or exists (
      select 1
        from public.service_entry_items i
       where i.id = service_entry_parts.entry_item_id
         and i.entry_id = service_entry_parts.entry_id
    ))
  );
alter policy "service_entry_parts: update own"
  on public.service_entry_parts
  using (public.service_entry_owned(entry_id))
  with check (
    public.service_entry_owned(entry_id)
    and (service_entry_parts.entry_item_id is null or exists (
      select 1
        from public.service_entry_items i
       where i.id = service_entry_parts.entry_item_id
         and i.entry_id = service_entry_parts.entry_id
    ))
  );
alter policy "service_entry_parts: delete own"
  on public.service_entry_parts
  using (public.service_entry_owned(entry_id));
alter policy "vehicle_readings: insert own"
  on public.vehicle_readings
  with check (
    public.service_book_owned(book_id)
    and (vehicle_readings.supersedes_id is null or exists (
      select 1
        from public.vehicle_readings r
       where r.id = vehicle_readings.supersedes_id
         and r.book_id = vehicle_readings.book_id
         and r.source = 'rider'
    ))
  );
alter policy "session_usage_weights: insert own"
  on public.session_usage_weights
  with check (
    public.service_book_owned(book_id)
    and exists (
      select 1
        from public.sessions s
        join public.service_books b on b.vehicle_id = s.vehicle_id
       where s.id = session_usage_weights.session_id
         and b.id = session_usage_weights.book_id
         and s.user_id = auth.uid()
    )
  );
alter policy "session_usage_weights: update own"
  on public.session_usage_weights
  using (public.service_book_owned(book_id));
alter policy "session_usage_weights: delete own"
  on public.session_usage_weights
  using (public.service_book_owned(book_id));
alter policy "service_due_overrides: insert own"
  on public.service_due_overrides
  with check (
    public.service_book_owned(book_id)
    and exists (
      select 1
        from public.service_items i
       where i.id = service_due_overrides.item_id
         and i.book_id = service_due_overrides.book_id
    )
  );
alter policy "service_due_overrides: update own"
  on public.service_due_overrides
  using (public.service_book_owned(book_id));
drop function if exists public.service_entry_writable(uuid);
drop function if exists public.service_book_writable(uuid);
drop trigger if exists sessions_refuse_sold_vehicle on public.sessions;
drop function if exists public.sessions_refuse_sold_vehicle();
drop trigger if exists sessions_pin_transfer_origin on public.sessions;
drop function if exists public.sessions_pin_transfer_origin();
drop trigger if exists vehicles_pin_sold_at on public.vehicles;
drop function if exists public.vehicles_pin_sold_at();
alter table public.service_attachments drop column if exists copied_from_attachment_id;
alter table public.sessions drop column if exists original_user_id;
alter table public.sessions drop column if exists copied_from_session_id;
alter table public.service_books drop column if exists transferred_removed_entry_count;
alter table public.vehicles drop column if exists sold_at;
commit;
```

### Hold records to their vehicle's owner, by hand

`20261224000700` makes the database hold a rider's record and the vehicle it
names to the same owner. Eight tables carry both a `user_id` and a `vehicle_id`;
each one's foreign key to `vehicles` becomes one on `(vehicle_id, user_id)`,
backed by a unique index on `vehicles (id, user_id)`. Deleting a vehicle still
cascades to its records. No row is changed or deleted. The app needs no matching
release, so it can be applied before or after the merge. It briefly locks the
nine tables, so pick a quiet moment.

**1. Precheck (read-only).** Records whose vehicle has a different owner:

```sql
-- hosted-vehicle-owner-mismatches
select r.record_table, r.record_id, r.record_owner, r.vehicle_id, v.user_id as vehicle_owner
from (
  select 'sessions' as record_table, id as record_id, user_id as record_owner, vehicle_id from public.sessions
  union all
  select 'vehicle_baselines', id, user_id, vehicle_id from public.vehicle_baselines
  union all
  select 'session_changes', id, user_id, vehicle_id from public.session_changes
  union all
  select 'session_feedback', id, user_id, vehicle_id from public.session_feedback
  union all
  select 'ai_recommendations', id, user_id, vehicle_id from public.ai_recommendations
  union all
  select 'race_engineer_memory', id, user_id, vehicle_id from public.race_engineer_memory
  union all
  select 'telemetry_summaries', id, user_id, vehicle_id from public.telemetry_summaries
  union all
  select 'product_events', id, user_id, vehicle_id from public.product_events
) r
join public.vehicles v on v.id = r.vehicle_id
where v.user_id is distinct from r.record_owner
order by r.record_table, r.record_id;
```

Expect no rows. The migration stops, changing nothing, while there are any. Do
not delete or reassign them to get past it: each row is a rider's record, so
decide what it should be first.

Then the keys as they are now:

```sql
-- hosted-vehicle-owner-keys
select k.conrelid::regclass as record_table, k.conname as key_name, pg_get_constraintdef(k.oid) as definition
from pg_constraint k
where k.contype = 'f' and k.confrelid = 'public.vehicles'::regclass
order by k.conrelid::regclass::text;
```

Expect nine rows, each `FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON
DELETE CASCADE`: the eight tables and `service_books`. The key names may differ.
Any other delete rule, or two keys on one table, also stops the migration.

**2. Apply.** Running it again does nothing.

```sql
-- hosted-vehicle-owner: mirror of supabase/migrations/20261224000700_child_records_share_vehicle_owner.sql
begin;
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
commit;
```

**3. Verify.** Run the second precheck query again. Expect nine rows: the eight
tables each with one `..._vehicle_owner_fkey`, `FOREIGN KEY (vehicle_id, user_id)
REFERENCES vehicles(id, user_id) ON DELETE CASCADE`, and `service_books`
unchanged, since its owner is its vehicle's owner. Row 37 of
`scripts/sql/audit-migrations-against-database.sql` then reads `present`.

**4. Rollback.** Puts the single-column keys back. No row is touched.

```sql
-- hosted-vehicle-owner-rollback
begin;
alter table public.sessions drop constraint sessions_vehicle_owner_fkey;
alter table public.sessions add constraint sessions_vehicle_id_fkey
  foreign key (vehicle_id) references public.vehicles (id) on delete cascade;
alter table public.vehicle_baselines drop constraint vehicle_baselines_vehicle_owner_fkey;
alter table public.vehicle_baselines add constraint vehicle_baselines_vehicle_id_fkey
  foreign key (vehicle_id) references public.vehicles (id) on delete cascade;
alter table public.session_changes drop constraint session_changes_vehicle_owner_fkey;
alter table public.session_changes add constraint session_changes_vehicle_id_fkey
  foreign key (vehicle_id) references public.vehicles (id) on delete cascade;
alter table public.session_feedback drop constraint session_feedback_vehicle_owner_fkey;
alter table public.session_feedback add constraint session_feedback_vehicle_id_fkey
  foreign key (vehicle_id) references public.vehicles (id) on delete cascade;
alter table public.ai_recommendations drop constraint ai_recommendations_vehicle_owner_fkey;
alter table public.ai_recommendations add constraint ai_recommendations_vehicle_id_fkey
  foreign key (vehicle_id) references public.vehicles (id) on delete cascade;
alter table public.race_engineer_memory drop constraint race_engineer_memory_vehicle_owner_fkey;
alter table public.race_engineer_memory add constraint race_engineer_memory_vehicle_id_fkey
  foreign key (vehicle_id) references public.vehicles (id) on delete cascade;
alter table public.telemetry_summaries drop constraint telemetry_summaries_vehicle_owner_fkey;
alter table public.telemetry_summaries add constraint telemetry_summaries_vehicle_id_fkey
  foreign key (vehicle_id) references public.vehicles (id) on delete cascade;
alter table public.product_events drop constraint product_events_vehicle_owner_fkey;
alter table public.product_events add constraint product_events_vehicle_id_fkey
  foreign key (vehicle_id) references public.vehicles (id) on delete cascade;
drop index public.vehicles_id_user_id_key;
commit;
```

## Invite a Rider

```bash
npm run beta:invite -- create rider@example.com
```

The command prints the plaintext code once. Send it only to the matching email
owner. Optional flags set invite validity and cohort:

```bash
npm run beta:invite -- create rider@example.com --days 7 --cohort motorcycle-founding
```

Every accepted rider receives all Pro capabilities for 90 days from redemption,
without a Stripe subscription.

## Weekly Founder Review

```bash
npm run beta:report
```

Review the quantitative report alongside rider interviews. At minimum, inspect:

- accepted riders who log sessions on two distinct track dates;
- comparison views followed by saved outcomes;
- AI recommendations linked to later outcomes;
- comparison and AI usefulness scores;
- the percentage who would be very disappointed if the product disappeared;
- capture duration and safety or trust concerns from interviews.

## Decision Gate

Run the formal review when twelve riders have accepted and eight have logged two
distinct track dates, or after 90 days—whichever comes first.

- Continue and deepen motorcycle workflows when repeat use, usefulness, and trust
  clear the gate.
- Narrow the loop when riders log but do not compare or record outcomes.
- Rework guidance when comparisons are useful but AI scores or trust are weak.
- Test car positioning only after the motorcycle loop demonstrates repeat value.
