/**
 * The Sentry settings the server, edge and client initialisers share.
 *
 * The DSN is `NEXT_PUBLIC_SENTRY_DSN` in all three. A DSN is not a secret - it
 * ships in the client bundle by design - and one name means one thing to set in
 * Vercel rather than three that can disagree.
 *
 * With no DSN nothing is initialised at all: `next build` in CI, `next dev` and
 * anyone's local checkout run with error tracking simply off, rather than with
 * an SDK trying to reach a project that does not exist.
 */
import type * as SentryTypes from '@sentry/nextjs';
import type { ErrorEvent } from '@sentry/nextjs';

/**
 * Exactly what `Sentry.init` accepts - the union of the browser, Node and edge
 * option contracts - so `satisfies` below checks these option NAMES against all
 * three runtimes this object is passed to.
 *
 * `as const` alone narrows the values and validates nothing: a misspelled option
 * would compile and be silently ignored by the SDK. That is not a style point
 * here, because `beforeSend` is what keeps the rider's session cookie and free
 * text out of Sentry - a typo in that key would be a privacy regression that
 * looks exactly like working code.
 */
type SentryInitOptions = Parameters<typeof SentryTypes.init>[0];
type SentryDataCollection = NonNullable<SentryInitOptions['dataCollection']>;

const SENTRY_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN;

/**
 * Every data collection switch the SDK has, off. The reasoning is on
 * `dataCollection` in `sharedSentryOptions` below; this is a separate constant
 * so `satisfies` checks the switch NAMES against the SDK's own list and the
 * test can compare the resolved table against the SDK's.
 */
const collectNothing = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
} satisfies SentryDataCollection;

export const sentryEnabled = Boolean(SENTRY_DSN);

export const sharedSentryOptions = {
  dsn: SENTRY_DSN,
  environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.NODE_ENV,
  // There is deliberately no `tracesSampleRate`: tracing is excluded from the
  // bundle by `__SENTRY_TRACING__` in `compiler.define` in next.config.ts,
  // where the reasoning lives. Setting a rate here would only
  // ship an option nothing reads.

  // Session Replay is never added as an integration, so nothing records what a
  // rider types.
  //
  // `dataCollection` is SDK 11's replacement for `sendDefaultPii`, and its
  // defaults are the opposite of what that name promised: with the key absent,
  // every switch in `collectNothing` resolves to "collect" - the rider's IP on
  // every event (`userInfo`, which also sets the browser SDK's `infer_ip` to
  // `auto`), cookies, request and response headers, request and response
  // bodies, query strings, the prompt text sent to and returned by OpenAI, and
  // database query parameters. `resolveDataCollectionOptions` starts from that
  // all-on table and overlays only the keys named, so a key left out is a key
  // turned on. That is why every switch is listed and off, and why
  // `lib/sentry-options.test.ts` compares the table the SDK resolves against
  // this one exactly: a switch the SDK grows later shows up there as a failing
  // test, for somebody to decide, instead of as a new field quietly collected.
  //
  // `userInfo: false` is the one that keeps SDK 10's behaviour: it is what kept
  // the IP off an issue, and it is the one thing here `beforeSend` below does
  // not reach, because the IP is written to `user`, not `request`.
  // `stackFrameVariables` is off even though the local variables integration is
  // opt-in (`includeLocalVariables`, never set): a catch block on the AI routes
  // holds the rider's free text in its locals, and a default can flip.
  //
  // What this does NOT do is gate the request body on the event path:
  // `requestDataIntegration` attaches `request.data` whatever `httpBodies`
  // says (its own `include.data` defaults to true). `beforeSend` below is the
  // enforcement for that and for everything else under `request`; this table
  // is the layer above it, not a replacement for it.
  dataCollection: collectNothing,

  // Breadcrumbs are off entirely, and that is the second half of the boundary
  // rather than a tidiness setting. The SDK collects them on a channel
  // `beforeSend` never sees - `addBreadcrumb` writes them to the isolation
  // scope and `applyScopeDataToEvent` merges them onto the event - and two of
  // the default integrations feed it rider data:
  //
  // - `Console` records every `console.*` call, keeping the formatted message
  //   AND the raw arguments. `reportError` logs its full context before it
  //   captures, so an issue would carry the `userId`, `vehicleId`, `sessionId`
  //   and `requestId` that `REPORTABLE_EXTRA_KEYS` in
  //   lib/monitoring/report-error.ts exists to withhold - and every other
  //   `console.error` in this app besides, including the rider's email address
  //   from app/api/beta/signup/route.ts.
  // - `Http` records outgoing requests with `http.query`, and a PostgREST read
  //   carries `user_id=eq.<uuid>` there.
  //
  // Zero rather than a category filter: the channel is what leaks, so it is the
  // channel that goes, and nothing has to be re-judged when the SDK grows a new
  // breadcrumb source. `addBreadcrumb` returns before it builds one at all.
  //
  // Both producers above are SERVER-side, and this object is one object:
  // instrumentation-client.ts passes it to the BROWSER `Sentry.init` too, where
  // `breadcrumbsIntegration` is a default. So the browser pays a cost the
  // reasoning above does not argue for, and it is a real one. On the server
  // `console.error` still writes the whole context to Vercel's logs and the log
  // drain, which are first-party; in a rider's browser nothing records
  // anything at all - a drain carries build, function and edge logs only, so
  // Sentry is the sole channel that sees a client-side failure. A React error
  // on /sessions/new therefore arrives with its stack and no `navigation` or
  // `ui.click` trail showing which route the rider came from or what they
  // pressed.
  //
  // That is accepted rather than unnoticed: a blanket zero is the safer
  // default, and narrowing it means a second, client-only options path with a
  // privacy surface of its own. If the missing trail ever costs more than it
  // saves, the thing to reach for is a client `beforeBreadcrumb` keeping
  // `navigation` and `ui.click` while dropping `console` and `fetch`/`xhr` -
  // not raising this number.
  maxBreadcrumbs: 0,

  // `beforeSend` is what enforces the rest of it, and it drops all four:
  //
  // - `headers` carries `cookie` and `authorization`. Under `@supabase/ssr` the
  //   `sb-<ref>-auth-token` cookie is base64 JSON holding the access token AND
  //   the refresh token, so one issue would be a credential that mints sessions
  //   for that rider until it is revoked; `/api/monitoring/ai-health` carries
  //   `Authorization: Bearer $MONITORING_CRON_SECRET`. Both reach an event
  //   through `onRequestError` (instrumentation.ts) and through every
  //   `reportError` call on the Node runtime.
  // - `cookies` is the same session cookie again, parsed into a second field.
  // - `data` is the request body: on the AI routes, the rider's question,
  //   symptoms and change intent - the free text the prompt pipeline already
  //   treats as untrusted, see the `<user_data>` handling in lib/rag/prompt.ts.
  // - `query_string`, and the search part of `url`, carry a credential on one
  //   route: `app/auth/callback/route.ts` reads `?code=` and hands it to
  //   `exchangeCodeForSession`, and that route serves password recovery as well
  //   as OAuth sign-in, so an error there would ship a still-usable
  //   account-takeover code. `urlQueryParams: false` above now withholds both
  //   upstream (measured: the integration drops `query_string` and strips the
  //   search part of `url`), and this hook drops them again, because a hook
  //   that strips credentials is not allowed to depend on an upstream default
  //   holding across SDK versions - the one that held them off under SDK 10
  //   was removed in SDK 11.
  //
  // Headers go wholesale rather than by blanking `cookie`, `set-cookie` and
  // `authorization` by name, because a deny list of sensitive header names is
  // exactly what failed here: the SDK shipped one and `cookie` was not on it. A
  // header worth keeping should be re-added by name as an allow list, as a
  // decision somebody makes on purpose. What survives is the error, the stack,
  // the method, and the URL with its search part removed - enough to name the
  // route that failed and nothing that authenticates anybody.
  //
  // The pattern behind all four is the one to carry forward: this SDK collects
  // by DEFAULT, and an option named for privacy gates less than its name says.
  // Assume a new field is included until you have read the code that excludes
  // it. Keeping the hook here covers server, edge and client from one place.
  beforeSend(event: ErrorEvent): ErrorEvent {
    if (event.request) {
      delete event.request.headers;
      delete event.request.cookies;
      delete event.request.data;
      delete event.request.query_string;
      if (typeof event.request.url === 'string') {
        // Split rather than `new URL()`: this must never throw inside the hook
        // that strips credentials, and a relative or malformed url would.
        event.request.url = event.request.url.split('#')[0].split('?')[0];
      }
    }
    return event;
  },
} as const satisfies SentryInitOptions;
