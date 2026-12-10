// Écart connu verrouillé : la garde de reprise de la recette honoraires STAGE existe sur le
// staging mais sa définition n'est écrite nulle part. Tant qu'elle n'a pas été lue, le script
// versionné ne doit pas la contenir (ce serait une définition inventée) et la doc doit dire
// l'écart et renvoyer à la requête de lecture. Ce test ne lit ni le staging ni le réseau.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lire = chemin => readFileSync(new URL(`../../${chemin}`, import.meta.url), 'utf8');
const script = lire('scripts/ci/honoraires-staging-test.sql');
const doc = lire('docs/recette-honoraires-staging-test.md');
const lecture = lire('docs/recettes/2026-12-10-lecture-garde-reprise-honoraires.sql');
const banc = lire('tests/security/honoraires-staging-test-isolated.test.sql');
const NON_VERSIONNES = ['fn_honoraires_test_reprise_unique', 'honoraires_test_reprise_unique',
  'honoraires_test_mission_reserved', 'honoraires_test_mission_single_successor'];
const sansCommentaires = sql => sql.replace(/--[^\n]*/g, '');

test('la requête de lecture est une seule transaction READ ONLY annulée, sans écriture', () => {
  const sql = sansCommentaires(lecture).trim();
  assert.ok(sql.startsWith('BEGIN READ ONLY;'));
  assert.ok(sql.endsWith('ROLLBACK;'));
  assert.equal(sql.match(/;/g).length, 3, 'BEGIN, un seul SELECT, ROLLBACK');
  assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|COMMIT|COPY|CALL|DO|SET|EXECUTE)\b/i);
  // Du Vault, seule une comparaison booléenne sort ; aucune ligne de la table n'est lue.
  assert.match(sql, /count\(\*\) = 1 AND bool_and\(btrim\(decrypted_secret\) = 'https:\/\/mejpriaetwgtcstbgfid\.supabase\.co'\)/);
  assert.equal(sql.match(/\bdecrypted_secret\b/g).length, 1);
  assert.match(sql, /'lignes', \(SELECT count\(\*\) FROM private\.honoraires_test_capacities\)/);
  assert.equal(sql.match(/FROM private\.honoraires_test_capacities\b/g).length, 1);
});

test('la lecture couvre les objets non versionnés et ceux du script, pour les comparer', () => {
  for (const nom of ['fn_honoraires_test_reprise_unique', 'fn_honoraires_test_immutable', 'fn_demande_honoraires_recette']) {
    assert.ok(sansCommentaires(lecture).includes(`'${nom}'`), nom);
  }
  for (const lecteur of ['pg_get_functiondef', 'pg_get_triggerdef', 'pg_get_indexdef', 'pg_get_constraintdef', 'pg_get_expr(o.polqual', 'pg_get_expr(o.polwithcheck']) {
    assert.ok(lecture.includes(lecteur), lecteur);
  }
  // Une fonction d'aide au nom inconnu ne doit pas échapper à la lecture : motif de nom et fonctions des triggers de la table.
  const sql = sansCommentaires(lecture);
  assert.match(sql, /strpos\(p\.proname, 'honoraires_test'\) > 0/);
  // pg_get_functiondef refuse un agrégat : sans ce filtre, un agrégat au motif ferait échouer toute la lecture.
  assert.match(sql, /WHERE p\.prokind <> 'a' AND \(\(n\.nspname, p\.proname\) IN \(/);
  assert.match(sql, /p\.oid IN \(SELECT t\.tgfoid FROM pg_trigger t\s+WHERE t\.tgrelid = 'private\.honoraires_test_capacities'::regclass AND NOT t\.tgisinternal\)/);
});

test('hors staging, la lecture ne rend aucune définition', () => {
  const sql = sansCommentaires(lecture).trim();
  // Le booléen du projet commande tout le résultat : un seul objet de refus sinon.
  assert.match(sql, /SELECT jsonb_pretty\(CASE WHEN projet\.staging IS NOT TRUE THEN jsonb_build_object\('refus', 'LECTURE_HORS_STAGING'\)\s+ELSE jsonb_build_object\(/);
  assert.match(sql, /\) END\) AS garde_reprise_honoraires\s+FROM projet;\s+ROLLBACK;$/);
  assert.equal(sql.match(/\bCASE WHEN projet\.staging\b/g).length, 1);
  assert.ok(sql.indexOf('pg_get_functiondef') > sql.indexOf('ELSE jsonb_build_object('));
});

test('tant que la définition n’a pas été lue, le script et le banc ne la contiennent pas et la doc dit l’écart', () => {
  // Versionner la garde lue sur le staging : retirer ce test-ci avec la section de doc, dans la même PR.
  for (const nom of NON_VERSIONNES) {
    assert.ok(!script.includes(nom), `${nom} dans le script versionné : définition lue sur le staging ? Mettre la doc à jour.`);
    assert.ok(!banc.includes(nom), `${nom} dans le banc isolé`);
    assert.ok(doc.includes(`${nom}\``), `${nom} absent de la doc de l'écart`);
  }
  assert.match(doc, /## Écart connu : garde de reprise non versionnée/);
  assert.match(doc, /\*\*Leur définition exacte n'est écrite nulle part\.\*\*/);
  assert.ok(doc.includes('docs/recettes/2026-12-10-lecture-garde-reprise-honoraires.sql'));
  // Le précédent versionné reste en place : c'est là que la garde lue devra être portée.
  assert.match(script, /CREATE TRIGGER honoraires_test_immutable BEFORE UPDATE OR DELETE ON private\.honoraires_test_capacities/);
  assert.match(script, /mission_id uuid NOT NULL UNIQUE REFERENCES public\.missions\(id\)/);
});
