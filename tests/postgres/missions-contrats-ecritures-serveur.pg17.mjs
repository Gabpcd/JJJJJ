// Missions, contrats de travail et nouvelle proposition (migration 20261220090000) — preuve en exécution.
//
// Schéma du dépôt épinglé AVANT la migration (dump de main au 17/12/2026, DUMP_AVANT_MISSIONS_CONTRATS), puis la
// migration telle quelle. Chaque parcours tourne dans une transaction annulée ; chaque étape d'un compte s'exécute sous
// le rôle `authenticated` et le JWT de ce compte (RLS active).
//
// Règles :
//   - une mission ne se modifie que par les fonctions serveur, service_role et les tâches planifiées ;
//   - une ligne de contrat de travail créée par un compte désigne une mission de l'établissement et son soignant
//     attribué, sans résultat de vérification ;
//   - fn_ecrire_audit n'est appelée que par les fonctions serveur ;
//   - fn_creer_mission_multi_jours_v3 (versions mobiles) crée une mission avec les droits du serveur et les mêmes
//     contrôles que la v4 ;
//   - proposer une mission à un soignant (fn_proposer_mission_soignant) exige l'habilitation candidatures sur
//     l'établissement de la mission (administration comprise), comme fn_traiter_candidature ;
//   - une proposition refusée ou expirée peut être proposée à nouveau par fn_proposer_mission_soignant, avec une
//     date de proposition posée par le serveur.
//
// Prouvé ici :
//   1. état de départ (droits, politique, corps, contrainte, réponses de la liste) ;
//   2. préflight : droit inattendu sur missions, fonction SECURITY INVOKER exécutable qui modifie une mission, verrou
//      de ligne SECURITY INVOKER, fonction de déclencheur SECURITY INVOKER qui modifie une mission (même sans droit
//      d'exécution), corps de fn_creer_mission_multi_jours_v3, politique ctm_insert ou corps de fonction différents,
//      appelant SECURITY INVOKER de fn_ecrire_audit : la migration s'arrête avant toute écriture ;
//   3. la migration, puis son rejeu sans effet ; état attendu ;
//   4. après : droit UPDATE refusé sur missions pour tout compte connecté, création d'une ligne de contrat hors de la
//      mission ou avec un résultat refusée, droit d'exécution refusé sur fn_ecrire_audit ;
//   5. nouvelle proposition après un refus et après une expiration : réussie, date du serveur, réponse du soignant
//      possible ; la modification directe d'une candidature vers PROPOSEE est refusée ;
//   6. chemins légitimes : mêmes réponses avant et après (création de mission v4, proposition, candidature, acceptation
//      et attribution, annulation par l'établissement, déclaration de fin sans créneau ouvert refusée par la fonction,
//      dépôt du contrat de travail par la RPC et création directe conforme, membre sans l'habilitation refusé) ;
//      création par fn_creer_mission_multi_jours_v3 : mêmes réponses qu'avant pour le propriétaire et le membre habilité
//      (identiques à la v4), refus pour le membre sans permission, le soignant et l'établissement non vérifié, missions
//      créées dans l'établissement de l'appelant, appel sans compte refusé comme par la v4 ; préparation des tests de bout en bout
//      par fn_test_update_mission (service_role) : même état de mission et mêmes lignes dérivées que la même transition
//      sur le schéma de départ ;
//   6 bis. proposition (première, après un refus, après une expiration) : admise pour le propriétaire, le membre RH,
//      le membre ADMIN_GROUPE et l'administration ; « Non autorisé » sans écriture pour les membres LECTURE_SEULE et
//      POINTAGE_ONLY et le compte d'un autre établissement ; contre-épreuve avec le contrôle d'appartenance de départ :
//      la nouvelle proposition par un membre sans l'habilitation n'est plus refusée par la fonction ;
//   7. retour arrière (db/missions-contrats-ecritures-serveur/avant/) ; même preuve après les migrations précédentes du
//      dépôt 20261217230000, 20261218090000 et 20261219090000 (lues dans BANC_MC_PREALABLES si la variable est posée) ;
//      aucun résidu.
//
// Non prouvé ici : le schéma réel (production), relu après déploiement ; les écrans (recette Playwright à part).
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/missions-contrats-ecritures-serveur.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { charger, moteurPglite, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_MISSIONS_CONTRATS, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION = 'supabase/migrations/20261220090000_missions_contrats_ecritures_serveur.sql';
export const BASE_CI = 'missions_contrats_banc';
export const RETOUR = 'db/missions-contrats-ecritures-serveur/avant/missions_contrats.sql';
/** Migrations des mêmes règles sur d'autres tables : la preuve est rejouée après elles quand elles sont dans le dépôt. */
const MIGRATIONS_PREALABLES = ['supabase/migrations/20261217230000_ecritures_directes_reservees_serveur.sql',
  'supabase/migrations/20261218090000_prospection_zones_et_textes.sql',
  'supabase/migrations/20261219090000_modifications_directes_reservees_serveur.sql'];

const U = n => `ed200000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ETAB = U(1);      // établissement des missions (compte propriétaire)
const ETAB2 = U(2);     // autre établissement
const S1 = U(3);        // soignant titulaire des missions 10 et 24
const S2 = U(4);        // soignant titulaire des missions 16 et 25
const RH = U(5);        // membre d'équipe habilité
const LECTURE = U(6);   // membre d'équipe en lecture seule
const POINTAGE = U(7);  // membre d'équipe POINTAGE_ONLY
const GROUPE = U(8);    // membre d'équipe ADMIN_GROUPE
const ADMIN = U(9);     // administration de la plateforme
const M = n => U(n);    // 10, 16, 24, 25 attribuées ; 11-15 et 18 ouvertes ; 20 autre établissement ; 30-41 habilitations

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

const compteAuth = (id, role) => `('${id}', '00000000-0000-0000-0000-000000000000', 'banc-mc-${id.slice(-2)}@example.invalid', 'authenticated', 'authenticated', '{"role":"${role}"}', now())`;
const mission = (n, etab, debut) => `('${M(n)}', '${etab}', 'Banc MC ${n}', 'SAGE_FEMME', ${debut}, ${debut} + interval '8 hours', 8, 30, 'OUVERTE', 'SALARIE', false)`;

const FIXTURES = `
BEGIN;
SET LOCAL row_security = on;
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('jolene.admin_seed_override_reason', 'Banc missions et contrats : fixtures annulées', true);
INSERT INTO public.regles_exercice_profession (profession, types_exercice_autorises)
SELECT 'SAGE_FEMME', ARRAY['SALARIE','LIBERAL'] WHERE NOT EXISTS (SELECT 1 FROM public.regles_exercice_profession WHERE profession = 'SAGE_FEMME');
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at) VALUES
 ${[[ETAB, 'ADMIN_ETABLISSEMENT'], [ETAB2, 'ADMIN_ETABLISSEMENT'], [S1, 'SOIGNANT'], [S2, 'SOIGNANT'], [RH, 'ADMIN_ETABLISSEMENT'],
    [LECTURE, 'ADMIN_ETABLISSEMENT'], [POINTAGE, 'ADMIN_ETABLISSEMENT'], [GROUPE, 'ADMIN_ETABLISSEMENT'],
    [ADMIN, 'ADMIN_PLATEFORME']].map(([i, r]) => compteAuth(i, r)).join(',\n ')};
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${ADMIN}', 'Banc', 'Admin', 'banc-mc-09@example.invalid', true, ARRAY['Dashboard', 'Utilisateurs', 'Missions',
  'Litiges & contrats', 'Finances', 'Messagerie', 'Conformité & Technique', 'Fondateur']::text[]);
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test, adresse_lat, adresse_lng)
VALUES ('${ETAB}', 'Banc MC', '99320000000101', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001', 'banc-mc-01@example.invalid', false, 48.8566, 2.3522),
       ('${ETAB2}', 'Banc MC 2', '99320000000102', 'CLINIQUE_PRIVEE', '2 rue du Banc', 'Paris', '75001', 'banc-mc-02@example.invalid', false, 48.8566, 2.3522);
-- Établissement vérifié avec mandat posé (colonnes protégées par déclencheur : posées hors déclencheurs).
SET LOCAL session_replication_role = replica;
UPDATE public.etablissements SET stripe_sepa_payment_method_id = 'pm_banc_mc', peut_publier_missions = true, statut_verification = 'VERIFIE',
  contrat_service_signe = true, finess_verifie = true, siret_verifie = true, representant_identite_verifiee = true, rattachement_verifie = true
 WHERE id = '${ETAB}';
SET LOCAL session_replication_role = origin;
INSERT INTO public.membres_etablissement (etablissement_id, user_id, role, actif) VALUES
 ('${ETAB}', '${RH}', 'RH', true), ('${ETAB}', '${LECTURE}', 'LECTURE_SEULE', true),
 ('${ETAB}', '${POINTAGE}', 'POINTAGE_ONLY', true), ('${ETAB}', '${GROUPE}', 'ADMIN_GROUPE', true);
INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test, date_naissance) VALUES
 ('${S1}', 'banc-mc-03@example.invalid', 'MCBanc', 'Un', 'SAGE_FEMME', 'SALARIE', false, date '1990-01-01'),
 ('${S2}', 'banc-mc-04@example.invalid', 'MCBanc', 'Deux', 'SAGE_FEMME', 'SALARIE', false, date '1991-01-01');
UPDATE public.soignants SET rpps_verifie = true WHERE id IN ('${S1}', '${S2}');
DO $docs$
DECLARE t text; s uuid;
BEGIN
  FOREACH s IN ARRAY ARRAY['${S1}', '${S2}']::uuid[] LOOP
    FOR t IN SELECT unnest(enum_range(NULL::public.type_document))::text LOOP
      BEGIN
        INSERT INTO public.documents_soignants (soignant_id, type_document, libelle, s3_cle, nom_fichier, type_mime, statut_verification, verifie_le, valide_depuis, valide_jusqua)
        VALUES (s, t::public.type_document, 'banc', 'banc-mc/' || s || '/' || t || '.pdf', t || '.pdf', 'application/pdf', 'VERIFIE', now(), current_date - 30, current_date + 3650);
      EXCEPTION WHEN OTHERS THEN NULL; END;
    END LOOP;
  END LOOP;
END $docs$;
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures, taux_horaire_base, statut, type_contrat_recherche, est_urgente)
VALUES ${[mission(10, ETAB, "now() + interval '10 minutes'"), mission(16, ETAB, "now() + interval '10 minutes'"),
    mission(24, ETAB, "now() + interval '20 days'"), mission(25, ETAB, "now() + interval '21 days'"),
    mission(11, ETAB, "now() + interval '10 days'"), mission(12, ETAB, "now() + interval '11 days'"), mission(13, ETAB, "now() + interval '12 days'"),
    mission(14, ETAB, "now() + interval '13 days'"), mission(15, ETAB, "now() + interval '14 days'"), mission(18, ETAB, "now() + interval '15 days'"),
    mission(20, ETAB2, "now() + interval '5 days'")].join(',\n       ')};
UPDATE public.missions SET mode_attribution = 'CANDIDATURE' WHERE id IN ('${M(11)}', '${M(18)}');
SELECT public.fn_finaliser_attribution_mission('${M(10)}', '${S1}', 'SALARIE');
SELECT public.fn_finaliser_attribution_mission('${M(16)}', '${S2}', 'SALARIE');
SELECT public.fn_finaliser_attribution_mission('${M(24)}', '${S1}', 'SALARIE');
SELECT public.fn_finaliser_attribution_mission('${M(25)}', '${S2}', 'SALARIE');
UPDATE public.contrats_mission SET statut = 'SIGNE_COMPLET', signature_soignant = true, signature_soignant_le = now(),
  signature_etablissement = true, signature_etablissement_le = now(), modifie_le = now()
 WHERE mission_id IN ('${M(10)}', '${M(16)}', '${M(24)}', '${M(25)}');
-- Propositions refusée (12, S1) et expirée (13, S2), anciennes de trois heures.
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, cree_le, traite_le) VALUES
 ('${U(60)}', '${M(12)}', '${S1}', 'REFUSEE', now() - interval '3 hours', now() - interval '2 hours'),
 ('${U(61)}', '${M(13)}', '${S2}', 'EXPIREE', now() - interval '3 hours', now() - interval '1 hour');
SELECT set_config('jolene.admin_seed_override_reason', '', true);
CREATE TEMP TABLE banc_etats (cle text, etat jsonb);
GRANT ALL ON banc_etats TO authenticated;`;

const sous = compte => `RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '${compte}', true), set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"${compte}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;`;
const SERVICE = `RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);`;
/** Appel capturé : résultat jsonb, ou code SQLSTATE et message du refus. */
const appel = (cle, expr) => `DO $c$ BEGIN INSERT INTO banc_etats SELECT '${cle}', to_jsonb((${expr}));
EXCEPTION WHEN OTHERS THEN INSERT INTO banc_etats VALUES ('${cle}', jsonb_build_object('refus', SQLSTATE, 'message', SQLERRM)); END $c$;`;
/** Écriture capturée : « ok:<lignes> », ou code SQLSTATE et message du refus (le bloc ne laisse aucun état partiel). */
const ecrit = (cle, sql) => `DO $c$ DECLARE n int; BEGIN ${sql};
  GET DIAGNOSTICS n = ROW_COUNT; INSERT INTO banc_etats VALUES ('${cle}', to_jsonb('ok:' || n));
EXCEPTION WHEN OTHERS THEN INSERT INTO banc_etats VALUES ('${cle}', jsonb_build_object('refus', SQLSTATE, 'message', SQLERRM)); END $c$;`;
const lire = (cle, expr) => `RESET ROLE;\nINSERT INTO banc_etats SELECT '${cle}', to_jsonb((${expr}));`;
const scenario = etapes => `${FIXTURES}
${etapes.join('\n')}
RESET ROLE;
SELECT jsonb_object_agg(cle, etat) AS etats FROM banc_etats;`;

const CRENEAU = `jsonb_build_array(jsonb_build_object('debut', to_char(now() + interval '30 days', 'YYYY-MM-DD"T"09:00:00"+01:00"'),
  'fin', to_char(now() + interval '30 days', 'YYYY-MM-DD"T"17:00:00"+01:00"')))`;
const creation = (v, libelle = v) => `public.fn_creer_mission_multi_jours_${v}(p_intitule => 'Banc MC création ${libelle}', p_description => NULL::text,
  p_profession_requise => 'SAGE_FEMME'::public.type_profession, p_service => NULL::text, p_taux_horaire_base => 30::numeric,
  p_est_urgente => false, p_niveau_urgence => 0, p_mode_attribution => 'CANDIDATURE', p_specialite_medicale_requise => NULL::text,
  p_accepte_non_specialises => true, p_creneaux => ${CRENEAU}, p_type_contrat_recherche => 'SALARIE', p_mode_remuneration => 'TAUX_HORAIRE',
  p_retrocession_pct => NULL::numeric, p_nature_tva_prestation => NULL::text${v === 'v4' ? ', p_accepte_internes => false' : ''})`;

/** Écritures directes par des comptes connectés, soumises aux règles. */
const DIRECTES = [
  sous(ETAB),
  ecrit('update_missions_1', `UPDATE public.missions SET statut = 'EN_COURS' WHERE id = '${M(10)}'`),
  ecrit('update_missions_2', `UPDATE public.missions SET est_arret_maladie = true WHERE id = '${M(24)}'`),
  ecrit('update_missions_3', `UPDATE public.missions SET remplacement_de_mission_id = '${M(20)}' WHERE id = '${M(11)}'`),
  ecrit('update_missions_4', `UPDATE public.missions SET intitule = 'Banc MC x1' WHERE id = '${M(14)}'`),
  sous(RH), ecrit('update_missions_5', `UPDATE public.missions SET intitule = 'Banc MC x2' WHERE id = '${M(15)}'`),
  sous(ADMIN), ecrit('update_missions_6', `UPDATE public.missions SET intitule = 'Banc MC x3' WHERE id = '${M(15)}'`),
  sous(ETAB2), ecrit('insert_contrats_travail_missions_1', `INSERT INTO public.contrats_travail_missions (mission_id, etablissement_id, soignant_id, pdf_s3_key, nom_fichier, taille_octets, uploaded_by)
    VALUES ('${M(10)}', '${ETAB2}', '${S1}', 'contrats-travail/banc/a.pdf', 'a.pdf', 1, '${ETAB2}')`),
  sous(ETAB), ecrit('insert_contrats_travail_missions_2', `INSERT INTO public.contrats_travail_missions (mission_id, etablissement_id, soignant_id, pdf_s3_key, nom_fichier, taille_octets, uploaded_by)
    VALUES ('${M(24)}', '${ETAB}', '${S2}', 'contrats-travail/banc/b.pdf', 'b.pdf', 1, '${ETAB}')`),
  ecrit('insert_contrats_travail_missions_3', `INSERT INTO public.contrats_travail_missions (mission_id, etablissement_id, soignant_id, pdf_s3_key, nom_fichier, taille_octets, uploaded_by, ia_coherent, ia_verifie_le, ia_resultat)
    VALUES ('${M(25)}', '${ETAB}', '${S2}', 'contrats-travail/banc/c.pdf', 'c.pdf', 1, '${ETAB}', true, now(), '{"banc":true}')`),
  ecrit('update_candidatures_1', `UPDATE public.candidatures SET statut = 'PROPOSEE', traite_le = NULL, motif_refus = NULL WHERE id = '${U(60)}'`),
  sous(S1), appel('fn_ecrire_audit_1', `public.fn_ecrire_audit(NULL, 'SYSTEM', 'SYSTEM', NULL, NULL, NULL, '{"banc":"mc"}') IS NOT NULL`),
  lire('missions', `(SELECT jsonb_object_agg(right(id::text, 2), statut || ':' || intitule || ':' || COALESCE(est_arret_maladie::text, '-')
     || ':' || COALESCE(right(remplacement_de_mission_id::text, 2), '-')) FROM public.missions WHERE id IN ('${M(10)}', '${M(11)}', '${M(14)}', '${M(15)}', '${M(24)}'))`),
  lire('ctm', `(SELECT count(*) FROM public.contrats_travail_missions WHERE mission_id::text LIKE 'ed200000%')`),
];

/** Création de mission par fn_creer_mission_multi_jours_v3 (versions mobiles qui l'appellent) et par la v4. */
const sansIdsSql = expr => `(${expr}) - 'mission_id' - 'creneaux' - 'premier_creneau_id'`;
const CREATION_V3 = [
  sous(ETAB),
  appel('v3_proprietaire', sansIdsSql(creation('v3', 'v3 proprietaire'))),
  appel('v4_proprietaire', `${sansIdsSql(creation('v4', 'v4 proprietaire'))} - 'accepte_internes'`),
  sous(RH), appel('v3_membre_habilite', sansIdsSql(creation('v3', 'v3 membre'))),
  sous(LECTURE), appel('v3_membre_sans_permission', sansIdsSql(creation('v3', 'v3 lecture'))),
  sous(S1), appel('v3_soignant', sansIdsSql(creation('v3', 'v3 soignant'))),
  sous(ETAB2), appel('v3_etablissement_bloque', sansIdsSql(creation('v3', 'v3 bloque'))),
  sous(''), appel('v3_sans_compte', sansIdsSql(creation('v3', 'v3 sans compte'))),
  lire('v3_creees', `(SELECT jsonb_object_agg(intitule, right(etablissement_id::text, 2) || ':' || statut || ':' || accepte_internes
     || ':' || statut_validation_tva) FROM public.missions WHERE intitule LIKE 'Banc MC création v%')`),
];

/** Nouvelle proposition après un refus (12, S1) et une expiration (13, S2), puis réponse du soignant. */
const RELANCE = [
  sous(ETAB),
  appel('relance_refusee', `public.fn_proposer_mission_soignant('${M(12)}', '${S1}') - 'candidature_id'`),
  appel('relance_expiree', `public.fn_proposer_mission_soignant('${M(13)}', '${S2}') - 'candidature_id'`),
  lire('apres_relance', `(SELECT jsonb_object_agg(right(id::text, 2), statut || ':' || (cree_le = now()) || ':' || (traite_le IS NULL))
     FROM public.candidatures WHERE id IN ('${U(60)}', '${U(61)}'))`),
  lire('contexte_residuel', `(SELECT count(*) FROM private.candidature_transition_context)`),
  sous(S1), appel('reponse_refusee', `public.fn_repondre_proposition('${U(60)}', false)`),
  sous(S2), appel('reponse_expiree', `public.fn_repondre_proposition('${U(61)}', false)`),
  lire('fin', `(SELECT jsonb_object_agg(right(id::text, 2), statut) FROM public.candidatures WHERE id IN ('${U(60)}', '${U(61)}'))`),
  lire('notifications', `(SELECT count(*) FROM public.notifications WHERE destinataire_id IN ('${S1}', '${S2}') AND type = 'CANDIDATURE_PROPOSEE')`),
];

/**
 * Proposition par chaque profil, dans les trois situations : première proposition (S1, mission A), nouvelle
 * proposition après un refus (S2, mission A) et après une expiration (S1, mission B). Missions 30 à 41 et
 * candidatures 70 à 81 posées en service dans la transaction du scénario.
 */
const PROFILS = [['proprietaire', ETAB, 30], ['rh', RH, 32], ['administrateur_groupe', GROUPE, 34], ['administration', ADMIN, 36],
  ['lecture_seule', LECTURE, 38], ['pointage', POINTAGE, 40], ['autre_etablissement', ETAB2, 42]];
const HABILITATIONS = [
  SERVICE,
  `INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures, taux_horaire_base, statut, type_contrat_recherche, est_urgente)
   VALUES ${PROFILS.flatMap(([, , n]) => [mission(n, ETAB, `now() + interval '${n} days'`), mission(n + 1, ETAB, `now() + interval '${n + 1} days'`)]).join(',\n   ')};`,
  `INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, cree_le, traite_le) VALUES
   ${PROFILS.flatMap(([, , n]) => [`('${U(n + 40)}', '${M(n)}', '${S2}', 'REFUSEE', now() - interval '3 hours', now() - interval '2 hours')`,
    `('${U(n + 41)}', '${M(n + 1)}', '${S1}', 'EXPIREE', now() - interval '3 hours', now() - interval '1 hour')`]).join(',\n   ')};`,
  ...PROFILS.flatMap(([cle, compte, n]) => [sous(compte),
    appel(`${cle}_premiere`, `public.fn_proposer_mission_soignant('${M(n)}', '${S1}') - 'candidature_id'`),
    appel(`${cle}_apres_refus`, `public.fn_proposer_mission_soignant('${M(n)}', '${S2}') - 'candidature_id'`),
    appel(`${cle}_apres_expiration`, `public.fn_proposer_mission_soignant('${M(n + 1)}', '${S1}') - 'candidature_id'`)]),
  lire('lignes', `(SELECT jsonb_object_agg(right(mission_id::text, 2) || ':' || right(soignant_id::text, 2), statut)
     FROM public.candidatures WHERE mission_id IN (${PROFILS.flatMap(([, , n]) => [`'${M(n)}'`, `'${M(n + 1)}'`]).join(', ')}))`),
  lire('contexte_residuel', `(SELECT count(*) FROM private.candidature_transition_context)`),
];
const PROPOSEE = { choix_persiste: 'SALARIE', profession_requise: 'SAGE_FEMME', reactivation: false, success: true };
const REPROPOSEE = { ...PROPOSEE, reactivation: true };
const NON_AUTORISE = { error: 'Non autorisé' };
const HABILITES = ['proprietaire', 'rh', 'administrateur_groupe', 'administration'];
const NON_HABILITES = ['lecture_seule', 'pointage', 'autre_etablissement'];
/** Après : habilités admis dans les trois situations ; les autres reçoivent « Non autorisé », rien n'est écrit. */
const HABILITATIONS_APRES = {
  ...Object.fromEntries(HABILITES.flatMap(c => [[`${c}_premiere`, PROPOSEE], [`${c}_apres_refus`, REPROPOSEE], [`${c}_apres_expiration`, REPROPOSEE]])),
  ...Object.fromEntries(NON_HABILITES.flatMap(c => [[`${c}_premiere`, NON_AUTORISE], [`${c}_apres_refus`, NON_AUTORISE], [`${c}_apres_expiration`, NON_AUTORISE]])),
  lignes: Object.fromEntries(PROFILS.flatMap(([c, , n]) => {
    const h = HABILITES.includes(c);
    return [[`${n}:03`, ...(h ? ['PROPOSEE'] : [])], [`${n}:04`, h ? 'PROPOSEE' : 'REFUSEE'], [`${n + 1}:03`, h ? 'PROPOSEE' : 'EXPIREE']]
      .filter(e => e.length === 2);
  })),
  contexte_residuel: 0,
};

/** Chemins légitimes : RPC des clients (web, iOS, Android) et création directe conforme d'une ligne de contrat. */
const LEGITIMES = [
  sous(ETAB),
  appel('creation_v4', `(${creation('v4')}) - 'mission_id' - 'creneaux' - 'premier_creneau_id'`),
  appel('proposer', `public.fn_proposer_mission_soignant('${M(18)}', '${S2}') - 'candidature_id'`),
  sous(S1), appel('postuler', `public.fn_postuler_mission('${M(11)}', 'banc')`),
  sous(ETAB), appel('accepter', `public.fn_traiter_candidature((SELECT id FROM public.candidatures WHERE mission_id = '${M(11)}' AND soignant_id = '${S1}'), 'ACCEPTEE') ->> 'success'`),
  appel('annuler', `public.fn_annuler_mission_etab('${M(14)}', 'BESOIN_DISPARU', 'Banc missions et contrats') ->> 'success'`),
  appel('depot_rpc', `public.fn_uploader_contrat_travail_mission('${M(10)}', 'contrats-travail/banc/rpc.pdf', 'rpc.pdf', 2048)`),
  ecrit('depot_direct_conforme', `INSERT INTO public.contrats_travail_missions (mission_id, etablissement_id, soignant_id, pdf_s3_key, nom_fichier, taille_octets, uploaded_by)
    VALUES ('${M(16)}', '${ETAB}', '${S2}', 'contrats-travail/banc/direct.pdf', 'direct.pdf', 1, '${ETAB}')`),
  sous(LECTURE), ecrit('depot_direct_lecture_seule', `INSERT INTO public.contrats_travail_missions (mission_id, etablissement_id, soignant_id, pdf_s3_key, nom_fichier, taille_octets, uploaded_by)
    VALUES ('${M(24)}', '${ETAB}', '${S1}', 'contrats-travail/banc/lecture.pdf', 'lecture.pdf', 1, '${LECTURE}')`),
  appel('proposer_lecture_seule', `public.fn_proposer_mission_soignant('${M(15)}', '${S1}') - 'candidature_id'`),
  sous(ETAB), appel('cloture_etab', `(SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(public.fn_declarer_fin_retroactive('${M(16)}', now() + interval '1 hour', 'banc')) k)`),
  lire('lignes', `jsonb_build_object(
    'missions', (SELECT string_agg(right(id::text, 2) || ':' || statut || ':' || COALESCE(right(soignant_assigne_id::text, 2), '-'), ',' ORDER BY id)
       FROM public.missions WHERE id::text LIKE 'ed200000%'),
    'creees', (SELECT count(*) FROM public.missions WHERE etablissement_id = '${ETAB}' AND intitule LIKE 'Banc MC création%'),
    'ctm', (SELECT string_agg(right(mission_id::text, 2) || ':' || right(soignant_id::text, 2), ',' ORDER BY mission_id)
       FROM public.contrats_travail_missions WHERE mission_id::text LIKE 'ed200000%'))`),
];

/** Préparation des tests de bout en bout : M(10) ASSIGNEE → EN_COURS → TERMINEE. */
const DERIVEES = `jsonb_build_object(
  'mission', (SELECT jsonb_build_object('statut', statut, 'soignant', right(soignant_assigne_id::text, 2)) FROM public.missions WHERE id = '${M(10)}'),
  'tables', (SELECT jsonb_object_agg(t, n) FROM (VALUES
     ('notifications', (SELECT count(*) FROM public.notifications WHERE destinataire_id::text LIKE 'ed200000%')),
     ('bulletins_paie', (SELECT count(*) FROM public.bulletins_paie WHERE mission_id = '${M(10)}')),
     ('presences', (SELECT count(*) FROM public.presences WHERE mission_id = '${M(10)}')),
     ('contrats_mission', (SELECT count(*) FROM public.contrats_mission WHERE mission_id = '${M(10)}' AND statut = 'SIGNE_COMPLET'))) AS x(t, n)))`;
const PREPARATION_DIRECTE = [
  sous(ETAB),
  ecrit('en_cours', `UPDATE public.missions SET statut = 'EN_COURS' WHERE id = '${M(10)}'`),
  ecrit('terminee', `UPDATE public.missions SET statut = 'TERMINEE' WHERE id = '${M(10)}'`),
  lire('derivees', DERIVEES),
];
const PREPARATION_HELPER = [
  SERVICE,
  ecrit('en_cours', `PERFORM public.fn_test_update_mission('${M(10)}', '{"statut":"EN_COURS"}')`),
  ecrit('terminee', `PERFORM public.fn_test_update_mission('${M(10)}', '{"statut":"TERMINEE"}')`),
  lire('derivees', DERIVEES),
];

const ETAT = `SELECT jsonb_build_object(
  'missions', (SELECT string_agg(d, '+' ORDER BY o) FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) WITH ORDINALITY AS x(d, o)
      WHERE has_table_privilege('authenticated', 'public.missions', d)),
  'missions_colonnes', has_any_column_privilege('authenticated', 'public.missions', 'UPDATE'),
  'ctm', (SELECT string_agg(d, '+' ORDER BY o) FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) WITH ORDINALITY AS x(d, o)
      WHERE has_table_privilege('authenticated', 'public.contrats_travail_missions', d)),
  'ctm_insert', (SELECT md5(replace(pg_get_expr(polwithcheck, polrelid), 'public.', '')) FROM pg_policy
      WHERE polrelid = 'public.contrats_travail_missions'::regclass AND polname = 'ctm_insert'),
  'ecrire_audit', has_function_privilege('authenticated', 'public.fn_ecrire_audit(uuid,text,text,text,uuid,text,jsonb,inet,text)', 'EXECUTE'),
  'proposer', (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_proposer_mission_soignant(uuid,uuid,text)'::regprocedure),
  'proteger', (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_protect_candidature_statut()'::regprocedure),
  'inventaire', (SELECT jsonb_object_agg(signature, definition_md5) FROM private.security_definer_inventory
      WHERE signature IN ('fn_proposer_mission_soignant(uuid,uuid,text)', 'fn_protect_candidature_statut()')),
  'creation_v3', (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)'::regprocedure),
  'creation_v3_definer', (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)'::regprocedure),
  'creation_v3_categorie', (SELECT categorie FROM private.security_definer_inventory WHERE signature = 'fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)'),
  'creation_v3_inventaire', (SELECT definition_md5 FROM private.security_definer_inventory WHERE signature = 'fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)'),
  'contexte', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'candidature_transition_context_status_check'),
  'politiques', (SELECT count(*) FROM pg_policy WHERE polrelid IN ('public.missions'::regclass, 'public.contrats_travail_missions'::regclass))
) AS etat;`;

const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'ed200000%') AS comptes,
  (SELECT count(*)::int FROM public.missions WHERE etablissement_id::text LIKE 'ed200000%') AS missions,
  (SELECT count(*)::int FROM public.candidatures WHERE soignant_id::text LIKE 'ed200000%') AS candidatures,
  (SELECT count(*)::int FROM public.contrats_travail_missions WHERE mission_id::text LIKE 'ed200000%') AS contrats,
  (SELECT count(*)::int FROM private.candidature_transition_context) AS contextes;`;

const RLS_CTM = { refus: '42501', message: 'new row violates row-level security policy for table "contrats_travail_missions"' };
const DROIT_MISSIONS = { refus: '42501', message: 'permission denied for table missions' };
const EMPREINTES_APRES = { ctm_insert: '04a93effc63f2acb2466bdf896228e81', proposer: 'cf006379de50dbdf0e6cb0c961106154',
  proteger: '461ff5413523858f081c745247c1e455', creation_v3: '94b841958fd029f4b3f0092f1e03c312',
  creation_v3_definer: true, creation_v3_categorie: 'RPC_UTILISATEUR_AUTH_INTERNE', creation_v3_inventaire: '94b841958fd029f4b3f0092f1e03c312' };

/** Écritures directes, état de départ. */
const DIRECTES_DEPART = {
  "ctm": 3,
  "fn_ecrire_audit_1": {
    "message": "new row violates row-level security policy for table \"journaux_audit\"",
    "refus": "42501"
  },
  "insert_contrats_travail_missions_1": "ok:1",
  "insert_contrats_travail_missions_2": "ok:1",
  "insert_contrats_travail_missions_3": "ok:1",
  "missions": {
    "10": "EN_COURS:Banc MC 10:false:-",
    "11": "OUVERTE:Banc MC 11:false:20",
    "14": "OUVERTE:Banc MC x1:false:-",
    "15": "OUVERTE:Banc MC x3:false:-",
    "24": "ASSIGNEE:Banc MC 24:true:-"
  },
  "update_candidatures_1": {
    "message": "Transition de statut candidature non autorisée: REFUSEE → PROPOSEE",
    "refus": "P0001"
  },
  "update_missions_6": "ok:1",
  "update_missions_2": "ok:1",
  "update_missions_4": "ok:1",
  "update_missions_5": "ok:1",
  "update_missions_3": "ok:1",
  "update_missions_1": "ok:1"
};

/** Écritures directes après la migration. */
const DIRECTES_APRES = {
  "ctm": 0,
  "fn_ecrire_audit_1": {
    "message": "permission denied for function fn_ecrire_audit",
    "refus": "42501"
  },
  "insert_contrats_travail_missions_1": {
    "message": "new row violates row-level security policy for table \"contrats_travail_missions\"",
    "refus": "42501"
  },
  "insert_contrats_travail_missions_2": {
    "message": "new row violates row-level security policy for table \"contrats_travail_missions\"",
    "refus": "42501"
  },
  "insert_contrats_travail_missions_3": {
    "message": "new row violates row-level security policy for table \"contrats_travail_missions\"",
    "refus": "42501"
  },
  "missions": {
    "10": "ASSIGNEE:Banc MC 10:false:-",
    "11": "OUVERTE:Banc MC 11:false:-",
    "14": "OUVERTE:Banc MC 14:false:-",
    "15": "OUVERTE:Banc MC 15:false:-",
    "24": "ASSIGNEE:Banc MC 24:false:-"
  },
  "update_candidatures_1": {
    "message": "Transition de statut candidature non autorisée: REFUSEE → PROPOSEE",
    "refus": "P0001"
  },
  "update_missions_6": {
    "message": "permission denied for table missions",
    "refus": "42501"
  },
  "update_missions_2": {
    "message": "permission denied for table missions",
    "refus": "42501"
  },
  "update_missions_4": {
    "message": "permission denied for table missions",
    "refus": "42501"
  },
  "update_missions_5": {
    "message": "permission denied for table missions",
    "refus": "42501"
  },
  "update_missions_3": {
    "message": "permission denied for table missions",
    "refus": "42501"
  },
  "update_missions_1": {
    "message": "permission denied for table missions",
    "refus": "42501"
  }
};

/** Nouvelle proposition, état de départ. */
const RELANCE_DEPART = {
  "apres_relance": {
    "60": "REFUSEE:false:false",
    "61": "EXPIREE:false:false"
  },
  "contexte_residuel": 0,
  "fin": {
    "60": "REFUSEE",
    "61": "EXPIREE"
  },
  "notifications": 0,
  "relance_expiree": {
    "message": "Transition de statut candidature non autorisée: EXPIREE → PROPOSEE",
    "refus": "P0001"
  },
  "relance_refusee": {
    "message": "Transition de statut candidature non autorisée: REFUSEE → PROPOSEE",
    "refus": "P0001"
  },
  "reponse_expiree": {
    "error": "Cette proposition n’est plus en attente"
  },
  "reponse_refusee": {
    "error": "Cette proposition n’est plus en attente"
  }
};

/** Nouvelle proposition après la migration. */
const RELANCE_APRES = {
  "apres_relance": {
    "60": "PROPOSEE:true:true",
    "61": "PROPOSEE:true:true"
  },
  "contexte_residuel": 0,
  "fin": {
    "60": "REFUSEE",
    "61": "REFUSEE"
  },
  "notifications": 2,
  "relance_expiree": {
    "choix_persiste": "SALARIE",
    "profession_requise": "SAGE_FEMME",
    "reactivation": true,
    "success": true
  },
  "relance_refusee": {
    "choix_persiste": "SALARIE",
    "profession_requise": "SAGE_FEMME",
    "reactivation": true,
    "success": true
  },
  "reponse_expiree": {
    "message": "Proposition refusée",
    "success": true
  },
  "reponse_refusee": {
    "message": "Proposition refusée",
    "success": true
  }
};

/** Création par fn_creer_mission_multi_jours_v3 (identifiants retirés) : avant la migration. */
const CREATION_V3_ATTENDU = {
  "v3_creees": {
    "Banc MC création v3 membre": "01:OUVERTE:false:NON_REQUISE",
    "Banc MC création v3 proprietaire": "01:OUVERTE:false:NON_REQUISE",
    "Banc MC création v4 proprietaire": "01:OUVERTE:false:NON_REQUISE"
  },
  "v3_etablissement_bloque": {
    "error": "ETABLISSEMENT_NON_VERIFIE",
    "message": "Votre établissement doit être vérifié avant de publier des missions."
  },
  "v3_membre_habilite": {
    "mode_remuneration": "TAUX_HORAIRE",
    "nature_tva_prestation": null,
    "nb_creneaux": 1,
    "retrocession_pct": null,
    "statut_validation_tva": "NON_REQUISE",
    "success": true,
    "total_heures": 8,
    "type_contrat_recherche": "SALARIE"
  },
  "v3_membre_sans_permission": {
    "code": "CREATION_MISSION_INDISPONIBLE",
    "error": "La création de la mission est temporairement indisponible.",
    "success": false
  },
  "v3_proprietaire": {
    "mode_remuneration": "TAUX_HORAIRE",
    "nature_tva_prestation": null,
    "nb_creneaux": 1,
    "retrocession_pct": null,
    "statut_validation_tva": "NON_REQUISE",
    "success": true,
    "total_heures": 8,
    "type_contrat_recherche": "SALARIE"
  },
  "v3_sans_compte": {
    "error": "Accès refusé.",
    "success": false
  },
  "v3_soignant": {
    "error": "Accès refusé.",
    "success": false
  },
  "v4_proprietaire": {
    "mode_remuneration": "TAUX_HORAIRE",
    "nature_tva_prestation": null,
    "nb_creneaux": 1,
    "retrocession_pct": null,
    "statut_validation_tva": "NON_REQUISE",
    "success": true,
    "total_heures": 8,
    "type_contrat_recherche": "SALARIE"
  }
};
/** Après la migration : mêmes réponses, sauf l'appel sans compte, refusé comme par la v4. */
const CREATION_V3_APRES = { ...CREATION_V3_ATTENDU, v3_sans_compte: { refus: '28000', message: 'Non authentifié' } };

/** Chemins légitimes (identifiants retirés) : mêmes réponses avant et après. */
const LEGITIMES_ATTENDUS = {
  "accepter": "true",
  "annuler": "true",
  "cloture_etab": {
    "message": "Aucun créneau effectif ouvert à fermer pour cette mission.",
    "refus": "P0002"
  },
  "creation_v4": {
    "accepte_internes": false,
    "mode_remuneration": "TAUX_HORAIRE",
    "nature_tva_prestation": null,
    "nb_creneaux": 1,
    "retrocession_pct": null,
    "statut_validation_tva": "NON_REQUISE",
    "success": true,
    "total_heures": 8,
    "type_contrat_recherche": "SALARIE"
  },
  "depot_direct_conforme": "ok:1",
  "depot_direct_lecture_seule": {
    "message": "Permission etablissement contrats requise",
    "refus": "42501"
  },
  "depot_rpc": {
    "ok": true
  },
  "lignes": {
    "creees": 1,
    "ctm": "10:03,16:04",
    "missions": "10:ASSIGNEE:03,11:ASSIGNEE:03,12:OUVERTE:-,13:OUVERTE:-,14:ANNULEE_PAR_ETABLISSEMENT:-,15:OUVERTE:-,16:ASSIGNEE:04,18:OUVERTE:-,20:OUVERTE:-,24:ASSIGNEE:03,25:ASSIGNEE:04"
  },
  "postuler": {
    "choix_contrat": "SALARIE",
    "docs_a_completer": false,
    "documents_requis_pour": "SALARIE",
    "profession_requise": "SAGE_FEMME",
    "success": true
  },
  "proposer": {
    "choix_persiste": "SALARIE",
    "profession_requise": "SAGE_FEMME",
    "reactivation": false,
    "success": true
  },
  "proposer_lecture_seule": {
    "error": "Non autorisé"
  }
};
/** Avant la migration, le membre sans habilitation était arrêté à l'écriture de la candidature. */
const LEGITIMES_DEPART = { ...LEGITIMES_ATTENDUS, proposer_lecture_seule: { refus: '42501', message: 'Permission etablissement candidatures requise' } };

/** Préparation des tests de bout en bout : état et lignes dérivées (schéma de départ, puis fn_test_update_mission). */
/**
 * Contre-épreuve : contrôle d'appartenance à la place de l'habilitation. Première proposition des membres sans
 * habilitation arrêtée à l'écriture de la candidature ; nouvelle proposition acceptée ; autre établissement refusé.
 */
const ARRET_ECRITURE = { refus: '42501', message: 'Permission etablissement candidatures requise' };
const ACCES_REFUSE = { error: 'Accès refusé' };
const HABILITATIONS_SANS_CONTROLE = {
  ...HABILITATIONS_APRES,
  ...Object.fromEntries(['lecture_seule', 'pointage'].flatMap(c => [[`${c}_premiere`, ARRET_ECRITURE],
    [`${c}_apres_refus`, REPROPOSEE], [`${c}_apres_expiration`, REPROPOSEE]])),
  autre_etablissement_premiere: ACCES_REFUSE, autre_etablissement_apres_refus: ACCES_REFUSE, autre_etablissement_apres_expiration: ACCES_REFUSE,
  lignes: { ...HABILITATIONS_APRES.lignes, '38:04': 'PROPOSEE', '39:03': 'PROPOSEE', '40:04': 'PROPOSEE', '41:03': 'PROPOSEE' },
};

const PREPARATION_ATTENDUE = {
  "derivees": {
    "mission": {
      "soignant": "03",
      "statut": "TERMINEE"
    },
    "tables": {
      "bulletins_paie": 1,
      "contrats_mission": 1,
      "notifications": 7,
      "presences": 0
    }
  },
  "en_cours": "ok:1",
  "terminee": "ok:1"
};

test('missions, contrats de travail et nouvelle proposition : état de départ, migration, chemins légitimes inchangés', { timeout: 900_000 }, async () => {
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
  const etats = async etapes => (await un(scenario(etapes))).etats;
  const etat = async () => (await executer(ETAT))[0].etat;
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
  const sansIds = o => JSON.parse(JSON.stringify(o, (k, v) => (/_id$/.test(k) ? undefined : v)));
  // Objets `private` rejoués par le chargeur : ceux des migrations antérieures à 20261217230000 seulement (les
  // suivantes sont appliquées par le banc, à l'étape 8).
  const avant = racineAvant(DUMP_AVANT_MISSIONS_CONTRATS, { avantVersion: '20261217230000' });
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);
    // Le chargeur rejoue d'avance les objets `private` de toutes les migrations du dépôt, dont la contrainte du
    // contexte de transition de ce lot : elle reprend ici sa définition relue en production.
    await executer(`ALTER TABLE private.candidature_transition_context DROP CONSTRAINT candidature_transition_context_status_check;
      ALTER TABLE private.candidature_transition_context ADD CONSTRAINT candidature_transition_context_status_check
      CHECK (allowed_status IN ('ACCEPTEE', 'REFUSEE', 'EXPIREE'));`);
    // Lignes d'inventaire relues en production (le dump n'en porte pas les données).
    await executer(`INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification) VALUES
      ('fn_proposer_mission_soignant(uuid,uuid,text)', 'MIXTE_TENANT_ADMIN', '635d795122b1d1797248255613b4237a', 'banc'),
      ('fn_protect_candidature_statut()', 'SERVICE_ONLY_REVOQUE', '891fa1fdd9a8100f401c6dc09d33bd79', 'banc');`);
    const migration = readFileSync(join(RACINE, MIGRATION), 'utf8');
    const retour = readFileSync(join(RACINE, RETOUR), 'utf8');
    const etatDepart = await etat();

    // 1. État de départ.
    assert.deepEqual(etatDepart, {
      missions: 'SELECT+INSERT+UPDATE+DELETE', missions_colonnes: true, ctm: 'SELECT+INSERT',
      ctm_insert: '763ca1bd199ce00b34ee89346aafbc39', ecrire_audit: true,
      proposer: '635d795122b1d1797248255613b4237a', proteger: '891fa1fdd9a8100f401c6dc09d33bd79',
      creation_v3: 'e3fff2cbe1c8f8041d99a87f86da9774', creation_v3_definer: false,
      creation_v3_categorie: null, creation_v3_inventaire: null,
      inventaire: { 'fn_proposer_mission_soignant(uuid,uuid,text)': '635d795122b1d1797248255613b4237a',
        'fn_protect_candidature_statut()': '891fa1fdd9a8100f401c6dc09d33bd79' },
      contexte: "CHECK ((allowed_status = ANY (ARRAY['ACCEPTEE'::text, 'REFUSEE'::text, 'EXPIREE'::text])))",
      politiques: etatDepart.politiques,
    });
    assert.deepEqual(await etats(DIRECTES), DIRECTES_DEPART, 'état de départ inattendu');
    const creationV3Avant = sansIds(await etats(CREATION_V3));
    assert.deepEqual(creationV3Avant, CREATION_V3_ATTENDU);
    assert.deepEqual(await etats(RELANCE), RELANCE_DEPART);
    const legitimesAvant = sansIds(await etats(LEGITIMES));
    assert.deepEqual(legitimesAvant, LEGITIMES_DEPART);
    assert.deepEqual(await etats(PREPARATION_DIRECTE), PREPARATION_ATTENDUE);

    // 2. Préflight : refus avant toute écriture.
    await refuse(`BEGIN;
GRANT UPDATE (intitule) ON TABLE public.missions TO authenticated;
${migration}`, /MISSIONS_CONTRATS_PREFLIGHT : droits par colonne sur missions ou contrats_travail_missions/);
    await refuse(`BEGIN;
GRANT UPDATE ON TABLE public.contrats_travail_missions TO authenticated;
${migration}`, /MISSIONS_CONTRATS_PREFLIGHT : droits inattendus de authenticated sur contrats_travail_missions/);
    await refuse(`BEGIN;
CREATE FUNCTION public.banc_mc_invoker() RETURNS void LANGUAGE sql AS $banc$ UPDATE public.missions SET intitule = intitule WHERE false $banc$;
${migration}`, /MISSIONS_CONTRATS_PREFLIGHT : public\.banc_mc_invoker modifie une mission sans SECURITY DEFINER/);
    await refuse(`BEGIN;
CREATE FUNCTION public.banc_mc_verrou() RETURNS void LANGUAGE sql AS $banc$ SELECT 1 FROM public.missions WHERE false FOR UPDATE $banc$;
${migration}`, /MISSIONS_CONTRATS_PREFLIGHT : public\.banc_mc_verrou verrouille une mission sans SECURITY DEFINER/);
    await refuse(`BEGIN;
CREATE FUNCTION public.banc_mc_declencheur() RETURNS trigger LANGUAGE plpgsql AS $banc$ BEGIN UPDATE public.missions SET intitule = intitule WHERE false; RETURN NEW; END $banc$;
REVOKE EXECUTE ON FUNCTION public.banc_mc_declencheur() FROM PUBLIC;
CREATE TRIGGER banc_mc_declencheur AFTER INSERT ON public.candidatures FOR EACH ROW EXECUTE FUNCTION public.banc_mc_declencheur();
${migration}`, /MISSIONS_CONTRATS_PREFLIGHT : la fonction de déclencheur public\.banc_mc_declencheur écrit ou verrouille une mission sans SECURITY DEFINER/);
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION ${'public.fn_creer_mission_multi_jours_v3(p_intitule text, p_description text, p_profession_requise type_profession, p_service text, p_taux_horaire_base numeric, p_est_urgente boolean, p_niveau_urgence integer, p_mode_attribution text, p_specialite_medicale_requise text, p_accepte_non_specialises boolean, p_creneaux jsonb, p_type_contrat_recherche text, p_mode_remuneration text, p_retrocession_pct numeric, p_nature_tva_prestation text)'}
 RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $banc$ BEGIN RETURN '{}'::jsonb; END $banc$;
${migration}`, /MISSIONS_CONTRATS_PREFLIGHT : fn_creer_mission_multi_jours_v3 absente, différente du corps relu/);
    await refuse(`BEGIN;
ALTER POLICY ctm_insert ON public.contrats_travail_missions WITH CHECK (true);
${migration}`, /MISSIONS_CONTRATS_PREFLIGHT : politique ctm_insert absente ou différente/);
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION public.fn_protect_candidature_statut() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $banc$ BEGIN RETURN NEW; END $banc$;
${migration}`, /MISSIONS_CONTRATS_PREFLIGHT : public\.fn_protect_candidature_statut\(\) absente ou différente du corps relu/);
    await refuse(`BEGIN;
CREATE FUNCTION public.banc_mc_audit() RETURNS uuid LANGUAGE sql AS $banc$ SELECT public.fn_ecrire_audit(NULL, 'SYSTEM', 'SYSTEM', NULL, NULL, NULL, '{}') $banc$;
${migration}`, /MISSIONS_CONTRATS_PREFLIGHT : .*fn_ecrire_audit/);
    assert.deepEqual(await etat(), etatDepart, 'un refus du préflight a laissé une trace');

    // 3. La migration telle quelle, puis une seconde fois (rejeu sans effet).
    const attenduApres = { ...etatDepart, ...EMPREINTES_APRES, missions: 'SELECT+INSERT+DELETE', missions_colonnes: false,
      ecrire_audit: false, inventaire: { 'fn_proposer_mission_soignant(uuid,uuid,text)': EMPREINTES_APRES.proposer,
        'fn_protect_candidature_statut()': EMPREINTES_APRES.proteger },
      contexte: "CHECK ((allowed_status = ANY (ARRAY['ACCEPTEE'::text, 'REFUSEE'::text, 'EXPIREE'::text, 'PROPOSEE'::text])))" };
    await executer(migration);
    assert.deepEqual(await etat(), attenduApres);
    await executer(migration);
    assert.deepEqual(await etat(), attenduApres, 'le rejeu a modifié un droit, la politique ou une fonction');

    // 4. Après : écritures directes soumises aux règles.
    const directes = await etats(DIRECTES);
    assert.deepEqual(directes, DIRECTES_APRES);
    for (const cle of ['update_missions_1', 'update_missions_2', 'update_missions_3',
      'update_missions_4', 'update_missions_5', 'update_missions_6']) {
      assert.deepEqual(directes[cle], DROIT_MISSIONS, cle);
    }
    for (const cle of ['insert_contrats_travail_missions_1', 'insert_contrats_travail_missions_2', 'insert_contrats_travail_missions_3']) {
      assert.deepEqual(directes[cle], RLS_CTM, cle);
    }

    // 4 bis. Création par la v3 : mêmes réponses et mêmes missions qu'avant ; sans compte : refus.
    const creationV3Apres = sansIds(await etats(CREATION_V3));
    assert.deepEqual(creationV3Apres, CREATION_V3_APRES);
    for (const cle of ['v3_proprietaire', 'v3_membre_habilite']) assert.deepEqual(creationV3Apres[cle], creationV3Apres.v4_proprietaire, cle);

    // 5. Nouvelle proposition après un refus et une expiration : date du serveur, réponse possible.
    const relance = await etats(RELANCE);
    assert.deepEqual(relance, RELANCE_APRES);
    assert.deepEqual(relance.apres_relance, { 60: 'PROPOSEE:true:true', 61: 'PROPOSEE:true:true' });
    assert.equal(relance.contexte_residuel, 0);

    // 6. Chemins légitimes : mêmes réponses qu'avant ; préparation des tests de bout en bout : même état.
    const legitimesApres = sansIds(await etats(LEGITIMES));
    assert.deepEqual({ ...legitimesApres, proposer_lecture_seule: legitimesAvant.proposer_lecture_seule }, legitimesAvant,
      'un chemin légitime a changé de réponse');
    assert.deepEqual(legitimesApres, LEGITIMES_ATTENDUS);

    // 6 bis. Proposition : même habilitation que fn_traiter_candidature, dans les trois situations.
    assert.deepEqual(await etats(HABILITATIONS), HABILITATIONS_APRES);
    // Contre-épreuve : corps de la migration avec le contrôle d'appartenance de départ à la place de l'habilitation.
    const proposer = migration.match(/CREATE OR REPLACE FUNCTION public\.fn_proposer_mission_soignant\([\s\S]*?\$function\$;/)[0];
    const habilitation = `  IF public.fn_a_permission_etablissement('candidatures', v_mission.etablissement_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('error', 'Non autorisé');
  END IF;
`;
    assert.equal(proposer.split(habilitation).length - 1, 1);
    const parAppartenance = proposer.replace(habilitation, () => `  IF NOT public.est_admin()
     AND v_mission.etablissement_id IS DISTINCT FROM public.mon_etablissement_id() THEN
    RETURN jsonb_build_object('error', 'Accès refusé');
  END IF;
`);
    assert.deepEqual(await etats([`RESET ROLE;\n${parAppartenance}`, ...HABILITATIONS]), HABILITATIONS_SANS_CONTROLE);
    assert.deepEqual(await etats(PREPARATION_HELPER), PREPARATION_ATTENDUE);

    // 7. Retour arrière : exécuté tel quel, il rend l'état de départ (transaction annulée).
    assert.deepEqual((await un(`BEGIN;\n${retour}\n${ETAT}`)).etat, etatDepart, 'le retour arrière ne rend pas l\'état de départ');
    assert.deepEqual(await etat(), attenduApres, 'le retour arrière annulé a laissé une trace');

    // 8. Après les migrations précédentes du dépôt, appliquées dans l'ordre : même preuve.
    const prealables = MIGRATIONS_PREALABLES.map(f => join(process.env.BANC_MC_PREALABLES ?? RACINE, f));
    assert.deepEqual(prealables.filter(f => !existsSync(f)), [], 'migration précédente absente : la preuve après elle est requise');
    {
      await executer(retour);
      assert.deepEqual(await etat(), etatDepart);
      for (const f of prealables) await executer(readFileSync(f, 'utf8'));
      await executer(migration);
      await executer(migration);
      assert.deepEqual(await etat(), attenduApres);
      assert.deepEqual(await etats(DIRECTES), DIRECTES_APRES);
      assert.deepEqual(sansIds(await etats(CREATION_V3)), CREATION_V3_APRES);
      assert.deepEqual(await etats(RELANCE), RELANCE_APRES);
      assert.deepEqual(sansIds(await etats(LEGITIMES)), LEGITIMES_ATTENDUS);
      assert.deepEqual(await etats(HABILITATIONS), HABILITATIONS_APRES);
      assert.deepEqual(await etats(PREPARATION_HELPER), PREPARATION_ATTENDUE);
      console.log('Banc missions et contrats : preuve rejouée après les migrations 20261217230000, 20261218090000 et 20261219090000.');
    }

    assert.deepEqual((await executer(RESIDUS))[0], { comptes: 0, missions: 0, candidatures: 0, contrats: 0, contextes: 0 });
    console.log('Banc missions et contrats : état de départ relu, préflight refusé neuf fois, migration et rejeu, règles appliquées, nouvelle proposition, chemins légitimes inchangés, retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
