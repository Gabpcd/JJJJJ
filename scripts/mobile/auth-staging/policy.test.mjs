import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdtemp, stat, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPTURES, PHASES, PROJECT_REF, PROJECT_URL, guardRun, parseCohort, publicEnvironment,
  sensitiveForms, redact, privateLogFilter, publicReport, validatePublicDirectory, validatePhaseProof } from './policy.mjs';

// Lot 7 (docs/mobile-swift/LOT7.md) : extrait du pilote mobile-native/ (tag archive/mobile-native-pilote).
// Seuls restent les cas de policy.mjs et de stage-input.mjs, que ios-swift-staging.yml utilise ; les cas du
// pilote (flux Android, runner Expo, injection xctestrun, workflow native-auth-staging.yml) sont partis avec lui.

const actors = ['A', 'B'].map((alias, index) => ({ alias,
  userId: `00000000-0000-4000-8000-00000000000${index + 1}`,
  email: `native-test-00000000-0000-4000-8000-00000000000${index + 1}@example.invalid`,
  password: `Nt!${alias.repeat(48)}`,
}));
const cohort = { schemaVersion: 1, purpose: 'native-auth-staging-v1', projectRef: PROJECT_REF, actors };
const sha = 'a'.repeat(40);
const context = { actions: 'true', event: 'workflow_dispatch', ref: 'refs/heads/main', sha, reviewedSha: sha,
  checkoutSha: sha, dispatchSha: sha, workflowSha: sha,
  format: 'iphone', projectRef: PROJECT_REF, url: PROJECT_URL, key: `sb_publishable_${'x'.repeat(24)}` };

test('only two exact new-cohort identities, intended project and generator passwords', () => {
  assert.deepEqual(parseCohort(JSON.stringify(cohort)), cohort);
  const bad = [ { ...cohort, projectRef: 'production' }, { ...cohort, actors: actors.slice(0, 1) },
    { ...cohort, serviceKey: 'not-permitted' }, { ...cohort, actors: [...actors, actors[0]] },
    { ...cohort, actors: [actors[0], { ...actors[1], alias: 'A' }] },
    { ...cohort, actors: [actors[0], { ...actors[1], email: 'someone@jolene.app' }] },
    { ...cohort, actors: [actors[0], { ...actors[1], password: actors[0].password }] },
    { ...cohort, actors: [actors[0], { ...actors[1], password: 'Nt!${secret}' + 'x'.repeat(48) }] } ];
  for (const input of bad) assert.throws(() => parseCohort(JSON.stringify(input)));
  assert.throws(() => parseCohort('a'.repeat(8193)), /COHORT_SIZE/);
  assert.throws(() => parseCohort('{'), /COHORT_JSON/);
});

test('manual main, immutable reviewed checkout SHA and publishable TEST config required together', () => {
  assert.equal(guardRun(context), context);
  for (const patch of [ { actions: 'false' }, { event: 'pull_request' }, { ref: 'refs/heads/feature' },
    { sha: 'main' }, { reviewedSha: 'b'.repeat(40) }, { checkoutSha: 'b'.repeat(40) },
    { dispatchSha: 'b'.repeat(40) }, { workflowSha: 'b'.repeat(40) }, { workflowSha: undefined }, { projectRef: 'another' },
    { url: `${PROJECT_URL}/` }, { url: 'https://jolene.app' }, { key: 'sb_secret_notallowed' },
    { key: 'eyJlegacyJWT' }, { format: 'physical-iphone' } ]) assert.throws(() => guardRun({ ...context, ...patch }));
});

test('Expo child environment contains no private input, CI token, service key or arbitrary Expo flag', () => {
  const output = publicEnvironment({ PATH: '/bin', HOME: '/runner', JOLENE_NATIVE_AUTH_COHORT: JSON.stringify(cohort),
    GITHUB_TOKEN: 'private-ci-token', SUPABASE_SERVICE_ROLE_KEY: 'private-admin-key', EXPO_PUBLIC_PASSWORD: actors[0].password,
    RCT_USE_PREBUILT_RNCORE: '1', NATIVE_IOS_SOURCE_SHA: 'unreviewed',
    EXPO_PUBLIC_JOLENE_MODE: 'demo', EXPO_PUBLIC_JOLENE_CONTRACTS_SCENARIO: '1', NODE_OPTIONS: '--require malicious.js' }, context);
  assert.equal(output.EXPO_PUBLIC_JOLENE_MODE, 'staging');
  assert.equal(output.EXPO_PUBLIC_SUPABASE_URL, PROJECT_URL);
  assert.equal(output.EXPO_NO_DOTENV, '1');
  assert.equal(output.NATIVE_IOS_SOURCE_SHA, sha);
  assert.equal(output.RCT_USE_PREBUILT_RNCORE, '0');
  assert.equal(output.RCT_USE_RN_DEP, '1');
  assert.equal(output.EXPO_PUBLIC_JOLENE_CONTRACTS_SCENARIO, '0');
  for (const key of ['JOLENE_NATIVE_AUTH_COHORT', 'GITHUB_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY', 'EXPO_PUBLIC_PASSWORD']) assert.equal(output[key], undefined);
  assert.equal(JSON.stringify(output).includes(actors[0].password), false);
});

test('all direct, JSON, URL, double URL, base64/url and hex canaries are removed', () => {
  const privateExample = { actors: [{ userId: 'CANARY_ID_123456', email: 'canary+private@example.invalid', password: 'canary_"$\\private_123456789' }] };
  const forms = sensitiveForms(privateExample);
  const output = redact(forms.join('\n'), forms);
  for (const value of forms) assert.equal(output.includes(value), false);
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.abcdefgh12345678.ijklmnop12345678';
  assert.equal(redact(`Authorization: Bearer ${jwt}`, []).includes(jwt), false);
});

test('redaction remains safe across every stream split point', async () => {
  const forms = sensitiveForms(cohort);
  for (const form of forms) {
    for (let split = 1; split < form.length; split++) {
      const stream = privateLogFilter(forms); const chunks = [];
      stream.on('data', part => chunks.push(part));
      const done = new Promise(resolve => stream.on('end', resolve));
      stream.write(`before ${form.slice(0, split)}`); stream.write(form.slice(split)); stream.end(' after\n');
      await done;
      const output = Buffer.concat(chunks).toString();
      assert.equal(output, 'before [PRIVATE] after\n');
    }
  }
});

test('oversized output line is discarded instead of leaking a partial value', async () => {
  const stream = privateLogFilter(sensitiveForms(cohort)), output = [];
  stream.on('data', b => output.push(b)); const done = new Promise(resolve => stream.on('end', resolve));
  stream.write('z'.repeat(1_048_577)); stream.write(actors[0].password); stream.end('\nclean\n'); await done;
  assert.equal(Buffer.concat(output).toString(), '[OVERSIZED PRIVATE LINE]\nclean\n');
});

test('public reports accept only a verified phase prefix and never infer successful completion', () => {
  assert.deepEqual(validatePhaseProof({ schemaVersion: 1, phases: PHASES }), PHASES);
  for (const bad of [ { schemaVersion: 1, phases: ['A_login'] }, { schemaVersion: 1, phases: [PHASES[0], PHASES[0]] },
    { schemaVersion: 1, phases: PHASES, email: actors[0].email } ]) assert.throws(() => validatePhaseProof(bad));
  const report = { sha, format: 'android', phases: PHASES, passed: true, cleanup: true };
  const text = publicReport(report, sensitiveForms(cohort));
  assert.equal(JSON.parse(text).passed, true);
  for (const secret of sensitiveForms(cohort)) assert.equal(text.includes(secret), false);
  assert.throws(() => publicReport({ ...report, phases: [] }, []), /REPORT_SUCCESS/);
  assert.throws(() => publicReport({ ...report, cleanup: false }, []), /REPORT_SUCCESS/);
  assert.throws(() => publicReport({ ...report, failure: actors[0].email }, []), /REPORT_STATUS/);
});

test('public export refuses extra logs, hidden files, xcresult and private flow', () => {
  const allowed = ['report.json', ...Object.values(CAPTURES)];
  validatePublicDirectory(allowed, PHASES);
  for (const extra of ['.private', 'junit.xml', 'auth.xcresult', 'private.yaml', 'debug.log', '../auth-A-login.png']) {
    assert.throws(() => validatePublicDirectory([...allowed, extra], PHASES), /PUBLIC_WHITELIST/);
  }
  assert.throws(() => validatePublicDirectory(['report.json'], PHASES));
  validatePublicDirectory(['report.json'], []);
});

test('private staging uses only synthetic canaries, restrictive files and generic failure text', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'jolene-auth-stage-canary-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('./stage-input.mjs', import.meta.url));
  const env = { RUNNER_TEMP: folder, JOLENE_NATIVE_AUTH_COHORT: JSON.stringify(cohort) };
  const staged = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
  assert.equal(staged.status, 0); assert.equal(staged.stdout, ''); assert.equal(staged.stderr, '');
  const path = join(folder, 'jolene-native-auth-input.private.json');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), cohort);
  const duplicate = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
  assert.equal(duplicate.status, 1); assert.equal(duplicate.stdout, '');
  assert.equal(duplicate.stderr, 'AUTH_PRIVATE_INPUT_STEP_FAILED\n');
  const cleanup = spawnSync(process.execPath, [script, 'cleanup'], { env: { RUNNER_TEMP: folder }, encoding: 'utf8' });
  assert.equal(cleanup.status, 0); assert.equal(cleanup.stdout, ''); assert.equal(cleanup.stderr, '');
  await assert.rejects(stat(path), { code: 'ENOENT' });
});
