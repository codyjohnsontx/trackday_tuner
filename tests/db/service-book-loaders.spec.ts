// First, so the server code below loads with a request scope it can read cookies from.
import { asNobody, asRequest, signInCookies, type CookieJar } from '@/tests/db/helpers/next-request';
import { createHash, randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { getServiceBook, getServiceDueBooks, type ServiceBookRead } from '@/lib/actions/service-book';
import { createShareToken, hashShareToken, loadSharedBook, openShare, type SharedBookRows } from '@/lib/service-book-share';
import { createTestAdminClient } from '@/tests/e2e/helpers/supabase';
import { createThrowawayRider, deleteThrowawayRider, type ThrowawayRider } from '@/tests/e2e/helpers/throwaway-rider';
import { runAsPostgres } from '@/tests/db/helpers/auth-database';
import { createVehicle, signIn, type Client } from '@/tests/db/helpers/rider';
import type { ServiceDueData } from '@/lib/service-book/reminders';
import type { ActionResult } from '@/types';

/**
 * The three loaders that read a whole service book, called as the app calls
 * them, against one book big enough that every paged read crosses a page:
 *
 * - the owner view, `getServiceBook`, as the signed-in rider (their cookies,
 *   the app's server client, RLS);
 * - the due view, `getServiceDueBooks`, the same way, for several bikes at once;
 * - the shared view, `loadSharedBook`, with the service role, for the book a
 *   share link opens through `openShare`.
 *
 * The seed is one rider (the owner) with a big book, a second unsold bike and
 * a sold bike, and a second rider (the stranger) with a small book of their
 * own. Each test proves one of: paging (every row once, nothing dropped or
 * doubled across the Data API's 1,000-row pages), the joins through the parent
 * entry (each child on its own entry, removed entries handled as today), and
 * who sees what.
 *
 * These describe TODAY's behaviour, characterization style, before the three
 * loaders move behind one module. Where the copies disagree, the test is named
 * "KNOWN DISAGREEMENT" and pins what each one does now; the step that moves a
 * loader fixes its side and changes the pin.
 *
 * Part of `npm run test:db`, which CI runs on every pull request against a
 * local stack built from supabase/migrations - see playwright.db.config.ts.
 */

/** The Data API's `max_rows`: what one request returns at most, silently. */
const PAGE_SIZE = 1000;

/** The big book: comfortably past one page in every child table the loaders page through. */
const BIG = { live: 1050, removed: 5, readings: 1010, sessions: 1010, weights: 1005, overrides: 1005 } as const;
/** The owner's other books and the stranger's: a few of everything, so a leak shows. */
const SMALL = { live: 3, removed: 1, readings: 2, sessions: 2, weights: 2, overrides: 1 } as const;
type Shape = { readonly [K in keyof typeof BIG]: number };

/** A seeded row's id, the same in SQL (`md5(...)::uuid`) and here, so the expected rows are known without reading them back. */
function seedId(prefix: string, kind: string, n: number): string {
  const hex = createHash('md5').update(`${prefix}:${kind}:${n}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

interface SeededBook {
  prefix: string;
  user: string;
  vehicle: string;
  book: string;
  shape: Shape;
  /** Entry numbers, 1-based: live first, then the removed ones. */
  liveNumbers: number[];
  removedNumbers: number[];
  items: { oil: string; chain: string; archived: string };
}

/**
 * Which entries carry a reading (so the entry trigger writes one), which carry a
 * second item, which attachments are still pending, and which sessions have a
 * second lap. `seedSql` spells the same rules in SQL; change both together.
 */
const hasReading = (n: number) => n % 3 === 0;
const hasSecondItem = (n: number) => n % 10 === 0 || n === 1;
const pendingAttachment = (n: number) => n % 50 === 0;
const hasSecondLap = (n: number) => n % 5 === 0 || n === 1;

function entryId(book: SeededBook, n: number) {
  return seedId(book.prefix, 'entry', n);
}

/**
 * Every child row of one book, written in one transaction as `postgres`, so the
 * triggers run (each entry gets its `created` revision, and an entry with a
 * reading writes its `vehicle_readings` row) and nothing is capped by an RPC
 * meant for one rider's clicks.
 */
function seedSql(book: SeededBook): string {
  const { prefix, user, vehicle, book: bookId, shape, items } = book;
  const total = shape.live + shape.removed;
  const id = (kind: string, n: string) => `md5('${prefix}:${kind}:' || ${n})::uuid`;
  return `
    insert into public.service_items (id, book_id, name, sort_order, archived_at) values
      ('${items.oil}', '${bookId}', 'Engine oil and filter', 1, null),
      ('${items.chain}', '${bookId}', 'Chain', 2, null),
      ('${items.archived}', '${bookId}', 'Retired item', 3, now());

    insert into public.service_book_fields (id, book_id, label, field_type, sort_order) values
      (${id('field', '1')}, '${bookId}', 'Torque wrench', 'text', 1),
      (${id('field', '2')}, '${bookId}', 'Fuel brand', 'text', 2);

    insert into public.service_entries (id, book_id, service_date, reading_hours, logged_by, notes)
    select ${id('entry', 'n')}, '${bookId}', date '2025-01-01' + (n % 600), case when n % 3 = 0 then n end, '${user}', 'Entry ' || n
    from generate_series(1, ${total}) n;

    insert into public.service_entry_items (id, entry_id, item_id, label)
    select ${id('item-a', 'n')}, ${id('entry', 'n')}, case when n % 2 = 1 then '${items.oil}'::uuid else '${items.chain}'::uuid end, 'Item a ' || n
    from generate_series(1, ${total}) n
    union all
    select ${id('item-b', 'n')}, ${id('entry', 'n')}, null::uuid, 'Item b ' || n
    from generate_series(1, ${total}) n where n % 10 = 0 or n = 1;

    insert into public.service_entry_parts (id, entry_id, entry_item_id, brand, part_number, quantity, unit_cost_cents)
    select ${id('part', 'n')}, ${id('entry', 'n')}, ${id('item-a', 'n')}, 'Motul', 'PN-' || n, 1, 100 + n
    from generate_series(1, ${total}) n;

    insert into public.service_attachments (id, book_id, entry_id, kind, object_path, mime, bytes, status, uploaded_at, created_by)
    select ${id('attachment', 'n')}, '${bookId}', ${id('entry', 'n')}, 'receipt', '${bookId}/' || ${id('attachment', 'n')} || '.jpg', 'image/jpeg', 1000,
      case when n % 50 = 0 then 'pending' else 'ready' end,
      case when n % 50 = 0 then null else now() - n * interval '1 second' end,
      '${user}'
    from generate_series(1, ${total}) n;

    insert into public.vehicle_readings (id, book_id, reading_date, hours)
    select ${id('reading', 'n')}, '${bookId}', date '2024-01-01' + n, n * 0.5
    from generate_series(1, ${shape.readings}) n;

    insert into public.sessions (id, user_id, vehicle_id, date, conditions, tires, suspension)
    select ${id('session', 'n')}, '${user}', '${vehicle}', date '2025-01-01' + (n % 700), 'sunny', '{}', '{}'
    from generate_series(1, ${shape.sessions}) n;

    insert into public.session_laps (id, user_id, session_id, lap_number, lap_time_ms)
    select ${id('lap-1', 'n')}, '${user}'::uuid, ${id('session', 'n')}, 1, 90000 + n
    from generate_series(1, ${shape.sessions}) n
    union all
    select ${id('lap-2', 'n')}, '${user}'::uuid, ${id('session', 'n')}, 2, 91000 + n
    from generate_series(1, ${shape.sessions}) n where n % 5 = 0 or n = 1;

    insert into public.session_usage_weights (id, book_id, session_id, weight)
    select ${id('weight', 'n')}, '${bookId}', ${id('session', 'n')}, case when n % 2 = 0 then 0.5 else 1 end
    from generate_series(1, ${shape.weights}) n;

    insert into public.service_due_overrides (id, book_id, item_id, kind, until_date)
    select ${id('override', 'n')}, '${bookId}', '${items.oil}', 'snooze', date '2027-01-01' + n
    from generate_series(1, ${shape.overrides}) n;
  `;
}

/** The expected rows of a seeded book, by id, worked out from the seed's own rules rather than read back. */
function expected(book: SeededBook) {
  const all = [...book.liveNumbers, ...book.removedNumbers];
  const ids = (kind: string, numbers: number[]) => numbers.map((n) => seedId(book.prefix, kind, n));
  const sessions = range(1, book.shape.sessions);
  return {
    liveEntries: ids('entry', book.liveNumbers),
    removedEntries: ids('entry', book.removedNumbers),
    allEntries: ids('entry', all),
    riderReadings: ids('reading', range(1, book.shape.readings)),
    /** The entries whose reading the trigger wrote and still keeps: removing an entry drops its reading. */
    readingEntries: ids('entry', book.liveNumbers.filter(hasReading)),
    sessions: ids('session', sessions),
    weights: ids('weight', range(1, book.shape.weights)),
    overrides: ids('override', range(1, book.shape.overrides)),
    fields: ids('field', [1, 2]),
    items: [book.items.oil, book.items.chain, book.items.archived],
    allAttachments: ids('attachment', all),
    readyAttachmentsOfLiveEntries: ids('attachment', book.liveNumbers.filter((n) => !pendingAttachment(n))),
  };
}

interface EntryRows {
  id: string;
  items: readonly { id: string; entry_id: string }[];
  parts: readonly { id: string; entry_id: string; entry_item_id: string | null }[];
  revisions: readonly { revision: number; kind: string }[];
  attachments: readonly { id: string; entry_id: string | null }[];
}

/**
 * Each entry with its children, as one value to compare: a child dropped at a
 * page boundary, read twice, or joined onto the wrong entry changes it. One
 * comparison rather than one per entry, which over a thousand entries is both
 * slow and a wall of output when it fails.
 */
function childrenByEntry(entries: readonly EntryRows[]) {
  return [...entries]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((entry) => ({
      id: entry.id,
      items: entry.items.map((item) => `${item.entry_id}/${item.id}`).sort(),
      parts: entry.parts.map((part) => `${part.entry_id}/${part.entry_item_id}/${part.id}`),
      revisions: entry.revisions.map(({ revision, kind }) => `${revision}:${kind}`),
      attachments: entry.attachments.map((attachment) => `${attachment.entry_id}/${attachment.id}`),
    }));
}

/** What `childrenByEntry` reads for the seeded entries `numbers`; `stripped` is an entry read with none of its children. */
function seededChildren(book: SeededBook, numbers: readonly number[], options: { stripped?: (n: number) => boolean } = {}) {
  return numbers
    .map((n) => {
      const id = entryId(book, n);
      if (options.stripped?.(n)) return { id, items: [], parts: [], revisions: [], attachments: [] };
      const itemA = seedId(book.prefix, 'item-a', n);
      return {
        id,
        items: [itemA, ...(hasSecondItem(n) ? [seedId(book.prefix, 'item-b', n)] : [])].map((item) => `${id}/${item}`).sort(),
        parts: [`${id}/${itemA}/${seedId(book.prefix, 'part', n)}`],
        revisions: book.removedNumbers.includes(n) ? ['1:created', '2:deleted'] : ['1:created'],
        attachments: pendingAttachment(n) ? [] : [`${id}/${seedId(book.prefix, 'attachment', n)}`],
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** The seeded laps, as `session/time`, since a lap read carries no id. */
function seededLaps(book: SeededBook): string[] {
  const sessions = range(1, book.shape.sessions);
  return sorted([
    ...sessions.map((n) => `${seedId(book.prefix, 'session', n)}/${90000 + n}`),
    ...sessions.filter(hasSecondLap).map((n) => `${seedId(book.prefix, 'session', n)}/${91000 + n}`),
  ]);
}

function lapRows(laps: readonly { session_id: string; lap_time_ms: number }[]): string[] {
  return sorted(laps.map((lap) => `${lap.session_id}/${lap.lap_time_ms}`));
}

/** Every reading id once, and every seeded rider reading among them. */
function expectReadings(readings: readonly { id: string }[], want: ReturnType<typeof expected>) {
  const ids = readings.map((reading) => reading.id);
  expect(ids).toHaveLength(want.riderReadings.length + want.readingEntries.length);
  expect(new Set(ids).size).toBe(ids.length);
  const read = new Set(ids);
  expect(want.riderReadings.filter((id) => !read.has(id))).toEqual([]);
}

/**
 * The rows a loader returned, typed as what they hold: its declared types name
 * only what the screens use (a weight's `UsageWeight` has no id), while the
 * rows carry every column the query selected.
 */
function rowsOf<T>(rows: readonly unknown[]): T[] {
  return rows as T[];
}

/** Console errors written while `work` runs: `reportError` writes `[scope]` first, so this is what a read reported. */
async function reportedWhile<T>(work: () => Promise<T>): Promise<{ result: T; scopes: string[] }> {
  const scopes: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === 'string') scopes.push(args[0]);
  };
  try {
    return { result: await work(), scopes };
  } finally {
    console.error = original;
  }
}

function okBook(result: ActionResult<ServiceBookRead>) {
  expect(result.ok, result.ok ? '' : result.error).toBe(true);
  const data = (result as { ok: true; data: ServiceBookRead }).data;
  expect(data.data, 'a seeded bike reads as a started book').not.toBeNull();
  return data.data!;
}

test.describe('the three service book loaders over one big book, as owner, stranger and share link', () => {
  test.describe.configure({ timeout: 180_000 });

  let admin: Client;
  let owner: ThrowawayRider | null = null;
  let stranger: ThrowawayRider | null = null;
  let ownerJar: CookieJar;
  let strangerJar: CookieJar;
  /** The owner's big book. */
  let big: SeededBook;
  /** The owner's sold bike: still theirs to read, no longer theirs to write (TT410). */
  let sold: SeededBook;
  /** The owner's second unsold bike: the due view reads it in the same queries as the big book and must split them apart. */
  let spare: SeededBook;
  /** The stranger's own bike. */
  let theirs: SeededBook;
  let bigToken: string;
  let soldToken: string;

  async function startBook(client: Client, rider: ThrowawayRider, label: string, shape: Shape): Promise<SeededBook> {
    const vehicle = await createVehicle(client, rider.id);
    const book = await client.from('service_books').insert({ vehicle_id: vehicle }).select('id').single();
    expect(book.error, book.error?.message).toBeNull();
    const prefix = `${label}-${randomUUID()}`;
    const total = shape.live + shape.removed;
    return {
      prefix,
      user: rider.id,
      vehicle,
      book: book.data!.id,
      shape,
      liveNumbers: range(1, shape.live),
      removedNumbers: range(shape.live + 1, total),
      items: { oil: seedId(prefix, 'service-item', 1), chain: seedId(prefix, 'service-item', 2), archived: seedId(prefix, 'service-item', 3) },
    };
  }

  function run(sql: string) {
    const result = runAsPostgres(sql);
    expect(result.ok, result.stderr).toBe(true);
  }

  /** A link made as `createServiceBookShare` makes one: the rider names the book and the hash, the server the rest. */
  async function share(client: Client, bookId: string): Promise<string> {
    const token = createShareToken();
    const { error } = await client.from('service_book_shares').insert({ book_id: bookId, token_hash: hashShareToken(token) });
    expect(error, error?.message).toBeNull();
    return token;
  }

  async function sharedBook(token: string): Promise<SharedBookRows> {
    const opened = await openShare(token, { countView: true });
    expect(opened.kind).toBe('open');
    const rows = await loadSharedBook((opened as { bookId: string }).bookId);
    expect(rows, 'the shared book read').not.toBeNull();
    return rows!;
  }

  test.beforeAll(async () => {
    admin = createTestAdminClient();
    owner = await createThrowawayRider('loaders-owner');
    stranger = await createThrowawayRider('loaders-stranger');
    const ownerClient = await signIn(owner);
    const strangerClient = await signIn(stranger);

    big = await startBook(ownerClient, owner, 'big', BIG);
    sold = await startBook(ownerClient, owner, 'sold', SMALL);
    spare = await startBook(ownerClient, owner, 'spare', SMALL);
    theirs = await startBook(strangerClient, stranger, 'theirs', SMALL);

    // Written, then removed in a transaction of their own, as a rider's Remove is: that writes the `deleted` revision.
    for (const book of [big, spare, sold, theirs]) {
      run(seedSql(book));
      run(`update public.service_entries set deleted_at = now() where id in (${expected(book).removedEntries.map((id) => `'${id}'`).join(', ')});`);
    }
    // Sold as accept leaves it (20261017000600): only `postgres` may set `sold_at`.
    run(`update public.vehicles set sold_at = now() where id = '${sold.vehicle}';`);

    bigToken = await share(ownerClient, big.book);
    // A share link outlives the sale: service_book_shares is the one table that reads ownership, not writability.
    soldToken = await share(ownerClient, sold.book);

    ownerJar = await signInCookies(owner);
    strangerJar = await signInCookies(stranger);
  });

  test.afterAll(async () => {
    await deleteThrowawayRider(owner);
    await deleteThrowawayRider(stranger);
  });

  test('the seed puts more than one page in every child table the loaders page through', async () => {
    const entryIds = expected(big).allEntries;
    const counts: Record<string, number> = {};
    for (const [table, column, value] of [
      ['service_entries', 'book_id', big.book],
      ['vehicle_readings', 'book_id', big.book],
      ['session_usage_weights', 'book_id', big.book],
      ['service_due_overrides', 'book_id', big.book],
      ['service_attachments', 'book_id', big.book],
      ['sessions', 'vehicle_id', big.vehicle],
    ] as const) {
      const { count, error } = await admin.from(table).select('id', { count: 'exact', head: true }).eq(column, value);
      expect(error, `${table}: ${error?.message}`).toBeNull();
      counts[table] = count ?? 0;
    }
    for (const table of ['service_entry_items', 'service_entry_parts', 'service_entry_revisions'] as const) {
      const { count, error } = await admin
        .from(table)
        .select('id, service_entries!inner()', { count: 'exact', head: true })
        .eq('service_entries.book_id', big.book);
      expect(error, `${table}: ${error?.message}`).toBeNull();
      counts[table] = count ?? 0;
    }
    const laps = await admin.from('session_laps').select('id, sessions!inner()', { count: 'exact', head: true }).eq('sessions.vehicle_id', big.vehicle);
    expect(laps.error, laps.error?.message).toBeNull();
    counts.session_laps = laps.count ?? 0;

    for (const [table, count] of Object.entries(counts)) expect(count, table).toBeGreaterThan(PAGE_SIZE);
    // One `created` revision per entry, and a `deleted` one per removed entry.
    expect(counts.service_entry_revisions).toBe(entryIds.length + BIG.removed);
  });

  test.describe('the owner view, getServiceBook', () => {
    test('reads every row of the bike’s book once, across pages, with each child on its own entry', async () => {
      const want = expected(big);
      const data = okBook(await asRequest(ownerJar, () => getServiceBook(big.vehicle)));

      expect(data.vehicle).toEqual({ id: big.vehicle, nickname: 'Test bike', type: 'motorcycle', sold_at: null });
      expect(data.book.id).toBe(big.book);
      expect(sorted(data.fields.map((field) => field.id))).toEqual(sorted(want.fields));
      expect(sorted(data.items.map((item) => item.id))).toEqual(sorted(want.items));

      // Live entries only, each with its own items, parts, history and confirmed attachments.
      expect(childrenByEntry(data.entries)).toEqual(seededChildren(big, big.liveNumbers));

      expectReadings(data.readings, want);
      expect(sorted(data.readings.filter((reading) => reading.source === 'rider').map((reading) => reading.id))).toEqual(sorted(want.riderReadings));
      expect(sorted(data.readings.filter((reading) => reading.source === 'entry').map((reading) => reading.entry_id!))).toEqual(sorted(want.readingEntries));
      expect(sorted(data.sessions.map((session) => session.id))).toEqual(sorted(want.sessions));
      expect(lapRows(data.laps)).toEqual(seededLaps(big));
      expect(sorted(rowsOf<{ id: string }>(data.weights).map((weight) => weight.id))).toEqual(sorted(want.weights));
      expect(sorted(data.overrides.map((override) => override.id))).toEqual(sorted(want.overrides));
      // Every confirmed attachment and every reservation younger than a day: all of them, so none was lost to a page.
      expect(data.attachmentCount).toBe(want.allAttachments.length);
      expect(data.removedEntryCount).toBe(BIG.removed);
    });

    test('opens one removed entry by its link, and only one of this bike’s', async () => {
      const removed = big.removedNumbers[0];
      const data = okBook(await asRequest(ownerJar, () => getServiceBook(big.vehicle, { entryId: entryId(big, removed) })));
      expect(childrenByEntry(data.entries)).toEqual(seededChildren(big, [...big.liveNumbers, removed]));
      expect(data.entries.find((entry) => entry.id === entryId(big, removed))!.deleted_at).not.toBeNull();
      expect(data.removedEntryCount).toBe(BIG.removed);

      // The sold bike's removed entry is the same rider's, so RLS lets it through: only the book filter keeps it out.
      const otherBook = okBook(await asRequest(ownerJar, () => getServiceBook(big.vehicle, { entryId: entryId(sold, sold.removedNumbers[0]) })));
      expect(sorted(otherBook.entries.map((candidate) => candidate.id))).toEqual(sorted(expected(big).liveEntries));
    });

    test('reads the sold bike, marked sold, with nothing of the owner’s other book', async () => {
      const want = expected(sold);
      const data = okBook(await asRequest(ownerJar, () => getServiceBook(sold.vehicle)));
      expect(data.vehicle.sold_at).not.toBeNull();
      expect(data.book.id).toBe(sold.book);
      expect(childrenByEntry(data.entries)).toEqual(seededChildren(sold, sold.liveNumbers));
      expect(sorted(data.readings.filter((reading) => reading.source === 'rider').map((reading) => reading.id))).toEqual(sorted(want.riderReadings));
      expect(sorted(data.sessions.map((session) => session.id))).toEqual(sorted(want.sessions));
      expect(lapRows(data.laps)).toEqual(seededLaps(sold));
      expect(sorted(rowsOf<{ id: string }>(data.weights).map((weight) => weight.id))).toEqual(sorted(want.weights));
      expect(sorted(data.overrides.map((override) => override.id))).toEqual(sorted(want.overrides));
      expect(sorted(data.items.map((item) => item.id))).toEqual(sorted(want.items));
      expect(sorted(data.fields.map((field) => field.id))).toEqual(sorted(want.fields));
      expect(data.removedEntryCount).toBe(SMALL.removed);
    });

    test('shows the stranger nothing of the owner’s bikes, and nobody anything', async () => {
      for (const book of [big, sold]) {
        expect(await asRequest(strangerJar, () => getServiceBook(book.vehicle))).toEqual({ ok: false, error: 'Vehicle not found.' });
        expect(await asNobody(() => getServiceBook(book.vehicle))).toEqual({ ok: false, error: 'Not authenticated.' });
      }
      // And the stranger's own book holds only their rows, the owner's many pages notwithstanding.
      const data = okBook(await asRequest(strangerJar, () => getServiceBook(theirs.vehicle)));
      expect(sorted(data.entries.map((entry) => entry.id))).toEqual(sorted(expected(theirs).liveEntries));
      expect(sorted(data.sessions.map((session) => session.id))).toEqual(sorted(expected(theirs).sessions));
    });
  });

  test.describe('the due view, getServiceDueBooks', () => {
    /** One book of the due view's answer is exactly that book's seeded rows: none dropped, doubled, or another book's. */
    function expectDueBook(data: ServiceDueData, book: SeededBook) {
      const want = expected(book);
      expect(rowsOf<{ id: string }>([data.book])[0].id).toBe(book.book);
      expect(sorted(data.items.map((item) => item.id))).toEqual(sorted(want.items));
      // The due view reads an entry item's entry and item only, so it is compared by which service item it names.
      const itemsByEntry = [...data.entries]
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map((entry) => ({ id: entry.id, items: entry.items.map((item) => `${item.entry_id}/${item.item_id}`).sort() }));
      const wantItemsByEntry = book.liveNumbers
        .map((n) => {
          const id = entryId(book, n);
          const items = [n % 2 === 1 ? book.items.oil : book.items.chain, ...(hasSecondItem(n) ? [null] : [])];
          return { id, items: items.map((item) => `${id}/${item}`).sort() };
        })
        .sort((a, b) => (a.id < b.id ? -1 : 1));
      expect(itemsByEntry).toEqual(wantItemsByEntry);

      // Every seeded rider reading plus the trigger's reading for each live entry that carries one.
      expectReadings(data.readings, want);
      expect(sorted(data.sessions.map((session) => session.id))).toEqual(sorted(want.sessions));
      expect(lapRows(data.laps)).toEqual(seededLaps(book));
      // A weight read carries no id: compared by book, session and weight.
      expect(sorted(rowsOf<{ book_id: string; session_id: string; weight: number }>(data.weights).map((weight) => `${weight.book_id}/${weight.session_id}/${weight.weight}`))).toEqual(
        sorted(range(1, book.shape.weights).map((n) => `${book.book}/${seedId(book.prefix, 'session', n)}/${n % 2 === 0 ? 0.5 : 1}`)),
      );
      expect(sorted(data.overrides.map((override) => override.id))).toEqual(sorted(want.overrides));
    }

    test('reads every row of each unsold bike’s book once, across pages, with each child on its own entry', async () => {
      const books = await asRequest(ownerJar, () => getServiceDueBooks([big.vehicle, spare.vehicle, sold.vehicle, theirs.vehicle]));
      // Two of the owner's bikes come back, read in one set of queries and split by book: each must hold its own rows only.
      expect(sorted(Object.keys(books))).toEqual(sorted([big.vehicle, spare.vehicle]));
      expectDueBook(books[big.vehicle], big);
      expectDueBook(books[spare.vehicle], spare);
    });

    test('shows the stranger only their own bike, and nobody anything', async () => {
      const all = [big.vehicle, spare.vehicle, sold.vehicle, theirs.vehicle];
      const books = await asRequest(strangerJar, () => getServiceDueBooks(all));
      expect(Object.keys(books)).toEqual([theirs.vehicle]);
      expect(sorted(books[theirs.vehicle].entries.map((entry) => entry.id))).toEqual(sorted(expected(theirs).liveEntries));
      expect(sorted(books[theirs.vehicle].sessions.map((session) => session.id))).toEqual(sorted(expected(theirs).sessions));
      expect(await asNobody(() => getServiceDueBooks(all))).toEqual({});
      expect(await asRequest(ownerJar, () => getServiceDueBooks([]))).toEqual({});
    });
  });

  test.describe('the shared view, loadSharedBook', () => {
    test('reads every row of the linked book once, across pages, with each child on its own entry', async () => {
      const want = expected(big);
      const { input, objectPathByAttachmentId } = await sharedBook(bigToken);

      expect(input.vehicle).toEqual({ nickname: 'Test bike', type: 'motorcycle', year: 2020, make: 'Yamaha', model: 'R6' });
      expect(sorted(input.fields.map((field) => field.id))).toEqual(sorted(want.fields));
      expect(sorted(input.items.map((item) => item.id))).toEqual(sorted(want.items));
      // Every entry, removed ones too; a removed entry's children are not read onto it (see KNOWN DISAGREEMENT below).
      const removed = new Set(big.removedNumbers);
      expect(childrenByEntry(input.entries)).toEqual(seededChildren(big, [...big.liveNumbers, ...big.removedNumbers], { stripped: (n) => removed.has(n) }));
      expect(sorted([...objectPathByAttachmentId.keys()])).toEqual(sorted(want.readyAttachmentsOfLiveEntries));
      expectReadings(input.readings, want);
    });

    test('carries nothing that names the owner, and nothing of any other book', async () => {
      const { input } = await sharedBook(bigToken);
      for (const entry of input.entries) {
        expect(entry).not.toHaveProperty('logged_by');
        for (const attachment of entry.attachments) expect(attachment).not.toHaveProperty('created_by');
      }
      expect(input.vehicle).not.toHaveProperty('user_id');
      const foreign = new Set([...expected(spare).allEntries, ...expected(sold).allEntries, ...expected(theirs).allEntries]);
      expect(input.entries.some((entry) => foreign.has(entry.id))).toBe(false);
    });

    test('opens only for a live link: an unknown or revoked one opens nothing', async () => {
      expect(await openShare(createShareToken(), { countView: true })).toEqual({ kind: 'not_found' });
      expect(await openShare('not-a-token', { countView: true })).toEqual({ kind: 'not_found' });

      const ownerClient = await signIn(owner!);
      const revoked = await share(ownerClient, big.book);
      const revoke = await ownerClient.from('service_book_shares').update({ revoked_at: new Date().toISOString() }).eq('token_hash', hashShareToken(revoked));
      expect(revoke.error, revoke.error?.message).toBeNull();
      expect(await openShare(revoked, { countView: true })).toEqual({ kind: 'not_found' });
    });
  });

  test.describe('KNOWN DISAGREEMENTS between the three loaders, pinned as they are today', () => {
    test('KNOWN DISAGREEMENT: a sold bike - the owner view reads it, the due view leaves it out, the shared view reads it', async () => {
      const owned = okBook(await asRequest(ownerJar, () => getServiceBook(sold.vehicle)));
      expect(owned.vehicle.sold_at).not.toBeNull();

      expect(await asRequest(ownerJar, () => getServiceDueBooks([sold.vehicle]))).toEqual({});

      const shared = await sharedBook(soldToken);
      expect(sorted(shared.input.entries.map((entry) => entry.id))).toEqual(sorted(expected(sold).allEntries));
    });

    test('KNOWN DISAGREEMENT: removed entries - left out and counted, left out uncounted, or read with their children stripped', async () => {
      const removed = big.removedNumbers[0];
      const want = expected(big);

      // Owner: left out, counted; the one opened by its link keeps its items, parts, history and confirmed attachments.
      const owned = okBook(await asRequest(ownerJar, () => getServiceBook(big.vehicle, { entryId: entryId(big, removed) })));
      expect(owned.removedEntryCount).toBe(BIG.removed);
      const opened = owned.entries.find((entry) => entry.id === entryId(big, removed))!;
      expect(childrenByEntry([opened])).toEqual(seededChildren(big, [removed]));

      // Due: left out, and nothing says how many.
      const due = (await asRequest(ownerJar, () => getServiceDueBooks([big.vehicle])))[big.vehicle];
      expect(due.entries.filter((entry) => want.removedEntries.includes(entry.id))).toEqual([]);
      expect(due).not.toHaveProperty('removedEntryCount');

      // Shared: every removed entry is read, with no items, parts, history or attachments.
      const { input, objectPathByAttachmentId } = await sharedBook(bigToken);
      const removedRows = input.entries.filter((entry) => want.removedEntries.includes(entry.id));
      expect(removedRows.every((entry) => entry.deleted_at !== null)).toBe(true);
      expect(childrenByEntry(removedRows)).toEqual(seededChildren(big, big.removedNumbers, { stripped: () => true }));
      // Nor is a removed entry's confirmed attachment offered to the server for a PDF.
      expect(objectPathByAttachmentId.has(seedId(big.prefix, 'attachment', removed))).toBe(false);
    });

    test('KNOWN DISAGREEMENT: a malformed id - "not found" unreported, the whole answer blanked and reported, or null and reported', async () => {
      // Owner view: the vehicle read's error is swallowed, so it reads as a bike that is not there, and nothing is reported.
      const owner = await reportedWhile(() => asRequest(ownerJar, () => getServiceBook('not-a-uuid')));
      expect(owner.result).toEqual({ ok: false, error: 'Vehicle not found.' });
      expect(owner.scopes).toEqual([]);
      // A malformed entry id is dropped before the query: the book reads as if none was named.
      const ignored = okBook(await asRequest(ownerJar, () => getServiceBook(big.vehicle, { entryId: 'not-a-uuid' })));
      expect(ignored.entries).toHaveLength(BIG.live);

      // Due view: one malformed id among good ones fails the one books query, so every bike drops out, and it is reported.
      const due = await reportedWhile(() => asRequest(ownerJar, () => getServiceDueBooks([big.vehicle, 'not-a-uuid'])));
      expect(due.result).toEqual({});
      expect(due.scopes).toEqual(['[service-due-read]']);

      // Shared view: null, the answer for a book that is not there, but reported as a failed read.
      const shared = await reportedWhile(() => loadSharedBook('not-a-uuid'));
      expect(shared.result).toBeNull();
      expect(shared.scopes).toEqual(['[service-book-share-read]']);
      const missing = await reportedWhile(() => loadSharedBook(randomUUID()));
      expect(missing.result).toBeNull();
      expect(missing.scopes).toEqual([]);
    });

    test('KNOWN DISAGREEMENT: a book the caller cannot have - an error with wording, an empty record, or null', async () => {
      // Owner view: an ActionResult whose wording says which check failed.
      expect(await asRequest(strangerJar, () => getServiceBook(big.vehicle))).toEqual({ ok: false, error: 'Vehicle not found.' });
      expect(await asNobody(() => getServiceBook(big.vehicle))).toEqual({ ok: false, error: 'Not authenticated.' });
      // Due view: an empty record, the same answer as a rider with no books, signed in or not.
      expect(await asRequest(strangerJar, () => getServiceDueBooks([big.vehicle]))).toEqual({});
      expect(await asNobody(() => getServiceDueBooks([big.vehicle]))).toEqual({});
      // Shared view: no caller at all - the service role reads whatever book id it is handed, and null means only "no such book".
      expect(await loadSharedBook(randomUUID())).toBeNull();
      expect(await loadSharedBook(theirs.book)).not.toBeNull();
    });

    test('KNOWN DISAGREEMENT: row order - entries newest first, or by id; readings by date, or by id', async () => {
      const owned = okBook(await asRequest(ownerJar, () => getServiceBook(big.vehicle)));
      const due = (await asRequest(ownerJar, () => getServiceDueBooks([big.vehicle])))[big.vehicle];
      const { input } = await sharedBook(bigToken);

      // Entries: the owner view sorts them newest service first; the due and shared views keep the query's id order.
      const ownerDates = owned.entries.map((entry) => entry.service_date);
      expect(ownerDates).toEqual([...ownerDates].sort().reverse());
      expect(due.entries.map((entry) => entry.id)).toEqual(sorted(due.entries.map((entry) => entry.id)));
      expect(input.entries.map((entry) => entry.id)).toEqual(sorted(input.entries.map((entry) => entry.id)));

      // Readings: owner and shared by reading date then id; due by id alone.
      const byDateThenId = (rows: readonly { reading_date: string; id: string }[]) =>
        [...rows].sort((a, b) => (a.reading_date === b.reading_date ? (a.id < b.id ? -1 : 1) : a.reading_date < b.reading_date ? -1 : 1)).map((row) => row.id);
      expect(owned.readings.map((reading) => reading.id)).toEqual(byDateThenId(owned.readings));
      expect(input.readings.map((reading) => reading.id)).toEqual(byDateThenId(input.readings));
      expect(due.readings.map((reading) => reading.id)).toEqual(sorted(due.readings.map((reading) => reading.id)));
    });
  });
});

