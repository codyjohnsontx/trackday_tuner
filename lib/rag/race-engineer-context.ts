import type { createClient } from '@/lib/supabase/server';
import { sessionsMatchTrack } from '@/lib/session-compare';
import { readStoredSessions, storedLeafText } from '@/lib/stored-session';
import type {
  AiRecommendation,
  Json,
  RaceEngineerMemory,
  Session,
  SessionEnvironment,
  SessionFeedback,
  TelemetrySummary,
} from '@/types';

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

export interface ScoredSession {
  session: Session;
  score: number;
  reasons: string[];
  environment: SessionEnvironment | null;
}

/**
 * A feedback row as a prompt reads it, with whether the session it is on came
 * with the bike at handover (`copied_from_session_id`, 20261017000600). Accept
 * copies the seller's outcomes into the buyer's rows and a feedback row carries
 * no mark of its own, so the mark is read off its session
 * (`markFeedbackFromCopiedSessions`).
 */
export type ContextFeedback = SessionFeedback & { came_with_the_bike: boolean };

export interface RaceEngineerContext {
  similarSessions: ScoredSession[];
  sessionEnvironment: SessionEnvironment | null;
  recentFeedback: ContextFeedback[];
  recentRecommendations: AiRecommendation[];
  memory: RaceEngineerMemory | null;
  telemetrySummary: TelemetrySummary | null;
  dayTrend: string;
  dataUsed: {
    manual: boolean;
    weather: boolean;
    history: boolean;
    feedback: boolean;
    lap_data: boolean;
    telemetry: boolean;
  };
}

export interface RaceEngineerContextInput {
  userId: string;
  session: Session;
}

/**
 * The text of one setup leaf, over what the column can actually hold.
 *
 * `sessions.tires` and `sessions.suspension` are shape-unconstrained `jsonb`
 * that `createSession` inserts verbatim, so a leaf the TypeScript type calls a
 * `string` is a claim about the code that wrote the row, not about the row that
 * comes back. `normalize` and `parseNumber` reached `.trim()` and `.match()` on
 * it unguarded, so a saved pressure or rebound of the JSON number 5 threw
 * inside both AI routes' error boundaries - the same crash, one module earlier
 * than `formatValue`, and reached before it on every request.
 *
 * The rule is `storedLeafText` (`lib/stored-session.ts`), which `formatValue`
 * in `lib/rag/prompt.ts` and the session screens read too: a finite number is
 * the text it prints as, and everything else - a non-finite number, a
 * composite, a boolean - carries no setting. So a pressure stored as 30 scores the way the
 * string '30' does rather than dropping out of the comparison the prompt says
 * was made, while a boolean reads as the absent value it is rather than making
 * `hasManualSessionData` report setup data the row does not hold.
 */
function leafText(value: unknown): string {
  return storedLeafText(value).trim();
}

function normalize(value: unknown): string {
  return leafText(value).toLowerCase();
}

function parseNumber(value: unknown): number | null {
  const match = leafText(value).match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const parsed = Number(match[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

function pressureScore(current: unknown, candidate: unknown, label: string): [number, string | null] {
  const currentPressure = parseNumber(current);
  const candidatePressure = parseNumber(candidate);
  if (currentPressure == null || candidatePressure == null) return [0, null];
  const delta = Math.abs(currentPressure - candidatePressure);
  if (delta <= 0.5) return [2, `${label} pressure within 0.5`];
  if (delta <= 1) return [1, `${label} pressure within 1.0`];
  return [0, null];
}

function environmentFor(
  sessionId: string,
  environments: SessionEnvironment[],
): SessionEnvironment | null {
  return environments.find((env) => env.session_id === sessionId) ?? null;
}

export function selectSimilarSessions(params: {
  current: Session;
  candidates: Session[];
  environments?: SessionEnvironment[];
  limit?: number;
}): ScoredSession[] {
  const environments = params.environments ?? [];
  const currentEnv = environmentFor(params.current.id, environments);

  return params.candidates
    .filter((candidate) => candidate.id !== params.current.id)
    .map((candidate) => {
      const candidateEnv = environmentFor(candidate.id, environments);
      const reasons: string[] = [];
      let score = 0;

      // The one same-circuit rule: two different track rows are different
      // circuits (two layouts can share a name), and the folded name decides
      // only when a session has no row.
      if (sessionsMatchTrack(params.current, candidate)) {
        score += 4;
        reasons.push('same track');
      }

      if (params.current.conditions === candidate.conditions) {
        score += 1;
        reasons.push('same condition label');
      }

      const currentFrontCompound = normalize(params.current.tires?.front?.compound);
      const candidateFrontCompound = normalize(candidate.tires?.front?.compound);
      if (currentFrontCompound && currentFrontCompound === candidateFrontCompound) {
        score += 1;
        reasons.push('matching front compound');
      }

      const currentRearCompound = normalize(params.current.tires?.rear?.compound);
      const candidateRearCompound = normalize(candidate.tires?.rear?.compound);
      if (currentRearCompound && currentRearCompound === candidateRearCompound) {
        score += 1;
        reasons.push('matching rear compound');
      }

      for (const [deltaScore, reason] of [
        pressureScore(params.current.tires?.front?.pressure, candidate.tires?.front?.pressure, 'front'),
        pressureScore(params.current.tires?.rear?.pressure, candidate.tires?.rear?.pressure, 'rear'),
      ]) {
        score += deltaScore;
        if (reason) reasons.push(reason);
      }

      if (
        currentEnv?.ambient_temperature_c != null &&
        candidateEnv?.ambient_temperature_c != null
      ) {
        const ambientDelta = Math.abs(
          currentEnv.ambient_temperature_c - candidateEnv.ambient_temperature_c,
        );
        if (ambientDelta <= 5) {
          score += 2;
          reasons.push('similar ambient temperature');
        } else if (ambientDelta <= 10) {
          score += 1;
          reasons.push('nearby ambient temperature');
        }
      }

      const timeBias = candidate.date <= params.current.date ? 0.25 : 0;
      return {
        session: candidate,
        score: score + timeBias,
        reasons,
        environment: candidateEnv,
      };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.session.date.localeCompare(a.session.date))
    .slice(0, params.limit ?? 6);
}

/** Whether the session holds a note or a cold pressure, the logged data `similar_sessions` prints. */
export function hasLoggedPressureOrNote(session: Session): boolean {
  return [session.notes, session.tires?.front?.pressure, session.tires?.rear?.pressure].some(
    (value) => leafText(value) !== '',
  );
}

/**
 * Whether the rider logged anything a setup answer can rest on: a note, a cold
 * tire pressure, or a suspension, geometry, alignment, gearing or aero setting.
 * A field counts only when `formatSessionBlock` prints it, so hot pressure does
 * not count: no prompt prints it, and an answer cannot rest on a value the model
 * never saw. Tire brand and compound are printed and still absent on purpose,
 * and so is suspension `direction`, which the form stores a default for on every
 * session. It sets the prompt's `manual` flag and decides whether
 * `evaluateAdvicePolicy` lets an answer read as confident, so a printed setting
 * missing from this list costs a rider who logged only that setting their
 * confidence.
 */
export function hasManualSessionData(session: Session): boolean {
  const { front, rear } = session.suspension ?? {};
  const { geometry, drivetrain, aero } = session.extra_modules ?? {};
  const alignment = session.alignment;
  return hasLoggedPressureOrNote(session) || [
    front?.preload,
    front?.compression,
    front?.rebound,
    rear?.preload,
    rear?.compression,
    rear?.rebound,
    geometry?.sag_front,
    geometry?.sag_rear,
    geometry?.fork_height,
    geometry?.rear_ride_height,
    alignment?.front_camber,
    alignment?.rear_camber,
    alignment?.front_toe,
    alignment?.rear_toe,
    alignment?.caster,
    drivetrain?.front_sprocket,
    drivetrain?.rear_sprocket,
    drivetrain?.chain_length,
    aero?.wing_angle,
    aero?.splitter_setting,
    aero?.rake,
  ].some((value) => leafText(value) !== '');
}

/**
 * The day trend carries one thing that is not derived from the environment:
 * whether the history behind it loaded at all. It is applied through this pair
 * rather than written inline, because `dropScreenedSources` rebuilds the trend
 * when it withholds the environment and has to put the flag back exactly as it
 * was. A model told its history is partial reasons differently from one that
 * believes it is complete, so losing it silently is worse than it looks.
 */
const DEGRADED_CONTEXT_PREFIX =
  'Adaptive context is partially unavailable because one or more history queries failed. ';

export function withDegradedContextPrefix(dayTrend: string, degraded: boolean): string {
  return degraded ? `${DEGRADED_CONTEXT_PREFIX}${dayTrend}` : dayTrend;
}

export function hasDegradedContextPrefix(dayTrend: string): boolean {
  return dayTrend.startsWith(DEGRADED_CONTEXT_PREFIX);
}

/**
 * The day trend the day-plan route writes when a rider has no session history
 * on the vehicle. Here rather than in the route because `prepareDayPlanPrompt`
 * rebuilds it when the screen drops the only sessions there were, and two
 * copies of one sentence drift.
 */
export function dayPlanNoHistoryTrend(hasEnvironment: boolean): string {
  return hasEnvironment
    ? 'A planned environment is available, but there is no prior session history for this vehicle yet.'
    : 'No planned environment or prior session history is available yet.';
}

export function buildDayTrend(
  current: Session,
  currentEnv: SessionEnvironment | null,
  similar: ScoredSession[],
): string {
  if (!currentEnv) {
    return 'No environment snapshot is logged for this session; use hot pressures and rider feel as the main signal.';
  }

  const previousToday = similar.find(
    (item) =>
      item.session.date === current.date &&
      item.environment?.ambient_temperature_c != null &&
      currentEnv.ambient_temperature_c != null,
  );

  if (previousToday?.environment?.ambient_temperature_c != null && currentEnv.ambient_temperature_c != null) {
    const delta = currentEnv.ambient_temperature_c - previousToday.environment.ambient_temperature_c;
    if (Math.abs(delta) >= 3) {
      const direction = delta > 0 ? 'warmer' : 'cooler';
      return `Ambient is ${Math.abs(delta).toFixed(1)} C ${direction} than a comparable session today; expect tire pressures and grip to move with the track temperature.`;
    }
  }

  if (
    currentEnv.ambient_temperature_c != null &&
    current.start_time &&
    current.start_time >= '11:00'
  ) {
    return 'This is a later-day session with ambient temperature logged; re-check hot pressures because the track may keep warming.';
  }

  if (currentEnv.track_temperature_c != null) {
    return 'Track temperature is logged, so use hot pressure and grip change as primary day-trend checks.';
  }

  return 'Environment is logged manually; treat temperature-based predictions as directional and verify hot-off-track.';
}

function compactContextSnapshot(context: RaceEngineerContext): Json {
  return {
    data_used: context.dataUsed,
    day_trend: context.dayTrend,
    similar_sessions: context.similarSessions.map((item) => ({
      session_id: item.session.id,
      score: item.score,
      reasons: item.reasons,
    })),
    memory_id: context.memory?.id ?? null,
    telemetry_summary_id: context.telemetrySummary?.id ?? null,
  };
}

export function createRecommendationSnapshot(context: RaceEngineerContext): Json {
  return compactContextSnapshot(context);
}

/**
 * Marks each feedback row whose session came with the bike. A failed read
 * cannot say which are the rider's own, so it marks every row: the prompt then
 * screens them all as a third party's text rather than any as the rider's.
 */
export async function markFeedbackFromCopiedSessions(
  supabase: SupabaseClient,
  userId: string,
  feedback: readonly SessionFeedback[],
): Promise<{ feedback: ContextFeedback[]; error: { message: string } | null }> {
  if (feedback.length === 0) return { feedback: [], error: null };
  const { data, error } = await supabase
    .from('sessions')
    .select('id')
    .eq('user_id', userId)
    .in('id', [...new Set(feedback.map((row) => row.session_id))])
    .not('copied_from_session_id', 'is', null);
  const copied = new Set((data ?? []).map((row) => row.id));
  return {
    feedback: feedback.map((row) => ({ ...row, came_with_the_bike: error !== null || copied.has(row.session_id) })),
    error,
  };
}

export async function loadRaceEngineerContext(
  supabase: SupabaseClient,
  input: RaceEngineerContextInput,
): Promise<RaceEngineerContext> {
  const { session, userId } = input;

  const { data: candidateRows } = await supabase
    .from('sessions')
    .select('*')
    .eq('user_id', userId)
    .eq('vehicle_id', session.vehicle_id)
    .neq('id', session.id)
    .order('date', { ascending: false })
    .order('start_time', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(30);

  const candidates = readStoredSessions(candidateRows);
  const sessionIds = [session.id, ...candidates.map((candidate) => candidate.id)];

  const trackFilter = session.track_id
    ? `track_id.eq.${session.track_id},track_id.is.null`
    : 'track_id.is.null';

  const [
    environmentResult,
    feedbackResult,
    recommendationResult,
    memoryResult,
    telemetryResult,
    lapResult,
  ] = await Promise.all([
    supabase
      .from('session_environment')
      .select('*')
      .eq('user_id', userId)
      .in('session_id', sessionIds),
    supabase
      .from('session_feedback')
      .select('*')
      .eq('user_id', userId)
      .eq('vehicle_id', session.vehicle_id)
      .order('created_at', { ascending: false })
      .limit(8),
    supabase
      .from('ai_recommendations')
      .select('*')
      .eq('user_id', userId)
      .eq('vehicle_id', session.vehicle_id)
      .order('created_at', { ascending: false })
      .limit(5),
    supabase
      .from('race_engineer_memory')
      .select('*')
      .eq('user_id', userId)
      .eq('vehicle_id', session.vehicle_id)
      .or(trackFilter)
      .order('track_id', { ascending: false, nullsFirst: false })
      .order('updated_at', { ascending: false })
      .limit(1),
    supabase
      .from('telemetry_summaries')
      .select('*')
      .eq('user_id', userId)
      .eq('session_id', session.id)
      .limit(1),
    supabase
      .from('session_laps')
      .select('id')
      .eq('user_id', userId)
      .eq('session_id', session.id)
      .eq('included', true)
      .limit(1),
  ]);

  const degradedContext =
    Boolean(environmentResult.error) ||
    Boolean(feedbackResult.error) ||
    Boolean(recommendationResult.error) ||
    Boolean(memoryResult.error) ||
    Boolean(telemetryResult.error) ||
    Boolean(lapResult.error);

  if (environmentResult.error) {
    console.error('[race-engineer-context] session_environment query failed', {
      userId,
      sessionId: session.id,
      error: environmentResult.error.message,
    });
  }
  if (feedbackResult.error) {
    console.error('[race-engineer-context] session_feedback query failed', {
      userId,
      sessionId: session.id,
      error: feedbackResult.error.message,
    });
  }
  if (recommendationResult.error) {
    console.error('[race-engineer-context] ai_recommendations query failed', {
      userId,
      sessionId: session.id,
      error: recommendationResult.error.message,
    });
  }
  if (memoryResult.error) {
    console.error('[race-engineer-context] race_engineer_memory query failed', {
      userId,
      sessionId: session.id,
      error: memoryResult.error.message,
    });
  }
  if (telemetryResult.error) {
    console.error('[race-engineer-context] telemetry_summaries query failed', {
      userId,
      sessionId: session.id,
      error: telemetryResult.error.message,
    });
  }
  if (lapResult.error) {
    console.error('[race-engineer-context] session_laps query failed', {
      userId,
      sessionId: session.id,
      error: lapResult.error.message,
    });
  }

  const environments = (environmentResult.data ?? []) as SessionEnvironment[];
  const sessionEnvironment = environmentFor(session.id, environments);
  const similarSessions = selectSimilarSessions({
    current: session,
    candidates,
    environments,
    limit: 6,
  });
  const marked = await markFeedbackFromCopiedSessions(supabase, userId, (feedbackResult.data ?? []) as SessionFeedback[]);
  if (marked.error) {
    console.error('[race-engineer-context] copied-session lookup for feedback failed', {
      userId,
      sessionId: session.id,
      error: marked.error.message,
    });
  }
  const recentFeedback = marked.feedback;
  const recentRecommendations = (recommendationResult.data ?? []) as AiRecommendation[];
  const memory = ((memoryResult.data ?? [])[0] ?? null) as RaceEngineerMemory | null;
  const telemetrySummary = ((telemetryResult.data ?? [])[0] ?? null) as TelemetrySummary | null;

  const dayTrend = withDegradedContextPrefix(
    buildDayTrend(session, sessionEnvironment, similarSessions),
    degradedContext,
  );

  return {
    similarSessions,
    sessionEnvironment,
    recentFeedback,
    recentRecommendations,
    memory,
    telemetrySummary,
    dayTrend,
    dataUsed: {
      manual: hasManualSessionData(session),
      weather: Boolean(sessionEnvironment),
      history: similarSessions.length > 0,
      feedback: recentFeedback.length > 0 || recentRecommendations.some((r) => r.status !== 'proposed'),
      lap_data: (lapResult.data ?? []).length > 0,
      telemetry: Boolean(telemetrySummary && telemetrySummary.source !== 'manual'),
    },
  };
}
