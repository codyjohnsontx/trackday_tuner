import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { runAsPostgres } from '@/tests/db/helpers/auth-database';
import { createVehicle, signIn, type Client } from '@/tests/db/helpers/rider';
import { createTestAdminClient } from '@/tests/e2e/helpers/supabase';
import { createThrowawayRider, deleteThrowawayRider, type ThrowawayRider } from '@/tests/e2e/helpers/throwaway-rider';

/**
 * The list of stored bike photos nothing uses
 * (`scripts/sql/unused-vehicle-photos.sql`), run as written against a database
 * built from supabase/migrations.
 *
 * Each case first empties the bucket's object list, writes the rows it is
 * about, turns the transaction read-only, runs the file, and rolls all of it
 * back. The file names the website can really store are uploaded through the
 * storage API instead, so their names and addresses are the ones the app makes.
 */

const QUERY = readFileSync(path.resolve(__dirname, '../../scripts/sql/unused-vehicle-photos.sql'), 'utf8');
const BUCKET = 'vehicle-photos';
const BASE = 'https://project.example/storage/v1/object/public/vehicle-photos/';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

interface Line {
  result: string;
  path: string | null;
  photos: number | null;
  bytes: number | null;
  size: string | null;
  stored_at_utc: string | null;
  note: string | null;
}

const text = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** An object as Storage records it, two days old unless told otherwise. */
const object = (
  name: string,
  { bytes = 100, age = '2 days', updated, bucket = BUCKET }: { bytes?: number; age?: string; updated?: string; bucket?: string } = {},
) => `
  insert into storage.objects (bucket_id, name, metadata, created_at, updated_at)
  values (${text(bucket)}, ${text(name)}, jsonb_build_object('size', ${bytes}),
          now() - interval '${age}', now() - interval '${updated ?? age}');`;

const EMPTY_BUCKET = `
  set local storage.allow_delete_query = 'true';
  delete from storage.objects where bucket_id = '${BUCKET}';`;

function run(setup: string, query = QUERY): Line[] {
  const statement = query.trimEnd().replace(/;$/, '');
  // Other specs upload to this bucket in parallel. Locked first, so an upload
  // cannot land between the emptying and the count.
  const result = runAsPostgres(`
    lock table storage.objects in share row exclusive mode;
    ${setup}
    set transaction read only;
    select 'lines:' || coalesce(json_agg(q), '[]') from (${statement}) q;
    rollback;`);
  expect(result.ok, result.stderr).toBe(true);
  // json_agg breaks its array over lines, and nothing prints after it but ROLLBACK.
  return JSON.parse(result.stdout.slice(result.stdout.indexOf('lines:') + 6).replace(/\s*ROLLBACK\s*$/, ''));
}

const listed = (lines: Line[], result: string) => lines.filter((l) => l.result === result).map((l) => l.path);
const total = (lines: Line[], result: string) => {
  const line = lines.find((l) => l.result === result);
  return [line?.photos, line?.bytes];
};

test.describe('the list of bike photos nothing uses', () => {
  test.describe.configure({ timeout: 120_000 });

  let rider: ThrowawayRider;
  let client: Client;
  let vehicle: string;

  const photo = (url: string | null, id = vehicle) =>
    `update public.vehicles set photo_url = ${url === null ? 'null' : text(url)} where id = '${id}';`;

  test.beforeAll(async () => {
    rider = await createThrowawayRider('unused-photos');
    client = await signIn(rider);
    vehicle = await createVehicle(client, rider.id);
  });

  test.afterAll(async () => {
    const bucket = createTestAdminClient().storage.from(BUCKET);
    const { data } = await bucket.list(rider.id);
    if (data?.length) await bucket.remove(data.map((entry) => `${rider.id}/${entry.name}`));
    await deleteThrowawayRider(rider);
  });

  test('an empty bucket lists nothing and still prints every total', () => {
    const lines = run(EMPTY_BUCKET);
    expect(lines.map((l) => [l.result, l.path, l.photos, l.bytes])).toEqual([
      ['total: leftover', null, 0, 0],
      ['total: check by hand', null, 0, 0],
      ['left out: newer than a day', null, 0, 0],
    ]);
  });

  test('runs as it stands in a read-only transaction', () => {
    const result = runAsPostgres(`set transaction read only;\n${QUERY}`);
    expect(result.ok, result.stderr).toBe(true);
    expect(result.stdout).toContain('total: leftover');
  });

  test('lists a replaced photo and a deleted bike\'s, and neither a used one nor a new upload', () => {
    const [used, replaced, deleted, fresh, rewritten] = ['used', 'replaced', 'deleted', 'fresh', 'rewritten'].map(
      (name) => `${rider.id}/${randomUUID()}_${name}.jpg`,
    );
    const gone = randomUUID();
    const lines = run(`
      ${EMPTY_BUCKET}
      ${object(used)}
      ${object(replaced, { bytes: 1000 })}
      ${object(deleted, { bytes: 24 })}
      ${object(fresh, { bytes: 7, age: '23 hours' })}
      ${object(rewritten, { bytes: 5, age: '9 days', updated: '1 hour' })}
      ${object(`${rider.id}/other-bucket.jpg`, { bucket: 'session-photos' })}
      insert into public.vehicles (id, user_id, nickname, type, photo_url)
      values ('${gone}', '${rider.id}', 'Gone', 'motorcycle', ${text(BASE + deleted)});
      delete from public.vehicles where id = '${gone}';
      ${photo(BASE + replaced)}
      ${photo(BASE + used)}`);

    expect(listed(lines, 'leftover')).toEqual([deleted, replaced].sort());
    const row = lines.find((l) => l.path === replaced)!;
    expect(row).toMatchObject({ bytes: 1000, size: '1000 bytes', note: null });
    expect(row.stored_at_utc).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
    expect(total(lines, 'total: leftover')).toEqual([2, 1024]);
    expect(total(lines, 'total: check by hand')).toEqual([0, 0]);
    expect(total(lines, 'left out: newer than a day')).toEqual([2, 12]);
  });

  test('matches the name exactly: extension, letter case and length', () => {
    const id = randomUUID();
    const name = `${rider.id}/${id}.jpg`;
    const near = [`${rider.id}/${id}.jpeg`, `${rider.id}/${id}.png`, `${rider.id}/${id}.JPG`, `${rider.id}/1${id}.jpg`];
    const lines = run(`${EMPTY_BUCKET} ${[name, ...near].map((n) => object(n)).join('')} ${photo(BASE + name)}`);
    expect(listed(lines, 'leftover').sort()).toEqual([...near].sort());
    expect(listed(lines, 'check by hand')).toEqual([]);
  });

  test('reads an address with a suffix, a different escape or another host as a use', () => {
    const name = `${rider.id}/1_my bike (2).jpg`;
    const encoded = `${rider.id}/1_my%20bike%20(2).jpg`;
    for (const url of [
      `${BASE}${encoded}`,
      `${BASE}${encoded}?v=1712345678`,
      `${BASE}${encoded}#top`,
      `${BASE}${rider.id}/1_my%20bike%20%282%29.jpg`,
      `${BASE}/${rider.id}//1_my bike (2).jpg`,
      `http://127.0.0.1:54321/storage/v1/object/public/vehicle-photos/${encoded}`,
    ]) {
      const lines = run(`${EMPTY_BUCKET} ${object(name)} ${photo(url)}`);
      expect(lines.filter((l) => l.path !== null), url).toEqual([]);
    }
  });

  test('finds no leftover among file names stored the way the website stores them', async () => {
    const names = [
      'IMG 0001 (1).JPG',
      "rider's bike.png",
      'a+b&c=d,e;f@g$h!.png',
      'no-extension',
      'two..dots.tar.png',
      'what?.png',
      'lap #1.png',
    ];
    const urls: string[] = [];
    for (const file of names) {
      // The path components/garage/vehicle-form.tsx builds.
      const objectPath = `${rider.id}/${Date.now()}_${randomUUID()}_${file}`;
      const uploaded = await client.storage.from(BUCKET).upload(objectPath, PNG, { upsert: true, contentType: 'image/png' });
      expect(uploaded.error, `${file}: ${uploaded.error?.message}`).toBeNull();
      urls.push(client.storage.from(BUCKET).getPublicUrl(objectPath).data.publicUrl);
    }
    // Aged by writing the same rows back, because a trigger stamps updated_at on
    // an update.
    const aged = `
      create temp table kept on commit drop as
        select * from storage.objects where bucket_id = '${BUCKET}' and name like '${rider.id}/%';
      ${EMPTY_BUCKET}
      insert into storage.objects (id, bucket_id, name, metadata, created_at, updated_at)
      select id, bucket_id, name, metadata, now() - interval '3 days', now() - interval '3 days' from kept;`;
    const bikes = urls
      .map((url) => `insert into public.vehicles (user_id, nickname, type, photo_url)
                     values ('${rider.id}', 'Odd name', 'motorcycle', ${text(url)});`)
      .join('\n');

    expect(run(`${aged} ${bikes}`).filter((l) => l.path !== null)).toEqual([]);
    // The same objects with no bike are all leftovers, so the case above is the
    // matching at work and not an empty list.
    const unused = run(aged);
    expect(listed(unused, 'leftover')).toHaveLength(names.length);
    expect(total(unused, 'total: leftover')).toEqual([names.length, names.length * PNG.length]);
  });

  test('counts an address on a session, and one on another rider\'s row', async () => {
    const other = await createThrowawayRider('unused-photos-other');
    try {
      const onSession = `${rider.id}/1_session.jpg`;
      const onOther = `${rider.id}/1_other.jpg`;
      const lines = run(`
        ${EMPTY_BUCKET} ${object(onSession)} ${object(onOther)}
        insert into public.sessions (user_id, vehicle_id, date, conditions, tires, suspension, photo_url)
        values ('${rider.id}', '${vehicle}', '2026-10-01', 'sunny', '{}', '{}', ${text(BASE + onSession)});
        insert into public.vehicles (user_id, nickname, type, photo_url)
        values ('${other.id}', 'Borrowed', 'motorcycle', ${text(BASE + onOther)});`);
      expect(lines.filter((l) => l.path !== null)).toEqual([]);
    } finally {
      await deleteThrowawayRider(other);
    }
  });

  test('sends a photo it cannot decide on to a check by hand, never to the leftovers', () => {
    const file = `${randomUUID()}_my bike.jpg`;
    const name = `${rider.id}/${file}`;
    const encoded = encodeURI(name);
    const doubted = (setup: string, objectName = name) => {
      const lines = run(`${EMPTY_BUCKET} ${object(objectName)} ${setup}`);
      expect(listed(lines, 'leftover'), setup).toEqual([]);
      expect(listed(lines, 'check by hand'), setup).toEqual([objectName]);
      expect(total(lines, 'total: check by hand'), setup).toEqual([1, 100]);
      return lines[0].note;
    };

    for (const url of [
      `https://project.example/storage/v1/render/image/public/vehicle-photos/${encoded}?width=200`,
      `https://project.example/storage/v1/object/sign/vehicle-photos/${encoded}?token=abc`,
      `${BASE}${encodeURI(encoded)}`,
      `${BASE}${randomUUID()}/${encodeURI(file)}`,
      `${BASE}${encoded}%FF`,
      name,
    ]) {
      expect(doubted(photo(url)), url).toBe('its file name is in a stored address that does not match exactly');
    }

    for (const odd of ['at-the-root.jpg', 'by-hand/photo.jpg', `${rider.id}/deeper/photo.jpg`, `${rider.id}/.emptyFolderPlaceholder`]) {
      expect(doubted('', odd), odd).toBe('not a path the app makes');
    }

    expect(
      doubted(`${EMPTY_BUCKET}
               insert into storage.objects (bucket_id, name, metadata, created_at, updated_at)
               values ('${BUCKET}', ${text(name)}, '{"size": 100}', null, null);`),
    ).toBe('no stored date');
  });

  test('keeps a photo copied for an open handover off the leftovers, and lists it once the link has expired', () => {
    const newBike = randomUUID();
    const copied = `${randomUUID()}/${newBike}.jpg`;
    const handover = (expires: string) => `
      ${EMPTY_BUCKET} ${object(copied)}
      with book as (insert into public.service_books (vehicle_id) values ('${vehicle}') returning id)
      insert into public.service_book_transfers (book_id, from_user_id, to_email_normalized, token_hash, summary, new_vehicle_id, expires_at)
      select id, '${rider.id}', 'buyer@example.com', repeat('a', 64), '{}', '${newBike}', now() + interval '${expires}' from book;`;

    const open = run(handover('1 day'));
    expect(listed(open, 'leftover')).toEqual([]);
    expect(open[0]).toMatchObject({ result: 'check by hand', path: copied, note: 'copied for a handover that is still open' });
    expect(listed(run(handover('-1 day')), 'leftover')).toEqual([copied]);
  });

  test('calls nothing a leftover for a role that row policies apply to', () => {
    // Riders are refused the handover table outright. Granted it, row policies
    // would hide other riders' bikes instead of failing, which reads as unused.
    const name = `${rider.id}/1_used.jpg`;
    const lines = run(`
      ${EMPTY_BUCKET} ${object(name)}
      grant select on public.service_book_transfers to authenticated;
      select set_config('request.jwt.claims', '{"sub":"${rider.id}","role":"authenticated"}', true);
      set local role authenticated;`);
    expect(listed(lines, 'leftover')).toEqual([]);
    expect(lines[0]).toMatchObject({ path: name, note: 'this role cannot see every row: run it as postgres' });
  });

  test('knows every column that can hold a photo\'s address', () => {
    // A new one has to be read by the query, or ruled out here on purpose:
    // service_attachments names objects in the private service-book bucket.
    const result = runAsPostgres(`
      select c.table_name || '.' || c.column_name
      from information_schema.columns c
      join information_schema.tables t using (table_schema, table_name)
      where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
        and c.column_name ~ '(photo|image|avatar|picture|thumb|media|file|url|path)'
      order by 1;`);
    expect(result.ok, result.stderr).toBe(true);
    expect(result.stdout.split('\n')).toEqual([
      'service_attachments.object_path',
      'service_attachments.thumb_path',
      'sessions.photo_url',
      'vehicles.photo_url',
    ]);
  });
});
