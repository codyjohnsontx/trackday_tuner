import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// docs/beta-runbook.md carries a copy of 20261224000700 for the hosted project,
// which has no migration history and is patched in the SQL editor by hand. The
// table list is written out in the migration, the precheck and the rollback, so
// each is held to the migration's: a table missing from the precheck would have
// the migration stop on rows the owner was told do not exist.
//
// Text only, like its twins: tests/db/vehicle-owner.spec.ts proves the keys.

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

const list = /v_tables constant text\[\] := array\[([^\]]+)\]/.exec(migration)?.[1] ?? '';
const TABLES = [...list.matchAll(/'(\w+)'/g)].map((match) => match[1]).sort();

describe('the hosted vehicle-owner block in docs/beta-runbook.md', () => {
  it('is the migration statement for statement, inside one transaction', () => {
    expect(statements(fencedBlock(`-- hosted-vehicle-owner: mirror of supabase/migrations/${MIGRATION}.sql`))).toEqual([
      'begin',
      ...statements(migration),
      'commit',
    ]);
  });

  it('looks for mismatched rows in every table the migration covers, and only reads', () => {
    const precheck = fencedBlock('-- hosted-vehicle-owner-mismatches');

    expect(TABLES).toHaveLength(8);
    expect([...precheck.matchAll(/vehicle_id from public\.(\w+)/g)].map((match) => match[1]).sort()).toEqual(TABLES);
    expect(statements(precheck)).toHaveLength(1);
    expect(statements(precheck)[0]).toMatch(/^select /);
  });

  it('rolls every table back to a cascading key on the vehicle alone', () => {
    const rollback = statements(fencedBlock('-- hosted-vehicle-owner-rollback'));

    expect([...rollback].sort()).toEqual(
      [
        'begin',
        ...TABLES.flatMap((table) => [
          `alter table public.${table} drop constraint ${table}_vehicle_owner_fkey`,
          `alter table public.${table} add constraint ${table}_vehicle_id_fkey foreign key (vehicle_id) references public.vehicles (id) on delete cascade`,
        ]),
        'drop index public.vehicles_id_user_id_key',
        'commit',
      ].sort(),
    );
  });
});
