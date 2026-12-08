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
    import { readFileSync, writeFileSync } from 'node:fs';
    const projet = 'https://api.supabase.com/v1/projects/mejpriaetwgtcstbgfid';
    const cles = projet + '/api-keys?reveal=true';
    const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
    globalThis.fetch = async (url, options) => {
      let calls = [];
      try { calls = JSON.parse(readFileSync(process.env.TEST_FETCH_RECEIPT, 'utf8')).calls; } catch {}
      calls.push({ url, syntheticAuthorization: options.headers.Authorization === 'Bearer ' + process.env.STAGING_SUPABASE_ACCESS_TOKEN });
      writeFileSync(process.env.TEST_FETCH_RECEIPT, JSON.stringify({ calls }));
      const mode = process.env.TEST_MODE, canary = process.env.TEST_CANARY;
      if (mode === 'network') throw new Error(canary);
      if (mode === 'malformed') return new Response(canary + '{', { status: 200 });
      if (mode === 'unauthorized') return new Response(canary, { status: 401 });
      if (mode === 'forbidden') return new Response(canary, { status: 403 });
      if (mode === 'unavailable') return new Response(canary, { status: 503 });
      if (url === projet) {
        if (mode === 'projectshape') return json([{ message: canary }]);
        const status = { paused: 'INACTIVE', pausing: 'PAUSING', unhealthy: 'ACTIVE_UNHEALTHY', strangestatus: canary }[mode] ?? 'ACTIVE_HEALTHY';
        return json({ id: 'mejpriaetwgtcstbgfid', status, name: canary });
      }
      if (url !== cles) return new Response(canary, { status: 418 });
      if (mode === 'keysmalformed') return new Response(canary + '{', { status: 200 });
      if (mode === 'shape') return json({ message: canary });
      const pub = { name: 'default', type: 'publishable', api_key: 'sb_publishable_' + canary + '-pub' };
      const sec = { name: 'default', type: 'secret', api_key: 'sb_secret_' + canary + '-sec' };
      const legacy = [
        { name: 'anon', type: 'legacy', api_key: canary + '-anon' },
        { name: 'service_role', type: 'legacy', api_key: canary + '-service' },
      ];
      if (mode === 'legacyonly') return json(legacy);
      if (mode === 'disabled') return json([{ ...pub, disabled: true }, { ...sec, disabled: true }, ...legacy]);
      if (mode === 'masked') return json([pub, { ...sec, api_key: 'sb_secret_abcd' + '\u00b7'.repeat(24) }]);
      if (mode === 'otherNames') return json([{ ...pub, name: canary }, { ...sec, name: 'ci' }]);
      if (mode === 'duplicate') return json([pub, sec, { ...sec, api_key: 'sb_secret_' + canary + '-autre' }]);
      if (mode === 'newline') return json([{ ...pub, api_key: 'sb_publishable_' + canary + '\\n-pub' }, sec]);
      return json([...legacy, pub, sec, { name: 'ci', type: 'secret', api_key: 'sb_secret_' + canary + '-ci' }]);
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

const PROJET = 'https://api.supabase.com/v1/projects/mejpriaetwgtcstbgfid';
const CLES = `${PROJET}/api-keys?reveal=true`;
const absentes = (publishable: string, secret: string, n: string) =>
  `clés publishable ou secret « default » absentes, désactivées ou illisibles sur le projet staging (publishable : ${publishable}, secret : ${secret} ; reçues : ${n}). Créer ou réactiver les clés « default » du staging (Settings, API Keys, Publishable and secret API keys)`;

describe('sorties publiques de la résolution des accès staging', () => {
  // Chaque échec publie un libellé fixe du script, jamais le message, l'extrait ou la pile d'une autre erreur.
  it.each([
    ['malformed', 'réponse illisible', [PROJET]],
    ['network', 'API de gestion Supabase injoignable (réseau ou délai de 30 s)', [PROJET]],
    ['filesystem', 'écriture de GITHUB_ENV impossible', [PROJET, CLES]],
    ['unauthorized', 'HTTP 401 : jeton STAGING_SUPABASE_ACCESS_TOKEN refusé (expiré ou révoqué), à renouveler dans Supabase (Account, Access Tokens)', [PROJET]],
    ['forbidden', 'HTTP 403 : jeton STAGING_SUPABASE_ACCESS_TOKEN sans droit sur le projet staging', [PROJET]],
    ['unavailable', 'HTTP 503', [PROJET]],
    ['projectshape', 'réponse inattendue (pas un projet)', [PROJET]],
    ['paused', 'projet staging en pause (statut INACTIVE) : le restaurer (Dashboard Supabase, projet staging, Restore project) puis relancer le job', [PROJET]],
    ['pausing', 'projet staging en pause (statut PAUSING) : le restaurer (Dashboard Supabase, projet staging, Restore project) puis relancer le job', [PROJET]],
    // Un statut hors liste fermée n'est jamais recopié : il pourrait porter n'importe quel texte.
    ['strangestatus', 'projet staging indisponible (statut inconnu, attendu ACTIVE_HEALTHY)', [PROJET]],
    ['keysmalformed', 'réponse illisible', [PROJET, CLES]],
    ['shape', 'réponse inattendue (pas une liste de clés)', [PROJET, CLES]],
    // Cas du 28/11/2026 : seules les clés legacy, désormais refusées.
    ['legacyonly', absentes('non', 'non', 'legacy 2, publishable 0, secret 0, autre 0, dont désactivées 0'), [PROJET, CLES]],
    ['disabled', absentes('non', 'non', 'legacy 2, publishable 1, secret 1, autre 0, dont désactivées 2'), [PROJET, CLES]],
    // Lecture sans reveal=true : la clé secret masquée n'est jamais transmise.
    ['masked', absentes('oui', 'non', 'legacy 0, publishable 1, secret 1, autre 0, dont désactivées 0'), [PROJET, CLES]],
    ['otherNames', absentes('non', 'non', 'legacy 0, publishable 1, secret 1, autre 0, dont désactivées 0'), [PROJET, CLES]],
    ['duplicate', absentes('oui', 'non', 'legacy 0, publishable 1, secret 2, autre 0, dont désactivées 0'), [PROJET, CLES]],
    ['newline', absentes('non', 'oui', 'legacy 0, publishable 1, secret 1, autre 0, dont désactivées 0'), [PROJET, CLES]],
  ])('ferme l’erreur %s par son libellé fixe, sans extrait, message ni pile', async (mode, libelle, appels) => {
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
    expect(JSON.parse(await readFile(path.join(directory, 'fetch-receipt.json'), 'utf8')).calls).toEqual(
      appels.map(url => ({ url, syntheticAuthorization: true })));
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

  it('retient les clés publishable et secret « default » révélées, masque avant GITHUB_ENV, ignore legacy et autres noms', async () => {
    const result = run('normal');
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    // add-mask must contain the value: GitHub consumes this workflow command.
    // This test does NOT claim that the raw command stream has no plaintext.
    expect(result.stdout.trim().split('\n')).toEqual([
      `::add-mask::sb_publishable_${canary}-pub`,
      `::add-mask::sb_secret_${canary}-sec`,
      'Accès staging résolus (clés publishable et secret) ; production exclue.',
    ]);
    // Les anciens noms ne sont plus écrits : un consommateur non migré échoue au lieu
    // d'envoyer une clé non JWT en Bearer.
    expect(await readFile(envFile, 'utf8')).toBe([
      'STAGING_SUPABASE_URL=https://mejpriaetwgtcstbgfid.supabase.co',
      `STAGING_SUPABASE_PUBLISHABLE_KEY=sb_publishable_${canary}-pub`,
      `STAGING_SUPABASE_SECRET_KEY=sb_secret_${canary}-sec`,
      '',
    ].join('\n'));
    expect(result.stdout + result.stderr).not.toContain(`${canary}-access`);
    expect(result.stdout + result.stderr).not.toContain(`${canary}-anon`);
    expect(result.stdout + result.stderr).not.toContain(`${canary}-ci`);
    expect(JSON.parse(await readFile(path.join(directory, 'fetch-receipt.json'), 'utf8')).calls).toEqual([
      { url: PROJET, syntheticAuthorization: true }, { url: CLES, syntheticAuthorization: true },
    ]);
  });

  it('poursuit sur ACTIVE_UNHEALTHY avec un avertissement à libellé fixe', async () => {
    const result = run('unhealthy');
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout.trim().split('\n')).toEqual([
      '::warning::Projet staging signalé ACTIVE_UNHEALTHY par Supabase : poursuite, un échec suivant peut en venir.',
      `::add-mask::sb_publishable_${canary}-pub`,
      `::add-mask::sb_secret_${canary}-sec`,
      'Accès staging résolus (clés publishable et secret) ; production exclue.',
    ]);
    expect(result.stdout.split('\n')[0]).not.toContain(canary);
  });
});
