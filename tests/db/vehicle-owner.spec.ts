import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { createTestAdminClient } from '@/tests/e2e/helpers/supabase';
import { createThrowawayRider, deleteThrowawayRider, type ThrowawayRider } from '@/tests/e2e/helpers/throwaway-rider';
import { runAsPostgres } from '@/tests/db/helpers/auth-database';
import { createVehicle, signIn, type Client } from '@/tests/db/helpers/rider';

/**
 * A record and the vehicle it names have the same owner (20261224000700).
 *
 * The foreign key holds that, so it is checked for a signed-in rider and for
 * the service role, which no policy covers. The catalog check is what catches a
 * later table that carries both columns and references the vehicle alone. The
 * migration and the runbook's hosted blocks are run in one transaction that is
 * always rolled back.
 *
 * Part of `npm run test:db`, which CI runs on every pull request against a
 * local stack built from supabase/migrations - see playwright.db.config.ts.
 */

const FOREIGN_KEY_VIOLATION = '23503';

function sessionRow(userId: string, vehicleId: string) {
  const tire = { brand: 'Pirelli', compound: 'SC1', pressure: '31' };
  const end = { preload: '6', compression: '12', rebound: '10', direction: 'out' as const };
  return {
    user_id: userId,
    vehicle_id: vehicleId,
    date: '2026-12-01',
    conditions: 'sunny' as const,
    tires: { front: tire, rear: tire, condition: 'used' as const },
    suspension: { front: end, rear: end },
  };
}

function baselineRow(userId: string, vehicleId: string) {
  return { user_id: userId, vehicle_id: vehicleId, source_date: '2026-12-01', source_conditions: 'sunny' as const };
}

const OWNED_TABLES = [
  'ai_recommendations', 'product_events', 'race_engineer_memory', 'session_changes',
  'session_feedback', 'sessions', 'telemetry_summaries', 'vehicle_baselines',
];

const migration = readFileSync(
  path.join(process.cwd(), 'supabase/migrations/20261224000700_child_records_share_vehicle_owner.sql'),
  'utf8',
);

/** A block of the runbook, without its own begin and commit so it can join the test's transaction. */
function runbookBlock(marker: string): string {
  const runbook = readFileSync(path.join(process.cwd(), 'docs/beta-runbook.md'), 'utf8');
  const start = runbook.indexOf(`${marker}\n`);
  if (start === -1) throw new Error(`docs/beta-runbook.md has no block opening with ${marker}`);
  const end = runbook.indexOf('\n```', start);
  if (end === -1) throw new Error(`the block opening with ${marker} never closes`);
  return runbook.slice(start, end).replace(/^(begin|commit);$/gm, '');
}

/** Runs the steps in one psql transaction that is always rolled back, and returns each step's output lines. */
function runRolledBack(steps: Record<string, string>): Record<string, string[]> {
  const script = Object.entries(steps).map(([name, sql]) => `\\echo step:${name}\n${sql}\n`).join('');
  const result = runAsPostgres(`\\set QUIET on\n${script}rollback;\n`);
  expect(result.ok, result.stderr).toBe(true);
  const output: Record<string, string[]> = {};
  let current: string[] = [];
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('step:')) output[line.slice('step:'.length)] = current = [];
    else if (line) current.push(line);
  }
  return output;
}

/** Runs the migration where it is expected to stop, and prints the SQLSTATE and message it stopped with. */
const REFUSED_MIGRATION = `
savepoint before_migration;
\\set ON_ERROR_STOP off
${migration}
\\echo :SQLSTATE
\\echo :LAST_ERROR_MESSAGE
\\set ON_ERROR_STOP on
rollback to savepoint before_migration;
`;

test.describe('a record and its vehicle have the same owner', () => {
  let admin: Client;
  const riders: ThrowawayRider[] = [];

  async function newRider(label: string) {
    const rider = await createThrowawayRider(`vehicle-owner-${label}`);
    riders.push(rider);
    const client = await signIn(rider);
    return { id: rider.id, client, vehicle: await createVehicle(client, rider.id) };
  }

  test.beforeAll(() => {
    admin = createTestAdminClient() as Client;
  });

  test.afterEach(async () => {
    for (const rider of riders.splice(0)) await deleteThrowawayRider(rider);
  });

  test('a baseline is saved on, and moved between, only its owner\'s vehicles', async () => {
    const one = await newRider('one');
    const two = await newRider('two');

    for (const client of [one.client, admin]) {
      const refused = await client.from('vehicle_baselines').insert(baselineRow(one.id, two.vehicle));
      expect(refused.error?.code).toBe(FOREIGN_KEY_VIOLATION);
    }

    const saved = await one.client.from('vehicle_baselines').insert(baselineRow(one.id, one.vehicle)).select('id').single();
    expect(saved.error, saved.error?.message).toBeNull();
    const moved = await one.client.from('vehicle_baselines').update({ vehicle_id: two.vehicle }).eq('id', saved.data!.id);
    expect(moved.error?.code).toBe(FOREIGN_KEY_VIOLATION);

    const second = await createVehicle(one.client, one.id);
    const own = await one.client.from('vehicle_baselines').update({ vehicle_id: second }).eq('id', saved.data!.id).select('vehicle_id').single();
    expect(own.error, own.error?.message).toBeNull();
    expect(own.data!.vehicle_id).toBe(second);
  });

  test('a session is held to its vehicle\'s owner for the service role too', async () => {
    const one = await newRider('one');
    const two = await newRider('two');

    const refused = await admin.from('sessions').insert(sessionRow(one.id, two.vehicle));
    expect(refused.error?.code).toBe(FOREIGN_KEY_VIOLATION);

    const saved = await one.client.from('sessions').insert(sessionRow(one.id, one.vehicle)).select('id').single();
    expect(saved.error, saved.error?.message).toBeNull();
    const moved = await admin.from('sessions').update({ vehicle_id: two.vehicle }).eq('id', saved.data!.id);
    expect(moved.error?.code).toBe(FOREIGN_KEY_VIOLATION);
  });

  test('deleting a vehicle still removes its own records and no others', async () => {
    const one = await newRider('one');
    const two = await newRider('two');
    for (const rider of [one, two]) {
      const session = await rider.client.from('sessions').insert(sessionRow(rider.id, rider.vehicle));
      expect(session.error, session.error?.message).toBeNull();
      const baseline = await rider.client.from('vehicle_baselines').insert(baselineRow(rider.id, rider.vehicle));
      expect(baseline.error, baseline.error?.message).toBeNull();
    }

    const deleted = await one.client.from('vehicles').delete().eq('id', one.vehicle).select('id');
    expect(deleted.error, deleted.error?.message).toBeNull();
    expect(deleted.data).toHaveLength(1);

    for (const table of ['sessions', 'vehicle_baselines'] as const) {
      const left = await admin.from(table).select('user_id').in('user_id', [one.id, two.id]);
      expect(left.error, left.error?.message).toBeNull();
      expect(left.data).toEqual([{ user_id: two.id }]);
    }
  });

  test('every table with a rider and a vehicle references the vehicle by both', () => {
    const result = runAsPostgres(`
      select c.table_name
        from information_schema.columns c
        join information_schema.tables t
          on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
       where c.table_schema = 'public'
         and c.column_name in ('user_id', 'vehicle_id')
         and not exists (
           select 1 from pg_constraint k
            where k.conrelid = format('public.%I', c.table_name)::regclass
              and k.confrelid = 'public.vehicles'::regclass
              and k.contype = 'f'
              and k.convalidated
              and pg_get_constraintdef(k.oid) like 'FOREIGN KEY (vehicle_id, user_id) REFERENCES %vehicles(id, user_id)%'
         )
       group by c.table_name
      having count(*) = 2;
    `);
    expect(result.ok, result.stderr).toBe(true);
    expect(result.stdout).toBe('');
  });

  test('the migration and the runbook blocks hold every table to its vehicle\'s owner', async () => {
    const one = await newRider('one');
    const two = await newRider('two');
    const [baseline, session] = [randomUUID(), randomUUID()];
    const pair = `'${one.id}', '${two.vehicle}'`;
    const precheck = runbookBlock('-- hosted-vehicle-owner-mismatches');
    const keys = runbookBlock('-- hosted-vehicle-owner-keys');

    const output = runRolledBack({
      rollback: runbookBlock('-- hosted-vehicle-owner-rollback'),
      rolledBackKeys: keys,
      records: `
        insert into public.vehicle_baselines (id, user_id, vehicle_id, source_date, source_conditions) values
          (gen_random_uuid(), '${one.id}', '${one.vehicle}', '2026-12-01', 'sunny'),
          ('${baseline}', ${pair}, '2026-12-01', 'sunny');`,
      oneMismatch: precheck,
      oneRefusal: REFUSED_MIGRATION,
      moreRecords: `
        insert into public.vehicle_baselines (user_id, vehicle_id, source_date, source_conditions)
          values ('${two.id}', '${one.vehicle}', '2026-12-01', 'sunny');
        insert into public.sessions (id, user_id, vehicle_id, date, conditions, tires, suspension)
          values ('${session}', ${pair}, '2026-12-01', 'sunny', '{}', '{}');
        insert into public.session_changes (user_id, vehicle_id, session_id, reference_kind, reference_label)
          values (${pair}, '${session}', 'previous', 'Previous');
        insert into public.session_feedback (user_id, vehicle_id, session_id, outcome) values (${pair}, '${session}', 'same');
        insert into public.ai_recommendations (user_id, vehicle_id, request_id, summary) values (${pair}, 'request', 'Summary');
        insert into public.race_engineer_memory (user_id, vehicle_id) values (${pair});
        insert into public.telemetry_summaries (user_id, vehicle_id, session_id) values (${pair}, '${session}');
        insert into public.product_events (user_id, vehicle_id, event_id, event_name)
          values (${pair}, gen_random_uuid(), 'vehicle_created');`,
      everyMismatch: precheck,
      everyRefusal: REFUSED_MIGRATION,
      cleared: OWNED_TABLES.map(
        (table) => `delete from public.${table} c using public.vehicles v where v.id = c.vehicle_id and v.user_id <> c.user_id;`,
      ).join('\n'),
      extraKeyRefusal: `
        savepoint before_extra_key;
        alter table public.sessions add constraint sessions_extra_vehicle_fkey
          foreign key (vehicle_id) references public.vehicles (id);
        ${REFUSED_MIGRATION}
        rollback to savepoint before_extra_key;`,
      sameNamedKey: `
        alter table public.sessions rename constraint sessions_vehicle_id_fkey to sessions_vehicle_owner_fkey;`,
      applied: migration,
      appliedKeys: keys,
      appliedAgain: migration,
      appliedAgainKeys: keys,
      extraKeyAfterRefusal: `
        alter table public.sessions add constraint sessions_extra_vehicle_fkey
          foreign key (vehicle_id) references public.vehicles (id);
        ${REFUSED_MIGRATION}`,
    });

    const serviceBooksKey = 'service_books|service_books_vehicle_id_fkey|FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE';
    const singleKeys = OWNED_TABLES.map(
      (table) => `${table}|${table}_vehicle_id_fkey|FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE`,
    );
    const ownerKeys = OWNED_TABLES.map(
      (table) => `${table}|${table}_vehicle_owner_fkey|FOREIGN KEY (vehicle_id, user_id) REFERENCES vehicles(id, user_id) ON DELETE CASCADE`,
    );
    expect(output.rolledBackKeys.sort()).toEqual([...singleKeys, serviceBooksKey].sort());

    expect(output.oneMismatch).toEqual([`vehicle_baselines|${baseline}|${one.id}|${two.vehicle}|${two.id}`]);
    expect(output.oneRefusal).toEqual([
      FOREIGN_KEY_VIOLATION,
      'records whose vehicle has a different owner: vehicle_baselines (1). Nothing was changed.',
    ]);

    expect(output.everyMismatch.map((row) => row.split('|')[0]).sort()).toEqual([...OWNED_TABLES, 'vehicle_baselines'].sort());
    expect(output.everyRefusal[0]).toBe(FOREIGN_KEY_VIOLATION);
    for (const table of OWNED_TABLES) {
      expect(output.everyRefusal[1]).toContain(`${table} (${table === 'vehicle_baselines' ? 2 : 1})`);
    }

    for (const refusal of [output.extraKeyRefusal, output.extraKeyAfterRefusal]) {
      expect(refusal[0]).toBe('P0001');
      expect(refusal[1]).toContain('public.sessions should have one foreign key to vehicles');
    }

    expect(output.appliedKeys.sort()).toEqual([...ownerKeys, serviceBooksKey].sort());
    expect(output.appliedAgainKeys.sort()).toEqual(output.appliedKeys);
  });
});
