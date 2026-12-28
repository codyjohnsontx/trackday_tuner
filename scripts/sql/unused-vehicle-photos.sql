-- ============================================================================
-- Track Tuner unused bike photos - READ ONLY
-- ============================================================================
-- Which objects in the public `vehicle-photos` bucket no bike uses any more,
-- with their size, so they can be looked at before anyone decides anything.
-- docs/beta-runbook.md, "List stored bike photos nothing uses", is how it is
-- run.
--
-- It is a single SELECT. It performs no DDL, no INSERT/UPDATE/DELETE and no SET
-- ROLE. Unlike schema-inventory.sql beside it, it does read application rows:
-- vehicles.photo_url, sessions.photo_url, the open handovers in
-- service_book_transfers, and the object list in storage.objects.
--
-- THE RESULT IS PRIVATE. A path starts with a rider's account id and ends with
-- the name of the file they picked. Do not paste it into an issue or a pull
-- request.
--
-- What counts as a use. The website stores `getPublicUrl` of the object:
-- `<project>/storage/v1/object/public/vehicle-photos/<path>`, passed through
-- `encodeURI`. The path is read back the way lib/storage-photo-removal.ts does,
-- without a `?` or `#` suffix and percent-decoded, and has to equal the object's
-- name byte for byte, extension and letter case included. It is also tried with
-- the suffix kept, because `encodeURI` leaves `?` and `#` in a file name as they
-- are. The host is not compared: SQL does not know the project's own address,
-- and reading another host as a use only keeps a photo off the list. Any rider's
-- row counts, whoever owns the folder. sessions.photo_url counts too, since a
-- rider can write any address there.
--
-- Output, in this order:
--   leftover         no use found
--   check by hand    a use could not be ruled out; `note` says why
--   total: ...       count and size of each group, always present
--   left out: ...    objects stored or replaced within the last day, counted but
--                    not listed, because an upload may still be on its way to
--                    its bike
-- ============================================================================
with
refs as (
  select photo_url as url from public.vehicles where btrim(photo_url) <> ''
  union
  select photo_url from public.sessions where btrim(photo_url) <> ''
),
-- Everything after the bucket name, with and without a suffix.
tails as (
  select r.url, ltrim(regexp_replace(c.tail, '/+', '/', 'g'), '/') as tail
  from refs r
  cross join lateral (
    select substring(r.url from '/storage/v1/object/public/vehicle-photos/(.*)$') as whole
  ) w
  cross join lateral (values (w.whole), (regexp_replace(w.whole, '[?#].*$', ''))) as c(tail)
  where w.whole is not null
),
-- Percent-decoded to bytes rather than text, so an address holding bytes that
-- are not valid UTF-8 matches nothing instead of stopping the query.
named as (
  select t.url,
         (select string_agg(case when m.part[1] ~ '^%[0-9A-Fa-f]{2}$'
                                 then decode(substr(m.part[1], 2), 'hex')
                                 else convert_to(m.part[1], 'UTF8') end,
                            ''::bytea order by m.n)
          from regexp_matches(t.tail, '%[0-9A-Fa-f]{2}|[^%]+|%', 'g')
               with ordinality as m(part, n)) as name_bytes
  from tails t
),
objects as (
  select o.name,
         convert_to(o.name, 'UTF8') as name_bytes,
         regexp_replace(o.name, '^.*/', '') as file_name,
         case when o.metadata ->> 'size' ~ '^[0-9]+$' then (o.metadata ->> 'size')::bigint end as bytes,
         -- An upload onto an existing path moves updated_at and not created_at.
         greatest(o.created_at, o.updated_at) as stored_at
  from storage.objects o
  where o.bucket_id = 'vehicle-photos'
),
-- Addresses that name no stored object. One of these that still mentions a
-- photo's file name (another endpoint, encoded twice, another folder) is a use
-- this query cannot read, so that photo is a check by hand. Both sides are
-- reduced to letters and digits, which is what survives any encoding.
unread_refs as (
  select lower(regexp_replace(regexp_replace(r.url, '%(25)*[0-9A-Fa-f]{2}', '', 'g'),
                              '[^A-Za-z0-9]', '', 'g')) as squashed
  from refs r
  where not exists (
    select 1 from named n join objects o on o.name_bytes = n.name_bytes where n.url = r.url
  )
),
unused as (
  select o.*,
         case
           when row_security_active('public.vehicles')
             or row_security_active('public.sessions')
             or row_security_active('public.service_book_transfers')
             then 'this role cannot see every row: run it as postgres'
           when o.stored_at is null
             then 'no stored date'
           when o.name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$'
             or o.file_name = '.emptyFolderPlaceholder'
             then 'not a path the app makes'
           -- Accepting a handover copies the photo first, to a file named after
           -- the bike the buyer is about to get.
           when exists (
             select 1 from public.service_book_transfers t
             where t.status = 'pending' and t.expires_at > now()
               and t.new_vehicle_id::text = regexp_replace(o.file_name, '\.[A-Za-z0-9]+$', '')
           ) then 'copied for a handover that is still open'
           when exists (
             select 1 from unread_refs u
             where position(lower(regexp_replace(o.file_name, '[^A-Za-z0-9]', '', 'g')) in u.squashed) > 0
           ) then 'its file name is in a stored address that does not match exactly'
         end as doubt
  from objects o
  where not exists (select 1 from named n where n.name_bytes = o.name_bytes)
),
sorted as (
  select case when u.stored_at > now() - interval '1 day' then 'new'
              when u.doubt is null then 'leftover'
              else 'check by hand' end as kind,
         u.name, u.bytes, u.stored_at, u.doubt
  from unused u
),
lines as (
  select case s.kind when 'leftover' then 1 else 2 end as part,
         s.kind as result, s.name as path, null::bigint as photos, s.bytes,
         to_char(s.stored_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as stored_at_utc,
         s.doubt as note
  from sorted s
  where s.kind <> 'new'

  union all
  select k.part, k.label, null, count(s.kind), coalesce(sum(s.bytes), 0)::bigint, null,
         nullif(concat_ws('; ', k.note,
                          case when count(s.kind) > count(s.bytes)
                               then format('%s with no recorded size', count(s.kind) - count(s.bytes)) end), '')
  from (values
    (3, 'leftover', 'total: leftover', null),
    (4, 'check by hand', 'total: check by hand', null),
    (5, 'new', 'left out: newer than a day', 'not listed above, and no bike names them yet')
  ) as k(part, kind, label, note)
  left join sorted s on s.kind = k.kind
  group by k.part, k.label, k.note
)
select result, path, photos, bytes, pg_size_pretty(bytes) as size, stored_at_utc, note
from lines
order by part, path;
