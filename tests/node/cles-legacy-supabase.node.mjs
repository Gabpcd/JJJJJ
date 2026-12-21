// Clés d'API legacy — lot F de docs/MIGRATION_CLES_API_SUPABASE.md.
//
// Sans réseau ni secret : l'API de gestion est remplacée par un transport fictif et le
// workflow est lu comme du texte. Le jeton et la référence d'ici sont fictifs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  ACTIONS, BRANCHE_ADMISE, DELAIS_ENTRE_TENTATIVES_MS, EchecClesLegacy, PHRASES, gererClesLegacy,
} from '../../scripts/ci/cles-legacy-supabase.mjs';

const RACINE = fileURLToPath(new URL('../../', import.meta.url));
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const SCRIPT = 'scripts/ci/cles-legacy-supabase.mjs';
const WORKFLOW = '.github/workflows/cles-legacy-supabase.yml';

const REF = 'abcdefghijklmnopqrst';
const JETON = 'jeton-de-gestion-fictif';
const URL_ETAT = `https://api.supabase.com/v1/projects/${REF}/api-keys/legacy`;

const reponse = (status, corps) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => { if (corps instanceof Error) throw corps; return corps; },
});

/**
 * Banc : un projet fictif dont l'état des clés legacy suit les changements acceptés.
 * `scenario` peut remplacer la réponse d'un appel par son rang (1 = premier appel).
 */
function banc({ actives = true, env = {}, scenario = {}, applique = true } = {}) {
  const etat = { actives };
  const appels = [];
  const journal = [];
  const attentes = [];
  const ecrits = [];
  const fetcher = async (url, options) => {
    appels.push({ url, methode: options.method, autorisation: options.headers.Authorization, redirect: options.redirect });
    const prevu = scenario[appels.length];
    if (prevu instanceof Error) throw prevu;
    if (prevu) return prevu;
    if (options.method === 'PUT') {
      if (applique) etat.actives = new URL(url).searchParams.get('enabled') === 'true';
      return reponse(200, { enabled: etat.actives });
    }
    return reponse(200, { enabled: etat.actives });
  };
  return {
    etat, appels, journal, attentes, ecrits,
    lancer: () => gererClesLegacy({
      env: { SUPABASE_PROJECT_REF: REF, SUPABASE_ACCESS_TOKEN: JETON, GITHUB_REF: BRANCHE_ADMISE, ...env },
      fetcher,
      attendre: async (ms) => { attentes.push(ms); },
      ecrire: (fichier, texte) => { ecrits.push({ fichier, texte }); },
      journal: ligne => journal.push(ligne),
    }),
  };
}

async function refuse(b, motif) {
  const erreur = await b.lancer().then(() => null, e => e);
  assert.ok(erreur instanceof EchecClesLegacy, 'refus attendu');
  assert.match(erreur.libelle, motif);
  return erreur;
}

/** Rien de ce qui sort ne porte le jeton ni la référence du projet. */
function rienDeSensible(b) {
  for (const texte of [...b.journal, ...b.ecrits.map(e => e.texte)]) {
    assert.ok(!texte.includes(JETON), 'le jeton n’est jamais écrit');
    assert.ok(!texte.includes(REF), 'la référence du projet n’est jamais écrite');
  }
}

test('etat : une seule lecture, aucun changement, et c’est l’action par défaut', async () => {
  for (const env of [{ ACTION: 'etat' }, {}, { ACTION: '  ' }]) {
    const b = banc({ env });
    assert.deepEqual(await b.lancer(), { action: 'etat', avant: true, apres: true, change: false });
    assert.deepEqual(b.appels, [{ url: URL_ETAT, methode: 'GET', autorisation: `Bearer ${JETON}`, redirect: 'error' }]);
    assert.deepEqual(b.journal, ['::notice::Clés legacy avant : actives.']);
    rienDeSensible(b);
  }
  const eteintes = banc({ actives: false });
  assert.deepEqual(await eteintes.lancer(), { action: 'etat', avant: false, apres: false, change: false });
  assert.deepEqual(eteintes.journal, ['::notice::Clés legacy avant : désactivées.']);
});

test('etat ne demande ni phrase ni branche : la lecture est admise partout', async () => {
  const b = banc({ env: { ACTION: 'etat', GITHUB_REF: 'refs/heads/autre', CONFIRMATION: '' } });
  assert.equal((await b.lancer()).change, false);
  assert.equal(b.appels.length, 1);
});

test('desactiver : lecture, changement, relecture, dans cet ordre', async () => {
  const b = banc({ env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver } });
  assert.deepEqual(await b.lancer(), { action: 'desactiver', avant: true, apres: false, change: true });
  assert.deepEqual(b.appels.map(a => `${a.methode} ${a.url}`), [
    `GET ${URL_ETAT}`, `PUT ${URL_ETAT}?enabled=false`, `GET ${URL_ETAT}`,
  ]);
  assert.equal(b.etat.actives, false);
  assert.deepEqual(b.journal, ['::notice::Clés legacy avant : actives.', '::notice::Clés legacy après : désactivées.']);
  rienDeSensible(b);
});

test('reactiver : le retour arrière suit le même chemin, dans l’autre sens', async () => {
  const b = banc({ actives: false, env: { ACTION: 'reactiver', CONFIRMATION: PHRASES.reactiver } });
  assert.deepEqual(await b.lancer(), { action: 'reactiver', avant: false, apres: true, change: true });
  assert.deepEqual(b.appels.map(a => `${a.methode} ${a.url}`), [
    `GET ${URL_ETAT}`, `PUT ${URL_ETAT}?enabled=true`, `GET ${URL_ETAT}`,
  ]);
  assert.equal(b.etat.actives, true);
});

test('état déjà atteint : aucun changement n’est envoyé', async () => {
  const deja = banc({ actives: false, env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver } });
  assert.deepEqual(await deja.lancer(), { action: 'desactiver', avant: false, apres: false, change: false });
  assert.deepEqual(deja.appels.map(a => a.methode), ['GET']);
  assert.match(deja.journal.at(-1), /Rien à faire : les clés legacy sont déjà désactivées/);

  const actives = banc({ actives: true, env: { ACTION: 'reactiver', CONFIRMATION: PHRASES.reactiver } });
  assert.equal((await actives.lancer()).change, false);
  assert.deepEqual(actives.appels.map(a => a.methode), ['GET']);
});

test('sans la phrase exacte de l’action, rien n’est appelé', async () => {
  for (const [action, saisie] of [
    ['desactiver', ''], ['desactiver', 'oui'], ['desactiver', PHRASES.reactiver], ['desactiver', PHRASES.desactiver.toLowerCase()],
    ['reactiver', ''], ['reactiver', PHRASES.desactiver],
  ]) {
    const b = banc({ env: { ACTION: action, CONFIRMATION: saisie } });
    const erreur = await refuse(b, /confirmation absente ou différente/);
    assert.ok(erreur.libelle.includes(PHRASES[action]), 'le refus dit quoi recopier');
    assert.equal(b.appels.length, 0, `${action} / « ${saisie} » : aucun appel réseau`);
  }
  // Une phrase entourée d'espaces est admise : la saisie d'un formulaire en ajoute parfois.
  const b = banc({ env: { ACTION: 'desactiver', CONFIRMATION: ` ${PHRASES.desactiver}\n` } });
  assert.equal((await b.lancer()).change, true);
});

test('un changement d’état ne part que de la branche main', async () => {
  for (const ref of ['refs/heads/autre', 'refs/heads/main-bis', 'refs/tags/main', 'refs/pull/1/merge', '', undefined]) {
    const b = banc({ env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver, GITHUB_REF: ref } });
    await refuse(b, /ne se lance que depuis la branche main/);
    assert.equal(b.appels.length, 0, `${ref} : aucun appel réseau`);
  }
});

test('action inconnue ou configuration absente : refus avant tout appel réseau', async () => {
  for (const [env, motif] of [
    [{ ACTION: 'supprimer' }, /^ACTION inconnue/],
    [{ ACTION: 'DESACTIVER', CONFIRMATION: PHRASES.desactiver }, /^ACTION inconnue/],
    [{ SUPABASE_PROJECT_REF: '' }, /^SUPABASE_PROJECT_REF absent$/],
    [{ SUPABASE_PROJECT_REF: 'ABC' }, /^SUPABASE_PROJECT_REF inattendu/],
    [{ SUPABASE_PROJECT_REF: `${REF}/../autre` }, /^SUPABASE_PROJECT_REF inattendu/],
    [{ SUPABASE_ACCESS_TOKEN: '' }, /^SUPABASE_ACCESS_TOKEN absent$/],
  ]) {
    const b = banc({ env });
    await refuse(b, motif);
    assert.equal(b.appels.length, 0);
  }
  assert.deepEqual([...ACTIONS], ['etat', 'desactiver', 'reactiver']);
});

test('un changement accepté mais non constaté à la relecture est un échec, pas un succès', async () => {
  const b = banc({ applique: false, env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver } });
  await refuse(b, /état relu différent de l’état demandé : les clés legacy sont actives/);
  assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'PUT', 'GET']);
});

test('le corps de la réponse au changement n’est pas lu : seule la relecture fait foi', async () => {
  const b = banc({
    env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver },
    scenario: { 2: reponse(200, new Error('corps vide')) },
  });
  // Le transport fictif n'applique pas le changement quand la réponse est scénarisée.
  await refuse(b, /état relu différent/);
  assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'PUT', 'GET'], 'un seul envoi du changement, pas de reprise sur un corps illisible');
  assert.deepEqual(b.attentes, []);
});

test('une indisponibilité passagère est retentée à intervalles espacés, sans rien publier de l’exception', async () => {
  const b = banc({
    env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver },
    scenario: { 1: new Error(`panne ${JETON}`), 2: reponse(503), 4: reponse(429) },
  });
  assert.deepEqual(await b.lancer(), { action: 'desactiver', avant: true, apres: false, change: true });
  assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'GET', 'GET', 'PUT', 'PUT', 'GET']);
  assert.deepEqual(b.attentes, [DELAIS_ENTRE_TENTATIVES_MS[0], DELAIS_ENTRE_TENTATIVES_MS[1], DELAIS_ENTRE_TENTATIVES_MS[0]]);
  const avertissements = b.journal.filter(l => l.startsWith('::warning::'));
  assert.equal(avertissements.length, 3);
  assert.match(avertissements[0], /tentative 1\/4 : API de gestion Supabase injoignable/);
  assert.match(avertissements[1], /tentative 2\/4 : HTTP 503/);
  assert.match(avertissements[2], /tentative 1\/4 : HTTP 429/);
  rienDeSensible(b);
});

test('après quatre tentatives sans succès, le refus est net', async () => {
  const b = banc({ scenario: { 1: reponse(500), 2: reponse(502), 3: reponse(503), 4: reponse(504) } });
  await refuse(b, /^HTTP 504 de l’API de gestion, 4 tentatives sans succès$/);
  assert.equal(b.appels.length, 4);
  assert.deepEqual(b.attentes, [...DELAIS_ENTRE_TENTATIVES_MS]);
});

test('un refus durable arrête aussitôt, avec un libellé qui dit quoi corriger', async () => {
  for (const [statut, motif] of [
    [401, /HTTP 401 : jeton SUPABASE_ACCESS_TOKEN refusé/],
    [403, /HTTP 403 : jeton SUPABASE_ACCESS_TOKEN sans droit de lire l’état/],
    [404, /HTTP 404 : .*point d’accès retiré par Supabase \(passer alors par le Dashboard/],
    [400, /^HTTP 400 de l’API de gestion$/],
  ]) {
    const b = banc({ scenario: { 1: reponse(statut) } });
    await refuse(b, motif);
    assert.equal(b.appels.length, 1, `HTTP ${statut} : pas de reprise`);
    assert.deepEqual(b.attentes, []);
  }
  // Refusé au moment du changement : l'état de départ a été lu, rien n'a changé.
  const b = banc({ env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver }, scenario: { 2: reponse(403) } });
  await refuse(b, /HTTP 403 : jeton SUPABASE_ACCESS_TOKEN sans droit de changer l’état/);
  assert.equal(b.etat.actives, true);
  assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'PUT']);
});

test('une réponse sans booléen `enabled` est refusée sans être recopiée', async () => {
  for (const corps of [{}, { enabled: 'true' }, { enabled: 1 }, null, [], 'oui', { actif: true }]) {
    const b = banc({ scenario: { 1: reponse(200, corps) } });
    const erreur = await refuse(b, /^réponse inattendue de l’API de gestion \(pas de booléen `enabled`\)$/);
    assert.equal(erreur.passager, false);
    assert.equal(b.appels.length, 1);
  }
});

test('le résumé du job dit l’action, l’état avant et après, et le retour arrière après une désactivation', async () => {
  const b = banc({ env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver, GITHUB_STEP_SUMMARY: '/resume' } });
  await b.lancer();
  assert.equal(b.ecrits.length, 1);
  assert.equal(b.ecrits[0].fichier, '/resume');
  assert.match(b.ecrits[0].texte, /^\| desactiver \| actives \| désactivées \| oui \|$/m);
  assert.match(b.ecrits[0].texte, /Retour arrière : relancer ce workflow avec `reactiver` et la phrase REACTIVER-CLES-LEGACY/);
  rienDeSensible(b);

  const lecture = banc({ env: { GITHUB_STEP_SUMMARY: '/resume' } });
  await lecture.lancer();
  assert.match(lecture.ecrits[0].texte, /^\| etat \| actives \| actives \| non \|$/m);
  assert.doesNotMatch(lecture.ecrits[0].texte, /Retour arrière/);
});

test('un résumé impossible à écrire ne fait pas échouer une action aboutie', async () => {
  const journal = [];
  const etat = { actives: true };
  const resultat = await gererClesLegacy({
    env: {
      SUPABASE_PROJECT_REF: REF, SUPABASE_ACCESS_TOKEN: JETON, GITHUB_REF: BRANCHE_ADMISE,
      ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver, GITHUB_STEP_SUMMARY: '/resume',
    },
    fetcher: async (url, options) => {
      if (options.method === 'PUT') etat.actives = false;
      return reponse(200, { enabled: etat.actives });
    },
    attendre: async () => {},
    ecrire: () => { throw new Error(`EACCES ${JETON}`); },
    journal: ligne => journal.push(ligne),
  });
  assert.deepEqual(resultat, { action: 'desactiver', avant: true, apres: false, change: true });
  assert.deepEqual(journal, [
    '::notice::Clés legacy avant : actives.', '::notice::Clés legacy après : désactivées.', '::warning::Résumé du job non écrit.',
  ]);
});

test('lancé en ligne de commande sans configuration : code 1 et un seul libellé fixe, sans pile', () => {
  const dossier = mkdtempSync(join(tmpdir(), 'cles-legacy-'));
  try {
    const r = spawnSync(process.execPath, [join(RACINE, SCRIPT)], {
      cwd: dossier, encoding: 'utf8', env: { PATH: process.env.PATH, ACTION: 'desactiver' },
    });
    assert.equal(r.status, 1);
    assert.equal(r.stderr, '');
    assert.match(r.stdout, /^::error::CLES_LEGACY_SUPABASE_NON_TRAITE : confirmation absente ou différente : pour `desactiver`, recopier DESACTIVER-CLES-LEGACY\n$/);
  } finally {
    rmSync(dossier, { recursive: true, force: true });
  }
});

test('le script tourne sur un runner sans dépendances installées, et n’imprime que des libellés fixes', () => {
  const source = lire(SCRIPT);
  const imports = [...source.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]);
  assert.deepEqual(imports.filter(nom => !nom.startsWith('node:')), [], 'modules de Node seulement');
  assert.doesNotMatch(source, /\bimport\s*\(/, 'pas d’import dynamique');
  // Ni message d'exception, ni texte de réponse : aucune capture nommée, aucun `.text()`.
  assert.doesNotMatch(source, /catch\s*\(\s*\w+\s*\)\s*\{[^}]*\.(?:message|stack)\b/s);
  assert.doesNotMatch(source, /\.text\s*\(/);
  assert.doesNotMatch(source, /console\.(?:error|warn|dir|debug)\b/);
  // Seul point d'accès appelé : l'état des clés legacy. Les clés elles-mêmes ne sont jamais demandées.
  assert.deepEqual([...source.matchAll(/api-keys[^`'"\s$]*/g)].map(m => m[0]), ['api-keys/legacy']);
  assert.doesNotMatch(source, /reveal/);
});

test('le workflow est manuel, borné, et ne passe les saisies que par des variables', () => {
  const texte = lire(WORKFLOW);
  const yaml = parse(texte);
  assert.deepEqual(Object.keys(yaml.on), ['workflow_dispatch'], 'aucun autre déclencheur que le lancement manuel');
  const { action, confirmation } = yaml.on.workflow_dispatch.inputs;
  assert.equal(action.type, 'choice');
  assert.deepEqual(action.options, [...ACTIONS]);
  assert.equal(action.default, 'etat', 'un lancement sans réglage ne fait que lire');
  assert.equal(confirmation.default, '');
  for (const phrase of Object.values(PHRASES)) assert.ok(confirmation.description.includes(phrase), phrase);

  assert.deepEqual(yaml.permissions, { contents: 'read' });
  assert.deepEqual(yaml.concurrency, { group: 'cles-legacy-supabase', 'cancel-in-progress': false });
  assert.match(yaml.env.SUPABASE_PROJECT_REF, /^[a-z]{20}$/);

  const jobs = Object.values(yaml.jobs);
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  assert.equal(job['timeout-minutes'], 10);
  assert.equal(job.environment, undefined);
  assert.equal(job.steps.length, 2);
  const [extraction, etape] = job.steps;
  assert.match(extraction.uses, /^actions\/checkout@v\d+$/);
  assert.deepEqual(extraction.with, { 'persist-credentials': false });
  assert.equal(etape.run, `node ${SCRIPT}`);
  assert.deepEqual(etape.env, {
    SUPABASE_ACCESS_TOKEN: '${{ secrets.SUPABASE_ACCESS_TOKEN }}',
    ACTION: '${{ inputs.action }}',
    CONFIRMATION: '${{ inputs.confirmation }}',
  });

  // Un seul secret, lu une seule fois ; aucune saisie développée dans un script.
  assert.deepEqual([...texte.matchAll(/\bsecrets\s*\.\s*([A-Za-z0-9_]+)/g)].map(m => m[1]), ['SUPABASE_ACCESS_TOKEN']);
  for (const s of job.steps) assert.doesNotMatch(String(s.run ?? ''), /\$\{\{/, 'aucune expression dans un script');
  assert.doesNotMatch(texte, /\bset\s+-[A-Za-z]*x/);
});

test('le plan de migration décrit l’outil du lot F et son retour arrière', () => {
  const plan = lire('docs/MIGRATION_CLES_API_SUPABASE.md');
  assert.match(plan, /^### 3\.5 Lot F — outil \(21\/12\/2026\)$/m);
  for (const attendu of ['cles-legacy-supabase.yml', SCRIPT, ...Object.values(PHRASES)]) {
    assert.ok(plan.includes(attendu), attendu);
  }
});
