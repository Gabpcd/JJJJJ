// Exclusions posées côté établissement : l'auteur est l'établissement (migration 20261215150000) — preuve en exécution.
//
// Schéma du dépôt épinglé AVANT 20261215130000 (dump de main au 15/12/2026, DUMP_AVANT_CONTROLES_ACCES), puis
// 20261215130000 telle quelle (état de départ de cette migration), puis 20261215150000 telle quelle. Chaque parcours
// tourne dans une transaction annulée ; chaque étape s'exécute sous le rôle `authenticated` et le JWT de son compte.
//
// Prouvé ici :
//   1. constat avant (après 20261215130000) : l'exclusion posée par un membre RH porte l'identifiant du membre et reste
//      sans effet sur fn_est_exclu ; un membre « pointage seul » en pose une ; un autre membre ne la voit pas ;
//   2. préflight : corps inattendu, inventaire inattendu, ou 20261215130000 non appliquée (droit INSERT présent)
//      arrêtent la migration avant toute écriture ;
//   3. normalisation des lignes existantes : ligne d'un membre d'un seul établissement normalisée, doublon évité (la
//      plus ancienne seulement), membre de deux établissements, ancien membre et ligne d'un membre qui doublerait une
//      ligne de l'établissement laissés tels quels ; lignes du compte propriétaire et des soignants inchangées ; l'auteur
//      d'une ligne laissée telle quelle la retire encore ;
//   4. après : exclusion d'un membre RH effective (auteur = établissement, audit = compte du membre), doublon refusé au
//      second membre et au compte propriétaire ; membres « pointage seul » et « lecture seule » refusés (« Accès
//      refusé ») ; compte propriétaire inchangé ; soignant inchangé ; retrait par un autre membre habilité, refusé à un
//      membre non habilité, introuvable pour un tiers ; lecture par les membres habilités (RH, lecture seule) et le
//      soignant exclu, pas par le membre « pointage seul », ni par un tiers, ni par un autre soignant ;
//   5. corps attendus, attributs inchangés, inventaire à jour, politique d'insertion supprimée, droits de table
//      inchangés ; rejeu sans effet ; retour arrière (db/exclusions-auteur-etablissement/avant/) ; aucun résidu.
//
// Non prouvé ici : le schéma réel (production), relu après déploiement ; l'écran (preuve Playwright à réponses
// simulées de e2e/recette-complete-etablissement.spec.ts).
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/exclusions-auteur-etablissement.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { charger, moteurPglite, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_CONTROLES_ACCES, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION_PRECEDENTE = 'supabase/migrations/20261215130000_controles_acces_detail_score_et_exclusion.sql';
export const MIGRATION = 'supabase/migrations/20261215150000_exclusions_auteur_etablissement.sql';
export const BASE_CI = 'exclusions_auteur_banc';
export const DOSSIER_AVANT = 'db/exclusions-auteur-etablissement/avant';
export const FONCTIONS = Object.freeze([
  { signature: 'fn_exclure_utilisateur(uuid,text,text)', nom: 'fn_exclure_utilisateur',
    avant: '55fc2afa50e9fd86977552a94a374d6a', apres: '0a71e636df2de93b012a830babaa4a3c' },
  { signature: 'fn_retirer_exclusion(uuid)', nom: 'fn_retirer_exclusion',
    avant: '99f8949ca6d96f73c99c5fc8e55cbf41', apres: '8604e8e522dba7bb878b041d36dc9d0e' },
]);

const id = n => `e7c1a500-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ETAB = id(1);            // établissement ; compte propriétaire historique (identifiant de compte = établissement)
const ETAB_TIERS = id(2);      // autre établissement (compte propriétaire), sans lien
const MEMBRE_RH = id(3);       // membre RH de ETAB (pas le compte propriétaire)
const MEMBRE_RH2 = id(4);      // second membre RH de ETAB
const POINTAGE_SEUL = id(5);   // membre « pointage seul » de ETAB
const LECTURE_SEULE = id(6);   // membre « lecture seule » de ETAB
const MULTI = id(7);           // membre RH de ETAB et de ETAB_TIERS
const EX_MEMBRE = id(8);       // ancien membre (inactif) de ETAB
const SOIGNANT_A = id(9);
const SOIGNANT_B = id(10);

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

/** Inventaire SECURITY DEFINER (données absentes d'un dump de schéma) : lignes alignées sur les corps chargés. */
const INVENTAIRE = `
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT v.signature, 'RPC_UTILISATEUR_AUTH_INTERNE', md5(p.prosrc), 'Banc : ligne alignée sur le corps LIVE', '2026-07-29T15:37:25Z'
  FROM (VALUES ('fn_exclure_utilisateur(uuid,text,text)'), ('fn_soignant_score_breakdown(uuid)'), ('fn_retirer_exclusion(uuid)')) v(signature)
  JOIN pg_proc p ON p.oid = to_regprocedure('public.' || v.signature)
ON CONFLICT DO NOTHING;`;

const compteAuth = (compte, role) => `('${compte}', '00000000-0000-0000-0000-000000000000', 'banc-exclusions-${compte.slice(-2)}@example.invalid',
        'authenticated', 'authenticated', '${JSON.stringify({ role })}', now())`;

/** Comptes, deux établissements, leurs membres, deux soignants. */
const FIXTURES = `
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at)
VALUES ${[[ETAB, 'ADMIN_ETABLISSEMENT'], [ETAB_TIERS, 'ADMIN_ETABLISSEMENT'], [MEMBRE_RH, 'ADMIN_ETABLISSEMENT'],
    [MEMBRE_RH2, 'ADMIN_ETABLISSEMENT'], [POINTAGE_SEUL, 'ADMIN_ETABLISSEMENT'], [LECTURE_SEULE, 'ADMIN_ETABLISSEMENT'],
    [MULTI, 'ADMIN_ETABLISSEMENT'], [EX_MEMBRE, 'ADMIN_ETABLISSEMENT'], [SOIGNANT_A, 'SOIGNANT'], [SOIGNANT_B, 'SOIGNANT']]
    .map(([compte, role]) => compteAuth(compte, role)).join(',\n       ')};
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test)
VALUES ('${ETAB}', 'Banc exclusions', '99195000000201', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001', 'banc-exclusions-01@example.invalid', false),
       ('${ETAB_TIERS}', 'Banc exclusions tiers', '99195000000202', 'CLINIQUE_PRIVEE', '2 rue du Banc', 'Paris', '75001', 'banc-exclusions-02@example.invalid', false);
INSERT INTO public.soignants (id, prenom, nom, email, profession, est_compte_test, date_naissance)
VALUES ('${SOIGNANT_A}', 'BancA', 'Exclusions', 'banc-exclusions-09@example.invalid', 'IDE', false, date '1990-01-15'),
       ('${SOIGNANT_B}', 'BancB', 'Exclusions', 'banc-exclusions-10@example.invalid', 'IDE', false, date '1991-02-16');
-- Appartenances posées sans leurs déclencheurs (garde RBAC de l'équipe) : le banc ne prouve que la migration.
SET LOCAL session_replication_role = replica;
INSERT INTO public.membres_etablissement (etablissement_id, user_id, role, actif)
VALUES ('${ETAB}', '${MEMBRE_RH}', 'RH', true), ('${ETAB}', '${MEMBRE_RH2}', 'RH', true),
       ('${ETAB}', '${POINTAGE_SEUL}', 'POINTAGE_ONLY', true), ('${ETAB}', '${LECTURE_SEULE}', 'LECTURE_SEULE', true),
       ('${ETAB}', '${MULTI}', 'RH', true), ('${ETAB_TIERS}', '${MULTI}', 'RH', true),
       ('${ETAB}', '${EX_MEMBRE}', 'RH', false);
SET LOCAL session_replication_role = origin;`;

/** Étape exécutée sous `compte` (rôle authenticated, RLS active) ; son résultat texte est rangé dans banc.<cle>. */
const sous = (compte, cle, sql) => `
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '${compte}', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', '{"sub":"${compte}","role":"authenticated"}', true);
SET LOCAL row_security = on; -- le chargement du dump pose row_security = off dans la session PGlite
SET LOCAL ROLE authenticated;
SELECT set_config('banc.${cle}', coalesce((${sql})::text, 'NULL'), true);
RESET ROLE;`;
/** Étape hors du rôle authenticated (lecture de contrôle). */
const hors = (cle, sql) => `
RESET ROLE;
SELECT set_config('banc.${cle}', coalesce((${sql})::text, 'NULL'), true);`;

const exclure = (compte, cle, cible, type) => sous(compte, cle, `public.fn_exclure_utilisateur('${cible}', '${type}', 'banc') ->> 'error'`);
const retirer = (compte, cle, cible) => sous(compte, cle, `public.fn_retirer_exclusion('${cible}') ->> 'error'`);
const lues = (compte, cle) => sous(compte, cle, `(SELECT count(*) FROM public.exclusions)`);
const estExclu = (cle, soignant, etab) => hors(cle, `public.fn_est_exclu('${soignant}', '${etab}')`);
const auteurs = cle => hors(cle, `(SELECT string_agg(e.type_exclu_par || ':' || right(e.exclu_par::text, 2) || '>' || right(e.exclu_id::text, 2), ','
    ORDER BY e.type_exclu_par, e.exclu_par, e.exclu_id) FROM public.exclusions e WHERE e.exclu_id::text LIKE 'e7c1a500%')`);

/** Une transaction annulée : fixtures, puis les étapes ; rend { cle: texte } (« NULL » pour un succès sans erreur). */
const scenario = (etapes, prealable = '') => `
BEGIN;
${FIXTURES}
${prealable}
${etapes.join('\n')}
SELECT ${etapes.map(e => /set_config\('banc\.([a-z0-9_]+)'/.exec(e)[1]).map(c => `current_setting('banc.${c}') AS ${c}`).join(', ')};`;

const ETAT = `SELECT p.proname AS nom, md5(p.prosrc) AS corps,
  md5(concat_ws('|', pg_get_userbyid(p.proowner), p.prolang::text, p.prosecdef::text, p.provolatile::text, p.proparallel::text,
    p.proleakproof::text, p.proisstrict::text, p.proretset::text, p.prokind::text, p.procost::text, p.prorows::text,
    format_type(p.prorettype, NULL), pg_get_function_identity_arguments(p.oid), pg_get_function_arguments(p.oid),
    coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''))) AS attributs,
  (SELECT i.definition_md5 = md5(p.prosrc) FROM private.security_definer_inventory i
    WHERE to_regprocedure('public.' || i.signature) = p.oid) AS inventaire_aligne
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname IN (${FONCTIONS.map(f => `'${f.nom}'`).join(', ')})
 ORDER BY p.proname`;

const POLITIQUES = `SELECT string_agg(polname || ':' || polcmd::text, ',' ORDER BY polname) AS politiques,
  (SELECT string_agg(d, '+' ORDER BY d) FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) d
    WHERE has_table_privilege('authenticated', 'public.exclusions', d)) AS droits
  FROM pg_policy WHERE polrelid = 'public.exclusions'::regclass;`;

const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'e7c1a500%') AS comptes,
  (SELECT count(*)::int FROM public.membres_etablissement WHERE user_id::text LIKE 'e7c1a500%') AS membres,
  (SELECT count(*)::int FROM public.exclusions WHERE exclu_par::text LIKE 'e7c1a500%' OR exclu_id::text LIKE 'e7c1a500%') AS exclusions;`;

// Lignes existantes avant la migration (écrites hors du rôle authenticated, comme une ligne historique).
const r2 = v => v.slice(-2);
const LIGNES_HISTORIQUES = `
INSERT INTO public.exclusions (exclu_par, exclu_id, type_exclu_par, motif, cree_le) VALUES
  ('${MEMBRE_RH}', '${SOIGNANT_A}', 'ETABLISSEMENT', 'banc', '2026-12-01'),     -- normalisée vers ETAB
  ('${MEMBRE_RH2}', '${SOIGNANT_A}', 'ETABLISSEMENT', 'banc', '2026-12-02'),    -- doublerait la précédente : laissée
  ('${MULTI}', '${SOIGNANT_B}', 'ETABLISSEMENT', 'banc', '2026-12-03'),         -- deux établissements : laissée
  ('${EX_MEMBRE}', '${SOIGNANT_A}', 'ETABLISSEMENT', 'banc', '2026-12-04'),     -- ancien membre : laissée
  ('${ETAB}', '${SOIGNANT_B}', 'ETABLISSEMENT', 'banc', '2026-12-05'),          -- compte propriétaire : inchangée
  ('${POINTAGE_SEUL}', '${SOIGNANT_B}', 'ETABLISSEMENT', 'banc', '2026-12-06'), -- doublerait la précédente : laissée
  ('${SOIGNANT_A}', '${ETAB}', 'SOIGNANT', 'banc', '2026-12-07');               -- soignant : inchangée`;

test('exclusions posées côté établissement : défaut reproduit, auteur = établissement après la migration', { timeout: 900_000 }, async () => {
  const m = await moteur();
  const executer = m.executer;
  const un = async sql => {
    try {
      const [ligne] = await executer(sql);
      return ligne;
    } finally {
      await executer('ROLLBACK;').catch(() => {});
    }
  };
  const refuse = async (sql, motif) => {
    let erreur = null;
    try {
      await executer(sql);
    } catch (e) {
      erreur = e;
    }
    await executer('ROLLBACK;').catch(() => {});
    assert.match(String(erreur?.message ?? 'aucun refus'), motif);
  };
  const avant = racineAvant(DUMP_AVANT_CONTROLES_ACCES);
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);
    await executer(INVENTAIRE);
    const migration = readFileSync(join(RACINE, MIGRATION), 'utf8');

    // 0. Préflight : 20261215130000 non appliquée (droit INSERT direct présent, corps d'avant), refus.
    await refuse(`BEGIN;\n${migration}`, /EXCLUSIONS_PREFLIGHT : droits inattendus sur la table exclusions/);

    // État de départ : 20261215130000 telle quelle.
    await executer(readFileSync(join(RACINE, MIGRATION_PRECEDENTE), 'utf8'));
    const etatDepart = await executer(ETAT);
    assert.deepEqual(etatDepart.map(f => [f.nom, f.corps, f.inventaire_aligne]), FONCTIONS.map(f => [f.nom, f.avant, true]));
    assert.deepEqual((await executer(POLITIQUES))[0], {
      politiques: 'pol_compte_auth_actif_restrictive:*,pol_exclusion_delete:d,pol_exclusion_insert:a,pol_exclusion_select:r', droits: 'DELETE+SELECT' });

    // 1. Constat : l'exclusion du membre RH porte son identifiant et reste sans effet ; « pointage seul » en pose une.
    assert.deepEqual(await un(scenario([
      exclure(MEMBRE_RH, 'rh', SOIGNANT_A, 'ETABLISSEMENT'), estExclu('effet', SOIGNANT_A, ETAB),
      lues(MEMBRE_RH2, 'lues_rh2'), exclure(POINTAGE_SEUL, 'pointage', SOIGNANT_B, 'ETABLISSEMENT'), auteurs('auteurs')])),
    { rh: 'NULL', effet: 'false', lues_rh2: '0', pointage: 'NULL',
      auteurs: `ETABLISSEMENT:${r2(MEMBRE_RH)}>${r2(SOIGNANT_A)},ETABLISSEMENT:${r2(POINTAGE_SEUL)}>${r2(SOIGNANT_B)}` },
    'défaut non reproduit avant la migration');

    // 2. Préflight : corps inattendu ou inventaire inattendu, refus avant toute écriture.
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION public.fn_retirer_exclusion(p_exclu_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'public' AS $banc$ BEGIN RETURN NULL; END $banc$;
${migration}`, /EXCLUSIONS_PREFLIGHT : fn_retirer_exclusion\(uuid\) différente du corps attendu/);
    await refuse(`BEGIN;
UPDATE private.security_definer_inventory SET definition_md5 = repeat('f', 32) WHERE signature = 'fn_exclure_utilisateur(uuid,text,text)';
${migration}`, /EXCLUSIONS_PREFLIGHT : fn_exclure_utilisateur\(uuid,text,text\) : inventaire SECURITY DEFINER inattendu/);
    assert.deepEqual(await executer(ETAT), etatDepart, 'un refus du préflight a laissé une trace');

    // 3. Normalisation des lignes existantes (transaction annulée : lignes historiques, migration, relecture).
    assert.deepEqual(await un(scenario([auteurs('apres'), retirer(MULTI, 'multi_retire', SOIGNANT_B), auteurs('apres_retrait')],
      `${LIGNES_HISTORIQUES}\n${migration}`)), {
      apres: [`ETABLISSEMENT:${r2(ETAB)}>${r2(SOIGNANT_A)}`, `ETABLISSEMENT:${r2(ETAB)}>${r2(SOIGNANT_B)}`,
        `ETABLISSEMENT:${r2(MEMBRE_RH2)}>${r2(SOIGNANT_A)}`, `ETABLISSEMENT:${r2(POINTAGE_SEUL)}>${r2(SOIGNANT_B)}`,
        `ETABLISSEMENT:${r2(MULTI)}>${r2(SOIGNANT_B)}`, `ETABLISSEMENT:${r2(EX_MEMBRE)}>${r2(SOIGNANT_A)}`,
        `SOIGNANT:${r2(SOIGNANT_A)}>${r2(ETAB)}`].join(','),
      multi_retire: 'NULL',
      apres_retrait: [`ETABLISSEMENT:${r2(ETAB)}>${r2(SOIGNANT_A)}`, `ETABLISSEMENT:${r2(ETAB)}>${r2(SOIGNANT_B)}`,
        `ETABLISSEMENT:${r2(MEMBRE_RH2)}>${r2(SOIGNANT_A)}`, `ETABLISSEMENT:${r2(POINTAGE_SEUL)}>${r2(SOIGNANT_B)}`,
        `ETABLISSEMENT:${r2(EX_MEMBRE)}>${r2(SOIGNANT_A)}`, `SOIGNANT:${r2(SOIGNANT_A)}>${r2(ETAB)}`].join(','),
    }, 'normalisation des lignes existantes');
    assert.deepEqual(await executer(ETAT), etatDepart, 'la transaction annulée a laissé une trace');

    // 4. La migration telle quelle, puis une seconde fois (rejeu sans effet).
    await executer(migration);
    const etatApres = await executer(ETAT);
    assert.deepEqual(etatApres.map(f => [f.nom, f.corps, f.inventaire_aligne]), FONCTIONS.map(f => [f.nom, f.apres, true]));
    assert.deepEqual(etatApres.map(f => f.attributs), etatDepart.map(f => f.attributs),
      'propriétaire, SECURITY DEFINER, volatilité, search_path, droits ou signature modifiés');
    const politiquesApres = { politiques: 'pol_compte_auth_actif_restrictive:*,pol_exclusion_delete:d,pol_exclusion_select:r', droits: 'DELETE+SELECT' };
    assert.deepEqual((await executer(POLITIQUES))[0], politiquesApres);
    await executer(migration);
    assert.deepEqual(await executer(ETAT), etatApres, 'le rejeu a modifié une fonction');
    assert.deepEqual((await executer(POLITIQUES))[0], politiquesApres);

    // 5. Membre RH : exclusion effective, auteur = établissement, audit = compte du membre ; doublon refusé ; lecture ;
    //    retrait par un autre membre habilité, refusé aux membres non habilités, introuvable pour un tiers.
    assert.deepEqual(await un(scenario([
      exclure(MEMBRE_RH, 'rh', SOIGNANT_A, 'ETABLISSEMENT'), estExclu('effet', SOIGNANT_A, ETAB), auteurs('auteurs'),
      hors('audit', `(SELECT string_agg(right(acteur_id::text, 2) || ':' || type_acteur, ',') FROM public.journaux_audit
        WHERE action = 'EXCLUSION_CREEE' AND id_ressource = '${SOIGNANT_A}')`),
      exclure(MEMBRE_RH2, 'doublon_rh2', SOIGNANT_A, 'ETABLISSEMENT'), exclure(ETAB, 'doublon_proprietaire', SOIGNANT_A, 'ETABLISSEMENT'),
      exclure(MEMBRE_RH, 'soi', ETAB, 'ETABLISSEMENT'),
      lues(MEMBRE_RH, 'lues_rh'), lues(MEMBRE_RH2, 'lues_rh2'), lues(LECTURE_SEULE, 'lues_lecture'), lues(ETAB, 'lues_proprietaire'),
      lues(POINTAGE_SEUL, 'lues_pointage'), lues(ETAB_TIERS, 'lues_tiers'), lues(MULTI, 'lues_multi'),
      lues(SOIGNANT_A, 'lues_exclu'), lues(SOIGNANT_B, 'lues_autre_soignant'),
      retirer(POINTAGE_SEUL, 'retrait_pointage', SOIGNANT_A), retirer(LECTURE_SEULE, 'retrait_lecture', SOIGNANT_A),
      retirer(ETAB_TIERS, 'retrait_tiers', SOIGNANT_A), retirer(SOIGNANT_B, 'retrait_soignant', SOIGNANT_A),
      estExclu('effet_intact', SOIGNANT_A, ETAB),
      retirer(MEMBRE_RH2, 'retrait_rh2', SOIGNANT_A), estExclu('effet_retire', SOIGNANT_A, ETAB), auteurs('auteurs_fin')])), {
      rh: 'NULL', effet: 'true', auteurs: `ETABLISSEMENT:${r2(ETAB)}>${r2(SOIGNANT_A)}`, audit: `${r2(MEMBRE_RH)}:ADMIN_ETABLISSEMENT`,
      doublon_rh2: 'Exclusion déjà existante', doublon_proprietaire: 'Exclusion déjà existante',
      soi: 'Impossible de s\'exclure soi-même',
      lues_rh: '1', lues_rh2: '1', lues_lecture: '1', lues_proprietaire: '1', lues_pointage: '0', lues_tiers: '0',
      // MULTI : mon_etablissement_id() rend l'un de ses deux établissements (RH dans les deux, ordre non garanti).
      lues_multi: (await multiVoitEtab(executer)) ? '1' : '0',
      lues_exclu: '1', lues_autre_soignant: '0',
      retrait_pointage: 'Accès refusé', retrait_lecture: 'Accès refusé', retrait_tiers: 'Exclusion introuvable',
      retrait_soignant: 'Exclusion introuvable', effet_intact: 'true',
      retrait_rh2: 'NULL', effet_retire: 'false', auteurs_fin: 'NULL',
    });

    // 6. Membres non habilités : « Accès refusé », aucune ligne écrite.
    assert.deepEqual(await un(scenario([
      exclure(POINTAGE_SEUL, 'pointage', SOIGNANT_A, 'ETABLISSEMENT'), exclure(LECTURE_SEULE, 'lecture', SOIGNANT_A, 'ETABLISSEMENT'),
      exclure(EX_MEMBRE, 'ancien', SOIGNANT_A, 'ETABLISSEMENT'), auteurs('auteurs')])),
    { pointage: 'Accès refusé', lecture: 'Accès refusé', ancien: 'Type invalide', auteurs: 'NULL' });

    // 7. Compte propriétaire inchangé : il exclut, l'exclusion a effet, il la retire.
    assert.deepEqual(await un(scenario([
      exclure(ETAB, 'pose', SOIGNANT_B, 'ETABLISSEMENT'), estExclu('effet', SOIGNANT_B, ETAB), auteurs('auteurs'),
      retirer(ETAB, 'retrait', SOIGNANT_B), estExclu('effet_retire', SOIGNANT_B, ETAB)])),
    { pose: 'NULL', effet: 'true', auteurs: `ETABLISSEMENT:${r2(ETAB)}>${r2(SOIGNANT_B)}`, retrait: 'NULL', effet_retire: 'false' });

    // 8. Soignant inchangé : il exclut un établissement (auteur = lui), l'exclusion a effet, il la lit et la retire ;
    //    un membre de l'établissement exclu ne la retire pas ; un soignant n'exclut pas en tant qu'établissement.
    assert.deepEqual(await un(scenario([
      sous(SOIGNANT_B, 'pose', `public.fn_exclure_utilisateur('${ETAB}', 'SOIGNANT', 'banc') ->> 'error'`),
      estExclu('effet', SOIGNANT_B, ETAB), auteurs('auteurs'), lues(SOIGNANT_B, 'lues'), lues(MEMBRE_RH, 'lues_etab'),
      retirer(MEMBRE_RH, 'retrait_membre', SOIGNANT_B), exclure(SOIGNANT_B, 'type', SOIGNANT_A, 'ETABLISSEMENT'),
      retirer(SOIGNANT_B, 'retrait', ETAB), estExclu('effet_retire', SOIGNANT_B, ETAB)])),
    { pose: 'NULL', effet: 'true', auteurs: `SOIGNANT:${r2(SOIGNANT_B)}>${r2(ETAB)}`, lues: '1', lues_etab: '0',
      retrait_membre: 'Exclusion introuvable', type: 'Type invalide', retrait: 'NULL', effet_retire: 'false' });

    // 9. Retour arrière : les définitions et politiques d'avant s'exécutent telles quelles et rendent l'état de départ (annulé).
    const retour = await un(`BEGIN;
${[...FONCTIONS.map(f => f.nom), 'politiques_exclusions'].map(f => readFileSync(join(RACINE, `${DOSSIER_AVANT}/${f}.sql`), 'utf8')).join('\n')}
SELECT string_agg(p.proname || ':' || md5(p.prosrc), ',' ORDER BY p.proname) AS corps,
       (SELECT string_agg(polname || ':' || polcmd::text, ',' ORDER BY polname) FROM pg_policy WHERE polrelid = 'public.exclusions'::regclass) AS politiques
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname IN (${FONCTIONS.map(f => `'${f.nom}'`).join(', ')});`);
    assert.deepEqual(retour, { corps: FONCTIONS.map(f => `${f.nom}:${f.avant}`).join(','),
      politiques: 'pol_compte_auth_actif_restrictive:*,pol_exclusion_delete:d,pol_exclusion_insert:a,pol_exclusion_select:r' },
    'le retour arrière ne rend pas l\'état de départ');
    assert.deepEqual(await executer(ETAT), etatApres, 'le retour arrière annulé a laissé une trace');
    assert.deepEqual((await executer(POLITIQUES))[0], politiquesApres);

    assert.deepEqual((await executer(RESIDUS))[0], { comptes: 0, membres: 0, exclusions: 0 });
    console.log('Banc exclusions : défaut reproduit, préflight refusé trois fois, normalisation, migration et rejeu, dix comptes relus après, retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});

/** MULTI (RH de deux établissements) : mon_etablissement_id() rend-il ETAB ? (ordre de LIMIT 1 non garanti) */
async function multiVoitEtab(executer) {
  try {
    const [ligne] = await executer(scenario([sous(MULTI, 'etab', 'public.mon_etablissement_id()')]));
    return ligne.etab === ETAB;
  } finally {
    await executer('ROLLBACK;').catch(() => {});
  }
}
