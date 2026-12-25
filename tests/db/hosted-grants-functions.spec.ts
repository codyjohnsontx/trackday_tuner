import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { runAsPostgres } from '@/tests/db/helpers/auth-database';

/**
 * The function check the hosted grants in docs/beta-runbook.md start and finish
 * with, run as written there against a database built from supabase/migrations.
 *
 * Every change a case makes is rolled back in the transaction that made it.
 */

const MEMORY_FEEDBACK =
  'public.record_race_engineer_memory_feedback(uuid, uuid, uuid, uuid, text, date, text, text[], text)';
const SESSION_OUTCOME =
  'public.save_session_outcome(uuid, uuid, uuid, uuid, text, smallint, text[], text, smallint)';

const DECIDED = { present: 't', anon: 'f', authenticated: 't' };
const MISSING = { present: 'f', anon: '', authenticated: '' };

function functionCheck(): string {
  const marker = '-- hosted-grants-functions:';
  const runbook = readFileSync(path.join(process.cwd(), 'docs/beta-runbook.md'), 'utf8');
  const start = runbook.indexOf(marker);
  if (start === -1) throw new Error(`docs/beta-runbook.md has no block opening with ${marker}`);
  const end = runbook.indexOf('\n```', start);
  if (end === -1) throw new Error(`the block opening with ${marker} never closes`);
  return runbook.slice(start, end);
}

function checkAfter(change: string) {
  const result = runAsPostgres(`${change}\n${functionCheck()}\nrollback;`);
  expect(result.ok, result.stderr).toBe(true);
  return Object.fromEntries(
    result.stdout
      .split('\n')
      .filter((line) => line.includes('|'))
      .map((line) => {
        const [signature, present, anon, authenticated] = line.split('|');
        return [signature, { present, anon, authenticated }];
      }),
  );
}

test.describe('the hosted grants function check', () => {
  test('reports both functions present, with execute for riders and not for anon', () => {
    expect(checkAfter('')).toEqual({ [MEMORY_FEEDBACK]: DECIDED, [SESSION_OUTCOME]: DECIDED });
  });

  for (const [missing, kept] of [
    [MEMORY_FEEDBACK, SESSION_OUTCOME],
    [SESSION_OUTCOME, MEMORY_FEEDBACK],
  ]) {
    test(`reports only the missing function when ${missing.split('(')[0]} is dropped`, () => {
      expect(checkAfter(`drop function ${missing};`)).toEqual({ [missing]: MISSING, [kept]: DECIDED });
      expect(checkAfter('')).toEqual({ [missing]: DECIDED, [kept]: DECIDED });
    });

    test(`reports ${missing.split('(')[0]} when its execute privilege was never decided`, () => {
      const undecided = `
        revoke execute on function ${missing} from authenticated;
        grant execute on function ${missing} to public;
      `;
      expect(checkAfter(undecided)).toEqual({ [missing]: { ...DECIDED, anon: 't' }, [kept]: DECIDED });
    });

    test(`reports ${missing.split('(')[0]} when riders were not granted execute`, () => {
      expect(checkAfter(`revoke execute on function ${missing} from authenticated;`)).toEqual({
        [missing]: { ...DECIDED, authenticated: 'f' },
        [kept]: DECIDED,
      });
    });
  }
});
