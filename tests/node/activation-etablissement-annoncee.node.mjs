// Activation de l'établissement annoncée (migration 20261221090000) : contrôles statiques, sans base.
//
// Corps d'avant et d'après de fn_enregistrer_parcours_inscription (empreintes du préflight), écarts limités à la
// nature TVA, nombre de RAISE et liste blanche de premier niveau inchangés (lus par check-rpc-contracts-lot3) ;
// types de notification déjà admis par le relevé ; droits et search_path des fonctions neuves ; liens vers des routes
// montées ; valeurs de nature TVA identiques au formulaire ; bancs branchés dans validate-pr. L'exécution est prouvée
// par tests/postgres/activation-etablissement-annoncee.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');
const occurrences = (texte, motif) => texte.split(motif).length - 1;

const MIGRATION = 'supabase/migrations/20261221090000_activation_etablissement_annoncee.sql';
const AVANT = 'db/activation-etablissement-annoncee/avant/fn_enregistrer_parcours_inscription.sql';
const RETOUR = 'db/activation-etablissement-annoncee/retour-arriere.sql';
const BANC = 'tests/postgres/activation-etablissement-annoncee.pg17.mjs';
const CORPS_AVANT = '264710000d64df17a90ac5ac280ab6e5';
const CORPS_APRES = '7b0fe478cf5173e369fa31dbb1f41ca1';
const migration = lire(MIGRATION);
const dump = lire('supabase/schema/public.sql');

function corps(sql, debutDefinition) {
  const i = sql.indexOf(debutDefinition);
  assert.ok(i >= 0, `${debutDefinition} absente`);
  const s = sql.indexOf('AS $function$', i) + 'AS $function$'.length;
  return sql.slice(s, sql.indexOf('$function$', s));
}
function corpsDuDump(nom) {
  const i = dump.indexOf(`CREATE OR REPLACE FUNCTION "public"."${nom}"(`);
  const suite = dump.slice(i);
  const ouverture = /\bAS\s+(\$[A-Za-z0-9_]*\$)/.exec(suite);
  const debut = ouverture.index + ouverture[0].length;
  return suite.slice(debut, suite.indexOf(ouverture[1], debut));
}

const apres = corps(migration, 'CREATE OR REPLACE FUNCTION public.fn_enregistrer_parcours_inscription(p_donnees jsonb)');
const avant = corps(lire(AVANT), 'CREATE OR REPLACE FUNCTION public.fn_enregistrer_parcours_inscription(p_donnees jsonb)');

test('brouillon : empreintes du préflight, du banc et du relevé', () => {
  assert.equal(md5(avant), CORPS_AVANT, 'définition d\'avant = corps LIVE relu');
  assert.equal(md5(apres), CORPS_APRES, 'corps de la migration');
  for (const empreinte of [CORPS_AVANT, CORPS_APRES]) assert.ok(migration.includes(`'${empreinte}'`), `préflight : ${empreinte}`);
  assert.ok(!migration.includes('@@MD5'), 'aucun gabarit laissé dans la migration');
  assert.equal(occurrences(migration, `'${CORPS_APRES}'`), 4, 'préflight (2), postcondition (2)');
  const banc = lire(BANC);
  assert.ok(banc.includes(`avant: '${CORPS_AVANT}', apres: '${CORPS_APRES}'`), 'empreintes du banc');
  // Le relevé porte le corps d'avant (re-baseline à venir) ou celui de la migration, jamais un autre.
  assert.ok([CORPS_AVANT, CORPS_APRES].includes(md5(corpsDuDump('fn_enregistrer_parcours_inscription'))));
});

test('brouillon : seuls écarts = clé natureTvaPrestation et sa validation, RAISE et liste de premier niveau inchangés', () => {
  const ajoutees = apres.split('\n').filter(l => !avant.split('\n').includes(l));
  assert.deepEqual(ajoutees, [
    "        'tauxHoraire','estUrgente','niveauUrgence','modeAttribution','contratPreference','creneaux','accepteInternes',",
    "        'natureTvaPrestation'))",
    '    -- Nature TVA : mêmes valeurs que le formulaire, jamais pour une mission salariée.',
    "    OR ((p_donnees->'missionFormulaire') ? 'natureTvaPrestation' AND (",
    "      jsonb_typeof(p_donnees#>'{missionFormulaire,natureTvaPrestation}') IS DISTINCT FROM 'string'",
    "      OR p_donnees#>>'{missionFormulaire,natureTvaPrestation}' NOT IN ('SOIN_THERAPEUTIQUE_EXONERE','PRESTATION_TAXABLE')",
    "      OR p_donnees#>>'{missionFormulaire,contratPreference}' IS NOT DISTINCT FROM 'SALARIE'))",
  ]);
  assert.equal(occurrences(apres, 'RAISE EXCEPTION'), 6, 'six RAISE (check-rpc-contracts-lot3)');
  assert.equal(occurrences(avant, 'RAISE EXCEPTION'), 6);
  const liste = sql => sql.match(/WHERE k NOT IN \(([\s\S]*?)\)\) THEN RAISE EXCEPTION 'Champ non autorisé/)[1];
  assert.equal(liste(apres), liste(avant), 'liste blanche de premier niveau inchangée (30 clés)');
});

test('nature TVA : mêmes valeurs que le formulaire et le type du récapitulatif', () => {
  const type = lire('src/components/mission/ModalRecapMission.tsx').match(/export type NatureTvaPrestation =([\s\S]*?);/)[1];
  const valeurs = [...type.matchAll(/'([A-Z_]+)'/g)].map(m => m[1]).sort();
  assert.deepEqual(valeurs, ['PRESTATION_TAXABLE', 'SOIN_THERAPEUTIQUE_EXONERE']);
  assert.ok(apres.includes(`NOT IN ('${valeurs[1]}','${valeurs[0]}')`));
  const form = lire('src/components/FormulaireMission.tsx');
  assert.ok(form.includes("if (f.contratPreference !== 'SALARIE' && ['SOIN_THERAPEUTIQUE_EXONERE', 'PRESTATION_TAXABLE'].includes(f.natureTvaPrestation)) setNatureTvaPrestation(f.natureTvaPrestation);"),
    'restauration à la reprise, même validation');
  assert.ok(form.includes("contratPreference, ...(contratPreference !== 'SALARIE' && natureTvaPrestation ? { natureTvaPrestation } : {}),"),
    'envoi dans le brouillon, jamais pour une mission salariée');
});

test('annonces : types déjà admis par le relevé, aucune contrainte modifiée', () => {
  const check = dump.match(/CONSTRAINT "notifications_type_check" CHECK \(([^\n]*)\)/)[1];
  for (const type of ['DOCUMENT_VERIFIE', 'DOCUMENT_REJETE', 'SYSTEM']) {
    assert.ok(check.includes(`'${type}'::"text"`), `${type} admis`);
    assert.ok(migration.includes(`'${type}'`), `${type} utilisé`);
  }
  assert.doesNotMatch(migration, /ALTER TABLE[^;]*(DROP|ADD) CONSTRAINT/i, 'aucune contrainte touchée');
  assert.doesNotMatch(migration, /\b(DROP TABLE|TRUNCATE|DELETE FROM|DROP COLUMN)\b/i, 'aucune opération destructive');
  assert.doesNotMatch(migration, /\bemail\b|send-email|EMAIL_NOTIF/i, 'aucun e-mail');
});

test('annonces : liens vers des routes montées', () => {
  const app = lire('src/App.tsx');
  for (const lien of ['/etablissement/missions/creer', '/etablissement/activer', '/admin/verification-etablissements']) {
    assert.ok(migration.includes(`'${lien}'`), `${lien} dans la migration`);
    assert.ok(app.includes(`path="${lien}"`), `${lien} monté dans App.tsx`);
  }
});

test('fonctions neuves : SECURITY DEFINER, search_path vide, droits retirés, inventaire', () => {
  for (const nom of ['fn_trg_annoncer_decision_etablissement', 'fn_trg_signaler_dossier_etablissement_complet']) {
    const i = migration.indexOf(`CREATE OR REPLACE FUNCTION private.${nom}()`);
    assert.ok(i >= 0, nom);
    assert.match(migration.slice(i, i + 200), /RETURNS trigger\n LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO ''\n/);
    assert.ok(migration.includes(`REVOKE ALL ON FUNCTION private.${nom}() FROM PUBLIC, anon, authenticated;`));
    assert.ok(migration.includes(`GRANT EXECUTE ON FUNCTION private.${nom}() TO service_role;`));
    assert.ok(migration.includes(`SELECT 'private.${nom}()', 'SERVICE_ONLY_REVOQUE'`), `${nom} : inventaire`);
    // Erreur avalée avec avertissement sans donnée personnelle : la décision d'un administrateur n'est jamais défaite.
    const corpsFn = corps(migration, `CREATE OR REPLACE FUNCTION private.${nom}()`);
    assert.match(corpsFn, /EXCEPTION WHEN OTHERS THEN\n(?:\s*--[^\n]*\n)?\s*RAISE WARNING '[A-Z_]+ : %', SQLSTATE;/);
  }
  // Annonce une fois par changement d'état ; signalement une fois par dossier.
  assert.match(migration, /WHEN \(OLD\.statut_verification IS DISTINCT FROM NEW\.statut_verification\n\s+AND NEW\.statut_verification IN \('VERIFIE', 'REJETE'\)\)/);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS uniq_notif_dossier_etablissement_complet\n\s+ON public\.notifications \(destinataire_id, id_ressource\)\n\s+WHERE type_ressource = 'dossier_etablissement_complet';/);
  assert.match(migration, /ON CONFLICT \(destinataire_id, id_ressource\) WHERE type_ressource = 'dossier_etablissement_complet'\n\s+DO NOTHING;/);
  // Ni motif ni identité de l'établissement dans ce qui est annoncé.
  for (const nom of ['fn_trg_annoncer_decision_etablissement', 'fn_trg_signaler_dossier_etablissement_complet']) {
    assert.doesNotMatch(corps(migration, `CREATE OR REPLACE FUNCTION private.${nom}()`), /motif_rejet|NEW\.nom|NEW\.siret|representant_(nom|prenom)/);
  }
});

test('retour arrière et bancs branchés', () => {
  const retour = lire(RETOUR);
  for (const objet of ['DROP TRIGGER IF EXISTS trg_zz_annoncer_decision_etablissement ON public.etablissements;',
    'DROP TRIGGER IF EXISTS trg_zz_signaler_dossier_etablissement_complet ON public.etablissements;',
    'DROP FUNCTION IF EXISTS private.fn_trg_annoncer_decision_etablissement();',
    'DROP FUNCTION IF EXISTS private.fn_trg_signaler_dossier_etablissement_complet();']) {
    assert.ok(retour.includes(objet), objet);
  }
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.ok(ci.includes('node --test tests/node/activation-etablissement-annoncee.node.mjs'));
  assert.ok(ci.includes('PGDATABASE=activation_etablissement_banc node --test tests/postgres/activation-etablissement-annoncee.pg17.mjs'));
  assert.ok(ci.includes("psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE activation_etablissement_banc'"));
});
