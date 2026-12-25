#!/usr/bin/env node
/**
 * LAWOSS: zverejní jeden hotový, podpísaný a notarizovaný koncept Mac alfy a posunie naň `alpha-macos-latest`.
 * Spúšťa sa z čistého checkoutu `dev`: node scripts/release/publish-macos-alpha.mjs --run-id <beh> --zip-sha256 <SHA-256> [--publish]
 * Nič nestavia ani neprepisuje inštalátory. Natívnu akceptáciu nezapisuje ani netvrdí; stabilné vydania ňou prechádzajú ďalej.
 */
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { compareVersions } from '../../apps/desktop/electron/release-feeds.mjs';
import { sha256, validateReleaseEvidence } from './release-evidence.mjs';

export const POINTER_TAG = 'alpha-macos-latest';
export const POINTER_MANIFEST = 'latest-mac.yml';
const EVIDENCE = 'release-evidence-darwin-arm64.json';
const SOURCE_MANIFEST = 'latest-mac-arm64.yml';
const REQUIRED_STEPS = ['Verify the notarized LAWOSS publisher before recording evidence', 'Verify packaged startup'];
const versionOf = manifest => manifest.match(/^version:\s*['"]?([^'"\r\n]+?)['"]?\s*$/m)?.[1];

/** Overí, že koncept je presne to, čo postavil daný beh z `dev` a čo potvrdil správca. Vráti obsah ukazovateľa. */
export function planMacAlpha({ repo, run, jobs, release, evidence, manifest, expectedZipSha256, currentVersion }) {
  const fail = message => { throw new Error(message); };
  if (run.path !== '.github/workflows/alpha-macos-aarch64.yml' || run.head_branch !== 'dev' || run.conclusion !== 'success') fail('Source run is not a successful macOS alpha from dev');
  const steps = jobs.flatMap(job => job.steps ?? []);
  for (const name of REQUIRED_STEPS) if (!steps.some(step => step.name === name && step.conclusion === 'success')) fail(`Source run did not pass: ${name}`);

  const { build } = evidence;
  const observed = release.assets.filter(asset => asset.name !== EVIDENCE).map(asset => ({ name: asset.name, size: asset.size, sha256: String(asset.digest ?? '').replace(/^sha256:/, '') }));
  validateReleaseEvidence(evidence, observed);
  if (build.platform !== 'darwin' || build.arch !== 'arm64' || build.channel !== 'alpha') fail('Not a macOS arm64 alpha');
  if (build.gitSha !== run.head_sha || !build.workflowRunUrl?.endsWith(`/actions/runs/${run.id}`)) fail('Evidence belongs to another run');
  if (release.tag_name !== evidence.releaseTag || release.target_commitish !== run.head_sha || release.prerelease !== true) fail('Release identity differs');
  if (release.name !== `LAWOSS Alpha ${build.version} (macOS arm64)`) fail('Release is not titled as a signed alpha');

  const zipName = `lawoss-mac-arm64-${build.version}.zip`;
  const zip = evidence.assets.find(asset => asset.name === zipName);
  if (!zip || zip.sha256 !== expectedZipSha256) fail('ZIP digest differs from the approved one');
  const manifestAsset = evidence.assets.find(asset => asset.name === SOURCE_MANIFEST);
  if (sha256(Buffer.from(manifest)) !== manifestAsset?.sha256 || versionOf(manifest) !== build.version) fail('Updater manifest differs');
  const names = [...manifest.matchAll(/^\s*(?:-\s+url|path):\s*(\S+)\s*$/gm)].map(match => match[1]);
  if (!names.includes(zipName) || names.some(name => !evidence.assets.some(asset => asset.name === name))) fail('Updater manifest references a foreign file');
  if (!currentVersion || compareVersions(build.version, currentVersion) < 0) fail(`Pointer already offers ${currentVersion ?? 'an unknown version'}`);

  const baseUrl = `https://github.com/${repo}/releases/download/${release.tag_name}`;
  const pointer = manifest.replace(/^(\s*(?:-\s+url|path):\s*)(lawoss-\S+)\s*$/gm, (_, prefix, name) => `${prefix}${baseUrl}/${name}`);
  return { version: build.version, zipUrl: `${baseUrl}/${zipName}`, pointer };
}

async function main(args) {
  const { execFileSync } = await import('node:child_process');
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const arg = name => { const i = args.indexOf(`--${name}`); if (i < 0 || !args[i + 1]) throw new Error(`Missing --${name}`); return args[i + 1]; };
  const runId = arg('run-id');
  const expectedZipSha256 = arg('zip-sha256');
  if (!/^\d+$/.test(runId) || !/^[a-f0-9]{64}$/.test(expectedZipSha256)) throw new Error('Invalid run ID or ZIP digest');
  const repo = 'Omni-Legal-Products/lawoss';
  const gh = params => execFileSync('gh', params, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const api = path => JSON.parse(gh(['api', `repos/${repo}/${path}`]));
  const asset = (release, name) => {
    const found = release.assets.find(item => item.name === name);
    if (!found) throw new Error(`Release has no ${name}`);
    return gh(['api', '-H', 'Accept: application/octet-stream', `repos/${repo}/releases/assets/${found.id}`]);
  };

  const run = api(`actions/runs/${runId}`);
  const jobs = api(`actions/runs/${runId}/jobs?per_page=100`).jobs;
  // Koncept sa podľa tagu nedá načítať, preto zoznam vydaní.
  const suffix = `-${run.head_sha.slice(0, 7)}`;
  const candidates = api('releases?per_page=100').filter(item => item.tag_name.startsWith('alpha-macos-v') && item.tag_name.endsWith(suffix));
  const release = candidates.find(item => item.assets.some(file => file.digest === `sha256:${expectedZipSha256}`));
  if (!release) throw new Error('No macOS alpha release holds the approved ZIP');
  const pointerRelease = api(`releases/tags/${POINTER_TAG}`);
  const plan = planMacAlpha({
    repo, run, jobs, release, expectedZipSha256,
    evidence: JSON.parse(asset(release, EVIDENCE)),
    manifest: asset(release, SOURCE_MANIFEST),
    currentVersion: versionOf(asset(pointerRelease, POINTER_MANIFEST)),
  });
  console.log(`Overené: ${plan.version}, ${release.tag_name}`);
  if (!args.includes('--publish')) return console.log('Len kontrola, nič sa nezverejnilo.');

  gh(['api', '-X', 'PATCH', `repos/${repo}/releases/${release.id}`, '-F', 'draft=false', '-F', 'prerelease=true', '-f', 'make_latest=false']);
  // Ukazovateľ sa posunie, až keď sa ZIP dá stiahnuť bez prihlásenia.
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(plan.zipUrl, { method: 'HEAD', signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
    if (response?.ok) break;
    if (attempt === 6) throw new Error('Published ZIP is not publicly downloadable; pointer unchanged');
    await delay(10_000);
  }
  const root = await mkdtemp(join(tmpdir(), 'lawoss-mac-alpha-'));
  try {
    const file = join(root, POINTER_MANIFEST);
    await writeFile(file, plan.pointer);
    gh(['release', 'upload', POINTER_TAG, file, '--repo', repo, '--clobber']);
  } finally { await rm(root, { recursive: true, force: true }); }
  if (asset(api(`releases/tags/${POINTER_TAG}`), POINTER_MANIFEST) !== plan.pointer) throw new Error('Updater pointer readback differs');
  console.log(`Zverejnené, ${POINTER_TAG} ponúka ${plan.version}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
