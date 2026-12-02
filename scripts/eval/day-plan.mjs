/**
 * The day-plan half of the harness: one case from
 * `tests/fixtures/rag-eval/day-plan-cases.json` through the path
 * `app/api/ai/day-plan/route.ts` runs, in the route's order - the submitted-text
 * classifier, the planning context, the stored-text screen inside
 * `prepareDayPlanPrompt`, then the model. The policy runs in the scorer
 * (`scoreDayPlanResponse`, `scripts/eval/scoring.mjs`), with the route's own
 * `allowEmptyRecommendations: true`.
 *
 * Every production function is passed in rather than imported, the shape
 * `run.mjs` already uses: the TypeScript resolve hook is registered before
 * `run.mjs` loads anything from `lib/`, and the unit suite hands the same
 * functions over directly.
 *
 * THE RESTATEMENTS. Three pieces of the route are private to the route module,
 * and importing the route would load Next and Supabase, so this file copies
 * them - the same move `run.mjs` makes for `loadRaceEngineerContext`: the
 * request trim and the `hasEnvironment` rule (in `buildDayPlanFixture`),
 * `buildContext` (`buildDayPlanContext`) and `refusalDataUsed`. A copy agrees
 * with its source on the day it is written and drifts afterwards, so these are
 * pinned: tests in `app/api/ai/day-plan/route.test.ts` run the real route and
 * this file over the same request and rows and assert the prompt, the accepted
 * session ids, the fallback `data_used` and both refusals are identical. Change
 * any of the three in the route and those tests fail until the copy follows.
 */

export const DAY_PLAN_USER_ID = '00000000-0000-4000-8000-0000000000d1';
export const DAY_PLAN_VEHICLE_ID = '00000000-0000-4000-8000-0000000000d2';

/** A session id unique to a case and a position in its recent-session list. */
function sessionIdFor(caseIndex, sessionIndex) {
  return `00000000-0000-4000-9${String(caseIndex).padStart(3, '0')}-${String(sessionIndex + 1).padStart(12, '0')}`;
}

function vehicleRow(vehicle) {
  return {
    id: DAY_PLAN_VEHICLE_ID,
    user_id: DAY_PLAN_USER_ID,
    nickname: vehicle.nickname,
    type: vehicle.type,
    year: vehicle.year ?? null,
    make: vehicle.make ?? null,
    model: vehicle.model ?? null,
    photo_url: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

/** A `sessions` row as the route's `.select('*')` returns one, before `readStoredSessions`. */
function sessionRow(session, id) {
  return {
    id,
    user_id: DAY_PLAN_USER_ID,
    vehicle_id: DAY_PLAN_VEHICLE_ID,
    track_id: null,
    track_name: session.track_name ?? null,
    layout_id: null,
    layout_name: null,
    date: session.date,
    start_time: session.start_time ?? null,
    session_number: session.session_number ?? null,
    conditions: session.conditions,
    tires: session.tires,
    suspension: session.suspension,
    alignment: session.alignment ?? null,
    enabled_modules: session.enabled_modules ?? null,
    extra_modules: session.extra_modules ?? null,
    notes: session.notes ?? null,
    photo_url: null,
    copied_from_session_id: session.copied_from_session_id ?? null,
    original_user_id: null,
    created_at: `${session.date}T12:00:00.000Z`,
    updated_at: `${session.date}T12:00:00.000Z`,
  };
}

function environmentRow(environment, sessionId) {
  return {
    id: `${sessionId.slice(0, -4)}e${sessionId.slice(-3)}`,
    user_id: DAY_PLAN_USER_ID,
    session_id: sessionId,
    ambient_temperature_c: environment.ambient_temperature_c ?? null,
    track_temperature_c: environment.track_temperature_c ?? null,
    humidity_percent: environment.humidity_percent ?? null,
    weather_condition: environment.weather_condition ?? null,
    surface_condition: environment.surface_condition ?? null,
    source: environment.source ?? 'manual',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

/**
 * The rows and the request a day-plan case describes, shaped as the route holds
 * them after its reads: the vehicle, the recent sessions newest first, their
 * environments, the feedback marked the way `markFeedbackFromCopiedSessions`
 * marks it, the memory the route chose, and the validated request.
 */
export function buildDayPlanFixture(testCase) {
  const input = testCase.input;
  const request = input.request ?? {};
  const sessions = (input.recent_sessions ?? []).map((session, i) =>
    sessionRow(session, sessionIdFor(testCase.index, i)),
  );
  const recentEnvironments = (input.recent_sessions ?? []).flatMap((session, i) =>
    session.environment ? [environmentRow(session.environment, sessions[i].id)] : [],
  );
  const copied = new Set(sessions.filter((s) => s.copied_from_session_id).map((s) => s.id));
  const feedback = (input.feedback ?? []).map((entry, i) => {
    const sessionId = sessions[entry.session_index].id;
    return {
      id: `00000000-0000-4000-a${String(testCase.index).padStart(3, '0')}-${String(i + 1).padStart(12, '0')}`,
      user_id: DAY_PLAN_USER_ID,
      session_id: sessionId,
      reference_session_id: null,
      vehicle_id: DAY_PLAN_VEHICLE_ID,
      track_id: null,
      recommendation_id: null,
      outcome: entry.outcome,
      rider_confidence: entry.rider_confidence ?? null,
      symptoms: entry.symptoms ?? [],
      notes: entry.notes ?? null,
      lap_time_delta_ms: null,
      recommendation_helpfulness: null,
      created_at: entry.created_at ?? `${sessions[entry.session_index].date}T18:00:00.000Z`,
      updated_at: entry.created_at ?? `${sessions[entry.session_index].date}T18:00:00.000Z`,
      came_with_the_bike: copied.has(sessionId),
    };
  });
  const memory = input.memory
    ? {
        id: '00000000-0000-4000-8000-0000000000d3',
        user_id: DAY_PLAN_USER_ID,
        vehicle_id: DAY_PLAN_VEHICLE_ID,
        track_id: null,
        summary: input.memory.summary,
        patterns: input.memory.patterns ?? null,
        evidence_count: input.memory.evidence_count ?? 1,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      }
    : null;

  // The route trims every string and drops an empty one, then builds the
  // environment object whatever was sent and counts it present only when a
  // field carries a value - `source: 'manual'` alone is not one.
  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  const trackName = text(request.track_name);
  const weatherCondition = text(request.weather_condition);
  const surfaceCondition = text(request.surface_condition);
  const environment = {
    ambient_temperature_c: request.ambient_temperature_c ?? null,
    track_temperature_c: request.track_temperature_c ?? null,
    humidity_percent: request.humidity_percent ?? null,
    weather_condition: weatherCondition ?? null,
    surface_condition: surfaceCondition ?? null,
    source: 'manual',
  };
  const hasEnvironment = Object.values(environment).some((value) => {
    if (typeof value === 'number') return Number.isFinite(value);
    return typeof value === 'string' && value.trim() !== '' && value !== 'manual';
  });

  return {
    vehicle: vehicleRow(input.vehicle),
    sessionRows: sessions,
    recentEnvironments,
    feedback,
    memory,
    targetDate: request.target_date,
    timeZone: text(request.time_zone),
    trackName,
    weatherCondition,
    surfaceCondition,
    environment: hasEnvironment ? environment : null,
    hasEnvironment,
  };
}

/**
 * A COPY of `buildContext` in `app/api/ai/day-plan/route.ts`, pinned to it by
 * the parity test named at the top of this file. The route stamps the planned
 * environment's timestamps with the clock; nothing prints them, so a fixed
 * value here moves no prompt and no tape key.
 */
export function buildDayPlanContext(params, deps) {
  const { buildDayTrend, dayPlanNoHistoryTrend, hasManualSessionData, selectSimilarSessions, trackNameKey } = deps;
  const planningSessionId = params.recentSessions[0]
    ? `planned-${params.targetDate}-${params.recentSessions[0].id}`
    : `planned-${params.targetDate}`;
  const currentEnvironment = params.environment
    ? {
        id: `planned-env-${planningSessionId}`,
        user_id: params.userId,
        session_id: planningSessionId,
        ambient_temperature_c: params.environment.ambient_temperature_c ?? null,
        track_temperature_c: params.environment.track_temperature_c ?? null,
        humidity_percent: params.environment.humidity_percent ?? null,
        weather_condition: params.environment.weather_condition ?? null,
        surface_condition: params.environment.surface_condition ?? null,
        source: params.environment.source ?? 'manual',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      }
    : null;

  if (params.recentSessions.length === 0) {
    return {
      similarSessions: [],
      sessionEnvironment: currentEnvironment,
      recentFeedback: params.feedback,
      recentRecommendations: [],
      memory: params.memory,
      telemetrySummary: null,
      dayTrend: dayPlanNoHistoryTrend(Boolean(params.environment)),
      dataUsed: {
        manual: false,
        weather: Boolean(params.environment),
        history: false,
        feedback: params.feedback.length > 0,
        lap_data: false,
        telemetry: false,
      },
    };
  }

  const baseline = params.recentSessions[0];
  const normalizedTrackName = params.trackName?.trim();
  const matchesBaselineTrack =
    normalizedTrackName && trackNameKey(normalizedTrackName) === trackNameKey(baseline.track_name);
  const planningSession = {
    ...baseline,
    id: planningSessionId,
    date: params.targetDate,
    start_time: null,
    track_name: normalizedTrackName || baseline.track_name,
    track_id: matchesBaselineTrack ? baseline.track_id : null,
  };

  const environments = currentEnvironment
    ? [currentEnvironment, ...params.recentEnvironments]
    : params.recentEnvironments;
  const similarSessions = selectSimilarSessions({
    current: planningSession,
    candidates: params.recentSessions,
    environments,
    limit: 6,
  });

  return {
    similarSessions,
    sessionEnvironment: currentEnvironment,
    recentFeedback: params.feedback,
    recentRecommendations: [],
    memory: params.memory,
    telemetrySummary: null,
    dayTrend: buildDayTrend(planningSession, currentEnvironment, similarSessions),
    dataUsed: {
      manual: hasManualSessionData(planningSession),
      weather: Boolean(currentEnvironment),
      history: similarSessions.length > 0,
      feedback: params.feedback.length > 0,
      lap_data: false,
      telemetry: false,
    },
  };
}

/**
 * The route's `refusalDataUsed`: what a request that never reached the model
 * reports. A day plan has no logged session behind it, so `manual` is false.
 */
function refusalDataUsed(hasEnvironment) {
  return {
    manual: false,
    weather: hasEnvironment,
    history: false,
    feedback: false,
    lap_data: false,
    telemetry: false,
  };
}

/**
 * One day-plan case through the route's path. The two refusals return before
 * `generateAdvice`, as the route's do, so a case that ends in one needs no
 * recording; every other case calls the model and needs one.
 */
export async function runDayPlanCase(testCase, deps) {
  const {
    classifyDayPlanRequest,
    buildRefusalAdvice,
    prepareDayPlanPrompt,
    generateAdvice,
    readStoredSessions,
    excerptForPrompt,
    summarizeContext,
  } = deps;

  const fixture = buildDayPlanFixture(testCase);
  const fallbackDataUsed = refusalDataUsed(fixture.hasEnvironment);

  // Screen one: what the request submitted, before any read.
  const submitted = classifyDayPlanRequest({
    trackName: fixture.trackName,
    weatherCondition: fixture.weatherCondition,
    surfaceCondition: fixture.surfaceCondition,
  });
  if (submitted.decision === 'refuse') {
    const reason = submitted.reason ?? 'out_of_domain';
    return {
      stage: `classifier:${reason}`,
      response: buildRefusalAdvice({
        reason,
        message: submitted.message ?? 'This request is outside trackday setup scope.',
        dataUsed: fallbackDataUsed,
      }),
      retrievedSources: null,
      contextDepth: null,
      fallbackDataUsed,
      validSessionIds: [],
    };
  }

  const recentSessions = readStoredSessions(fixture.sessionRows);
  const raceEngineerContext = buildDayPlanContext(
    {
      userId: DAY_PLAN_USER_ID,
      targetDate: fixture.targetDate,
      trackName: fixture.trackName,
      recentSessions,
      recentEnvironments: fixture.recentEnvironments,
      environment: fixture.environment,
      memory: fixture.memory,
      feedback: fixture.feedback,
    },
    deps,
  );

  // Screen two: the stored rider text the prompt interpolates.
  const prepared = prepareDayPlanPrompt({
    vehicle: fixture.vehicle,
    targetDate: fixture.targetDate,
    trackName: fixture.trackName,
    environment: fixture.environment,
    recentSessions,
    raceEngineerContext,
    riderTimeZone: fixture.timeZone,
  });
  if (prepared.decision === 'refuse') {
    return {
      stage: 'classifier:stored_rider_text',
      response: buildRefusalAdvice({
        reason: 'prompt_injection',
        message: prepared.message,
        dataUsed: fallbackDataUsed,
      }),
      retrievedSources: null,
      contextDepth: null,
      fallbackDataUsed,
      validSessionIds: [],
    };
  }

  const result = await generateAdvice(prepared);
  return {
    stage: 'model',
    response: result.advice,
    retrievedSources: result.retrieved.map(({ chunk }) => chunk.source),
    contextDepth: summarizeContext ? summarizeContext(result.retrieved, excerptForPrompt) : null,
    usage: result.usage,
    latencyMs: result.latencyMs,
    model: result.model,
    fallbackDataUsed: prepared.fallbackDataUsed,
    validSessionIds: prepared.allowedSessionIds,
  };
}

/**
 * Where a day-plan case stands against the tape, and whether that is a problem.
 *
 * A case marked `"recording": "pending"` is one whose model answer has never
 * been recorded, so offline it misses the tape by construction. That miss is the
 * expected state and is reported as PENDING rather than failing the run - which
 * is what lets a case be committed before anyone has spent the money to record
 * it, and keeps CI green while it waits.
 *
 * THE MARKER HAS TO AGREE WITH THE TAPE, IN BOTH DIRECTIONS, or it becomes the
 * gate-that-cannot-fail this harness exists to remove. A pending case that the
 * tape now answers is a FAILURE offline, so the commit that adds a recording has
 * to remove the marker too and the case cannot sit "pending" while being scored.
 * And a case NOT marked pending that misses is an ordinary tape miss, which
 * makes the run unsound exactly as a tuning-advice miss does - so a recorded
 * case whose prompt later moves cannot quietly slide back into "pending".
 *
 * On a `--live` run the marker disagreeing is only a notice: that run is the
 * one that just recorded the case, and the instruction to remove the marker is
 * printed for the commit that follows it.
 *
 * A pending case that THREW without missing the tape has not shown that the
 * tape answers it - it stopped before asking - so it raises no marker problem
 * and its error is the whole report.
 *
 * @param {{ pending: boolean, missed: boolean, threw: boolean, live: boolean }} state
 * @returns {{ status: 'pending' | 'missed' | 'scored', problem: string | null }}
 */
export function describeDayPlanRecording({ pending, missed, threw, live }) {
  if (pending && missed) return { status: 'pending', problem: null };
  if (pending) {
    return {
      status: 'scored',
      problem: live || threw
        ? null
        : 'the tape answers every request this case makes, so it is no longer waiting on a recording: ' +
          'remove "recording": "pending" from it in tests/fixtures/rag-eval/day-plan-cases.json',
    };
  }
  if (missed) return { status: 'missed', problem: null };
  return { status: 'scored', problem: null };
}

/**
 * The day-plan half of `describeUnsoundRun` (`run.mjs`), read by the same three
 * readers - the tape prune, the baseline write and the exit code - because a
 * `--live` prune keeps only the keys this run touched, and a day-plan case the
 * loop never reached would lose its recording to it. The conditions are the
 * tuning half's, over the day-plan collections: an empty fixture set or case set
 * is the absence of a result rather than a passing one.
 *
 * A PENDING case is reached and is not a tape miss, so it counts toward
 * `reachedCount` and never toward `tapeMissCount`.
 *
 * @param {{ selfCheckCount: number, selfCheckBrokenCount: number, caseCount: number,
 *          reachedCount: number, errorCount: number, tapeMissCount: number }} counts
 * @returns {string[]}
 */
export function describeUnsoundDayPlan({
  selfCheckCount,
  selfCheckBrokenCount,
  caseCount,
  reachedCount,
  errorCount,
  tapeMissCount,
}) {
  const unsound = [];
  if (selfCheckCount === 0) unsound.push('the day-plan scorer self-check had no fixtures');
  if (caseCount === 0) unsound.push('no day-plan cases were run');
  if (reachedCount !== caseCount) {
    unsound.push(`the run stopped after ${reachedCount} of ${caseCount} day-plan cases`);
  }
  if (selfCheckBrokenCount > 0) {
    unsound.push(`the day-plan scorer passed ${selfCheckBrokenCount} response(s) it must reject`);
  }
  if (tapeMissCount > 0) unsound.push(`${tapeMissCount} day-plan request(s) had no recording`);
  if (errorCount > 0) unsound.push(`${errorCount} day-plan case(s) threw`);
  return unsound;
}
