import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import {
  CASCADE_FAILED_STEPS,
  TIP_WORKFLOWS,
  isCapacityCancelledMacosJob,
  shouldRerunFailedJobs,
} from './macos-capacity-rerun.mjs';

const tipRun = {
  id: 46646577696,
  conclusion: 'failure',
  status: 'completed',
  event: 'push',
  head_branch: 'dev',
  run_attempt: 1,
};

const capacityMac = {
  name: 'unit-tests (macos-15)',
  conclusion: 'cancelled',
  labels: ['macos-15'],
  runner_id: 0,
  runner_name: '',
  steps: [],
};

const cascadeLegalwork = {
  name: 'legalwork-tests (ubuntu-latest)',
  conclusion: 'failure',
  labels: ['ubuntu-latest'],
  runner_id: 1,
  runner_name: 'GitHub Actions 1',
  steps: [
    { name: 'Set up job', conclusion: 'success' },
    { name: 'Require selected unit and engine checks', conclusion: 'failure' },
  ],
};

const selected = {
  name: 'Selected checks passed',
  conclusion: 'failure',
  labels: ['ubuntu-latest'],
  runner_id: 2,
  runner_name: 'GitHub Actions 2',
  steps: [
    { name: 'Set up job', conclusion: 'success' },
    { name: 'Require every selected check to succeed', conclusion: 'failure' },
  ],
};

test('capacity shape matches tip Gate 1 macos cancels with no runner and no steps', () => {
  assert.equal(isCapacityCancelledMacosJob(capacityMac), true);
  assert.equal(isCapacityCancelledMacosJob({
    ...capacityMac,
    name: 'sandbox-runtime / runtime (macos-15, darwin, arm64, aarch64)',
  }), true);
  assert.equal(isCapacityCancelledMacosJob({ ...capacityMac, runner_id: 1000037336, runner_name: 'GitHub Actions' }), false);
  assert.equal(isCapacityCancelledMacosJob({ ...capacityMac, steps: [{ name: 'Set up job', conclusion: 'cancelled' }] }), false);
  assert.equal(isCapacityCancelledMacosJob({ ...capacityMac, labels: ['ubuntu-latest'] }), false);
});

test('tip LWT capacity cancel with only cascade failures requests one rerun-failed-jobs', () => {
  const jobs = [
    { name: 'unit-tests (ubuntu-latest)', conclusion: 'success', labels: ['ubuntu-latest'], runner_id: 9, runner_name: 'r', steps: [{ name: 'x', conclusion: 'success' }] },
    capacityMac,
    cascadeLegalwork,
    { ...cascadeLegalwork, name: 'legalwork-tests (macos-15)', labels: ['macos-15'] },
    selected,
  ];
  assert.deepEqual(shouldRerunFailedJobs({ run: tipRun, jobs }), {
    rerun: true,
    reason: 'capacity-cancel',
    capacityJobs: ['unit-tests (macos-15)'],
  });
  assert.deepEqual(shouldRerunFailedJobs({
    run: { ...tipRun, event: 'workflow_dispatch' },
    jobs,
  }), {
    rerun: true,
    reason: 'capacity-cancel',
    capacityJobs: ['unit-tests (macos-15)'],
  });
});

test('tip Package Smoke capacity cancel with skipped dependents requests one rerun-failed-jobs', () => {
  const decision = shouldRerunFailedJobs({
    run: { ...tipRun, id: 46646577386 },
    jobs: [
      {
        name: 'sandbox-runtime / runtime (macos-15, darwin, arm64, aarch64)',
        conclusion: 'cancelled',
        labels: ['macos-15'],
        runner_id: 0,
        runner_name: '',
        steps: [],
      },
      { name: 'Package and launch (${{ matrix.os }})', conclusion: 'skipped', labels: [], runner_id: null, runner_name: null, steps: [] },
      { name: 'RAM budget 2 GB (macos-15)', conclusion: 'skipped', labels: ['macos-15'], runner_id: null, runner_name: null, steps: [] },
    ],
  });
  assert.equal(decision.rerun, true);
  assert.equal(decision.reason, 'capacity-cancel');
});

test('product failures and later attempts refuse automatic requeue', () => {
  assert.equal(shouldRerunFailedJobs({
    run: { ...tipRun, run_attempt: 2 },
    jobs: [capacityMac, cascadeLegalwork, selected],
  }).reason, 'attempt-exhausted');

  assert.equal(shouldRerunFailedJobs({
    run: tipRun,
    jobs: [capacityMac, {
      name: 'legalwork-tests (macos-15)',
      conclusion: 'failure',
      labels: ['macos-15'],
      runner_id: 3,
      runner_name: 'r',
      steps: [
        { name: 'Require selected unit and engine checks', conclusion: 'success' },
        { name: 'Verify bounded native host context review in Electron', conclusion: 'failure' },
      ],
    }],
  }).reason, 'product-failure');

  assert.equal(shouldRerunFailedJobs({
    run: { ...tipRun, head_branch: 'feat/x' },
    jobs: [capacityMac],
  }).reason, 'not-tip-dev');

  assert.equal(shouldRerunFailedJobs({
    run: { ...tipRun, event: 'pull_request' },
    jobs: [capacityMac, cascadeLegalwork, selected],
  }).reason, 'not-tip-event');

  assert.equal(shouldRerunFailedJobs({
    run: tipRun,
    jobs: [{ ...capacityMac, conclusion: 'failure', runner_id: 1, runner_name: 'r', steps: [{ name: 'Run app unit tests', conclusion: 'failure' }] }],
  }).reason, 'no-capacity-cancel');
});

test('CLI prints the decision JSON used by the workflow', () => {
  const root = mkdtempSync(join(tmpdir(), 'macos-capacity-rerun-'));
  try {
    const runPath = join(root, 'run.json');
    const jobsPath = join(root, 'jobs.json');
    writeFileSync(runPath, JSON.stringify(tipRun));
    writeFileSync(jobsPath, JSON.stringify({ jobs: [capacityMac, cascadeLegalwork, selected] }));
    const out = execFileSync(process.execPath, [
      fileURLToPath(new URL('./macos-capacity-rerun.mjs', import.meta.url)),
      '--run-json', runPath,
      '--jobs-json', jobsPath,
    ], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(out), {
      rerun: true,
      reason: 'capacity-cancel',
      capacityJobs: ['unit-tests (macos-15)'],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('watcher workflow stays tip-only, actions:write, and does not rename required checks', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/macos-capacity-rerun.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^name: macOS capacity requeue$/m);
  assert.match(workflow, /workflow_run:/);
  for (const name of TIP_WORKFLOWS) assert.match(workflow, new RegExp(`- ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(workflow, /actions: write/);
  assert.match(workflow, /run_attempt == 1/);
  assert.match(workflow, /head_branch == 'dev'/);
  assert.match(
    workflow,
    /\(github\.event\.workflow_run\.event == 'push' \|\| github\.event\.workflow_run\.event == 'workflow_dispatch'\)/,
  );
  assert.match(workflow, /rerun-failed-jobs/);
  assert.match(workflow, /macos-capacity-rerun\.mjs/);
  assert.doesNotMatch(workflow, /macos-14|lawoss-macos-isolated|continue-on-error:\s*true/);
  assert.doesNotMatch(workflow, /github\.event\.workflow_run\.event == 'push' &&/);
  assert.deepEqual([...CASCADE_FAILED_STEPS], [
    'Require selected unit and engine checks',
    'Require every selected check to succeed',
  ]);
});
