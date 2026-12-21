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
  ACTIONS, BRANCHE_ADMISE, DELAI_APPEL_MS, DELAIS_DE_RELECTURE_MS, DELAIS_ENTRE_TENTATIVES_MS, EchecClesLegacy, PHRASES,
  gererClesLegacy,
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
 * - `scenario` remplace la réponse d'un appel par son rang (1 = premier appel) : une
 *   réponse, une erreur à lever, ou une fonction `(poser) => réponse` qui peut appliquer
 *   le changement demandé avant de répondre (changement appliqué sous une réponse en erreur) ;
 * - `applique: false` : le changement est accepté mais jamais appliqué ;
 * - `retard` : nombre de lectures qui rendent encore l'ancien état après un changement.
 */
function banc({ actives = true, env = {}, scenario = {}, applique = true, retard = 0 } = {}) {
  const etat = { actives, lu: actives, lecturesEnRetard: 0 };
  const appels = [];
  const journal = [];
  const attentes = [];
  const ecrits = [];
  const fetcher = async (url, options) => {
    appels.push({
      url, methode: options.method, autorisation: options.headers.Authorization,
      redirect: options.redirect, delai: options.signal instanceof AbortSignal,
    });
    const poser = () => {
      etat.actives = new URL(url).searchParams.get('enabled') === 'true';
      etat.lecturesEnRetard = retard;
    };
    const prevu = scenario[appels.length];
    if (prevu instanceof Error) throw prevu;
    if (typeof prevu === 'function') return prevu(poser);
    if (prevu) return prevu;
    if (options.method === 'PUT') {
      if (applique) poser();
      return reponse(200, { enabled: etat.actives });
    }
    if (etat.lecturesEnRetard > 0) etat.lecturesEnRetard -= 1;
    else etat.lu = etat.actives;
    return reponse(200, { enabled: etat.lu });
  };
  return {
    etat, appels, journal, attentes, ecrits,
    lancer: () => gererClesLegacy({
      env: {
        SUPABASE_PROJECT_REF: REF, SUPABASE_ACCESS_TOKEN: JETON, GITHUB_REF: BRANCHE_ADMISE, GITHUB_RUN_ATTEMPT: '1', ...env,
      },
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
    assert.deepEqual(b.appels, [{ url: URL_ETAT, methode: 'GET', autorisation: `Bearer ${JETON}`, redirect: 'error', delai: true }]);
    assert.deepEqual(b.journal, ['::notice::Clés legacy avant : actives.']);
    rienDeSensible(b);
  }
  const eteintes = banc({ actives: false });
  assert.deepEqual(await eteintes.lancer(), { action: 'etat', avant: false, apres: false, change: false });
  assert.deepEqual(eteintes.journal, ['::notice::Clés legacy avant : désactivées.']);
});

test('etat ne demande ni phrase, ni branche, ni run neuf : la lecture est admise partout', async () => {
  const b = banc({ env: { ACTION: 'etat', GITHUB_REF: 'refs/heads/autre', CONFIRMATION: '', GITHUB_RUN_ATTEMPT: '3' } });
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

test('relancer un ancien run ne change rien : un changement exige le premier essai d’un run', async () => {
  for (const essai of ['2', '3', '', undefined, '01', 'un']) {
    for (const action of ['desactiver', 'reactiver']) {
      const b = banc({ actives: action === 'desactiver', env: { ACTION: action, CONFIRMATION: PHRASES[action], GITHUB_RUN_ATTEMPT: essai } });
      await refuse(b, /^un changement d’état des clés legacy ne se rejoue pas : lancer un nouveau run, avec sa phrase$/);
      assert.equal(b.appels.length, 0, `essai « ${essai} » : aucun appel réseau`);
    }
  }
});

test('action inconnue ou configuration absente : refus avant tout appel réseau, sans recopier la saisie', async () => {
  const INCONNUE = /^ACTION inconnue : attendu `etat`, `desactiver` ou `reactiver`$/;
  for (const [env, motif] of [
    [{ ACTION: 'supprimer' }, INCONNUE],
    [{ ACTION: 'DESACTIVER', CONFIRMATION: PHRASES.desactiver }, INCONNUE],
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
  await refuse(b, /^état relu différent de l’état demandé : les clés legacy sont actives$/);
  assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'PUT', 'GET', 'GET', 'GET'], 'un seul envoi, trois relectures');
  assert.deepEqual(b.attentes, [...DELAIS_DE_RELECTURE_MS]);
});

test('un état rendu avec retard par l’API est attendu, dans la limite de trois relectures', async () => {
  for (const [retard, attentes] of [[1, DELAIS_DE_RELECTURE_MS.slice(0, 1)], [2, [...DELAIS_DE_RELECTURE_MS]]]) {
    const b = banc({ retard, env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver } });
    assert.deepEqual(await b.lancer(), { action: 'desactiver', avant: true, apres: false, change: true });
    assert.deepEqual(b.attentes, attentes, `retard de ${retard} lecture(s)`);
    assert.equal(b.appels.filter(a => a.methode === 'PUT').length, 1, 'le changement n’est pas renvoyé');
  }
  const tropTard = banc({ retard: 3, env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver } });
  await refuse(tropTard, /^état relu différent de l’état demandé : les clés legacy sont actives$/);
});

test('changement appliqué sous des réponses en erreur : la relecture le constate et l’action aboutit', async () => {
  const applique504 = (poser) => { poser(); return reponse(504); };
  const b = banc({
    env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver },
    scenario: { 2: applique504, 3: applique504, 4: applique504, 5: applique504 },
  });
  assert.deepEqual(await b.lancer(), { action: 'desactiver', avant: true, apres: false, change: true });
  assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'PUT', 'PUT', 'PUT', 'PUT', 'GET']);
  assert.ok(b.journal.includes('::warning::Changement envoyé sans réponse exploitable de l’API de gestion ; l’état est relu.'));
  assert.equal(b.journal.at(-1), '::notice::Clés legacy après : désactivées.');
  rienDeSensible(b);
});

test('changement resté sans réponse et non appliqué : l’échec dit l’état relu', async () => {
  const b = banc({
    env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver },
    scenario: { 2: reponse(504), 3: reponse(504), 4: reponse(504), 5: reponse(504) },
  });
  await refuse(b, /^changement non abouti \(HTTP 504 de l’API de gestion, 4 tentatives sans succès\) : les clés legacy sont restées actives$/);
  assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'PUT', 'PUT', 'PUT', 'PUT', 'GET', 'GET', 'GET']);
  assert.equal(b.etat.actives, true);
});

test('refus net après un essai resté sans réponse : l’état est relu, il ne reste pas tu', async () => {
  // Premier envoi appliqué sous une réponse en erreur, second envoi refusé net : les clés ont basculé.
  for (const refus of [400, 403, 409]) {
    const b = banc({
      env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver },
      scenario: { 2: (poser) => { poser(); return reponse(504); }, 3: reponse(refus) },
    });
    assert.deepEqual(await b.lancer(), { action: 'desactiver', avant: true, apres: false, change: true }, `HTTP ${refus}`);
    assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'PUT', 'PUT', 'GET']);
    assert.ok(b.journal.includes('::warning::Changement envoyé sans réponse exploitable de l’API de gestion ; l’état est relu.'));
  }
  // Même suite sans effet : l'échec garde le motif du refus et dit l'état relu.
  const b = banc({
    env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver },
    scenario: { 2: reponse(504), 3: reponse(403) },
  });
  await refuse(b, /^changement non abouti \(HTTP 403 : jeton SUPABASE_ACCESS_TOKEN sans droit de changer l’état des clés legacy de ce projet\) : les clés legacy sont restées actives$/);
  assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'PUT', 'PUT', 'GET', 'GET', 'GET']);
});

test('changement envoyé puis état illisible : l’échec dit que l’état est incertain et quoi relancer', async () => {
  const b = banc({
    env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver },
    scenario: { 3: reponse(503), 4: reponse(503), 5: reponse(503), 6: reponse(503) },
  });
  await refuse(b, /^état incertain : le changement a été envoyé mais l’état n’a pas pu être relu \(HTTP 503 de l’API de gestion, 4 tentatives sans succès\) ; relancer ce workflow avec `etat`$/);
  assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'PUT', 'GET', 'GET', 'GET', 'GET']);
  // Relecture refusée net (jeton révoqué entre-temps) : l'état reste inconnu, et le motif est dit.
  const refusee = banc({ env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver }, scenario: { 3: reponse(401) } });
  const erreur = await refuse(refusee, /^état incertain : le changement a été envoyé mais l’état n’a pas pu être relu \(HTTP 401 : jeton SUPABASE_ACCESS_TOKEN refusé /);
  assert.ok(erreur.libelle.endsWith(' ; relancer ce workflow avec `etat`'));
  assert.deepEqual(refusee.appels.map(a => a.methode), ['GET', 'PUT', 'GET'], 'une relecture refusée net n’est pas reprise');
});

test('le corps de la réponse au changement n’est pas lu : seule la relecture fait foi', async () => {
  const b = banc({
    env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver },
    scenario: { 2: reponse(200, new Error('corps vide')) },
  });
  // Le transport fictif n'applique pas le changement quand la réponse est scénarisée.
  await refuse(b, /état relu différent/);
  assert.equal(b.appels.filter(a => a.methode === 'PUT').length, 1, 'un seul envoi du changement, pas de reprise sur un corps illisible');
  assert.deepEqual(b.attentes, [...DELAIS_DE_RELECTURE_MS], 'seules les relectures attendent');

  // Un succès sans corps (204) est admis de la même façon.
  const sansCorps = banc({
    env: { ACTION: 'desactiver', CONFIRMATION: PHRASES.desactiver },
    scenario: { 2: (poser) => { poser(); return reponse(204, new Error('pas de corps')); } },
  });
  assert.equal((await sansCorps.lancer()).change, true);
});

test('codes passagers et corps illisible en lecture : retentés, pas refusés', async () => {
  for (const passager of [reponse(408), reponse(425), reponse(429), reponse(500), reponse(200, new Error('JSON tronqué'))]) {
    const b = banc({ scenario: { 1: passager } });
    assert.deepEqual(await b.lancer(), { action: 'etat', avant: true, apres: true, change: false });
    assert.equal(b.appels.length, 2);
    assert.deepEqual(b.attentes, [DELAIS_ENTRE_TENTATIVES_MS[0]]);
  }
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
  assert.deepEqual(b.appels.map(a => a.methode), ['GET', 'PUT'], 'ni reprise ni relecture après un refus net au premier essai');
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
      SUPABASE_PROJECT_REF: REF, SUPABASE_ACCESS_TOKEN: JETON, GITHUB_REF: BRANCHE_ADMISE, GITHUB_RUN_ATTEMPT: '1',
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
  // Chaque appel est borné à 30 s (le délai du job est calculé sur cette valeur).
  assert.equal(DELAI_APPEL_MS, 30_000);
  assert.deepEqual([...source.matchAll(/AbortSignal\.timeout\(([^)]*)\)/g)].map(m => m[1]), ['DELAI_APPEL_MS']);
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

  // Rien d'autre au niveau du fichier : ni défauts, ni variables supplémentaires.
  assert.deepEqual(Object.keys(yaml).sort(), ['concurrency', 'env', 'jobs', 'name', 'on', 'permissions']);
  assert.deepEqual(yaml.permissions, { contents: 'read' });
  // Deux files : une lecture en attente ne remplace jamais un changement en attente.
  // Seules les deux actions de changement vont dans la file des changements.
  assert.deepEqual(yaml.concurrency, {
    group: "cles-legacy-supabase-${{ (inputs.action == 'desactiver' || inputs.action == 'reactiver') && 'changement' || 'lecture' }}",
    'cancel-in-progress': false,
  });
  // Le projet visé est celui des autres workflows de production, pas un autre projet de 20 lettres.
  assert.deepEqual(yaml.env, { SUPABASE_PROJECT_REF: parse(lire('.github/workflows/apns-probe.yml')).env.SUPABASE_PROJECT_REF });
  assert.match(yaml.env.SUPABASE_PROJECT_REF, /^[a-z]{20}$/);

  const jobs = Object.values(yaml.jobs);
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  // Clés du job et des étapes comparées en entier : ni `permissions` élargies, ni
  // `environment`, ni `if`, ni `continue-on-error` qui feraient taire un échec.
  assert.deepEqual(Object.keys(job).sort(), ['name', 'runs-on', 'steps', 'timeout-minutes']);
  assert.equal(job['runs-on'], 'ubuntu-latest');
  // Le délai du job couvre le pire cas du script : cinq appels de quatre essais et les attentes de relecture.
  const pireCasMs = 5 * (4 * DELAI_APPEL_MS + DELAIS_ENTRE_TENTATIVES_MS.reduce((s, d) => s + d, 0))
    + DELAIS_DE_RELECTURE_MS.reduce((s, d) => s + d, 0);
  assert.equal(job['timeout-minutes'], 20);
  assert.ok(pireCasMs < job['timeout-minutes'] * 60_000, 'le job n’est pas coupé avant que le script ait dit l’état');
  assert.equal(job.steps.length, 2);
  const [extraction, etape] = job.steps;
  assert.deepEqual(Object.keys(extraction).sort(), ['uses', 'with']);
  assert.match(extraction.uses, /^actions\/checkout@[0-9a-f]{40}$/, 'action épinglée par empreinte de commit');
  assert.deepEqual(extraction.with, { 'persist-credentials': false });
  assert.deepEqual(Object.keys(etape).sort(), ['env', 'name', 'run']);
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
  assert.doesNotMatch(texte, /continue-on-error/);
});

test('le plan de migration décrit l’outil du lot F et son retour arrière', () => {
  const plan = lire('docs/MIGRATION_CLES_API_SUPABASE.md');
  assert.match(plan, /^### 3\.5 Lot F — outil \(21\/12\/2026\)$/m);
  for (const attendu of ['cles-legacy-supabase.yml', SCRIPT, ...Object.values(PHRASES)]) {
    assert.ok(plan.includes(attendu), attendu);
  }
});
