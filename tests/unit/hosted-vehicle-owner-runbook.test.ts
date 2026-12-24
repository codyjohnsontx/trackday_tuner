import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// docs/beta-runbook.md carries a copy of 20261224000700 for the hosted project,
// which has no migration history and is patched in the SQL editor by hand, so
// the copy has to stay the migration.
//
// Text only, like its twins: tests/db/vehicle-owner.spec.ts runs the migration
// and the runbook's precheck, keys and rollback blocks.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MIGRATION = '20261224000700_child_records_share_vehicle_owner';
const migration = readFileSync(path.join(root, `supabase/migrations/${MIGRATION}.sql`), 'utf8');
const runbook = readFileSync(path.join(root, 'docs/beta-runbook.md'), 'utf8');

function statements(sql: string): string[] {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter((statement) => statement.length > 0);
}

function fencedBlock(marker: string): string {
  const start = runbook.indexOf(marker);
  if (start === -1) throw new Error(`docs/beta-runbook.md has no block opening with ${marker}`);
  return runbook.slice(start, runbook.indexOf('\n```', start));
}

describe('the hosted vehicle-owner block in docs/beta-runbook.md', () => {
  it('is the migration statement for statement, inside one transaction', () => {
    expect(statements(fencedBlock(`-- hosted-vehicle-owner: mirror of supabase/migrations/${MIGRATION}.sql`))).toEqual([
      'begin',
      ...statements(migration),
      'commit',
    ]);
  });
});
