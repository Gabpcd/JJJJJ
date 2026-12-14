// Clé secrète de la CI de production — lot D de docs/MIGRATION_CLES_API_SUPABASE.md.
//
// Sans réseau ni secret : l'API de gestion est remplacée par un transport fictif et les
// workflows sont lus comme du texte. Toutes les clés d'ici sont fictives ; le jeton JWT
// des témoins est assemblé à l'exécution, aucun n'est écrit dans ce fichier.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { MOTIF_CLE_PUBLISHABLE } from '../../scripts/ci/cles-api-supabase.mjs';
import {
  DELAIS_ENTRE_TENTATIVES_MS, DESTINATIONS, EchecResolution, resoudreCleSecrete,
} from '../../scripts/ci/resoudre-cle-secrete-supabase.mjs';

const RACINE = fileURLToPath(new URL('../../', import.meta.url));
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const SCRIPT = 'scripts/ci/resoudre-cle-secrete-supabase.mjs';
const COMMANDE_SORTIE = `node ${SCRIPT} --output cle_secrete`;
const COMMANDE_ENV = `node ${SCRIPT} --env SUPABASE_SERVICE_ROLE_KEY`;

const REF = 'abcdefghijklmnopqrst';
const JETON = 'jeton-de-gestion-fictif';
const PUB = 'sb_publishable_fictive-cle-publique-longue';
const SEC = 'sb_secret_fictive-cle-secrete-longue';
const AUTRE_SEC = `${SEC}-bis`;
const legacy = nom => ({ type: 'legacy', name: nom, api_key: `eyJ-jeton-legacy-fictif-${nom}` });
const LEGACY = [legacy('anon'), legacy('service_role')];
const publique = { type: 'publishable', name: 'default', api_key: PUB };
const secrete = (extra = {}) => ({ type: 'secret', name: 'default', api_key: SEC, ...extra });
const PROJET = [...LEGACY, publique, secrete(), { type: 'secret', name: 'service_role_key', api_key: AUTRE_SEC }];

const reponse = (status, corps) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => { if (corps instanceof Error) throw corps; return corps; },
});

/** Banc sans réseau : chaque appel consomme la réponse suivante (la dernière se répète). */
function banc({ reponses = [reponse(200, PROJET)], argv = ['--output', 'cle_secrete'], env = {}, ecrire } = {}) {
  const appels = [], attentes = [], journal = [], ecritures = [], ordre = [];
  let rang = 0;
  const lancer = () => resoudreCleSecrete({
    argv,
    env: { SUPABASE_PROJECT_REF: REF, SUPABASE_ACCESS_TOKEN: JETON, GITHUB_ENV: '/banc/env', GITHUB_OUTPUT: '/banc/output', ...env },
    fetcher: async (url, init) => {
      appels.push({ url, init });
      const suivante = reponses[Math.min(rang, reponses.length - 1)];
      rang += 1;
      if (suivante instanceof Error) throw suivante;
      return suivante;
    },
    attendre: async (ms) => { attentes.push(ms); },
    ecrire: ecrire ?? ((fichier, texte) => { ordre.push('ecriture'); ecritures.push({ fichier, texte }); }),
    journal: (ligne) => { ordre.push(ligne.startsWith('::add-mask::') ? 'masque' : 'journal'); journal.push(ligne); },
  });
  return { lancer, appels, attentes, journal, ecritures, ordre };
}

/** Le refus porte un libellé publiable et rien n'a été écrit ni masqué. */
async function refuse(b, motif) {
  let erreur;
  await b.lancer().then(() => { erreur = null; }, (e) => { erreur = e; });
  assert.ok(erreur instanceof EchecResolution, 'un refus est attendu');
  assert.match(erreur.libelle, motif);
  assert.equal(erreur.message, erreur.libelle);
  assert.deepEqual(b.ecritures, []);
  assert.ok(!b.ordre.includes('masque'), 'aucune clé masquée, donc aucune clé retenue');
  for (const interdit of [SEC, AUTRE_SEC, PUB, JETON, REF, 'eyJ-jeton-legacy-fictif']) {
    assert.ok(!erreur.libelle.includes(interdit), 'le libellé ne porte ni clé, ni jeton, ni référence');
    assert.ok(b.journal.every(ligne => !ligne.includes(interdit)), 'le journal non plus');
  }
  return erreur;
}

// ───────────── Résolution : règle de choix, masque, destination ─────────────

test('la clé secrète « default » est retenue, masquée avant d’être écrite, et remise à la destination demandée', async () => {
  const cas = [
    [['--output', 'cle_secrete'], { fichier: '/banc/output', texte: `cle_secrete=${SEC}\n` }],
    [['--env', 'SUPABASE_SERVICE_ROLE_KEY'], { fichier: '/banc/env', texte: `SUPABASE_SERVICE_ROLE_KEY=${SEC}\n` }],
  ];
  for (const [argv, attendue] of cas) {
    const b = banc({ argv });
    assert.deepEqual(await b.lancer(), { fichier: attendue.fichier === '/banc/env' ? 'GITHUB_ENV' : 'GITHUB_OUTPUT', nom: argv[1] });
    assert.deepEqual(b.ecritures, [attendue]);
    assert.ok(b.ordre.indexOf('masque') >= 0 && b.ordre.indexOf('masque') < b.ordre.indexOf('ecriture'), 'masquée avant tout autre usage');
    assert.deepEqual(b.journal.filter(ligne => ligne.includes(SEC)), [`::add-mask::${SEC}`]);
    for (const interdit of [AUTRE_SEC, PUB, JETON, REF, 'eyJ-jeton-legacy-fictif']) {
      assert.ok(b.journal.every(ligne => !ligne.includes(interdit)));
    }
    // Une seule lecture, avec le jeton de gestion en Bearer et sans suivre de redirection.
    assert.equal(b.appels.length, 1);
    assert.equal(b.appels[0].url, `https://api.supabase.com/v1/projects/${REF}/api-keys?reveal=true`);
    assert.deepEqual(b.appels[0].init.headers, { Authorization: `Bearer ${JETON}` });
    assert.equal(b.appels[0].init.redirect, 'error');
    assert.ok(b.appels[0].init.signal instanceof AbortSignal);
  }
});

test('une clé legacy listée à côté de la clé secrète n’est jamais préférée, quel que soit l’ordre', async () => {
  for (const liste of [PROJET, [...PROJET].reverse(), [secrete(), ...LEGACY]]) {
    const b = banc({ reponses: [reponse(200, liste)] });
    await b.lancer();
    assert.deepEqual(b.ecritures, [{ fichier: '/banc/output', texte: `cle_secrete=${SEC}\n` }]);
  }
});

test('refus explicite quand seules des clés legacy sont disponibles', async () => {
  for (const liste of [LEGACY, [...LEGACY, publique], [legacy('service_role')]]) {
    const b = banc({ reponses: [reponse(200, liste)] });
    const erreur = await refuse(b, /seules des clés legacy sont listées/);
    assert.match(erreur.libelle, new RegExp(`legacy ${liste.filter(k => k.type === 'legacy').length}\\b`));
    assert.match(erreur.libelle, /la CI ne retient plus de clé legacy/);
    assert.equal(b.appels.length, 1, 'une liste bien formée sans clé secrète n’est pas retentée');
  }
});

test('la clé secrète n’est retenue que nommée « default », active, unique et au format sb_secret_', async () => {
  const refusees = {
    'aucune clé': [],
    'secrète sous un autre nom seulement': [...LEGACY, publique, { type: 'secret', name: 'service_role_key', api_key: SEC }],
    'secrète « default » désactivée': [...LEGACY, secrete({ disabled: true })],
    'deux secrètes « default » actives': [secrete(), secrete({ api_key: AUTRE_SEC })],
    'valeur masquée (lecture sans reveal)': [secrete({ api_key: 'sb_secret_fict·················' })],
    'valeur absente': [secrete({ api_key: undefined })],
    'jeton legacy rangé sous le type secret': [secrete({ api_key: 'eyJ-jeton-legacy-fictif-service_role' })],
    'clé au bon format mais de type legacy': [{ type: 'legacy', name: 'default', api_key: SEC }],
    'clé publishable seule': [publique],
  };
  for (const [nom, liste] of Object.entries(refusees)) {
    const b = banc({ reponses: [reponse(200, liste)] });
    await refuse(b, /clé secrète|clés legacy/).catch((e) => { throw new Error(`${nom} : ${e.message}`); });
    assert.equal(b.appels.length, 1, nom);
  }
});

// ───────────── Indisponibilité passagère de l'API de gestion ─────────────

test('une indisponibilité passagère est retentée à intervalles espacés, sans rien publier de l’exception', async () => {
  const canari = 'CANARI-EXTRAIT-DE-REPONSE';
  const passageres = [
    new Error(canari), reponse(503, { message: canari }), reponse(502), reponse(500), reponse(429), reponse(408),
    reponse(425), reponse(200, new Error(canari)), { ok: false, status: undefined, json: async () => ({}) },
  ];
  for (const panne of passageres) {
    const b = banc({ reponses: [panne, panne, reponse(200, PROJET)] });
    await b.lancer();
    assert.equal(b.appels.length, 3);
    assert.deepEqual(b.attentes, DELAIS_ENTRE_TENTATIVES_MS.slice(0, 2));
    assert.deepEqual(b.ecritures, [{ fichier: '/banc/output', texte: `cle_secrete=${SEC}\n` }]);
    const avertissements = b.journal.filter(ligne => ligne.startsWith('::warning::'));
    assert.equal(avertissements.length, 2);
    assert.match(avertissements[0], /tentative 1\/4/);
    assert.ok(b.journal.every(ligne => !ligne.includes(canari)));
  }
});

test('après quatre tentatives sans succès, le refus est net et rien n’est écrit', async () => {
  assert.deepEqual([...DELAIS_ENTRE_TENTATIVES_MS], [5_000, 15_000, 30_000]);
  for (const panne of [new Error('ECONNRESET'), reponse(503)]) {
    const b = banc({ reponses: [panne] });
    await refuse(b, /4 tentatives sans succès/);
    assert.equal(b.appels.length, 4);
    assert.deepEqual(b.attentes, [...DELAIS_ENTRE_TENTATIVES_MS]);
  }
});

test('un refus durable arrête aussitôt, avec un libellé qui dit quoi corriger', async () => {
  const durables = [
    [reponse(401, { message: 'x' }), /HTTP 401 : jeton SUPABASE_ACCESS_TOKEN refusé/],
    [reponse(403), /HTTP 403 : jeton SUPABASE_ACCESS_TOKEN sans droit/],
    [reponse(404), /HTTP 404 : projet inconnu/],
    [reponse(400), /HTTP 400 de l’API de gestion/],
    [reponse(200, { message: 'pas une liste' }), /pas une liste de clés/],
    [reponse(200, null), /pas une liste de clés/],
  ];
  for (const [panne, motif] of durables) {
    const b = banc({ reponses: [panne] });
    await refuse(b, motif);
    assert.equal(b.appels.length, 1);
    assert.deepEqual(b.attentes, []);
  }
});

// ───────────── Entrées et sorties fermées ─────────────

test('destination hors liste fermée ou configuration absente : refus avant tout appel réseau', async () => {
  assert.deepEqual(Object.keys(DESTINATIONS), ['--env', '--output']);
  assert.deepEqual([...DESTINATIONS['--env'].noms], ['SUPABASE_SERVICE_ROLE_KEY']);
  assert.deepEqual([...DESTINATIONS['--output'].noms], ['cle_secrete']);
  const arguments_ = [
    [], ['--env'], ['--output'], ['--env', 'SUPABASE_URL'], ['--env', 'PATH'], ['--env', 'NODE_OPTIONS'],
    ['--env', 'cle_secrete'], ['--output', 'SUPABASE_SERVICE_ROLE_KEY'], ['--output', 'cle_secrete', 'en-trop'],
    ['--fichier', 'cle_secrete'], ['__proto__', 'cle_secrete'], ['toString', 'cle_secrete'], ['constructor', 'noms'],
  ];
  for (const argv of arguments_) {
    const b = banc({ argv });
    await refuse(b, /^usage : /);
    assert.equal(b.appels.length, 0);
  }
  const environnements = [
    [{ SUPABASE_PROJECT_REF: undefined }, /SUPABASE_PROJECT_REF absent ou mal formé/],
    [{ SUPABASE_PROJECT_REF: 'ABCDEFGHIJKLMNOPQRST' }, /SUPABASE_PROJECT_REF absent ou mal formé/],
    [{ SUPABASE_PROJECT_REF: 'abcdefghij/../klmnop' }, /SUPABASE_PROJECT_REF absent ou mal formé/],
    [{ SUPABASE_PROJECT_REF: `${REF}x` }, /SUPABASE_PROJECT_REF absent ou mal formé/],
    [{ SUPABASE_ACCESS_TOKEN: undefined }, /secret SUPABASE_ACCESS_TOKEN absent/],
    [{ SUPABASE_ACCESS_TOKEN: '   ' }, /secret SUPABASE_ACCESS_TOKEN absent/],
    [{ GITHUB_OUTPUT: undefined }, /fichier GITHUB_OUTPUT absent/],
    [{ GITHUB_OUTPUT: '' }, /fichier GITHUB_OUTPUT absent/],
  ];
  for (const [env, motif] of environnements) {
    const b = banc({ env });
    await refuse(b, motif);
    assert.equal(b.appels.length, 0);
  }
  const sansEnv = banc({ argv: ['--env', 'SUPABASE_SERVICE_ROLE_KEY'], env: { GITHUB_ENV: undefined } });
  await refuse(sansEnv, /fichier GITHUB_ENV absent/);
  assert.equal(sansEnv.appels.length, 0);
});

test('la référence du projet est acceptée avec un saut de ligne final, et l’écriture réelle ajoute une ligne au fichier du runner', async () => {
  const dossier = mkdtempSync(join(tmpdir(), 'jolene-cle-secrete-'));
  try {
    const sortie = join(dossier, 'output');
    writeFileSync(sortie, 'autre=1\n');
    const appels = [];
    await resoudreCleSecrete({
      argv: ['--output', 'cle_secrete'],
      env: { SUPABASE_PROJECT_REF: `${REF}\n`, SUPABASE_ACCESS_TOKEN: ` ${JETON}\n`, GITHUB_OUTPUT: sortie },
      fetcher: async (url, init) => { appels.push({ url, init }); return reponse(200, PROJET); },
      attendre: async () => {}, journal: () => {},
    });
    assert.equal(readFileSync(sortie, 'utf8'), `autre=1\ncle_secrete=${SEC}\n`);
    assert.equal(appels[0].url, `https://api.supabase.com/v1/projects/${REF}/api-keys?reveal=true`);
    assert.deepEqual(appels[0].init.headers, { Authorization: `Bearer ${JETON}` });
  } finally { rmSync(dossier, { recursive: true, force: true }); }
});

test('une écriture impossible échoue sans publier le message du système', async () => {
  const canari = 'CANARI-CHEMIN-DU-RUNNER';
  const journal = [];
  await assert.rejects(resoudreCleSecrete({
    argv: ['--output', 'cle_secrete'],
    env: { SUPABASE_PROJECT_REF: REF, SUPABASE_ACCESS_TOKEN: JETON, GITHUB_OUTPUT: '/banc/output' },
    fetcher: async () => reponse(200, PROJET), attendre: async () => {},
    ecrire: () => { throw new Error(canari); }, journal: ligne => journal.push(ligne),
  }), (erreur) => erreur instanceof EchecResolution && erreur.libelle === 'écriture de GITHUB_OUTPUT impossible');
  assert.ok(journal.every(ligne => !ligne.includes(canari)));
  assert.deepEqual(journal.filter(ligne => ligne.includes(SEC)), [`::add-mask::${SEC}`]);
});

test('lancé en ligne de commande sans configuration : code 1 et un seul libellé fixe, sans pile', () => {
  for (const args of [['--output', 'cle_secrete'], ['--env', 'PATH'], []]) {
    const r = spawnSync(process.execPath, [join(RACINE, SCRIPT), ...args], {
      encoding: 'utf8', timeout: 20_000, env: { PATH: process.env.PATH },
    });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^::error::CLE_SECRETE_SUPABASE_NON_RESOLUE : (usage : |SUPABASE_PROJECT_REF absent)/);
    assert.equal(r.stdout.trim().split('\n').length, 1);
    assert.equal(r.stderr, '');
  }
});

test('le script tourne sur un runner sans dépendances installées : modules de Node et voisin seulement', () => {
  for (const fichier of [SCRIPT, 'scripts/ci/cles-api-supabase.mjs']) {
    const imports = [...lire(fichier).matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]);
    assert.ok(imports.every(source => source.startsWith('node:') || source === './cles-api-supabase.mjs'), fichier);
    assert.doesNotMatch(lire(fichier), /\bimport\s*\(/, `${fichier} : pas d'import dynamique`);
  }
});

// ───────────── Gardes statiques des workflows ─────────────

function fichiersYaml(dossier) {
  return readdirSync(join(RACINE, dossier), { withFileTypes: true }).flatMap((entree) => {
    const chemin = `${dossier}/${entree.name}`;
    if (entree.isDirectory()) return fichiersYaml(chemin);
    return /\.ya?ml$/.test(entree.name) ? [chemin] : [];
  });
}
const WORKFLOWS = fichiersYaml('.github');

/** Lectures d'un secret GitHub qui porterait une clé d'API Supabase de service ou anon. */
function lecturesDeCleDansUnSecret(texte) {
  const lues = [...texte.matchAll(/\bsecrets\s*(?:\.\s*|\[\s*['"]\s*)([A-Za-z0-9_]+)/g)].map(m => m[1])
    .filter(nom => /SERVICE_ROLE|ANON_KEY|SUPABASE_SECRET_KEY|SB_SECRET_KEY/i.test(nom));
  if (/toJSON\s*\(\s*secrets\s*\)/i.test(texte)) lues.push('toJSON(secrets)');
  if (/^\s*secrets\s*:\s*inherit\s*$/m.test(texte)) lues.push('secrets: inherit');
  return lues;
}

/** Jetons JWT écrits en dur : le rôle porté par chacun, jamais sa valeur. */
function jetonsJwtEnDur(texte) {
  return [...texte.matchAll(/\beyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g)].map((m) => {
    try { return String(JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')).role ?? 'sans rôle'); } catch { return 'illisible'; }
  });
}

/** Choix d'une clé par son nom legacy (`service_role`, `anon`), en JavaScript comme en jq. */
const CHOIX_PAR_NOM_LEGACY = /name\s*={2,3}\s*\\?["'](?:service_role|anon)\\?["']/;

/** Trace du shell (`set -x` et voisins) : elle recopierait la clé dans le journal. */
const TRACE_SHELL = /\bset\s+-[A-Za-z]*x[A-Za-z]*\b|\bset\s+-o\s+xtrace\b|\b(?:ba|z)?sh\s+(?:-[A-Za-z]+\s+)*-[A-Za-z]*x[A-Za-z]*\b/;

const VARIABLES_DE_CLE = 'SUPABASE_SECRET_KEY|SUPABASE_SERVICE_ROLE_KEY';
const EN_TETE_DE_CLE = new RegExp(`-H "(?:apikey: |Authorization: Bearer )\\$(?:${VARIABLES_DE_CLE})"`, 'g');
const EXPANSION_DE_CLE = new RegExp(`\\$\\{?(?:${VARIABLES_DE_CLE})\\b`);
/** Lignes d'un script où la clé est développée ailleurs que dans un en-tête de `curl`. */
const usagesHorsEnTete = run => String(run ?? '').split('\n')
  .filter(ligne => EXPANSION_DE_CLE.test(ligne.replace(EN_TETE_DE_CLE, '')));

/** Lignes d'un workflow où la sortie de l'étape `cle` va ailleurs que dans la variable d'une étape. */
const TRANSMISSION = /^\s+SUPABASE_SECRET_KEY: \$\{\{ steps\.cle\.outputs\.cle_secrete \}\}$/;
const transmissionsHorsVariable = texte => texte.split('\n')
  .filter(ligne => /steps\s*\.\s*cle\s*\.\s*outputs|cle_secrete\s*\}\}/.test(ligne) && !TRANSMISSION.test(ligne));

/** Jeton JWT fictif assemblé à l'exécution (rien de tel n'est écrit dans le dépôt). */
const jwtFictif = (role) => {
  const partie = objet => Buffer.from(JSON.stringify(objet)).toString('base64url');
  return [partie({ alg: 'HS256', typ: 'JWT' }), partie({ iss: 'supabase', ref: REF, role }), 'signature-fictive-0123456789'].join('.');
};

test('les gardes reconnaissent des témoins fautifs et laissent passer des témoins légitimes', () => {
  // Secret GitHub portant une clé d'API.
  for (const fautif of [
    'SUPABASE_SERVICE_ROLE_KEY: ${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}',
    'FALLBACK_KEY: ${{secrets.SUPABASE_SERVICE_ROLE_KEY}}',
    "KEY: ${{ secrets['SUPABASE_SERVICE_ROLE_KEY'] }}",
    'KEY: ${{ secrets["SUPABASE_SERVICE_ROLE_KEY"] }}',
    'KEY: ${{ secrets . SUPABASE_SERVICE_ROLE_KEY }}',
    'KEY: ${{ secrets.STAGING_SUPABASE_SERVICE_ROLE_KEY }}',
    'KEY: ${{ secrets.SUPABASE_ANON_KEY }}',
    'KEY: ${{ secrets.SUPABASE_SECRET_KEY }}',
    'KEY: ${{ secrets.SB_SECRET_KEY || secrets.SUPABASE_ACCESS_TOKEN }}',
    'ALL: ${{ toJSON(secrets) }}',
    '    secrets: inherit',
  ]) assert.notDeepEqual(lecturesDeCleDansUnSecret(fautif), [], fautif);
  for (const legitime of [
    'SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}',
    'SUPABASE_SECRET_KEY: ${{ steps.cle.outputs.cle_secrete }}',
    `run: ${COMMANDE_ENV}`,
    '# SUPABASE_SERVICE_ROLE_KEY arrive par GITHUB_ENV : aucun secret GitHub ne la porte.',
    'VITE_SUPABASE_PUBLISHABLE_KEY: ${{ secrets.VITE_SUPABASE_PUBLISHABLE_KEY }}',
    'STRIPE_TEST_SECRET_KEY: ${{ secrets.STRIPE_TEST_SECRET_KEY }}',
    'SUPABASE_DB_PASSWORD: ${{ secrets.SUPABASE_DB_PASSWORD }}',
  ]) assert.deepEqual(lecturesDeCleDansUnSecret(legitime), [], legitime);

  // Jeton JWT en dur.
  assert.deepEqual(jetonsJwtEnDur(`E2E_ANON_KEY: '${jwtFictif('anon')}'`), ['anon']);
  assert.deepEqual(jetonsJwtEnDur(`-H "Authorization: Bearer ${jwtFictif('service_role')}"`), ['service_role']);
  assert.deepEqual(jetonsJwtEnDur(`${jwtFictif('anon')} ${jwtFictif(undefined)}`), ['anon', 'sans rôle']);
  for (const legitime of [
    `E2E_PUBLISHABLE_KEY: '${PUB}'`, 'SUPABASE_SERVICE_ROLE_KEY=eyJ...', 'préfixe (`sb_secret_`, `sb_publishable_` ou `eyJ`)',
    '-H "Authorization: Bearer $access_token"', 'eyJ-jeton-legacy-fictif-anon',
  ]) assert.deepEqual(jetonsJwtEnDur(legitime), [], legitime);

  // Choix par nom legacy.
  for (const fautif of [
    'a.find(x=>x.name==="service_role"&&x.api_key)', "keys.find((k) => k.name === 'service_role' && k.api_key)",
    "liste.find(k => k?.name === 'anon')", 'map(select(.name == "service_role"))', 'select(.name == \\"anon\\")',
  ]) assert.match(fautif, CHOIX_PAR_NOM_LEGACY);
  for (const legitime of [
    'select(.type == "secret" and .name == "default")', "k.type === type && k.name === 'default'",
    'choisirClesSupabase(rows).secret', "name === 'service_role_key'",
  ]) assert.doesNotMatch(legitime, CHOIX_PAR_NOM_LEGACY);

  // Trace du shell.
  for (const fautif of ['set -x', 'set -euxo pipefail', 'set -xe', 'set -o xtrace', 'bash -x deploy.sh', 'sh -e -x run.sh']) {
    assert.match(fautif, TRACE_SHELL, fautif);
  }
  for (const legitime of ['set -euo pipefail', 'set -e', 'set -uo pipefail', 'curl -sS -X POST "$URL"', 'tar -xzf archive.tgz', 'bash -c "$SCRIPT"']) {
    assert.doesNotMatch(legitime, TRACE_SHELL, legitime);
  }

  // Clé développée hors d'un en-tête de curl.
  for (const fautif of [
    'echo "$SUPABASE_SECRET_KEY"', 'echo "clé : ${SUPABASE_SECRET_KEY}" >> "$GITHUB_STEP_SUMMARY"',
    'printf %s "$SUPABASE_SERVICE_ROLE_KEY" > sonde/cle.txt', 'echo "KEY=$SUPABASE_SECRET_KEY" >> "$GITHUB_ENV"',
    'curl "$SUPABASE_URL/rest/v1/x?apikey=$SUPABASE_SECRET_KEY"', '-H "x-autre: $SUPABASE_SECRET_KEY"',
    '-H "apikey: $SUPABASE_SECRET_KEY" -d "$SUPABASE_SECRET_KEY"',
  ]) assert.equal(usagesHorsEnTete(fautif).length, 1, fautif);
  for (const legitime of [
    '-H "apikey: $SUPABASE_SECRET_KEY" \\', '-H "Authorization: Bearer $SUPABASE_SECRET_KEY" -H "apikey: $SUPABASE_SECRET_KEY" \\',
    '-H "apikey: $SUPABASE_SERVICE_ROLE_KEY" || true)', 'curl -sS "$SUPABASE_URL/rest/v1/rpc/x" \\', 'echo "$SUPABASE_URL"',
  ]) assert.deepEqual(usagesHorsEnTete(legitime), [], legitime);

  // Sortie de l'étape `cle` ailleurs que dans la variable d'une étape.
  for (const fautif of [
    '          run: echo "${{ steps.cle.outputs.cle_secrete }}"', '      cle: ${{ steps.cle.outputs.cle_secrete }}',
    '          AUTRE_NOM: ${{ steps.cle.outputs.cle_secrete }}', '          SUPABASE_SECRET_KEY: ${{ steps.cle.outputs.cle_secrete }} # commentaire',
    "          SUPABASE_SECRET_KEY: ${{ steps.cle.outputs['cle_secrete'] }}", '          X: ${{ toJSON(steps.cle.outputs) }}',
  ]) assert.equal(transmissionsHorsVariable(fautif).length, 1, fautif);
  assert.deepEqual(transmissionsHorsVariable([
    '          SUPABASE_SECRET_KEY: ${{ steps.cle.outputs.cle_secrete }}', `        run: ${COMMANDE_SORTIE}`,
    '          url: ${{ steps.staging-url.outputs.url }}',
  ].join('\n')), []);
});

test('aucun workflow ne lit une clé d’API Supabase dans un secret GitHub, ni n’écrit un jeton JWT en dur', () => {
  assert.ok(WORKFLOWS.length >= 10, 'les workflows du dépôt sont bien parcourus');
  for (const fichier of ['deploy-supabase.yml', 'playwright-e2e.yml', 'apns-probe.yml']) {
    assert.ok(WORKFLOWS.includes(`.github/workflows/${fichier}`), fichier);
  }
  for (const fichier of WORKFLOWS) {
    const texte = lire(fichier);
    assert.deepEqual(lecturesDeCleDansUnSecret(texte), [], `${fichier} lit une clé d'API dans un secret GitHub`);
    assert.deepEqual(jetonsJwtEnDur(texte), [], `${fichier} porte un jeton JWT en dur`);
    assert.doesNotMatch(texte, CHOIX_PAR_NOM_LEGACY, `${fichier} choisit une clé par son nom legacy`);
  }
});

const LOT_D = ['deploy-supabase.yml', 'playwright-e2e.yml', 'apns-probe.yml'].map((nom) => {
  const texte = lire(`.github/workflows/${nom}`);
  const yaml = parse(texte);
  const etapes = Object.entries(yaml.jobs).flatMap(([job, definition]) => (definition.steps ?? []).map((etape, rang) => ({ job, rang, etape })));
  return { nom, texte, yaml, etapes };
});
const workflow = nom => LOT_D.find(w => w.nom === nom);
const run = etape => String(etape.run ?? '');

test('dans les trois workflows, la clé résolue ne sert qu’en en-tête de curl, sans trace du shell ni autre sortie', () => {
  for (const { nom, texte, etapes } of LOT_D) {
    assert.deepEqual(transmissionsHorsVariable(texte), [], nom);
    assert.doesNotMatch(texte, /E2E_ANON_KEY|FALLBACK_KEY|\bSERVICE_KEY\b/, `${nom} : variables du repli legacy retirées`);
    for (const { job, etape } of etapes) {
      const ou = `${nom} / ${job} / ${etape.name ?? etape.uses ?? etape.run}`;
      assert.doesNotMatch(run(etape), TRACE_SHELL, ou);
      assert.deepEqual(usagesHorsEnTete(run(etape)), [], ou);
      const env = etape.env ?? {};
      if ('SUPABASE_SECRET_KEY' in env) assert.equal(env.SUPABASE_SECRET_KEY, '${{ steps.cle.outputs.cle_secrete }}', ou);
      assert.ok(!('SUPABASE_SERVICE_ROLE_KEY' in env), `${ou} : la clé des tests arrive par GITHUB_ENV, pas par une variable d'étape`);
      if (/\$\{?SUPABASE_SECRET_KEY\b/.test(run(etape))) assert.ok('SUPABASE_SECRET_KEY' in env, `${ou} : clé utilisée sans être demandée`);
    }
  }
});

test('forme des en-têtes par cible : apikey seul pour PostgREST et Auth, apikey et Bearer identiques pour les Edge Functions', () => {
  let rest = 0, edge = 0;
  for (const { nom, etapes } of LOT_D) {
    for (const { job, etape } of etapes) {
      const script = run(etape);
      const variables = [...new Set([...script.matchAll(new RegExp(`\\$(${VARIABLES_DE_CLE})\\b`, 'g'))].map(m => m[1]))];
      if (variables.length === 0) continue;
      const ou = `${nom} / ${job} / ${etape.name}`;
      assert.equal(variables.length, 1, ou);
      const [variable] = variables;
      const versRest = /\/(?:rest|auth)\/v1\//.test(script), versEdge = /\/functions\/v1\//.test(script);
      assert.ok(versRest !== versEdge, `${ou} : une seule famille de cibles par étape`);
      assert.ok(script.includes(`-H "apikey: $${variable}"`), `${ou} : la clé va dans apikey`);
      if (versRest) {
        rest += 1;
        assert.ok(!script.includes(`Bearer $${variable}`), `${ou} : jamais de clé secrète en Bearer vers PostgREST ou Auth`);
      } else {
        edge += 1;
        // Transition (docs/MIGRATION_CLES_API_SUPABASE.md, « Lot D tel que livré ») : à retirer ici
        // et dans le workflow le jour où les Edge Functions sont appelées en apikey seul.
        assert.ok(script.includes(`-H "Authorization: Bearer $${variable}"`), `${ou} : Bearer de transition`);
      }
    }
  }
  // deploy-supabase : contrôle avant migration, pause, sondes et activation ; Playwright : préflight.
  assert.equal(rest, 4);
  // deploy-supabase : santé Stripe ; apns-probe : sonde.
  assert.equal(edge, 2);
});

test('deploy-supabase : la clé est résolue et contrôlée avant toute migration, puis redemandée avant la pause des crons', () => {
  const { yaml } = workflow('deploy-supabase.yml');
  const attendu = { SUPABASE_ACCESS_TOKEN: '${{ secrets.SUPABASE_ACCESS_TOKEN }}', SUPABASE_PROJECT_REF: '${{ secrets.SUPABASE_PROJECT_REF }}' };
  for (const job of ['deploy-migrations', 'deploy-functions']) {
    const steps = yaml.jobs[job].steps;
    const cle = steps.findIndex(etape => etape.id === 'cle');
    assert.ok(cle > steps.findIndex(etape => String(etape.uses ?? '').startsWith('actions/checkout@')), `${job} : le script vient du dépôt`);
    assert.equal(steps.filter(etape => etape.id === 'cle').length, 1);
    assert.equal(steps[cle].run, COMMANDE_SORTIE);
    assert.deepEqual(steps[cle].env, attendu);
    for (const cleInterdite of ['if', 'continue-on-error', 'shell']) assert.equal(steps[cle][cleInterdite], undefined, `${job} : étape ${cleInterdite}`);
    const premiereUtilisation = steps.findIndex(etape => 'SUPABASE_SECRET_KEY' in (etape.env ?? {}));
    assert.ok(premiereUtilisation > cle, `${job} : résolue avant d'être utilisée`);
  }

  const migrations = yaml.jobs['deploy-migrations'].steps;
  const rang = nom => migrations.findIndex(etape => etape.name === nom);
  const cle = migrations.findIndex(etape => etape.id === 'cle');
  const controle = rang('Vérifier avant toute migration que la clé ouvre le rôle de service');
  const push = migrations.findIndex(etape => run(etape).includes('supabase db push'));
  assert.ok(cle >= 0 && cle < controle && controle < push, 'résolution, contrôle, puis seulement les migrations');
  assert.equal(migrations.filter(etape => run(etape).includes('supabase db push')).length, 1);
  for (const etape of migrations.slice(0, push)) {
    assert.equal(etape['continue-on-error'], undefined, 'aucun échec toléré avant les migrations');
    assert.equal(etape.if, undefined);
  }
  const script = run(migrations[controle]);
  assert.match(script, /^set -euo pipefail$/m);
  assert.ok(script.includes('"$SUPABASE_URL/rest/v1/rpc/fn_ops_etat_activation_crons_edge_critiques"'));
  assert.match(script, /exit 1/);
  assert.doesNotMatch(script, /fn_ops_(?:desactiver|activer|sonder|controler)/, 'le contrôle ne fait que lire');
  // La fonction appelée ne peut rien écrire : STABLE, réservée à service_role.
  const schema = lire('supabase/schema/public.sql');
  assert.match(schema, /FUNCTION "public"\."fn_ops_etat_activation_crons_edge_critiques"\(\) RETURNS "jsonb"\n\s+LANGUAGE "sql" STABLE/);
  assert.match(schema, /REVOKE ALL ON FUNCTION "public"\."fn_ops_etat_activation_crons_edge_critiques"\(\) FROM PUBLIC;\nGRANT ALL ON FUNCTION "public"\."fn_ops_etat_activation_crons_edge_critiques"\(\) TO "service_role";/);

  const fonctions = yaml.jobs['deploy-functions'].steps;
  assert.equal(yaml.jobs['deploy-functions'].needs, 'deploy-migrations');
  const pause = fonctions.findIndex(etape => etape.name === 'Désactiver les crons critiques avant le déploiement Edge');
  assert.ok(fonctions.findIndex(etape => etape.id === 'cle') < pause && pause >= 0, 'clé redemandée avant la pause des crons');
  assert.deepEqual(fonctions.filter(etape => 'SUPABASE_SECRET_KEY' in (etape.env ?? {})).map(etape => etape.name), [
    'Désactiver les crons critiques avant le déploiement Edge',
    'Vérifier la configuration Stripe production',
    'Sonder puis activer les crons Edge critiques',
  ]);
});

test('playwright-e2e : clé secrète résolue avant les tests, clé publishable à la place du jeton anon', () => {
  const { yaml } = workflow('playwright-e2e.yml');
  assert.match(yaml.env.SUPABASE_PROJECT_REF, /^[a-z]{20}$/);
  assert.match(yaml.env.E2E_PUBLISHABLE_KEY, MOTIF_CLE_PUBLISHABLE);
  // Une seule valeur publique, déjà celle de l'application : pas de seconde source à tenir.
  for (const fichier of ['src/integrations/supabase/client.ts', 'src/integrations/supabase/public-client.ts']) {
    const replis = [...lire(fichier).matchAll(/["'](sb_publishable_[A-Za-z0-9_-]+)["']/g)].map(m => m[1]);
    assert.deepEqual(replis, [yaml.env.E2E_PUBLISHABLE_KEY], fichier);
  }
  let variablesAnon = 0;
  for (const job of ['e2e-pr', 'e2e-main']) {
    const steps = yaml.jobs[job].steps;
    const cle = steps.findIndex(etape => etape.run === COMMANDE_ENV);
    assert.ok(cle >= 0, `${job} : étape de résolution`);
    assert.deepEqual(steps[cle].env, { SUPABASE_ACCESS_TOKEN: '${{ secrets.SUPABASE_ACCESS_TOKEN }}' });
    for (const cleInterdite of ['if', 'continue-on-error', 'shell']) assert.equal(steps[cle][cleInterdite], undefined);
    const premierTest = steps.findIndex(etape => /run-playwright-public\.mjs|playwright test/.test(run(etape)));
    assert.ok(premierTest > cle, `${job} : résolue avant le premier test`);
    for (const etape of steps) {
      if (!('SUPABASE_ANON_KEY' in (etape.env ?? {}))) continue;
      variablesAnon += 1;
      assert.equal(etape.env.SUPABASE_ANON_KEY, '${{ env.E2E_PUBLISHABLE_KEY }}');
      assert.equal(etape.env.SUPABASE_PUBLISHABLE_KEY, '${{ env.E2E_PUBLISHABLE_KEY }}');
    }
  }
  assert.equal(variablesAnon, 7);
  // Le préflight de la PR exerce, avant le merge, la forme que deploy-supabase n'exercera qu'après.
  const preflight = yaml.jobs['e2e-pr'].steps.find(etape => String(etape.name ?? '').startsWith('Préflight credentials'));
  assert.ok(run(preflight).includes('"$E2E_SUPABASE_URL/auth/v1/admin/users?per_page=1"'));
  assert.ok(run(preflight).includes('"$E2E_SUPABASE_URL/rest/v1/rpc/fn_ops_etat_activation_crons_edge_critiques"'));
});

test('apns-probe : le dépôt est extrait avant la résolution, et la clé ne va qu’à l’étape de sonde', () => {
  const { yaml } = workflow('apns-probe.yml');
  assert.match(yaml.env.SUPABASE_PROJECT_REF, /^[a-z]{20}$/);
  const steps = yaml.jobs.sonde.steps;
  const cle = steps.findIndex(etape => etape.id === 'cle');
  assert.ok(String(steps[0].uses).startsWith('actions/checkout@') && cle === 1);
  assert.equal(steps[0].with['persist-credentials'], false);
  assert.equal(steps[cle].run, COMMANDE_SORTIE);
  assert.deepEqual(steps[cle].env, { SUPABASE_ACCESS_TOKEN: '${{ secrets.SUPABASE_ACCESS_TOKEN }}' });
  assert.deepEqual(steps.filter(etape => 'SUPABASE_SECRET_KEY' in (etape.env ?? {})).map(etape => etape.name), ['Sonder APNs']);
});

test('les scripts de maintenance lancés par playwright-e2e choisissent la clé par la règle commune', () => {
  for (const fichier of ['scripts/ci/rotate-playwright-fixtures.mjs', 'scripts/ci/confine-temporary-playwright-fixtures.mjs', SCRIPT]) {
    const source = lire(fichier);
    assert.match(source, /import \{[^}]*\bchoisirClesSupabase\b[^}]*\} from '\.\/cles-api-supabase\.mjs';/, fichier);
    assert.match(source, /choisirClesSupabase\([^)]*\)+\.secret\b|\{ secret \} = choisirClesSupabase\(/, fichier);
    assert.doesNotMatch(source, CHOIX_PAR_NOM_LEGACY, fichier);
    assert.doesNotMatch(source, /\.type\s*===?\s*['"](?:secret|legacy)['"]/, `${fichier} : pas de règle de choix locale`);
  }
});
