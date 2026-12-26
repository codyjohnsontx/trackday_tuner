import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));

vi.mock('@/lib/auth', () => ({
  getRealUser: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(),
}));

vi.mock('@/lib/actions/vehicles', () => ({
  getUserProfile: vi.fn(),
}));

vi.mock('@/lib/monitoring/report-error', () => ({
  reportError: vi.fn(),
}));

import { revalidatePath } from 'next/cache';
import { getRealUser } from '@/lib/auth';
import { getUserProfile } from '@/lib/actions/vehicles';
import { createClient } from '@/lib/supabase/server';
import { reportError } from '@/lib/monitoring/report-error';
import { createTrackNameQuery, likeExpression } from '@/tests/unit/helpers/track-name-query';
import {
  createTrack,
  deleteTrack,
  getTrack,
  getTrackDirectory,
  getTracks,
  updateTrack,
} from '@/lib/actions/tracks';

type QueryResponse = {
  base?: { data?: unknown; error?: { message: string } | null; count?: number | null };
  single?: { data?: unknown; error?: { message: string } | null };
};

function createQuery(response: QueryResponse = {}) {
  const base = response.base ?? { data: null, error: null, count: null };
  const single = response.single ?? { data: null, error: null };
  const query: Record<string, unknown> = {};

  query.eq = vi.fn(() => query);
  query.or = vi.fn(() => query);
  query.insert = vi.fn(() => query);
  query.update = vi.fn(() => query);
  query.delete = vi.fn(() => query);
  query.select = vi.fn(() => query);
  query.order = vi.fn(() => query);
  // The seeded-circuit check a save runs first: with no rows queued it finds nothing.
  query.ilike = vi.fn(() => query);
  query.limit = vi.fn(() => query);
  query.single = vi.fn(async () => single);
  query.then = (onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
    Promise.resolve(base).then(onFulfilled, onRejected);

  return query;
}

describe('tracks actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns auth error while logged out', async () => {
    vi.mocked(getRealUser).mockResolvedValue(null);

    const result = await createTrack({ name: 'Road Atlanta' });

    expect(result).toEqual({ ok: false, error: 'Not authenticated.' });
  });

  it('validates required track name', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);

    const result = await createTrack({ name: '   ' });

    expect(result).toEqual({ ok: false, error: 'Track name is required.' });
    expect(createClient).not.toHaveBeenCalled();
  });

  it('creates custom track and revalidates dependent pages', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);
    vi.mocked(getUserProfile).mockResolvedValue({ id: 'user-1', tier: 'pro' } as never);

    const insertQuery = createQuery({
      single: {
        data: {
          id: 'track-1',
          name: 'Road Atlanta',
          location: 'Braselton, GA',
          created_by: 'user-1',
          is_seeded: false,
        },
        error: null,
      },
    });
    const from = vi.fn().mockReturnValue(insertQuery);
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await createTrack({
      name: '  Road Atlanta  ',
      location: '  Braselton, GA  ',
    });

    expect(result.ok).toBe(true);
    expect(insertQuery.insert).toHaveBeenCalledWith({
      name: 'Road Atlanta',
      location: 'Braselton, GA',
      is_seeded: false,
      created_by: 'user-1',
    });
    expect(revalidatePath).toHaveBeenCalledWith('/tracks');
    expect(revalidatePath).toHaveBeenCalledWith('/sessions/new');
  });

  it('returns only seeded and owned tracks for the authenticated user', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);

    const listQuery = createQuery({
      base: {
        data: [
          { id: 'seeded-1', name: 'Road America', is_seeded: true, created_by: null, location: null, created_at: '2026-03-01T00:00:00Z' },
          { id: 'custom-1', name: 'My Track', is_seeded: false, created_by: 'user-1', location: null, created_at: '2026-03-02T00:00:00Z' },
        ],
        error: null,
      },
    });
    const from = vi.fn().mockReturnValue(listQuery);
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await getTracks();

    expect(result).toHaveLength(2);
    expect(listQuery.or).toHaveBeenCalledWith('is_seeded.eq.true,created_by.eq.user-1');
    expect(listQuery.order).toHaveBeenCalledWith('name', { ascending: true });
  });

  it('degrades a failed alias or layout read to an empty index and reports it', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-2' } as never);

    const trackRow = { id: 'seeded-1', name: 'Road America', is_seeded: true, created_by: null, location: null, created_at: '2026-03-01T00:00:00Z' };
    const from = vi.fn((table: string) => {
      if (table === 'tracks') return createQuery({ base: { data: [trackRow], error: null } });
      return createQuery({ base: { data: null, error: { message: `permission denied for table ${table}` } } });
    });
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await getTrackDirectory();

    expect(result.tracks).toHaveLength(1);
    expect(result.aliases).toEqual({});
    expect(result.layouts).toEqual({});
    expect(reportError).toHaveBeenCalledWith(
      'track-directory',
      expect.any(Error),
      expect.objectContaining({ table: 'track_aliases' }),
    );
    expect(reportError).toHaveBeenCalledWith(
      'track-directory',
      expect.any(Error),
      expect.objectContaining({ table: 'track_layouts' }),
    );
  });

  it('enforces free tier track limit', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);
    vi.mocked(getUserProfile).mockResolvedValue({ id: 'user-1', tier: 'free' } as never);

    const countQuery = createQuery({
      base: { data: null, error: null, count: 3 },
    });
    const from = vi.fn().mockReturnValue(countQuery);
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await createTrack({ name: 'Any Track' });

    expect(result).toEqual({
      ok: false,
      error: 'Free plan is limited to 3 tracks. Upgrade to Pro for unlimited tracks.',
    });
  });

  it('gets track details for seeded track', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);

    const selectQuery = createQuery({
      single: {
        data: { id: 'track-1', is_seeded: true, created_by: null, name: 'Road America', location: null },
        error: null,
      },
    });
    const from = vi.fn().mockReturnValue(selectQuery);
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await getTrack('track-1');

    expect(result.ok).toBe(true);
  });

  it('rejects update when user is logged out', async () => {
    vi.mocked(getRealUser).mockResolvedValue(null);

    const result = await updateTrack('track-1', { name: 'Updated' });

    expect(result).toEqual({ ok: false, error: 'Not authenticated.' });
  });

  it('rejects update when name is empty', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);

    const result = await updateTrack('track-1', { name: '    ' });

    expect(result).toEqual({ ok: false, error: 'Track name is required.' });
  });

  it('rejects update on seeded tracks', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);

    const selectQuery = createQuery({
      single: {
        data: { id: 'track-1', is_seeded: true, created_by: null, name: 'Road America', location: null },
        error: null,
      },
    });
    const from = vi.fn().mockReturnValue(selectQuery);
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await updateTrack('track-1', { name: 'Updated Name' });

    expect(result).toEqual({ ok: false, error: 'Global tracks are read-only.' });
  });

  it('updates owned custom tracks', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);

    const selectQuery = createQuery({
      single: {
        data: { id: 'track-1', is_seeded: false, created_by: 'user-1', name: 'Old Name', location: null },
        error: null,
      },
    });
    const updateQuery = createQuery({
      single: {
        data: { id: 'track-1', is_seeded: false, created_by: 'user-1', name: 'New Name', location: 'Austin, TX' },
        error: null,
      },
    });
    // The read of the track being renamed, then everything after it: the
    // seeded-circuit check (which finds nothing here) and the update itself.
    const from = vi
      .fn()
      .mockImplementationOnce(() => selectQuery)
      .mockImplementation(() => updateQuery);
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await updateTrack('track-1', {
      name: '  New Name  ',
      location: ' Austin, TX ',
    });

    expect(result.ok).toBe(true);
    expect(updateQuery.update).toHaveBeenCalledWith({
      name: 'New Name',
      location: 'Austin, TX',
    });
    expect(revalidatePath).toHaveBeenCalledWith('/tracks');
    expect(revalidatePath).toHaveBeenCalledWith('/tracks/track-1');
    expect(revalidatePath).toHaveBeenCalledWith('/sessions/new');
  });

  it('rejects delete on seeded tracks', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);

    const selectQuery = createQuery({
      single: {
        data: { id: 'track-1', is_seeded: true, created_by: null, name: 'Road America', location: null },
        error: null,
      },
    });
    const from = vi.fn().mockReturnValue(selectQuery);
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await deleteTrack('track-1');

    expect(result).toEqual({ ok: false, error: 'Global tracks are read-only.' });
  });

  it('deletes owned custom tracks', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);

    const selectQuery = createQuery({
      single: {
        data: { id: 'track-1', is_seeded: false, created_by: 'user-1', name: 'My Track', location: null },
        error: null,
      },
    });
    const deleteQuery = createQuery({
      base: { data: null, error: null },
    });
    const from = vi
      .fn()
      .mockImplementationOnce(() => selectQuery)
      .mockImplementationOnce(() => deleteQuery);
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await deleteTrack('track-1');

    expect(result.ok).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith('/tracks');
    expect(revalidatePath).toHaveBeenCalledWith('/sessions/new');
  });

  it('surfaces delete errors from the database', async () => {
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);

    const selectQuery = createQuery({
      single: {
        data: { id: 'track-1', is_seeded: false, created_by: 'user-1', name: 'My Track', location: null },
        error: null,
      },
    });
    const deleteQuery = createQuery({
      base: { data: null, error: { message: 'Delete failed' } },
    });
    const from = vi
      .fn()
      .mockImplementationOnce(() => selectQuery)
      .mockImplementationOnce(() => deleteQuery);
    vi.mocked(createClient).mockResolvedValue({ from } as never);

    const result = await deleteTrack('track-1');

    expect(result).toEqual({ ok: false, error: 'Delete failed' });
  });
});

/**
 * The tables a track save touches, answering by what each query asks rather
 * than by the order the code happens to ask in: the seeded-circuit check, the
 * cap count, the read of the track being renamed, and the write itself.
 */
function trackTables(options: {
  seeded?: { id: string; name: string; location: string | null }[];
  aliases?: { alias: string; trackId: string }[];
  customCount?: number;
  existing?: { id: string; name: string; location: string | null };
  lookupError?: string;
  writeError?: string;
}) {
  const seeded = (options.seeded ?? []).map((row) => ({ ...row, is_seeded: true }));
  const insert = vi.fn();
  const update = vi.fn();
  const capCount = vi.fn();
  const lookups: string[] = [];

  const failed = (message: string) => {
    const query: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'or', 'ilike', 'order', 'limit']) query[method] = vi.fn(() => query);
    query.then = (onFulfilled: (value: unknown) => unknown) =>
      Promise.resolve({ data: null, error: { message } }).then(onFulfilled);
    return query;
  };

  const from = vi.fn((table: string) => {
    if (table === 'track_aliases') {
      lookups.push(table);
      if (options.lookupError) return failed(options.lookupError);
      let rows = (options.aliases ?? []).map((row) => ({
        alias: row.alias,
        tracks: seeded.find((track) => track.id === row.trackId)!,
      }));
      const query: Record<string, unknown> = {};
      query.select = vi.fn(() => query);
      query.order = vi.fn(() => query);
      query.limit = vi.fn(() => query);
      query.ilike = vi.fn((_column: string, pattern: string) => {
        rows = rows.filter((row) => likeExpression(pattern).test(row.alias));
        return query;
      });
      query.then = (onFulfilled: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(onFulfilled);
      return query;
    }

    const write = (kind: 'insert' | 'update') => {
      const query: Record<string, unknown> = {};
      let payload: Record<string, unknown> = {};
      query[kind] = vi.fn((value: Record<string, unknown>) => {
        (kind === 'insert' ? insert : update)(value);
        payload = value;
        return query;
      });
      query.eq = vi.fn(() => query);
      query.select = vi.fn(() => query);
      query.single = vi.fn(async () =>
        options.writeError
          ? { data: null, error: { message: options.writeError } }
          : { data: { id: options.existing?.id ?? 'new-track', is_seeded: false, created_by: 'user-1', ...payload }, error: null },
      );
      return query;
    };

    return {
      insert: (value: Record<string, unknown>) => (write('insert').insert as (v: unknown) => unknown)(value),
      update: (value: Record<string, unknown>) => (write('update').update as (v: unknown) => unknown)(value),
      select: (columns: string, selectOptions?: { head?: boolean }) => {
        if (selectOptions?.head) {
          capCount();
          const query: Record<string, unknown> = {};
          query.eq = vi.fn(() => query);
          query.then = (onFulfilled: (value: unknown) => unknown) =>
            Promise.resolve({ count: options.customCount ?? 0, error: null }).then(onFulfilled);
          return query;
        }
        if (columns === '*') {
          const query: Record<string, unknown> = {};
          query.eq = vi.fn(() => query);
          query.single = vi.fn(async () => ({
            data: options.existing ? { ...options.existing, is_seeded: false, created_by: 'user-1' } : null,
            error: null,
          }));
          return query;
        }
        lookups.push(table);
        if (options.lookupError) return failed(options.lookupError);
        const query = createTrackNameQuery(seeded) as { select: (columns: string) => unknown };
        return query.select(columns);
      },
    };
  });

  vi.mocked(createClient).mockResolvedValue({ from } as never);
  return { from, insert, update, capCount, lookups };
}

describe('a custom track under a seeded circuit\'s name', () => {
  const roadAmerica = { id: 'road-america', name: 'Road America', location: 'Plymouth, Wisconsin' };
  const cota = { id: 'cota', name: 'Circuit of the Americas', location: 'Austin, Texas' };
  const seeded = [roadAmerica, cota];
  const aliases = [{ alias: 'COTA', trackId: 'cota' }];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRealUser).mockResolvedValue({ id: 'user-1' } as never);
    vi.mocked(getUserProfile).mockResolvedValue({ id: 'user-1', tier: 'free' } as never);
  });

  it('asks instead of adding a track whose name a seeded circuit has', async () => {
    const tables = trackTables({ seeded, aliases });

    const result = await createTrack({ name: ' road  america ', location: 'Elkhart Lake' });

    expect(result).toEqual({
      ok: false,
      error: 'Not saved yet: a circuit in the track list already has this name.',
      question: { circuit: roadAmerica },
    });
    expect(tables.insert).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('asks when the name is one of a seeded circuit\'s other names', async () => {
    const tables = trackTables({ seeded, aliases });

    const result = await createTrack({ name: 'cota' });

    expect(result).toEqual({
      ok: false,
      error: 'Not saved yet: a circuit in the track list already has this name.',
      question: { circuit: cota },
    });
    expect(tables.insert).not.toHaveBeenCalled();
  });

  it('adds a track whose name no seeded circuit has, without asking', async () => {
    const tables = trackTables({ seeded, aliases });

    const result = await createTrack({ name: 'Angleton Kart Track' });

    expect(result.ok).toBe(true);
    expect(tables.insert).toHaveBeenCalledTimes(1);
    expect(tables.insert).toHaveBeenCalledWith({
      name: 'Angleton Kart Track',
      location: null,
      is_seeded: false,
      created_by: 'user-1',
    });
  });

  it('adds what the rider typed, once, when they say it is a different place', async () => {
    const tables = trackTables({ seeded, aliases });

    const result = await createTrack({ name: 'Road America', location: 'Elkhart Lake', addAnyway: true });

    expect(result).toEqual({ ok: true, data: expect.objectContaining({ name: 'Road America', location: 'Elkhart Lake' }) });
    expect(tables.insert).toHaveBeenCalledTimes(1);
    // The answer was already given, so the name is not looked up a second time.
    expect(tables.lookups).toEqual([]);
  });

  it('takes only a literal true as that answer', async () => {
    for (const addAnyway of [undefined, false, 'true', 1, {}]) {
      const tables = trackTables({ seeded, aliases });

      const result = await createTrack({ name: 'Road America', addAnyway: addAnyway as never });

      expect(result).toMatchObject({ ok: false, question: { circuit: roadAmerica } });
      expect(tables.insert).not.toHaveBeenCalled();
    }
  });

  it('offers the seeded circuit to a rider at the track cap rather than the cap', async () => {
    const tables = trackTables({ seeded, aliases, customCount: 3 });

    const result = await createTrack({ name: 'Road America' });

    expect(result).toMatchObject({ ok: false, question: { circuit: roadAmerica } });
    expect(tables.capCount).not.toHaveBeenCalled();
  });

  it('still holds a rider at the cap to it when they add theirs anyway', async () => {
    const tables = trackTables({ seeded, aliases, customCount: 3 });

    const result = await createTrack({ name: 'Road America', addAnyway: true });

    expect(result).toEqual({
      ok: false,
      error: 'Free plan is limited to 3 tracks. Upgrade to Pro for unlimited tracks.',
    });
    expect(tables.insert).not.toHaveBeenCalled();
  });

  it('reports a failed save as an error, not as the question again', async () => {
    trackTables({ seeded, aliases, writeError: 'insert failed' });

    await expect(createTrack({ name: 'Road America', addAnyway: true })).resolves.toEqual({
      ok: false,
      error: 'insert failed',
    });
    await expect(updateTrack('track-1', { name: 'Road America', addAnyway: true })).resolves.toEqual({
      ok: false,
      error: 'Track not found.',
    });
  });

  it('returns an ordinary error when the check fails, and checks and saves on the next try', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const existing = { id: 'track-1', name: 'Old Name', location: null };
    const saves = [
      (name: string) => createTrack({ name }),
      (name: string) => updateTrack('track-1', { name }),
    ];

    for (const save of saves) {
      const down = trackTables({ seeded, aliases, existing, lookupError: 'connection reset' });
      await expect(save('Angleton Kart Track')).resolves.toEqual({
        ok: false,
        error: 'Could not check the track list, so nothing was saved. Try again.',
      });
      expect(down.insert).not.toHaveBeenCalled();
      expect(down.update).not.toHaveBeenCalled();

      const up = trackTables({ seeded, aliases, existing });
      await expect(save('Road America')).resolves.toMatchObject({ ok: false, question: { circuit: roadAmerica } });
      await expect(save('Angleton Kart Track')).resolves.toMatchObject({ ok: true, data: { name: 'Angleton Kart Track' } });
      expect(up.insert.mock.calls.length + up.update.mock.calls.length).toBe(1);
    }
    errorSpy.mockRestore();
  });

  it('saves a short name that is part of more circuits than a lookup reads', async () => {
    const many = Array.from({ length: 1500 }, (_, index) => ({ id: `s-${index}`, name: `Raceway ${index}`, location: null }));
    const tables = trackTables({ seeded: many, existing: { id: 'track-1', name: 'Old Name', location: null } });

    await expect(createTrack({ name: 'a' })).resolves.toMatchObject({ ok: true, data: { name: 'a' } });
    await expect(updateTrack('track-1', { name: 'a' })).resolves.toMatchObject({ ok: true, data: { name: 'a' } });
    expect(tables.insert).toHaveBeenCalledTimes(1);
    expect(tables.update).toHaveBeenCalledTimes(1);
  });

  it('asks instead of renaming a track onto a seeded circuit\'s name or alias', async () => {
    for (const [name, circuit] of [['Road America', roadAmerica], ['COTA', cota]] as const) {
      const tables = trackTables({ seeded, aliases, existing: { id: 'track-1', name: 'My Local Track', location: null } });

      const result = await updateTrack('track-1', { name });

      expect(result).toMatchObject({ ok: false, question: { circuit } });
      expect(tables.update).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    }
  });

  it('saves a rename that keeps the track\'s own name without asking, even one a seeded circuit shares', async () => {
    const tables = trackTables({ seeded, aliases, existing: { id: 'track-1', name: 'Road America', location: null } });

    const result = await updateTrack('track-1', { name: 'road america', location: 'Elkhart Lake' });

    expect(result.ok).toBe(true);
    expect(tables.update).toHaveBeenCalledWith({ name: 'road america', location: 'Elkhart Lake' });
    expect(tables.lookups).toEqual([]);
  });

  it('renames onto a seeded circuit\'s name when the rider says it is a different place', async () => {
    const tables = trackTables({ seeded, aliases, existing: { id: 'track-1', name: 'My Local Track', location: null } });

    const result = await updateTrack('track-1', { name: 'Road America', addAnyway: true });

    expect(result.ok).toBe(true);
    expect(tables.update).toHaveBeenCalledWith({ name: 'Road America', location: null });
    expect(tables.lookups).toEqual([]);
  });

  it('renames to a name no seeded circuit has without asking', async () => {
    const tables = trackTables({ seeded, aliases, existing: { id: 'track-1', name: 'My Local Track', location: null } });

    const result = await updateTrack('track-1', { name: 'My Other Track' });

    expect(result.ok).toBe(true);
    expect(tables.update).toHaveBeenCalledWith({ name: 'My Other Track', location: null });
  });
});
