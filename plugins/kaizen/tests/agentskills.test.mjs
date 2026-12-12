import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isSpecFile, readAgentSkills, specFiles } from '../scripts/agentskills.mjs';
import { PLUGIN, cleanup, tempRepo } from './helpers.mjs';

const FIXTURES = join(PLUGIN, 'tests', 'fixtures', 'agent-skills');

function withFixtures(files = null) {
  const dir = tempRepo({}, { commit: false });
  cpSync(FIXTURES, dir, { recursive: true });
  if (files) for (const [p, text] of Object.entries(files)) writeFileSync(join(dir, p), text);
  return dir;
}

test('agent-skills: reads the spec, its boundaries and sections', () => {
  const dir = withFixtures();
  try {
    const { spec } = readAgentSkills(dir);
    assert.equal(spec.path, 'SPEC.md');
    assert.equal(spec.title, 'Orders CSV export');
    assert.ok(spec.sections.includes('Objective') && spec.sections.includes('Success Criteria'));
    assert.deepEqual(spec.boundaries.always, ['run `bin/rails test` before commits']);
    assert.deepEqual(spec.boundaries.ask, ['database schema changes, adding dependencies']);
    assert.deepEqual(spec.boundaries.never, ['commit secrets', 'edit `vendor/`']);
  } finally {
    cleanup(dir);
  }
});

test('agent-skills: reads the tasks, their files and verification; done = every acceptance box checked', () => {
  const dir = withFixtures();
  try {
    const { plan, tasks, checkpoints } = readAgentSkills(dir);
    assert.equal(plan.path, 'tasks/plan.md');
    assert.equal(tasks.path, 'tasks/todo.md');
    assert.deepEqual(tasks.list.map((t) => [t.n, t.title, t.done]), [
      [1, 'Orders CSV serializer', true],
      [2, 'Export endpoint', false],
      [3, 'Export button', false],
    ]);
    const [t1, t2, t3] = tasks.list;
    assert.deepEqual(t1.files, ['app/exports/orders_csv.rb', 'test/exports/orders_csv_test.rb']);
    assert.deepEqual(t1.verification.map((v) => v.command), ['bin/rails test test/exports/orders_csv_test.rb', null]);
    assert.deepEqual(t2.acceptance.map((a) => a.checked), [true, false]);
    assert.deepEqual(t2.depends, [1]);
    assert.deepEqual(t3.depends, [1, 2]);
    assert.deepEqual(t3.files, [], 'a task without "Files likely touched" has no files');
    assert.equal(t2.scope, 'Medium');
    assert.deepEqual(tasks.next && tasks.next.n, 2);
    assert.deepEqual(checkpoints, [{ title: 'After Tasks 1-2', done: false }]);
  } finally {
    cleanup(dir);
  }
});

test('agent-skills: reads CONSTRAINTS.md — floor, enforced rows with their command, measured, exceptions', () => {
  const dir = withFixtures();
  try {
    const { constraints } = readAgentSkills(dir);
    assert.equal(constraints.path, 'CONSTRAINTS.md');
    assert.equal(constraints.floor.length, 3);
    assert.deepEqual(constraints.enforced.map((r) => [r.dimension, r.command, r.stage]), [
      ['Lint', 'bundle exec rubocop', 'every edit'],
      ['Coverage', 'bin/rails test', 'task end, CI'],
    ]);
    assert.deepEqual(constraints.measured, [{ metric: 'Project coverage', today: '62.4%', direction: 'must not fall' }]);
    assert.deepEqual(constraints.exceptions, [{ id: 'W1', rule: 'Metrics/MethodLength', path: 'app/legacy/**', owner: '@ana', expires: '2026-11-01' }]);
  } finally {
    cleanup(dir);
  }
});

test('agent-skills: delta specs (SPEC-<change>.md) with their Status, and the spec the plan was made from', () => {
  const dir = withFixtures({
    'SPEC-ocr.md': '# Spec Delta: OCR intake\n\nStatus: proposed\n\n## Objective\nx\n',
    'SPEC-postgres.md': '# Spec Delta: Postgres\r\n\r\nStatus: Implemented\r\n',
    'SPEC-notes.md': '# Spec Delta: Notes\n\nStatus quo: notes are lost.\n',
    'tasks/plan.md': '# Implementation Plan: OCR\n\nSource spec: `SPEC-ocr.md`\n\n## Overview\nx\n',
  });
  try {
    const r = readAgentSkills(dir);
    assert.equal(r.spec.path, 'SPEC.md', 'the original spec stays the spec');
    assert.deepEqual(r.deltas, [
      { path: 'SPEC-notes.md', title: 'Notes', status: null, active: true },
      { path: 'SPEC-ocr.md', title: 'OCR intake', status: 'proposed', active: true },
      { path: 'SPEC-postgres.md', title: 'Postgres', status: 'implemented', active: false },
    ]);
    assert.deepEqual(r.plan, { path: 'tasks/plan.md', source: 'SPEC-ocr.md' });
    // The source as a plan may write it: bold, ./, a link relative to tasks/, a backslash, a note after it.
    for (const [line, want] of [
      ['**Source spec:** SPEC.md', 'SPEC.md'],
      ['Source spec: ./SPEC-ocr.md', 'SPEC-ocr.md'],
      ['Source spec: [SPEC-ocr.md](../SPEC-ocr.md)', 'SPEC-ocr.md'],
      ['Source spec: ../SPEC-ocr.md', 'SPEC-ocr.md'],
      ['Source spec: spec\\SPEC-billing.md (module)', 'spec/SPEC-billing.md'],
    ]) {
      writeFileSync(join(dir, 'tasks', 'plan.md'), `# Plan\n\n${line}\n`);
      assert.equal(readAgentSkills(dir).plan.source, want, line);
    }
    // The Status line as a delta may write it, read in the header only; the first word decides.
    for (const [text, status, active] of [
      ['# Spec Delta: A\n\n- **Status:** implemented\n', 'implemented', false],
      ['# Spec Delta: A\n\n> Status: Implemented.\n', 'implemented.', false],
      ['# Spec Delta: A\n\nStatus: in progress\n', 'in progress', true],
      ['# Spec Delta: A\n\nStatus: implemented\n\n## Current Behavior\nStatus: shipped in 2.0\n', 'implemented', false],
      ['# Spec Delta: A\n\n## Current Behavior\nStatus: implemented\n', null, true],
    ]) {
      writeFileSync(join(dir, 'SPEC-a.md'), text);
      const a = readAgentSkills(dir).deltas.find((d) => d.path === 'SPEC-a.md');
      assert.deepEqual([a.status, a.active], [status, active], text);
    }
    const plain = withFixtures();
    try {
      assert.equal(readAgentSkills(plain).plan.source, null, 'a plan older than 0.6.16 names no spec');
      assert.equal(readAgentSkills(plain).deltas, undefined, 'no delta, no field');
    } finally {
      cleanup(plain);
    }
  } finally {
    cleanup(dir);
  }
});

test('agent-skills: its spec files — SPEC.md, docs/SPEC.md, delta specs, Markdown under spec/ — never a Ruby spec', () => {
  for (const f of ['SPEC.md', 'docs/SPEC.md', 'docs\\SPEC.md', 'SPEC-ocr.md', 'spec/capability-map.md', 'spec/SPEC-billing.md', 'packages/api/SPEC.md']) assert.ok(isSpecFile(f), f);
  // Delta specs and spec/ at the root only, where agent-skills writes and reads them.
  for (const f of ['spec/models/user_spec.rb', 'spec/spec_helper.rb', 'SPECS.md', 'SPEC.mdx', 'tasks/plan.md', 'specs/a.md', 'src/SPEC-x.ts', 'docs/SPEC-x.md', 'packages/a/spec/notes.md', 'node_modules/x/spec/a.md']) assert.equal(isSpecFile(f), false, f);
  const dir = withFixtures({ 'SPEC-ocr.md': '# Spec Delta: OCR\n' });
  try {
    for (const [p, text] of Object.entries({ 'spec/capability-map.md': '# Map\n', 'spec/billing/SPEC-billing.md': '# B\n', 'spec/models/user_spec.rb': 'x\n', 'docs/SPEC.md': '# D\n' })) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), text);
    }
    assert.deepEqual(specFiles(dir), ['SPEC.md', 'docs/SPEC.md', 'SPEC-ocr.md', 'spec/billing/SPEC-billing.md', 'spec/capability-map.md']);
  } finally {
    cleanup(dir);
  }
});

test('agent-skills: spec in docs/, CRLF files, missing sections and files are absent, never an error', () => {
  const dir = tempRepo({}, { commit: false });
  try {
    assert.deepEqual(readAgentSkills(dir), {}, 'nothing → empty result');
    const crlf = (p) => readFileSync(join(FIXTURES, p), 'utf8').replace(/\n/g, '\r\n');
    cpSync(FIXTURES, join(dir, 'docs'), { recursive: true });
    // Spec in docs/, todo with CRLF, no constraints, no plan.
    writeFileSync(join(dir, 'docs', 'SPEC.md'), crlf('SPEC.md'));
    const r = readAgentSkills(join(dir));
    assert.equal(r.spec.path, 'docs/SPEC.md');
    assert.deepEqual(r.spec.boundaries.never, ['commit secrets', 'edit `vendor/`']);
    assert.equal(r.tasks, undefined, 'tasks/ is only read at the root, as agent-skills writes it');
    cpSync(join(FIXTURES, 'tasks'), join(dir, 'tasks'), { recursive: true });
    writeFileSync(join(dir, 'tasks', 'todo.md'), crlf('tasks/todo.md'));
    const r2 = readAgentSkills(dir);
    assert.deepEqual(r2.tasks.list.map((t) => t.done), [true, false, false]);
    assert.deepEqual(r2.tasks.list[0].files, ['app/exports/orders_csv.rb', 'test/exports/orders_csv_test.rb']);
    writeFileSync(join(dir, 'CONSTRAINTS.md'), '# Constraints\n\nOnly prose, no section.\n');
    assert.deepEqual(readAgentSkills(dir).constraints, { path: 'CONSTRAINTS.md', floor: [], enforced: [], measured: [], exceptions: [] });
  } finally {
    cleanup(dir);
  }
});
