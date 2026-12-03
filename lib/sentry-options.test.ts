import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Sentry from '@sentry/nextjs';
import type { ErrorEvent } from '@sentry/nextjs';

import { reportError } from '@/lib/monitoring/report-error';
import { sharedSentryOptions } from '@/lib/sentry-options';

type SentryClient = Parameters<typeof Sentry.setCurrentClient>[0];

// Neither SDK 11's `dataCollection` nor SDK 10's `sendDefaultPii: false` before
// it gates all of this on its own: `requestDataIntegration` attaches the request
// body whatever `httpBodies` says, and SDK 10's privacy deny list was
// IP-revealing header names only. Without `beforeSend` an issue would carry
// the rider's Supabase session cookie (access + refresh token), the monitoring
// cron secret, the AI request body holding their free text, and the auth code
// on `/auth/callback`. Four channels, found one at a time, each after the
// previous fix was believed to have closed the problem - so the rule this file
// encodes is that the SDK includes by default and its privacy-named option
// excludes almost nothing.
describe('sharedSentryOptions.beforeSend', () => {
  const beforeSend = (event: ErrorEvent): ErrorEvent =>
    sharedSentryOptions.beforeSend(event);

  const riderRequestEvent = (): ErrorEvent => ({
    type: undefined,
    request: {
      url: 'https://trackdaytuner.app/api/ai/tuning-advice',
      method: 'POST',
      headers: {
        cookie: 'sb-abcdef-auth-token=base64-access-and-refresh-token',
        authorization: 'Bearer the-monitoring-cron-secret',
        'content-type': 'application/json',
      },
      cookies: { 'sb-abcdef-auth-token': 'base64-access-and-refresh-token' },
      data: JSON.stringify({
        question: 'the bike pushes wide on corner exit at Barber',
        symptoms: ['understeer'],
        change_intent: 'softer rear rebound',
      }),
    },
  });

  it('drops the headers, the cookies and the body', () => {
    const sent = beforeSend(riderRequestEvent());

    expect(sent.request).toBeDefined();
    expect(sent.request).not.toHaveProperty('headers');
    expect(sent.request).not.toHaveProperty('cookies');
    expect(sent.request).not.toHaveProperty('data');
  });

  // The point is to drop what authenticates somebody and nothing else: which
  // route 500'd is the first thing an operator needs.
  it('keeps the method and the URL', () => {
    const sent = beforeSend(riderRequestEvent());

    expect(sent.request?.url).toBe('https://trackdaytuner.app/api/ai/tuning-advice');
    expect(sent.request?.method).toBe('POST');
  });

  // `app/auth/callback/route.ts` reads `?code=` and hands it to
  // `exchangeCodeForSession`, and it serves password recovery as well as OAuth
  // sign-in - so that code is an account-takeover credential, and it is still
  // usable when an error interrupts the exchange. `urlQueryParams: false` in
  // `dataCollection` withholds both upstream now; the hook drops them again
  // rather than trust an upstream default to hold across SDK versions, which
  // is exactly what did not hold between SDK 10 and 11.
  it('drops the auth code from the query string and the URL', () => {
    const sent = beforeSend({
      type: undefined,
      request: {
        url: 'https://trackdaytuner.app/auth/callback?code=usable-auth-code&next=/dashboard',
        method: 'GET',
        query_string: 'code=usable-auth-code&next=/dashboard',
      },
    });

    expect(sent.request).not.toHaveProperty('query_string');
    expect(sent.request?.url).toBe('https://trackdaytuner.app/auth/callback');
    expect(JSON.stringify(sent)).not.toContain('usable-auth-code');
  });

  it('strips a fragment as well, and survives a relative url', () => {
    const sent = beforeSend({
      type: undefined,
      request: { url: '/auth/callback?code=secret#fragment', method: 'GET' },
    });

    expect(sent.request?.url).toBe('/auth/callback');
  });

  it('returns an event with no request unchanged', () => {
    const event = {
      type: undefined,
      exception: { values: [{ type: 'MissingKnowledgeIndexError' }] },
    } satisfies ErrorEvent;

    expect(beforeSend(event)).toBe(event);
  });
});

// SDK 11 replaced `sendDefaultPii` with `dataCollection` and resolves it from
// an all-on table that any key left out falls back to - so the table in
// lib/sentry-options.ts has to name every switch. This asks the real client for
// the table it resolved and compares it exactly: a switch the SDK grows later
// fails here, for somebody to decide, instead of quietly collecting.
describe('sharedSentryOptions.dataCollection', () => {
  const clientFor = (options: Record<string, unknown>) =>
    new Sentry.NodeClient({
      integrations: [],
      stackParser: () => [],
      transport: Sentry.makeNodeTransport,
      ...options,
    });

  it('resolves every collection switch off', () => {
    expect(clientFor(sharedSentryOptions).getDataCollectionOptions()).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      // Lines of this app's own source around a stack frame, not rider data.
      frameContextLines: 5,
    });
  });

  // `userInfo` is the switch `beforeSend` cannot stand in for: the integration
  // writes the IP to `user`, not `request`. This drives the real integration.
  const requestFromRiderIp = (): ErrorEvent => ({
    type: undefined,
    sdkProcessingMetadata: {
      ipAddress: '203.0.113.7',
      normalizedRequest: { url: 'https://trackdaytuner.app/api/ai/tuning-advice', method: 'POST' },
    },
  });

  it('attaches no IP address to a server-side event', async () => {
    const sent = await Sentry.requestDataIntegration().processEvent?.(
      requestFromRiderIp(),
      {},
      clientFor(sharedSentryOptions),
    );

    expect(sent?.request?.url).toBe('https://trackdaytuner.app/api/ai/tuning-advice');
    expect(sent?.user).toBeUndefined();
  });

  // The control: at the SDK default the very same request puts the rider's IP
  // on the issue, which is what SDK 10's `sendDefaultPii: false` used to stop.
  it('would attach the IP address at the SDK default', async () => {
    const sent = await Sentry.requestDataIntegration().processEvent?.(
      requestFromRiderIp(),
      {},
      clientFor({}),
    );

    expect(sent?.user?.ip_address).toBe('203.0.113.7');
  });
});

// Breadcrumbs are a channel `beforeSend` never sees: the SDK writes them to the
// isolation scope and merges them onto the event afterwards. The `Console`
// integration is on by default under `@sentry/nextjs`, and `reportError` logs
// its full context before it captures - so without `maxBreadcrumbs: 0` an issue
// carries the rider identifiers that `REPORTABLE_EXTRA_KEYS` withholds from
// `extra`. This drives the real integration and the real `addBreadcrumb`, which
// is the code that reads the option.
describe('sharedSentryOptions and breadcrumbs', () => {
  const originalConsoleError = console.error;

  const startSentry = (options: Record<string, unknown>): void => {
    const client = {
      getOptions: () => options,
      emit: () => {},
      registerCleanup: () => {},
      captureException: () => 'event-id',
    } as unknown as SentryClient;

    Sentry.setCurrentClient(client);
    Sentry.consoleIntegration().setup?.(client);
    Sentry.getIsolationScope().clearBreadcrumbs();
  };

  const logRiderContext = (): void => {
    reportError('ai/day-plan', new Error('sessions read failed'), {
      requestId: 'req-1',
      userId: 'user-uuid',
      vehicleId: 'vehicle-uuid',
      query: 'sessions',
    });
  };

  const collectedBreadcrumbs = (): unknown[] =>
    Sentry.getIsolationScope().getScopeData().breadcrumbs;

  // Silenced once, for the whole file, because the integration patches whatever
  // `console.error` is when it is set up - a per-test spy installed afterwards
  // would replace the patched function and stop the instrumentation running.
  beforeAll(() => {
    console.error = () => {};
  });

  afterAll(() => {
    Sentry.getIsolationScope().clearBreadcrumbs();
    console.error = originalConsoleError;
  });

  it('records no breadcrumb for the context reportError logs', () => {
    startSentry(sharedSentryOptions);

    logRiderContext();

    expect(collectedBreadcrumbs()).toEqual([]);
  });

  // The control: left at the SDK default, the very same call keeps the rider's
  // id and their bike's id on the scope the next event is built from.
  it('would carry the rider identifiers at the SDK default', () => {
    startSentry({});

    logRiderContext();

    expect(JSON.stringify(collectedBreadcrumbs())).toContain('user-uuid');
    expect(JSON.stringify(collectedBreadcrumbs())).toContain('vehicle-uuid');
  });
});
