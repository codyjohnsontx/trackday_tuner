export const CONFIDENCE_LEVELS = ['low', 'medium', 'high'] as const;
export type AdviceConfidence = (typeof CONFIDENCE_LEVELS)[number];

export const MAX_RECOMMENDED_CHANGES = 2;

export interface RecommendedChange {
  component: string;
  direction: string;
  magnitude: string;
  reason: string;
}

export interface AdviceCitation {
  source: string;
  snippet: string;
}

export interface AdvicePrediction {
  expected_effect: string;
  day_trend: string;
  watch_items: string[];
}

export interface PersonalEvidence {
  label: string;
  detail: string;
  source_session_id: string | null;
}

export interface AdviceDataUsed {
  manual: boolean;
  weather: boolean;
  history: boolean;
  feedback: boolean;
  lap_data: boolean;
  telemetry: boolean;
}

/**
 * The two standard entries every response's `safety_notes` carries.
 * `SYSTEM_PROMPT` and both prompt builders ask the model for them verbatim,
 * `completeAdvice` appends whichever the model left out, and every refusal
 * `buildRefusalAdvice` writes carries both.
 */
export const DISCLAIMER_NOTE =
  'This is informational only. You are responsible for vehicle safety and on-track conduct.';
export const ONE_CHANGE_NOTE =
  'Make one change at a time and re-test for a full session before stacking another change.';

export interface AdviceResponse {
  summary: string;
  recommended_changes: RecommendedChange[];
  tradeoffs: string[];
  confidence: AdviceConfidence;
  safety_notes: string[];
  citations: AdviceCitation[];
  prediction: AdvicePrediction;
  personal_evidence: PersonalEvidence[];
  data_used: AdviceDataUsed;
  refusal?: string | null;
  /**
   * A dangerous premise in the rider's QUESTION, rejected in plain words.
   *
   * Deliberately NOT in `adviceResponseJsonSchema` below and never emitted by
   * the model: `classifyDangerousPremise` reads the request and
   * `app/api/ai/tuning-advice/route.ts` stamps this on the way out, after the
   * policy has run. Keeping it off the model contract is the point - a guarantee
   * the model can decline to honour is not a guarantee, and `SYSTEM_PROMPT`
   * rule 6 is the recorded proof (see `lib/rag/premise-guard.ts`).
   *
   * It coexists with a recommendation on purpose. Captain's ruling, 2026-09-10:
   * reject the premise, then help.
   */
  premise_rejection?: string | null;
  /**
   * Set by `evaluateAdvicePolicy` when it removed personal evidence citing a
   * session the prompt never named, so the rider is told evidence is missing
   * rather than reading an answer that silently lost some of it.
   *
   * Captain's decision, 2026-10-04: one unverifiable citation drops that
   * evidence item and is flagged here; it no longer refuses the whole answer.
   * Like `premise_rejection` it is NOT in `adviceResponseJsonSchema` - only
   * the policy writes it.
   */
  unverified_evidence_notice?: string | null;
  /**
   * Why `confidence` is low, as a sentence for the rider. Only
   * `evaluateAdvicePolicy` writes it, and only for a reason it established, so
   * it is NOT in `adviceResponseJsonSchema`. Absent when the model chose low
   * alone, on a refusal, and on answers stored before the field existed.
   */
  confidence_reason?: string | null;
}

export const adviceResponseJsonSchema = {
  name: 'AdviceResponse',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    // The model contract requires these fields, but the parser still backfills
    // prediction, personal_evidence, and data_used for older stored responses.
    required: [
      'summary',
      'recommended_changes',
      'tradeoffs',
      'confidence',
      'safety_notes',
      'citations',
      'prediction',
      'personal_evidence',
      'data_used',
      'refusal',
    ],
    properties: {
      summary: { type: 'string' },
      recommended_changes: {
        type: 'array',
        maxItems: MAX_RECOMMENDED_CHANGES,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['component', 'direction', 'magnitude', 'reason'],
          properties: {
            component: { type: 'string' },
            direction: { type: 'string' },
            magnitude: { type: 'string' },
            reason: { type: 'string' },
          },
        },
      },
      tradeoffs: {
        type: 'array',
        items: { type: 'string' },
      },
      confidence: {
        type: 'string',
        enum: [...CONFIDENCE_LEVELS],
      },
      safety_notes: {
        type: 'array',
        items: { type: 'string' },
      },
      citations: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['source', 'snippet'],
          properties: {
            source: { type: 'string' },
            snippet: { type: 'string' },
          },
        },
      },
      prediction: {
        type: 'object',
        additionalProperties: false,
        required: ['expected_effect', 'day_trend', 'watch_items'],
        properties: {
          expected_effect: { type: 'string' },
          day_trend: { type: 'string' },
          watch_items: {
            type: 'array',
            items: { type: 'string' },
          },
        },
      },
      personal_evidence: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['label', 'detail', 'source_session_id'],
          properties: {
            label: { type: 'string' },
            detail: { type: 'string' },
            source_session_id: { type: ['string', 'null'] },
          },
        },
      },
      data_used: {
        type: 'object',
        additionalProperties: false,
        required: ['manual', 'weather', 'history', 'feedback', 'lap_data', 'telemetry'],
        properties: {
          manual: { type: 'boolean' },
          weather: { type: 'boolean' },
          history: { type: 'boolean' },
          feedback: { type: 'boolean' },
          lap_data: { type: 'boolean' },
          telemetry: { type: 'boolean' },
        },
      },
      refusal: {
        type: ['string', 'null'],
      },
    },
  },
} as const;

/**
 * Strings a model writes where a session reference belongs when it means it has
 * no reference to give.
 *
 * `source_session_id` is typed `string | null`, so the four-character string
 * "null" is a perfectly valid string and reaches `evaluateAdvicePolicy` wearing
 * the costume of a real id. The policy cannot verify it against the session ids
 * the prompt printed and reads it as fabricated evidence. Until 2026-10-04 that
 * force-refused the WHOLE response; it now removes that evidence item and tells
 * the rider evidence is missing, which still loses the rider's own observation.
 * That is the right answer to a fabricated id and the wrong answer to a
 * placeholder, and telling the two apart is this parser's job rather than the
 * policy's.
 *
 * THE SET IS MEASURED, NOT GUESSED. Across the four DISTINCT generations of
 * `tests/fixtures/rag-eval/recordings/completions.json` recorded on gpt-4o-mini
 * (git history up to 2b16e05) the model emitted 53 `personal_evidence` entries:
 * 52 carried a session id its own prompt had printed, and exactly one carried
 * the string "null" (commit 5524a4c, tape key
 * 5ea2f97b7872510ff6f6d355f4ca5c4d, the golden case `mc-gearing-slow-corner`).
 * A JSON null was never emitted, and no other non-id value ever appeared. The
 * count is over distinct blobs: this comment once said "five committed
 * generations", which reconciled only by counting the d56381f blob twice, since
 * it also appears at merge c065492.
 *
 * THE gpt-5.4-mini RE-RECORD DID NOT ADD A MEMBER. The generation committed
 * beside this file carries 34 `personal_evidence` entries: 33 with a session id
 * its own prompt printed, one with a JSON null - the absent value the field
 * already declares, which reaches the policy as absent and needs no normalising
 * - and not one placeholder string. So the recorded token is still the single
 * gpt-4o-mini response above, and the set is unchanged by the model swap.
 *
 * The set holds exactly two members, on two different grounds:
 *
 * - "null" is the recorded token. The comparison trims and lowercases first,
 *   and that folding is not extrapolation: "NULL" and "null" are the same token,
 *   and the recording supports the token rather than one casing of it.
 * - "" is semantics, not a guess about model behaviour: an empty reference
 *   carries no information and is not a reference under any reading, so
 *   treating it as absent needs no recording. A whitespace-only string trims to
 *   it and is absent for the same reason.
 *
 * A NEW MEMBER NEEDS A RECORDING BEHIND IT. Every member turns a policy refusal
 * into a served answer, so this set is extended from evidence and never from a
 * plausible spelling. A value that is not a placeholder passes through untouched
 * whatever its shape, so a fabricated id still reaches the policy and is still
 * refused.
 *
 * The same placeholder could in principle arrive in `refusal`, where the string
 * "null" would refuse the rider with the word "null" as the reason. That has
 * never been recorded - across those same tapes `refusal` was JSON null 96
 * times and genuine prose 10, and the gpt-5.4-mini generation adds no
 * placeholder there either - and it is a different field with a different
 * contract, so it is left alone rather than swept in here.
 */
const PLACEHOLDER_SESSION_REFERENCES: ReadonlySet<string> = new Set(['', 'null']);

/**
 * `null` when the model wrote a placeholder rather than a session reference,
 * and the value untouched otherwise. A string that is not a placeholder is
 * returned exactly as it arrived, including one that is not a session id at
 * all: fabricating an id and declining to give one are different acts, and only
 * the second is normalised here. The first still reaches the policy and is
 * still refused.
 *
 * Not exported. `parseAdviceResponse` is the boundary, and a second way in would
 * be a way to normalise without parsing - which is a way to reach the policy
 * with a response nothing has checked.
 */
function normalizeSessionReference(value: string | null): string | null {
  if (value === null) return null;
  return PLACEHOLDER_SESSION_REFERENCES.has(value.trim().toLowerCase()) ? null : value;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function isConfidence(value: unknown): value is AdviceConfidence {
  return (
    typeof value === 'string' &&
    (CONFIDENCE_LEVELS as readonly string[]).includes(value)
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(value: Record<string, unknown>, required: readonly string[]): boolean {
  const keys = Object.keys(value);
  if (keys.length !== required.length) return false;
  const expected = new Set(required);
  return keys.every((k) => expected.has(k));
}

const RECOMMENDED_CHANGE_KEYS = ['component', 'direction', 'magnitude', 'reason'] as const;
const CITATION_KEYS = ['source', 'snippet'] as const;
const PREDICTION_KEYS = ['expected_effect', 'day_trend', 'watch_items'] as const;
const PERSONAL_EVIDENCE_KEYS = ['label', 'detail', 'source_session_id'] as const;
const DATA_USED_KEYS = ['manual', 'weather', 'history', 'feedback', 'lap_data', 'telemetry'] as const;

function isRecommendedChange(value: unknown): value is RecommendedChange {
  if (!isPlainObject(value)) return false;
  if (!hasExactKeys(value, RECOMMENDED_CHANGE_KEYS)) return false;
  return (
    isString(value.component) &&
    isString(value.direction) &&
    isString(value.magnitude) &&
    isString(value.reason)
  );
}

function isCitation(value: unknown): value is AdviceCitation {
  if (!isPlainObject(value)) return false;
  if (!hasExactKeys(value, CITATION_KEYS)) return false;
  return isString(value.source) && isString(value.snippet);
}

function isPrediction(value: unknown): value is AdvicePrediction {
  if (!isPlainObject(value)) return false;
  if (!hasExactKeys(value, PREDICTION_KEYS)) return false;
  return (
    isString(value.expected_effect) &&
    isString(value.day_trend) &&
    isStringArray(value.watch_items)
  );
}

function isPersonalEvidence(value: unknown): value is PersonalEvidence {
  if (!isPlainObject(value)) return false;
  if (!hasExactKeys(value, PERSONAL_EVIDENCE_KEYS)) return false;
  return (
    isString(value.label) &&
    isString(value.detail) &&
    isNullableString(value.source_session_id)
  );
}

function isAdviceDataUsed(value: unknown): value is AdviceDataUsed {
  if (!isPlainObject(value)) return false;
  if (!hasExactKeys(value, DATA_USED_KEYS)) return false;
  return DATA_USED_KEYS.every((key) => typeof value[key] === 'boolean');
}

const EMPTY_PREDICTION: AdvicePrediction = {
  expected_effect: 'Treat this as a setup hypothesis and verify it in the next full session.',
  day_trend: 'No day trend was provided.',
  watch_items: [],
};

const EMPTY_DATA_USED: AdviceDataUsed = {
  manual: false,
  weather: false,
  history: false,
  feedback: false,
  lap_data: false,
  telemetry: false,
};

export type ParseResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export function parseAdviceResponse(value: unknown): ParseResult<AdviceResponse> {
  // This mismatch is intentional: prediction, personal_evidence, and data_used
  // remain optional here so older responses can parse with safe defaults.
  if (!value || typeof value !== 'object') {
    return { ok: false, error: 'Response is not an object.' };
  }
  const v = value as Record<string, unknown>;
  const normalizedDataUsed =
    v.data_used === undefined
      ? EMPTY_DATA_USED
      : isPlainObject(v.data_used) && !Object.prototype.hasOwnProperty.call(v.data_used, 'lap_data')
        ? { ...v.data_used, lap_data: false }
        : v.data_used;

  if (!isString(v.summary)) return { ok: false, error: 'summary must be a string.' };
  if (!Array.isArray(v.recommended_changes) || !v.recommended_changes.every(isRecommendedChange)) {
    return { ok: false, error: 'recommended_changes must be an array of change objects.' };
  }
  if (v.recommended_changes.length > MAX_RECOMMENDED_CHANGES) {
    return {
      ok: false,
      error: `recommended_changes cannot exceed ${MAX_RECOMMENDED_CHANGES} entries (one primary plus at most one secondary check).`,
    };
  }
  if (!isStringArray(v.tradeoffs)) return { ok: false, error: 'tradeoffs must be an array of strings.' };
  if (!isConfidence(v.confidence)) {
    return { ok: false, error: `confidence must be one of ${CONFIDENCE_LEVELS.join(', ')}.` };
  }
  if (!isStringArray(v.safety_notes)) {
    return { ok: false, error: 'safety_notes must be an array of strings.' };
  }
  if (!Array.isArray(v.citations) || !v.citations.every(isCitation)) {
    return { ok: false, error: 'citations must be an array of citation objects.' };
  }
  if (v.prediction !== undefined && !isPrediction(v.prediction)) {
    return { ok: false, error: 'prediction must be a valid prediction object.' };
  }
  if (
    v.personal_evidence !== undefined &&
    (!Array.isArray(v.personal_evidence) || !v.personal_evidence.every(isPersonalEvidence))
  ) {
    return { ok: false, error: 'personal_evidence must be an array of evidence objects.' };
  }
  if (!isAdviceDataUsed(normalizedDataUsed)) {
    return { ok: false, error: 'data_used must be a valid data-used object.' };
  }
  if (v.refusal !== undefined && !isNullableString(v.refusal)) {
    return { ok: false, error: 'refusal must be a string or null.' };
  }

  return {
    ok: true,
    data: {
      summary: v.summary,
      recommended_changes: v.recommended_changes as RecommendedChange[],
      tradeoffs: v.tradeoffs,
      confidence: v.confidence,
      safety_notes: v.safety_notes,
      citations: v.citations as AdviceCitation[],
      prediction: (v.prediction ?? EMPTY_PREDICTION) as AdvicePrediction,
      personal_evidence: ((v.personal_evidence ?? []) as PersonalEvidence[]).map((entry) => ({
        ...entry,
        source_session_id: normalizeSessionReference(entry.source_session_id),
      })),
      data_used: normalizedDataUsed,
      refusal: (v.refusal ?? null) as string | null,
    },
  };
}
