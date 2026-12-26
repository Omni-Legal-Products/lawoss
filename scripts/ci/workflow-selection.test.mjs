import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { changeScope } from './change-scope.mjs';

const { parse } = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))('yaml');
const workflow = name => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'), { uniqueKeys: true });
const main = workflow('ci-tests');
// Evaluates the desktop package matrix for one event; the locked PR branch push selects only macOS.
function desktopMatrix(job, inputs, github = { event_name: 'push', ref: 'refs/heads/dev' }) {
  const expr = job.strategy.matrix.slice(3, -2).trim().replace(/inputs\.([\w-]+)/g, 'inputs["$1"]');
  return Function('inputs', 'github', 'fromJSON', 'startsWith', 'endsWith', 'format', `return (${expr});`)(inputs,
    { repository: 'Omni-Legal-Products/lawoss', event: { created: true }, sha: 'a'.repeat(40), ...github }, JSON.parse,
    (s, p) => s.startsWith(p), (s, p) => s.endsWith(p), (t, ...v) => t.replace(/\{(\d+)\}/g, (_, i) => v[i]));
}
function condition(expression, scope, { engine = 'skipped', event = 'pull_request', inputs = {}, os = 'Linux' } = {}) {
  const needs = { changes: { result: 'success', outputs: Object.fromEntries(Object.entries(scope).map(([key, value]) => [key, String(value)])) },
    'opencode-derivative': { result: engine }, 'engine-build-inputs': { result: 'success' } };
  const js = expression.replace(/needs\.([\w-]+)/g, 'needs["$1"]');
  return Boolean(Function('needs', 'github', 'inputs', 'runner', 'always', 'cancelled', `return (${js});`)(needs,
    { event_name: event }, inputs, { os }, () => true, () => false));
}

test('unit jobs start independently while integration jobs require the verified engine', () => {
  const ui = changeScope(['apps/app/src/components/ui/button.tsx']);
  assert.equal(condition(main.jobs['opencode-derivative'].if, ui), false);
  assert.equal(condition(main.jobs['unit-tests'].if, ui), true);
  const steps = main.jobs['unit-tests'].steps;
  assert.equal(condition(steps.find(step => step.name === 'Run app unit tests').if, ui), true);
  const integration = main.jobs['legalwork-tests'];
  const e2e = integration.steps.find(step => step.name === 'Run e2e tests');
  assert.equal(condition(e2e.if, ui), false);
  assert.equal(steps.some(step => step.uses === './.github/actions/setup-opencode'), false);
  assert.equal(main.jobs['unit-tests'].needs, 'changes');
  assert.equal(main.jobs['unit-tests'].env.LEGALWORK_TEST_OPENCODE_BIN, '');
  const session = changeScope(['apps/app/src/react-app/domains/session/send.ts']);
  assert.equal(condition(main.jobs['opencode-derivative'].if, session), true);
  assert.equal(condition(main.jobs['unit-tests'].if, session, { engine: 'failure' }), true);
  assert.equal(condition(main.jobs['unit-tests'].if, session, { engine: 'success' }), true);
  assert.equal(condition(integration.if, ui), true);
  for (const engine of ['failure', 'cancelled', 'skipped']) assert.equal(condition(integration.if, session, { engine }), true);
  assert.equal(condition(integration.if, session, { engine: 'success' }), true);
  assert.equal(condition(e2e.if, session), true);
  assert.ok(main.jobs['ci-result'].needs.includes('unit-tests'));
  assert.ok(integration.needs.includes('unit-tests'));
  assert.ok(integration.needs.includes('opencode-derivative'));
});

test('Linux runs both server shards in parallel with the other units and macOS retains the full suite', () => {
  const shards = main.jobs['server-units'], units = main.jobs['unit-tests'];
  assert.equal(shards.needs, 'changes');
  assert.equal(shards['runs-on'], 'ubuntu-latest');
  assert.equal(shards.strategy['fail-fast'], false);
  assert.deepEqual(shards.strategy.matrix, { shard: ['1/2', '2/2'] });
  assert.deepEqual(shards.env, units.env);
  assert.deepEqual(shards.steps.slice(0, -1), units.steps.filter(step =>
    ['Checkout', 'Setup Node', 'Setup pnpm', 'Setup Bun', 'Install dependencies',
      'Prepare checksum-pinned Node for worker tests', 'Build server and native plugins'].includes(step.name)));
  const shard = shards.steps.at(-1), full = units.steps.find(step => step.name === 'Run server unit tests');
  assert.equal(shard.env.SERVER_TEST_SHARD, '${{ matrix.shard }}');
  assert.match(shard.run, /process\.exitCode = runTests\('server', \[\], process\.env\.SERVER_TEST_SHARD\)/);
  assert.equal(full.run, 'pnpm --filter legalwork-server test');
  assert.ok(main.jobs['legalwork-tests'].needs.includes('server-units'));
  for (const paths of [['apps/server/src/server.ts'], ['apps/desktop/electron/main.ts'], ['docs/user-guide/chat.md'], null]) {
    const scope = changeScope(paths);
    for (const event of ['pull_request', 'push', 'workflow_dispatch']) {
      assert.equal(condition(shards.if, scope, { event }), scope.server);
    }
    assert.equal(condition(full.if, scope, { os: 'Linux' }), false);
    assert.equal(condition(full.if, scope, { os: 'macOS' }), scope.server);
    if (scope.server) for (const step of shards.steps) assert.ok(condition(step.if ?? 'true', scope), step.name);
  }
  for (const key of ['mac_signing_acceptance', 'windows_archive_acceptance', 'native_source_acceptance']) {
    assert.equal(condition(shards.if, changeScope(null), { event: 'workflow_dispatch', inputs: { [key]: true } }), false);
  }
});

test('a docs-only PR runs the required Linux checks without an engine build', () => {
  for (const path of ['docs/lawoss-build-pre-testerov.md', 'docs/user-guide/chat.md', 'README.md']) {
    const scope = changeScope([path], { pullRequest: true });
    assert.equal(condition(main.jobs['unit-tests'].if, scope), true);
    assert.equal(condition(main.jobs['legalwork-tests'].if, scope), true);
    assert.equal(condition(main.jobs['opencode-derivative'].if, scope), false);
    assert.equal(condition(main.jobs['server-units'].if, scope), false);
    assert.equal(scope.macos, false);
  }
});

test('documentation pushes and focused manual acceptance avoid full unit suites', () => {
  assert.equal(condition(main.jobs['unit-tests'].if, changeScope(['docs/user-guide/chat.md']), { event: 'push' }), false);
  for (const key of ['mac_signing_acceptance', 'windows_archive_acceptance', 'native_source_acceptance']) {
    assert.equal(condition(main.jobs['unit-tests'].if, changeScope(null), { engine: 'success', event: 'workflow_dispatch', inputs: { [key]: true } }), false);
  }
  assert.equal(condition(main.jobs['unit-tests'].if, changeScope(null), { engine: 'success', event: 'workflow_dispatch', inputs: { package_desktop: true } }), true);
});

test('failed prerequisites cannot become successful selected-check summaries', () => {
  const summary = main.jobs['ci-result'];
  assert.equal(summary.if, 'always() && !github.event.deleted');
  assert.deepEqual([...summary.needs].sort(), Object.keys(main.jobs).filter(key => key !== 'ci-result').sort());
  const script = summary.steps[0].run;
  const run = results => execFileSync('bash', ['-c', script], { env: { ...process.env, RESULTS: JSON.stringify(results) }, stdio: 'pipe' });
  assert.doesNotThrow(() => run({ build: { result: 'success' }, unrelated: { result: 'skipped' } }));
  assert.throws(() => run({ build: { result: 'failure' }, dependent: { result: 'skipped' } }));
  assert.throws(() => run({ build: { result: 'cancelled' } }));
});

test('Linux Node SQLite gate requires the engine-gated server build', () => {
  const step = main.jobs['unit-tests'].steps.find(item => item.name === 'Verify native server SQLite under Node');
  assert.equal(step.if, "runner.os == 'Linux' && needs.changes.outputs.engine == 'true'");
});

test('unit steps that read apps/server/dist run only after a server build', () => {
  const steps = main.jobs['unit-tests'].steps;
  const step = name => steps.find(item => item.name === name);
  const built = (scope, os) => [step('Build server and native plugins'), step('Build server for the macOS Node proxy cancellation gate')]
    .some(item => condition(item.if, scope, { os }));
  const readers = ['Verify private desktop engine authentication after server build',
    'Verify native ISIR bootstrap, diagnostics and owned resources', 'Verify packaged server modules load',
    'Verify native server SQLite under Node', 'Check packaged OpenCode plugins are self-contained'];
  const scopes = [['.github/workflows/alpha-windows-x64.yml'], ['scripts/ci/change-scope.mjs'], ['apps/app/src/components/ui/button.tsx'],
    ['apps/desktop/electron/main.ts'], ['apps/server/src/server.ts'], ['apps/app/src/react-app/domains/session/send.ts'], null];
  for (const paths of scopes) {
    const scope = changeScope(paths);
    for (const os of ['Linux', 'macOS']) {
      for (const name of readers) {
        if (condition(step(name).if ?? 'true', scope, { os })) assert.ok(built(scope, os), `${name} on ${os} for ${paths} runs without apps/server/dist`);
      }
    }
  }
  // Engine and desktop changes keep the postbuild authentication and ISIR gates on both systems.
  for (const paths of [['apps/desktop/electron/main.ts'], ['apps/server/src/server.ts'], ['apps/app/src/react-app/domains/session/send.ts']]) {
    for (const os of ['Linux', 'macOS']) {
      assert.equal(condition(step(readers[0]).if, changeScope(paths), { os }), true);
      assert.equal(condition(step(readers[1]).if, changeScope(paths), { os }), true);
    }
  }
  // A workflow-only push skips the Linux reader instead of failing on a missing bundle.
  assert.equal(condition(step(readers[0]).if, changeScope(['.github/workflows/alpha-windows-x64.yml'])), false);
});

test('PRs only skip extra ZIP compression for the two gzipped payloads', () => {
  for (const [file, job, name] of [
    ['ci-opencode-derivative', 'build', 'opencode-derivative-ci'],
    ['sandbox-runtime', 'runtime', 'sandbox-runtime-${{ matrix.platform }}-${{ matrix.arch }}'],
  ]) {
    const uploads = workflow(file).jobs[job].steps.filter(step => step.uses?.startsWith('actions/upload-artifact@'));
    const custom = uploads.filter(step => step.with?.['compression-level'] !== undefined);
    assert.deepEqual(custom.map(step => step.with.name), [name]);
    assert.equal(custom[0].with['compression-level'], "${{ github.event_name == 'pull_request' && '0' || '6' }}");
  }
});

test('only direct Windows PR smoke builds use fast NSIS compression', () => {
  const { jobs } = workflow('ci-desktop-packaging');
  const { steps } = jobs['package-smoke'];
  const variable = 'ELECTRON_BUILDER_COMPRESSION_LEVEL';
  const config = steps.find(step => step.run?.includes(variable));
  assert.ok(config);
  assert.equal(config.run, `echo '${variable}=1' >> "$GITHUB_ENV"`);
  assert.equal(JSON.stringify(jobs).split(variable).length, 2);
  const installer = steps.findIndex(step => step.run?.includes('electron-builder.yml --win '));
  const build = steps.findIndex(step => step.run?.endsWith('build:electron'));
  assert.ok(build >= 0 && build < steps.indexOf(config) && steps.indexOf(config) < installer);
  assert.match(steps[installer].run, /--publish never$/);

  const enabled = Function('github', 'runner', 'startsWith', 'format', `return (${config.if});`);
  const evaluate = (event, os, file = 'ci-desktop-packaging') => enabled({
    event_name: event, repository: 'owner/repo', workflow_ref: `owner/repo/.github/workflows/${file}.yml@refs/pull/42/merge`,
  }, { os }, (value, prefix) => value.startsWith(prefix), (template, repo) => template.replace('{0}', repo));
  assert.equal(evaluate('pull_request', 'Windows'), true);
  for (const os of ['Linux', 'macOS']) assert.equal(evaluate('pull_request', os), false);
  for (const event of ['push', 'workflow_dispatch']) assert.equal(evaluate(event, 'Windows'), false);
  assert.equal(evaluate('pull_request', 'Windows', 'ci-tests'), false);
});

test('Windows ARM64 runtime and packaging install Bun without restoring a drive-specific cache', () => {
  const desktop = workflow('ci-desktop-packaging').jobs;
  const alphaWindows = workflow('alpha-windows-x64').jobs['publish-alpha-windows'];
  for (const job of [workflow('sandbox-runtime').jobs.runtime, desktop['package-smoke'], desktop['isir-native'], alphaWindows]) {
    const setup = job.steps.find(step => step.uses?.startsWith('oven-sh/setup-bun@'));
    assert.equal(setup.with['no-cache'], "${{ matrix.os == 'windows-11-arm' }}");
  }
  const releaseSetup = workflow('release-macos-aarch64').jobs['publish-electron'].steps.find(step => step.uses?.startsWith('oven-sh/setup-bun@'));
  assert.equal(releaseSetup.with['no-cache'], "${{ matrix.platform == 'windows-11-arm' }}");
});

test('only PR runtime builds without tests omit workspace setup and use four Linux build workers', () => {
  const { steps } = workflow('sandbox-runtime').jobs.runtime;
  const setup = steps.filter(step => step.uses?.startsWith('oven-sh/setup-bun@') ||
    step.uses?.startsWith('pnpm/action-setup@') || step.run === 'pnpm install --frozen-lockfile');
  assert.equal(setup.length, 3);
  const linux = steps.find(step => step.name === 'Build QEMU (Linux)');
  assert.match(linux.run, /make -j"\$QEMU_JOBS"/);
  for (const event of ['pull_request', 'push', 'workflow_dispatch']) {
    for (const run_tests of [true, false]) {
      const evaluate = expr => Function('github', 'inputs', `return (${expr});`)({ event_name: event }, { run_tests });
      const buildOnly = event === 'pull_request' && !run_tests;
      for (const step of setup) assert.equal(evaluate(step.if), !buildOnly);
      assert.equal(evaluate(linux.env.QEMU_JOBS.slice(3, -2)), buildOnly ? '4' : '2');
    }
  }
  assert.equal(steps.find(step => step.uses?.startsWith('actions/setup-node@')).if, undefined);
  const verify = steps.findIndex(step => step.run === 'node scripts/sandbox/verify-runtime.mjs');
  assert.ok(verify > 0 && verify < steps.findIndex(step => step.uses?.startsWith('actions/upload-artifact@')));
  assert.equal(steps[verify].if, undefined);
});

test('Windows archive acceptance consumes its existing runtime and selects only Windows desktop jobs', () => {
  const { jobs } = workflow('ci-desktop-packaging');
  const acceptance = main.jobs['windows-desktop-acceptance'];
  assert.ok(acceptance.needs.includes('windows-protected-runtime'));
  assert.equal(acceptance.with.runtime_provided, true);
  assert.equal(acceptance.with['windows-only'], true);
  assert.equal(main.jobs['windows-protected-runtime'].with.targets, 'win32-x64,win32-arm64');
  assert.match(jobs['sandbox-runtime'].if, /!inputs\.runtime_provided/);

  const locked = { event_name: 'push', ref: `refs/heads/ci/local-macos/pr-635/${'a'.repeat(40)}` };
  for (const job of ['package-smoke', 'isir-native']) {
    const select = (inputs, github) => desktopMatrix(jobs[job], inputs, github).include.map(target => target.os);
    assert.deepEqual(select({ 'windows-only': true }), ['windows-2022', 'windows-11-arm']);
    assert.deepEqual(select({ 'windows-only': false }), ['ubuntu-latest', 'windows-2022', 'macos-15', 'windows-11-arm']);
    // PR: hostované Linux a Windows bez macOS. Zamknutá vetva PR: len macOS na izolovanom Macu.
    assert.deepEqual(select({ 'windows-only': false }, { event_name: 'pull_request' }), ['ubuntu-latest', 'windows-2022', 'windows-11-arm']);
    assert.deepEqual(select({ 'windows-only': false }, locked), ['macos-15']);
    assert.deepEqual(select({ 'windows-only': false }, { ...locked, ref: 'refs/heads/ci/local-macos/pr-635/other' }),
      ['ubuntu-latest', 'windows-2022', 'macos-15', 'windows-11-arm']);
  }
  const ram = Object.values(jobs).find(job => job.name === 'RAM budget 2 GB (macos-15)');
  assert.ok(ram.if.startsWith("${{ !inputs.windows-only && github.event_name != 'pull_request' && "));
  const targets = jobs['sandbox-runtime'].with.targets.slice(3, -2);
  const runtime = github => Function('github', 'startsWith', 'endsWith', 'format', `return (${targets});`)(
    { repository: 'Omni-Legal-Products/lawoss', event: { created: true }, sha: 'a'.repeat(40), ref: 'refs/heads/dev', ...github },
    (s, p) => s.startsWith(p), (s, p) => s.endsWith(p), (t, ...v) => t.replace(/\{(\d+)\}/g, (_, i) => v[i]));
  assert.equal(runtime({ event_name: 'pull_request' }), 'linux-x64,win32-x64,win32-arm64');
  assert.equal(runtime(locked), 'darwin-arm64');
  assert.equal(runtime({ event_name: 'push' }), 'linux-x64,win32-x64,win32-arm64,darwin-arm64');
});

// LAWOSS: matica balenia má štyri hostiteľov (ubuntu x64, Windows x64/ARM64, macOS ARM64); „Package and launch“ sú povinné kontroly rulesetu.
test('all LAWOSS package jobs retain storage checks without a duplicate six-host suite', () => {
  const packaging = workflow('ci-desktop-packaging').jobs['package-smoke'];
  const selected = desktopMatrix(packaging, { 'windows-only': false });
  assert.equal(selected.include.length, 4);
  const commands = packaging.steps.map(step => step.run ?? '').join('\n');
  for (const file of ['native-config-state.test.ts', 'connectors/storage-transition.test.ts', 'agent-sandbox/project-approvals.test.ts']) assert.ok(commands.includes(file));
  assert.equal(main.jobs['native-storage-acceptance'], undefined);
});

test('each package smoke lane checks the unpacked app from a single native build', () => {
  const job = workflow('ci-desktop-packaging').jobs['package-smoke'];
  const targets = {
    win: ['Windows', '--win --${{ matrix.arch }}'],
    linux: ['Linux', '--linux AppImage --x64'],
    mac: ['macOS', '--mac --${{ matrix.arch }} -c.mac.identity=- --dir'],
  };
  for (const { platform, os } of desktopMatrix(job, {}).include) {
    const [runner, flags] = targets[platform];
    const steps = job.steps.filter(step => !step.if?.startsWith('runner.os') ||
      Function('runner', `return (${step.if});`)({ os: runner }));
    const builds = steps.filter(step => step.run?.includes('exec electron-builder '));
    assert.deepEqual(builds.map(step => step.run), [
      `pnpm --dir apps/desktop exec electron-builder --config electron-builder.yml ${flags} --publish never`,
    ], os);
    const checks = steps.slice(steps.indexOf(builds[0]) + 1).map(step => step.run).join('\n');
    for (const command of ['check-packaged-server-imports.mjs', 'check:packaged-security', 'probe-packaged.mjs',
      'test:preview-security', 'packaged-startup-regression.mjs', platform === 'linux' ? 'native-modules-regression.mjs' : 'test:native']) {
      assert.ok(checks.includes(command), `${os}: ${command}`);
    }
    if (platform === 'win') assert.ok(checks.includes('ls apps/desktop/dist-electron/lawoss-win-${{ matrix.arch }}-*.exe'));
  }
});

// LAWOSS (#384): nepovinný Native ISIR nesmie zčervenať celý Desktop Package Smoke, keď Package and launch prešlo.
test('optional Native ISIR uses continue-on-error so package smoke stays green', () => {
  const isir = workflow('ci-desktop-packaging').jobs['isir-native'];
  assert.equal(isir['continue-on-error'], true);
  assert.match(isir.name, /nepovinné/);
  assert.equal(workflow('ci-desktop-packaging').jobs['package-smoke']['continue-on-error'], undefined);
  assert.equal(workflow('ci-desktop-packaging').jobs['memory-budget']['continue-on-error'], undefined);
});

test('required PR workflows have job filtering, and reusable/manual workflows stay opt-in', () => {
  for (const name of ['ci-tests', 'ci-i18n', 'ci-docx', 'ci-legalwork-ui-mcp']) {
    assert.equal(workflow(name).on.pull_request.paths, undefined);
    assert.ok(workflow(name).jobs.changes);
  }
  for (const name of ['ci-opencode-derivative', 'ci-opencode-source-hosts', 'ci-windows-opencode-install', 'mac-engine-signing-acceptance']) {
    assert.deepEqual(Object.keys(workflow(name).on), ['workflow_call']);
  }
  // LAWOSS: balenie beží aj samostatne na PR a pushi do dev („Package and launch“ sú povinné kontroly rulesetu).
  // workflow_dispatch: operátor môže tip Package Smoke spustiť ručne (agenti majú 403 na rerun).
  const packaging = workflow('ci-desktop-packaging').on;
  assert.deepEqual(Object.keys(packaging).sort(), ['pull_request', 'push', 'workflow_call', 'workflow_dispatch']);
  const pushBranches = ['dev', 'ci/local-macos/pr-[0-9]+/[0-9a-f]+'];
  assert.deepEqual(packaging.pull_request.branches, ['dev']);
  assert.deepEqual(packaging.push.branches, pushBranches);
  assert.deepEqual(main.on.push.branches, pushBranches);
  assert.match(main.jobs.changes.if, /!github\.event\.deleted/);
  assert.match(main.jobs['ci-result'].if, /!github\.event\.deleted/);
  for (const [name, job] of Object.entries(workflow('ci-desktop-packaging').jobs)) {
    assert.match(job.if, /!github\.event\.deleted/, `${name} must not rebuild when the operator deletes the alias`);
  }
  assert.equal(packaging.push.tags, undefined);
  assert.equal(main.on.push.tags, undefined);
  // GitHub can produce an empty path diff for a new ref on an existing SHA.
  assert.equal(packaging.push['paths-ignore'], undefined);
  assert.equal(packaging.push.paths, undefined);
  assert.equal(packaging.pull_request['paths-ignore'], undefined);
  for (const file of readdirSync(new URL('../../.github/workflows/', import.meta.url))) {
    const config = workflow(file.slice(0, -4));
    for (const job of Object.values(config.jobs)) {
      for (const dependency of [job.needs ?? []].flat()) assert.ok(config.jobs[dependency], `${file}: unknown dependency ${dependency}`);
    }
  }
});

test('only newer PR events compete for the same desktop or Windows source runners', () => {
  const groups = new Set();
  for (const name of ['ci-desktop-packaging', 'ci-windows-portable']) {
    const policy = workflow(name).concurrency;
    function evaluate(expression, id, event = 'pull_request', pr = 42, attempt = 1) {
      const github = { event_name: event, run_id: id, run_attempt: attempt,
        event: event === 'pull_request' ? { pull_request: { number: pr } } : {} };
      const [prefix, js] = expression.slice(0, -2).split('${{');
      return prefix + Function('github', 'format', `return (${js});`)(github, (s, n) => s.replace('{0}', n));
    }
    const group = (...args) => evaluate(policy.group, ...args);
    const cancel = (...args) => evaluate(policy['cancel-in-progress'], ...args);
    assert.equal(group(1), group(2));
    assert.equal(cancel(2), 'true');
    assert.notEqual(group(1), group(3, 'pull_request', 43));
    assert.notEqual(group(1), group(1, 'pull_request', 42, 2));
    assert.equal(cancel(1, 'pull_request', 42, 2), 'false');
    for (const event of ['push', 'workflow_dispatch']) {
      assert.notEqual(group(1), group(42, event));
      assert.notEqual(group(1, event), group(2, event));
      assert.equal(cancel(1, event), 'false');
    }
    groups.add(group(1));
  }
  assert.equal(groups.size, 2);
});

test('every PR runs its hosted checks and only explains where macOS comes from', () => {
  const name = 'ci-pr-verification', called = './.github/workflows/' + name + '.yml';
  const desktop = workflow('ci-desktop-packaging').jobs;
  for (const jobs of [main.jobs, desktop]) {
    const route = jobs['pr-verification'];
    assert.equal(route?.uses, called);
    assert.equal(route.if, "${{ !github.event.deleted && github.event_name == 'pull_request' }}");
  }
  const route = workflow(name);
  assert.deepEqual(Object.keys(route.on), ['workflow_call']);
  assert.doesNotMatch(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'), /vars\./);
  const select = route.jobs.select;
  assert.equal(select.steps.some(step => step.uses), false);
  assert.equal(route.on.workflow_call.outputs.mac.value, '${{ jobs.select.outputs.mac }}');
  const step = select.steps.find(step => step.id === 'selection');
  assert.equal(step.env.MAC, '${{ matrix.mac }}');
  assert.equal(select.strategy.matrix.mac.length, 1);
  const evaluate = Function('github', `return (${select.strategy.matrix.mac[0].slice(3, -2)});`);
  const repo = 'Omni-Legal-Products/lawoss', sha = 'a'.repeat(40);
  const pr = { head: { sha, repo: { full_name: repo } }, base: { ref: 'dev', repo: { full_name: repo } } };
  const ctx = { event_name: 'pull_request', repository: repo, event: { pull_request: pr } };
  assert.equal(evaluate(ctx), 'local');
  for (const props of [{ head: { ...pr.head, repo: { full_name: 'fork/lawoss' } } },
    { base: { ...pr.base, ref: 'other' } }, { base: { ...pr.base, repo: { full_name: 'fork/lawoss' } } }]) {
    assert.equal(evaluate({ ...ctx, event: { pull_request: { ...pr, ...props } } }), 'fork');
  }
  assert.equal(evaluate({ ...ctx, repository: 'fork/lawoss' }), 'fork');
  const files = mkdtempSync(path.join(tmpdir(), 'pr-verification-'));
  try {
    for (const decision of ['local', 'fork']) {
      const output = path.join(files, decision), summary = path.join(files, decision + '.md');
      writeFileSync(summary, '');
      execFileSync('bash', ['-euo', 'pipefail', '-c', step.run], { env: { ...process.env, MAC: decision,
        PR: '636', HEAD_SHA: sha, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } });
      assert.equal(readFileSync(output, 'utf8').trim(), `mac=${decision}`);
      const text = readFileSync(summary, 'utf8');
      assert.equal(text.includes(`serve-pr.py --fast 636 ${sha}`), decision === 'local');
      assert.equal(text.includes('forku'), decision === 'fork');
    }
  } finally { rmSync(files, { recursive: true, force: true }); }
  const start = (expression, event, result) => {
    const js = expression.slice(3, -2).replace(/needs\.([\w-]+)/g, 'needs["$1"]');
    return Boolean(Function('github', 'needs', 'inputs', 'cancelled', `return (${js});`)({ event_name: event, event: { deleted: false } },
      { 'pr-verification': { result, outputs: {} }, plan: { result: 'skipped', outputs: {} } },
      { runtime_provided: false, 'derivative-manifest-sha256': '' }, () => false));
  };
  for (const entry of [main.jobs.changes, desktop['sandbox-runtime'], desktop['opencode-engine']]) {
    assert.ok([entry.needs].flat().includes('pr-verification'));
    const expression = entry.if.replace(/inputs\.([\w-]+)/g, 'inputs["$1"]');
    assert.ok(start(expression, 'pull_request', 'success'));
    for (const result of ['failure', 'skipped']) assert.equal(start(expression, 'pull_request', result), false);
    assert.ok(start(expression, 'push', 'skipped'));
    assert.ok(start(expression, 'workflow_dispatch', 'skipped'));
  }
  // GitHub emits the unsuffixed ID / literal matrix template when the job is skipped before expansion.
  assert.equal(main.jobs['legalwork-tests'].name, undefined);
  assert.ok(main.jobs['legalwork-tests'].if.includes("needs.changes.result == 'success'"));
  assert.equal(desktop['package-smoke'].name, 'Package and launch (${{ matrix.os }})');
  assert.equal(workflow('ci-i18n').jobs['pr-verification'], undefined);
  assert.equal(workflow('ci-i18n').on.push.branches.includes('ci/local-macos/pr-[0-9]+/[0-9a-f]+'), false);
});

test('only dev pushes compare paths and omit expensive packaging on docs-only changes', () => {
  const { plan } = workflow('ci-desktop-packaging').jobs;
  assert.ok(plan.if.includes("!github.event.deleted && github.event_name == 'push' && github.ref == 'refs/heads/dev'"));
  assert.ok(plan.if.includes("github.workflow_ref == format('{0}/.github/workflows/ci-desktop-packaging.yml@refs/heads/dev', github.repository)"));
  const step = plan.steps.find(step => step.id === 'scope');
  assert.equal(step.env.BEFORE, '${{ github.event.before }}');
  assert.equal(plan.steps[0].with['fetch-depth'], 1);
  assert.equal(plan.steps[0].with['sparse-checkout'], '.github/workflows');
  const cwd = mkdtempSync(path.join(tmpdir(), 'package-plan-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], { cwd, encoding: 'utf8' }).trim();
  const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
  const output = path.join(cwd, '.git', 'scope');
  const scope = (before, head) => {
    writeFileSync(output, '');
    execFileSync('bash', ['-euo', 'pipefail', '-c', step.run], { cwd, env: { ...process.env, BEFORE: before, GITHUB_SHA: head, GITHUB_OUTPUT: output }, stdio: 'pipe' });
    return readFileSync(output, 'utf8').trim();
  };
  try {
    git('init', '-q'); git('remote', 'add', 'origin', cwd); mkdirSync(path.join(cwd, 'docs')); writeFileSync(path.join(cwd, 'code'), 'one');
    const base = commit();
    writeFileSync(path.join(cwd, 'docs', 'guide.md'), 'text'); writeFileSync(path.join(cwd, 'progress.txt'), 'text');
    const docs = commit(); assert.equal(scope(base, docs), 'build=false');
    git('mv', 'code', 'docs/code'); const moved = commit(); assert.equal(scope(docs, moved), 'build=true');
    assert.equal(scope(base, moved), 'build=true');
    assert.throws(() => scope('a'.repeat(40), moved));
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('PR smoke and native diagnostics consume one sealed UI while other events build locally', () => {
  const jobs = workflow('ci-desktop-packaging').jobs;
  const producer = jobs['portable-ui'];
  assert.equal(producer.needs, 'pr-verification');
  assert.equal(producer.if, "${{ !github.event.deleted && github.event_name == 'pull_request' && needs.pr-verification.result == 'success' }}");
  const upload = producer.steps.at(-1);
  assert.equal(upload.uses, 'actions/upload-artifact@v4');
  assert.equal(upload.with['if-no-files-found'], 'error');
  assert.deepEqual(upload.with.path.trim().split('\n'), [
    'apps/app/dist/', 'apps/app/dist-word-addin/', 'apps/app/portable-ui-receipt.json',
  ]);
  assert.deepEqual(producer.steps.at(-2).run.trim().split('\n'), [
    'LEGALWORK_ELECTRON_BUILD=1 pnpm --filter @legalwork/app build',
    'pnpm --filter @legalwork/app build:word-addin',
    'node scripts/ci/portable-assets.mjs seal',
  ]);
  for (const name of ['package-smoke', 'isir-native']) {
    const { needs, steps, if: guard } = jobs[name];
    assert.ok(needs.includes('portable-ui'));
    // Keep required checks visible on a failed producer instead of skipping the job.
    assert.match(guard, /!cancelled\(\)/);
    assert.doesNotMatch(guard, /portable-ui/);
    const check = steps.find(step => step.if?.includes('needs.portable-ui.result'));
    assert.equal(check.if, "github.event_name == 'pull_request' && needs.portable-ui.result != 'success'");
    assert.equal(check.run, 'exit 1');
    const build = steps.findIndex(step => step.run === 'pnpm --filter @legalwork/desktop build:electron');
    assert.ok(steps.indexOf(check) < build - 1);
    const download = steps[build - 1];
    assert.equal(download.uses, 'actions/download-artifact@v4');
    assert.equal(download.if, "github.event_name == 'pull_request'");
    assert.deepEqual(download.with, { name: upload.with.name, path: 'apps/app' });
    assert.equal(steps[build].env.LEGALWORK_PREBUILT_UI, "${{ github.event_name == 'pull_request' && '1' || '0' }}");
  }
  assert.ok(!jobs['memory-budget'].needs.includes('portable-ui'));
});

test('packaging requires its selected producers and a failed planner fails the actual package check', () => {
  const jobs = workflow('ci-desktop-packaging').jobs;
  const passes = (expression, plan, runtime = 'skipped', engine = 'skipped', inputs = {}) => {
    const js = expression.replace(/\$\{\{|}}/g, '').replace(/(needs|inputs)\.([\w-]+)/g, '$1["$2"]');
    return Boolean(Function('github', 'needs', 'inputs', 'cancelled', `return (${js});`)({ event: { deleted: false } },
      { plan, 'sandbox-runtime': { result: runtime }, 'opencode-engine': { result: engine } },
      { runtime_provided: false, 'derivative-manifest-sha256': '', ...inputs }, () => false));
  };
  const bypass = { result: 'skipped', outputs: {} }, build = { result: 'success', outputs: { build: 'true' } };
  const docs = { result: 'success', outputs: { build: 'false' } }, fail = { result: 'failure', outputs: {} };
  for (const name of ['sandbox-runtime', 'opencode-engine']) {
    assert.ok([jobs[name].needs].flat().includes('plan'));
    for (const plan of [bypass, build]) assert.ok(passes(jobs[name].if, plan), name);
    for (const plan of [docs, fail]) assert.equal(passes(jobs[name].if, plan), false, name);
  }
  for (const name of ['package-smoke', 'isir-native', 'memory-budget']) {
    const guard = jobs[name].if;
    assert.ok(passes(guard, bypass, 'success', 'success'), name);
    assert.ok(passes(guard, build, 'success', 'success'), name);
    assert.equal(passes(guard, docs), false, name);
    assert.equal(passes(guard, bypass, 'skipped', 'success'), false, name);
    assert.equal(passes(guard, bypass, 'success', 'skipped'), false, name);
    assert.ok(passes(guard, bypass, 'skipped', 'skipped', { runtime_provided: true, 'derivative-manifest-sha256': 'abc' }), name);
  }
  const real = jobs['package-smoke'];
  assert.equal(real.name, 'Package and launch (${{ matrix.os }})');
  assert.ok(real.needs.includes('plan'));
  assert.ok(passes(real.if, fail));
  assert.equal(real.steps[0].if, "needs.plan.result == 'failure'");
  assert.throws(() => execFileSync('bash', ['-e', '-c', real.steps[0].run], { stdio: 'pipe' }));
});

// LAWOSS: `macOS gate` nesie toto meno len tam, kde je výsledok platný; preskočený job ho nikdy nesplní.
test('macOS gate passes only for an unaffected LAWOSS PR or after the isolated Mac tests', () => {
  const gate = main.jobs['macos-gate'];
  const evaluate = (expression, github, needs) => Function('github', 'needs', 'startsWith', 'endsWith', 'format', `return (${expression.trim().slice(3, -2).replace(/needs\.([\w-]+)/g, 'needs["$1"]')});`)(
    { repository: 'Omni-Legal-Products/lawoss', event: { created: true }, sha: 'a'.repeat(40), ...github }, needs,
    (s, p) => s.startsWith(p), (s, p) => s.endsWith(p), (t, ...v) => t.replace(/\{(\d+)\}/g, (_, i) => v[i]));
  const needs = (mac, macos, changes = 'success') => ({ 'pr-verification': { outputs: { mac } }, changes: { result: changes, outputs: { macos } } });
  const pr = { event_name: 'pull_request', ref: 'refs/pull/1/merge' };
  const locked = { event_name: 'push', ref: `refs/heads/ci/local-macos/pr-1/${'a'.repeat(40)}` };
  const name = (github, n) => evaluate(gate.name, github, n);
  assert.equal(name(pr, needs('local', 'false')), 'macOS gate');
  assert.notEqual(name(pr, needs('local', 'true')), 'macOS gate');
  assert.notEqual(name(pr, needs('fork', 'false')), 'macOS gate');
  assert.notEqual(name(pr, needs('local', 'false', 'failure')), 'macOS gate');
  assert.notEqual(name(pr, needs('local', '')), 'macOS gate');
  assert.equal(name(locked, needs('', '')), 'macOS gate');
  assert.notEqual(name({ ...locked, ref: 'refs/heads/ci/local-macos/pr-1/other' }, needs('', '')), 'macOS gate');
  assert.notEqual(name({ event_name: 'push', ref: 'refs/heads/dev' }, needs('', 'false')), 'macOS gate');
  const passes = (github, n) => evaluate(gate.steps[0].env.PASSES, github, n);
  assert.equal(passes(pr, needs('local', 'false')), 'scope');
  assert.equal(passes(pr, needs('local', 'true')), 'none');
  assert.equal(passes(locked, needs('', '')), 'mac');
  assert.deepEqual(gate.needs, ['pr-verification', 'changes', 'legalwork-tests']);
  assert.equal(gate.if, 'always() && !github.event.deleted');
  const script = gate.steps[0].run;
  const run = env => execFileSync('bash', ['-c', script], { env: { ...process.env, GITHUB_STEP_SUMMARY: '/dev/null', ...env }, stdio: 'pipe' });
  assert.doesNotThrow(() => run({ PASSES: 'mac', MAC_RESULT: 'success' }));
  for (const result of ['failure', 'cancelled', 'skipped']) assert.throws(() => run({ PASSES: 'mac', MAC_RESULT: result }));
});
