import { describe, expect, it, vi } from 'vitest';
import { getFreePlanLimit } from '@/lib/plans';
import {
  CUSTOM_TRACK_LABEL,
  askBeforeSavingTrackName,
  describeTrackNameQuestion,
  findSeededCircuitByName,
  findTrackByName,
  findVisibleTrackByName,
  isAtCustomTrackCap,
  isAtCustomTrackCapInDatabase,
  isCustomTrack,
  resolveTrackInDirectory,
} from '@/lib/track-lookup';
import { TRACK_NAME_MATCH_LIMIT } from '@/lib/session-track';
import { createTrackNameQuery, likeExpression } from '@/tests/unit/helpers/track-name-query';

const USER_ID = 'user-1';
const CAP = getFreePlanLimit('tracks');

type Row = { id: string; name: string; is_seeded: boolean; location?: string | null };
type AliasRow = { alias: string; tracks: { id: string; name: string; location?: string | null; is_seeded?: boolean } };

const seeded = (id: string, name: string): Row => ({ id, name, is_seeded: true });
const own = (id: string, name: string): Row => ({ id, name, is_seeded: false });

/** A `track_aliases` read that applies the `ilike` it is handed, as the database does. */
function createAliasQuery(rows: AliasRow[]) {
  let matched = rows;
  const query: Record<string, unknown> = {};
  query.select = vi.fn(() => query);
  query.order = vi.fn(() => query);
  query.limit = vi.fn(() => query);
  query.ilike = vi.fn((_column: string, pattern: string) => {
    const expression = likeExpression(pattern);
    matched = matched.filter((row) => expression.test(row.alias));
    return query;
  });
  query.then = (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
    Promise.resolve({ data: matched, error: null }).then(onFulfilled, onRejected);
  return query;
}

function fakeClient(tracks: Row[], aliases: AliasRow[] = []) {
  const from = vi.fn((table: string) => (table === 'tracks' ? createTrackNameQuery(tracks) : createAliasQuery(aliases)));
  return { client: { from } as never, from };
}

function fakeCountClient(count: number | null) {
  const query: Record<string, unknown> = {};
  query.select = vi.fn(() => query);
  query.eq = vi.fn(() => query);
  query.then = (onFulfilled: (value: unknown) => unknown) => Promise.resolve({ count, error: null }).then(onFulfilled);
  const from = vi.fn(() => query);
  return { client: { from } as never, from, query };
}

describe('own track first', () => {
  it('prefers the rider\'s own track over a seeded one with the same name, in either order', () => {
    const roadAmerica = seeded('seeded-road-america', 'Road America');
    const mine = own('own-road-america', 'road  america');

    expect(findTrackByName('Road America', [roadAmerica, mine])?.id).toBe('own-road-america');
    expect(findTrackByName('Road America', [mine, roadAmerica])?.id).toBe('own-road-america');
    expect(findTrackByName('Road America', [roadAmerica])?.id).toBe('seeded-road-america');
    expect(findTrackByName('Road Atlanta', [roadAmerica, mine])).toBeNull();
  });

  it('keeps list order among tracks of the same standing', () => {
    expect(findTrackByName('Loop', [own('a', 'Loop'), own('b', 'loop')])?.id).toBe('a');
    expect(findTrackByName('Loop', [seeded('a', 'Loop'), seeded('b', 'loop')])?.id).toBe('a');
  });

  it('lets an own track found by the wider pattern beat a seeded one the exact pattern found', async () => {
    // The exact pattern matches only the seeded row; the rider's own row, stored
    // with doubled spacing, is reached only by the wildcard pass.
    const { client, from } = fakeClient([seeded('seeded', 'Road America'), own('mine', 'Road  America')]);

    await expect(findVisibleTrackByName(client, USER_ID, 'Road America')).resolves.toEqual({
      status: 'found',
      track: { id: 'mine', name: 'Road  America' },
    });
    expect(from).toHaveBeenCalledTimes(2);
  });

  it('stops at an own track the exact pattern found, since nothing later can outrank it', async () => {
    const { client, from } = fakeClient([own('mine', 'Road America'), seeded('seeded', 'Road  America')]);

    await expect(findVisibleTrackByName(client, USER_ID, 'Road  America')).resolves.toEqual({
      status: 'found',
      track: { id: 'mine', name: 'Road America' },
    });
    expect(from).toHaveBeenCalledTimes(1);
  });

  it('labels and counts only the rider\'s own tracks as custom', () => {
    expect(isCustomTrack(own('a', 'Loop'))).toBe(true);
    expect(isCustomTrack(seeded('b', 'Road America'))).toBe(false);
    expect(CUSTOM_TRACK_LABEL).toBe('Custom');
  });
});

describe('id, then name, then alias', () => {
  const barberSeeded = seeded('barber-motorsports-park', 'Barber Motorsports Park');
  const barberMine = own('my-barber', 'Barber');
  const aliases = { barber: 'barber-motorsports-park', vir: 'vir' };
  const vir = seeded('vir', 'Virginia International Raceway');
  const tracks = [barberSeeded, barberMine, vir];

  it('takes a listed id over whatever was typed', () => {
    for (const unlistedId of ['keep', 'ignore'] as const) {
      expect(resolveTrackInDirectory({ trackId: 'vir', typed: 'Barber', tracks, aliases, unlistedId })).toBe('vir');
    }
  });

  it('takes a name over an alias spelled the same', () => {
    expect(resolveTrackInDirectory({ trackId: null, typed: 'barber', tracks, aliases, unlistedId: 'ignore' })).toBe(
      'my-barber',
    );
  });

  it('falls back to an alias when no name matches', () => {
    expect(resolveTrackInDirectory({ trackId: null, typed: 'VIR', tracks, aliases, unlistedId: 'ignore' })).toBe('vir');
    expect(resolveTrackInDirectory({ trackId: null, typed: 'Road Atlanta', tracks, aliases, unlistedId: 'ignore' })).toBeNull();
  });

  it('keeps or ignores an id missing from the list, as the caller says', () => {
    expect(resolveTrackInDirectory({ trackId: 'deleted', typed: 'VIR', tracks, aliases, unlistedId: 'keep' })).toBe(
      'deleted',
    );
    expect(resolveTrackInDirectory({ trackId: 'deleted', typed: 'VIR', tracks, aliases, unlistedId: 'ignore' })).toBe(
      'vir',
    );
  });

  it('asks the database for an alias only once no name matched', async () => {
    const { client, from } = fakeClient(
      [own('my-barber', 'Barber')],
      [{ alias: 'Barber', tracks: { id: 'barber-motorsports-park', name: 'Barber Motorsports Park' } }],
    );

    await expect(findVisibleTrackByName(client, USER_ID, 'barber')).resolves.toEqual({
      status: 'found',
      track: { id: 'my-barber', name: 'Barber' },
    });
    expect(from).not.toHaveBeenCalledWith('track_aliases');

    const missing = fakeClient(
      [],
      [{ alias: 'VIR', tracks: { id: 'vir', name: 'Virginia International Raceway' } }],
    );
    await expect(findVisibleTrackByName(missing.client, USER_ID, 'vir')).resolves.toEqual({
      status: 'found',
      track: { id: 'vir', name: 'Virginia International Raceway' },
    });
    expect(missing.from).toHaveBeenCalledWith('track_aliases');
  });
});

describe('a custom track under a seeded circuit\'s name', () => {
  const roadAmerica: Row = { id: 'road-america', name: 'Road America', is_seeded: true, location: 'Plymouth, Wisconsin' };
  const cota: Row = { id: 'cota', name: 'Circuit of the Americas', is_seeded: true, location: 'Austin, Texas' };
  const cotaAlias: AliasRow = { alias: 'COTA', tracks: { ...cota } };

  it('finds the seeded circuit a name means, with its location, whatever the spelling', async () => {
    for (const typed of ['Road America', '  road   america ', 'ROAD AMERICA']) {
      const { client } = fakeClient([roadAmerica, cota]);
      await expect(findSeededCircuitByName(client, USER_ID, typed)).resolves.toEqual({
        status: 'found',
        circuit: { id: 'road-america', name: 'Road America', location: 'Plymouth, Wisconsin' },
      });
    }
  });

  it('finds it by one of its other names, and answers with the circuit\'s own name', async () => {
    const { client, from } = fakeClient([roadAmerica, cota], [cotaAlias]);

    await expect(findSeededCircuitByName(client, USER_ID, 'cota')).resolves.toEqual({
      status: 'found',
      circuit: { id: 'cota', name: 'Circuit of the Americas', location: 'Austin, Texas' },
    });
    expect(from).toHaveBeenCalledWith('track_aliases');
  });

  it('answers absent for a name no seeded circuit has, including one with a layout added', async () => {
    const { client } = fakeClient([roadAmerica, cota], [cotaAlias]);

    await expect(findSeededCircuitByName(client, USER_ID, 'Angleton Kart Track')).resolves.toEqual({ status: 'absent' });
    await expect(findSeededCircuitByName(client, USER_ID, 'Road America Carousel')).resolves.toEqual({ status: 'absent' });
    await expect(findSeededCircuitByName(client, USER_ID, 'Road Atlanta')).resolves.toEqual({ status: 'absent' });
  });

  it('looks at seeded circuits only, so a track of the rider\'s own with that name is not the answer', async () => {
    const mine = own('mine', 'Road America');

    await expect(findSeededCircuitByName(fakeClient([mine]).client, USER_ID, 'Road America')).resolves.toEqual({
      status: 'absent',
    });
    await expect(findSeededCircuitByName(fakeClient([mine, roadAmerica]).client, USER_ID, 'Road America')).resolves.toMatchObject({
      status: 'found',
      circuit: { id: 'road-america' },
    });
  });

  it('does not take an alias that hangs off anything but a seeded circuit', async () => {
    const { client } = fakeClient([], [{ alias: 'COTA', tracks: { id: 'not-seeded', name: 'Somebody\'s COTA', is_seeded: false } }]);

    await expect(findSeededCircuitByName(client, USER_ID, 'cota')).resolves.toEqual({ status: 'absent' });
  });

  it('cannot say when the read fails', async () => {
    const failing = {
      from: vi.fn(() => {
        const query: Record<string, unknown> = {};
        for (const method of ['select', 'eq', 'ilike', 'order', 'limit']) query[method] = vi.fn(() => query);
        query.then = (onFulfilled: (value: unknown) => unknown) =>
          Promise.resolve({ data: null, error: { message: 'connection reset' } }).then(onFulfilled);
        return query;
      }),
    } as never;
    await expect(findSeededCircuitByName(failing, USER_ID, 'Road America')).resolves.toMatchObject({
      status: 'unproven',
      log: '[tracks] seeded circuit lookup failed',
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refusal = await askBeforeSavingTrackName(failing, USER_ID, 'Road America');
    expect(refusal).toEqual({ ok: false, error: 'Could not check the track list, so nothing was saved. Try again.' });
    expect(errorSpy).toHaveBeenCalledWith('[tracks] seeded circuit lookup failed', expect.objectContaining({ error: 'connection reset' }));
    errorSpy.mockRestore();
  });

  it('asks before a new track or a rename takes a seeded circuit\'s name', async () => {
    const expected = {
      ok: false,
      error: 'Not saved yet: a circuit in the track list already has this name.',
      question: { circuit: { id: 'road-america', name: 'Road America', location: 'Plymouth, Wisconsin' } },
    };

    await expect(askBeforeSavingTrackName(fakeClient([roadAmerica]).client, USER_ID, 'road america')).resolves.toEqual(expected);
    await expect(
      askBeforeSavingTrackName(fakeClient([roadAmerica]).client, USER_ID, 'Road America', 'My Local Track'),
    ).resolves.toEqual(expected);
    await expect(askBeforeSavingTrackName(fakeClient([roadAmerica]).client, USER_ID, 'My Local Track')).resolves.toBeNull();
  });

  it('asks nothing of a rename that keeps the name the track already has', async () => {
    const { client, from } = fakeClient([roadAmerica]);

    await expect(askBeforeSavingTrackName(client, USER_ID, 'Road America', 'Road America')).resolves.toBeNull();
    await expect(askBeforeSavingTrackName(client, USER_ID, ' road  AMERICA ', 'Road America')).resolves.toBeNull();
    expect(from).not.toHaveBeenCalled();
  });

  it('finds a match that more partial matches than a session lookup reads come before', async () => {
    const many = Array.from({ length: TRACK_NAME_MATCH_LIMIT + 10 }, (_, index) => seeded(`s-${index}`, `Raceway A${index}`));
    // Stored with a doubled space, so only the wide pattern can reach it.
    const last: Row = { id: 'last', name: 'Way  A', is_seeded: true, location: null };

    await expect(findSeededCircuitByName(fakeClient([...many, last]).client, USER_ID, 'way a')).resolves.toEqual({
      status: 'found',
      circuit: { id: 'last', name: 'Way  A', location: null },
    });
  });

  it('asks nothing of a short name that is only part of many circuits, however many there are', async () => {
    for (const count of [TRACK_NAME_MATCH_LIMIT, 1500]) {
      const many = Array.from({ length: count }, (_, index) => seeded(`s-${index}`, `Raceway ${index}`));

      await expect(askBeforeSavingTrackName(fakeClient(many).client, USER_ID, 'a')).resolves.toBeNull();
      // A full list of names does not stand in the way of a circuit's other name.
      await expect(
        findSeededCircuitByName(fakeClient(many, [{ alias: 'A', tracks: { ...cota } }]).client, USER_ID, 'a'),
      ).resolves.toMatchObject({ status: 'found', circuit: { id: 'cota' } });
    }
  });

  it('words the question for a new track, naming the circuit and where it is', () => {
    const question = { circuit: { id: 'road-america', name: 'Road America', location: 'Plymouth, Wisconsin' } } as const;

    expect(describeTrackNameQuestion({ question, typed: 'road america', isRename: false })).toEqual({
      title: 'Road America is already in the track list',
      body: 'Road America (Plymouth, Wisconsin) is a circuit the app already has. Use it, or add yours if it is a different place.',
      primary: { label: 'Use Road America', href: '/tracks/road-america' },
      keepMine: 'Different place, add mine anyway',
    });
  });

  it('says which circuit a typed alias means, and leaves out a location it does not have', () => {
    const question = { circuit: { id: 'cota', name: 'Circuit of the Americas', location: null } } as const;
    const copy = describeTrackNameQuestion({ question, typed: ' COTA ', isRename: false });

    expect(copy.title).toBe('Circuit of the Americas is already in the track list');
    expect(copy.body).toBe(
      '"COTA" is another name for Circuit of the Americas, a circuit the app already has. Use it, or add yours if it is a different place.',
    );
    expect(copy.primary.label).toBe('Use Circuit of the Americas');
  });

  it('tells a rider renaming a track what happens to it either way', () => {
    const question = { circuit: { id: 'road-america', name: 'Road America', location: 'Plymouth, Wisconsin' } } as const;
    const copy = describeTrackNameQuestion({ question, typed: 'Road America', isRename: true });

    expect(copy.body).toContain('your track keeps the name it has now');
    expect(copy.body).toContain('Sessions already on your track stay on it either way.');
    expect(copy.keepMine).toBe('Different place, rename mine anyway');
  });
});

describe('custom-track cap', () => {
  const ownTracks = (count: number) => Array.from({ length: count }, (_, index) => own(`own-${index}`, `Own ${index}`));

  it('counts only own tracks in a visible list', () => {
    const seededMany = Array.from({ length: CAP + 2 }, (_, index) => seeded(`s-${index}`, `Seeded ${index}`));

    expect(isAtCustomTrackCap([...seededMany, ...ownTracks(CAP - 1)], false)).toBe(false);
    expect(isAtCustomTrackCap([...seededMany, ...ownTracks(CAP)], false)).toBe(true);
    expect(isAtCustomTrackCap(ownTracks(CAP + 5), true)).toBe(false);
  });

  it('counts the rider\'s own unseeded rows in the database', async () => {
    const atCap = fakeCountClient(CAP);
    await expect(isAtCustomTrackCapInDatabase(atCap.client, USER_ID, false)).resolves.toBe(true);
    expect(atCap.query.eq).toHaveBeenCalledWith('created_by', USER_ID);
    expect(atCap.query.eq).toHaveBeenCalledWith('is_seeded', false);

    await expect(isAtCustomTrackCapInDatabase(fakeCountClient(CAP - 1).client, USER_ID, false)).resolves.toBe(false);
  });

  it('reads a count it could not get as below the cap', async () => {
    await expect(isAtCustomTrackCapInDatabase(fakeCountClient(null).client, USER_ID, false)).resolves.toBe(false);
  });

  it('never counts for a pro rider', async () => {
    const pro = fakeCountClient(CAP + 10);
    await expect(isAtCustomTrackCapInDatabase(pro.client, USER_ID, true)).resolves.toBe(false);
    expect(pro.from).not.toHaveBeenCalled();
  });
});
