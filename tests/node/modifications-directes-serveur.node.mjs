// Modifications réservées aux fonctions serveur (migration 20261219090000).
//
// Contrôles statiques, sans base ni réseau : la migration retire à authenticated le droit UPDATE sur notations_missions,
// paiements_soignant et scans_pointage, et le droit INSERT sur journaux_audit ; elle pose un déclencheur SECURITY INVOKER
// qui réserve au serveur la date de création des candidatures ; rien d'autre (aucun GRANT, aucune suppression d'objet).
// Le retour arrière rend exactement l'état d'avant ; le dump versionné porte l'état d'avant ou celui de la migration.
// Clients (web, et toute l'application iOS hors tests) : aucune écriture directe dans les tables fermées par ce lot et
// par la migration 20261217230000, y compris quand la table est désignée par une constante (`from(Self.table)`,
// `from(TABLE)`) ; aucune création ou modification directe de candidature ne pose la date de création.
// Les suites SQL du staging qui écrivent ces tables sous authenticated restent cohérentes avec la règle.
// L'exécution est prouvée par tests/postgres/modifications-directes-serveur.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');

const VERSION = '20261219090000';
const MIGRATION = `supabase/migrations/${VERSION}_modifications_directes_reservees_serveur.sql`;
const RETOUR = 'db/modifications-directes-serveur/avant/droits_et_date.sql';
const BANC = 'tests/postgres/modifications-directes-serveur.pg17.mjs';
const EMPREINTE_DECLENCHEUR = '667036e17fce4d4abd337319d43423ad';
const REVOCATION_UPDATE = 'REVOKE UPDATE ON TABLE public.notations_missions, public.paiements_soignant, public.scans_pointage FROM authenticated;';
const REVOCATION_INSERT = 'REVOKE INSERT ON TABLE public.journaux_audit FROM authenticated;';

// Écritures directes fermées aux clients : ce lot (UPDATE ou upsert, INSERT du journal) et la migration 20261217230000
// (INSERT ou upsert sur sept tables).
const FERMEES = Object.freeze({
  notations_missions: ['insert', 'upsert', 'update'], paiements_soignant: ['upsert', 'update'], scans_pointage: ['insert', 'upsert', 'update'],
  journaux_audit: ['insert', 'upsert'], presences: ['insert', 'upsert'], pauses_presence: ['insert', 'upsert'],
  parrainages_etablissements: ['insert', 'upsert'], reclamations: ['insert', 'upsert'], reclamations_scoring: ['insert', 'upsert'],
});

const migration = lire(MIGRATION);
const sansCommentaires = sql => sql.replace(/--[^\n]*/g, '');
const corpsDeclencheur = sql => /AS \$body\$([\s\S]*?)\$body\$/.exec(sql)?.[1];

test('migration : préflight, deux REVOKE, un déclencheur de date, post-condition ; rien d\'autre', () => {
  assert.ok(VERSION > '20261218090000' && VERSION < '20261220000000', 'horodatage après 20261217230000 et 20261218090000');
  const sql = sansCommentaires(migration);
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT)\s*;/im, 'pas de BEGIN/COMMIT internes');
  assert.doesNotMatch(sql, /\b(GRANT|DROP|ALTER\s+(POLICY|TABLE)|CREATE\s+(OR\s+REPLACE\s+)?(POLICY|TABLE)|TRUNCATE|DELETE\s+FROM)\b/i);
  assert.ok(sql.includes(REVOCATION_UPDATE) && sql.includes(REVOCATION_INSERT));
  assert.equal(sql.split('REVOKE').length - 1, 3, 'deux REVOKE de table, un REVOKE sur la fonction du déclencheur');
  assert.ok(sql.includes('REVOKE ALL ON FUNCTION private.fn_trg_candidature_date_serveur() FROM PUBLIC, anon, authenticated;'));
  assert.equal((sql.match(/CREATE OR REPLACE FUNCTION/g) ?? []).length, 1);
  assert.match(sql, /CREATE OR REPLACE FUNCTION private\.fn_trg_candidature_date_serveur\(\)\nRETURNS trigger\nLANGUAGE plpgsql\nSECURITY INVOKER\nSET search_path TO 'pg_catalog'\nAS \$body\$/);
  assert.match(sql, /CREATE OR REPLACE TRIGGER trg_00_candidature_date_serveur\n {2}BEFORE INSERT OR UPDATE OF cree_le ON public\.candidatures\n {2}FOR EACH ROW EXECUTE FUNCTION private\.fn_trg_candidature_date_serveur\(\);/);
  const ordre = ['DO $modifications_preflight$', 'REVOKE UPDATE', 'REVOKE INSERT', 'CREATE OR REPLACE FUNCTION', 'CREATE OR REPLACE TRIGGER',
    'DO $modifications_postcondition$'].map(m => sql.indexOf(m));
  assert.ok(ordre.every(p => p >= 0));
  assert.deepEqual([...ordre].sort((a, b) => a - b), ordre);

  // Déclencheur : contexte système, fonctions serveur et administration exemptés ; sinon date du serveur.
  const corps = corpsDeclencheur(migration);
  assert.equal(md5(corps), EMPREINTE_DECLENCHEUR, 'corps du déclencheur et empreinte du préflight, de la post-condition et du banc');
  assert.equal(migration.split(`'${EMPREINTE_DECLENCHEUR}'`).length - 1, 2);
  assert.ok(lire(BANC).includes(`'${EMPREINTE_DECLENCHEUR}'`));
  assert.match(corps, /IF current_user <> 'authenticated' OR COALESCE\(public\.est_admin\(\), false\) THEN\n\s+RETURN NEW;/);
  assert.match(corps, /IF NEW\.cree_le IS DISTINCT FROM now\(\) THEN/);
  assert.match(corps, /ELSIF NEW\.cree_le IS DISTINCT FROM OLD\.cree_le THEN/);
  assert.equal(corps.split("ERRCODE = '42501', MESSAGE = 'CANDIDATURE_DATE_SERVEUR'").length - 1, 2);

  // Préflight et post-condition.
  for (const t of ['notations_missions', 'scans_pointage', 'paiements_soignant', 'journaux_audit', 'candidatures']) {
    assert.equal(migration.split(`('${t}',`).length - 1, 2, `${t} : préflight et post-condition`);
  }
  assert.match(migration, /IF NOT r\.prosecdef OR NOT \(r\.rolbypassrls OR r\.rolsuper\) THEN/);
  assert.match(migration, /p\.prosrc ~\* 'for\\s\+\(no\\s\+key\\s\+\)\?\(update\|share\)'/);
  assert.match(migration, /a\.attacl IS NOT NULL/);
  for (const t of ['notations_missions', 'paiements_soignant', 'scans_pointage']) {
    assert.ok(migration.includes(`has_any_column_privilege('authenticated', 'public.${t}', 'UPDATE')`), `${t} : droit par colonne contrôlé`);
  }
  assert.ok(migration.includes("has_any_column_privilege('authenticated', 'public.journaux_audit', 'INSERT')"));
  assert.ok(migration.includes("unnest(ARRAY['presences', 'pauses_presence', 'scans_pointage', 'notations_missions',\n                               'parrainages_etablissements', 'reclamations', 'reclamations_scoring'])"),
    'tables de la migration 20261217230000 : droit INSERT par colonne contrôlé');
});

test('retour arrière : rend les droits retirés et retire le déclencheur et sa fonction, rien d\'autre', () => {
  const retour = sansCommentaires(lire(RETOUR)).split(';').map(s => s.trim()).filter(Boolean);
  assert.deepEqual(retour, [
    REVOCATION_UPDATE.replace('REVOKE', 'GRANT').replace('FROM authenticated;', 'TO authenticated'),
    REVOCATION_INSERT.replace('REVOKE', 'GRANT').replace('FROM authenticated;', 'TO authenticated'),
    'DROP TRIGGER IF EXISTS trg_00_candidature_date_serveur ON public.candidatures',
    'DROP FUNCTION IF EXISTS private.fn_trg_candidature_date_serveur()',
  ]);
});

test('dump versionné : état d\'avant ou état de la migration, pour les droits et le déclencheur à la fois', () => {
  const dump = lire('supabase/schema/public.sql');
  const droits = table => {
    const lignes = dump.split('\n').filter(l => l.endsWith(`ON TABLE "public"."${table}" TO "authenticated";`));
    assert.equal(lignes.length, 1, `${table} : une ligne de droits pour authenticated`);
    return /^GRANT ([A-Z,]+) ON/.exec(lignes[0])[1].split(',');
  };
  const declencheur = dump.includes('CREATE OR REPLACE TRIGGER "trg_00_candidature_date_serveur" BEFORE INSERT OR UPDATE OF "cree_le" ON "public"."candidatures" FOR EACH ROW EXECUTE FUNCTION "private"."fn_trg_candidature_date_serveur"();');
  const avecUpdate = ['notations_missions', 'paiements_soignant', 'scans_pointage'].filter(t => droits(t).includes('UPDATE'));
  const auditInsert = droits('journaux_audit').includes('INSERT');
  if (!declencheur) {
    assert.equal(avecUpdate.length, 3, 'dump d\'avant : UPDATE encore accordé');
    assert.ok(auditInsert, 'dump d\'avant : INSERT du journal encore accordé');
  } else {
    assert.deepEqual(avecUpdate, [], 'dump d\'après : plus aucun UPDATE sur les trois tables');
    assert.equal(auditInsert, false, 'dump d\'après : plus d\'INSERT sur le journal');
  }
  assert.deepEqual(droits('candidatures'), ['SELECT', 'INSERT', 'UPDATE']);
});

// ── Écritures des clients ────────────────────────────────────────────────────

/**
 * Écritures Supabase d'un fichier source (JS/TS ou Swift) : chaque `.insert(`, `.upsert(`, `.update(`, `.delete(` chaîné
 * (après `)` ou en début de ligne) est rattaché au dernier `.from(...)` qui le précède. La table est le littéral, ou la
 * constante du même fichier (`static let table = "x"`, `const TABLE = 'x'`) ; `table: null` si elle n'est pas résolue.
 * `.storage.from(...)` (fichiers) est ignoré.
 */
export function ecrituresClients(texte) {
  const constantes = new Map();
  for (const c of texte.matchAll(/\b(?:let|var|const)\s+([A-Za-z_]\w*)\s*(?::\s*[\w.]+)?\s*=\s*["'`]([a-z_]+)["'`]/g)) {
    if (!constantes.has(c[1])) constantes.set(c[1], c[2]);
    else if (constantes.get(c[1]) !== c[2]) constantes.set(c[1], null);
  }
  const froms = [];
  for (const f of texte.matchAll(/\.from\(\s*([^()]*?)\s*\)/g)) {
    if (/storage\s*$/.test(texte.slice(Math.max(0, f.index - 40), f.index))) continue;
    const arg = f[1];
    const litteral = /^["'`]([a-z_]+)["'`](?:\s+as\s+\w+)?$/.exec(arg);
    const ident = /^(?:[A-Za-z_]\w*\.)*([A-Za-z_]\w*)$/.exec(arg);
    froms.push({ fin: f.index + f[0].length, table: litteral ? litteral[1] : ident ? constantes.get(ident[1]) ?? null : null, arg });
  }
  const sortie = [];
  for (const e of texte.matchAll(/(?:\)|\n)\s*\.(insert|upsert|update|delete)\(/g)) {
    const position = e.index + e[0].length;
    const from = froms.filter(f => f.fin <= position).at(-1);
    if (!from || position - from.fin > 700) continue;
    sortie.push({ table: from.table, arg: from.arg, op: e[1], ligne: texte.slice(0, position).split('\n').length,
      corps: texte.slice(position, texte.indexOf(')', texte.indexOf('}', position)) + 1 || position + 400) });
  }
  return sortie;
}

test('analyse des clients : littéraux, constantes Swift et TypeScript, fichiers ignorés', () => {
  const swift = `struct G {
    static let table = "scans_pointage"
    static let bucket = "documents"
    func f() async throws {
        try await client.from(Self.table)
            .update(["valide_par_etab": true])
            .eq("id", value: id)
        try await client.storage.from(Self.bucket).upload(path: p, file: d)
        vues.insert(id)
    }
}`;
  assert.deepEqual(ecrituresClients(swift).map(({ table, op }) => [table, op]), [['scans_pointage', 'update']]);
  const ts = `const TABLE = 'journaux_audit';
await supabase.from(TABLE).insert({ action: 'X' });
await supabase.from('candidatures' as any).insert({ statut: 'PROPOSEE' }).select('id').maybeSingle();
await supabase.from(nomDynamique).update({ a: 1 });`;
  assert.deepEqual(ecrituresClients(ts).map(({ table, op }) => [table, op]),
    [['journaux_audit', 'insert'], ['candidatures', 'insert'], [null, 'update']]);
});

const fichiers = (dossier, filtre) => {
  const sortie = [];
  const parcourir = d => {
    for (const nom of readdirSync(d)) {
      const chemin = join(d, nom);
      if (nom === 'node_modules' || nom.startsWith('.')) continue;
      if (statSync(chemin).isDirectory()) parcourir(chemin);
      else if (filtre(chemin)) sortie.push(chemin);
    }
  };
  parcourir(join(RACINE, dossier));
  return sortie;
};
const horsTests = chemin => !/\/(Tests|[A-Za-z]+Tests|[A-Za-z]+UITests)\//.test(chemin) && !/Tests?\.swift$/.test(chemin);

test('clients : aucune écriture directe dans les tables fermées ; candidatures sans date posée par le client', () => {
  const sources = [...fichiers('src', c => /\.(ts|tsx)$/.test(c) && !/\.test\.tsx?$/.test(c)),
    ...fichiers('ios-native', c => c.endsWith('.swift') && horsTests(relative(RACINE, c)))];
  assert.ok(sources.some(c => c.includes('/ios-native/Jolene/')) && sources.some(c => c.includes('/ios-native/Packages/')),
    'toute l\'application iOS est lue, pas seulement les paquets');
  const fermees = [];
  const nonResolues = [];
  const candidatures = [];
  for (const f of sources) {
    for (const e of ecrituresClients(readFileSync(f, 'utf8'))) {
      const ou = `${relative(RACINE, f)}:${e.ligne}`;
      if (e.table === null) nonResolues.push(`${ou} from(${e.arg}).${e.op}`);
      else if (FERMEES[e.table]?.includes(e.op)) fermees.push(`${ou} ${e.table}.${e.op}`);
      if (e.table === 'candidatures') candidatures.push({ ou, ...e });
    }
  }
  assert.deepEqual(fermees, [], 'écriture directe d\'un client dans une table fermée');
  assert.deepEqual(nonResolues, [], 'écriture vers une table non résolue : la désigner par un littéral ou une constante du fichier');
  assert.deepEqual(candidatures.map(c => `${c.ou.replace(/:\d+$/, '')} ${c.op}`).sort(), [
    'src/pages/DetailMission.tsx insert', 'src/pages/DetailMission.tsx update', 'src/pages/MesFavorisEtablissement.tsx insert',
  ], 'écritures directes de candidatures attendues (invitation et relance d\'une proposition par l\'établissement)');
  for (const c of candidatures) assert.doesNotMatch(c.corps, /cree_le/, `${c.ou} : date de création posée par le client`);
});

test('suites SQL du staging : écritures de ces tables sous authenticated connues et cohérentes avec la règle', () => {
  const motif = /(insert\s+into|update)\s+(public\.)?"?(notations_missions|paiements_soignant|scans_pointage|journaux_audit|candidatures)\b/i;
  const trouvees = [];
  for (const f of [...fichiers('tests/security', c => c.endsWith('.sql')), ...fichiers('tests/admin', c => c.endsWith('.sql'))]) {
    let role = '';
    readFileSync(f, 'utf8').split('\n').forEach((ligne, i) => {
      const r = /SET\s+(?:LOCAL\s+)?ROLE\s+"?([a-z_]+)"?/i.exec(ligne);
      if (r) role = r[1];
      if (/RESET\s+ROLE/i.test(ligne)) role = '';
      if (role === 'authenticated' && motif.test(ligne)) trouvees.push([relative(RACINE, f), i + 1, ligne]);
    });
  }
  assert.deepEqual([...new Set(trouvees.map(([f]) => f))].sort(), [
    'tests/security/admin-suspension-auth.test.sql', 'tests/security/notation-anonymisation-compte.test.sql',
    'tests/security/paiements-liberaux-facture.test.sql',
  ]);
  // Aucune n'écrit le journal ni ne pose la date d'une candidature ; les seules modifications attendent un refus.
  assert.deepEqual(trouvees.filter(([, , l]) => /journaux_audit|cree_le/i.test(l)), []);
  const modifications = trouvees.filter(([, , l]) => /\bupdate\b/i.test(l)).map(([f]) => f);
  assert.deepEqual(modifications.sort(), ['tests/security/notation-anonymisation-compte.test.sql', 'tests/security/paiements-liberaux-facture.test.sql']);
  const anonymisation = lire('tests/security/notation-anonymisation-compte.test.sql');
  const blocNotation = anonymisation.slice(anonymisation.indexOf('UPDATE public.notations_missions SET notateur_id=NULL'));
  assert.match(blocNotation.slice(0, 400), /EXCEPTION WHEN insufficient_privilege THEN/);
  const paiements = lire('tests/security/paiements-liberaux-facture.test.sql');
  // Deux boucles : refus par le droit de table pour un compte connecté, puis déclencheur d'immuabilité sous service.
  const debut = paiements.indexOf("EXECUTE format('UPDATE public.paiements_soignant");
  const second = paiements.indexOf("EXECUTE format('UPDATE public.paiements_soignant", debut + 1);
  assert.ok(debut > 0 && second > debut);
  const compte = paiements.slice(debut, second);
  assert.match(compte, /EXCEPTION WHEN insufficient_privilege THEN NULL; END;/);
  assert.doesNotMatch(compte, /check_violation/);
  assert.match(compte, /EXECUTE 'RESET ROLE';[\s\S]*'request\.jwt\.claim\.role','service_role'/);
  const service = paiements.slice(second, second + 1200);
  assert.match(service, /EXCEPTION WHEN check_violation THEN IF SQLERRM<>'PAIEMENT_FINANCIER_IMMUABLE' THEN RAISE; END IF; END;/);
  assert.doesNotMatch(service.slice(0, service.indexOf('END LOOP;')), /insufficient_privilege/);
});

test('câblage : test statique et banc lancés par validate-pr, dump d\'avant épinglé', () => {
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.ok(ci.includes('run: node --test tests/node/modifications-directes-serveur.node.mjs'));
  assert.ok(ci.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE modifications_directes_banc'"));
  assert.ok(ci.includes('PGDATABASE=modifications_directes_banc node --test tests/postgres/modifications-directes-serveur.pg17.mjs'));
  const epingle = /export const DUMP_AVANT_MODIFICATIONS_DIRECTES = Object\.freeze\(\{\s*commit: '([0-9a-f]{40})'/.exec(lire('tests/postgres/schema-avant-migration.mjs'));
  assert.ok(epingle, 'dump d\'avant épinglé');
  assert.ok(ci.includes(`git fetch --no-tags --depth=1 origin ${epingle[1]}`), 'la CI récupère le commit épinglé');
  const banc = lire(BANC);
  assert.ok(banc.includes('racineAvant(DUMP_AVANT_MODIFICATIONS_DIRECTES)') && banc.includes(`'${MIGRATION}'`) && banc.includes(`'${RETOUR}'`));
});
