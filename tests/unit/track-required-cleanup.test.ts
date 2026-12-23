import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * tests/e2e/session-track-required.spec.ts saves a track to the shared E2E
 * account. It used to delete that row on its last line, so a failure anywhere
 * after the save left it behind. This runs the spec's own test body and
 * afterEach against a stand-in browser and database, fails it right after the
 * save, and reads which rows the cleanup removed.
 */

type Body = (fixtures: { page: unknown }, testInfo: unknown) => Promise<void>;

const spec = vi.hoisted(() => ({
  tests: new Map<string, Body>(),
  afterEach: [] as (() => Promise<void>)[],
  filled: [] as string[],
  deleted: [] as { table: string; column: string; value: string }[],
}));

vi.mock('@playwright/test', () => {
  const test = Object.assign((name: string, body: Body) => void spec.tests.set(name, body), {
    describe: Object.assign((_name: string, define: () => void) => define(), { configure: () => {} }),
    skip: () => {},
    afterEach: (hook: () => Promise<void>) => void spec.afterEach.push(hook),
  });

  // Every expectation holds except the one that follows the successful save.
  const expectStub = (subject: unknown) => ({
    toHaveURL: async (url: RegExp) => {
      if (url.test('/sessions/00000000-0000-0000-0000-000000000000')) throw new Error('forced failure');
    },
    toPass: async () => (subject as () => Promise<void>)(),
    toBeVisible: async () => {},
    toHaveValue: async () => {},
    toHaveJSProperty: async () => {},
    toHaveText: async () => {},
    toBeInViewport: async () => {},
    toBeFocused: async () => {},
    toHaveLength: () => {},
  });

  return { test, expect: expectStub };
});

vi.mock('@/tests/e2e/helpers/auth', () => ({ hasE2EAuth: () => true, signIn: async () => {} }));
vi.mock('@/tests/e2e/helpers/garage', () => ({ addVehicle: async () => 'vehicle-1' }));
vi.mock('@/tests/e2e/helpers/supabase', () => ({
  hasServiceRole: () => true,
  findUserIdByEmail: async () => 'rider-1',
  createTestAdminClient: () => ({
    from: (table: string) => ({
      select: () => ({ eq: async () => ({ data: [], error: null }) }),
      delete: () => ({
        eq: async (column: string, value: string) => {
          spec.deleted.push({ table, column, value });
          return { error: null };
        },
      }),
    }),
  }),
}));

function fakePage() {
  const locator = {
    getByRole: () => locator,
    click: async () => {},
    selectOption: async () => {},
    fill: async (value: string) => void spec.filled.push(value),
  };
  return { goto: async () => {}, getByRole: () => locator, getByLabel: () => locator, locator: () => locator };
}

describe('session-track-required e2e cleanup', () => {
  beforeEach(() => {
    spec.filled.length = 0;
    spec.deleted.length = 0;
  });

  it('removes the track it created when the test fails after the save', async () => {
    await import('@/tests/e2e/session-track-required.spec');
    const body = spec.tests.get('is refused by the form, and saves once the circuit is named');
    expect(body).toBeDefined();

    await expect(body!({ page: fakePage() }, { project: { name: 'unit' }, workerIndex: 0 })).rejects.toThrow(
      'forced failure',
    );
    for (const hook of spec.afterEach) await hook();

    const trackName = spec.filled.at(-1);
    expect(trackName).toMatch(/^PW Required Circuit unit-w0-\d+$/);
    expect(spec.deleted).toEqual([
      { table: 'vehicles', column: 'id', value: 'vehicle-1' },
      { table: 'tracks', column: 'name', value: trackName },
    ]);
  });
});
