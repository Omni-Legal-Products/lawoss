import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { requireEngineBuilder } from './build-opencode-host.mjs';
import { engineTestFiles, LAWOSS_CI_ENGINE_TESTS } from './run-engine-tests.mjs';
import { sourceBuildIdentity } from '../../packages/opencode-release/build/prepare.mjs';
import recipe from '../../packages/opencode-release/build/recipe.json' with { type: 'json' };

const { parse } = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))('yaml');
const workflow = name => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));

test('shared cache producer covers current fingerprint inputs but ignores ordinary app changes', async () => {
  const producer = workflow('ci-opencode-cache');
  assert.deepEqual(producer.on.push.branches, ['dev']);
  assert.deepEqual(Object.keys(producer.on).sort(), ['push', 'workflow_dispatch']);
  assert.equal(producer.concurrency['cancel-in-progress'], false);
  assert.equal(producer.jobs['warm-cache'].if, "github.ref == 'refs/heads/dev'");
  assert.equal(producer.jobs['warm-cache'].uses, './.github/workflows/ci-opencode-derivative.yml');
  assert.deepEqual(producer.jobs['warm-cache'].with, { 'build-mode': 'development', ref: '${{ github.sha }}' });
  assert.equal(producer.jobs['warm-cache'].secrets, undefined);
  const paths = producer.on.push.paths;
  const matches = name => paths.some(pattern => path.matchesGlob(name, pattern));
  const identity = await sourceBuildIdentity({ mode: 'development', targets: recipe.targets });
  const inputs = [...Object.keys(identity.files).map(name => `packages/opencode-release/${name}`),
    recipe.inputs.patch.path, recipe.inputs.testReceipt.path,
    'scripts/ci/build-opencode-derivative.mjs', 'scripts/ci/build-opencode-host.mjs'];
  for (const name of inputs) assert.equal(matches(name), true, `Missing cache warm-up trigger: ${name}`);
  for (const name of ['apps/server/src/connectors/mail.ts', 'apps/app/src/components/ui/button.tsx', 'docs/user-guide/email.md']) assert.equal(matches(name), false, name);
});

test('the two PR callers share one producer lock before cache lookup, scoped to one merge commit', () => {
  const producer = workflow('ci-opencode-derivative');
  assert.deepEqual(producer.concurrency, {
    group: "opencode-producer-${{ github.event_name == 'pull_request' && inputs.build-mode == 'development' && inputs.reuse-run-id == '' && github.sha || github.run_id }}",
    'cancel-in-progress': false,
  });
  for (const [file, job] of [['ci-tests', 'opencode-derivative'], ['ci-desktop-packaging', 'opencode-engine']]) {
    const caller = workflow(file);
    const call = caller.jobs[job];
    assert.equal(call.uses, './.github/workflows/ci-opencode-derivative.yml');
    assert.equal(call.with['build-mode'], 'development');
    assert.equal(call.with.ref, undefined);
    assert.notEqual(caller.concurrency?.group, producer.concurrency.group);
  }
  assert.equal(producer.jobs.runner.steps.find(step => step.id === 'cache').with['lookup-only'], true);
  assert.equal(producer.jobs.build.needs, 'runner');
});

test('normal PR reuse still verifies cache bytes and production still rejects development cache reuse', () => {
  const build = workflow('ci-opencode-derivative').jobs.build;
  const restore = build.steps.findIndex(step => step.uses === 'actions/cache/restore@v4');
  const verify = build.steps.findIndex(step => step.name === 'Verify all development archives against current source policy');
  const save = build.steps.findIndex(step => step.uses === 'actions/cache/save@v4');
  const upload = build.steps.findIndex(step => step.with?.name === 'opencode-derivative-ci' && step.uses === 'actions/upload-artifact@v4');
  assert.ok(restore >= 0 && restore < verify && verify < save && save < upload);
  assert.match(build.steps[restore].if, /inputs.build-mode == 'development'/);
  assert.equal(build.steps[restore].with['restore-keys'], undefined);
  assert.match(build.steps[verify].run, /cache-opencode-derivative.mjs verify/);
  const base = build.steps.findIndex(step => step.id === 'base-producer');
  const download = build.steps.findIndex(step => step.name === "Download the exact base commit's engine without recompiling");
  assert.ok(restore < base && base < download && download < verify);
  assert.match(build.steps[base].if, /inputs.build-mode == 'development'/);
  assert.equal(build.steps[base].env.BASE_SHA, '${{ github.event.pull_request.base.sha }}');
  assert.equal(build.steps[download].with['run-id'], '${{ steps.base-producer.outputs.run-id }}');
  assert.match(build.steps.find(step => step.id === 'engine').if, /steps.base-producer.outputs.run-id == ''/);
  assert.match(build.steps.find(step => step.name === 'Validate explicit producer reuse inputs').run, /Production must compile and sign/);
});

test('engine discovery includes nested and newly added fixtures, excluding ordinary code and symlinks', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-engine-fixtures-'));
  try {
    mkdirSync(path.join(root, 'nested'));
    const first = path.join(root, 'first.released.test.ts'), later = path.join(root, 'nested/later.test.ts');
    writeFileSync(first, "const binary = process.env.LEGALWORK_TEST_OPENCODE_BIN;");
    writeFileSync(path.join(root, 'normal.test.ts'), 'test("fixture", () => {});');
    writeFileSync(path.join(root, 'runtime.ts'), 'process.env.LEGALWORK_TEST_OPENCODE_BIN');
    symlinkSync(first, path.join(root, 'linked.test.ts'));
    assert.deepEqual(engineTestFiles(root), [first]);
    writeFileSync(later, 'const binary = Bun.env.LEGALWORK_TEST_OPENCODE_BIN;');
    assert.deepEqual(engineTestFiles(root), [first, later].sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real engine job cannot pass by silently skipping all engine fixtures', () => {
  const script = fileURLToPath(new URL('./run-engine-tests.mjs', import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [script], { env: { ...process.env, LEGALWORK_TEST_OPENCODE_BIN: '' }, stdio: 'pipe' }), /Set up the verified engine/);
  const integration = workflow('ci-tests').jobs['legalwork-tests'];
  const serverTests = integration.steps.find(step => step.name === 'Run server engine integration tests');
  assert.equal(serverTests.if, "needs.changes.outputs.server == 'true'");
  assert.match(serverTests.run, /run-engine-tests.mjs/);
  const files = engineTestFiles(fileURLToPath(new URL('../../apps/server/src', import.meta.url)));
  assert.ok(LAWOSS_CI_ENGINE_TESTS.includes('lawoss/chatgpt-native-models.released.test.ts'));
  for (const suffix of ['managed-opencode.released.test.ts', 'scheduled-tasks/engine.test.ts', 'managed-opencode.search.e2e.test.ts', 'opencode-plugins/pdf-reading.integration.test.ts']) assert.ok(files.some(filename => filename.endsWith(suffix)), suffix);
});

// The host independently verifies the branch lock, PR head and job before registering a runner.
test('only the creation of the locked PR branch for that SHA uses the isolated runner', () => {
  for (const [file, job, lane] of [
    ['ci-tests', 'legalwork-tests', 'tests'],
    ['sandbox-runtime', 'runtime', 'runtime'],
    ['ci-desktop-packaging', 'package-smoke', 'package'],
  ]) {
    const selector = workflow(file).jobs[job]['runs-on'].replace(/\s+/g, ' ').trim();
    // The protected runtime additionally serves an operator alpha dispatch (checked in the next test).
    const alpha = file === 'sandbox-runtime' ? [
      "github.sha, github.run_id, github.run_attempt)) || matrix.os == 'macos-15' && inputs.isolated_macos && github.event_name == 'workflow_dispatch' && github.repository == 'Omni-Legal-Products/lawoss' && github.ref == 'refs/heads/dev' && startsWith(github.workflow_ref, 'Omni-Legal-Products/lawoss/.github/workflows/alpha-macos-aarch64.yml@') &&",
      `fromJSON(format('{{"group":"lawoss-macos-isolated","labels":"lawoss-{0}-{1}-{2}-alpharuntime"}}',`,
    ] : [];
    const expected = [
      "${{ matrix.os == 'macos-15' && github.event_name == 'push' && github.event.created && github.repository == 'Omni-Legal-Products/lawoss' && startsWith(github.ref, 'refs/heads/ci/local-macos/pr-') && endsWith(github.ref, format('/{0}', github.sha)) &&",
      `fromJSON(format('{{"group":"lawoss-macos-isolated","labels":"lawoss-{0}-{1}-{2}-${lane}"}}',`,
      ...alpha,
      'github.sha, github.run_id, github.run_attempt)) || matrix.os }}',
    ].join(' ');
    assert.equal(selector, expected, `${file}/${job}`);
  }

});

test('RAM and native ISIR only use the isolated Mac on the reviewed acceptance push', () => {
  const jobs = workflow('ci-desktop-packaging').jobs;
  const sha = 'a'.repeat(40);
  const event = { repository: 'Omni-Legal-Products/lawoss', event_name: 'push', event: { created: true },
    ref: `refs/heads/ci/local-macos/pr-636/${sha}`, sha, run_id: 23, run_attempt: 2 };
  function select(expression, { github = event, os = 'macos-15', inputs = {} } = {}) {
    if (!expression.startsWith('${{')) return expression;
    const evaluate = Function('matrix', 'github', 'inputs', 'vars', 'startsWith', 'endsWith', 'format', 'fromJSON',
      `return (${expression.slice(3, -2)});`);
    const format = (template, ...values) => template.replace(/\{(\d+)\}/g, (_, i) => values[i]).replaceAll('{{', '{').replaceAll('}}', '}');
    // A repository variable no longer takes part in the routing.
    return evaluate({ os }, github, inputs, new Proxy({}, { get: () => { throw new Error('vars must not route macOS'); } }),
      (s, prefix) => s.startsWith(prefix), (s, suffix) => s.endsWith(suffix), format, JSON.parse);
  }
  const lanes = [['memory-budget', 'ram', jobs], ['isir-native', 'isir', jobs], ['package-smoke', 'package', jobs],
    ['legalwork-tests', 'tests', workflow('ci-tests').jobs], ['runtime', 'runtime', workflow('sandbox-runtime').jobs]];
  for (const [id, lane, owner] of lanes) {
    const expr = owner[id]['runs-on'];
    assert.deepEqual(select(expr), { group: 'lawoss-macos-isolated', labels: `lawoss-${sha}-23-2-${lane}` });
    for (const change of [{ event_name: 'workflow_dispatch' }, { event_name: 'pull_request' }, { event: { created: false } },
      { ref: 'refs/heads/dev' }, { ref: 'refs/heads/ci/local-macos/pr-636/wrong' }, { repository: 'fork/lawoss' }]) {
      assert.equal(select(expr, { github: { ...event, ...change } }), 'macos-15');
    }
  }
  for (const os of ['ubuntu-latest', 'windows-2022', 'windows-11-arm']) assert.equal(select(jobs['isir-native']['runs-on'], { os }), os);

  // Operator alpha from dev: only the protected runtime and the build of alpha-macos-aarch64.yml, only with isolated_macos.
  const dispatch = { repository: 'Omni-Legal-Products/lawoss', event_name: 'workflow_dispatch', event: {}, ref: 'refs/heads/dev', sha, run_id: 23, run_attempt: 1,
    workflow_ref: 'Omni-Legal-Products/lawoss/.github/workflows/alpha-macos-aarch64.yml@refs/heads/dev' };
  const alphaLanes = [[workflow('sandbox-runtime').jobs.runtime['runs-on'], 'alpharuntime', 'macos-15'],
    [workflow('alpha-macos-aarch64').jobs['publish-alpha-macos-aarch64']['runs-on'], 'alpha', 'macos-15']];
  for (const [expr, lane, hosted] of alphaLanes) {
    assert.deepEqual(select(expr, { github: dispatch, inputs: { isolated_macos: true } }),
      { group: 'lawoss-macos-isolated', labels: `lawoss-${sha}-23-1-${lane}` });
    assert.equal(select(expr, { github: dispatch, inputs: { isolated_macos: false } }), hosted);
    for (const change of [{ event_name: 'push' }, { ref: 'refs/heads/feat/x' }, { repository: 'fork/lawoss' }]) {
      assert.equal(select(expr, { github: { ...dispatch, ...change }, inputs: { isolated_macos: true } }), hosted);
    }
  }
  assert.equal(select(alphaLanes[0][0], { github: { ...dispatch, workflow_ref: 'Omni-Legal-Products/lawoss/.github/workflows/ci-desktop-packaging.yml@refs/heads/dev' },
    inputs: { isolated_macos: true } }), 'macos-15');
  for (const [id, , owner] of lanes) {
    if (id !== 'runtime') assert.equal(select(owner[id]['runs-on'], { github: dispatch, inputs: { isolated_macos: true } }), 'macos-15');
  }
  assert.equal(jobs['isir-native']['continue-on-error'], true);
  assert.equal(jobs['memory-budget']['continue-on-error'], undefined);
});

test('existing required check names fail if units or a selected engine build fail', () => {
  const gate = workflow('ci-tests').jobs['legalwork-tests'];
  // Ruleset vyžaduje `legalwork-tests (macos-15)`; matrix.os je meno checku. PR ho nevytvorí (ani ako preskočený),
  // vznikne len na pushi zamknutej vetvy PR, ktorá zasa nevytvorí Linuxový check.
  const os = github => Function('github', 'fromJSON', 'startsWith', 'endsWith', 'format', `return (${gate.strategy.matrix.os.slice(3, -2)});`)(
    { repository: 'Omni-Legal-Products/lawoss', event: { created: true }, sha: 'a'.repeat(40), ...github }, JSON.parse,
    (s, p) => s.startsWith(p), (s, p) => s.endsWith(p), (t, ...v) => t.replace(/\{(\d+)\}/g, (_, i) => v[i]));
  assert.deepEqual(os({ event_name: 'pull_request' }), ['ubuntu-latest']);
  assert.deepEqual(os({ event_name: 'push', ref: `refs/heads/ci/local-macos/pr-635/${'a'.repeat(40)}` }), ['macos-15']);
  assert.deepEqual(os({ event_name: 'push', ref: 'refs/heads/dev' }), ['ubuntu-latest', 'macos-15']);
  assert.deepEqual(os({ event_name: 'workflow_dispatch', ref: 'refs/heads/dev' }), ['ubuntu-latest', 'macos-15']);

  for (const name of ['unit-tests', 'sandbox-engine']) {
    assert.equal(workflow('ci-tests').jobs[name]['runs-on'], "${{ matrix.os == 'macos-14' && 'macos-15' || matrix.os }}");
  }
  // 🟡 LAWOSS: sandbox-engine len ubuntu; LegalWork sandbox bez darwin — uvoľní macos-15
  // na tip push (unit/legalwork + Desktop Package Smoke).
  assert.deepEqual(workflow('ci-tests').jobs['sandbox-engine'].strategy.matrix.os, ['ubuntu-latest']);
  // Ručná diagnostika balíčkov dostáva darwin runtime od volajúceho (runtime_provided).
  assert.equal(workflow('ci-tests').jobs['sandbox-runtime'].with.targets,
    "${{ github.event_name == 'workflow_dispatch' && inputs.package_desktop && 'all' || 'linux-x64,linux-arm64,win32-x64,win32-arm64' }}");
  const script = gate.steps[0].run;
  const run = (units, required, engine) => execFileSync('bash', ['-e', '-c', script], {
    env: { ...process.env, UNIT_RESULT: units, ENGINE_REQUIRED: required, ENGINE_RESULT: engine }, stdio: 'pipe',
  });
  assert.doesNotThrow(() => run('success', 'false', 'skipped'));
  assert.doesNotThrow(() => run('success', 'true', 'success'));
  for (const result of ['failure', 'cancelled', 'skipped']) {
    assert.throws(() => run(result, 'false', 'skipped'));
    assert.throws(() => run('success', 'true', result));
  }
});

// 🟡 LAWOSS: preťažené macOS runnery nesmú blokovať beh, ktorý engine nekompiluje.
test('a prebuilt engine is selected on ubuntu and only compilation needs the pinned macOS builder', t => {
  const engine = workflow('ci-opencode-derivative');
  const runner = engine.jobs.runner, build = engine.jobs.build;
  assert.equal(runner['runs-on'], 'ubuntu-latest');
  assert.equal(build.needs, 'runner');
  assert.match(build['runs-on'], /^\$\{\{ inputs\.isolated-macos && inputs\.build-mode == 'production' && /);
  assert.match(build['runs-on'], /\|\| needs\.runner\.outputs\.os \}\}$/);
  assert.equal(build.environment, "${{ inputs.build-mode == 'production' && 'macos-signing' || '' }}");
  const lookup = runner.steps.find(step => step.id === 'cache');
  assert.equal(lookup.with['lookup-only'], true);
  const restore = build.steps.find(step => step.uses === 'actions/cache/restore@v4');
  const save = build.steps.find(step => step.uses === 'actions/cache/save@v4');
  // Rovnaká relatívna cesta a kľúč, inak by sa cache medzi macOS a ubuntu nezhodla.
  assert.equal(lookup.with.path, restore.with.path);
  assert.equal(save.with.path, restore.with.path);
  assert.equal(lookup.with.key, '${{ steps.cache-key.outputs.key }}');
  assert.doesNotMatch(restore.with.path, /runner\.temp/);
  const select = runner.steps.find(step => step.id === 'select');
  assert.match(select.env.PREBUILT, /inputs.reuse-run-id != ''/);
  assert.match(select.env.PREBUILT, /steps.cache.outputs.cache-hit == 'true'/);
  assert.match(select.env.PREBUILT, /steps.base-producer.outputs.run-id != ''/);
  assert.equal(select.env.BUILD_MODE, "${{ inputs.build-mode }}");
  const directory = mkdtempSync(path.join(tmpdir(), 'engine-runner-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const selectRunner = (mode, prebuilt) => {
    const output = path.join(directory, mode + '-' + prebuilt);
    execFileSync('bash', ['-e', '-c', select.run], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      env: { ...process.env, GITHUB_OUTPUT: output, BUILD_MODE: mode, PREBUILT: String(prebuilt) },
    });
    return readFileSync(output, 'utf8').trim();
  };
  assert.equal(selectRunner('development', true), 'os=ubuntu-latest');
  assert.equal(selectRunner('development', false), 'os=macos-15-intel');
  for (const ready of [true, false]) assert.equal(selectRunner('production', ready), 'os=macos-15');
  for (const [mode, host] of [['development', 'darwin-x64'], ['production', 'darwin-arm64']]) {
    assert.ok(recipe.toolchain.executables[host]);
    assert.doesNotThrow(() => requireEngineBuilder(mode, host));
    for (const other of ['linux-x64', 'darwin-arm64', 'darwin-x64'].filter(value => value !== host)) {
      assert.throws(() => requireEngineBuilder(mode, other), /builder must be/);
    }
  }
  assert.throws(() => requireEngineBuilder(''), /explicit/);
  assert.match(runner.steps.find(step => step.id === 'cache-key').if, /inputs.build-mode == 'development'/);
});

test('Mac alpha selects the same signing mode for engine preparation and desktop packaging', () => {
  const { jobs } = workflow('alpha-macos-aarch64');
  const producer = jobs['opencode-engine'];
  const consumer = Object.values(jobs).find(job => job.steps?.some(step => step.uses === './.github/actions/setup-opencode'));
  const mode = "${{ needs.signing.outputs.signed == 'true' && 'production' || 'development' }}";
  assert.equal(producer.with['build-mode'], mode);
  assert.equal(consumer.steps.find(step => step.uses === './.github/actions/setup-opencode').with['build-mode'], mode);
  const build = consumer.steps.find(step => step.name === 'Build Electron alpha app');
  assert.equal(build.env.DESKTOP_BUILD_SCRIPT, "${{ needs.signing.outputs.signed == 'true' && 'build:electron:production' || 'build:electron' }}");
  assert.ok(build.run.includes('"$DESKTOP_BUILD_SCRIPT"'));
});
