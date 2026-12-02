import { AsyncLocalStorage } from 'node:async_hooks';
import Module from 'node:module';
import path from 'node:path';
import { expect } from '@playwright/test';
import { createServerClient } from '@supabase/ssr';
import type { ThrowawayRider } from '@/tests/e2e/helpers/throwaway-rider';

/**
 * Lets a real-database spec call the app's server code as Next runs it: a
 * server action or a server-only module, unchanged, reading the rider from
 * their auth cookies through `@/lib/supabase/server`, `getRealUser` and
 * `isDemoMode`, exactly as a page request does.
 *
 * Outside Next, two imports do not load: `next/headers`' `cookies()` throws
 * without a request in flight, and `server-only` resolves only under Next's
 * bundler. This replaces those two module names, and nothing else, for the rest
 * of the worker: `cookies()` answers from the cookie jar of whichever request
 * `asRequest` is running, and `server-only` is empty. Everything below them -
 * the Supabase clients, RLS, the service role, `reportError` - is the real code
 * against the local stack.
 *
 * Import this before anything that imports `next/headers` or `server-only`: a
 * module already loaded keeps the real one, and installing refuses to run then
 * rather than letting a spec call the server code as nobody.
 */

export type CookieJar = Map<string, string>;

interface CookieStore {
  get(name: string): { name: string; value: string } | undefined;
  getAll(): { name: string; value: string }[];
  has(name: string): boolean;
  set(name: string, value: string): void;
  delete(name: string): void;
}

const currentRequest = new AsyncLocalStorage<CookieJar>();

function cookieStore(jar: CookieJar): CookieStore {
  return {
    get: (name) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    has: (name) => jar.has(name),
    set: (name, value) => void jar.set(name, value),
    delete: (name) => void jar.delete(name),
  };
}

function outsideRequest(api: string): never {
  // Next's own wording, so a call outside `asRequest` reads as it would in the app.
  throw new Error(`\`${api}\` was called outside a request scope.`);
}

const STUBS: Record<string, Record<string, unknown>> = {
  'next/headers': {
    cookies: async () => {
      const jar = currentRequest.getStore();
      return jar ? cookieStore(jar) : outsideRequest('cookies');
    },
    headers: async () => (currentRequest.getStore() ? new Headers() : outsideRequest('headers')),
    draftMode: async () => (currentRequest.getStore() ? { isEnabled: false } : outsideRequest('draftMode')),
  },
  'server-only': {},
};

type Resolve = (request: string, ...rest: unknown[]) => string;
const loader = Module as unknown as { _resolveFilename: Resolve; _cache: Record<string, Module> };
const INSTALLED = Symbol.for('trackday.tests.db.next-request');

function install() {
  if ((globalThis as Record<symbol, unknown>)[INSTALLED]) return;
  const original = loader._resolveFilename;
  for (const name of Object.keys(STUBS)) {
    let real: string | null = null;
    try {
      real = original.call(Module, name, module);
    } catch {
      // `server-only` is not installed on its own; nothing can have loaded it.
    }
    if (real && loader._cache[real]) {
      throw new Error(`tests/db/helpers/next-request must be imported before anything that loads ${name}.`);
    }
  }
  const stubFiles: Record<string, string> = {};
  for (const [name, exports] of Object.entries(STUBS)) {
    const filename = path.join(__dirname, `.stub-${name.replace(/\W/g, '-')}.js`);
    const stub = new Module(filename);
    stub.filename = filename;
    stub.exports = exports;
    stub.loaded = true;
    loader._cache[filename] = stub;
    stubFiles[name] = filename;
  }
  loader._resolveFilename = function resolveWithStubs(request: string, ...rest: unknown[]) {
    return stubFiles[request] ?? original.call(this, request, ...rest);
  };
  (globalThis as Record<symbol, unknown>)[INSTALLED] = true;
}

install();

/** Runs `work` as one request carrying `jar`'s cookies, as the browser would send them. */
export function asRequest<T>(jar: CookieJar, work: () => Promise<T>): Promise<T> {
  return currentRequest.run(jar, work);
}

/** A request with no cookies: nobody signed in, not in the demo. */
export function asNobody<T>(work: () => Promise<T>): Promise<T> {
  return asRequest(new Map(), work);
}

/**
 * The auth cookies a browser holds once `rider` signs in on the website: the
 * same `@supabase/ssr` client the app uses writes them, so the app's server
 * client reads them back as it would a real session.
 */
export async function signInCookies(rider: ThrowawayRider): Promise<CookieJar> {
  const jar: CookieJar = new Map();
  const client = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => {
        for (const { name, value, options } of cookies) {
          if (!value || options?.maxAge === 0) jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });
  const { error } = await client.auth.signInWithPassword({ email: rider.email, password: rider.password });
  expect(error, error?.message).toBeNull();
  expect([...jar.keys()].some((name) => name.startsWith('sb-') && name.includes('auth-token')), 'the sign-in wrote no auth cookie').toBe(true);
  return jar;
}
