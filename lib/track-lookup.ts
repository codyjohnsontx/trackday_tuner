/**
 * The one track-name resolver: what a picked id, a typed circuit name or an
 * alias means, which of two same-named rows wins, which tracks are the rider's
 * own, whether they may add another, and whether the name they are giving one
 * is a seeded circuit's already.
 *
 * Each of those rules used to be written more than once - own-track-first three
 * ways, the id/name/alias order twice in the session form alone, the
 * custom-track cap as two database counts and four list counts - so changing
 * any of them meant finding every copy. Each now lives here once, and callers
 * ask rather than restate.
 *
 * What it encodes is CURRENT behaviour, not the rule going forward:
 * docs/adr/0001-what-a-track-is.md decision 8 has the seeded circuit win where
 * the two are the same venue. Not yet rebuilt; the precedence section below is
 * where that change lands.
 *
 * Only `from` is read off a client, so any client acting as the rider will do -
 * the cookie client, a bearer-token client, or a test double - and this module
 * stays free of `@/lib/supabase/server` and the `next/headers` behind it. That
 * is also what lets the session form use the in-memory half.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isAtFreePlanLimit } from '@/lib/plans';
import {
  TRACK_NAME_MATCH_LIMIT,
  findSavedTrackByName,
  trackNameExactPattern,
  trackNameSearchPattern,
  trackNameKey,
} from '@/lib/session-track';
import type { TrackAliasIndex } from '@/lib/track-directory';
import type { Database } from '@/types/supabase';

type TrackQueryClient = Pick<SupabaseClient<Database>, 'from'>;

// ---------------------------------------------------------------------------
// Precedence: the rider's own track before a seeded one.
//
// A rider who logged "Road America" as a custom track before the seed arrived
// sees two rows with that name. Taking whichever came back first would split
// their history across both, so their own row wins, as it does over an alias.
// Superseded by ADR 0001 decision 8 (the seeded circuit wins); this is current
// behaviour, not yet rebuilt.
//
// The rule is stated once, as a rank, and read three ways: in memory
// (`findTrackByName`), as the order a database read comes back in
// (`orderOwnTracksFirst`), and as the point a search can stop early because
// nothing later can outrank what it found (`outranksEveryOtherTrack`).
// ---------------------------------------------------------------------------

/**
 * A track the rider made rather than one seeded for everyone. The seeded ones are
 * shared and read-only; the rest are theirs, and are what the free-plan cap counts.
 */
export function isCustomTrack(track: { is_seeded: boolean }): boolean {
  return !track.is_seeded;
}

/** What the rider reads beside a track of their own in a list. */
export const CUSTOM_TRACK_LABEL = 'Custom';

/** Lower wins. The only place the own-before-seeded order is decided. */
function trackPrecedence(track: { is_seeded: boolean }): number {
  return isCustomTrack(track) ? 0 : 1;
}

/** True when no other track sharing this one's name could be preferred over it. */
export function outranksEveryOtherTrack(track: { is_seeded: boolean }): boolean {
  return trackPrecedence(track) === 0;
}

/**
 * A tracks query ordered by precedence, so a bounded read keeps the rows that
 * would win: `is_seeded` false sorts first, which is `trackPrecedence` in SQL.
 */
function orderOwnTracksFirst<Q extends { order(column: 'is_seeded', options: { ascending: boolean }): Q }>(
  query: Q,
): Q {
  return query.order('is_seeded', { ascending: true });
}

/** The visible track a typed name means, by precedence and then list order. */
export function findTrackByName<T extends { name: string; is_seeded: boolean }>(
  name: string | null | undefined,
  tracks: readonly T[],
): T | null {
  const ranked = [...tracks].sort((a, b) => trackPrecedence(a) - trackPrecedence(b));
  return findSavedTrackByName(name, ranked);
}

/** The circuit an alias names, or null when the name is not one. */
export function findTrackByAlias<T extends { id: string }>(
  name: string | null | undefined,
  aliases: TrackAliasIndex,
  tracks: readonly T[],
): T | null {
  const key = trackNameKey(name);
  if (!key) return null;

  const trackId = aliases[key];
  if (!trackId) return null;

  return tracks.find((track) => track.id === trackId) ?? null;
}

// ---------------------------------------------------------------------------
// Resolution order: a picked id, then the name, then an alias.
//
// Names before aliases is the rule, not an optimisation: a rider who made their
// own track called "Barber" means that one, and an alias consulted first would
// send their session to the seeded Barber Motorsports Park instead.
// ---------------------------------------------------------------------------

/**
 * What to do with a picked id that is not in the list being resolved against.
 *
 * `keep` trusts it: the form's layout picker has always keyed on the id it was
 * handed. `ignore` drops it and resolves the typed text instead, which is what
 * `createSession` does with an id it cannot see - so the form's track-cap
 * prediction judges the name the save will actually resolve. The two differ only
 * for a stale id (a copied setup or restored draft whose track was deleted), and
 * unifying them would change which layouts that rider is offered, so the
 * difference is kept and named rather than folded away.
 */
export type UnlistedTrackId = 'keep' | 'ignore';

/** The track a picked id or typed text names within a list already in memory. */
export function resolveTrackInDirectory<T extends { id: string; name: string; is_seeded: boolean }>(params: {
  trackId: string | null | undefined;
  typed: string | null | undefined;
  tracks: readonly T[];
  aliases: TrackAliasIndex;
  unlistedId: UnlistedTrackId;
}): string | null {
  const { trackId, typed, tracks, aliases } = params;
  if (trackId && (params.unlistedId === 'keep' || tracks.some((track) => track.id === trackId))) {
    return trackId;
  }
  return findTrackByName(typed, tracks)?.id ?? findTrackByAlias(typed, aliases, tracks)?.id ?? null;
}

/**
 * The tracks a rider can reach: the seeded ones plus their own, which is the list
 * the form's picker offers. Written once because the id lookup and the typed-name
 * search have to ask for the same set - an id resolving in a scope the name search
 * does not use is exactly the id/name divergence `resolveSessionTrack` in lib/sessions/create.ts closes.
 */
export function visibleTracksFilter(userId: string): string {
  return `is_seeded.eq.true,created_by.eq.${userId}`;
}

/**
 * What a name lookup found, including the case where it cannot say.
 *
 * `unproven` is the one that matters. A read that failed, and a read that came
 * back full, both leave the question open - and the caller's next move on an open
 * question must not be the insert, because a circuit the rider already has would
 * get a second row and spend one of a free rider's three slots.
 */
export type VisibleTrackLookup =
  | { status: 'found'; track: { id: string; name: string } }
  | { status: 'absent' }
  | { status: 'unproven'; log: string; detail: Record<string, unknown> };

/**
 * Which tracks a database name lookup reads.
 *
 * `visible` is the set a session resolves against: the seeded circuits plus the
 * rider's own, own first. `seeded` is the circuits the app ships and nothing of
 * the rider's - the question the Tracks page asks before it saves a custom track
 * under a name one of them already answers to.
 */
type TrackNameScope = 'visible' | 'seeded';

/** What a lookup answers with; `location` only in the scope whose caller shows it. */
type FoundTrack = { id: string; name: string; location?: string | null };

type TrackRowLookup =
  | { status: 'found'; track: FoundTrack }
  | { status: 'absent' }
  | { status: 'unproven'; log: string; detail: Record<string, unknown> };

/** What each scope calls itself in a log line, so a failed read names who asked. */
const SCOPE_LOG_LABEL: Record<TrackNameScope, { tracks: string; aliases: string }> = {
  visible: { tracks: '[sessions] visible tracks lookup', aliases: '[sessions] track alias lookup' },
  seeded: { tracks: '[tracks] seeded circuit lookup', aliases: '[tracks] seeded circuit alias lookup' },
};

/**
 * The saved track a typed name means, looked for in the database rather than read
 * whole and folded here - the name and then the alias steps of the order above.
 *
 * Two queries, narrowest first. The exact pattern answers a rider retyping a
 * circuit they have logged before and cannot be widened by how the name is
 * spelled, so the ordinary case never depends on the bound at all. Only when that
 * misses does the wildcard pattern go looking for the spellings the fold accepts
 * but `like` does not - doubled spacing, a decomposed accent, a stored row that
 * was never trimmed - and that pattern can be broad enough to match a great many
 * rows.
 *
 * Which is why reaching the limit is `unproven` and not `absent`. The rows come
 * back ordered so the same request cannot answer differently twice, and
 * `findTrackByName` still decides on whatever came back.
 */
async function lookUpTrackByName(
  supabase: TrackQueryClient,
  userId: string,
  typed: string,
  scope: TrackNameScope,
): Promise<TrackRowLookup> {
  const exact = trackNameExactPattern(typed);
  const wildcard = trackNameSearchPattern(typed);
  const patterns = wildcard === exact ? [exact] : [exact, wildcard];
  const label = SCOPE_LOG_LABEL[scope].tracks;
  let outranked: FoundTrack | null = null;

  for (const pattern of patterns) {
    const scoped =
      scope === 'seeded'
        ? supabase.from('tracks').select('id, name, location, is_seeded').eq('is_seeded', true)
        : supabase.from('tracks').select('id, name, is_seeded').or(visibleTracksFilter(userId));
    const { data, error } = await orderOwnTracksFirst(scoped.ilike('name', pattern))
      .order('name', { ascending: true })
      .order('id', { ascending: true })
      .limit(TRACK_NAME_MATCH_LIMIT);

    if (error) {
      return {
        status: 'unproven',
        log: `${label} failed`,
        detail: { userId, error: error.message },
      };
    }

    const rows = (data ?? []) as (FoundTrack & { is_seeded: boolean })[];
    const matched = findTrackByName(typed, rows);
    // Among seeded circuits alone nothing outranks anything, so the first match is the answer.
    if (matched && (scope === 'seeded' || outranksEveryOtherTrack(matched))) {
      return { status: 'found', track: matched };
    }
    // A match a later, wider pattern could still outrank: keep the first one and
    // look on.
    if (matched) outranked ??= matched;

    if (rows.length >= TRACK_NAME_MATCH_LIMIT) {
      return {
        status: 'unproven',
        log: `${label} truncated`,
        detail: { userId, trackName: typed, pattern, limit: TRACK_NAME_MATCH_LIMIT },
      };
    }
  }

  if (outranked) return { status: 'found', track: outranked };

  // Only now the other names the circuit is known by - see the resolution order.
  return lookUpTrackByAlias(supabase, userId, typed, scope);
}

/**
 * The circuit an alias names, under the same bound and the same three answers as
 * the name lookup above.
 *
 * The two patterns and the `unproven` reading are deliberately identical,
 * because the consequence of getting it wrong is identical: a truncated read
 * that answers "absent" creates a second row for a circuit the rider already
 * has. The alias table is small today, and a bound that is never reached is
 * exactly the kind that is quietly wrong later.
 */
async function lookUpTrackByAlias(
  supabase: TrackQueryClient,
  userId: string,
  typed: string,
  scope: TrackNameScope,
): Promise<TrackRowLookup> {
  const exact = trackNameExactPattern(typed);
  const wildcard = trackNameSearchPattern(typed);
  const patterns = wildcard === exact ? [exact] : [exact, wildcard];
  const label = SCOPE_LOG_LABEL[scope].aliases;

  for (const pattern of patterns) {
    const { data, error } = await supabase
      .from('track_aliases')
      .select(scope === 'seeded' ? 'alias, tracks!inner(id, name, location, is_seeded)' : 'alias, tracks!inner(id, name)')
      .ilike('alias', pattern)
      .order('alias', { ascending: true })
      .limit(TRACK_NAME_MATCH_LIMIT);

    if (error) {
      return {
        status: 'unproven',
        log: `${label} failed`,
        detail: { userId, error: error.message },
      };
    }

    const rows = (data ?? []) as unknown as { alias: string; tracks: FoundTrack & { is_seeded?: boolean } }[];
    // Folded on `alias`, then answered with the TRACK's own name - the alias is
    // how the rider found the circuit, not what the circuit is called. Aliases
    // are curated for seeded circuits only; the seeded scope still reads the
    // flag rather than assume no other kind of row can ever carry one.
    const matched = findSavedTrackByName(
      typed,
      rows
        .filter((row) => scope !== 'seeded' || row.tracks.is_seeded === true)
        .map((row) => ({ name: row.alias, track: row.tracks })),
    );
    if (matched) return { status: 'found', track: matched.track };

    if (rows.length >= TRACK_NAME_MATCH_LIMIT) {
      return {
        status: 'unproven',
        log: `${label} truncated`,
        detail: { userId, trackName: typed, pattern, limit: TRACK_NAME_MATCH_LIMIT },
      };
    }
  }

  return { status: 'absent' };
}

/** The saved track a typed name means among the tracks the rider can see - see `lookUpTrackByName`. */
export async function findVisibleTrackByName(
  supabase: TrackQueryClient,
  userId: string,
  typed: string,
): Promise<VisibleTrackLookup> {
  const lookup = await lookUpTrackByName(supabase, userId, typed, 'visible');
  if (lookup.status !== 'found') return lookup;
  return { status: 'found', track: { id: lookup.track.id, name: lookup.track.name } };
}

// ---------------------------------------------------------------------------
// A custom track under a seeded circuit's name.
//
// The Tracks page saved whatever name it was handed, so a rider could add or
// rename a track of their own onto a circuit the app already ships and end up
// with two rows for one place. The session path cannot do that - it links a
// typed name to the row it finds and only creates one when it finds none - so
// this is the question for the two writes that name a custom track directly.
//
// It is a question and not a refusal: the same name can be a different place
// (MotorSport Ranch is in Cresson, Texas, and a rider's may be in Angleton), so
// the rider is shown the circuit, with its location, and decides.
// ---------------------------------------------------------------------------

/** A seeded circuit, with what a rider needs to tell it from a place of their own. */
export type KnownCircuit = { id: string; name: string; location: string | null };

/** What the seeded-circuit check found, including the case where it cannot say. */
export type KnownCircuitLookup =
  | { status: 'found'; circuit: KnownCircuit }
  | { status: 'absent' }
  | { status: 'unproven'; log: string; detail: Record<string, unknown> };

/**
 * The seeded circuit a typed name already means, by name and then by alias.
 *
 * The same lookup a session save runs (`findVisibleTrackByName`), over the
 * seeded circuits alone: the rider's own tracks are left out because a second
 * track of their own under one name is not what this asks about.
 */
export async function findSeededCircuitByName(
  supabase: TrackQueryClient,
  userId: string,
  typed: string,
): Promise<KnownCircuitLookup> {
  const lookup = await lookUpTrackByName(supabase, userId, typed, 'seeded');
  if (lookup.status !== 'found') return lookup;
  const { id, name, location } = lookup.track;
  return { status: 'found', circuit: { id, name, location: location?.trim() || null } };
}

/**
 * What a save of a custom track's name is waiting on the rider for.
 *
 * `known_circuit`: the name is one a seeded circuit answers to. `unchecked`: the
 * lookup could not say either way, and saving on an open question is how the
 * second row gets made, so the rider is asked rather than the check skipped.
 */
export type TrackNameQuestion = { kind: 'known_circuit'; circuit: KnownCircuit } | { kind: 'unchecked' };

/**
 * Whether saving a custom track under `name` has to ask the rider first.
 *
 * `currentName` is the name the track already has when this is a rename: a save
 * that leaves the name the same circuit-name it was is not a new claim on that
 * name, so editing the location of a track that already shares one asks nothing.
 */
export async function askBeforeSavingTrackName(
  supabase: TrackQueryClient,
  userId: string,
  name: string,
  currentName?: string | null,
): Promise<TrackNameQuestion | null> {
  if (currentName != null && trackNameKey(currentName) === trackNameKey(name)) return null;

  const lookup = await findSeededCircuitByName(supabase, userId, name);
  if (lookup.status === 'absent') return null;
  if (lookup.status === 'found') return { kind: 'known_circuit', circuit: lookup.circuit };

  console.error(lookup.log, lookup.detail);
  return { kind: 'unchecked' };
}

/** A circuit with its location, as one phrase: "Road America (Plymouth, Wisconsin)". */
export function describeKnownCircuit(circuit: { name: string; location: string | null }): string {
  return circuit.location ? `${circuit.name} (${circuit.location})` : circuit.name;
}

/** Whether the rider reached the circuit by one of its other names rather than its own. */
function typedAnAlias(typed: string, circuit: { name: string }): boolean {
  return trackNameKey(typed) !== trackNameKey(circuit.name);
}

/**
 * The sentence a save returns alongside a question, for a caller that shows
 * only the error text. It has to stand on its own: nothing was saved, and why.
 */
export function trackNameQuestionMessage(question: TrackNameQuestion, typed: string): string {
  if (question.kind === 'unchecked') {
    return 'Not saved yet: the track list could not be checked for a circuit with this name.';
  }
  const known = describeKnownCircuit(question.circuit);
  return typedAnAlias(typed, question.circuit)
    ? `Not saved yet: "${typed.trim()}" is another name for ${known}, which is already in the track list.`
    : `Not saved yet: ${known} is already in the track list.`;
}

/** The words of the question as the track form shows it. */
export interface TrackNameQuestionCopy {
  title: string;
  body: string;
  /**
   * The answer that saves nothing new: use the known circuit, or check again.
   * `href` is where the known circuit lives; without one the answer is a retry.
   */
  primary: { label: string; href: string | null };
  /** The answer that saves what the rider typed, once, without asking again. */
  keepMine: string;
}

/**
 * What the track form asks, for a new track or a rename.
 *
 * Written here rather than in the component so the two forms, the two kinds of
 * question and the alias case are worded in one place and can be read by a test
 * that has no screen. A rename says what happens to the track being renamed,
 * because "use the other one" is otherwise a promise about its sessions that
 * nothing here keeps: they stay where they are.
 */
export function describeTrackNameQuestion(params: {
  question: TrackNameQuestion;
  typed: string;
  isRename: boolean;
}): TrackNameQuestionCopy {
  const { question, isRename } = params;
  const typed = params.typed.trim();

  if (question.kind === 'unchecked') {
    return {
      title: 'This name could not be checked',
      body: 'The track list could not be checked for a circuit with this name, so nothing is saved yet.',
      primary: { label: 'Check again', href: null },
      keepMine: isRename ? 'Rename mine anyway' : 'Add mine anyway',
    };
  }

  const { circuit } = question;
  const known = describeKnownCircuit(circuit);
  const what = typedAnAlias(typed, circuit)
    ? `"${typed}" is another name for ${known}, a circuit the app already has.`
    : `${known} is a circuit the app already has.`;
  const choice = isRename
    ? 'Use it and your track keeps the name it has now, or rename yours if it is a different place. Sessions already on your track stay on it either way.'
    : 'Use it, or add yours if it is a different place.';

  return {
    title: `${circuit.name} is already in the track list`,
    body: `${what} ${choice}`,
    primary: { label: `Use ${circuit.name}`, href: `/tracks/${circuit.id}` },
    keepMine: isRename ? 'Different place, rename mine anyway' : 'Different place, add mine anyway',
  };
}

// ---------------------------------------------------------------------------
// The custom-track cap: how many tracks of their own a free rider may keep.
// ---------------------------------------------------------------------------

/**
 * Whether the rider can add no more tracks, counted from a list of the tracks
 * they can see - the seeded ones plus their own, so the custom ones in it are
 * exactly the ones the cap counts. A screen's answer as of page load; the write
 * paths count again with `isAtCustomTrackCapInDatabase`.
 */
export function isAtCustomTrackCap(tracks: readonly { is_seeded: boolean }[], hasProAccess: boolean): boolean {
  return isAtFreePlanLimit('tracks', tracks.filter(isCustomTrack).length, hasProAccess);
}

/**
 * The same question asked of the database, just before a track row would be
 * inserted. A pro rider is never counted. A count the read could not give reads
 * as zero - not at the cap - which is how both write paths have always treated it.
 */
export async function isAtCustomTrackCapInDatabase(
  supabase: TrackQueryClient,
  userId: string,
  hasProAccess: boolean,
): Promise<boolean> {
  if (hasProAccess) return false;

  const { count } = await supabase
    .from('tracks')
    .select('id', { count: 'exact', head: true })
    .eq('created_by', userId)
    .eq('is_seeded', false);

  return isAtFreePlanLimit('tracks', count ?? 0, hasProAccess);
}
