// Modifications réservées aux fonctions serveur (migration 20261219090000) — preuve en exécution.
//
// Schéma du dépôt épinglé AVANT la migration (dump de main au 17/12/2026, DUMP_AVANT_MODIFICATIONS_DIRECTES), puis la
// migration telle quelle. Chaque parcours tourne dans une transaction annulée ; chaque étape d'un compte s'exécute sous
// le rôle `authenticated` et le JWT de ce compte (RLS active).
//
// Règle : une décision portée par une ligne (notation, paiement, scan de pointage, entrée du journal d'audit, date
// de création d'une candidature) n'est posée que par les fonctions serveur qui en portent les contrôles, par
// service_role ou par l'administration.
//
// Prouvé ici :
//   1. état de départ : celui relu en production (droits de table, réponses des écritures directes de la liste) ;
//   2. préflight : droit inattendu, droit par colonne, fonction d'écriture SECURITY INVOKER, verrou de ligne posé par une
//      fonction SECURITY INVOKER exécutable par un compte : la migration s'arrête avant toute écriture ;
//   3. la migration, puis son rejeu sans effet ; droits, droits par colonne et déclencheur attendus ;
//   4. après : droit UPDATE refusé sur notations_missions, paiements_soignant et scans_pointage, droit INSERT refusé sur
//      journaux_audit, date de création d'une candidature posée par le serveur pour un compte connecté ;
//   5. chemins légitimes identiques avant et après, et réussis : candidature, proposition et réponse, invitation directe
//      par le propriétaire (avec relecture de la ligne créée), par un membre d'équipe habilité et par un administrateur
//      de groupe (refusée pour un membre sans l'habilitation), upsert d'une invitation sans date, réponse à
//      l'invitation, date explicite posée par service_role, par l'administration et par une fonction SECURITY DEFINER,
//      scan, clôture du pointage par l'établissement, notation, modification et signalement d'une notation,
//      déclaration, modification de référence et confirmation d'un paiement, audit par fonction serveur, journal de
//      connexion, attestation ;
//   6. retour arrière (db/modifications-directes-serveur/avant/) ;
//   7. si la migration 20261217230000 est dans le dépôt : même preuve sur l'état qu'elle laisse ; aucun résidu.
//
// Non prouvé ici : le schéma réel (production), relu après déploiement ; les écrans (aucun client modifié).
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/modifications-directes-serveur.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { charger, moteurPglite, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_MODIFICATIONS_DIRECTES, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION = 'supabase/migrations/20261219090000_modifications_directes_reservees_serveur.sql';
export const MIGRATION_LOT_1 = 'supabase/migrations/20261217230000_ecritures_directes_reservees_serveur.sql';
export const BASE_CI = 'modifications_directes_banc';
export const RETOUR = 'db/modifications-directes-serveur/avant/droits_et_date.sql';
export const TABLES = Object.freeze(['notations_missions', 'paiements_soignant', 'scans_pointage', 'journaux_audit', 'candidatures']);

const U = n => `ed190000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ETAB = U(1);      // établissement des missions (compte propriétaire)
const ETAB2 = U(2);     // autre établissement
const S1 = U(3);        // soignant titulaire de la mission 10
const S2 = U(4);        // soignant titulaire de la mission 16
const RH = U(5);        // membre d'équipe habilité (candidatures)
const LECTURE = U(6);   // membre d'équipe sans l'habilitation
const GROUPE = U(7);    // administrateur de groupe
const ADMIN = U(9);     // administration de la plateforme
const M = n => U(n);    // 10, 16 du jour ; 11 candidature ; 12-15 invitations ; 18 proposition ; 19 candidature existante ; 21-23 dates explicites

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

const compteAuth = (id, role) => `('${id}', '00000000-0000-0000-0000-000000000000', 'banc-md-${id.slice(-2)}@example.invalid', 'authenticated', 'authenticated', '{"role":"${role}"}', now())`;
const mission = (n, etab, debut) => `('${M(n)}', '${etab}', 'Banc MD ${n}', 'SAGE_FEMME', ${debut}, ${debut} + interval '8 hours', 8, 30, 'OUVERTE', 'SALARIE', false)`;

/** Deux établissements, trois membres d'équipe, deux soignants (documents vérifiés) ; missions 10 et 16 attribuées. */
const FIXTURES = `
BEGIN;
SET LOCAL row_security = on;
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('jolene.admin_seed_override_reason', 'Banc modifications directes : fixtures annulées', true);
INSERT INTO public.regles_exercice_profession (profession, types_exercice_autorises)
SELECT 'SAGE_FEMME', ARRAY['SALARIE','LIBERAL'] WHERE NOT EXISTS (SELECT 1 FROM public.regles_exercice_profession WHERE profession = 'SAGE_FEMME');
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at) VALUES
 ${[[ETAB, 'ADMIN_ETABLISSEMENT'], [ETAB2, 'ADMIN_ETABLISSEMENT'], [S1, 'SOIGNANT'], [S2, 'SOIGNANT'], [RH, 'ADMIN_ETABLISSEMENT'],
    [LECTURE, 'ADMIN_ETABLISSEMENT'], [GROUPE, 'ADMIN_GROUPE'], [ADMIN, 'ADMIN_PLATEFORME']].map(([i, r]) => compteAuth(i, r)).join(',\n ')};
INSERT INTO public.groupes_sante (id, nom, email_admin) VALUES ('${U(8)}', 'Groupe banc MD', 'banc-md-08@example.invalid');
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test, adresse_lat, adresse_lng, groupe_sante_id)
VALUES ('${ETAB}', 'Banc MD', '99319000000101', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001', 'banc-md-01@example.invalid', false, 48.8566, 2.3522, '${U(8)}'),
       ('${ETAB2}', 'Banc MD 2', '99319000000102', 'CLINIQUE_PRIVEE', '2 rue du Banc', 'Paris', '75001', 'banc-md-02@example.invalid', false, 48.8566, 2.3522, NULL);
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${ADMIN}', 'Banc', 'Admin', 'banc-md-09@example.invalid', true, ARRAY['Dashboard', 'Utilisateurs', 'Missions',
  'Litiges & contrats', 'Finances', 'Messagerie', 'Conformité & Technique', 'Fondateur']::text[]);
INSERT INTO public.admins_groupe_sante (groupe_id, utilisateur_id, role) VALUES ('${U(8)}', '${GROUPE}', 'ADMINISTRATEUR');
INSERT INTO public.membres_etablissement (etablissement_id, user_id, role, actif) VALUES
 ('${ETAB}', '${RH}', 'RH', true), ('${ETAB}', '${LECTURE}', 'LECTURE_SEULE', true), ('${ETAB}', '${GROUPE}', 'ADMIN_GROUPE', true);
INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test, date_naissance) VALUES
 ('${S1}', 'banc-md-03@example.invalid', 'MDBanc', 'Un', 'SAGE_FEMME', 'SALARIE', false, date '1990-01-01'),
 ('${S2}', 'banc-md-04@example.invalid', 'MDBanc', 'Deux', 'SAGE_FEMME', 'SALARIE', false, date '1991-01-01');
UPDATE public.soignants SET rpps_verifie = true WHERE id IN ('${S1}', '${S2}');
DO $docs$
DECLARE t text; s uuid;
BEGIN
  FOREACH s IN ARRAY ARRAY['${S1}', '${S2}']::uuid[] LOOP
    FOR t IN SELECT unnest(enum_range(NULL::public.type_document))::text LOOP
      BEGIN
        INSERT INTO public.documents_soignants (soignant_id, type_document, libelle, s3_cle, nom_fichier, type_mime, statut_verification, verifie_le, valide_depuis, valide_jusqua)
        VALUES (s, t::public.type_document, 'banc', 'banc-md/' || s || '/' || t || '.pdf', t || '.pdf', 'application/pdf', 'VERIFIE', now(), current_date - 30, current_date + 3650);
      EXCEPTION WHEN OTHERS THEN NULL; END;
    END LOOP;
  END LOOP;
END $docs$;
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures, taux_horaire_base, statut, type_contrat_recherche, est_urgente)
VALUES ${[mission(10, ETAB, "now() + interval '10 minutes'"), mission(16, ETAB, "now() + interval '10 minutes'"),
    mission(11, ETAB, "now() + interval '10 days'"), mission(12, ETAB, "now() + interval '11 days'"), mission(13, ETAB, "now() + interval '12 days'"),
    mission(14, ETAB, "now() + interval '13 days'"), mission(15, ETAB, "now() + interval '14 days'"), mission(18, ETAB, "now() + interval '15 days'"),
    mission(19, ETAB, "now() + interval '16 days'"),
    mission(21, ETAB, "now() + interval '17 days'"), mission(22, ETAB, "now() + interval '18 days'"), mission(23, ETAB, "now() + interval '19 days'"),
    mission(20, ETAB2, "now() + interval '5 days'")].join(',\n       ')};
UPDATE public.missions SET mode_attribution = 'CANDIDATURE' WHERE id IN ('${M(11)}', '${M(18)}', '${M(19)}');
SELECT public.fn_finaliser_attribution_mission('${M(10)}', '${S1}', 'SALARIE');
SELECT public.fn_finaliser_attribution_mission('${M(16)}', '${S2}', 'SALARIE');
UPDATE public.contrats_mission SET statut = 'SIGNE_COMPLET', signature_soignant = true, signature_soignant_le = now(),
  signature_etablissement = true, signature_etablissement_le = now(), modifie_le = now() WHERE mission_id IN ('${M(10)}', '${M(16)}');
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
/** Création avec relecture de la ligne créée (`insert(...).select('id')` côté client) : date posée par le serveur ? */
const creeEtRelit = (cle, sql) => `DO $c$ DECLARE v_id uuid; v_date timestamptz; BEGIN ${sql} RETURNING id, cree_le INTO v_id, v_date;
  INSERT INTO banc_etats VALUES ('${cle}', jsonb_build_object('id_relu', v_id IS NOT NULL, 'date_serveur', v_date = now()));
EXCEPTION WHEN OTHERS THEN INSERT INTO banc_etats VALUES ('${cle}', jsonb_build_object('refus', SQLSTATE, 'message', SQLERRM)); END $c$;`;
const lire = (cle, expr) => `RESET ROLE;\nINSERT INTO banc_etats SELECT '${cle}', to_jsonb((${expr}));`;
const scenario = (etapes, prealable = []) => `${FIXTURES}
${prealable.join('\n')}
${etapes.join('\n')}
RESET ROLE;
SELECT jsonb_object_agg(cle, etat) AS etats FROM banc_etats;`;

const presenceDe = (m, s) => `(SELECT id FROM public.presences WHERE mission_id = '${m}' AND soignant_id = '${s}')`;
const candidatureDe = (m, s) => `(SELECT id FROM public.candidatures WHERE mission_id = '${m}' AND soignant_id = '${s}')`;
const notationDe = (m, sens) => `(SELECT id FROM public.notations_missions WHERE mission_id = '${m}' AND sens = '${sens}')`;
const paiementDe = m => `(SELECT id FROM public.paiements_soignant WHERE mission_id = '${m}')`;

/** Lignes posées par le service (contexte système) pour les écritures directes de la liste. */
const PREALABLE = [
  SERVICE,
  `INSERT INTO public.notations_missions (id, mission_id, note_id, notateur_id, sens, critere_1, critere_2, critere_3, critere_4)
   VALUES ('${U(40)}', '${M(10)}', '${ETAB}', '${S1}', 'SOIGNANT_VERS_ETAB', 5, 5, 5, 5),
          ('${U(41)}', '${M(10)}', '${S1}', '${ETAB}', 'ETAB_VERS_SOIGNANT', 2, 2, 2, 2);`,
  `UPDATE public.notations_missions SET masque = true, masque_le = now() WHERE id = '${U(41)}';`,
  `INSERT INTO public.paiements_soignant (id, mission_id, soignant_id, etablissement_id, montant_net, methode, statut, confirme_par_etablissement)
   VALUES ('${U(50)}', '${M(16)}', '${S2}', '${ETAB}', 100, 'VIREMENT', 'DECLARE', true);`,
  `INSERT INTO public.candidatures (id, mission_id, soignant_id, statut) VALUES ('${U(60)}', '${M(19)}', '${S1}', 'EN_ATTENTE');`,
  sous(S2),
  appel('prealable_scan', `public.fn_scanner_code_pointage((SELECT code_pointage_actif FROM public.missions WHERE id = '${M(16)}')) ->> 'type_scan_effectue'`),
];

/** Écritures directes (hors fonction serveur) par des comptes connectés, soumises à la règle. */
const DIRECTES = [
  sous(S1), ecrit('update_notations_missions_1', `UPDATE public.notations_missions SET critere_1 = 1, publie_le = now() WHERE id = '${U(40)}'`),
  sous(ETAB), ecrit('update_notations_missions_2', `UPDATE public.notations_missions SET masque = false, masque_le = NULL, publie_le = now() WHERE id = '${U(41)}'`),
  sous(S2), ecrit('update_paiements_soignant_1', `UPDATE public.paiements_soignant SET confirme_par_etablissement = false, confirme_par_etablissement_le = NULL WHERE id = '${U(50)}'`),
  sous(ETAB), ecrit('update_paiements_soignant_2', `UPDATE public.paiements_soignant SET confirme_par_soignant = true, confirme_par_soignant_le = now(), statut = 'CONFIRME' WHERE id = '${U(50)}'`),
  sous(S1), ecrit('insert_journaux_audit_1', `INSERT INTO public.journaux_audit (acteur_id, type_acteur, action, details) VALUES ('${S1}', 'SOIGNANT', 'SYSTEM', '{"banc":"md"}')`),
  ecrit('insert_journaux_audit_2', `INSERT INTO public.journaux_audit (acteur_id, type_acteur, action, details) VALUES (NULL, 'SYSTEM', 'SYSTEM', '{"banc":"md"}')`),
  appel('insert_journaux_audit_fn_ecrire_audit', `public.fn_ecrire_audit(NULL, 'SYSTEM', 'SYSTEM', NULL, NULL, NULL, '{"banc":"md"}') IS NOT NULL`),
  sous(ETAB2), ecrit('update_scans_pointage_1', `UPDATE public.scans_pointage SET valide_par_etab = true, valide_le = now(), valide_par = '${ETAB2}' WHERE mission_id = '${M(16)}'`),
  sous(ETAB), ecrit('update_scans_pointage_2', `UPDATE public.scans_pointage SET horodatage_arrondi = horodatage_arrondi - interval '2 hours' WHERE mission_id = '${M(16)}'`),
  ecrit('insert_candidature_date_1', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message, cree_le) VALUES ('${M(12)}', '${S2}', 'PROPOSEE', 'banc', now() - interval '1 day')`),
  ecrit('update_candidature_date_1', `UPDATE public.candidatures SET cree_le = now() - interval '1 day' WHERE id = '${U(60)}'`),
  sous(RH), ecrit('insert_candidature_date_2', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message, cree_le) VALUES ('${M(13)}', '${S2}', 'PROPOSEE', 'banc', now() + interval '1 day')`),
  sous(GROUPE), ecrit('insert_candidature_date_3', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message, cree_le) VALUES ('${M(14)}', '${S2}', 'PROPOSEE', 'banc', now() - interval '1 hour')`),
  sous(S1), ecrit('update_candidature_date_2', `UPDATE public.candidatures SET cree_le = now() - interval '1 day' WHERE id = '${U(60)}'`),
];

/** Chemins légitimes : RPC des clients (web, iOS, Android) et invitation directe d'un établissement. */
const LEGITIMES = [
  sous(S2), appel('postuler', `public.fn_postuler_mission('${M(11)}', 'banc')`),
  sous(ETAB), appel('proposer_rpc', `public.fn_proposer_mission_soignant('${M(18)}', '${S2}')`),
  sous(S2), appel('repondre_proposition', `public.fn_repondre_proposition(${candidatureDe(M(18), S2)}, false)`),
  sous(ETAB), creeEtRelit('invitation_proprietaire', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message) VALUES ('${M(12)}', '${S1}', 'PROPOSEE', 'banc')`),
  sous(RH), creeEtRelit('invitation_membre_habilite', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message) VALUES ('${M(13)}', '${S1}', 'PROPOSEE', 'banc')`),
  sous(LECTURE), creeEtRelit('invitation_membre_sans_habilitation', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message) VALUES ('${M(14)}', '${S1}', 'PROPOSEE', 'banc')`),
  sous(GROUPE), creeEtRelit('invitation_administrateur_groupe', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message) VALUES ('${M(15)}', '${S1}', 'PROPOSEE', 'banc')`),
  // Upsert d'une invitation sans date (client) : création ou mise à jour, date du serveur.
  sous(ETAB), ecrit('upsert_invitation_sans_date', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message) VALUES ('${M(15)}', '${S1}', 'PROPOSEE', 'banc 2')
    ON CONFLICT (mission_id, soignant_id) DO UPDATE SET message = EXCLUDED.message`),
  // Date explicite : service_role, administration, fonction SECURITY DEFINER (contextes exemptés).
  SERVICE, ecrit('date_explicite_service', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message, cree_le) VALUES ('${M(21)}', '${S1}', 'PROPOSEE', 'banc', now() - interval '1 day')`),
  ecrit('date_explicite_service_modifiee', `UPDATE public.candidatures SET cree_le = now() - interval '2 days' WHERE mission_id = '${M(21)}'`),
  sous(ADMIN), ecrit('date_explicite_admin', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message, cree_le) VALUES ('${M(22)}', '${S1}', 'PROPOSEE', 'banc', now() - interval '1 day')`),
  ecrit('date_explicite_admin_modifiee', `UPDATE public.candidatures SET cree_le = now() - interval '2 days' WHERE mission_id = '${M(22)}'`),
  SERVICE, `CREATE FUNCTION public.banc_md_candidature_datee(p_mission uuid, p_soignant uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public' AS $banc$ BEGIN
    INSERT INTO public.candidatures (mission_id, soignant_id, statut, message, cree_le) VALUES (p_mission, p_soignant, 'PROPOSEE', 'banc', now() - interval '1 day');
    UPDATE public.candidatures SET cree_le = now() - interval '2 days' WHERE mission_id = p_mission AND soignant_id = p_soignant;
    RETURN 1; END $banc$;
  GRANT EXECUTE ON FUNCTION public.banc_md_candidature_datee(uuid, uuid) TO authenticated;`,
  sous(ETAB), appel('date_explicite_fonction_serveur', `public.banc_md_candidature_datee('${M(23)}', '${S1}')`),
  sous(S1), appel('repondre_invitation', `public.fn_repondre_proposition(${candidatureDe(M(12), S1)}, false)`),
  sous(S2), appel('scan', `public.fn_scanner_code_pointage((SELECT code_pointage_actif FROM public.missions WHERE id = '${M(16)}')) - 'horodatage_arrondi' - 'horodatage_effectif' - 'creneau_effectif_id'`),
  sous(ETAB), appel('cloture_etab', `(SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(public.fn_declarer_fin_retroactive('${M(16)}', now() + interval '1 hour', 'banc')) k)`),
  SERVICE, `UPDATE public.missions SET statut = 'EN_COURS' WHERE id IN ('${M(10)}', '${M(16)}') AND statut = 'ASSIGNEE';`,
  `UPDATE public.missions SET statut = 'TERMINEE' WHERE id IN ('${M(10)}', '${M(16)}');`,
  sous(S1), appel('notation', `public.fn_creer_notation_mission('${M(10)}', 'SOIGNANT_VERS_ETAB', 5, 5, 5, 5) ->> 'success'`),
  appel('notation_modifiee', `public.fn_modifier_notation_mission(${notationDe(M(10), 'SOIGNANT_VERS_ETAB')}, 4, 4, 4, 4, 'banc')`),
  // Notation non publiée : invisible pour l'établissement noté (double aveugle), son identifiant est relu par le service.
  lire('notation_id', notationDe(M(10), 'SOIGNANT_VERS_ETAB')),
  sous(ETAB), appel('notation_signalee', `public.fn_signaler_notation((SELECT (etat #>> '{}')::uuid FROM banc_etats WHERE cle = 'notation_id'), 'banc')`),
  appel('paiement_declare', `public.fn_declarer_paiement_soignant_v2('${M(16)}', 100, 100, 'VIREMENT', 'BANC-1', current_date, true) - 'paiement_id' - 'echeance'`),
  appel('paiement_reference', `public.fn_modifier_reference_paiement(${paiementDe(M(16))}, 'BANC-2')`),
  sous(S2), appel('paiement_confirme', `public.fn_confirmer_paiement_soignant(${paiementDe(M(16))}) - 'confirme_le'`),
  sous(S1), appel('audit_fonction_serveur', `public.fn_ecrire_audit_safe('${S1}', 'SOIGNANT', 'SYSTEM', 'mission', '${M(10)}', NULL, '{"banc":"md"}') - 'id'`),
  appel('audit_connexion', `public.fn_audit_connexion('CONNEXION') - 'id'`),
  appel('attestation', `public.fn_signer_attestation_sante() ->> 'success'`),
  lire('lignes', `jsonb_build_object(
    'notation', (SELECT jsonb_build_object('c1', critere_1, 'signalee', signale) FROM public.notations_missions WHERE mission_id = '${M(10)}' AND sens = 'SOIGNANT_VERS_ETAB'),
    'paiement', (SELECT jsonb_build_object('statut', statut, 'reference', reference_virement, 'cps', confirme_par_soignant) FROM public.paiements_soignant WHERE mission_id = '${M(16)}'),
    'scans', (SELECT count(*) FROM public.scans_pointage WHERE mission_id::text LIKE 'ed190000%'),
    'audits', (SELECT count(*) FROM public.journaux_audit WHERE acteur_id::text LIKE 'ed190000%'),
    'candidatures', (SELECT string_agg(right(mission_id::text, 2) || ':' || right(soignant_id::text, 2) || ':' || statut
       || CASE WHEN cree_le = now() THEN '' ELSE ':date' END, ',' ORDER BY mission_id, soignant_id) FROM public.candidatures WHERE mission_id::text LIKE 'ed190000%'))`),
];

const ETAT = `SELECT jsonb_build_object(
  'droits', (SELECT jsonb_object_agg(t, (SELECT string_agg(d, '+' ORDER BY o) FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) WITH ORDINALITY AS x(d, o)
      WHERE has_table_privilege('authenticated', 'public.' || t, d))) FROM unnest(ARRAY[${TABLES.map(t => `'${t}'`).join(', ')}]) AS t),
  'colonnes', (SELECT jsonb_object_agg(t, (SELECT string_agg(d, '+' ORDER BY o) FROM unnest(ARRAY['INSERT','UPDATE']) WITH ORDINALITY AS x(d, o)
      WHERE has_any_column_privilege('authenticated', 'public.' || t, d))) FROM unnest(ARRAY[${TABLES.map(t => `'${t}'`).join(', ')}]) AS t),
  'declencheur', (SELECT md5(p.prosrc) || ':' || p.prosecdef || ':' || t.tgenabled::text FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid = 'public.candidatures'::regclass AND t.tgname = 'trg_00_candidature_date_serveur'),
  'fonction', (SELECT count(*) FROM pg_proc WHERE proname = 'fn_trg_candidature_date_serveur'),
  'politiques', (SELECT count(*) FROM pg_policy WHERE polrelid = ANY (ARRAY[${TABLES.map(t => `'public.${t}'::regclass`).join(', ')}]))
) AS etat;`;
const DROITS_AVANT = { notations_missions: 'SELECT+INSERT+UPDATE', paiements_soignant: 'SELECT+INSERT+UPDATE',
  scans_pointage: 'SELECT+INSERT+UPDATE', journaux_audit: 'SELECT+INSERT', candidatures: 'SELECT+INSERT+UPDATE' };
const DROITS_APRES = { notations_missions: 'SELECT+INSERT', paiements_soignant: 'SELECT+INSERT', scans_pointage: 'SELECT+INSERT',
  journaux_audit: 'SELECT', candidatures: 'SELECT+INSERT+UPDATE' };
const COLONNES_AVANT = { notations_missions: 'INSERT+UPDATE', paiements_soignant: 'INSERT+UPDATE', scans_pointage: 'INSERT+UPDATE',
  journaux_audit: 'INSERT', candidatures: 'INSERT+UPDATE' };
const COLONNES_APRES = { notations_missions: 'INSERT', paiements_soignant: 'INSERT', scans_pointage: 'INSERT', journaux_audit: null,
  candidatures: 'INSERT+UPDATE' };
// Avec la migration 20261217230000 (droit INSERT retiré sur notations_missions et scans_pointage).
const sansInsert = v => v.split('+').filter(d => d !== 'INSERT').join('+') || null;
const AVEC_LOT_1 = o => ({ ...o, notations_missions: sansInsert(o.notations_missions), scans_pointage: sansInsert(o.scans_pointage) });
export const EMPREINTE_DECLENCHEUR = '667036e17fce4d4abd337319d43423ad';

const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'ed190000%') AS comptes,
  (SELECT count(*)::int FROM pg_proc WHERE proname = 'banc_md_candidature_datee') AS fonctions,
  (SELECT count(*)::int FROM public.missions WHERE id::text LIKE 'ed190000%') AS missions,
  (SELECT count(*)::int FROM public.candidatures WHERE soignant_id::text LIKE 'ed190000%') AS candidatures,
  (SELECT count(*)::int FROM public.journaux_audit WHERE acteur_id::text LIKE 'ed190000%') AS audits;`;

const REFUS_DROIT = message => ({ refus: '42501', message });
const REFUS_DATE = { refus: '42501', message: 'CANDIDATURE_DATE_SERVEUR' };
const DIRECTES_DEPART = Object.freeze({
  prealable_scan: 'OUVERTURE',
  update_notations_missions_1: 'ok:1', update_notations_missions_2: 'ok:1', update_paiements_soignant_1: 'ok:1',
  update_paiements_soignant_2: 'ok:1', insert_journaux_audit_1: 'ok:1', insert_journaux_audit_2: 'ok:1',
  // fn_ecrire_audit (SECURITY INVOKER) appelée directement : la ligne relue (RETURNING) n'est pas lisible par le compte.
  insert_journaux_audit_fn_ecrire_audit: { refus: '42501', message: 'new row violates row-level security policy for table "journaux_audit"' },
  update_scans_pointage_1: 'ok:1', update_scans_pointage_2: 'ok:1', insert_candidature_date_1: 'ok:1',
  update_candidature_date_1: 'ok:1', insert_candidature_date_2: 'ok:1', insert_candidature_date_3: 'ok:1',
  update_candidature_date_2: 'ok:1',
});
const DIRECTES_APRES = Object.freeze({
  prealable_scan: 'OUVERTURE',
  update_notations_missions_1: REFUS_DROIT('permission denied for table notations_missions'),
  update_notations_missions_2: REFUS_DROIT('permission denied for table notations_missions'),
  update_paiements_soignant_1: REFUS_DROIT('permission denied for table paiements_soignant'),
  update_paiements_soignant_2: REFUS_DROIT('permission denied for table paiements_soignant'),
  insert_journaux_audit_1: REFUS_DROIT('permission denied for table journaux_audit'),
  insert_journaux_audit_2: REFUS_DROIT('permission denied for table journaux_audit'),
  insert_journaux_audit_fn_ecrire_audit: REFUS_DROIT('permission denied for table journaux_audit'),
  update_scans_pointage_1: REFUS_DROIT('permission denied for table scans_pointage'),
  update_scans_pointage_2: REFUS_DROIT('permission denied for table scans_pointage'),
  insert_candidature_date_1: REFUS_DATE, update_candidature_date_1: REFUS_DATE, insert_candidature_date_2: REFUS_DATE,
  insert_candidature_date_3: REFUS_DATE, update_candidature_date_2: REFUS_DATE,
});

const LEGITIMES_ATTENDUS = Object.freeze({
  postuler: { success: true, choix_contrat: 'SALARIE', docs_a_completer: false, profession_requise: 'SAGE_FEMME', documents_requis_pour: 'SALARIE' },
  proposer_rpc: { success: true, reactivation: false, choix_persiste: 'SALARIE', profession_requise: 'SAGE_FEMME' },
  repondre_proposition: { success: true, message: 'Proposition refusée' },
  // Invitation directe : ligne créée et relue, date posée par le serveur ; refusée sans l'habilitation.
  invitation_proprietaire: { id_relu: true, date_serveur: true },
  invitation_membre_habilite: { id_relu: true, date_serveur: true },
  invitation_administrateur_groupe: { id_relu: true, date_serveur: true },
  invitation_membre_sans_habilitation: { refus: '42501', message: 'Permission etablissement candidatures requise' },
  upsert_invitation_sans_date: 'ok:1',
  date_explicite_service: 'ok:1', date_explicite_service_modifiee: 'ok:1',
  date_explicite_admin: 'ok:1', date_explicite_admin_modifiee: 'ok:1', date_explicite_fonction_serveur: 1,
  repondre_invitation: { success: true, message: 'Proposition refusée' },
  scan: { numero_scan: 1, prochain_type_scan: 'FERMETURE', type_scan_effectue: 'OUVERTURE', validation_etab_requise: true },
  cloture_etab: 'creneau_effectif_id,debut_creneau,fin_declaree,horodatage_arrondi,numero_scan,prochain_type_scan,validation_etab_requise',
  notation: 'true', notation_modifiee: { success: true }, notation_signalee: { success: true },
  paiement_declare: { success: true, methode: 'VIREMENT', est_partiel: false, montant_verse: 100, solde_restant: 0,
    mission_intitule: 'Banc MD 16', montant_total_du: 100, source_montant_du: 'BULLETIN_OFFICIEL_ETABLISSEMENT' },
  paiement_reference: { success: true, nouvelle_reference: 'BANC-2' },
  paiement_confirme: { success: true },
  audit_fonction_serveur: { success: true }, audit_connexion: { success: true }, attestation: 'true',
  lignes: { scans: 2, audits: 16, notation: { c1: 4, signalee: true }, paiement: { cps: true, statut: 'CONFIRME', reference: 'BANC-2' },
    candidatures: '11:04:EN_ATTENTE,12:03:REFUSEE,13:03:PROPOSEE,15:03:PROPOSEE,18:04:REFUSEE,21:03:PROPOSEE:date,22:03:PROPOSEE:date,23:03:PROPOSEE:date' },
});

test('modifications réservées aux fonctions serveur : état de départ, migration, chemins légitimes inchangés', { timeout: 900_000 }, async () => {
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
  const etats = async (etapes, prealable) => (await un(scenario(etapes, prealable))).etats;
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
  // Identifiants générés à chaque parcours écartés de la comparaison.
  const sansIds = o => JSON.parse(JSON.stringify(o, (k, v) => (/_id$/.test(k) ? undefined : v)));
  const avant = racineAvant(DUMP_AVANT_MODIFICATIONS_DIRECTES);
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);
    // Le chargeur crée d'avance les fonctions `private` de toutes les migrations du dépôt, dont celle de ce lot :
    // absente en production avant la migration, elle est retirée ici pour partir du même état.
    await executer('DROP FUNCTION IF EXISTS private.fn_trg_candidature_date_serveur();');
    const migration = readFileSync(join(RACINE, MIGRATION), 'utf8');
    const retour = readFileSync(join(RACINE, RETOUR), 'utf8');
    const etatDepart = await etat();
    assert.deepEqual(etatDepart, { droits: DROITS_AVANT, colonnes: COLONNES_AVANT, declencheur: null, fonction: 0,
      politiques: etatDepart.politiques }, 'état de départ : celui relu en production');

    // 1. État de départ : celui relu en production.
    assert.deepEqual(await etats(DIRECTES, PREALABLE), DIRECTES_DEPART, 'état de départ différent de celui relu en production');
    const legitimesAvant = await etats(LEGITIMES);

    // 2. Préflight : refus avant toute écriture.
    await refuse(`BEGIN;
GRANT DELETE ON TABLE public.journaux_audit TO authenticated;
${migration}`, /MODIFICATIONS_PREFLIGHT : droits inattendus de authenticated sur journaux_audit/);
    await refuse(`BEGIN;
GRANT UPDATE (statut) ON TABLE public.candidatures TO authenticated;
${migration}`, /MODIFICATIONS_PREFLIGHT : droits par colonne sur candidatures/);
    await refuse(`BEGIN;
CREATE FUNCTION public.banc_modification_invoker() RETURNS void LANGUAGE sql AS $banc$ UPDATE public.scans_pointage SET valide_par_etab = true WHERE false $banc$;
${migration}`, /MODIFICATIONS_PREFLIGHT : public\.banc_modification_invoker écrit une table de ce lot sans SECURITY DEFINER/);
    await refuse(`BEGIN;
CREATE FUNCTION public.banc_verrou_invoker() RETURNS void LANGUAGE sql AS $banc$ SELECT 1 FROM public.notations_missions WHERE false FOR UPDATE $banc$;
${migration}`, /MODIFICATIONS_PREFLIGHT : public\.banc_verrou_invoker verrouille une ligne de ce lot sans SECURITY DEFINER/);
    assert.deepEqual(await etat(), etatDepart, 'un refus du préflight a laissé une trace');

    // 3. La migration telle quelle, puis une seconde fois (rejeu sans effet).
    const attenduApres = { droits: DROITS_APRES, colonnes: COLONNES_APRES, declencheur: `${EMPREINTE_DECLENCHEUR}:false:O`, fonction: 1,
      politiques: etatDepart.politiques };
    await executer(migration);
    assert.deepEqual(await etat(), attenduApres);
    await executer(migration);
    assert.deepEqual(await etat(), attenduApres, 'le rejeu a modifié un droit ou le déclencheur');

    // 4. Après : écritures directes de la liste soumises à la règle.
    assert.deepEqual(await etats(DIRECTES, PREALABLE), DIRECTES_APRES);

    // 5. Chemins légitimes : mêmes réponses qu'avant, et réussis.
    const legitimesApres = await etats(LEGITIMES);
    assert.deepEqual(sansIds(legitimesApres), sansIds(legitimesAvant), 'un chemin légitime a changé de réponse');
    assert.deepEqual(sansIds(legitimesApres), LEGITIMES_ATTENDUS);

    // 6. Retour arrière : exécuté tel quel, il rend l'état de départ (transaction annulée).
    assert.deepEqual((await un(`BEGIN;\n${retour}\n${ETAT}`)).etat, etatDepart, 'le retour arrière ne rend pas l\'état de départ');
    assert.deepEqual(await etat(), attenduApres, 'le retour arrière annulé a laissé une trace');

    // 7. Avec la migration 20261217230000 (droit INSERT retiré sur deux de ces tables) : même preuve.
    if (existsSync(join(RACINE, MIGRATION_LOT_1))) {
      await executer(retour);
      assert.deepEqual(await etat(), etatDepart);
      await executer(readFileSync(join(RACINE, MIGRATION_LOT_1), 'utf8'));
      const departLot1 = await etat();
      assert.deepEqual(departLot1.droits, AVEC_LOT_1(DROITS_AVANT));
      assert.deepEqual(departLot1.colonnes, AVEC_LOT_1(COLONNES_AVANT));
      await executer(migration);
      await executer(migration);
      const apresLot1 = await etat();
      assert.deepEqual(apresLot1, { ...attenduApres, droits: AVEC_LOT_1(DROITS_APRES), colonnes: AVEC_LOT_1(COLONNES_APRES) });
      assert.deepEqual(await etats(DIRECTES, PREALABLE), DIRECTES_APRES);
      assert.deepEqual(sansIds(await etats(LEGITIMES)), LEGITIMES_ATTENDUS, 'chemins légitimes avec la migration 20261217230000');
      console.log('Banc modifications directes : preuve rejouée sur l\'état laissé par la migration 20261217230000.');
    } else {
      console.log(`Banc modifications directes : ${MIGRATION_LOT_1} absente du dépôt, preuve sur l'état d'avant elle seulement.`);
    }

    assert.deepEqual((await executer(RESIDUS))[0], { comptes: 0, fonctions: 0, missions: 0, candidatures: 0, audits: 0 });
    console.log('Banc modifications directes : état de départ relu, préflight refusé quatre fois, migration et rejeu, règle appliquée, chemins légitimes inchangés, retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
