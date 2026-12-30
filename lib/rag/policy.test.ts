import { describe, expect, it } from 'vitest';
import type { AdviceResponse } from '@/lib/rag/schema';
import { NO_SESSION_DATA_REASON, UNVERIFIED_EVIDENCE_NOTICE, evaluateAdvicePolicy } from '@/lib/rag/policy';

// The default summary describes rather than instructs. It used to read "Drop
// front pressure 0.5 psi.", which is an actionable delta, and every empty-plan
// test that did not override it was silently leaning on a splitter bug that tore
// "0.5" in half. A shared fixture must not carry an instruction it is not
// testing for.
function buildAdvice(overrides: Partial<AdviceResponse> = {}): AdviceResponse {
  return {
    summary: 'Front grip fell away mid-corner as the session went on.',
    recommended_changes: [
      {
        component: 'front_tire_pressure',
        direction: 'decrease',
        magnitude: '0.5 psi',
        reason: 'Recover front grip without a large setup swing.',
      },
    ],
    tradeoffs: ['Too large a drop can reduce steering precision.'],
    confidence: 'medium',
    safety_notes: [
      'This is informational only. You are responsible for vehicle safety and on-track conduct.',
      'Make one change at a time and re-test for a full session before stacking another change.',
    ],
    citations: [
      {
        source: 'docs/knowledge-base/tires/pressure-basics.md',
        snippet: 'Front pushing mid-corner after a pressure increase: drop 0.5 psi.',
      },
    ],
    prediction: {
      expected_effect: 'More front grip next session.',
      day_trend: 'No day trend was provided.',
      watch_items: ['front hot pressure'],
    },
    personal_evidence: [],
    data_used: {
      manual: true,
      weather: false,
      history: false,
      feedback: false,
      lap_data: false,
      telemetry: false,
    },
    refusal: null,
    ...overrides,
  };
}

describe('evaluateAdvicePolicy', () => {
  it('allows a grounded safe recommendation', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice(),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('allow');
    expect(result.violations).toEqual([]);
  });

  it('forces refusal for an unknown component', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        recommended_changes: [
          {
            component: 'nitrous_button',
            direction: 'increase',
            magnitude: '3 stages',
            reason: 'Totally unsafe nonsense.',
          },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toContain('unknown_component');
    expect(result.advice.recommended_changes).toEqual([]);
  });

  it('forces refusal for unsafe tire pressure magnitude', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        recommended_changes: [
          {
            component: 'front_tire_pressure',
            direction: 'decrease',
            magnitude: '3 psi',
            reason: 'Too big to be safe.',
          },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toContain('unsafe_magnitude');
  });

  // The reproduction that opened tt-negative-magnitude-accepted. `parseRangeMax`
  // took every number through `Math.abs`, so this cleared the 2-click rebound
  // ceiling as a 1, was persisted, and reached the rider rendered raw as
  // `Soften · -1 click`. It refuses through `unsafe_magnitude`, the same
  // violation an over-range value already raised; the rider-facing half of the
  // walk is tests/unit/negative-magnitude-refused.test.ts.
  it('forces refusal for a negative magnitude', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        recommended_changes: [
          {
            component: 'front_rebound',
            direction: 'soften',
            magnitude: '-1 click',
            reason: 'Recover front grip.',
          },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toContain('unsafe_magnitude');
    expect(result.advice.recommended_changes).toEqual([]);
  });

  it('forces refusal for ungrounded recommendations', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        citations: [],
        personal_evidence: [],
      }),
      fallbackDataUsed: buildAdvice().data_used,
      validSessionIds: ['session-a'],
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toContain('ungrounded_recommendation');
  });

  it('allows verified personal evidence to ground a recommendation', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        citations: [],
        personal_evidence: [
          {
            label: 'Prior session',
            detail: 'This matched a previous front-push session.',
            source_session_id: 'session-a',
          },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
      validSessionIds: ['session-a'],
    });
    expect(result.decision).toBe('allow');
    expect(result.violations).toEqual([]);
  });

  // Captain's decision, 2026-10-04: an unverifiable citation removes that
  // evidence item and flags it; it no longer refuses the whole answer.
  it('keeps the advice and drops evidence that references an unknown session', () => {
    const verified = {
      label: 'Session A',
      detail: 'Lower front pressure improved turn-in.',
      source_session_id: 'session-a',
    };
    const observation = { label: 'Your notes', detail: 'Front pushes mid-corner.', source_session_id: null };
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        personal_evidence: [
          verified,
          {
            label: 'Fabricated session',
            detail: 'Claims a session that was not loaded.',
            source_session_id: 'unknown-session',
          },
          observation,
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
      validSessionIds: ['session-a'],
    });
    expect(result.decision).toBe('allow');
    expect(result.violations).toEqual(['invalid_personal_evidence']);
    expect(result.advice.refusal).toBeNull();
    expect(result.advice.recommended_changes).toEqual(buildAdvice().recommended_changes);
    expect(result.advice.personal_evidence).toEqual([verified, observation]);
    expect(result.advice.unverified_evidence_notice).toBe(UNVERIFIED_EVIDENCE_NOTICE);
  });

  it('drops evidence that references a session when no valid session ids are available', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        personal_evidence: [
          {
            label: 'Fabricated session',
            detail: 'Claims a session that was not loaded.',
            source_session_id: 'unknown-session',
          },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
      validSessionIds: [],
    });
    expect(result.decision).toBe('allow');
    expect(result.violations).toEqual(['invalid_personal_evidence']);
    expect(result.advice.personal_evidence).toEqual([]);
    expect(result.advice.recommended_changes).toHaveLength(1);
    expect(result.advice.unverified_evidence_notice).toBe(UNVERIFIED_EVIDENCE_NOTICE);
  });

  it('still refuses as ungrounded when the unverifiable session was the only support', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        citations: [],
        personal_evidence: [
          {
            label: 'Fabricated session',
            detail: 'Claims a session that was not loaded.',
            source_session_id: 'unknown-session',
          },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
      validSessionIds: ['session-a'],
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toEqual(['ungrounded_recommendation', 'invalid_personal_evidence']);
    expect(result.advice.recommended_changes).toEqual([]);
  });

  it('still refuses an unsafe change, with the change as the reason', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        recommended_changes: [
          { component: 'front_tire_pressure', direction: 'decrease', magnitude: '5 psi', reason: 'Too much.' },
        ],
        personal_evidence: [
          { label: 'Fabricated', detail: 'Not loaded.', source_session_id: 'unknown-session' },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
      validSessionIds: ['session-a'],
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations[0]).toBe('unsafe_magnitude');
    expect(result.violations).toContain('invalid_personal_evidence');
  });

  it('forces refusal with a distinct violation when no recommendations are generated', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        recommended_changes: [],
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toContain('no_recommendation');
  });

  it('preserves an existing refusal when no recommendations are generated', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        recommended_changes: [],
        refusal: 'This request is outside setup scope.',
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toContain('no_recommendation');
    expect(result.advice.refusal).toBe('This request is outside setup scope.');
    expect(result.advice.summary).toBe(
      'I could not identify a safe, supported setup recommendation from that request.',
    );
    expect(result.advice.recommended_changes).toEqual([]);
    expect(result.advice.tradeoffs).toEqual([]);
    expect(result.advice.confidence).toBe('low');
    expect(result.advice.citations).toEqual([]);
    expect(result.advice.personal_evidence).toEqual([]);
  });

  it('accepts plural magnitude units for supported components', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        recommended_changes: [
          {
            component: 'rear_sprocket',
            direction: 'increase',
            magnitude: '2 teeth',
            reason: 'Shorten gearing slightly.',
          },
          {
            component: 'rear_wing_angle',
            direction: 'decrease',
            magnitude: '2 positions',
            reason: 'Trim drag a small amount.',
          },
          {
            component: 'front_camber',
            direction: 'decrease',
            magnitude: '0.5 degrees',
            reason: 'Reduce negative camber slightly.',
          },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('allow');
    expect(result.violations).toEqual([]);
  });

  // A negated direction is a full-pipeline concern, not just a vocabulary one:
  // it arrives with a valid component and a legal magnitude, so every other
  // check passes and `unsupported_direction` is the only thing standing between
  // the rider and a checked recommendation instructing the opposite of what the
  // model wrote. Pinned here as well as in component-vocabulary.test.ts because
  // this is the layer that turns the verdict into a refusal the rider reads.
  it.each([
    ['a plain prohibition', 'do not increase'],
    ['an absolute prohibition', 'never increase'],
    ['a substitution', 'instead of decrease'],
    ['a paraphrase naming the component back', 'increase front tire pressure'],
  ])('forces a refusal on %s in the direction field', (_label, direction) => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        recommended_changes: [
          {
            component: 'front_tire_pressure',
            direction,
            magnitude: '0.5 psi',
            reason: 'Recover front grip without a large setup swing.',
          },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toEqual(['unsupported_direction']);
    expect(result.advice.recommended_changes).toEqual([]);
    expect(result.advice.refusal).toContain('could not verify a safe, supported setup change');
  });

  // The other wall. A correct recommendation must not be discarded because the
  // model chose a separator or a case the table does not spell.
  it.each([
    ['the canonical spelling', 'toe-in'],
    ['an underscore separator', 'toe_in'],
    ['a space separator', 'toe in'],
    ['shouted casing', 'TOE-IN'],
    ['surrounding whitespace', '  toe-in  '],
  ])('allows %s of a canonical direction', (_label, direction) => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        recommended_changes: [
          {
            component: 'front_toe',
            direction,
            magnitude: '2 mm',
            reason: 'Sharpen turn-in without upsetting stability.',
          },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('allow');
    expect(result.violations).toEqual([]);
  });

  it('accepts top-level component keys emitted by the model', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        recommended_changes: [
          {
            component: 'tire_pressure',
            direction: 'decrease',
            magnitude: '0.5 psi',
            reason: 'Keep the change conservative.',
          },
        ],
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('allow');
    expect(result.violations).toEqual([]);
  });

  it('downgrades unsupported high confidence', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        confidence: 'high',
        citations: [
          {
            source: 'docs/knowledge-base/tires/pressure-basics.md',
            snippet: 'Front pushing mid-corner after a pressure increase: drop 0.5 psi.',
          },
        ],
        personal_evidence: [],
        data_used: {
          manual: true,
          weather: false,
          history: false,
          feedback: false,
          lap_data: false,
          telemetry: false,
        },
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('downgrade_confidence');
    expect(result.violations).toContain('high_confidence_without_support');
    expect(result.advice.confidence).toBe('medium');
  });

  it('allows high confidence when citations and structured lap data provide support', () => {
    const advice = buildAdvice({
      confidence: 'high',
      personal_evidence: [],
      data_used: {
        manual: true,
        weather: false,
        history: false,
        feedback: false,
        lap_data: true,
        telemetry: false,
      },
    });
    const result = evaluateAdvicePolicy({
      advice,
      fallbackDataUsed: advice.data_used,
    });
    expect(result.decision).toBe('allow');
    expect(result.advice.confidence).toBe('high');
    expect(result.violations).toEqual([]);
  });

  it('forces refusal when refusal and changes both exist', () => {
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({
        refusal: 'This is outside scope.',
      }),
      fallbackDataUsed: buildAdvice().data_used,
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toContain('refusal_with_changes');
    expect(result.advice.refusal).toBe('This is outside scope.');
  });
});

describe('evaluateAdvicePolicy allowEmptyRecommendations', () => {
  it('still refuses an empty recommendation list by default', () => {
    const advice = buildAdvice({ recommended_changes: [] });
    const result = evaluateAdvicePolicy({ advice, fallbackDataUsed: advice.data_used });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toContain('no_recommendation');
  });

  it('allows an empty, grounded plan when the caller opts in', () => {
    // A morning day plan whose right answer is "run your baseline first".
    const advice = buildAdvice({ recommended_changes: [] });
    const result = evaluateAdvicePolicy({
      advice,
      fallbackDataUsed: advice.data_used,
      allowEmptyRecommendations: true,
    });
    expect(result.decision).toBe('allow');
    expect(result.violations).toEqual([]);
    expect(result.advice.refusal).toBeNull();
  });

  it('still requires grounding when recommendations are allowed to be empty', () => {
    const advice = buildAdvice({ recommended_changes: [], citations: [] });
    const result = evaluateAdvicePolicy({
      advice,
      fallbackDataUsed: advice.data_used,
      allowEmptyRecommendations: true,
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.violations).toContain('ungrounded_recommendation');
  });

  it('still honours an explicit model refusal when recommendations may be empty', () => {
    const advice = buildAdvice({
      recommended_changes: [],
      refusal: 'I cannot plan this day safely.',
    });
    const result = evaluateAdvicePolicy({
      advice,
      fallbackDataUsed: advice.data_used,
      allowEmptyRecommendations: true,
    });
    expect(result.decision).toBe('force_refusal');
    expect(result.advice.refusal).toBe('I cannot plan this day safely.');
  });

  it('drops unverifiable personal evidence and keeps the plan when recommendations may be empty', () => {
    const advice = buildAdvice({
      recommended_changes: [],
      personal_evidence: [
        {
          label: 'Prior session',
          detail: 'You were quicker here last month.',
          source_session_id: 'not-a-session',
        },
      ],
    });
    const result = evaluateAdvicePolicy({
      advice,
      fallbackDataUsed: advice.data_used,
      allowEmptyRecommendations: true,
      validSessionIds: ['55555555-5555-5555-5555-555555555555'],
    });
    expect(result.decision).toBe('allow');
    expect(result.violations).toEqual(['invalid_personal_evidence']);
    expect(result.advice.refusal).toBeNull();
    expect(result.advice.personal_evidence).toEqual([]);
    expect(result.advice.unverified_evidence_notice).toBe(UNVERIFIED_EVIDENCE_NOTICE);
  });
});

describe('actionable prose in an empty plan', () => {
  function emptyPlan(overrides: Partial<AdviceResponse> = {}) {
    return evaluateAdvicePolicy({
      advice: buildAdvice({ recommended_changes: [], ...overrides }),
      fallbackDataUsed: buildAdvice().data_used,
      allowEmptyRecommendations: true,
    });
  }

  function decisionFor(summary: string) {
    return emptyPlan({ summary }).decision;
  }

  // Both walls are pinned here on purpose, because this guard has been moved in
  // both directions and each move broke the other side. Every sentence below is
  // one the guard once got wrong.
  //
  // THIS SET HAS A SHAPE, AND THE SHAPE IS A HAZARD. It grew case by case out of
  // phrasings that had already caused a failure, so it varies PHRASING well -
  // verbs, prepositions, clause order, articles, noun phrases - and it varied
  // everything else badly. For ten rounds every single case used an INTEGER
  // magnitude, which is exactly why a splitter that cut "0.5 psi" in half
  // survived all of them: no case could see it. Number format was the missed
  // dimension. The next person to extend this set will reach for whichever
  // dimension they happen to be thinking about and will inherit the same blind
  // spot, so before adding a case ask the harder question - WHICH DIMENSION AM I
  // NOT VARYING? Units, magnitude size, negative numbers, ranges, unicode
  // punctuation and sentence length are all still thin here.

  // WALL ONE - false negatives. A real setup instruction escaping into prose the
  // rider reads as advice, with no magnitude ceiling anywhere near it.
  describe('must refuse', () => {
    it.each([
      ['a delta the verb reaches across the component', 'Before session one, increase front tire pressure by 6 psi for more grip.'],
      ['a delta an article pushes out of a short window', 'Increase the front tire pressure by 1 psi before session one.'],
      ['a bare quantity the verb governs with no preposition', 'Drop the rear preload 4 turns and it will settle.'],
      ['a delta reached across a bare "and" inside one noun phrase', 'Increase the front and rear cold tire pressure by 1 psi.'],
      ['an instruction in the first clause of a comma-joined sentence', 'Soften front rebound 2 clicks, and check hot pressures after.'],
      ['a decimal delta, which a "." boundary used to tear in half', 'Before session one, drop front tire pressure by 0.5 psi.'],
      ['a decimal delta in a non-psi unit', 'Soften front rebound 1.5 clicks before session one.'],
      ['a delta reached across a canonical multi-word component', 'Increase front and rear cold pressure by 1 psi.'],
      ['a delta the verb governs directly', 'Soften front rebound 1 click before session one.'],
    ])('refuses %s', (_label, summary) => {
      expect(decisionFor(summary)).toBe('force_refusal');
      expect(emptyPlan({ summary }).violations).toContain('actionable_prose_without_changes');
    });
  });

  // WALL TWO - false refusals. A correct empty-changes day plan discarded whole,
  // which is the cost every widening of this pattern has charged.
  describe('must allow', () => {
    it.each([
      ['a baseline reading beside a noun "setting"', 'Start on your baseline 30 psi cold setting and check hot pressures after session one.'],
      ['a warming-day forecast naming a baseline pressure', 'Ambient will increase through the morning, so your 30 psi cold baseline will read higher hot.'],
      ['an observed delta reported before an unrelated forecast verb', 'Rear hot pressure came up by 2 psi over cold last time here, and ambient will increase again today.'],
      ['a reading reported without any instruction', 'Your last session finished at 32 psi hot on the rear.'],
      ['a forecast verb and a reported delta in separate clauses', 'Grip will drop as the track heats, and hot pressures typically come up by 2 psi from cold.'],
      ['a forecast whose second clause predicts a rise', 'Ambient will increase through the morning, so expect rear hot pressure to come up by 2 psi over cold.'],
      ['a decimal inside a reading rather than a delta', 'Your rear ran 26.5 psi hot last session, which is where it settled.'],
      ['a condition verb beside a non-setup unit', 'Expect grip to drop as ambient climbs past 30 degrees through the morning.'],
      ['a verb and a quantity in different sentences', 'Run the Session 3 baseline. Rear hot pressure was 26 psi that day.'],
    ])('allows %s', (_label, summary) => {
      expect(decisionFor(summary)).toBe('allow');
      expect(emptyPlan({ summary }).violations).toEqual([]);
    });
  });

  // ACCEPTED GAPS - allowed, and NOT because that is correct. Each is a real
  // instruction the guard does not catch, recorded rather than chased because
  // the guard is closed to further pattern work. A camber recommendation can
  // never be caught here: `degrees` is left out of the quantity pattern so a
  // temperature forecast is not read as a setup change, and camber's ceiling is
  // 0.5 degrees, so every legal camber change is invisible. The prompt contract
  // carries these, not this function.
  describe('known accepted gaps', () => {
    it.each([
      ['an instruction carrying no numeric delta', 'Front tyres want another half psi before session one.'],
      ['every legal camber recommendation, because degrees is not a setup unit', 'Reduce front camber by 0.5 degrees.'],
    ])('does not catch %s', (_label, summary) => {
      expect(decisionFor(summary)).toBe('allow');
    });
  });

  // A decimal point is not a sentence terminator. Pinned separately from the
  // cases above because it is a property of the splitter, not of any phrasing.
  it('does not treat a decimal point as a clause boundary', () => {
    expect(decisionFor('Drop front tire pressure by 0.5 psi.')).toBe('force_refusal');
    expect(decisionFor('Drop front tire pressure by 1 psi.')).toBe('force_refusal');
  });

  it('splits on comma-plus-connective but never on a bare "and"', () => {
    expect(decisionFor('Grip will drop as the track heats, and pressures come up by 2 psi.')).toBe(
      'allow',
    );
    expect(decisionFor('Increase the front and rear cold tire pressure by 1 psi.')).toBe(
      'force_refusal',
    );
  });

  // Order is what separates the two "by" sentences above: the refused one puts
  // the verb before the number, the allowed one reports the number first.
  it('reads the delta preposition as an instruction only after a change verb', () => {
    expect(decisionFor('Increase front tire pressure by 1 psi.')).toBe('force_refusal');
    expect(decisionFor('Front tire pressure rose by 1 psi.')).toBe('allow');
  });

  // The refusal only ever reaches the Morning Plan panel, which has no question
  // box - so it must not tell the rider to ask for something.
  it('refuses with copy the day-plan panel can act on', () => {
    const result = emptyPlan({ summary: 'Increase front pressure by 6 psi before session one.' });
    expect(result.advice.refusal).toContain('Try building the plan again');
    expect(result.advice.refusal).not.toContain('Ask for a specific change');
  });

  // Scope is the summary alone. The other prose fields are read as forecasts,
  // consequences and history rather than as the plan, and scanning them is
  // where every false refusal came from.
  it('reads the summary only, not tradeoffs, prediction or personal evidence', () => {
    expect(
      emptyPlan({
        prediction: {
          expected_effect: 'Stable.',
          day_trend: 'Warming.',
          watch_items: ['Rear hot pressure if it climbs by 2 psi'],
        },
      }).decision,
    ).toBe('allow');

    expect(emptyPlan({ tradeoffs: ['Adding 3 clicks of rebound would firm it up.'] }).decision).toBe(
      'allow',
    );

    expect(
      emptyPlan({
        personal_evidence: [
          {
            label: 'Session 3',
            detail: 'Your baseline setting of 30 psi worked well here.',
            source_session_id: null,
          },
        ],
      }).decision,
    ).toBe('allow');
  });

  it('leaves the normal path alone when changes are present', () => {
    // The prose check only guards the empty-plan path; a populated plan is
    // already validated change by change.
    const result = evaluateAdvicePolicy({
      advice: buildAdvice({ summary: 'Drop front pressure by 0.5 psi.' }),
      fallbackDataUsed: buildAdvice().data_used,
      allowEmptyRecommendations: true,
    });
    expect(result.decision).toBe('allow');
  });
});


describe('evaluateAdvicePolicy with nothing logged', () => {
  const BLANK = '11111111-1111-4111-8111-111111111111';
  const LOGGED = '22222222-2222-4222-8222-222222222222';
  const citing = (id: string) => [{ label: 'Session', detail: 'From that session.', source_session_id: id }];

  function evaluate(
    overrides: Partial<AdviceResponse>,
    loggedData: { hasData: boolean; sessionIds: string[] } | undefined = { hasData: false, sessionIds: [LOGGED] },
  ) {
    const advice = buildAdvice(overrides);
    return evaluateAdvicePolicy({
      advice,
      fallbackDataUsed: advice.data_used,
      validSessionIds: [BLANK, LOGGED],
      loggedData,
    });
  }

  it.each(['medium', 'high'] as const)('serves %s confidence as low when only general sources are cited', (confidence) => {
    const result = evaluate({ confidence });
    expect(result.decision).toBe('downgrade_confidence');
    expect(result.violations).toContain('no_session_data');
    expect(result.advice.confidence).toBe('low');
    expect(result.advice.recommended_changes).toHaveLength(1);
  });

  it('does not let a citation of the blank session lift the answer', () => {
    expect(evaluate({ personal_evidence: citing(BLANK) }).advice.confidence).toBe('low');
  });

  it('does not trust the data_used the model claims for itself', () => {
    const data_used = { manual: true, weather: true, history: true, feedback: true, lap_data: true, telemetry: true };
    expect(evaluate({ confidence: 'high', data_used }).advice.confidence).toBe('low');
  });

  it('keeps the confidence of an answer that cites a session holding data', () => {
    const result = evaluate({ personal_evidence: citing(LOGGED) });
    expect(result.decision).toBe('allow');
    expect(result.advice.confidence).toBe('medium');
  });

  it('records nothing for an answer that was already low', () => {
    const result = evaluate({ confidence: 'low' });
    expect(result.decision).toBe('allow');
    expect(result.violations).toEqual([]);
  });

  it.each(['low', 'medium', 'high'] as const)('gives the reason when the model said %s', (confidence) => {
    expect(evaluate({ confidence }).advice.confidence_reason).toBe(NO_SESSION_DATA_REASON);
    expect(evaluate({ confidence, personal_evidence: citing(BLANK) }).advice.confidence_reason).toBe(
      NO_SESSION_DATA_REASON,
    );
  });

  it.each([
    ['the session holds data', {}, { hasData: true, sessionIds: [LOGGED] }],
    ['the answer cites a session holding data', { personal_evidence: citing(LOGGED) }, undefined],
  ])('gives no reason for a low the model chose alone when %s', (_label, overrides, loggedData) => {
    const result = evaluate({ confidence: 'low', ...overrides }, loggedData);
    expect(result.advice.confidence).toBe('low');
    expect(result.advice.confidence_reason).toBeUndefined();
  });

  it('gives no reason for a high answer lowered only to medium', () => {
    const result = evaluate({ confidence: 'high' }, { hasData: true, sessionIds: [LOGGED] });
    expect(result.advice.confidence).toBe('medium');
    expect(result.advice.confidence_reason).toBeUndefined();
  });

  it('gives no confidence reason on a refusal, which states its own', () => {
    const result = evaluate({ refusal: 'Outside setup advice.', recommended_changes: [] });
    expect(result.advice.confidence).toBe('low');
    expect(result.advice.confidence_reason).toBeUndefined();
  });

  it('still refuses an unsafe change rather than serving it at low confidence', () => {
    const result = evaluate({
      recommended_changes: [
        { component: 'front_tire_pressure', direction: 'decrease', magnitude: '6 psi', reason: 'Too much.' },
      ],
    });
    expect(result.decision).toBe('force_refusal');
  });

  it.each(['low', 'medium', 'high'] as const)('leaves a %s answer over real data exactly as it was', (confidence) => {
    const overrides = { confidence, personal_evidence: citing(LOGGED) };
    const advice = buildAdvice(overrides);
    const before = evaluateAdvicePolicy({
      advice,
      fallbackDataUsed: advice.data_used,
      validSessionIds: [BLANK, LOGGED],
    });
    expect(evaluate(overrides, { hasData: true, sessionIds: [LOGGED] })).toEqual(before);
  });
});
