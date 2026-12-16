#!/usr/bin/env node
/**
 * Classify tip Gate 1 runs whose macos-15 jobs were cancelled before a hosted
 * runner was assigned (capacity / "not acquired"), and decide whether to call
 * POST .../actions/runs/{id}/rerun-failed-jobs once.
 *
 * Does not change required check names, runner labels, or product gates.
 * Product failures (any failed step outside the known cascade allowlist) refuse
 * automatic requeue. Attempt > 1 also refuses so capacity storms stay human.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const TIP_WORKFLOWS = Object.freeze([
  'LegalWork Tests',
  'Desktop Package Smoke Tests',
]);

/** Failed steps that only report abandoned/cancelled prerequisites. */
export const CASCADE_FAILED_STEPS = Object.freeze([
  'Require selected unit and engine checks',
  'Require every selected check to succeed',
]);

/**
 * @param {object} job
 * @returns {boolean}
 */
export function isCapacityCancelledMacosJob(job) {
  if (!job || typeof job !== 'object') return false;
  const labels = Array.isArray(job.labels) ? job.labels : [];
  const macos = labels.some(label => typeof label === 'string' && (label === 'macos-15' || label.startsWith('macos-')));
  if (!macos || job.conclusion !== 'cancelled') return false;
  const runnerId = job.runner_id;
  if (!(runnerId === 0 || runnerId == null)) return false;
  if (job.runner_name) return false;
  const steps = Array.isArray(job.steps) ? job.steps : [];
  return steps.length === 0;
}

/**
 * @param {{ run: object, jobs: object[] }} input
 * @returns {{ rerun: boolean, reason: string, capacityJobs?: string[] }}
 */
export function shouldRerunFailedJobs({ run, jobs }) {
  if (!run || typeof run !== 'object') return { rerun: false, reason: 'missing-run' };
  if (!Array.isArray(jobs)) return { rerun: false, reason: 'missing-jobs' };

  const attempt = Number(run.run_attempt);
  if (!Number.isFinite(attempt) || attempt !== 1) {
    return { rerun: false, reason: 'attempt-exhausted' };
  }
  if (run.conclusion !== 'failure') return { rerun: false, reason: 'not-failure' };
  // Tip Gate 1: ordinary push, or Mac-redispatched workflow_dispatch on dev.
  if (run.event !== 'push' && run.event !== 'workflow_dispatch') {
    return { rerun: false, reason: 'not-tip-event' };
  }
  if (run.head_branch !== 'dev') return { rerun: false, reason: 'not-tip-dev' };
  if (run.status !== 'completed') return { rerun: false, reason: 'not-completed' };

  const capacityJobs = jobs.filter(isCapacityCancelledMacosJob);
  if (!capacityJobs.length) return { rerun: false, reason: 'no-capacity-cancel' };

  for (const job of jobs) {
    if (job.conclusion !== 'failure') continue;
    const failedSteps = (Array.isArray(job.steps) ? job.steps : [])
      .filter(step => step && step.conclusion === 'failure')
      .map(step => step.name);
    if (!failedSteps.length) {
      return { rerun: false, reason: 'opaque-failure', capacityJobs: capacityJobs.map(j => j.name) };
    }
    if (!failedSteps.every(name => CASCADE_FAILED_STEPS.includes(name))) {
      return {
        rerun: false,
        reason: 'product-failure',
        capacityJobs: capacityJobs.map(j => j.name),
      };
    }
  }

  return {
    rerun: true,
    reason: 'capacity-cancel',
    capacityJobs: capacityJobs.map(job => job.name),
  };
}

function usage() {
  console.error('Usage: node scripts/ci/macos-capacity-rerun.mjs --run-json <path> --jobs-json <path>');
  process.exit(2);
}

function main(argv) {
  const args = new Map();
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith('--')) usage();
    const value = argv[++i];
    if (value == null) usage();
    args.set(key, value);
  }
  const runPath = args.get('--run-json');
  const jobsPath = args.get('--jobs-json');
  if (!runPath || !jobsPath) usage();

  const run = JSON.parse(readFileSync(runPath, 'utf8'));
  const jobsPayload = JSON.parse(readFileSync(jobsPath, 'utf8'));
  const jobs = Array.isArray(jobsPayload) ? jobsPayload : jobsPayload.jobs;
  const decision = shouldRerunFailedJobs({ run, jobs });
  process.stdout.write(`${JSON.stringify(decision)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
