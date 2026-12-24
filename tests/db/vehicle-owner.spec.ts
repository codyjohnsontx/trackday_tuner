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
 * later table that carries both columns and references the vehicle alone.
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
});
