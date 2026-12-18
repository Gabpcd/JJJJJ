// Écritures réservées aux fonctions serveur (migration 20261217230000).
//
// Contrôles statiques, sans base ni réseau : la migration retire le seul droit INSERT de authenticated sur sept tables
// et restreint la politique d'insertion des candidatures à l'invitation par un établissement (PROPOSEE, colonnes de
// traitement vides) et à l'administration ; rien d'autre (aucune fonction, aucun GRANT, aucune suppression d'objet).
// Le retour arrière rend exactement l'état d'avant ; le dump versionné porte l'état d'avant ou celui de la migration ;
// aucun client n'écrit directement dans les sept tables, et les seules créations directes de candidatures sont les
// invitations d'établissement attendues ; les suites SQL du staging qui écrivent ces tables sous authenticated restent
// cohérentes. L'exécution est prouvée par tests/postgres/ecritures-directes-serveur.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');

const VERSION = '20261217230000';
const MIGRATION = `supabase/migrations/${VERSION}_ecritures_directes_reservees_serveur.sql`;
const RETOUR = 'db/ecritures-directes-serveur/avant/droits_et_politique.sql';
const BANC = 'tests/postgres/ecritures-directes-serveur.pg17.mjs';
const TABLES = ['presences', 'pauses_presence', 'scans_pointage', 'notations_missions', 'parrainages_etablissements',
  'reclamations', 'reclamations_scoring'];
const POLITIQUE_AVANT = '81186cc3ab20bfd43a9d295309c3ba93';
const POLITIQUE_APRES = 'b2942de9a26801e1baaf239f0c6f7aaa';
// Texte rendu par pg_get_expr (search_path public) après la migration, relu sur le banc PostgreSQL 17.
const DEPARSE_APRES = "(( SELECT est_admin() AS est_admin) OR ((statut = 'PROPOSEE'::text) AND (acceptee_a IS NULL) AND (traite_le IS NULL) AND (motif_refus IS NULL) AND (type_contrat_choisi IS NULL) AND (EXISTS ( SELECT 1\n   FROM missions m\n  WHERE ((m.id = candidatures.mission_id) AND (m.etablissement_id = ( SELECT mon_etablissement_id() AS mon_etablissement_id)) AND private.fn_comptes_meme_cohorte_test(candidatures.soignant_id, m.etablissement_id) AND ( SELECT fn_a_permission_etablissement('candidatures'::text, m.etablissement_id) AS fn_a_permission_etablissement))))))";
const REVOCATION = `REVOKE INSERT ON TABLE public.presences, public.pauses_presence, public.scans_pointage,
  public.notations_missions, public.parrainages_etablissements, public.reclamations,
  public.reclamations_scoring FROM authenticated;`;

const migration = lire(MIGRATION);
const sansCommentaires = sql => sql.replace(/--[^\n]*/g, '');
/** Expression WITH CHECK d'une instruction, rendue comme pg_get_expr (sans guillemets ni préfixe public.). */
const expressionNormalisee = instruction => instruction.slice(instruction.indexOf('WITH CHECK (') + 'WITH CHECK ('.length)
  .replace(/\)\s*;?\s*$/, '').replaceAll('"', '').replaceAll('public.', '');

function politiqueDuDump(dump) {
  const debut = dump.indexOf('CREATE POLICY "pol_cand_insert" ON "public"."candidatures"');
  assert.ok(debut >= 0, 'politique pol_cand_insert absente du dump');
  return dump.slice(debut, dump.indexOf(';\n', debut) + 1);
}
const droitsDuDump = (dump, table) => {
  const lignes = dump.split('\n').filter(l => l.endsWith(`ON TABLE "public"."${table}" TO "authenticated";`));
  assert.equal(lignes.length, 1, `${table} : une ligne de droits pour authenticated`);
  return lignes[0];
};

test('migration : un préflight, un seul REVOKE, une seule politique modifiée, une post-condition ; rien d\'autre', () => {
  assert.ok(VERSION > '20261217100000' && VERSION < '20261218000000', 'horodatage dans la fenêtre prévue');
  const sql = sansCommentaires(migration);
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT)\s*;/im, 'pas de BEGIN/COMMIT internes');
  assert.doesNotMatch(sql, /\b(GRANT|DROP|CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|POLICY|TRIGGER|TABLE)|TRUNCATE|DELETE\s+FROM|UPDATE\s+public\.)/i);
  assert.equal(sql.split('REVOKE').length - 1, 1);
  assert.ok(migration.includes(REVOCATION), 'REVOKE attendu (sept tables, authenticated seulement)');
  assert.equal(sql.split('ALTER POLICY').length - 1, 1);
  assert.equal((sql.match(/^DO \$ecritures_(preflight|postcondition)\$$/gm) ?? []).join(','), 'DO $ecritures_preflight$,DO $ecritures_postcondition$');
  // Ordre : préflight, REVOKE, ALTER POLICY, post-condition.
  const positions = ['DO $ecritures_preflight$', 'REVOKE INSERT', 'ALTER POLICY "pol_cand_insert"', 'DO $ecritures_postcondition$'].map(m => sql.indexOf(m));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  assert.ok(positions.every(p => p >= 0));

  const alter = sql.slice(sql.indexOf('ALTER POLICY'), sql.indexOf(');', sql.indexOf('ALTER POLICY')) + 2);
  assert.match(alter, /^ALTER POLICY "pol_cand_insert" ON "public"\."candidatures" WITH CHECK \(/);
  assert.equal(md5(DEPARSE_APRES), POLITIQUE_APRES, 'texte rendu après la migration et empreinte du banc');
  // Le texte de la migration, normalisé, donne le texte rendu (aux parenthèses près ajoutées par le rendu).
  const sansParentheses = t => t.replace(/[()\s]/g, '');
  assert.equal(sansParentheses(expressionNormalisee(alter)), sansParentheses(DEPARSE_APRES));
  assert.doesNotMatch(alter, /"soignant_id" = \( SELECT "auth"\."uid"\(\)/, 'plus de branche de création par le soignant');
  for (const attendu of ["\"statut\" = 'PROPOSEE'", '"acceptee_a" IS NULL', '"traite_le" IS NULL', '"motif_refus" IS NULL',
    '"type_contrat_choisi" IS NULL', "fn_a_permission_etablissement\"('candidatures'", 'fn_comptes_meme_cohorte_test"("candidatures"."soignant_id"',
    'SELECT "public"."est_admin"()']) assert.ok(alter.includes(attendu), `politique : ${attendu}`);

  // Préflight et post-condition : empreintes de la politique, droits par table, écrivains SECURITY DEFINER.
  assert.ok(migration.includes(`'${POLITIQUE_AVANT}', '${POLITIQUE_APRES}'`));
  assert.ok(migration.includes(`IF v_expr IS DISTINCT FROM '${POLITIQUE_APRES}'`));
  for (const t of [...TABLES, 'candidatures']) assert.equal(migration.split(`('${t}',`).length - 1, 2, `${t} : préflight et post-condition`);
  assert.match(migration, /IF NOT r\.prosecdef OR NOT \(r\.rolbypassrls OR r\.rolsuper\) THEN/);
  assert.equal(migration.split("set_config('search_path', 'public, extensions', true)").length - 1, 2);
});

test('retour arrière : rend le droit retiré et la politique relue en production', () => {
  const retour = sansCommentaires(lire(RETOUR));
  assert.ok(retour.includes(REVOCATION.replace('REVOKE', 'GRANT').replace('FROM authenticated', 'TO authenticated')));
  const alter = retour.slice(retour.indexOf('ALTER POLICY'));
  assert.equal(md5(expressionNormalisee(alter.trim())), POLITIQUE_AVANT, 'politique d\'avant : texte relu en production');
  assert.equal(retour.split(';').filter(s => s.trim()).length, 2, 'un GRANT et un ALTER POLICY, rien d\'autre');
});

test('dump versionné : état d\'avant ou état de la migration, pour les droits et la politique à la fois', () => {
  const dump = lire('supabase/schema/public.sql');
  const politique = md5(expressionNormalisee(politiqueDuDump(dump)));
  const droits = TABLES.map(t => droitsDuDump(dump, t));
  const avecInsert = droits.filter(l => /GRANT [A-Z,]*INSERT/.test(l)).length;
  if (politique === POLITIQUE_AVANT) {
    assert.equal(avecInsert, TABLES.length, 'dump d\'avant : les sept tables ont encore INSERT');
  } else {
    assert.equal(politique, POLITIQUE_APRES, 'politique du dump : ni celle d\'avant ni celle de la migration');
    assert.equal(avecInsert, 0, 'dump d\'après : plus aucun INSERT sur les sept tables');
  }
  assert.match(droitsDuDump(dump, 'candidatures'), /GRANT SELECT,INSERT,UPDATE ON TABLE/);
});

const fichiers = (dossier, filtre) => {
  const sortie = [];
  const parcourir = d => {
    for (const nom of readdirSync(d)) {
      const chemin = join(d, nom);
      if (nom === 'node_modules' || nom.startsWith('.')) continue;
      if (statSync(chemin).isDirectory()) parcourir(chemin);
      else if (filtre(nom)) sortie.push(chemin);
    }
  };
  parcourir(join(RACINE, dossier));
  return sortie;
};

test('clients : aucune écriture directe dans les sept tables ; candidatures créées directement = invitations PROPOSEE', () => {
  const sources = [...fichiers('src', n => /\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n)),
    ...fichiers('ios-native/Packages', n => n.endsWith('.swift') && !n.endsWith('Tests.swift')).filter(f => f.includes('/Sources/'))];
  const ecrituresTables = [];
  const insertionsCandidatures = [];
  for (const f of sources) {
    const texte = readFileSync(f, 'utf8');
    // Chaque .insert( / .upsert( est rattaché au dernier from('table') qui le précède (chaîne Supabase JS ou Swift).
    for (const m of texte.matchAll(/\.(insert|upsert)\(/g)) {
      const avant = texte.slice(Math.max(0, m.index - 600), m.index);
      const tables = [...avant.matchAll(/from\(\s*["'`]([a-z_]+)["'`]/g)];
      if (!tables.length) continue;
      const table = tables.at(-1)[1];
      const ou = `${relative(RACINE, f)}:${texte.slice(0, m.index).split('\n').length}`;
      if (TABLES.includes(table)) ecrituresTables.push(ou);
      if (table === 'candidatures') insertionsCandidatures.push([ou, texte.slice(m.index, texte.indexOf('})', m.index) + 2)]);
    }
  }
  assert.deepEqual(ecrituresTables, [], 'écriture directe d\'un client dans une table fermée');
  assert.deepEqual(insertionsCandidatures.map(([ou]) => ou.replace(/:\d+$/, '')).sort(),
    ['src/pages/MesFavorisEtablissement.tsx'],
    'création directe de candidature attendue (invitation depuis les favoris) ; la proposition depuis l\'écran de mission passe par fn_proposer_mission_soignant');
  for (const [ou, corps] of insertionsCandidatures) {
    assert.match(corps, /statut: 'PROPOSEE'/, `${ou} : invitation au statut PROPOSEE`);
    assert.doesNotMatch(corps, /acceptee_a|traite_le|motif_refus|type_contrat_choisi/, `${ou} : aucune colonne de traitement`);
  }
});

test('suites SQL du staging : écritures de ces tables sous authenticated connues et cohérentes avec la règle', () => {
  const motif = new RegExp(`(insert\\s+into|update)\\s+(public\\.)?"?(${[...TABLES, 'candidatures'].join('|')})\\b`, 'i');
  const trouvees = [];
  for (const f of [...fichiers('tests/security', n => n.endsWith('.sql')), ...fichiers('tests/admin', n => n.endsWith('.sql'))]) {
    let role = '';
    readFileSync(f, 'utf8').split('\n').forEach((ligne, i) => {
      const r = /SET\s+(?:LOCAL\s+)?ROLE\s+"?([a-z_]+)"?/i.exec(ligne);
      if (r) role = r[1];
      if (/RESET\s+ROLE/i.test(ligne)) role = '';
      if (role === 'authenticated' && motif.test(ligne)) trouvees.push(`${relative(RACINE, f)}:${i + 1}`);
    });
  }
  // Candidature d'un compte suspendu : refus attendu (insufficient_privilege), que la règle d'après renforce ;
  // notation : UPDATE (hors de ce lot), refus attendu par le déclencheur.
  assert.deepEqual(trouvees.map(t => t.replace(/:\d+$/, '')).sort(), [
    'tests/security/admin-suspension-auth.test.sql', 'tests/security/notation-anonymisation-compte.test.sql',
  ]);
  const suspension = lire('tests/security/admin-suspension-auth.test.sql');
  const bloc = suspension.slice(suspension.indexOf('INSERT INTO public.candidatures'), suspension.indexOf('INSERT INTO public.candidatures') + 400);
  assert.match(bloc, /WHEN insufficient_privilege THEN NULL;/);
});

test('câblage : test statique et banc lancés par validate-pr, dump d\'avant épinglé', () => {
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.ok(ci.includes('run: node --test tests/node/ecritures-directes-serveur.node.mjs'));
  assert.ok(ci.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE ecritures_directes_banc'"));
  assert.ok(ci.includes('PGDATABASE=ecritures_directes_banc node --test tests/postgres/ecritures-directes-serveur.pg17.mjs'));
  const epingle = /export const DUMP_AVANT_ECRITURES_DIRECTES = Object\.freeze\(\{\s*commit: '([0-9a-f]{40})'/.exec(lire('tests/postgres/schema-avant-migration.mjs'));
  assert.ok(epingle, 'dump d\'avant épinglé');
  assert.ok(ci.includes(`git fetch --no-tags --depth=1 origin ${epingle[1]}`), 'la CI récupère le commit épinglé');
  const banc = lire(BANC);
  assert.ok(banc.includes('racineAvant(DUMP_AVANT_ECRITURES_DIRECTES)') && banc.includes(`'${MIGRATION}'`) && banc.includes(`'${RETOUR}'`));
  assert.ok(banc.includes(`'${POLITIQUE_AVANT}'`) && banc.includes(`'${POLITIQUE_APRES}'`));
});
