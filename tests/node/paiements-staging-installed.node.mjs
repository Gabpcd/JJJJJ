import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { REVIEWED_INSTALLATION as reviewed, PAIEMENTS_OK, statementsMatch, premierEcart, sourcesModifiees,
  examinerRegistre, contexteAdmis, verifier, inspectionSql, ligneJournal } from '../../scripts/ci/paiements-staging-installed.mjs';

const sources = Object.fromEntries(reviewed.migrations.map(([name]) => [name, readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8')]));
const versions = reviewed.migrations.map(([name]) => name.slice(0, 14));
const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: 'Gabpcd/JJJJJ',
  PR_HEAD_REPOSITORY: 'Gabpcd/JJJJJ', STAGING_SUPABASE_PROJECT_REF: 'mejpriaetwgtcstbgfid',
  CANDIDATE_SHA: 'b'.repeat(40), STAGING_SUPABASE_ACCESS_TOKEN: 'fixture-never-real-token' };
const workflowText = readFileSync(new URL('../../.github/workflows/validate-pr.yml', import.meta.url), 'utf8');

// Independent SQL tokenizer for the fixture response. Keep every byte inside
// strings, comments and dollar bodies; only top-level delimiters split it.
function splitStatements(source) {
  const result = []; let start = 0, i = 0, quote = null;
  while (i < source.length) {
    if (quote) {
      if (source.startsWith(quote, i)) {
        if (quote.length === 1 && source[i + 1] === quote) { i += 2; continue; }
        i += quote.length; quote = null;
      } else i++;
      continue;
    }
    if (source.startsWith('--', i)) { const end = source.indexOf('\n', i); i = end < 0 ? source.length : end + 1; continue; }
    if (source.startsWith('/*', i)) { const end = source.indexOf('*/', i + 2); assert.ok(end >= 0); i = end + 2; continue; }
    const dollar = /^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.exec(source.slice(i));
    if (dollar) { quote = dollar[0]; i += quote.length; continue; }
    if (source[i] === "'" || source[i] === '"') { quote = source[i++]; continue; }
    if (source[i] === ';') { const s = source.slice(start, i).trim(); if (s) result.push(s); start = i + 1; }
    i++;
  }
  const rest = source.slice(start).trim(); if (rest) result.push(rest);
  return result;
}
function snapshot() {
  return [{ installation: { readOnly: true,
    migrations: reviewed.migrations.map(([n]) => ({ version: n.slice(0, 14), name: n.slice(15, -4), statements: splitStatements(sources[n]) })),
  } }];
}
const tousOk = Object.fromEntries(versions.map(v => [v, 'OK']));

test('les sept sources revues totalisent 90 statements et le registre conforme est admis', () => {
  assert.deepEqual(sourcesModifiees(sources), []);
  assert.equal(snapshot()[0].installation.migrations.reduce((sum, r) => sum + r.statements.length, 0), 90);
  assert.deepEqual(examinerRegistre(snapshot(), sources), { code: PAIEMENTS_OK });
});

test('comparaison exacte des corps et de l’ordre, y compris commentaires ; le diagnostic nomme la version et le rang', () => {
  assert.ok(statementsMatch("BEGIN;\nDO $$BEGIN\n SELECT 'a; b';\nEND$$; COMMIT;\n", ['BEGIN', "DO $$BEGIN\n SELECT 'a; b';\nEND$$", 'COMMIT']));
  assert.equal(premierEcart('A; B; C;', ['A', 'B']), 3);
  assert.equal(statementsMatch('A;', []), false);
  for (const [mutate, version, etat] of [
    [s => { s.migrations[0].statements[2] = s.migrations[0].statements[2].replace('EUR', 'USD'); }, versions[0], 'STATEMENTS_CONTENU:3'],
    [s => { s.migrations[0].statements.reverse(); }, versions[0], 'STATEMENTS_CONTENU:1'],
    [s => { s.migrations[1].statements.pop(); }, versions[1], 'STATEMENTS_NOMBRE:6/7'],
    [s => { s.migrations[1].name += '_other'; }, versions[1], 'NOM'],
    [s => { s.migrations[1].statements[0] += '\n'; }, versions[1], 'STATEMENTS_CONTENU:1'],
    [s => { s.migrations[6].statements = null; }, versions[6], 'STATEMENTS_ABSENTS'],
    [s => { s.migrations[6].statements = []; }, versions[6], 'STATEMENTS_ABSENTS'],
  ]) {
    const rows = snapshot(); mutate(rows[0].installation);
    assert.deepEqual(examinerRegistre(rows, sources),
      { code: 'PAIEMENTS_INSTALLED_STATEMENTS_CHANGED', diagnostic: { ...tousOk, [version]: etat } });
  }
});

test('une ou plusieurs versions absentes du registre : refus avant tout bootstrap, version par version', () => {
  const une = snapshot(); une[0].installation.migrations.splice(3, 1);
  assert.deepEqual(examinerRegistre(une, sources),
    { code: 'PAIEMENTS_INSTALLED_MIGRATIONS_ABSENTES', diagnostic: { ...tousOk, [versions[3]]: 'ABSENTE' } });
  const aucune = snapshot(); aucune[0].installation.migrations = [];
  assert.deepEqual(examinerRegistre(aucune, sources),
    { code: 'PAIEMENTS_INSTALLED_MIGRATIONS_ABSENTES', diagnostic: Object.fromEntries(versions.map(v => [v, 'ABSENTE'])) });
  // Absence et statements changés ensemble : l'absence donne le code, chaque état reste lisible.
  const mixte = snapshot(); mixte[0].installation.migrations.shift(); mixte[0].installation.migrations[0].statements.pop();
  assert.deepEqual(examinerRegistre(mixte, sources), { code: 'PAIEMENTS_INSTALLED_MIGRATIONS_ABSENTES',
    diagnostic: { ...tousOk, [versions[0]]: 'ABSENTE', [versions[1]]: 'STATEMENTS_NOMBRE:6/7' } });
});

test('réponse ou registre de forme inattendue : code fixe, jamais une admission', () => {
  for (const rows of [null, [], [{}], [{ installation: {}, autre: 1 }], [snapshot()[0], snapshot()[0]]]) {
    assert.deepEqual(examinerRegistre(rows, sources), { code: 'PAIEMENTS_INSTALLED_RESPONSE_SHAPE' });
  }
  for (const [mutate, diagnostic] of [
    [s => { s.readOnly = false; }, { lectureSeule: false, lignes: 7 }],
    [s => { s.migrations = null; }, { lectureSeule: true, lignes: null }],
    [s => { s.migrations.push({ ...s.migrations[0] }); }, { lectureSeule: true, lignes: 8 }],
    [s => { s.migrations.push({ version: '20261017120000', name: 'other', statements: ['SELECT 1'] }); }, { lectureSeule: true, lignes: 8 }],
    [s => { s.migrations[0] = null; }, { lectureSeule: true, lignes: 7 }],
  ]) {
    const rows = snapshot(); mutate(rows[0].installation);
    assert.deepEqual(examinerRegistre(rows, sources), { code: 'PAIEMENTS_INSTALLED_REGISTRY_SHAPE', diagnostic });
  }
  assert.deepEqual(examinerRegistre([{ installation: null }], sources),
    { code: 'PAIEMENTS_INSTALLED_REGISTRY_SHAPE', diagnostic: { lectureSeule: false, lignes: null } });
});

test('le diagnostic ne recopie jamais le SQL lu : mots fixes et entiers seulement', () => {
  const marqueur = 'TEXTE_DISTANT_A_NE_PAS_PUBLIER';
  const rows = snapshot();
  rows[0].installation.migrations[0].statements[0] = `SELECT '${marqueur}'`;
  rows[0].installation.migrations[1].name = marqueur;
  rows[0].installation.migrations[2].statements = [marqueur];
  const resultat = examinerRegistre(rows, sources);
  assert.equal(resultat.code, 'PAIEMENTS_INSTALLED_STATEMENTS_CHANGED');
  assert.ok(!ligneJournal(resultat).includes(marqueur));
  for (const etat of Object.values(resultat.diagnostic)) {
    assert.match(etat, /^(?:OK|ABSENTE|NOM|STATEMENTS_ABSENTS|STATEMENTS_NOMBRE:\d+\/\d+|STATEMENTS_CONTENU:\d+)$/);
  }
  assert.equal(ligneJournal({ code: PAIEMENTS_OK }), PAIEMENTS_OK);
});

test('source versionnée modifiée ou manquante : refus nommé avant tout appel', async () => {
  const [premier] = reviewed.migrations[0];
  let requests = 0;
  const fetcher = async () => { requests++; return { ok: true, redirected: false, json: async () => snapshot() }; };
  for (const modifiees of [{ ...sources, [premier]: sources[premier] + '\n' }, { ...sources, [premier]: null }]) {
    assert.deepEqual(await verifier({ env, sources: modifiees, head: env.CANDIDATE_SHA, fetcher }),
      { code: 'PAIEMENTS_INSTALLED_SOURCE_CHANGED', diagnostic: { sources: [versions[0]] } });
  }
  assert.equal(requests, 0);
});

test('PROD, fork, mauvais SHA ou contexte non CI refusés sans appel ; transport uniquement SELECT staging', async () => {
  let requests = 0;
  const args = { env, sources, head: env.CANDIDATE_SHA,
    fetcher: async (url, options) => {
      requests++;
      assert.equal(url, 'https://api.supabase.com/v1/projects/mejpriaetwgtcstbgfid/database/query');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, `Bearer ${env.STAGING_SUPABASE_ACCESS_TOKEN}`);
      assert.equal(JSON.parse(options.body).query, inspectionSql());
      return { ok: true, redirected: false, json: async () => snapshot() };
    } };
  for (const patch of [{ STAGING_SUPABASE_PROJECT_REF: 'flripxtsyegjshnhzjkz' }, { PR_HEAD_REPOSITORY: 'other/repo' },
    { GITHUB_ACTIONS: 'false' }, { GITHUB_EVENT_NAME: 'push' }, { CANDIDATE_SHA: 'c'.repeat(40) }, { STAGING_SUPABASE_ACCESS_TOKEN: '' }]) {
    assert.equal(contexteAdmis({ ...env, ...patch }, env.CANDIDATE_SHA), false);
    assert.deepEqual(await verifier({ ...args, env: { ...env, ...patch } }), { code: 'PAIEMENTS_INSTALLED_CONTEXT' });
  }
  assert.equal(requests, 0);
  const sql = inspectionSql();
  assert.ok(sql.startsWith('BEGIN READ ONLY;'));
  assert.ok(sql.endsWith('ROLLBACK;'));
  assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|COMMIT|TRUNCATE|GRANT|REVOKE)\b/);
  for (const version of versions) assert.ok(sql.includes(`'${version}'`));
  assert.deepEqual(await verifier(args), { code: PAIEMENTS_OK }); assert.equal(requests, 1);
});

test('lecture refusée : statut HTTP seul publié, jamais le message du transport', async () => {
  const args = { env, sources, head: env.CANDIDATE_SHA };
  assert.deepEqual(await verifier({ ...args, fetcher: async () => ({ ok: false, status: 503 }) }),
    { code: 'PAIEMENTS_INSTALLED_READ_FAILED', diagnostic: { http: 503 } });
  assert.deepEqual(await verifier({ ...args, fetcher: async () => ({ ok: true, redirected: true, status: 200 }) }),
    { code: 'PAIEMENTS_INSTALLED_READ_FAILED', diagnostic: { http: 200 } });
  assert.deepEqual(await verifier({ ...args, fetcher: async () => ({ ok: false, status: 'secret' }) }),
    { code: 'PAIEMENTS_INSTALLED_READ_FAILED', diagnostic: { http: null } });
  assert.deepEqual(await verifier({ ...args, fetcher: async () => { throw new Error(`échec avec ${env.STAGING_SUPABASE_ACCESS_TOKEN}`); } }),
    { code: 'PAIEMENTS_INSTALLED_READ_FAILED', diagnostic: { lecture: 'RESEAU' } });
  // Corps interrompu (délai, connexion coupée) : une lecture refusée, pas une réponse de mauvaise forme.
  for (const interruption of [new Error(`corps interrompu ${env.STAGING_SUPABASE_ACCESS_TOKEN}`), new DOMException('délai', 'TimeoutError')]) {
    assert.deepEqual(await verifier({ ...args, fetcher: async () => ({ ok: true, redirected: false, json: async () => { throw interruption; } }) }),
      { code: 'PAIEMENTS_INSTALLED_READ_FAILED', diagnostic: { lecture: 'CORPS' } });
  }
  assert.deepEqual(await verifier({ ...args, fetcher: async () => ({ ok: true, redirected: false, json: async () => JSON.parse('<html>') }) }),
    { code: 'PAIEMENTS_INSTALLED_RESPONSE_SHAPE' });
});

test('ligne de commande : code fixe au journal et au résumé, sortie 1, aucun appel hors contexte', t => {
  const dir = mkdtempSync(join(tmpdir(), 'jolene-paiements-registre-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const summary = join(dir, 'summary.md');
  const script = fileURLToPath(new URL('../../scripts/ci/paiements-staging-installed.mjs', import.meta.url));
  const cwd = fileURLToPath(new URL('../../', import.meta.url));
  const lancer = args => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8',
    env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summary } });
  const horsContexte = lancer([]);
  assert.equal(horsContexte.status, 1);
  assert.equal(horsContexte.stdout.trim(), '::error::PAIEMENTS_INSTALLED_CONTEXT');
  const argument = lancer(['inspect']);
  assert.equal(argument.status, 1);
  assert.equal(argument.stdout.trim(), '::error::PAIEMENTS_INSTALLED_COMMAND');
  assert.equal(readFileSync(summary, 'utf8'),
    'Registre des sept migrations paiements du staging : `PAIEMENTS_INSTALLED_CONTEXT`\n'
    + 'Registre des sept migrations paiements du staging : `PAIEMENTS_INSTALLED_COMMAND`\n');
});

test('workflow conserve les 72 suites et le bootstrap normal ; la garde du registre le précède', () => {
  const workflow = parse(workflowText);
  const steps = workflow.jobs['sql-transaction'].steps;
  const garde = steps.find(s => s.run === 'node scripts/ci/paiements-staging-installed.mjs');
  assert.equal(garde.if, "steps.migration_scope.outputs.has_migrations == 'true' || steps.migration_scope.outputs.has_paiements_guard == 'true'");
  assert.deepEqual(Object.keys(garde.env).sort(), ['CANDIDATE_SHA', 'PR_HEAD_REPOSITORY', 'STAGING_SUPABASE_ACCESS_TOKEN', 'STAGING_SUPABASE_PROJECT_REF']);
  assert.equal(garde.id, undefined);
  const bootstrap = steps.find(s => s.name === 'Synchroniser le schéma main vers le staging');
  assert.ok(steps.indexOf(garde) < steps.indexOf(bootstrap));
  assert.equal(bootstrap.if, "steps.migration_scope.outputs.has_migrations == 'true' && steps.connect_installation.outputs.mode != 'installed'");
  assert.match(bootstrap.run, /check-staging-migration-base\.mjs/);
  // Plus aucun mode « installed » : rien ne saute le bootstrap ni le rejeu des migrations d'une PR.
  assert.doesNotMatch(workflowText, /paiements_installation|PAIEMENTS_INSTALLATION_MODE|paiements-staging-installed\.mjs (?:inspect|verify)/);
  const scope = steps.find(s => s.id === 'migration_scope').run;
  assert.match(scope, /'scripts\/ci\/paiements-staging-installed\.mjs' \\\n\s+'tests\/node\/paiements-staging-installed\.node\.mjs'; then\n\s+echo "has_paiements_guard=false"/);
  const rollback = steps.find(s => s.name === 'Exécuter les migrations ajoutées et les régressions SQL sans persister');
  // Le chemin Connect installé de cette étape lit encore CANDIDATE_SHA ; seules les variables de l'ancien mode paiements partent.
  assert.match(rollback.run, /connect-staging-installed-proof\.mjs regressions/);
  assert.equal(rollback.env.CANDIDATE_SHA, '${{ github.event.pull_request.head.sha }}');
  assert.equal(rollback.env.PR_HEAD_REPOSITORY, undefined);
  assert.equal([...rollback.run.matchAll(/^\s+tests\/[^\s]+\.sql$/gm)].length, 72);
  assert.match(rollback.run, /^\s+tests\/security\/gardes-null-security-definer\.test\.sql$/m);
  assert.match(rollback.run, /^\s+tests\/non-regression\/sql\/contestation-paiement-soignant\.test\.sql$/m);
  assert.match(rollback.run, /^\s+tests\/security\/dpae-contrats-cddu-vacation\.test\.sql$/m);
  assert.match(rollback.run, /^\s+tests\/security\/agents-croissance-brouillons\.test\.sql$/m);
  assert.match(rollback.run, /^\s+tests\/security\/signature-canvas-controles\.test\.sql$/m);
  assert.match(rollback.run, /^\s+tests\/security\/avoirs-imputation-staging\.test\.sql$/m);
  assert.match(rollback.run, /SAVEPOINT %s/); assert.match(rollback.run, /ROLLBACK TO SAVEPOINT/);
});
