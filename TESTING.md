# Testing

## Stack
- Unit tests: Vitest
- Real-database tests: Playwright, no browser, against a local Supabase stack (`tests/db/`)
- E2E tests: Playwright (cross-device profiles)

## Support Matrix
- Primary (merge-blocking): iPhone Safari, Android Chrome
- Secondary (release candidate): iPad Safari, Desktop Chrome/Safari/Edge

## Environment
Playwright loads the same local env files as the app via Next's env loader. Use `.env.local` for normal local runs, or override values in your shell when you need a different test target.

Create `.env.test`-style shell overrides (or export vars in your shell) when needed:

```bash
PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000
E2E_EMAIL=your_test_user_email
E2E_PASSWORD=your_test_user_password
PW_SKIP_WEBSERVER=0
NEXT_PUBLIC_AUTH_GOOGLE_ENABLED=true
NEXT_PUBLIC_AUTH_APPLE_ENABLED=false
NEXT_PUBLIC_APP_URL=http://127.0.0.1:3000
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PRO_MONTHLY_PRICE_ID=price_...
NEXT_PUBLIC_STRIPE_FOUNDER_PROMO_CODE=FOUNDER100
```

`E2E_EMAIL` and `E2E_PASSWORD` are required only for authenticated smoke tests.
Unauthenticated guard tests run without them.
Specs that assert what was persisted, or that seed and clean up their own rows,
also need `SUPABASE_SERVICE_ROLE_KEY` alongside the app's
`NEXT_PUBLIC_SUPABASE_URL`. They reach the database through
`tests/e2e/helpers/supabase.ts` rather than trusting what the screen shows, and
each skips itself with a message naming what it needed the key for, so that
import is the list.
All six device projects sign in as that one account, so any row a spec creates
has to carry a per-run identifier. A fixed track name or sag label lets one
project's cleanup delete a row another project is still using, and
`sessions.track_id` is `ON DELETE SET NULL`, so that rewrites the other run's
data instead of failing it. The identifier has to carry the Playwright *project*
as well as the worker: `workerIndex` repeats across the six device projects, so
two of them can otherwise agree on one. Build it with `runResourceId(testInfo)`
from `tests/e2e/helpers/run-id.ts`, and scope the spec's cleanup to it.
That account also has to be on the **Pro** tier. These specs create a vehicle, a
custom track and sessions per run across parallel device projects, and every
free-plan cap in `lib/plans.ts` sits below what six projects need at once. Each
one fails a spec for a reason that has nothing to do with what is under test: at
the vehicle and session caps `/garage/new` and `/sessions/new` serve
`PlanLimitNotice` instead of the form, so the spec times out looking for a field
that was never rendered, and at the track cap resolution falls back to a
name-only session, so the `track_id` and track-row assertions fail.
`tests/e2e/signup-creates-profile.spec.ts` and
`tests/e2e/vehicle-photo-upload.spec.ts` stand outside both of those, because each
signs up its own throwaway rider rather than using that account. Both need
`NEXT_PUBLIC_SUPABASE_ANON_KEY` as well as the service-role key - the first reads
the new rider's `profiles` row back under their own session, the second uploads
as the rider and as nobody - and both need `BETA_INVITE_ONLY=false`, because with
invite-only on the form posts to `/api/beta/signup` rather than signing up through
GoTrue. Each skips without any of them. For the signup spec that last gate is the
point: `/api/beta/signup` is the `profiles` writer that always worked, so the spec
would exercise the wrong path entirely instead of the GoTrue signup whose trigger
it exists to guard. For the photo spec it is only how a throwaway rider is made;
the bucket it guards is the same either way, and a rider with no vehicles is what
keeps the free-plan vehicle cap out of the result. That spec also needs the stack
to have been built with the `[storage.buckets.vehicle-photos]` block in
`supabase/config.toml` - `supabase start` or `db reset` since it was added - which
is exactly what it exists to prove.
`tests/e2e/profile-entitlement-columns.spec.ts` also makes its own throwaway
rider, through the admin API rather than the form, so it needs the anon and
service-role keys and nothing else: no `BETA_INVITE_ONLY`, no signed-in account,
and no dev server, because it never opens a page - it sends the Data API the
request a rider would use to set their own `tier` and asserts the refusal. That
is what makes it runnable against any stack, including the hosted project after
the grants block in `docs/beta-runbook.md` has been applied there. Playwright
still starts `next dev` for it unless `PW_SKIP_WEBSERVER=1` is set, which is why
the runbook's command sets it.
`tests/e2e/ai-question-purge.spec.ts` has the same shape and needs the same: eight
throwaway riders made through the admin API, the anon and service-role keys, and
no dev server. It needs `20260924001700` applied, so it fails rather than skips on
a stack without it.
`tests/e2e/ai-question-history.spec.ts` makes its own throwaway riders too, and
signs them in through the form, so it needs the service-role key and a running
app but no shared account. It plants text only after a rider has answered the
notice, because the purge spec runs the global purge alongside it and rightly
clears anything written before that.
`tests/e2e/ai-replay-export.spec.ts` runs `npm run ai:export-replay` itself, so it
needs the service-role key and no dev server; its check that the view is closed
to the Data API also needs the anon key and skips without it. It needs
`20260927002000` applied, so it fails rather than skips on a stack without it.
`tests/e2e/plan-limit-gate.spec.ts` makes one too, for the opposite reason to all
of them: what it tests is a rider the free-plan caps can reach, which the Pro
account never is. That rider is created through the admin API and seeded to the
session limit, so the spec needs the service-role key and a running app, but no
anon key and no `BETA_INVITE_ONLY`. Its second half is a different subject - that
a tap at the middle of "Save Session" reaches the button rather than the floating
nav - and drives the shared account like everything else, so that half also skips
without `E2E_EMAIL` and `E2E_PASSWORD`.
`tests/e2e/session-track-cap-notice.spec.ts` makes one for the same reason, seeded
to the custom-track limit instead, and needs the same: the service-role key and a
running app.
`tests/e2e/session-laps-stale-read-guard.spec.ts` makes one through the admin API
as well. `replace_session_laps` is `security invoker` and checks `auth.uid()`, so
its calls have to carry a real session, and the laps it plants must not land in
the shared account other specs read. It needs the service-role key and
`NEXT_PUBLIC_SUPABASE_ANON_KEY`, no `E2E_EMAIL`, `E2E_PASSWORD` or
`BETA_INVITE_ONLY`, and a running app only for its last test - the one thing here
a browser has to settle, that clearing every lap in the editor asks first. It is
also the one spec that needs a particular migration applied: the guard its other
ten tests assert is `20260903001500`, so a stack rebuilt without it fails the
spec rather than skipping it - on `20260901001400` alone the calls naming
`p_expected_laps` get `PGRST202` instead. Two of those ten are the equal-count
saves a count comparison lets through, and they were watched failing against one
wearing this same signature.
`tests/e2e/session-delete.spec.ts`, `tests/e2e/vehicle-delete.spec.ts`,
`tests/e2e/track-recent-sessions.spec.ts`, `tests/e2e/track-name-question.spec.ts` and
`tests/e2e/session-lap-visibility.spec.ts` each sign in as a throwaway rider from
`createThrowawayRider` (`tests/e2e/helpers/throwaway-rider.ts`), because they
count or delete rows and the shared account is signed into by six projects at
once. They need the service-role key and a running app, no `E2E_EMAIL`,
`E2E_PASSWORD` or `BETA_INVITE_ONLY`; the lap-visibility spec also needs
`NEXT_PUBLIC_SUPABASE_ANON_KEY`, because it saves its laps through
`replace_session_laps` as the rider.
`tests/e2e/session-photo-delete.spec.ts` has the same shape and needs the same,
plus a stack built with the `[storage.buckets.session-photos]` block and
`20260926002000` and `20260926002100` applied - `supabase start` or `db reset`
since they were added. It fails rather than skips without them.
`tests/e2e/vehicle-photo-change.spec.ts` has the same shape too, and needs the
`[storage.buckets.vehicle-photos]` block instead.
`tests/e2e/service-book-entry.spec.ts` has the same shape too, and needs the
service book migrations through `20261013000300` (`save_service_entry`) applied.
`tests/e2e/service-book-due.spec.ts` needs the same, and logs its session
through the real form: a bike whose oil is one short session from overdue,
the notice on the session page, the chips on the garage card and the
dashboard, the rider weighting the day to nothing, and a snooze from the book.
`tests/e2e/service-book-attachments.spec.ts` has the same shape and also needs
`NEXT_PUBLIC_SUPABASE_ANON_KEY`, `20261014000400` applied and the private
`service-book` bucket from `[storage.buckets.service-book]`, which `supabase
start` or `db reset` seeds; without the bucket every upload fails rather than
skipping.
`tests/e2e/service-book-handover.spec.ts` needs the same plus `20261017000600`
applied, and signs in a second throwaway rider as the buyer to accept the
handover through the buyer's client.
`tests/e2e/service-book-handover-buyer.spec.ts` makes two throwaway riders, a seller
and a buyer, plus a third who was sent nothing. It needs the service-role key,
`NEXT_PUBLIC_SUPABASE_ANON_KEY`, `20261017000600` applied and the
`service-book`, `session-photos` and `vehicle-photos` buckets seeded, since
accept copies the seller's receipts and photos.
Set `PW_SKIP_WEBSERVER=1` if you already have the app running and want Playwright to reuse it.

`next dev` rebuilds `request.url` with `localhost` whatever `Host` arrived, so a
redirect out of a route handler lands on a different origin - and a different
cookie scope - than the `127.0.0.1` the suite drives, and the browser arrives
without the cookies that redirect just set. "Local Run" in `docs/local-development.md` describes the
same hop from the operator's side, walking a recovery link by hand. A spec that
follows one has to re-enter on the base origin before it can see them again, and
should assert on the path rather than the whole URL;
`tests/e2e/demo-reset-password.spec.ts` has the shape. A deployed build uses the
forwarded host and does not hop, so this is local-only.

## Install browser runtime
```bash
npx playwright install
```

## Run tests
```bash
npm run test:unit
npm run test:db    # needs a local Supabase stack - see "Real-database tests"
npm run test:e2e
```

By default, `npm run test:e2e` skips in CI unless explicitly enabled.
- Force E2E in CI: `RUN_E2E=1 npm run test:e2e`
- Skip E2E anywhere: `SKIP_E2E=1 npm run test:e2e`

Arguments after `--` reach Playwright, e.g.
`npm run test:e2e -- --project=iphone-safari --project=android-chrome`.

### E2E in CI
The `e2e` job in `.github/workflows/ci.yml` runs the suite on every pull request
and push to `main`, on the two merge-blocking projects in the support matrix.
A manual `workflow_dispatch` with `all_devices` runs all six. It uses no hosted
project and no secret:

1. `npx supabase start` builds a stack from `supabase/migrations/` inside the
   runner, as the `db` job does, and its local keys replace the placeholders.
2. `node scripts/seed-e2e-accounts.mjs` makes the shared Pro account (with a
   standing vehicle and session) and the free-tier fixture, and prints
   `E2E_EMAIL`, `E2E_PASSWORD` and the `E2E_FREE_*` variables for `$GITHUB_ENV`.
   It refuses any non-loopback Supabase URL.
3. `npm run build`, then Playwright serves it: under `CI`, `playwright.config.ts`
   runs `next start` rather than `next dev`.
4. The suite itself runs inside `mcr.microsoft.com/playwright`, pinned to the
   locked `@playwright/test` version, with `--network host` so `127.0.0.1` is
   still the runner. The image carries the browsers and their system
   libraries, so no pull-request run downloads them; an `all_devices`
   dispatch still installs Microsoft Edge, which the image lacks. Upgrading
   Playwright means bumping `PLAYWRIGHT_IMAGE` in the workflow too, and the
   step fails if they differ.

`BETA_INVITE_ONLY=false` there, so the signup specs run. No spec reaches a
model: the AI specs assert refusals that happen before one is called, and the
job sets `OPENAI_BASE_URL` to a closed local port so a spec that did would fail
rather than leave the runner. To run the same thing locally, start a stack
(see "Real-database tests"), export its three keys, run the seed script and
export what it prints, build, and run with `CI=true RUN_E2E=1`.

The CI app is served over plain `http://127.0.0.1`, and a production build sets
the demo cookie `Secure`. Playwright's WebKit stores that cookie but never sends
it back over http, so `tests/e2e/demo-reset-password.spec.ts` skips itself on
WebKit when the server sets it `Secure`; Chromium runs it.

Watch mode for units:
```bash
npm run test:unit:watch
```

Interactive Playwright UI:
```bash
npm run test:e2e:ui
```

Run a specific device profile:
```bash
npx playwright test --project=iphone-safari
npx playwright test --project=android-chrome
npx playwright test --project=ipad-safari
```

## Real-database tests
`tests/db/` holds specs that sign riders in with the anon key and call the
database - or the server code that reads and writes it - as them, then read
what was stored back through the service role. They need no browser, dev server or
`E2E_*` account, only a stack built from `supabase/migrations/`:

```bash
npx supabase start
eval "$(npx supabase status -o env --override-name api.url=NEXT_PUBLIC_SUPABASE_URL \
  --override-name auth.anon_key=NEXT_PUBLIC_SUPABASE_ANON_KEY \
  --override-name auth.service_role_key=SUPABASE_SERVICE_ROLE_KEY)"
export NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY SUPABASE_SERVICE_ROLE_KEY
npm run test:db
```

CI runs exactly this on every pull request (the `db` job in
`.github/workflows/ci.yml`). `playwright.db.config.ts` refuses to start without
those three variables rather than letting every spec skip, because a skipped
suite reports green, and refuses a `NEXT_PUBLIC_SUPABASE_URL` whose host is not
loopback, because the specs create and delete Auth users with the service role
and the config also loads `.env.local`. A stack missing a migration the specs
assert fails them.

- `create-session.spec.ts` saves sessions through `createSessionForUser`, the
  one writer the website form's server action and the phone's route share:
  track, alias and layout resolution, the vehicle check, the free-plan cap -
  including two saves racing at one short of it, and a scheduled pair where the
  refused save created the track the winner used - the track take-back
  leaving a track another rider's session references, atomicity, and change
  records. The fault paths a real database cannot produce on cue stay in
  `lib/actions/sessions.test.ts`.
- `create-session-with-laps.spec.ts` calls `create_session_with_laps`
  (`20260927002200`, `20260928002300`) directly, as throwaway riders and as
  nobody: atomicity, concurrent calls on one id, late replays, deleted-session
  tombstones, the `sessions` ownership policies, the execute grant, and the cap
  at every entitlement case `resolveUserAccess` distinguishes - the behavioural
  pin that the SQL cap and entitlement match `lib/plans.ts` and `lib/access.ts`.
  The mobile route's unit suite fakes that function, so this spec is the only
  one that exercises the real transaction, RLS, grants and error codes.
- `unverified-identity-link.spec.ts` pins the `auth.identities` trigger
  (`20261004002700`) that refuses an external sign-in with an unverified email,
  whether it would join an existing account or start a new one. The Data API cannot write `auth`, so it writes
  the identity row the way GoTrue does - as `supabase_auth_admin`, through `psql`
  inside the stack's database container (`tests/db/helpers/auth-database.ts`),
  which needs Docker and the container `supabase_db_<project_id>`.
- `hosted-grants-functions.spec.ts` runs the function check of the hosted grants
  in `docs/beta-runbook.md` as written there, through the same `psql` helper:
  both functions decided, each one dropped, and each one with its execute
  privilege changed, every change rolled back.
- `unused-vehicle-photos.spec.ts` runs `scripts/sql/unused-vehicle-photos.sql`
  through the same helper, in a read-only transaction: used, replaced and
  deleted bikes' photos, new uploads, file names uploaded through the storage
  API, addresses it cannot read, open handovers and an empty bucket.
- `relink-legacy-session-tracks.spec.ts` calls `relink_legacy_session_tracks`
  (`20261004002800`) with the service role over legacy rows it writes straight
  to `sessions`: a name or alias linked to its circuit, a name over an alias, a
  name matching both an own track and a seeded circuit (by name or alias), an
  ambiguous name and an unmatched one left alone and reported, an
  already-linked session untouched, a second run changing nothing, and no Data
  API role able to call it. Every call is scoped to the spec's own rider, since
  an unscoped run would relink other specs' sessions.

## Auth redirect setup checklist (Supabase)

`/auth/callback` is not OAuth-only. Password recovery links land there too,
carrying `?next=/reset-password`, so this checklist applies even when every OAuth
provider is disabled - without it a rider clicking a reset link is sent back to
the site URL instead of the reset form.

- Add redirect URLs:
  - `http://127.0.0.1:3000/auth/callback`
  - `http://localhost:3000/auth/callback`
  - `https://<your-vercel-domain>/auth/callback`
- Set `Site URL` per environment so Supabase redirects correctly.

For OAuth specifically:
- Enable Google and Apple providers in `Supabase Dashboard -> Auth -> Providers`.
- Configure each provider's client credentials in Supabase.
- With "Confirm email" off, GoTrue links a provider sign-in into the account
  holding its address even when the provider says the email is unverified;
  `20261004002700` refuses every unverified external identity. See "Refuse
  unverified Google sign-ins, by hand" in `docs/beta-runbook.md`.

## Stripe billing setup checklist
- Create one recurring monthly Pro price in Stripe at `$2.99` and set `STRIPE_PRO_MONTHLY_PRICE_ID`.
- Create a Stripe coupon for founders:
  - Amount off: `$1.00`
  - Duration: `forever`
- Create a promotion code linked to that coupon:
  - Code: `FOUNDER100` (or your custom code)
  - Max redemptions: `100`
- Set `NEXT_PUBLIC_STRIPE_FOUNDER_PROMO_CODE` to match your public code.
- Set server env vars: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`.
- Ensure `NEXT_PUBLIC_APP_URL` matches your active local/web environment.
- Start webhook forwarding locally:
```bash
stripe listen --forward-to http://127.0.0.1:3000/api/stripe/webhook
```
- Copy the printed webhook signing secret into `STRIPE_WEBHOOK_SECRET`.
- Trigger sample events:
```bash
stripe trigger checkout.session.completed
stripe trigger customer.subscription.updated
```

Founder promo verification:
- Open Checkout and apply `FOUNDER100`; total should reflect `$1.99/mo`.
- Remove promo code; base pricing should show `$2.99/mo`.
- After 100 redemptions, Stripe should reject the code and keep base price active.

## Cross-Device Release Checklist
- Touch targets for primary actions are `>= 44px`.
- No horizontal overflow at: `360x800`, `390x844`, `768x1024`, `1366x768`.
- Bottom nav and sticky actions remain visible and tappable on phones.
- Form input modes are correct (email/numeric/time/date where applicable).
- Inline validation messages are visible without layout breakage.
- Primary matrix smoke tests pass:
  - `npx playwright test --project=iphone-safari`
  - `npx playwright test --project=android-chrome`
- Secondary matrix smoke sweep passes before release candidate:
  - `npx playwright test --project=ipad-safari`
  - `npx playwright test --project=desktop-chrome`
  - `npx playwright test --project=desktop-safari`
  - `npx playwright test --project=desktop-edge`
- Manual real-device quick pass (5-10 min):
  - iPhone Safari
  - Android Chrome
