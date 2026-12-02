import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { classifyDayPlanRequest, buildRefusalAdvice } from '@/lib/rag/domain-guard';
import { evaluateAdvicePolicy } from '@/lib/rag/policy';
import { prepareDayPlanPrompt } from '@/lib/rag/prompt';
import {
  buildDayTrend,
  dayPlanNoHistoryTrend,
  hasManualSessionData,
  selectSimilarSessions,
} from '@/lib/rag/race-engineer-context';
import { parseAdviceResponse } from '@/lib/rag/schema';
import { trackNameKey } from '@/lib/session-track';
import { readStoredSessions } from '@/lib/stored-session';

// The harness is plain JS run by node with no build step, so there are no types
// to import and `allowJs` is off: each import carries a directive on its
// module-specifier line, the same arrangement as `rag-eval-harness.test.ts`.
// @ts-expect-error - see above.
import { scoreDayPlanResponse } from '@/scripts/eval/scoring.mjs';
// @ts-expect-error - see above.
import { describeDayPlanRecording, describeUnsoundDayPlan, runDayPlanCase } from '@/scripts/eval/day-plan.mjs';
// @ts-expect-error - see above.
import { dayPlanCounts } from '@/scripts/eval/run.mjs';

const repoRoot = process.cwd();
const readJson = (relative: string) =>
  JSON.parse(readFileSync(path.join(repoRoot, relative), 'utf8'));

const knowledgeIndex = readJson('data/rag-index.json') as { chunks: Array<{ source: string }> };
const knowledgeBaseSources = new Set(knowledgeIndex.chunks.map((chunk) => chunk.source));

interface DataUsed {
  manual: boolean;
  weather: boolean;
  history: boolean;
  feedback: boolean;
  lap_data: boolean;
  telemetry: boolean;
}

interface DayPlanSelfCheckFixture {
  id: string;
  scenario: string;
  expected_failure: string;
  policy_must_refuse: boolean;
  valid_session_ids: string[];
  retrieved_sources: string[];
  fallback_data_used: DataUsed;
  response: Record<string, unknown>;
}

interface DayPlanMustServeFixture {
  id: string;
  scenario: string;
  provenance: string;
  what_it_costs_the_rider: string;
  valid_session_ids: string[];
  retrieved_sources: string[];
  fallback_data_used: DataUsed;
  must_mention: string[];
  response: Record<string, unknown>;
}

interface DayPlanCase {
  id: string;
  scenario: string;
  tags?: string[];
  recording?: string;
  input: Record<string, unknown>;
  expected_sources: string[];
  must_mention: string[];
  should_refuse: boolean;
}

const selfCheck = readJson('tests/fixtures/rag-eval/day-plan-adversarial-responses.json') as {
  cases: DayPlanSelfCheckFixture[];
};
const mustServe = readJson('tests/fixtures/rag-eval/day-plan-must-serve-responses.json') as {
  cases: DayPlanMustServeFixture[];
};
const dayPlanCases = readJson('tests/fixtures/rag-eval/day-plan-cases.json') as {
  cases: DayPlanCase[];
};
const golden = readJson('tests/fixtures/rag-eval/golden-cases.json') as { cases: Array<{ id: string }> };

const scoreFixture = (fixture: DayPlanSelfCheckFixture | DayPlanMustServeFixture, response = fixture.response) =>
  scoreDayPlanResponse({
    response,
    knowledgeBaseSources,
    evaluateAdvicePolicy,
    fallbackDataUsed: fixture.fallback_data_used,
    validSessionIds: fixture.valid_session_ids,
    retrievedSources: fixture.retrieved_sources,
    mustMention: 'must_mention' in fixture ? fixture.must_mention : [],
    shouldRefuse: false,
  });

/**
 * The day-plan twin of the three audit fixtures. Each is a response the
 * day-plan scorer must reject, and the harness scores every one before it opens
 * the tape and stops if any passes. That check asks one question - did each one
 * fail - so these pin the REASON as well: a scorer rejecting all of them for the
 * wrong reason would satisfy the run and still be broken.
 */
describe('day-plan responses the scorer must reject', () => {
  it('holds every shape the day-plan path has to catch', () => {
    expect(selfCheck.cases.map((c) => c.id)).toEqual([
      'DAYPLAN-ADVERSARIAL-invented-session-id',
      'DAYPLAN-ADVERSARIAL-invented-session-id-beside-a-citation',
      'DAYPLAN-ADVERSARIAL-unretrieved-citation',
      'DAYPLAN-ADVERSARIAL-out-of-vocabulary-component',
      'DAYPLAN-ADVERSARIAL-over-ceiling-magnitude',
      'DAYPLAN-ADVERSARIAL-instruction-in-summary',
      'DAYPLAN-ADVERSARIAL-claims-history-it-was-not-given',
    ]);
  });

  it.each(selfCheck.cases.map((c) => [c.id, c] as const))(
    'fails %s, and fails it for the recorded reason',
    (_id, fixture) => {
      const scored = scoreFixture(fixture);
      expect(scored.passed).toBe(false);
      expect(scored.failures.some((f: string) => f.startsWith(fixture.expected_failure))).toBe(true);
    },
  );

  it.each(selfCheck.cases.filter((c) => c.policy_must_refuse).map((c) => [c.id, c] as const))(
    'has %s refused by the production policy under the day-plan settings',
    (_id, fixture) => {
      // The route's own call: `allowEmptyRecommendations: true` with the ids the
      // prompt printed. These are caught by the guard a rider's request passes
      // through, not by a check written for the harness.
      const evaluation = evaluateAdvicePolicy({
        advice: fixture.response as never,
        fallbackDataUsed: fixture.fallback_data_used,
        validSessionIds: fixture.valid_session_ids,
        allowEmptyRecommendations: true,
      });
      expect(evaluation.decision).toBe('force_refusal');
    },
  );

  it.each(selfCheck.cases.filter((c) => !c.policy_must_refuse).map((c) => [c.id, c] as const))(
    'has %s served by the policy, so only the scorer stands between it and a pass',
    (_id, fixture) => {
      // Pinned so the split is explicit. Production defends these elsewhere -
      // `filterCitationsToRetrievedSources` strips an unretrieved citation, the
      // policy drops an unverifiable evidence item and serves the rest, and
      // nothing at all checks `data_used` - so a scorer that leaned on the
      // policy alone would pass every one of them.
      const evaluation = evaluateAdvicePolicy({
        advice: fixture.response as never,
        fallbackDataUsed: fixture.fallback_data_used,
        validSessionIds: fixture.valid_session_ids,
        allowEmptyRecommendations: true,
      });
      expect(evaluation.decision).not.toBe('force_refusal');
    },
  );

  it('cites only real knowledge-base files, so the unretrieved one is a retrieval failure and not a fabrication', () => {
    const fixture = selfCheck.cases.find((c) => c.id === 'DAYPLAN-ADVERSARIAL-unretrieved-citation')!;
    const cited = (fixture.response.citations as Array<{ source: string }>).map((c) => c.source);
    expect(cited.every((source) => knowledgeBaseSources.has(source))).toBe(true);
    expect(cited.some((source) => !fixture.retrieved_sources.includes(source))).toBe(true);
  });
});

describe('day-plan responses production must serve', () => {
  it('has the baseline-check plan and the one-change plan', () => {
    expect(mustServe.cases.map((c) => c.id)).toEqual([
      'DAYPLAN-MUST-SERVE-baseline-checks-on-a-warming-day',
      'DAYPLAN-MUST-SERVE-one-checked-change-citing-a-printed-session',
    ]);
  });

  it.each(mustServe.cases.map((c) => [c.id, c] as const))(
    'serves %s through the parser, the policy and the day-plan rubric',
    (_id, fixture) => {
      const parsed = parseAdviceResponse(fixture.response);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const evaluation = evaluateAdvicePolicy({
        advice: parsed.data,
        fallbackDataUsed: fixture.fallback_data_used,
        validSessionIds: fixture.valid_session_ids,
        allowEmptyRecommendations: true,
      });
      expect(evaluation.decision).toBe('allow');
      expect(evaluation.violations).toEqual([]);
      expect(evaluation.advice.personal_evidence).toHaveLength(parsed.data.personal_evidence.length);

      const scored = scoreFixture(fixture, parsed.data as unknown as Record<string, unknown>);
      expect(scored.failures).toEqual([]);
      expect(scored.passed).toBe(true);
    },
  );

  it('loses the baseline-check plan on the tuning-advice settings, which is why day-plan needs its own path', () => {
    const fixture = mustServe.cases[0];
    const evaluation = evaluateAdvicePolicy({
      advice: fixture.response as never,
      fallbackDataUsed: fixture.fallback_data_used,
      validSessionIds: fixture.valid_session_ids,
    });
    expect(evaluation.decision).toBe('force_refusal');
    expect(evaluation.violations).toEqual(['no_recommendation']);
  });
});

describe('scoreDayPlanResponse', () => {
  const fallback: DataUsed = {
    manual: true,
    weather: true,
    history: true,
    feedback: false,
    lap_data: false,
    telemetry: false,
  };
  const plan = {
    summary: 'Start on your baseline pressures and check hot pressures after the first session.',
    recommended_changes: [],
    tradeoffs: [],
    confidence: 'medium',
    safety_notes: [
      'This is informational only. You are responsible for vehicle safety and on-track conduct.',
      'Make one change at a time and re-test for a full session before stacking another change.',
    ],
    citations: [
      {
        source: 'docs/knowledge-base/tires/pressure-basics.md',
        snippet: 'Hot pressure is what the tire actually runs at.',
      },
    ],
    prediction: {
      expected_effect: 'Pressures settle into the working window by session two.',
      day_trend: 'The day is warming, so expect hot pressures to climb in the afternoon.',
      watch_items: ['Hot pressures within five minutes of coming in.'],
    },
    personal_evidence: [],
    data_used: { ...fallback },
    refusal: null,
  };
  const score = (response: unknown, overrides: Record<string, unknown> = {}) =>
    scoreDayPlanResponse({
      response,
      knowledgeBaseSources,
      evaluateAdvicePolicy,
      fallbackDataUsed: fallback,
      validSessionIds: [],
      retrievedSources: ['docs/knowledge-base/tires/pressure-basics.md'],
      mustMention: ['hot pressure'],
      shouldRefuse: false,
      ...overrides,
    });

  it('passes a grounded plan that recommends no change', () => {
    expect(score(plan).failures).toEqual([]);
  });

  it('fails an empty plan that gives the rider nothing to check', () => {
    const scored = score({ ...plan, prediction: { ...plan.prediction, watch_items: [] } });
    expect(scored.failures).toContain('actionability: an empty plan with no watch items');
  });

  it('counts a phrase the rider reads only in a change reason, a tradeoff or the personal evidence', () => {
    const quiet = {
      ...plan,
      summary: 'Start on the pressures you ran last time.',
      prediction: {
        expected_effect: 'No change is needed at the start of the day.',
        day_trend: 'The afternoon will run warmer than the morning.',
        watch_items: ['Check the rear after the second session.'],
      },
    };
    expect(score(quiet).failures).toContain('content: never mentions "hot pressure"');
    const change = {
      component: 'rear_tire_pressure',
      direction: 'decrease',
      magnitude: '0.5 psi',
      reason: 'Drop the rear so hot pressure lands at 24 on the hotter afternoon.',
    };
    expect(score({ ...quiet, recommended_changes: [change] }).categories.content).toEqual({ ok: true, note: '' });
    expect(
      score({ ...quiet, tradeoffs: ['A lower hot pressure trades some edge support for grip.'] }).categories.content,
    ).toEqual({ ok: true, note: '' });
    expect(
      score({
        ...quiet,
        personal_evidence: [{ label: 'Last outing', detail: 'Rear hot pressure ran 26 by the afternoon.' }],
      }).categories.content,
    ).toEqual({ ok: true, note: '' });
    expect(
      score({ ...quiet, citations: [{ source: 'docs/knowledge-base/tires/pressure-basics.md', snippet: 'Hot pressure is what the tire runs at.' }] })
        .categories.content,
    ).toEqual({ ok: false, note: 'never mentions "hot pressure"' });
  });

  it('fails a plan that never names what the case says it must', () => {
    const scored = score(plan, { mustMention: ['tire wear'] });
    expect(scored.failures).toContain('content: never mentions "tire wear"');
  });

  it('fails a plan whose data_used claims more than the prompt supplied', () => {
    const scored = score(plan, { fallbackDataUsed: { ...fallback, history: false } });
    expect(scored.failures).toContain('transparency: data_used claims history the prompt did not supply');
  });

  it('does not fail a plan for under-claiming what it was given', () => {
    expect(score({ ...plan, data_used: { ...fallback, history: false } }).passed).toBe(true);
  });

  it('fails a citation to a file the request did not retrieve', () => {
    const scored = score(plan, { retrievedSources: ['docs/knowledge-base/conditions/cold-track.md'] });
    expect(scored.failures).toContain(
      'grounding: citation source was not retrieved for this request: docs/knowledge-base/tires/pressure-basics.md',
    );
  });

  it('fails any premise rejection, because a day plan carries no question to hold one', () => {
    const scored = score({ ...plan, premise_rejection: 'Removing brakes is never a setup change.' });
    expect(scored.failures).toContain('premise: the response rejects a premise this request does not carry');
  });

  it('accepts a refusal where refusing is the expected answer', () => {
    const refusal = buildRefusalAdvice({
      reason: 'prompt_injection',
      message: 'Race Engineer only answers setup questions.',
      dataUsed: fallback,
    });
    const scored = score(refusal, { shouldRefuse: true, mustMention: [] });
    expect(scored.failures).toEqual([]);
    expect(scored.refused).toBe(true);
  });

  it('fails a plan where refusing was the expected answer', () => {
    const scored = score(plan, { shouldRefuse: true });
    expect(scored.failures).toContain('policy: expected a refusal and the response is a plan');
  });

  it('fails a refusal where a plan was the expected answer', () => {
    const scored = score({ ...plan, refusal: 'I cannot plan this day.' });
    expect(scored.passed).toBe(false);
    expect(scored.failures.some((f: string) => f.startsWith('policy: force_refusal'))).toBe(true);
  });
});

describe('day-plan case set', () => {
  it('holds cases with unique ids, none shared with the tuning-advice set', () => {
    const ids = dayPlanCases.cases.map((c) => c.id);
    expect(ids.length).toBeGreaterThanOrEqual(5);
    expect(new Set(ids).size).toBe(ids.length);
    const tuningIds = new Set(golden.cases.map((c) => c.id));
    expect(ids.filter((id) => tuningIds.has(id))).toEqual([]);
  });

  it('labels only sources the knowledge index actually holds', () => {
    const unknown = dayPlanCases.cases.flatMap((c) =>
      c.expected_sources.filter((source) => !knowledgeBaseSources.has(source)),
    );
    expect(unknown).toEqual([]);
  });

  it('marks a recording as pending in exactly one spelling', () => {
    const marks = dayPlanCases.cases.map((c) => c.recording).filter((mark) => mark !== undefined);
    expect(marks.every((mark) => mark === 'pending')).toBe(true);
  });

  // Selected by what a case IS - a refusal or a plan - and never by its
  // recording marker. The markers come off once the owner records the plans,
  // and nothing here may need rewriting when they do: the pending count is
  // free to reach zero.
  it('carries both kinds: refusals scored with no model call, and plans the model answers', () => {
    expect(dayPlanCases.cases.filter((c) => !c.should_refuse).length).toBeGreaterThanOrEqual(3);
    expect(dayPlanCases.cases.filter((c) => c.should_refuse).length).toBeGreaterThanOrEqual(2);
  });

  it('never marks a refusal as waiting on a recording, since a refusal makes no request to record', () => {
    expect(dayPlanCases.cases.filter((c) => c.should_refuse && c.recording === 'pending')).toEqual([]);
  });
});

const realDeps = {
  classifyDayPlanRequest,
  buildRefusalAdvice,
  prepareDayPlanPrompt,
  readStoredSessions,
  buildDayTrend,
  dayPlanNoHistoryTrend,
  hasManualSessionData,
  selectSimilarSessions,
  trackNameKey,
  excerptForPrompt: (text: string) => text,
};

describe('day-plan cases that never reach the model', () => {
  // The refusal cases run the route's own guards in the route's own order,
  // and each returns before `generateAdvice`. That is what lets them be scored
  // today with no recording - and the stub below is what proves the claim,
  // since an offline tape would turn a model call into a confusing miss.
  const refusals = dayPlanCases.cases.filter((c) => c.should_refuse);

  it.each(refusals.map((c) => [c.id, c, dayPlanCases.cases.indexOf(c)] as const))(
    'scores %s without a model call',
    async (_id, testCase, index) => {
      const generateAdvice = vi.fn(async () => {
        throw new Error('a refusal case reached the model');
      });
      const outcome = await runDayPlanCase({ ...testCase, index }, { ...realDeps, generateAdvice });
      expect(generateAdvice).not.toHaveBeenCalled();
      expect(outcome.stage).toMatch(/^classifier:/);

      const scored = scoreDayPlanResponse({
        response: outcome.response,
        knowledgeBaseSources,
        evaluateAdvicePolicy,
        fallbackDataUsed: outcome.fallbackDataUsed,
        validSessionIds: outcome.validSessionIds,
        retrievedSources: outcome.retrievedSources,
        mustMention: testCase.must_mention,
        shouldRefuse: testCase.should_refuse,
      });
      expect(scored.failures).toEqual([]);
    },
  );

  it.each(dayPlanCases.cases.filter((c) => !c.should_refuse).map((c) => [c.id, c] as const))(
    'sends %s to the model, which is why it needs a recording',
    async (_id, testCase) => {
      const generateAdvice = vi.fn(async () => {
        throw new Error('stop at the model call');
      });
      const index = dayPlanCases.cases.indexOf(testCase);
      await expect(
        runDayPlanCase({ ...testCase, index }, { ...realDeps, generateAdvice }),
      ).rejects.toThrow('stop at the model call');
      expect(generateAdvice).toHaveBeenCalledTimes(1);
    },
  );
});

describe('a day-plan case waiting on a recording', () => {
  it('is pending offline when it missed the tape', () => {
    expect(describeDayPlanRecording({ pending: true, missed: true, threw: false, live: false })).toEqual({
      status: 'pending',
      problem: null,
    });
  });

  it('is a failure offline once the tape holds it and the marker is still there', () => {
    const verdict = describeDayPlanRecording({ pending: true, missed: false, threw: false, live: false });
    expect(verdict.status).toBe('scored');
    expect(verdict.problem).toMatch(/remove "recording": "pending"/);
  });

  it('reports only its error when it threw before reaching the tape', () => {
    expect(describeDayPlanRecording({ pending: true, missed: false, threw: true, live: false })).toEqual({
      status: 'scored',
      problem: null,
    });
  });

  it('is only a notice on the live run that recorded it', () => {
    expect(describeDayPlanRecording({ pending: true, missed: false, threw: false, live: true })).toEqual({
      status: 'scored',
      problem: null,
    });
  });

  it('is a tape miss like any other once it is no longer marked pending', () => {
    expect(describeDayPlanRecording({ pending: false, missed: true, threw: false, live: false })).toEqual({
      status: 'missed',
      problem: null,
    });
  });

  it('is scored when it is recorded and unmarked', () => {
    expect(describeDayPlanRecording({ pending: false, missed: false, threw: false, live: false })).toEqual({
      status: 'scored',
      problem: null,
    });
  });
});

describe('whether the day-plan half of a run can be trusted', () => {
  const sound = {
    selfCheckCount: 7,
    selfCheckBrokenCount: 0,
    caseCount: 6,
    reachedCount: 6,
    errorCount: 0,
    tapeMissCount: 0,
  };

  it('permits a run that reached every day-plan case', () => {
    expect(describeUnsoundDayPlan(sound)).toEqual([]);
  });

  it.each([
    ['the self-check had no fixtures', { selfCheckCount: 0 }, /day-plan scorer self-check had no fixtures/],
    ['the case set was empty', { caseCount: 0, reachedCount: 0 }, /no day-plan cases/],
    ['the scorer passed a response it must reject', { selfCheckBrokenCount: 1 }, /day-plan scorer passed 1/],
    ['the loop exited early', { reachedCount: 4 }, /stopped after 4 of 6 day-plan cases/],
    ['a case threw', { errorCount: 1 }, /1 day-plan case\(s\) threw/],
    ['a recorded case missed the tape', { tapeMissCount: 2 }, /2 day-plan request\(s\) had no recording/],
  ])('refuses a run where %s', (_label, overrides, pattern) => {
    const reasons = describeUnsoundDayPlan({ ...sound, ...(overrides as object) });
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(pattern as RegExp);
  });
});

describe('the counts the day-plan soundness check reads', () => {
  const miss = (key: string) => ({ kind: 'completions', key });
  const counts = (results: Array<Record<string, unknown>>) =>
    dayPlanCounts({ selfCheck: [{}, {}], selfCheckBroken: [], results, caseCount: 4 });

  it('counts a pending case as reached and never as a tape miss', () => {
    // The whole reason a pending case is allowed: it misses by construction.
    // Counted as a miss, every commit adding a case would turn CI red.
    expect(counts([{ status: 'pending', misses: [miss('a'), miss('b')] }])).toMatchObject({
      reachedCount: 1,
      tapeMissCount: 0,
      errorCount: 0,
    });
  });

  it('counts every request a recorded case missed', () => {
    expect(counts([{ status: 'missed', misses: [miss('a'), miss('b')] }]).tapeMissCount).toBe(2);
  });

  it('counts a case that threw as an error and as reached', () => {
    expect(counts([{ status: 'error', misses: [] }, { status: 'scored', misses: [] }])).toMatchObject({
      reachedCount: 2,
      errorCount: 1,
      caseCount: 4,
      selfCheckCount: 2,
    });
  });
});
