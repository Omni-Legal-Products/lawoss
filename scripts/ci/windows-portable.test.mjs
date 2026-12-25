import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const { parse } = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))('yaml');
const { jobs } = parse(readFileSync(new URL('../../.github/workflows/ci-windows-portable.yml', import.meta.url), 'utf8'));
const job = jobs['portable-windows'];
const { steps } = job;

test('Windows source lanes run independently and retain all 54 server files exactly once', () => {
  assert.equal(job['runs-on'], 'windows-2022');
  assert.equal(job.strategy['fail-fast'], false);
  assert.deepEqual(job.strategy.matrix.suite, ['app', 'documents', 'workspaces', 'runtime', 'native']);
  assert.ok(!job['continue-on-error'] && !steps.some(step => step['continue-on-error']));
  const server = steps.filter(step => step.id?.startsWith('windows_server_'));
  const files = server.flatMap(step => {
    const suite = step.id.slice('windows_server_'.length);
    assert.equal(step.if, `matrix.suite == '${suite}'`);
    assert.equal(step['working-directory'], 'apps/server');
    assert.equal(step.env.LAWOSS_PROJECT_SYNC_TEST_DIAGNOSTICS, '1');
    assert.match(step.run, /^bun test --timeout 20000 /);
    return step.run.split(' ').slice(4);
  });
  assert.deepEqual(server.map(step => step.id), ['windows_server_documents', 'windows_server_workspaces', 'windows_server_runtime']);
  assert.equal(files.length, 54);
  assert.equal(new Set(files).size, files.length);
  for (const file of files) {
    assert.match(file, /^\.\/src\/.+\.test\.ts$/);
    assert.ok(existsSync(new URL(`../../apps/server/${file}`, import.meta.url)), file);
  }
  const diagnostic = steps.find(step => step.run?.includes('--test-name-pattern'));
  const failures = server.map(step => `steps.${step.id}.outcome == 'failure'`);
  assert.equal(diagnostic.if, `failure() && (${failures.join(' || ')})`);
});

test('each Windows lane prepares its own inputs and manual diagnostics stay separate', () => {
  const index = run => steps.findIndex(step => step.run === run);
  const generate = index('pnpm docs:generate');
  const plugins = index('pnpm --filter legalwork-server build:plugins');
  const build = index('pnpm --filter legalwork-server build');
  const install = index('pnpm install --frozen-lockfile --ignore-scripts');
  assert.ok(install > 0 && install < generate && generate < plugins && plugins < build);
  assert.ok(steps.slice(0, generate + 1).every(step => !step.if));
  assert.equal(steps.slice(generate + 1, plugins).length, 7);
  for (const step of steps.slice(generate + 1, plugins)) assert.equal(step.if, "matrix.suite == 'app'");
  assert.equal(steps[plugins].if, "matrix.suite != 'app'");
  assert.equal(steps.slice(build, -1).length, 6);
  for (const step of steps.slice(build, -1)) assert.equal(step.if, "matrix.suite == 'native'");
  assert.equal(steps.at(-1).if, "!cancelled() && matrix.suite == 'native'");
  assert.match(steps.at(-1).run, /security-auth-boundaries/);
  assert.equal(jobs['native-windows-diagnostics'].if, "github.event_name == 'workflow_dispatch'");
});
