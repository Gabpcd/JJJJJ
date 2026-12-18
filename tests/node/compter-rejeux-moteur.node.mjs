// Décompte des rejeux du moteur dans le rapport d'un lot de la recette simulée
// (scripts/ci/compter-rejeux-moteur.mjs). Sans navigateur ni réseau : les rapports sont fabriqués à
// la forme du rapporteur JSON de Playwright 1.58.2, relevée dans un vrai rapport (clés du rapport,
// des suites, des specs, des tests et des résultats ; annotation rangée aux deux niveaux).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  compterRejeux, lireArguments, main, MAXIMUM_PAR_LOT, SPEC, TYPE_ANNOTATION,
} from '../../scripts/ci/compter-rejeux-moteur.mjs';

const RACINE = fileURLToPath(new URL('../../', import.meta.url));
const lire = chemin => readFileSync(path.join(RACINE, chemin), 'utf8');
const SCRIPT = 'scripts/ci/compter-rejeux-moteur.mjs';
const FICHIER = 'recette-complete-prechargement-reprise.spec.ts';
// Les deux formes consignées par la spec : l'échec déclaré par le moteur, le rechargement sans suite.
const FORME_1 = '/contact : WebKit encountered an internal error';
const FORME_2 = '/contact : rechargement sans suite après 5000 ms';
const rejeu = description => ({ type: TYPE_ANNOTATION, description });

/** Un test du rapport. `niveaux` : « deux » comme Playwright 1.58.2, « test » ou « resultat » seul. */
function testJson({ projet = 'iphone', annotations = [], niveaux = 'deux', resultats } = {}) {
  const resultat = (propres, retry = 0) => ({
    workerIndex: 0, parallelIndex: 0, status: 'passed', duration: 800, errors: [], stdout: [], stderr: [], retry,
    startTime: '2026-12-18T21:00:00.000Z', ...(niveaux === 'test' ? {} : { annotations: propres }), attachments: [],
  });
  return {
    timeout: 90000, annotations: niveaux === 'resultat' ? [] : annotations, expectedStatus: 'passed',
    projectId: projet, projectName: projet,
    results: resultats ? resultats.map((propres, rang) => resultat(propres, rang)) : [resultat(annotations)],
    status: 'expected',
  };
}
const specJson = (titre, tests, fichier = FICHIER) => ({ title: titre, ok: true, tags: [], tests, id: 'x', file: fichier, line: 64, column: 3 });
const rapportJson = (specs, suites) => ({
  config: {}, errors: [], stats: { expected: specs.length, skipped: 0, unexpected: 0, flaky: 0 },
  suites: [{ title: FICHIER, file: FICHIER, column: 0, line: 0, specs, ...(suites ? { suites } : {}) }],
});
const TITRES = ['page', 'dependance'].flatMap(cible => ['temporaire', 'persistante', 'module']
  .map(panne => `préchargement ${cible} — ${panne}, erreur d’origine et reprise visible`));
/** Le lot d'un format : les six tests de la spec et un test d'une autre spec. `rejeux` : rang du test → annotations. */
const lot = (rejeux = {}, options = {}) => rapportJson([
  ...TITRES.map((titre, rang) => specJson(titre, [testJson({ annotations: rejeux[rang] ?? [], ...options })])),
  specJson('page de contact', [testJson()], 'recette-complete-contact.spec.ts'),
]);

function dossier(t) {
  const chemin = mkdtempSync(path.join(tmpdir(), 'rejeux-moteur-'));
  t.after(() => rmSync(chemin, { recursive: true, force: true }));
  return chemin;
}
/** Écrit le rapport, lance `main` sans sortie réelle. Le résumé n'est demandé que si `resume` vaut true. */
function lancer(t, contenu, { args = [], resume = true } = {}) {
  const racine = dossier(t);
  const rapport = path.join(racine, 'results.json');
  if (contenu !== undefined) writeFileSync(rapport, typeof contenu === 'string' ? contenu : JSON.stringify(contenu));
  const fichierResume = path.join(racine, 'resume.md');
  const lignes = [];
  const code = main([rapport, ...args], resume ? { GITHUB_STEP_SUMMARY: fichierResume } : {}, ligne => lignes.push(ligne));
  return { code, lignes, rapport, resume: existsSync(fichierResume) ? readFileSync(fichierResume, 'utf8') : null };
}
const avertissements = lignes => lignes.filter(ligne => ligne.startsWith('::warning::'));

test('aucun rejeu : une ligne, toujours, et code 0', t => {
  assert.deepEqual(compterRejeux(lot()), { tests: 7, rejeux: [] });
  const r = lancer(t, lot());
  assert.equal(r.code, 0);
  assert.deepEqual(r.lignes, ['rejeu-moteur : 0 sur 7 tests']);
  assert.equal(r.resume, '**rejeu-moteur : 0 sur 7 tests** (maximum 2 par lot)\n');
});

for (const [nom, description] of [['échec déclaré par le moteur', FORME_1], ['rechargement sans suite', FORME_2]]) {
  test(`un rejeu, ${nom} : compté, signalé par un avertissement, code 0`, t => {
    const r = lancer(t, lot({ 3: [rejeu(description)] }));
    assert.equal(r.code, 0);
    assert.deepEqual(r.lignes, [
      'rejeu-moteur : 1 sur 7 tests',
      `::warning::rejeu-moteur — [iphone] ${FICHIER} › ${TITRES[3]} : ${description}`,
    ]);
    assert.equal(r.resume, [
      '**rejeu-moteur : 1 sur 7 tests** (maximum 2 par lot)', '', '| Format | Test | Rejeu |', '|---|---|---|',
      `| iphone | ${FICHIER} › ${TITRES[3]} | ${description} |`, '',
    ].join('\n'));
  });
}

test('le maximum par lot est de deux : deux rejeux passent, trois font échouer le lot', t => {
  assert.equal(MAXIMUM_PAR_LOT, 2);
  const deux = lancer(t, lot({ 0: [rejeu(FORME_1)], 4: [rejeu(FORME_2)] }));
  assert.equal(deux.code, 0);
  assert.equal(deux.lignes[0], 'rejeu-moteur : 2 sur 7 tests');
  assert.equal(avertissements(deux.lignes).length, 2);
  assert.equal(deux.lignes.some(ligne => ligne.startsWith('::error::')), false);

  const trois = lancer(t, lot({ 0: [rejeu(FORME_2)], 2: [rejeu(FORME_2)], 4: [rejeu(FORME_2)] }));
  assert.equal(trois.code, 1);
  assert.equal(trois.lignes[0], 'rejeu-moteur : 3 sur 7 tests');
  assert.equal(avertissements(trois.lignes).length, 3);
  const refus = trois.lignes.at(-1);
  assert.match(refus, /^::error::rejeu-moteur : 3 sur 7 tests, maximum 2 par lot\. /);
  assert.ok(refus.includes(`lire le commentaire d'en-tête de ${SPEC}`), 'le refus renvoie à la spec');
  assert.ok(trois.resume.includes(refus.slice('::error::'.length)), 'le refus figure aussi au résumé');
});

test('--max déplace la borne, dans les deux sens', t => {
  const trois = lot({ 0: [rejeu(FORME_2)], 2: [rejeu(FORME_2)], 4: [rejeu(FORME_2)] });
  assert.equal(lancer(t, trois, { args: ['--max', '3'] }).code, 0);
  const strict = lancer(t, lot({ 1: [rejeu(FORME_1)] }), { args: ['--max', '0'] });
  assert.equal(strict.code, 1);
  assert.match(strict.lignes.at(-1), /^::error::rejeu-moteur : 1 sur 7 tests, maximum 0 par lot\. /);
  assert.equal(lancer(t, lot(), { args: ['--max', '0'] }).code, 0);
});

test('rapport absent : une ligne d\'information, code 0, aucun résumé', t => {
  const r = lancer(t, undefined);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lignes, [`rejeu-moteur : rapport absent (${r.rapport}), rien à compter : l'étape de tests ne l'a pas écrit.`]);
  assert.equal(r.resume, null);
});

test('rapport illisible ou d\'une autre forme : une ligne d\'information, code 0', t => {
  for (const contenu of ['{"suites": [', '', 'null', '{"stats":{}}', '[]']) {
    const r = lancer(t, contenu);
    assert.equal(r.code, 0, contenu);
    assert.equal(r.lignes.length, 1, contenu);
    assert.ok(r.lignes[0].startsWith(`rejeu-moteur : rapport illisible (${r.rapport}), rien à compter : `), contenu);
    assert.equal(r.resume, null, contenu);
  }
  assert.throws(() => compterRejeux({ stats: {} }), /suites absentes/);
});

test('annotation rangée aux deux niveaux du rapport : comptée une fois', () => {
  const deuxNiveaux = lot({ 3: [rejeu(FORME_2)] });
  const leTest = deuxNiveaux.suites[0].specs[3].tests[0];
  assert.deepEqual(leTest.annotations, [rejeu(FORME_2)], 'niveau du test');
  assert.deepEqual(leTest.results[0].annotations, [rejeu(FORME_2)], 'niveau du résultat');
  assert.equal(compterRejeux(deuxNiveaux).rejeux.length, 1);
  // Un seul niveau rempli, quel qu'il soit : compté quand même.
  assert.equal(compterRejeux(lot({ 3: [rejeu(FORME_2)] }, { niveaux: 'test' })).rejeux.length, 1);
  assert.equal(compterRejeux(lot({ 3: [rejeu(FORME_2)] }, { niveaux: 'resultat' })).rejeux.length, 1);
  assert.equal('annotations' in lot({}, { niveaux: 'test' }).suites[0].specs[0].tests[0].results[0], false);
});

test('plusieurs tentatives d\'un même test : chaque tentative compte, le niveau du test ne s\'ajoute pas', () => {
  // Le niveau du test ne garde que les annotations de la dernière tentative.
  const repris = testJson({ annotations: [rejeu(FORME_2)], resultats: [[rejeu(FORME_1)], [rejeu(FORME_2)]] });
  const { tests, rejeux } = compterRejeux(rapportJson([specJson(TITRES[0], [repris])]));
  assert.equal(tests, 1);
  assert.deepEqual(rejeux.map(r => r.description), [FORME_1, FORME_2]);
});

test('suites imbriquées, plusieurs formats, autres annotations ignorées', () => {
  const autres = [{ type: 'skip', description: 'sans objet' }, { type: 'issue', description: 'rejeu-moteur' }, null];
  const rapport = rapportJson(
    [specJson(TITRES[0], [testJson({ projet: 'iphone', annotations: [...autres, rejeu(FORME_1)] }), testJson({ projet: 'ordinateur', annotations: autres })])],
    [{ title: 'groupe', file: FICHIER, line: 1, column: 1, specs: [specJson('dans un groupe', [testJson({ projet: 'ipad-paysage', annotations: [rejeu(FORME_2)] })])],
      suites: [{ title: 'sous-groupe', file: FICHIER, line: 2, column: 1, specs: [specJson('plus profond', [testJson({ projet: 'android' })])] }] }],
  );
  assert.deepEqual(compterRejeux(rapport), { tests: 4, rejeux: [
    { projet: 'iphone', fichier: FICHIER, titre: TITRES[0], description: FORME_1 },
    { projet: 'ipad-paysage', fichier: FICHIER, titre: 'dans un groupe', description: FORME_2 },
  ] });
});

test('un seul test : accord du nom, et description protégée dans la commande et dans le tableau', t => {
  const r = lancer(t, rapportJson([specJson('titre | barre', [testJson({ annotations: [rejeu('ligne 1\nligne 2 à 100 %\r | fin')] })])]));
  assert.equal(r.code, 0);
  assert.equal(r.lignes[0], 'rejeu-moteur : 1 sur 1 test');
  assert.equal(r.lignes.length, 2, 'une commande par rejeu, sur une seule ligne');
  assert.equal(r.lignes[1], `::warning::rejeu-moteur — [iphone] ${FICHIER} › titre | barre : ligne 1%0Aligne 2 à 100 %25%0D | fin`);
  assert.ok(r.resume.includes(`| iphone | ${FICHIER} › titre \\| barre | ligne 1 ligne 2 à 100 % \\| fin |\n`));
});

test('sans GITHUB_STEP_SUMMARY, ou si le résumé ne s\'écrit pas : le décompte et le code ne changent pas', t => {
  const sans = lancer(t, lot({ 3: [rejeu(FORME_2)] }), { resume: false });
  assert.equal(sans.code, 0);
  assert.equal(sans.lignes.length, 2);
  assert.equal(sans.resume, null);

  const racine = dossier(t);
  const rapport = path.join(racine, 'results.json');
  writeFileSync(rapport, JSON.stringify(lot()));
  const lignes = [];
  const code = main([rapport], { GITHUB_STEP_SUMMARY: path.join(racine, 'absent', 'resume.md') }, ligne => lignes.push(ligne));
  assert.equal(code, 0);
  assert.equal(lignes[0], 'rejeu-moteur : 0 sur 7 tests');
  assert.match(lignes[1], /^rejeu-moteur : résumé du job non écrit \(/);
});

test('arguments : un rapport, une borne entière, rien d\'autre', () => {
  assert.deepEqual(lireArguments(['r.json']), { chemin: 'r.json', max: 2 });
  assert.deepEqual(lireArguments(['--max', '5', 'r.json']), { chemin: 'r.json', max: 5 });
  for (const argv of [[], ['--max', '2'], ['r.json', '--max'], ['r.json', '--max', '-1'], ['r.json', '--max', 'deux'],
    ['r.json', '--max=3'], ['r.json', 'autre.json'], ['r.json', '--verbeux']]) {
    assert.throws(() => lireArguments(argv), undefined, argv.join(' '));
    const lignes = [];
    assert.equal(main(argv, {}, ligne => lignes.push(ligne)), 2, argv.join(' '));
    assert.match(lignes[0], /^rejeu-moteur : .+\. Usage : node scripts\/ci\/compter-rejeux-moteur\.mjs <chemin de results\.json> \[--max N\]$/);
  }
});

test('lancé comme dans le workflow : sortie standard et code de sortie réels', t => {
  const racine = dossier(t);
  const resume = path.join(racine, 'resume.md');
  // Jamais le résumé du job qui lance ce test : la variable est remplacée ou retirée.
  const { GITHUB_STEP_SUMMARY: _ignore, ...environnement } = process.env;
  const executer = (contenu, avecResume, ...args) => {
    const rapport = path.join(racine, 'results.json');
    rmSync(rapport, { force: true });
    if (contenu) writeFileSync(rapport, JSON.stringify(contenu));
    return spawnSync(process.execPath, [path.join(RACINE, SCRIPT), rapport, ...args], {
      cwd: racine, encoding: 'utf8', env: avecResume ? { ...environnement, GITHUB_STEP_SUMMARY: resume } : environnement,
    });
  };
  const zero = executer(lot(), false);
  assert.deepEqual([zero.status, zero.stdout, zero.stderr], [0, 'rejeu-moteur : 0 sur 7 tests\n', '']);
  assert.equal(existsSync(resume), false);

  const un = executer(lot({ 3: [rejeu(FORME_2)] }), true);
  assert.equal(un.status, 0);
  assert.deepEqual(un.stdout.trimEnd().split('\n'), [
    'rejeu-moteur : 1 sur 7 tests', `::warning::rejeu-moteur — [iphone] ${FICHIER} › ${TITRES[3]} : ${FORME_2}`,
  ]);
  assert.ok(readFileSync(resume, 'utf8').startsWith('**rejeu-moteur : 1 sur 7 tests** (maximum 2 par lot)\n'));

  const trois = executer(lot({ 0: [rejeu(FORME_2)], 2: [rejeu(FORME_2)], 4: [rejeu(FORME_2)] }), false);
  assert.equal(trois.status, 1);
  assert.match(trois.stdout, /^rejeu-moteur : 3 sur 7 tests\n(::warning::.+\n){3}::error::rejeu-moteur : 3 sur 7 tests, maximum 2 par lot\. .+\n$/);

  const absent = executer(null, false);
  assert.equal(absent.status, 0);
  assert.match(absent.stdout, /^rejeu-moteur : rapport absent \(.+results\.json\), rien à compter : .+\n$/);

  assert.equal(executer(lot(), false, '--max', 'beaucoup').status, 2);
});

test('câblage : l\'étape lit le rapport que la configuration écrit, après les tests, même en échec', () => {
  // Le chemin n'est écrit qu'à un endroit, la configuration de la recette : l'étape doit lire le même.
  const config = lire('e2e/playwright.recette-complete.config.ts');
  const dossierDesResultats = config.match(/const sortie = process\.env\.RECETTE_RESULTS_DIR \|\| path\.resolve\('([^']+)'\);/)?.[1];
  const fichierDuRapport = config.match(/\['json', \{ outputFile: path\.join\(sortie, '([^']+)'\) \}\]/)?.[1];
  assert.equal(dossierDesResultats, 'test-results/recette-complete');
  assert.equal(fichierDuRapport, 'results.json');

  const workflow = parse(lire('.github/workflows/playwright-e2e.yml'));
  const job = workflow.jobs['simulation-interfaces'];
  const tests = job.steps.findIndex(etape => String(etape.run ?? '').includes('playwright test --config=e2e/playwright.recette-complete.config.ts'));
  const decompte = job.steps.findIndex(etape => String(etape.run ?? '').includes(SCRIPT));
  assert.ok(tests >= 0, 'étape de tests du job de simulation');
  assert.equal(decompte, tests + 1, 'le décompte suit immédiatement les tests');
  const etape = job.steps[decompte];
  // Sans --max : la borne est celle du script, écrite à un seul endroit.
  assert.equal(etape.run, `node ${SCRIPT} ${dossierDesResultats}/${fichierDuRapport}`);
  assert.equal(etape.if, '${{ !cancelled() }}', 'le décompte tourne aussi quand des tests ont échoué');
  for (const cle of ['continue-on-error', 'env', 'working-directory', 'shell']) assert.equal(etape[cle], undefined, cle);
  // Rien ne déplace ni ne retire le rapport : ni la variable de la configuration, ni celles du
  // rapporteur JSON de Playwright, ni un rapporteur choisi en ligne de commande.
  for (const env of [workflow.env, job.env, ...job.steps.map(e => e.env)]) {
    assert.deepEqual(Object.keys(env ?? {}).filter(cle => cle === 'RECETTE_RESULTS_DIR' || cle.startsWith('PLAYWRIGHT_JSON_OUTPUT_')), []);
  }
  assert.doesNotMatch(job.steps[tests].run, /--reporter/);
  assert.equal(job.defaults, undefined);

  // La spec consigne bien ce type d'annotation, et dit où son décompte est lu.
  const spec = lire(SPEC);
  assert.ok(spec.includes(`info.annotations.push({ type: '${TYPE_ANNOTATION}', description });`));
  assert.ok(spec.includes(SCRIPT));

  // Ce fichier tourne vraiment en CI.
  assert.match(lire('.github/workflows/validate-pr.yml'), /^\s+run: node --test [^\n]*tests\/node\/compter-rejeux-moteur\.node\.mjs(?: |$)/m);
});
