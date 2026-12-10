import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CIBLES, VARIABLES, classerVariablesEdge, inventaireCles, main, rapportMarkdown, sonder,
} from '../../scripts/ci/sonde-cles-runtime-edge.mjs';

// Valeurs fictives : aucune vraie clé n'entre dans le dépôt (public).
const PUB = 'sb_publishable_fictive-cle-publique-longue';
const SEC = 'sb_secret_fictive-cle-secrete-longue';
const SEC_CRON = 'sb_secret_fictive-cle-secrete-crons';
const ANON = 'eyJ-fictif.anon.signature-de-test';
const SERVICE = 'eyJ-fictif.service.signature-de-test';
const sha = valeur => createHash('sha256').update(valeur).digest('hex');
const cles = [
  { type: 'legacy', name: 'anon', api_key: ANON },
  { type: 'legacy', name: 'service_role', api_key: SERVICE },
  { type: 'publishable', name: 'default', api_key: PUB },
  { type: 'secret', name: 'default', api_key: SEC },
  { type: 'secret', name: 'crons', api_key: SEC_CRON, disabled: true },
];
const secret = (name, valeur) => ({ name, value: sha(valeur) });
const categorie = (classement, variable) => classement.find(ligne => ligne.variable === variable).categorie;

test('une variable legacy qui porte le JWT legacy est classée legacy', () => {
  const classement = classerVariablesEdge({
    cles, secrets: [secret('SUPABASE_SERVICE_ROLE_KEY', SERVICE), secret('SUPABASE_ANON_KEY', ANON)],
  });
  assert.equal(categorie(classement, 'SUPABASE_SERVICE_ROLE_KEY'), 'clé legacy « service_role »');
  assert.equal(categorie(classement, 'SUPABASE_ANON_KEY'), 'clé legacy « anon »');
  assert.equal(categorie(classement, 'SUPABASE_SECRET_KEYS'), 'absente');
  assert.deepEqual(classement.map(ligne => ligne.variable), [...VARIABLES]);
});

test('une variable legacy qui porte déjà la nouvelle clé est classée secret ou publishable', () => {
  const classement = classerVariablesEdge({
    cles, secrets: [secret('SUPABASE_SERVICE_ROLE_KEY', SEC), secret('SUPABASE_ANON_KEY', PUB), secret('SB_SECRET_KEY', SEC_CRON)],
  });
  assert.equal(categorie(classement, 'SUPABASE_SERVICE_ROLE_KEY'), 'clé secret « default »');
  assert.equal(categorie(classement, 'SUPABASE_ANON_KEY'), 'clé publishable « default »');
  assert.equal(categorie(classement, 'SB_SECRET_KEY'), 'clé secret « crons », désactivée');
});

test('les dictionnaires sont reconnus dans les ordres et espacements courants, noms seuls publiés', () => {
  const formes = [
    JSON.stringify({ default: SEC }),
    JSON.stringify({ default: SEC, crons: SEC_CRON }),
    JSON.stringify({ crons: SEC_CRON, default: SEC }),
    JSON.stringify({ default: SEC }, null, 2),
    `{"default": "${SEC}"}`,
  ];
  for (const forme of formes) {
    const classement = classerVariablesEdge({ cles, secrets: [secret('SUPABASE_SECRET_KEYS', forme)] });
    assert.match(categorie(classement, 'SUPABASE_SECRET_KEYS'), /^dictionnaire des clés secret \(noms : (default|crons)(, (default|crons))?\)$/);
  }
  const publishable = classerVariablesEdge({ cles, secrets: [secret('SUPABASE_PUBLISHABLE_KEYS', JSON.stringify({ default: PUB }))] });
  assert.equal(categorie(publishable, 'SUPABASE_PUBLISHABLE_KEYS'), 'dictionnaire des clés publishable (noms : default)');
  const inconnu = classerVariablesEdge({ cles, secrets: [secret('SUPABASE_SECRET_KEYS', '{"default":"autre"}')] });
  assert.equal(categorie(inconnu, 'SUPABASE_SECRET_KEYS'), 'présente, dictionnaire secret non identifié par empreinte');
});

test('valeur inconnue, empreinte absente, doublon et levier de retour ont chacun leur catégorie fixe', () => {
  const classement = classerVariablesEdge({
    cles,
    secrets: [
      secret('SUPABASE_SERVICE_ROLE_KEY', 'eyJ-ancien-jeton-qui-n-est-plus-liste'),
      { name: 'SUPABASE_ANON_KEY', value: PUB },
      secret('CRON_SECRET', 'a'), secret('CRON_SECRET', 'b'),
      secret('JOLENE_CLES_LEGACY', '1'),
      null, 'texte', { name: 42 },
    ],
  });
  assert.equal(categorie(classement, 'SUPABASE_SERVICE_ROLE_KEY'), 'présente, aucune clé lisible du projet ne correspond');
  assert.equal(categorie(classement, 'SUPABASE_ANON_KEY'), 'présente, empreinte non fournie par l’API de gestion');
  assert.equal(categorie(classement, 'CRON_SECRET'), 'présente plusieurs fois (liste incohérente)');
  assert.equal(categorie(classement, 'JOLENE_CLES_LEGACY'), 'levier de retour posé (valeur 1)');
  const autre = classerVariablesEdge({ cles, secrets: [secret('JOLENE_CLES_LEGACY', '0')] });
  assert.equal(categorie(autre, 'JOLENE_CLES_LEGACY'), 'présente, autre valeur que 1');
});

test('une clé masquée (lecture sans reveal) ou un nom hors format ne sont jamais publiés', () => {
  const masquees = [
    { type: 'secret', name: 'default', api_key: 'sb_secret_abcd··········' },
    { type: 'secret', name: 'nom avec espaces <script>', api_key: SEC },
    { type: 'inconnu', name: 'x', api_key: SEC_CRON },
    null,
  ];
  const classement = classerVariablesEdge({ cles: masquees, secrets: [secret('SUPABASE_SERVICE_ROLE_KEY', SEC)] });
  assert.equal(categorie(classement, 'SUPABASE_SERVICE_ROLE_KEY'), 'clé secret « nom non publiable »');
  assert.deepEqual(inventaireCles(masquees), [
    { type: 'autre', nom: 'x', desactivee: false, lisible: false },
    { type: 'secret', nom: 'default', desactivee: false, lisible: false },
    { type: 'secret', nom: 'nom non publiable', desactivee: false, lisible: true },
  ]);
  assert.deepEqual(inventaireCles('pas une liste'), []);
});

test('deux clés de même valeur ne sont pas départagées', () => {
  const doubles = [{ type: 'secret', name: 'a', api_key: SEC }, { type: 'secret', name: 'b', api_key: SEC }];
  const classement = classerVariablesEdge({ cles: doubles, secrets: [secret('SUPABASE_SERVICE_ROLE_KEY', SEC)] });
  assert.equal(categorie(classement, 'SUPABASE_SERVICE_ROLE_KEY'), 'clé secret (plusieurs clés de même valeur)');
});

const reponses = (corpsCles, corpsSecrets) => async (url, init) => {
  assert.equal(init.method, 'GET');
  assert.match(String(url), /^https:\/\/api\.supabase\.com\/v1\/projects\/(mejpriaetwgtcstbgfid|flripxtsyegjshnhzjkz)\/(api-keys\?reveal=true|secrets)$/);
  return new Response(JSON.stringify(String(url).endsWith('/secrets') ? corpsSecrets : corpsCles), { status: 200 });
};
const envStaging = { SONDE_CIBLE: 'staging', STAGING_SUPABASE_PROJECT_REF: CIBLES.staging.ref, STAGING_SUPABASE_ACCESS_TOKEN: 'sbp_jeton-fictif' };

test('la sortie complète ne contient ni clé, ni empreinte, ni jeton', async () => {
  const lignes = [];
  const secrets = [secret('SUPABASE_SERVICE_ROLE_KEY', SEC), secret('SUPABASE_ANON_KEY', PUB),
    secret('SUPABASE_SECRET_KEYS', JSON.stringify({ default: SEC })), secret('AUTRE_SECRET', 'valeur-quelconque')];
  const resultat = await main({ env: envStaging, fetcher: reponses(cles, secrets), ecrire: ligne => lignes.push(ligne) });
  const sortie = `${lignes.join('\n')}\n${rapportMarkdown(resultat.cible, resultat.classement, resultat.inventaire)}`;
  assert.match(sortie, /SONDE_CLES staging SUPABASE_SERVICE_ROLE_KEY : clé secret « default »/);
  assert.match(sortie, /SONDE_CLES staging SUPABASE_SECRET_KEYS : dictionnaire des clés secret \(noms : default\)/);
  assert.doesNotMatch(sortie, /sb_secret_|sb_publishable_|eyJ|sbp_|[a-f0-9]{32}|AUTRE_SECRET/);
  assert.equal(resultat.cible, 'staging');
});

test('cible, référence ou jeton invalides : refus avant tout appel', async () => {
  const interdit = async () => { throw new Error('aucun appel réseau attendu'); };
  const cas = [
    [{ ...envStaging, SONDE_CIBLE: 'preprod' }, 'SONDE_CIBLE doit valoir staging ou production'],
    [{ ...envStaging, SONDE_CIBLE: '__proto__' }, 'SONDE_CIBLE doit valoir staging ou production'],
    [{ ...envStaging, STAGING_SUPABASE_PROJECT_REF: CIBLES.production.ref }, 'secret STAGING_SUPABASE_PROJECT_REF absent ou différent du projet staging attendu'],
    [{ ...envStaging, STAGING_SUPABASE_ACCESS_TOKEN: ' ' }, 'secret STAGING_SUPABASE_ACCESS_TOKEN absent'],
    [{ SONDE_CIBLE: 'production', SUPABASE_PROJECT_REF: CIBLES.staging.ref, SUPABASE_ACCESS_TOKEN: 'sbp_x' }, 'secret SUPABASE_PROJECT_REF absent ou différent du projet production attendu'],
  ];
  for (const [env, libelle] of cas) {
    await assert.rejects(sonder({ env, fetcher: interdit }), error => error.libelle === libelle);
  }
});

test('échecs de l’API : libellés fixes, sans extrait de réponse', async () => {
  const corpsSensible = `{"message":"${SEC}"}`;
  const cas = [
    [async () => new Response(corpsSensible, { status: 401 }), 'clés du projet : HTTP 401'],
    [async () => { throw new Error(SEC); }, 'clés du projet : API de gestion injoignable (réseau ou délai de 30 s)'],
    [async () => new Response('pas du json'), 'clés du projet : réponse illisible'],
    [async () => new Response(corpsSensible), 'clés du projet : réponse inattendue (pas une liste)'],
    [async url => (String(url).endsWith('/secrets') ? new Response(corpsSensible, { status: 500 }) : new Response('[]')), 'secrets Edge : HTTP 500'],
  ];
  for (const [fetcher, libelle] of cas) {
    await assert.rejects(sonder({ env: envStaging, fetcher }), error => error.libelle === libelle && !error.message.includes('fictive'));
  }
});

test('le workflow est en lecture seule : deux GET, staging avant production, aucun déploiement', () => {
  const script = readFileSync(new URL('../../scripts/ci/sonde-cles-runtime-edge.mjs', import.meta.url), 'utf8');
  assert.deepEqual([...script.matchAll(/method:\s*'([A-Z]+)'/g)].map(m => m[1]), ['GET']);
  assert.doesNotMatch(script, /functions\/v1|supabase\.co(?!m)|POST|DELETE|PATCH|PUT/);
  const workflow = readFileSync(new URL('../../.github/workflows/sonde-cles-edge.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(workflow, /supabase functions|supabase db|psql|setup-cli|curl/);
  assert.match(workflow, /permissions:\n {2}contents: read\n/);
  // Exécution manuelle seulement : elle lit les clés du projet avec le jeton de gestion.
  assert.match(workflow, /\non:\n {2}workflow_dispatch:\n\npermissions:/);
  assert.doesNotMatch(workflow, /pull_request|\bpush:|schedule:|workflow_run/);
  assert.ok(workflow.indexOf('SONDE_CIBLE: staging') > 0 && workflow.indexOf('SONDE_CIBLE: staging') < workflow.indexOf('SONDE_CIBLE: production'));
  assert.equal([...workflow.matchAll(/secrets\.([A-Z_]+)/g)].map(m => m[1]).sort().join(','),
    'STAGING_SUPABASE_ACCESS_TOKEN,STAGING_SUPABASE_PROJECT_REF,SUPABASE_ACCESS_TOKEN,SUPABASE_PROJECT_REF');
});
