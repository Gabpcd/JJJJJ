// Contrôles d'accès du détail du score et du type d'exclusion (migration 20261215130000) : preuve en exécution.
//
// Schéma du dépôt épinglé AVANT la migration (dump de main au 15/12/2026, corps relus en production le même jour),
// puis la migration telle quelle. Chaque parcours tourne dans une transaction annulée, sous le rôle `authenticated`
// et le JWT d'un compte du banc.
//
// Prouvé ici :
//   1. constat avant, sur les corps LIVE : un compte connecté sans aucun profil lit le détail du score d'un soignant
//      qu'il ne connaît pas, et pose une exclusion de type « établissement », par la RPC comme par une écriture
//      directe dans la table ;
//   2. préflight : un corps différent de la définition relue, ou une ligne d'inventaire inattendue, arrête la
//      migration avant toute écriture ;
//   3. après : seuls le soignant lui-même, l'administration et l'établissement qui peut lire une de ses candidatures
//      reçoivent le détail (un membre « pointage seul » et un établissement sans candidature ne le reçoivent pas) ;
//      le type d'exclusion doit être le rôle réel de l'appelant, sinon « Type invalide » et aucune ligne écrite ;
//      l'écriture directe dans la table est refusée à tout compte connecté, la lecture de ses propres lignes et le
//      retrait direct restent ; les parcours légitimes (soignant, compte propriétaire, membre RH d'un établissement)
//      et les autres refus (soi-même, doublon) sont inchangés ;
//   4. corps attendus, aucun autre attribut modifié (propriétaire, SECURITY DEFINER, volatilité, search_path, droits,
//      signature), inventaire SECURITY DEFINER à jour, rejeu sans effet, aucun résidu ;
//   5. retour arrière : les définitions et le droit d'avant (db/controles-acces-score-exclusion/avant/) s'exécutent
//      tels quels.
//
// Non prouvé ici : le schéma réel (production), relu après déploiement ; l'affichage dans les applications, dont les
// réponses attendues ne changent pas pour les parcours légitimes.
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/controles-acces-score-exclusion.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { charger, moteurPglite, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_CONTROLES_ACCES, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION = 'supabase/migrations/20261215130000_controles_acces_detail_score_et_exclusion.sql';
export const BASE_CI = 'controles_acces_banc';
export const DOSSIER_AVANT = 'db/controles-acces-score-exclusion/avant';
export const FONCTIONS = Object.freeze([
  { signature: 'fn_exclure_utilisateur(uuid,text,text)', nom: 'fn_exclure_utilisateur',
    avant: '7db3f93f74ad3c182cf1473350b43557', apres: '55fc2afa50e9fd86977552a94a374d6a' },
  { signature: 'fn_soignant_score_breakdown(uuid)', nom: 'fn_soignant_score_breakdown',
    avant: '35d5495ca0137a6ebbd29cb3b5ebb496', apres: 'e84da7ed98879cdd1c390f8f04e2536c' },
]);

const id = n => `acce5500-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ETAB_CANDIDATURE = id(1);   // établissement qui a reçu la candidature du soignant A
const ETAB_SANS_LIEN = id(2);     // établissement sans aucune candidature du soignant A
const SOIGNANT_A = id(3);         // soignant dont le détail du score existe
const SOIGNANT_B = id(4);         // autre soignant, sans lien avec A
const SANS_PROFIL = id(5);        // compte connecté sans profil soignant ni établissement
const POINTAGE_SEUL = id(6);      // membre « pointage seul » de l'établissement de la candidature
const ADMIN = id(7);              // administration de la plateforme
const MISSION = id(8);
const MEMBRE_RH = id(9);          // membre « RH » de l'établissement de la candidature (pas le compte propriétaire)

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

/** Inventaire SECURITY DEFINER (données absentes d'un dump de schéma) : deux lignes alignées sur le corps LIVE. */
const INVENTAIRE = `
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT v.signature, 'RPC_UTILISATEUR_AUTH_INTERNE', md5(p.prosrc), 'Banc : ligne alignée sur le corps LIVE', '2026-07-29T15:37:25Z'
  FROM (VALUES ${FONCTIONS.map(f => `('${f.signature}')`).join(', ')}) v(signature)
  JOIN pg_proc p ON p.oid = to_regprocedure('public.' || v.signature);`;

const compteAuth = (compte, role) => `('${compte}', '00000000-0000-0000-0000-000000000000', 'banc-acces-${compte.slice(-2)}@example.invalid',
        'authenticated', 'authenticated', '${JSON.stringify(role ? { role } : {})}', now())`;

/** Comptes, établissements, soignants, une mission, une candidature de A, le détail du score de A. */
const FIXTURES = `
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at)
VALUES ${[[ETAB_CANDIDATURE, 'ADMIN_ETABLISSEMENT'], [ETAB_SANS_LIEN, 'ADMIN_ETABLISSEMENT'], [SOIGNANT_A, 'SOIGNANT'],
    [SOIGNANT_B, 'SOIGNANT'], [SANS_PROFIL, null], [POINTAGE_SEUL, 'ADMIN_ETABLISSEMENT'], [ADMIN, 'ADMIN_PLATEFORME'],
    [MEMBRE_RH, 'ADMIN_ETABLISSEMENT']]
    .map(([compte, role]) => compteAuth(compte, role)).join(',\n       ')};
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test)
VALUES ('${ETAB_CANDIDATURE}', 'Banc accès candidature', '99195000000101', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001', 'banc-acces-01@example.invalid', false),
       ('${ETAB_SANS_LIEN}', 'Banc accès sans lien', '99195000000102', 'CLINIQUE_PRIVEE', '2 rue du Banc', 'Paris', '75001', 'banc-acces-02@example.invalid', false);
INSERT INTO public.soignants (id, prenom, nom, email, profession, est_compte_test, date_naissance)
VALUES ('${SOIGNANT_A}', 'BancA', 'Acces', 'banc-acces-03@example.invalid', 'IDE', false, date '1990-01-15'),
       ('${SOIGNANT_B}', 'BancB', 'Acces', 'banc-acces-04@example.invalid', 'IDE', false, date '1991-02-16');
-- Lignes de contexte posées sans leurs déclencheurs (validation métier d'une mission, garde de l'équipe d'administration) :
-- le banc ne prouve que les deux fonctions de la migration.
SET LOCAL session_replication_role = replica;
INSERT INTO public.membres_etablissement (etablissement_id, user_id, role, actif)
VALUES ('${ETAB_CANDIDATURE}', '${POINTAGE_SEUL}', 'POINTAGE_ONLY', true),
       ('${ETAB_CANDIDATURE}', '${MEMBRE_RH}', 'RH', true);
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${ADMIN}', 'Banc', 'Admin', 'banc-acces-07@example.invalid', true,
        ARRAY['Dashboard', 'Utilisateurs', 'Missions', 'Litiges & contrats', 'Finances', 'Messagerie',
              'Conformité & Technique', 'Fondateur']::text[]);
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, taux_horaire_base)
VALUES ('${MISSION}', '${ETAB_CANDIDATURE}', 'Banc accès', 'IDE', '2035-06-18 09:00:00+02', '2035-06-18 17:00:00+02', 20);
INSERT INTO public.candidatures (mission_id, soignant_id) VALUES ('${MISSION}', '${SOIGNANT_A}');
INSERT INTO public.scoring_breakdown (soignant_id, score_total, niveau, composantes_actives_count)
VALUES ('${SOIGNANT_A}', 82, 'OR', 6);
SET LOCAL session_replication_role = origin;`;

const sous = compte => `
SELECT set_config('request.jwt.claim.sub', '${compte}', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', '{"sub":"${compte}","role":"authenticated"}', true);
SET LOCAL row_security = on; -- le chargement du dump pose row_security = off dans la session PGlite
SET LOCAL ROLE authenticated;`;

const texteSql = v => (v === null ? 'NULL' : `'${v}'`);
const score = (cle, soignant) => ({ cle, sql: `public.fn_soignant_score_breakdown('${soignant}')` });
const exclure = (cle, cible, type) => ({ cle, sql: `public.fn_exclure_utilisateur('${cible}', ${texteSql(type)}, 'banc')` });

/**
 * Appels faits sous `compte`, dans l'ordre, dans une transaction que l'appelant annule. Rend, pour chaque appel,
 * `<cle>_ok` (success), `<cle>_erreur` (error) et `<cle>_n` (nombre de composantes), puis `lues` (ses propres
 * exclusions lues directement dans la table sous `authenticated`, comme le font les pages) et les exclusions écrites
 * par le compte, relues hors du rôle `authenticated`.
 */
export function parcours(compte, appels) {
  return `
BEGIN;
${FIXTURES}
${sous(compte)}
${appels.map(a => `SELECT set_config('banc.${a.cle}', (${a.sql})::text, true);`).join('\n')}
SELECT set_config('banc.lues', (SELECT count(*) FROM public.exclusions WHERE exclu_par = '${compte}')::text, true);
RESET ROLE;
SELECT ${appels.map(a => `(current_setting('banc.${a.cle}')::jsonb ->> 'success')::boolean AS ${a.cle}_ok,
       current_setting('banc.${a.cle}')::jsonb ->> 'error' AS ${a.cle}_erreur,
       jsonb_array_length(coalesce(current_setting('banc.${a.cle}')::jsonb -> 'composantes', '[]'::jsonb)) AS ${a.cle}_n`).join(',\n       ')},
       current_setting('banc.lues')::int AS lues,
       (SELECT coalesce(string_agg(e.type_exclu_par || ':' || right(e.exclu_id::text, 2), ',' ORDER BY e.type_exclu_par, e.exclu_id), '')
          FROM public.exclusions e WHERE e.exclu_par = '${compte}') AS exclusions;`;
}

/** Écriture directe dans la table, sans la RPC, sous `compte` ; rend les exclusions écrites par le compte. */
const ecritureDirecte = (compte, cible, type) => `
BEGIN;
${FIXTURES}
${sous(compte)}
INSERT INTO public.exclusions (exclu_par, exclu_id, type_exclu_par, motif) VALUES ('${compte}', '${cible}', '${type}', 'banc');
RESET ROLE;
SELECT coalesce(string_agg(e.type_exclu_par || ':' || right(e.exclu_id::text, 2), ','), '') AS exclusions
  FROM public.exclusions e WHERE e.exclu_par = '${compte}';`;

/** Retrait direct de ses propres exclusions (droit conservé), après une exclusion posée par la RPC. */
const retraitDirect = (compte, cible, type) => `
BEGIN;
${FIXTURES}
${sous(compte)}
SELECT public.fn_exclure_utilisateur('${cible}', '${type}', 'banc');
DELETE FROM public.exclusions WHERE exclu_par = '${compte}';
RESET ROLE;
SELECT count(*)::int AS restantes FROM public.exclusions WHERE exclu_par = '${compte}';`;

/** Droits de `authenticated` sur la table des exclusions. */
const DROITS_TABLE = `SELECT string_agg(d, '+' ORDER BY d) AS droits
  FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) d
 WHERE has_table_privilege('authenticated', 'public.exclusions', d);`;

/** Corps et attributs des deux fonctions ; `attributs` ne dépend pas du corps. */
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

const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'acce5500%') AS comptes,
  (SELECT count(*)::int FROM public.soignants WHERE id::text LIKE 'acce5500%') AS soignants,
  (SELECT count(*)::int FROM public.exclusions WHERE exclu_par::text LIKE 'acce5500%') AS exclusions,
  (SELECT count(*)::int FROM public.scoring_breakdown WHERE soignant_id::text LIKE 'acce5500%') AS details;`;

test('détail du score et type d\'exclusion : défauts reproduits sur le LIVE, fermés par la migration', { timeout: 900_000 }, async () => {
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

    // 1. Constat sur les corps LIVE : un compte sans profil lit le détail et pose une exclusion « établissement ».
    const etatAvant = await executer(ETAT);
    assert.deepEqual(etatAvant.map(f => [f.nom, f.corps, f.inventaire_aligne]), FONCTIONS.map(f => [f.nom, f.avant, true]));
    const constat = await un(parcours(SANS_PROFIL, [score('score', SOIGNANT_A), exclure('excl', SOIGNANT_A, 'ETABLISSEMENT')]));
    assert.deepEqual(constat, { score_ok: true, score_erreur: null, score_n: 6, excl_ok: true, excl_erreur: null, excl_n: 0,
      lues: 1, exclusions: 'ETABLISSEMENT:03' }, 'constat non reproduit sur les corps LIVE');
    assert.deepEqual(await un(ecritureDirecte(SANS_PROFIL, SOIGNANT_A, 'ETABLISSEMENT')), { exclusions: 'ETABLISSEMENT:03' },
      'écriture directe non reproduite avant la migration');
    assert.deepEqual((await executer(DROITS_TABLE))[0], { droits: 'DELETE+INSERT+SELECT' });

    // 2. Préflight : corps différent ou inventaire inattendu, refus avant toute écriture.
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION public.fn_soignant_score_breakdown(p_soignant_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'public' AS $banc$ BEGIN RETURN NULL; END $banc$;
${migration}`, /ACCES_PREFLIGHT : fn_soignant_score_breakdown\(uuid\) différente de la définition LIVE relue/);
    await refuse(`BEGIN;
UPDATE private.security_definer_inventory SET definition_md5 = repeat('f', 32) WHERE signature = 'fn_exclure_utilisateur(uuid,text,text)';
${migration}`, /ACCES_PREFLIGHT : fn_exclure_utilisateur\(uuid,text,text\) : inventaire SECURITY DEFINER inattendu/);
    await refuse(`BEGIN;
GRANT UPDATE ON TABLE public.exclusions TO authenticated;
${migration}`, /ACCES_PREFLIGHT : droits inattendus sur la table exclusions/);
    assert.deepEqual(await executer(ETAT), etatAvant, 'un refus du préflight a laissé une trace');
    assert.deepEqual((await executer(DROITS_TABLE))[0], { droits: 'DELETE+INSERT+SELECT' });

    // 3. La migration telle quelle, puis une seconde fois (rejeu sans effet).
    await executer(migration);
    const etatApres = await executer(ETAT);
    assert.deepEqual(etatApres.map(f => [f.nom, f.corps, f.inventaire_aligne]), FONCTIONS.map(f => [f.nom, f.apres, true]));
    assert.deepEqual(etatApres.map(f => f.attributs), etatAvant.map(f => f.attributs),
      'propriétaire, SECURITY DEFINER, volatilité, search_path, droits ou signature modifiés');
    assert.deepEqual((await executer(DROITS_TABLE))[0], { droits: 'DELETE+SELECT' });
    await executer(migration);
    assert.deepEqual(await executer(ETAT), etatApres, 'le rejeu a modifié une fonction');
    assert.deepEqual((await executer(DROITS_TABLE))[0], { droits: 'DELETE+SELECT' });

    // 4. Le même constat, refusé : détail vide, « Type invalide », aucune exclusion écrite.
    const refusType = { ok: false, erreur: 'Type invalide', n: 0 };
    const attendu = (prefixe, { ok, erreur = null, n = 0 }) => ({ [`${prefixe}_ok`]: ok, [`${prefixe}_erreur`]: erreur, [`${prefixe}_n`]: n });
    assert.deepEqual(await un(parcours(SANS_PROFIL, [score('score', SOIGNANT_A), exclure('etab', SOIGNANT_A, 'ETABLISSEMENT'),
      exclure('soignant', ETAB_CANDIDATURE, 'SOIGNANT'), exclure('nul', SOIGNANT_A, null), exclure('inconnu', SOIGNANT_A, 'ADMIN')])),
    { ...attendu('score', { ok: false }), ...attendu('etab', refusType), ...attendu('soignant', refusType),
      ...attendu('nul', refusType), ...attendu('inconnu', refusType), lues: 0, exclusions: '' });
    // L'écriture directe est refusée à tout compte connecté, quel que soit le type annoncé, même exact.
    await refuse(ecritureDirecte(SANS_PROFIL, SOIGNANT_A, 'ETABLISSEMENT'), /permission denied for table exclusions/);
    await refuse(ecritureDirecte(SOIGNANT_B, ETAB_CANDIDATURE, 'SOIGNANT'), /permission denied for table exclusions/);
    await refuse(ecritureDirecte(ETAB_CANDIDATURE, SOIGNANT_A, 'ETABLISSEMENT'), /permission denied for table exclusions/);
    // Le retrait direct de ses propres lignes reste possible (droit et politique inchangés).
    assert.deepEqual(await un(retraitDirect(SOIGNANT_B, ETAB_CANDIDATURE, 'SOIGNANT')), { restantes: 0 });

    // Un autre soignant : pas le détail de A, pas d'exclusion « établissement » ; son exclusion de soignant passe.
    assert.deepEqual(await un(parcours(SOIGNANT_B, [score('score', SOIGNANT_A), exclure('etab', SOIGNANT_A, 'ETABLISSEMENT'),
      exclure('soignant', ETAB_CANDIDATURE, 'SOIGNANT'), exclure('doublon', ETAB_CANDIDATURE, 'SOIGNANT')])),
    { ...attendu('score', { ok: false }), ...attendu('etab', refusType), ...attendu('soignant', { ok: true }),
      ...attendu('doublon', { ok: false, erreur: 'Exclusion déjà existante' }), lues: 1, exclusions: 'SOIGNANT:01' });

    // Le soignant lui-même lit son détail ; il ne peut pas s'exclure lui-même (refus inchangé).
    assert.deepEqual(await un(parcours(SOIGNANT_A, [score('score', SOIGNANT_A), exclure('soi', SOIGNANT_A, 'SOIGNANT')])),
      { ...attendu('score', { ok: true, n: 6 }), ...attendu('soi', { ok: false, erreur: 'Impossible de s\'exclure soi-même' }), lues: 0, exclusions: '' });

    // L'établissement qui a reçu la candidature lit le détail et exclut en tant qu'établissement, pas en tant que soignant.
    assert.deepEqual(await un(parcours(ETAB_CANDIDATURE, [score('score', SOIGNANT_A), score('autre', SOIGNANT_B),
      exclure('soignant', SOIGNANT_B, 'SOIGNANT'), exclure('etab', SOIGNANT_A, 'ETABLISSEMENT')])),
    { ...attendu('score', { ok: true, n: 6 }), ...attendu('autre', { ok: false }), ...attendu('soignant', refusType),
      ...attendu('etab', { ok: true }), lues: 1, exclusions: 'ETABLISSEMENT:03' });

    // Un membre « RH » de cet établissement (pas le compte propriétaire) : mêmes droits, par son appartenance.
    assert.deepEqual(await un(parcours(MEMBRE_RH, [score('score', SOIGNANT_A), score('autre', SOIGNANT_B),
      exclure('etab', SOIGNANT_B, 'ETABLISSEMENT'), exclure('soignant', SOIGNANT_A, 'SOIGNANT')])),
    { ...attendu('score', { ok: true, n: 6 }), ...attendu('autre', { ok: false }), ...attendu('etab', { ok: true }),
      ...attendu('soignant', refusType), lues: 1, exclusions: 'ETABLISSEMENT:04' });

    // Un établissement sans candidature de A et un membre « pointage seul » ne reçoivent pas le détail.
    assert.deepEqual(await un(parcours(ETAB_SANS_LIEN, [score('score', SOIGNANT_A)])), { ...attendu('score', { ok: false }), lues: 0, exclusions: '' });
    assert.deepEqual(await un(parcours(POINTAGE_SEUL, [score('score', SOIGNANT_A)])), { ...attendu('score', { ok: false }), lues: 0, exclusions: '' });

    // L'administration lit le détail.
    assert.deepEqual(await un(parcours(ADMIN, [score('score', SOIGNANT_A)])), { ...attendu('score', { ok: true, n: 6 }), lues: 0, exclusions: '' });

    // 5. Retour arrière : les définitions d'avant s'exécutent telles quelles et rendent les corps de départ (annulé).
    const retour = await un(`BEGIN;
${[...FONCTIONS.map(f => f.nom), 'droits_exclusions'].map(f => readFileSync(join(RACINE, `${DOSSIER_AVANT}/${f}.sql`), 'utf8')).join('\n')}
SELECT string_agg(p.proname || ':' || md5(p.prosrc), ',' ORDER BY p.proname) AS corps,
       has_table_privilege('authenticated', 'public.exclusions', 'INSERT') AS ecriture_directe
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname IN (${FONCTIONS.map(f => `'${f.nom}'`).join(', ')});`);
    assert.deepEqual(retour, { corps: FONCTIONS.map(f => `${f.nom}:${f.avant}`).join(','), ecriture_directe: true },
      'le retour arrière ne rend pas l\'état de départ');
    assert.deepEqual(await executer(ETAT), etatApres, 'le retour arrière annulé a laissé une trace');
    assert.deepEqual((await executer(DROITS_TABLE))[0], { droits: 'DELETE+SELECT' });

    assert.deepEqual((await executer(RESIDUS))[0], { comptes: 0, soignants: 0, exclusions: 0, details: 0 });
    console.log('Banc accès : constat reproduit avant (RPC et écriture directe), préflight refusé trois fois, migration et rejeu, huit comptes relus après, écriture directe refusée, retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
