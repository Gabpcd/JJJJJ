// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = path.resolve('scripts/ci/prepare-staging-api-env.mjs');
let directory: string;
let preload: string;
let envFile: string;
let canary: string;

beforeEach(async () => {
  directory = await realpath(await mkdtemp(path.join(tmpdir(), 'jolene-staging-env-unit-')));
  canary = `runtime-canary-${randomBytes(24).toString('hex')}`;
  envFile = path.join(directory, 'github-env');
  preload = path.join(directory, 'fetch-fixture.mjs');
  // Installed before the production script; no call can reach the real fetch.
  // These are newly generated synthetic strings, never credentials from the host.
  await writeFile(preload, `
    import { writeFileSync } from 'node:fs';
    globalThis.fetch = async (url, options) => {
      writeFileSync(process.env.TEST_FETCH_RECEIPT, JSON.stringify({
        called: true,
        stagingOnly: url === 'https://api.supabase.com/v1/projects/mejpriaetwgtcstbgfid/api-keys',
        syntheticAuthorization: options.headers.Authorization === 'Bearer ' + process.env.STAGING_SUPABASE_ACCESS_TOKEN,
      }));
      if (process.env.TEST_MODE === 'network') throw new Error(process.env.TEST_CANARY);
      if (process.env.TEST_MODE === 'malformed') return new Response(process.env.TEST_CANARY + '{', { status: 200 });
      if (process.env.TEST_MODE === 'unauthorized') return new Response(process.env.TEST_CANARY, { status: 401 });
      if (process.env.TEST_MODE === 'forbidden') return new Response(process.env.TEST_CANARY, { status: 403 });
      if (process.env.TEST_MODE === 'unavailable') return new Response(process.env.TEST_CANARY, { status: 503 });
      if (process.env.TEST_MODE === 'shape') return new Response(JSON.stringify({ message: process.env.TEST_CANARY }), { status: 200 });
      if (process.env.TEST_MODE === 'newkeys') return new Response(JSON.stringify([
        { name: 'default', type: 'publishable', api_key: process.env.TEST_CANARY + '-pub' },
        { name: 'default', type: 'secret', api_key: process.env.TEST_CANARY + '-sec' },
      ]), { status: 200 });
      if (process.env.TEST_MODE === 'disabledlegacy') return new Response(JSON.stringify([
        { name: 'anon', type: 'legacy', disabled: true, api_key: process.env.TEST_CANARY + '-anon' },
        { name: 'service_role', type: 'legacy', disabled: true, api_key: process.env.TEST_CANARY + '-service' },
      ]), { status: 200 });
      if (process.env.TEST_MODE === 'newline') return new Response(JSON.stringify([
        { name: 'anon', type: 'legacy', api_key: process.env.TEST_CANARY + '\\n-anon' },
        { name: 'service_role', type: 'legacy', api_key: process.env.TEST_CANARY + '-service' },
      ]), { status: 200 });
      return new Response(JSON.stringify([
        { name: 'anon', api_key: process.env.TEST_CANARY + '-anon' },
        { name: 'service_role', api_key: process.env.TEST_CANARY + '-service' },
      ]), { status: 200 });
    };
  `, { mode: 0o600 });
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function run(mode: string, overrides: Record<string, string | undefined> = {}) {
  const env: Record<string, string | undefined> = {
    STAGING_SUPABASE_PROJECT_REF: 'mejpriaetwgtcstbgfid',
    STAGING_SUPABASE_ACCESS_TOKEN: `${canary}-access`,
    GITHUB_ENV: envFile,
    TEST_CANARY: canary,
    TEST_MODE: mode,
    TEST_FETCH_RECEIPT: path.join(directory, 'fetch-receipt.json'),
    ...overrides,
  };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  return spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, script], {
    cwd: directory,
    encoding: 'utf8', timeout: 10_000,
    // Deliberately do not inherit process.env or any production secret.
    env: env as NodeJS.ProcessEnv,
  });
}

describe('sorties publiques de la résolution des accès staging', () => {
  // Chaque échec publie un libellé fixe du script, jamais le message, l'extrait ou la pile d'une autre erreur.
  it.each([
    ['malformed', 'réponse illisible'],
    ['network', 'API de gestion Supabase injoignable (réseau ou délai de 30 s)'],
    ['filesystem', 'écriture de GITHUB_ENV impossible'],
    ['unauthorized', 'HTTP 401 : jeton STAGING_SUPABASE_ACCESS_TOKEN refusé (expiré ou révoqué), à renouveler dans Supabase (Account, Access Tokens)'],
    ['forbidden', 'HTTP 403 : jeton STAGING_SUPABASE_ACCESS_TOKEN sans droit sur le projet staging'],
    ['unavailable', 'HTTP 503'],
    ['shape', 'réponse inattendue (pas une liste de clés)'],
    ['newkeys', 'clés legacy anon ou service_role absentes ou désactivées sur le projet staging (anon : non, service_role : non ; reçues : legacy 0, publishable 1, secret 1, autre 0, dont désactivées 0). Réactiver les clés legacy du staging (Settings, API Keys) ou migrer les scripts staging vers les clés publishable et secret'],
    ['disabledlegacy', 'clés legacy anon ou service_role absentes ou désactivées sur le projet staging (anon : non, service_role : non ; reçues : legacy 2, publishable 0, secret 0, autre 0, dont désactivées 2). Réactiver les clés legacy du staging (Settings, API Keys) ou migrer les scripts staging vers les clés publishable et secret'],
  ])('ferme l’erreur %s par son libellé fixe, sans extrait, message ni pile', async (mode, libelle) => {
    if (mode === 'filesystem') {
      // EISDIR would otherwise expose this synthetic path in its exception.
      envFile = path.join(directory, canary);
      await mkdir(envFile);
    }
    const result = run(mode);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe(`STAGING_API_ENV_FAILED : ${libelle}`);
    expect(result.stdout + result.stderr).not.toContain(canary);
    expect(result.stderr).not.toMatch(/SyntaxError|TypeError|EISDIR|\bat\s|https?:/);
    if (mode !== 'filesystem') expect(readFileSync(envFile, { encoding: 'utf8', flag: 'a+' })).toBe('');
    expect(JSON.parse(await readFile(path.join(directory, 'fetch-receipt.json'), 'utf8'))).toEqual({
      called: true, stagingOnly: true, syntheticAuthorization: true,
    });
  });

  it.each([
    ['projet absent', { STAGING_SUPABASE_PROJECT_REF: undefined }, 'secret STAGING_SUPABASE_PROJECT_REF absent ou différent du staging Jolene'],
    ['projet production', { STAGING_SUPABASE_PROJECT_REF: 'flripxtsyegjshnhzjkz' }, 'secret STAGING_SUPABASE_PROJECT_REF absent ou différent du staging Jolene'],
    ['jeton absent', { STAGING_SUPABASE_ACCESS_TOKEN: undefined }, 'secret STAGING_SUPABASE_ACCESS_TOKEN absent'],
    ['GITHUB_ENV absent', { GITHUB_ENV: undefined }, 'fichier GITHUB_ENV absent'],
  ])('refuse avant tout appel réseau : %s', async (_cas, overrides, libelle) => {
    const result = run('normal', overrides);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe(`STAGING_API_ENV_FAILED : ${libelle}`);
    expect(result.stdout + result.stderr).not.toContain(canary);
    await expect(readFile(path.join(directory, 'fetch-receipt.json'), 'utf8')).rejects.toThrow();
  });

  it('refuse une clé à saut de ligne avant tout masquage, sans jamais l’imprimer', () => {
    const result = run('newline');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe('STAGING_API_ENV_FAILED : valeur de STAGING_SUPABASE_ANON_KEY invalide');
    expect(result.stdout + result.stderr).not.toContain(canary);
    expect(readFileSync(envFile, 'utf8')).toBe('STAGING_SUPABASE_URL=https://mejpriaetwgtcstbgfid.supabase.co\n');
  });

  it('conserve le protocole add-mask puis GITHUB_ENV sur le chemin nominal synthétique', async () => {
    const result = run('normal');
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    // add-mask must contain the value: GitHub consumes this workflow command.
    // This test does NOT claim that the raw command stream has no plaintext.
    expect(result.stdout.trim().split('\n')).toEqual([
      `::add-mask::${canary}-anon`,
      `::add-mask::${canary}-service`,
      'Accès staging résolus ; production exclue.',
    ]);
    expect(await readFile(envFile, 'utf8')).toBe([
      'STAGING_SUPABASE_URL=https://mejpriaetwgtcstbgfid.supabase.co',
      `STAGING_SUPABASE_ANON_KEY=${canary}-anon`,
      `STAGING_SUPABASE_SERVICE_ROLE_KEY=${canary}-service`,
      '',
    ].join('\n'));
    expect(result.stdout + result.stderr).not.toContain(`${canary}-access`);
  });
});
