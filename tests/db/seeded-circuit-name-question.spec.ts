import { test, expect } from '@playwright/test';
import { askBeforeSavingTrackName, findSeededCircuitByName } from '@/lib/track-lookup';
import { createTestAdminClient, expectRows } from '@/tests/e2e/helpers/supabase';
import { createThrowawayRider, deleteThrowawayRider, type ThrowawayRider } from '@/tests/e2e/helpers/throwaway-rider';
import { signIn, type Client } from '@/tests/db/helpers/rider';

/**
 * The question the Tracks page asks before it saves a custom track: is this name
 * one a seeded circuit already answers to?
 *
 * lib/track-lookup.test.ts scripts the rows. This asks the real ones, as a
 * signed-in rider with the anon key - the position `createTrack` and
 * `updateTrack` ask from - so what answers is the seed migration's names,
 * locations and aliases, the `like` patterns as PostgREST passes them, the
 * alias-to-track embed, and RLS deciding which rows a rider can see at all.
 *
 * Part of `npm run test:db`, which CI runs on every pull request against a
 * local stack built from supabase/migrations - see playwright.db.config.ts.
 */

test.describe('a custom track under a seeded circuit\'s name', () => {
  let rider: ThrowawayRider | null = null;
  let other: ThrowawayRider | null = null;
  let client: Client;

  test.beforeAll(async () => {
    rider = await createThrowawayRider('circuit-name');
    other = await createThrowawayRider('circuit-name-other');
    client = await signIn(rider);
  });

  test.afterAll(async () => {
    await deleteThrowawayRider(rider);
    await deleteThrowawayRider(other);
  });

  async function seededTrack(name: string) {
    const rows = expectRows(
      await createTestAdminClient().from('tracks').select('id, name, location').eq('is_seeded', true).eq('name', name),
      `reading the seeded ${name}`,
    );
    expect(rows, `${name} is seeded exactly once`).toHaveLength(1);
    return rows[0];
  }

  test('finds the seeded circuit and its location however the name is spelled', async () => {
    const roadAmerica = await seededTrack('Road America');
    expect(roadAmerica.location).toBe('Plymouth, Wisconsin');

    for (const typed of ['Road America', 'road america', '  ROAD   america  ']) {
      await expect(findSeededCircuitByName(client, rider!.id, typed), typed).resolves.toEqual({
        status: 'found',
        circuit: { id: roadAmerica.id, name: 'Road America', location: 'Plymouth, Wisconsin' },
      });
    }
  });

  test('finds it by an alias and answers with the circuit\'s own name', async () => {
    const cota = await seededTrack('Circuit of the Americas');
    const ranch = await seededTrack('MotorSport Ranch');

    await expect(findSeededCircuitByName(client, rider!.id, 'cota')).resolves.toEqual({
      status: 'found',
      circuit: { id: cota.id, name: 'Circuit of the Americas', location: cota.location },
    });
    await expect(findSeededCircuitByName(client, rider!.id, 'motorsport ranch cresson')).resolves.toEqual({
      status: 'found',
      circuit: { id: ranch.id, name: 'MotorSport Ranch', location: ranch.location },
    });
  });

  test('answers every seeded circuit by its name and by each of its aliases', async () => {
    test.setTimeout(180_000);
    const admin = createTestAdminClient();
    const tracks = expectRows(await admin.from('tracks').select('id, name').eq('is_seeded', true), 'reading seeded tracks');
    const aliases = expectRows(await admin.from('track_aliases').select('alias, track_id'), 'reading aliases');
    expect(tracks.length).toBeGreaterThan(0);
    expect(aliases.length).toBeGreaterThan(0);

    const wrong: string[] = [];
    for (const { name, id } of [...tracks, ...aliases.map((row) => ({ name: row.alias, id: row.track_id }))]) {
      const lookup = await findSeededCircuitByName(client, rider!.id, name);
      if (lookup.status !== 'found' || lookup.circuit.id !== id) wrong.push(`${name}: ${JSON.stringify(lookup)}`);
    }
    expect(wrong).toEqual([]);
  });

  test('finds nothing for a name no circuit has, or a circuit\'s name with more added', async () => {
    for (const typed of ['Angleton Kart Track', 'Road America Carousel', 'Road Amer']) {
      await expect(findSeededCircuitByName(client, rider!.id, typed), typed).resolves.toEqual({ status: 'absent' });
    }
  });

  test('has an answer for a name that is only part of many circuits', async () => {
    for (const typed of ['a', 'e', 'r']) {
      await expect(findSeededCircuitByName(client, rider!.id, typed), typed).resolves.toEqual({ status: 'absent' });
    }
  });

  test('is not answered by a custom track, the rider\'s own or another rider\'s', async () => {
    const admin = createTestAdminClient();
    const roadAmerica = await seededTrack('Road America');
    const mine = `Circuit Name Mine ${rider!.id}`;
    const theirs = `Circuit Name Theirs ${other!.id}`;
    const { error } = await admin.from('tracks').insert([
      { name: mine, is_seeded: false, created_by: rider!.id },
      { name: 'Road America', location: 'Somewhere else', is_seeded: false, created_by: rider!.id },
      { name: theirs, is_seeded: false, created_by: other!.id },
    ]);
    expect(error, error?.message).toBeNull();

    await expect(findSeededCircuitByName(client, rider!.id, mine)).resolves.toEqual({ status: 'absent' });
    await expect(findSeededCircuitByName(client, rider!.id, theirs)).resolves.toEqual({ status: 'absent' });
    // Their own track of that name is beside the seeded one, not in front of it.
    await expect(findSeededCircuitByName(client, rider!.id, 'Road America')).resolves.toMatchObject({
      status: 'found',
      circuit: { id: roadAmerica.id, location: 'Plymouth, Wisconsin' },
    });
  });

  test('asks about a new name and about a rename onto one, and not about a name the track keeps', async () => {
    const roadAmerica = await seededTrack('Road America');
    const question = { circuit: { id: roadAmerica.id, name: 'Road America', location: 'Plymouth, Wisconsin' } };

    await expect(askBeforeSavingTrackName(client, rider!.id, 'road america')).resolves.toMatchObject({ ok: false, question });
    await expect(askBeforeSavingTrackName(client, rider!.id, 'Road America', 'My Local Track')).resolves.toMatchObject({ ok: false, question });
    await expect(askBeforeSavingTrackName(client, rider!.id, 'ROAD AMERICA', 'Road America')).resolves.toBeNull();
    await expect(askBeforeSavingTrackName(client, rider!.id, 'My Other Track', 'My Local Track')).resolves.toBeNull();
  });
});
