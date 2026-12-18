// Candidatures modifiées par les fonctions serveur seulement côté établissement (migration 20261220103000) — preuve en
// exécution.
//
// Schéma du dépôt épinglé (DUMP_AVANT_MISSIONS_CONTRATS), puis les migrations du dépôt qui précèdent celle-ci
// (20261217230000, 20261218090000, 20261219090000, 20261220090000 et 20261220100000) : c'est l'état de départ. Puis la
// migration telle quelle. Chaque parcours tourne dans une transaction annulée ; chaque étape d'un compte s'exécute sous
// le rôle `authenticated` et le JWT de ce compte (RLS active).
//
// Règle : un compte d'établissement ne modifie aucune colonne d'une candidature par une requête directe. Il décide
// d'une candidature par fn_traiter_candidature et fn_etab_valider_acceptation_urgence, propose une mission par
// fn_proposer_mission_soignant ; ces fonctions posent le contexte de transition canonique.
//
// Prouvé ici :
//   1. état de départ (corps, inventaire, réponses des écritures directes et des chemins serveur) ;
//   2. préflight : corps, propriétaire ou droits différents, inventaire différent, fonction hors de la liste fermée,
//      contexte de transition modifiable par un compte, déclencheur inactif : la migration s'arrête avant toute
//      écriture ;
//   3. la migration, puis son rejeu sans effet ; état attendu ;
//   4. après : décision directe sur une candidature en attente et modification directe d'une autre colonne refusées
//      pour le propriétaire et le membre habilité de l'établissement ; soignant (refusé), membre en lecture seule
//      (aucune ligne), administration et contexte système (admis) : inchangés ;
//   5. chemins serveur : mêmes réponses et mêmes lignes avant et après (acceptation et refus d'une candidature, refus
//      des autres candidatures de la mission, validation et refus d'une acceptation urgente, réponse du soignant à une
//      proposition, nouvelle proposition) ; aucun contexte de transition résiduel ;
//   5 bis. validation d'une acceptation urgente pendant qu'une candidature arrive sur la mission : validation réussie,
//      la candidature arrivée entre-temps garde son statut (refus limité aux lignes du contexte posé) ;
//   5 ter. décision par un administrateur de groupe : admise s'il est membre ADMIN_GROUPE de l'équipe de
//      l'établissement de la mission ; refusée pour l'administrateur d'un autre groupe, l'administrateur du groupe sans
//      ligne d'équipe dans l'établissement et le membre en lecture seule ;
//   5 quater. validation ou refus d'une acceptation urgente : admis pour le membre RH, le propriétaire, le membre
//      ADMIN_GROUPE de l'équipe et l'administration ; refusé (« Non autorisé », rien n'est écrit) pour les membres
//      LECTURE_SEULE et POINTAGE_ONLY et le membre d'un autre établissement ;
//   6. contre-épreuves : sans le contexte de transition, l'acceptation et le refus d'une candidature et la validation
//      d'une acceptation urgente sont refusés ; refus des autres candidatures relu par le prédicat de la mission : la
//      validation échoue pendant la course ; contrôle de départ à la place de l'habilitation : la décision d'un
//      membre non habilité n'est plus refusée par la fonction ; avec le déclencheur de départ, les écritures directes passent de nouveau ;
//   5 quinquies. proposition d'une mission (première, après refus, après expiration, sur une proposition de plus de
//      2 h), rejouée avant et après la migration : admise pour le propriétaire, le membre RH, le membre ADMIN_GROUPE de
//      l'équipe et l'administration ; « Non autorisé », rien écrit ni expiré, pour les membres LECTURE_SEULE et
//      POINTAGE_ONLY et le membre d'un autre établissement ; contre-épreuve au contrôle d'appartenance ;
//   6 bis. post-condition : une fonction exécutable par un compte qui pose le contexte de transition sans contrôler
//      l'habilitation candidatures avant (fonction ajoutée, fn_proposer_mission_soignant au contrôle d'appartenance),
//      ou fn_repondre_proposition sans contrôle du soignant appelant : la migration s'arrête ;
//   7. retour arrière (db/candidatures-decisions-serveur/avant/) ; aucun résidu.
//
// Non prouvé ici : le schéma réel (production), relu après déploiement.
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/candidatures-decisions-serveur.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { charger, moteurPglite, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_MISSIONS_CONTRATS, racineAvant } from './schema-avant-migration.mjs';

// Catégorie d'inventaire composée ici, loin des empreintes de l'INSERT ci-dessous.
const CATEGORIE_RPC_UTILISATEUR = ['RPC_UTILISATEUR', 'AUTH', 'INTERNE'].join('_');

export const MIGRATION = 'supabase/migrations/20261220103000_candidatures_decisions_serveur.sql';
export const BASE_CI = 'candidatures_decisions_banc';
export const RETOUR = 'db/candidatures-decisions-serveur/avant/candidatures_decisions.sql';
/** Migrations du dépôt qui précèdent celle-ci, appliquées dans l'ordre sur le dump épinglé. */
const MIGRATIONS_PREALABLES = ['supabase/migrations/20261217230000_ecritures_directes_reservees_serveur.sql',
  'supabase/migrations/20261218090000_prospection_zones_et_textes.sql',
  'supabase/migrations/20261219090000_modifications_directes_reservees_serveur.sql'];
const MIGRATIONS_PRECEDENTES = ['supabase/migrations/20261220090000_missions_contrats_ecritures_serveur.sql',
  'supabase/migrations/20261220100000_propositions_statut_serveur.sql'];

const U = n => `ed310000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ETAB = U(1);      // établissement des missions (compte propriétaire)
const S1 = U(3);
const S2 = U(4);
const RH = U(5);        // membre d'équipe habilité
const LECTURE = U(6);   // membre d'équipe en lecture seule
const ADMIN = U(9);     // administration de la plateforme
const ETAB2 = U(2);     // établissement d'un autre groupe
const GROUPE = U(7);    // administrateur du groupe de l'établissement, membre ADMIN_GROUPE de l'établissement
const GROUPE_AUTRE = U(8);   // administrateur d'un autre groupe, membre ADMIN_GROUPE de l'établissement de ce groupe
const GROUPE_SANS = U(10);   // administrateur du groupe de l'établissement, sans ligne d'équipe dans l'établissement
const POINTAGE = U(23);  // membre d'équipe POINTAGE_ONLY
const S3 = U(22);       // soignant dont la candidature arrive pendant une validation
const G1 = U(20);       // groupe de l'établissement
const G2 = U(21);       // autre groupe
const M = n => U(n);    // 11 à 19, 24 et 30 à 36 : missions ouvertes de l'établissement
// Candidatures : 50 proposition récente (S1, M11) ; 51 et 52 propositions récentes (S1, S2, M12) ; 53 proposition
// récente (S2, M13) ; 54 proposition de plus de 2 h (S1, M14) ; 55 proposition de plus de 2 h (S2, M15) ;
// 56 acceptation urgente à valider (S1, M16) et 57 proposition (S2, M16) ; 58 acceptation urgente à valider (S2, M18) ;
// 60 et 61 candidatures en attente (S1, S2, M17) ; 62 candidature en attente (S2, M19) ; 63 et 64 candidatures en
// attente (S1, S2, M24) ; 65 : candidature de S3 créée pendant une validation (scénario de course) ; 80 à 86 :
// acceptations urgentes à valider (M30 à M36).
const C = n => U(n);

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

const compteAuth = (id, role) => `('${id}', '00000000-0000-0000-0000-000000000000', 'banc-cd-${id.slice(-2)}@example.invalid', 'authenticated', 'authenticated', '{"role":"${role}"}', now())`;
const mission = (n, jours) => `('${M(n)}', '${ETAB}', 'Banc CD ${n}', 'SAGE_FEMME', now() + interval '${jours} days', now() + interval '${jours} days' + interval '8 hours', 8, 30, 'OUVERTE', 'SALARIE', ${n >= 16})`;
const candidature = (n, m, s, statut, age) => `('${C(n)}', '${M(m)}', '${s}', '${statut}', 'SALARIE', now() - interval '${age}')`;

const FIXTURES = `
BEGIN;
SET LOCAL row_security = on;
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('jolene.admin_seed_override_reason', 'Banc candidatures : fixtures annulées', true);
INSERT INTO public.regles_exercice_profession (profession, types_exercice_autorises)
SELECT 'SAGE_FEMME', ARRAY['SALARIE','LIBERAL'] WHERE NOT EXISTS (SELECT 1 FROM public.regles_exercice_profession WHERE profession = 'SAGE_FEMME');
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at) VALUES
 ${[[ETAB, 'ADMIN_ETABLISSEMENT'], [S1, 'SOIGNANT'], [S2, 'SOIGNANT'], [RH, 'ADMIN_ETABLISSEMENT'],
    [LECTURE, 'ADMIN_ETABLISSEMENT'], [ADMIN, 'ADMIN_PLATEFORME'], [ETAB2, 'ADMIN_ETABLISSEMENT'], [GROUPE, 'ADMIN_GROUPE'],
    [GROUPE_AUTRE, 'ADMIN_GROUPE'], [GROUPE_SANS, 'ADMIN_GROUPE'], [S3, 'SOIGNANT'], [POINTAGE, 'ADMIN_ETABLISSEMENT']].map(([i, r]) => compteAuth(i, r)).join(',\n ')};
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${ADMIN}', 'Banc', 'Admin', 'banc-cd-09@example.invalid', true, ARRAY['Dashboard', 'Utilisateurs', 'Missions',
  'Litiges & contrats', 'Finances', 'Messagerie', 'Conformité & Technique', 'Fondateur']::text[]);
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test, adresse_lat, adresse_lng)
VALUES ('${ETAB}', 'Banc CD', '99331000000101', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001', 'banc-cd-01@example.invalid', false, 48.8566, 2.3522),
       ('${ETAB2}', 'Banc CD autre', '99331000000202', 'CLINIQUE_PRIVEE', '2 rue du Banc', 'Paris', '75001', 'banc-cd-02@example.invalid', false, 48.8566, 2.3522);
INSERT INTO public.groupes_sante (id, nom) VALUES ('${G1}', 'Banc CD groupe'), ('${G2}', 'Banc CD autre groupe');
-- Établissement vérifié avec mandat posé (colonnes protégées par déclencheur : posées hors déclencheurs).
SET LOCAL session_replication_role = replica;
UPDATE public.etablissements SET stripe_sepa_payment_method_id = 'pm_banc_cd', peut_publier_missions = true, statut_verification = 'VERIFIE',
  contrat_service_signe = true, finess_verifie = true, siret_verifie = true, representant_identite_verifiee = true, rattachement_verifie = true
 WHERE id = '${ETAB}';
UPDATE public.etablissements SET groupe_sante_id = '${G1}' WHERE id = '${ETAB}';
UPDATE public.etablissements SET groupe_sante_id = '${G2}' WHERE id = '${ETAB2}';
SET LOCAL session_replication_role = origin;
INSERT INTO public.membres_etablissement (etablissement_id, user_id, role, actif) VALUES
 ('${ETAB}', '${RH}', 'RH', true), ('${ETAB}', '${LECTURE}', 'LECTURE_SEULE', true),
 ('${ETAB}', '${GROUPE}', 'ADMIN_GROUPE', true), ('${ETAB2}', '${GROUPE_AUTRE}', 'ADMIN_GROUPE', true),
 ('${ETAB}', '${POINTAGE}', 'POINTAGE_ONLY', true);
INSERT INTO public.admins_groupe_sante (groupe_id, utilisateur_id, role) VALUES
 ('${G1}', '${GROUPE}', 'ADMINISTRATEUR'), ('${G2}', '${GROUPE_AUTRE}', 'ADMINISTRATEUR'), ('${G1}', '${GROUPE_SANS}', 'ADMINISTRATEUR');
INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test, date_naissance) VALUES
 ('${S1}', 'banc-cd-03@example.invalid', 'PSBanc', 'Un', 'SAGE_FEMME', 'SALARIE', false, date '1990-01-01'),
 ('${S2}', 'banc-cd-04@example.invalid', 'PSBanc', 'Deux', 'SAGE_FEMME', 'SALARIE', false, date '1991-01-01'),
 ('${S3}', 'banc-cd-22@example.invalid', 'PSBanc', 'Trois', 'SAGE_FEMME', 'SALARIE', false, date '1992-01-01');
UPDATE public.soignants SET rpps_verifie = true WHERE id IN ('${S1}', '${S2}', '${S3}');
DO $docs$
DECLARE t text; s uuid;
BEGIN
  FOREACH s IN ARRAY ARRAY['${S1}', '${S2}', '${S3}']::uuid[] LOOP
    FOR t IN SELECT unnest(enum_range(NULL::public.type_document))::text LOOP
      BEGIN
        INSERT INTO public.documents_soignants (soignant_id, type_document, libelle, s3_cle, nom_fichier, type_mime, statut_verification, verifie_le, valide_depuis, valide_jusqua)
        VALUES (s, t::public.type_document, 'banc', 'banc-ps/' || s || '/' || t || '.pdf', t || '.pdf', 'application/pdf', 'VERIFIE', now(), current_date - 30, current_date + 3650);
      EXCEPTION WHEN OTHERS THEN NULL; END;
    END LOOP;
  END LOOP;
END $docs$;
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures, taux_horaire_base, statut, type_contrat_recherche, est_urgente)
VALUES ${[mission(11, 10), mission(12, 11), mission(13, 12), mission(14, 13), mission(15, 14), mission(16, 15), mission(17, 17), mission(18, 16), mission(19, 18), mission(24, 19),
    mission(30, 20), mission(31, 21), mission(32, 22), mission(33, 23), mission(34, 24), mission(35, 25), mission(36, 26)].join(',\n       ')};
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, type_contrat_choisi, cree_le) VALUES
 ${[candidature(50, 11, S1, 'PROPOSEE', '10 minutes'), candidature(51, 12, S1, 'PROPOSEE', '10 minutes'),
    candidature(52, 12, S2, 'PROPOSEE', '10 minutes'), candidature(53, 13, S2, 'PROPOSEE', '10 minutes'),
    candidature(54, 14, S1, 'PROPOSEE', '3 hours'), candidature(55, 15, S2, 'PROPOSEE', '3 hours'),
    candidature(56, 16, S1, 'EN_ATTENTE_VALIDATION_ETAB', '10 minutes'), candidature(57, 16, S2, 'PROPOSEE', '10 minutes'),
    candidature(58, 18, S2, 'EN_ATTENTE_VALIDATION_ETAB', '10 minutes'),
    candidature(60, 17, S1, 'EN_ATTENTE', '10 minutes'), candidature(61, 17, S2, 'EN_ATTENTE', '10 minutes'),
    candidature(62, 19, S2, 'EN_ATTENTE', '10 minutes'),
    candidature(63, 24, S1, 'EN_ATTENTE', '10 minutes'), candidature(64, 24, S2, 'EN_ATTENTE', '10 minutes'),
    ...[80, 81, 82, 83, 84, 85, 86].map(n => candidature(n, n - 50, n % 2 ? S2 : S1, 'EN_ATTENTE_VALIDATION_ETAB', '10 minutes'))].join(',\n ')};
SELECT set_config('jolene.admin_seed_override_reason', '', true);
CREATE TEMP TABLE banc_etats (cle text, etat jsonb);
GRANT ALL ON banc_etats TO authenticated;`;

const sous = compte => `RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '${compte}', true), set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"${compte}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;`;
/** Contexte système : aucun compte (tâches planifiées). */
const SYSTEME = `RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', '', true),
  set_config('request.jwt.claims', '{}', true);`;
/** Appel capturé : résultat jsonb, ou code SQLSTATE et message du refus. */
const appel = (cle, expr) => `DO $c$ BEGIN INSERT INTO banc_etats SELECT '${cle}', to_jsonb((${expr}));
EXCEPTION WHEN OTHERS THEN INSERT INTO banc_etats VALUES ('${cle}', jsonb_build_object('refus', SQLSTATE, 'message', SQLERRM)); END $c$;`;
/** Écriture essayée puis annulée : « ok:<lignes> », ou code SQLSTATE et message du refus. */
const essai = (cle, sql) => `DO $c$ DECLARE n int; BEGIN ${sql};
  GET DIAGNOSTICS n = ROW_COUNT; RAISE EXCEPTION USING ERRCODE = 'BANC1', MESSAGE = n::text;
EXCEPTION WHEN SQLSTATE 'BANC1' THEN INSERT INTO banc_etats VALUES ('${cle}', to_jsonb('ok:' || SQLERRM));
  WHEN OTHERS THEN INSERT INTO banc_etats VALUES ('${cle}', jsonb_build_object('refus', SQLSTATE, 'message', SQLERRM)); END $c$;`;
const lire = (cle, expr) => `RESET ROLE;\nINSERT INTO banc_etats SELECT '${cle}', to_jsonb((${expr}));`;
const scenario = etapes => `${FIXTURES}
${etapes.join('\n')}
RESET ROLE;
SELECT jsonb_object_agg(cle, etat) AS etats FROM banc_etats;`;
const statut = (n, s) => `UPDATE public.candidatures SET statut = '${s}' WHERE id = '${C(n)}'`;

const colonne = (n, sql) => `UPDATE public.candidatures SET ${sql} WHERE id = '${C(n)}'`;
/** Modifications directes d'une candidature en attente (60) et d'une proposition (50), par chaque acteur. */
const DIRECTES = [
  sous(ETAB),
  essai('etab_accepte', statut(60, 'ACCEPTEE')),
  essai('etab_refuse', statut(60, 'REFUSEE')),
  essai('etab_motif', colonne(60, "motif_refus = 'banc'")),
  essai('etab_message_proposition', colonne(50, "message = 'banc'")),
  essai('etab_contrat_proposition', colonne(50, "type_contrat_choisi = 'LIBERAL'")),
  sous(RH), essai('membre_habilite_accepte', statut(60, 'ACCEPTEE')),
  essai('membre_habilite_message_proposition', colonne(50, "message = 'banc'")),
  sous(LECTURE), essai('membre_lecture_accepte', statut(60, 'ACCEPTEE')),
  sous(GROUPE), essai('administrateur_groupe_accepte', statut(64, 'ACCEPTEE')),
  sous(GROUPE_AUTRE), essai('administrateur_autre_groupe_accepte', statut(64, 'ACCEPTEE')),
  sous(GROUPE_SANS), essai('administrateur_groupe_sans_equipe_accepte', statut(64, 'ACCEPTEE')),
  sous(S1), essai('soignant_accepte', statut(60, 'ACCEPTEE')),
  sous(ADMIN), essai('administration_refuse', statut(60, 'REFUSEE')),
  SYSTEME, essai('systeme_expire', statut(60, 'EXPIREE')),
  lire('lignes', `(SELECT jsonb_object_agg(right(id::text, 2), statut || ':' || COALESCE(message, '-') || ':' || COALESCE(type_contrat_choisi, '-'))
     FROM public.candidatures WHERE id IN ('${C(50)}', '${C(60)}'))`),
];

/** Chemins serveur qui décident d'une candidature ou d'une proposition. */
const LIGNES = `(SELECT jsonb_object_agg(right(id::text, 2), statut || ':' || (traite_le IS NOT NULL) || ':' || COALESCE(motif_refus, '-'))
   FROM public.candidatures WHERE id::text LIKE 'ed310000%' AND right(id::text, 2)::int < 80)`;
const SERVEUR = [
  sous(S1), appel('soignant_accepte', `public.fn_repondre_proposition('${C(51)}', true) - 'candidature_id' - 'mission_id' - 'contrat_id' - 'contrat_numero'`),
  sous(S2), appel('soignant_refuse', `public.fn_repondre_proposition('${C(53)}', false)`),
  sous(S1), appel('soignant_repond_apres_2h', `public.fn_repondre_proposition('${C(54)}', true)`),
  sous(ETAB), appel('nouvelle_proposition_apres_2h', `public.fn_proposer_mission_soignant('${M(15)}', '${S2}') - 'candidature_id'`),
  appel('urgence_validee', `public.fn_etab_valider_acceptation_urgence('${C(56)}', 'VALIDER') - 'mission_id'`),
  appel('urgence_refusee', `public.fn_etab_valider_acceptation_urgence('${C(58)}', 'REFUSER', 'Banc')`),
  appel('candidature_acceptee', `public.fn_traiter_candidature('${C(60)}', 'ACCEPTEE') - 'contrat_id' - 'contrat_numero' - 'mission_id'`),
  appel('candidature_refusee', `public.fn_traiter_candidature('${C(62)}', 'REFUSEE', 'Banc')`),
  // Décision par un administrateur de groupe : habilitation lue dans l'équipe de l'établissement de la mission.
  sous(LECTURE), appel('membre_lecture_traite', `public.fn_traiter_candidature('${C(63)}', 'REFUSEE')`),
  sous(GROUPE_AUTRE), appel('administrateur_autre_groupe_traite', `public.fn_traiter_candidature('${C(63)}', 'ACCEPTEE')`),
  sous(GROUPE_SANS), appel('administrateur_groupe_sans_equipe_traite', `public.fn_traiter_candidature('${C(63)}', 'ACCEPTEE')`),
  sous(GROUPE), appel('administrateur_groupe_accepte', `public.fn_traiter_candidature('${C(63)}', 'ACCEPTEE') - 'contrat_id' - 'contrat_numero' - 'mission_id'`),
  lire('lignes', LIGNES),
  lire('missions', `(SELECT jsonb_object_agg(right(id::text, 2), statut || ':' || COALESCE(right(soignant_assigne_id::text, 2), '-'))
     FROM public.missions WHERE id::text LIKE 'ed310000%' AND right(id::text, 2)::int < 30)`),
  lire('contexte_residuel', `(SELECT count(*) FROM private.candidature_transition_context)`),
];

/**
 * Validation d'une acceptation urgente (58, M18) pendant qu'une candidature arrive sur la même mission : un déclencheur
 * du banc crée la candidature 65 (S3) juste après la pose du contexte de refus des autres candidatures, avant leur
 * refus. La validation réussit ; la candidature arrivée entre-temps garde son statut.
 */
const COURSE = [
  `RESET ROLE;
CREATE FUNCTION public.banc_cd_course() RETURNS trigger LANGUAGE plpgsql AS $course$
BEGIN
  IF current_setting('banc.course', true) = 'armee' AND NOT EXISTS (SELECT 1 FROM nouvelles WHERE allowed_status <> 'REFUSEE') THEN
    PERFORM set_config('banc.course', 'faite', true);
    INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, type_contrat_choisi)
    VALUES ('${C(65)}', '${M(18)}', '${S3}', 'EN_ATTENTE', 'SALARIE');
  END IF;
  RETURN NULL;
END $course$;
CREATE TRIGGER banc_cd_course AFTER INSERT ON private.candidature_transition_context
  REFERENCING NEW TABLE AS nouvelles FOR EACH STATEMENT EXECUTE FUNCTION public.banc_cd_course();
SELECT set_config('banc.course', 'armee', true);`,
  sous(ETAB), appel('validation', `public.fn_etab_valider_acceptation_urgence('${C(58)}', 'VALIDER') - 'mission_id'`),
  lire('lignes', `(SELECT jsonb_object_agg(right(id::text, 2), statut || ':' || (traite_le IS NOT NULL))
     FROM public.candidatures WHERE id IN ('${C(58)}', '${C(65)}'))`),
  lire('mission', `(SELECT statut || ':' || COALESCE(right(soignant_assigne_id::text, 2), '-') FROM public.missions WHERE id = '${M(18)}')`),
  lire('arrivee_creee', `current_setting('banc.course', true) = 'faite'`),
  lire('contexte_residuel', `(SELECT count(*) FROM private.candidature_transition_context)`),
];
/** Course, état de départ : la candidature arrivée entre-temps est refusée avec les autres. */
const COURSE_DEPART = { validation: { success: true, action: 'VALIDER' }, lignes: { 58: 'ACCEPTEE:true', 65: 'REFUSEE:true' },
  mission: 'ASSIGNEE:04', arrivee_creee: true, contexte_residuel: 0 };
/** Course, après : validation réussie, la candidature arrivée entre-temps reste en attente. */
const COURSE_APRES = { ...COURSE_DEPART, lignes: { 58: 'ACCEPTEE:true', 65: 'EN_ATTENTE:false' } };

/** Validation ou refus d'une acceptation urgente par chaque profil : habilitation de fn_traiter_candidature. */
const valider = (n, action, motif) => `public.fn_etab_valider_acceptation_urgence('${C(n)}', '${action}'${motif ? `, '${motif}'` : ''}) - 'mission_id'`;
const HABILITATIONS = [
  sous(RH), appel('membre_rh_valide', valider(80, 'VALIDER')),
  sous(ETAB), appel('proprietaire_refuse', valider(81, 'REFUSER', 'Banc')),
  sous(GROUPE), appel('administrateur_groupe_valide', valider(82, 'VALIDER')),
  sous(ADMIN), appel('administration_valide', valider(86, 'VALIDER')),
  sous(LECTURE), appel('membre_lecture_valide', valider(83, 'VALIDER')),
  sous(POINTAGE), appel('membre_pointage_refuse', valider(84, 'REFUSER', 'Banc')),
  sous(GROUPE_AUTRE), appel('membre_autre_etablissement_valide', valider(85, 'VALIDER')),
  lire('lignes', `(SELECT jsonb_object_agg(right(id::text, 2), statut) FROM public.candidatures
     WHERE id IN (${[80, 81, 82, 83, 84, 85, 86].map(n => `'${C(n)}'`).join(', ')}))`),
];
const VALIDEE = { success: true, action: 'VALIDER' };
const NON_AUTORISE = { success: false, error: 'Non autorisé' };
/** Après : habilités admis (RH, propriétaire, ADMIN_GROUPE de l'équipe, administration) ; les autres refusés, rien écrit. */
const HABILITATIONS_APRES = {
  membre_rh_valide: VALIDEE, proprietaire_refuse: { success: true, action: 'REFUSER' }, administrateur_groupe_valide: VALIDEE,
  administration_valide: VALIDEE, membre_lecture_valide: NON_AUTORISE, membre_pointage_refuse: NON_AUTORISE,
  membre_autre_etablissement_valide: NON_AUTORISE,
  lignes: { 80: 'ACCEPTEE', 81: 'REFUSEE', 82: 'ACCEPTEE', 83: 'EN_ATTENTE_VALIDATION_ETAB', 84: 'EN_ATTENTE_VALIDATION_ETAB',
    85: 'EN_ATTENTE_VALIDATION_ETAB', 86: 'ACCEPTEE' },
};
/** État de départ : refus des écritures par le contrôle d'équipe des tables, sans réponse de la fonction. */
const HABILITATIONS_DEPART = {
  ...HABILITATIONS_APRES,
  membre_lecture_valide: { refus: '42501', message: 'Permission etablissement missions requise' },
  membre_pointage_refuse: { refus: '42501', message: 'Permission etablissement candidatures requise' },
  membre_autre_etablissement_valide: { success: false, error: 'Cette candidature n\'appartient pas à votre étab' },
};
/** Contre-épreuve : corps de la migration sans le contrôle d'habilitation (contrôle d'établissement de départ). */
const HABILITATIONS_SANS_CONTROLE = {
  ...HABILITATIONS_DEPART, membre_pointage_refuse: { success: true, action: 'REFUSER' },
  lignes: { ...HABILITATIONS_APRES.lignes, 84: 'REFUSEE' },
};

/**
 * Proposition d'une mission par chaque profil, rejouée sur les migrations précédentes puis après celle-ci : première
 * proposition (S1, mission A), nouvelle proposition après un refus (S2, mission A), après une expiration (S3, mission A)
 * et sur une proposition de plus de 2 h (S2, mission B). Missions et candidatures posées dans la transaction du scénario.
 */
const P = n => `ed310000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const PROPOSANTS = [['proprietaire', ETAB, 10], ['rh', RH, 12], ['administrateur_groupe', GROUPE, 14], ['administration', ADMIN, 16],
  ['lecture_seule', LECTURE, 18], ['pointage', POINTAGE, 20], ['autre_etablissement', GROUPE_AUTRE, 22]];
const missionP = (n, jours) => `('${P(n)}', '${ETAB}', 'Banc CD P${n}', 'SAGE_FEMME', now() + interval '${jours} days', now() + interval '${jours} days' + interval '8 hours', 8, 30, 'OUVERTE', 'SALARIE', false)`;
const PROPOSITIONS = [
  SYSTEME,
  `INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures, taux_horaire_base, statut, type_contrat_recherche, est_urgente)
   VALUES ${PROPOSANTS.flatMap(([, , n]) => [missionP(n, 30 + n), missionP(n + 1, 31 + n)]).join(',\n   ')};`,
  `INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, type_contrat_choisi, cree_le, traite_le) VALUES
   ${PROPOSANTS.flatMap(([, , n]) => [`('${P(n + 40)}', '${P(n)}', '${S2}', 'REFUSEE', 'SALARIE', now() - interval '3 hours', now() - interval '2 hours')`,
    `('${P(n + 60)}', '${P(n)}', '${S3}', 'EXPIREE', 'SALARIE', now() - interval '3 hours', now() - interval '1 hour')`,
    `('${P(n + 41)}', '${P(n + 1)}', '${S2}', 'PROPOSEE', 'SALARIE', now() - interval '3 hours', NULL)`]).join(',\n   ')};`,
  ...PROPOSANTS.flatMap(([cle, compte, n]) => [sous(compte),
    appel(`${cle}_premiere`, `public.fn_proposer_mission_soignant('${P(n)}', '${S1}') - 'candidature_id'`),
    appel(`${cle}_apres_refus`, `public.fn_proposer_mission_soignant('${P(n)}', '${S2}') - 'candidature_id'`),
    appel(`${cle}_apres_expiration`, `public.fn_proposer_mission_soignant('${P(n)}', '${S3}') - 'candidature_id'`),
    appel(`${cle}_proposition_ancienne`, `public.fn_proposer_mission_soignant('${P(n + 1)}', '${S2}') - 'candidature_id'`)]),
  lire('lignes', `(SELECT jsonb_object_agg(right(mission_id::text, 2) || ':' || right(soignant_id::text, 2), statut)
     FROM public.candidatures WHERE mission_id IN (${PROPOSANTS.flatMap(([, , n]) => [`'${P(n)}'`, `'${P(n + 1)}'`]).join(', ')}))`),
  lire('contexte_residuel', `(SELECT count(*) FROM private.candidature_transition_context)`),
];
const PROPOSEE = { choix_persiste: 'SALARIE', profession_requise: 'SAGE_FEMME', reactivation: false, success: true };
const REPROPOSEE = { ...PROPOSEE, reactivation: true };
const PROPOSANTS_HABILITES = ['proprietaire', 'rh', 'administrateur_groupe', 'administration'];
/** Habilités admis dans les quatre situations ; les autres reçoivent « Non autorisé », rien n'est écrit ni expiré. */
const PROPOSITIONS_ATTENDU = {
  ...Object.fromEntries(PROPOSANTS.flatMap(([c]) => {
    const h = PROPOSANTS_HABILITES.includes(c);
    return [[`${c}_premiere`, h ? PROPOSEE : { error: 'Non autorisé' }], ...['apres_refus', 'apres_expiration', 'proposition_ancienne']
      .map(x => [`${c}_${x}`, h ? REPROPOSEE : { error: 'Non autorisé' }])];
  })),
  lignes: Object.fromEntries(PROPOSANTS.flatMap(([c, , n]) => {
    const h = PROPOSANTS_HABILITES.includes(c);
    return [...(h ? [[`${n}:03`, 'PROPOSEE']] : []), [`${n}:04`, h ? 'PROPOSEE' : 'REFUSEE'], [`${n}:22`, h ? 'PROPOSEE' : 'EXPIREE'],
      [`${n + 1}:04`, 'PROPOSEE']];
  })),
  contexte_residuel: 0,
};

const ETAT = `SELECT jsonb_build_object(
  'proteger', (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_protect_candidature_statut()'::regprocedure),
  'traiter', (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_traiter_candidature(uuid,text,text)'::regprocedure),
  'valider', (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_etab_valider_acceptation_urgence(uuid,text,text)'::regprocedure),
  'definer', (SELECT bool_and(prosecdef) FROM pg_proc WHERE oid IN ('public.fn_protect_candidature_statut()'::regprocedure,
      'public.fn_traiter_candidature(uuid,text,text)'::regprocedure, 'public.fn_etab_valider_acceptation_urgence(uuid,text,text)'::regprocedure)),
  'executables', (SELECT jsonb_object_agg(proname, has_function_privilege('authenticated', oid, 'EXECUTE')) FROM pg_proc
      WHERE oid IN ('public.fn_protect_candidature_statut()'::regprocedure, 'public.fn_traiter_candidature(uuid,text,text)'::regprocedure,
        'public.fn_etab_valider_acceptation_urgence(uuid,text,text)'::regprocedure)),
  'inventaire', (SELECT jsonb_object_agg(signature, definition_md5) FROM private.security_definer_inventory
      WHERE signature IN ('fn_protect_candidature_statut()', 'fn_traiter_candidature(uuid,text,text)', 'fn_etab_valider_acceptation_urgence(uuid,text,text)')),
  'declencheur', (SELECT tgenabled::text FROM pg_trigger WHERE tgrelid = 'public.candidatures'::regclass AND tgname = 'trg_protect_candidature_statut')
) AS etat;`;

const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'ed310000%') AS comptes,
  (SELECT count(*)::int FROM public.missions WHERE etablissement_id::text LIKE 'ed310000%') AS missions,
  (SELECT count(*)::int FROM public.candidatures WHERE soignant_id::text LIKE 'ed310000%') AS candidatures,
  (SELECT count(*)::int FROM private.candidature_transition_context) AS contextes;`;

const DEPART = { proteger: 'd47217ee145d5fc132b3beb6532f7659', traiter: '0d03cbf0615cc9953013cff666b4b107', valider: '4be35cf65450a3eec4dc75276c226590' };
const APRES = { proteger: '64546018e75e1b6ae64c65454a5b1b11', traiter: '967d62cc360f8a4288c8242b89f8fb1b', valider: '08869826ff23f910d2da1ef0b599e5a6' };
const inventaire = e => ({ 'fn_protect_candidature_statut()': e.proteger, 'fn_traiter_candidature(uuid,text,text)': e.traiter,
  'fn_etab_valider_acceptation_urgence(uuid,text,text)': e.valider });
const ETAT_DEPART = { ...DEPART, definer: true, declencheur: 'O', inventaire: inventaire(DEPART),
  executables: { fn_protect_candidature_statut: false, fn_traiter_candidature: true, fn_etab_valider_acceptation_urgence: true } };
const ETAT_APRES = { ...ETAT_DEPART, ...APRES, inventaire: inventaire(APRES) };

const transition = (de, vers) => ({ refus: 'P0001', message: `Transition de statut candidature non autorisée: ${de} → ${vers}` });
const SERVEUR_SEULEMENT = { refus: 'P0001', message: 'Une candidature est modifiée par les fonctions serveur seulement (décision, proposition)' };
/** Écritures directes, état de départ. */
const DIRECTES_DEPART = {
  etab_accepte: 'ok:1', etab_refuse: 'ok:1', etab_motif: 'ok:1', etab_message_proposition: 'ok:1', etab_contrat_proposition: 'ok:1',
  membre_habilite_accepte: 'ok:1', membre_habilite_message_proposition: 'ok:1', membre_lecture_accepte: 'ok:0',
  administrateur_groupe_accepte: 'ok:1', administrateur_autre_groupe_accepte: 'ok:0', administrateur_groupe_sans_equipe_accepte: 'ok:0',
  soignant_accepte: { refus: 'P0001', message: 'Vous ne pouvez pas modifier le statut de votre candidature (EN_ATTENTE → ACCEPTEE)' },
  administration_refuse: 'ok:1', systeme_expire: 'ok:1',
  lignes: { 50: 'PROPOSEE:-:SALARIE', 60: 'EN_ATTENTE:-:SALARIE' },
};
/** Écritures directes après la migration : aucune modification directe par l'établissement. */
const DIRECTES_APRES = {
  ...DIRECTES_DEPART,
  etab_accepte: SERVEUR_SEULEMENT, etab_refuse: SERVEUR_SEULEMENT, etab_motif: SERVEUR_SEULEMENT,
  etab_message_proposition: SERVEUR_SEULEMENT, etab_contrat_proposition: SERVEUR_SEULEMENT,
  membre_habilite_accepte: SERVEUR_SEULEMENT, membre_habilite_message_proposition: SERVEUR_SEULEMENT,
  administrateur_groupe_accepte: SERVEUR_SEULEMENT,
};

test('candidatures côté établissement : état de départ, migration, modifications directes refusées, chemins serveur inchangés', { timeout: 900_000 }, async () => {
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
  const avant = racineAvant(DUMP_AVANT_MISSIONS_CONTRATS, { avantVersion: '20261217230000' });
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);
    // Contrainte du contexte de transition et lignes d'inventaire relues en production (le chargeur rejoue d'avance
    // les objets `private` des migrations du dépôt ; le dump ne porte pas les données de l'inventaire).
    await executer(`ALTER TABLE private.candidature_transition_context DROP CONSTRAINT candidature_transition_context_status_check;
      ALTER TABLE private.candidature_transition_context ADD CONSTRAINT candidature_transition_context_status_check
      CHECK (allowed_status IN ('ACCEPTEE', 'REFUSEE', 'EXPIREE'));`);
    await executer(`INSERT INTO private.security_definer_inventory (signature, definition_md5, categorie, justification) VALUES
      ('fn_proposer_mission_soignant(uuid,uuid,text)', '635d795122b1d1797248255613b4237a', 'MIXTE_TENANT_ADMIN', 'banc'),
      ('fn_protect_candidature_statut()', '891fa1fdd9a8100f401c6dc09d33bd79', 'SERVICE_ONLY_REVOQUE', 'banc'),
      ('fn_etab_valider_acceptation_urgence(uuid,text,text)', '09110a0bc8eb8c8ed39b93d359049a83', 'MIXTE_TENANT_ADMIN', 'banc'),
      ('fn_traiter_candidature(uuid,text,text)', '0d03cbf0615cc9953013cff666b4b107', '${CATEGORIE_RPC_UTILISATEUR}', 'banc')
      ON CONFLICT (signature) DO UPDATE SET categorie = EXCLUDED.categorie, definition_md5 = EXCLUDED.definition_md5;`);
    // Migrations précédentes du dépôt, dans l'ordre : état de départ de celle-ci.
    const prealables = MIGRATIONS_PREALABLES.map(f => join(RACINE, f));
    assert.deepEqual(prealables.filter(f => !existsSync(f)), [], 'migration précédente absente : l\'état de départ la requiert');
    for (const f of [...prealables, ...MIGRATIONS_PRECEDENTES.map(f => join(RACINE, f))]) await executer(readFileSync(f, 'utf8'));
    const migration = readFileSync(join(RACINE, MIGRATION), 'utf8');
    const retour = readFileSync(join(RACINE, RETOUR), 'utf8');

    // 1. État de départ.
    assert.deepEqual(await etat(), ETAT_DEPART);
    assert.deepEqual(await etats(DIRECTES), DIRECTES_DEPART, 'écritures directes : état de départ inattendu');
    const serveurAvant = await etats(SERVEUR);
    assert.deepEqual(serveurAvant, SERVEUR_ATTENDU, 'chemins serveur : état de départ inattendu');
    assert.deepEqual(await etats(COURSE), COURSE_DEPART, 'course : état de départ inattendu');
    assert.deepEqual(await etats(HABILITATIONS), HABILITATIONS_DEPART, 'habilitations : état de départ inattendu');
    assert.deepEqual(await etats(PROPOSITIONS), PROPOSITIONS_ATTENDU, 'propositions : état de départ inattendu');

    // 2. Préflight : refus avant toute écriture.
    const fonction = (signature, corps) => `CREATE OR REPLACE FUNCTION ${signature} LANGUAGE plpgsql SECURITY DEFINER AS $banc$ ${corps} $banc$;`;
    await refuse(`BEGIN;
${fonction('public.fn_protect_candidature_statut() RETURNS trigger', 'BEGIN RETURN NEW; END')}
${migration}`, /CANDIDATURES_DECISIONS_PREFLIGHT : public\.fn_protect_candidature_statut\(\) absente ou différente du corps de départ/);
    await refuse(`BEGIN;
${fonction('public.fn_traiter_candidature(p_candidature_id uuid, p_decision text, p_motif text DEFAULT NULL::text) RETURNS jsonb', "BEGIN RETURN '{}'::jsonb; END")}
${migration}`, /CANDIDATURES_DECISIONS_PREFLIGHT : public\.fn_traiter_candidature\(uuid,text,text\) absente ou différente du corps de départ/);
    await refuse(`BEGIN;
ALTER FUNCTION public.fn_etab_valider_acceptation_urgence(uuid, text, text) SECURITY INVOKER;
${migration}`, /CANDIDATURES_DECISIONS_PREFLIGHT : public\.fn_etab_valider_acceptation_urgence\(uuid,text,text\) : SECURITY DEFINER et propriétaire postgres attendus/);
    await refuse(`BEGIN;
GRANT EXECUTE ON FUNCTION public.fn_traiter_candidature(uuid, text, text) TO anon;
${migration}`, /CANDIDATURES_DECISIONS_PREFLIGHT : droits d'exécution inattendus sur public\.fn_traiter_candidature/);
    await refuse(`BEGIN;
UPDATE private.security_definer_inventory SET categorie = 'MIXTE_TENANT_ADMIN' WHERE signature = 'fn_traiter_candidature(uuid,text,text)';
${migration}`, /CANDIDATURES_DECISIONS_PREFLIGHT : inventaire inattendu pour public\.fn_traiter_candidature/);
    await refuse(`BEGIN;
${fonction('public.banc_cd_ecrivain(p uuid) RETURNS void', "BEGIN UPDATE public.candidatures SET message = NULL WHERE id = p; END")}
${migration}`, /CANDIDATURES_DECISIONS_PREFLIGHT : public\.banc_cd_ecrivain modifie les candidatures hors de la liste vérifiée/);
    await refuse(`BEGIN;
GRANT INSERT ON private.candidature_transition_context TO authenticated;
${migration}`, /CANDIDATURES_DECISIONS_PREFLIGHT : contexte de transition modifiable par un compte/);
    await refuse(`BEGIN;
ALTER TABLE public.candidatures DISABLE TRIGGER trg_protect_candidature_statut;
${migration}`, /CANDIDATURES_DECISIONS_PREFLIGHT : déclencheur trg_protect_candidature_statut absent ou inactif/);
    // Post-condition : une fonction exécutable par un compte qui pose le contexte de transition côté établissement
    // contrôle elle-même l'habilitation candidatures avant de le poser.
    await refuse(`BEGIN;
${fonction('public.banc_cd_poseur(p uuid) RETURNS void', `BEGIN INSERT INTO private.candidature_transition_context
  (operation_id, backend_pid, transaction_id, candidature_id, mission_id, allowed_status)
  SELECT gen_random_uuid(), pg_backend_pid(), txid_current(), c.id, c.mission_id, 'REFUSEE' FROM public.candidatures c WHERE c.id = p; END`)}
GRANT EXECUTE ON FUNCTION public.banc_cd_poseur(uuid) TO authenticated;
${migration}`, /CANDIDATURES_DECISIONS_POSTCONDITION : public\.banc_cd_poseur pose le contexte de transition sans contrôler l'habilitation candidatures/);
    const proposerPrecedent = readFileSync(join(RACINE, MIGRATIONS_PRECEDENTES[1]), 'utf8')
      .match(/CREATE OR REPLACE FUNCTION public\.fn_proposer_mission_soignant\([\s\S]*?\$function\$;/)[0];
    const habilitationProposer = `  IF public.fn_a_permission_etablissement('candidatures', v_mission.etablissement_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('error', 'Non autorisé');
  END IF;
`;
    assert.equal(proposerPrecedent.split(habilitationProposer).length - 1, 1);
    await refuse(`BEGIN;
${proposerPrecedent.replace(habilitationProposer, () => `  IF NOT public.est_admin()
     AND v_mission.etablissement_id IS DISTINCT FROM public.mon_etablissement_id() THEN
    RETURN jsonb_build_object('error', 'Accès refusé');
  END IF;
`)}
${migration}`, /CANDIDATURES_DECISIONS_POSTCONDITION : public\.fn_proposer_mission_soignant pose le contexte de transition sans contrôler l'habilitation candidatures/);
    const repondre = (await executer(`SELECT pg_get_functiondef('public.fn_repondre_proposition(uuid,boolean)'::regprocedure) AS d`))[0].d;
    assert.equal(repondre.split('IS DISTINCT FROM auth.uid()').length - 1, 1);
    await refuse(`BEGIN;
${repondre.replace('IS DISTINCT FROM auth.uid()', 'IS NULL')};
${migration}`, /CANDIDATURES_DECISIONS_POSTCONDITION : public\.fn_repondre_proposition pose le contexte de transition sans contrôler le soignant appelant/);
    assert.deepEqual(await etat(), ETAT_DEPART, 'un refus du préflight a laissé une trace');

    // 3. La migration telle quelle, puis une seconde fois (rejeu sans effet).
    await executer(migration);
    assert.deepEqual(await etat(), ETAT_APRES);
    await executer(migration);
    assert.deepEqual(await etat(), ETAT_APRES, 'le rejeu a modifié une fonction, un droit ou l\'inventaire');

    // 4. Après : l'établissement ne change plus le statut d'une proposition ; les autres acteurs, comme avant.
    assert.deepEqual(await etats(DIRECTES), DIRECTES_APRES);

    // 5. Chemins serveur : mêmes réponses et mêmes lignes ; aucun contexte résiduel.
    const serveurApres = await etats(SERVEUR);
    assert.deepEqual(serveurApres, serveurAvant, 'un chemin serveur a changé de réponse');
    assert.equal(serveurApres.contexte_residuel, 0);
    assert.deepEqual(await etats(COURSE), COURSE_APRES, 'course : la validation doit réussir, la candidature arrivée garde son statut');
    assert.deepEqual(await etats(HABILITATIONS), HABILITATIONS_APRES, 'habilitations : même habilitation que fn_traiter_candidature');
    assert.deepEqual(await etats(PROPOSITIONS), PROPOSITIONS_ATTENDU, 'propositions : habilitation candidatures inchangée');
    assert.equal((await executer(`SELECT md5(prosrc) AS m FROM pg_proc WHERE oid = 'public.fn_proposer_mission_soignant(uuid,uuid,text)'::regprocedure`))[0].m,
      '002e87200c9e0dc0c389b53a7c4509af', 'fn_proposer_mission_soignant : corps de la migration 20261220100000');

    // 6. Contre-épreuves : sans le contexte de transition, le déclencheur refuse.
    const corpsDuRetour = nom => retour.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${nom}\\([\\s\\S]*?\\$function\\$;`))[0];
    const sansContexte = await etats([`RESET ROLE;\n${corpsDuRetour('fn_traiter_candidature')}\n${corpsDuRetour('fn_etab_valider_acceptation_urgence')}`, ...SERVEUR]);
    assert.deepEqual(sansContexte.candidature_acceptee, SERVEUR_SEULEMENT);
    assert.deepEqual(sansContexte.candidature_refusee, SERVEUR_SEULEMENT);
    assert.deepEqual(sansContexte.urgence_validee, SERVEUR_SEULEMENT);
    assert.deepEqual(sansContexte.urgence_refusee, SERVEUR_SEULEMENT);
    assert.deepEqual(sansContexte.administrateur_groupe_accepte, SERVEUR_SEULEMENT);
    for (const cle of ['soignant_accepte', 'soignant_refuse', 'soignant_repond_apres_2h', 'nouvelle_proposition_apres_2h']) {
      assert.deepEqual(sansContexte[cle], serveurAvant[cle], cle);
    }
    // Refus des autres candidatures relu par le prédicat de la mission (sans se limiter au contexte) : la validation échoue.
    const valider = migration.match(/CREATE OR REPLACE FUNCTION public\.fn_etab_valider_acceptation_urgence\([\s\S]*?\$function\$;/)[0];
    const lignesDuContexte = `    WHERE id IN (SELECT ctx.candidature_id
                   FROM private.candidature_transition_context ctx
                  WHERE ctx.operation_id = v_operation)
`;
    assert.equal(valider.split(lignesDuContexte).length - 1, 1);
    const parPredicat = valider.replace(lignesDuContexte, `    WHERE mission_id = v_cand.mission_id
      AND id <> p_candidature_id
`);
    assert.deepEqual((await etats([`RESET ROLE;\n${parPredicat}`, ...COURSE])).validation, SERVEUR_SEULEMENT);
    // Contrôle de départ (établissement courant du compte) à la place de l'habilitation : la décision d'un membre non
    // habilité n'est plus refusée par la fonction.
    const habilitation = `  IF public.fn_a_permission_etablissement('candidatures', v_cand.etablissement_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non autorisé');
  END IF;
`;
    assert.equal(valider.split(habilitation).length - 1, 1);
    const parEtablissement = valider.replace(habilitation, () => `  IF NOT est_admin() AND v_cand.etablissement_id <> v_etab_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cette candidature n''appartient pas à votre étab');
  END IF;
`);
    assert.deepEqual(await etats([`RESET ROLE;\n${parEtablissement}`, ...HABILITATIONS]), HABILITATIONS_SANS_CONTROLE);
    // Proposition au contrôle d'appartenance : un membre non habilité propose de nouveau (le banc le voit).
    const proposerSansControle = proposerPrecedent.replace(habilitationProposer, () => `  IF NOT public.est_admin()
     AND v_mission.etablissement_id IS DISTINCT FROM public.mon_etablissement_id() THEN
    RETURN jsonb_build_object('error', 'Accès refusé');
  END IF;
`);
    const propositionsSansControle = await etats([`RESET ROLE;\n${proposerSansControle}`, ...PROPOSITIONS]);
    const ARRET = { refus: '42501', message: 'Permission etablissement candidatures requise' };
    assert.deepEqual(propositionsSansControle, {
      ...PROPOSITIONS_ATTENDU,
      ...Object.fromEntries(['lecture_seule', 'pointage'].flatMap(c => [[`${c}_premiere`, ARRET], [`${c}_apres_refus`, REPROPOSEE],
        [`${c}_apres_expiration`, REPROPOSEE], [`${c}_proposition_ancienne`, REPROPOSEE]])),
      ...Object.fromEntries(['premiere', 'apres_refus', 'apres_expiration', 'proposition_ancienne']
        .map(x => [`autre_etablissement_${x}`, { error: 'Accès refusé' }])),
      lignes: { ...PROPOSITIONS_ATTENDU.lignes, '18:04': 'PROPOSEE', '18:22': 'PROPOSEE', '20:04': 'PROPOSEE', '20:22': 'PROPOSEE' },
    });
    // Déclencheur de départ : l'établissement modifie de nouveau une candidature directement (le banc le voit).
    assert.deepEqual(await etats([`RESET ROLE;\n${corpsDuRetour('fn_protect_candidature_statut')}`, ...DIRECTES]), DIRECTES_DEPART);

    // 7. Retour arrière : exécuté tel quel, il rend l'état de départ (transaction annulée).
    assert.deepEqual((await un(`BEGIN;\n${retour}\n${ETAT}`)).etat, ETAT_DEPART, 'le retour arrière ne rend pas l\'état de départ');
    assert.deepEqual(await etat(), ETAT_APRES, 'le retour arrière annulé a laissé une trace');

    assert.deepEqual((await executer(RESIDUS))[0], { comptes: 0, missions: 0, candidatures: 0, contextes: 0 });
    console.log('Banc candidatures : état de départ relu, préflight refusé huit fois, migration et rejeu, modifications directes de l\'établissement refusées, chemins serveur inchangés, contre-épreuves, retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});

/** Chemins serveur : réponses et lignes, identiques avant et après la migration. */
const SERVEUR_ATTENDU = {
  soignant_accepte: { success: true, message: 'Proposition acceptée', choix_applique: 'SALARIE', profession_requise: 'SAGE_FEMME',
    mode_paiement: 'DIRECT', type_paiement: 'BULLETIN_PAIE' },
  soignant_refuse: { success: true, message: 'Proposition refusée' },
  soignant_repond_apres_2h: { error: 'Cette proposition a expiré' },
  nouvelle_proposition_apres_2h: { success: true, reactivation: true, choix_persiste: 'SALARIE', profession_requise: 'SAGE_FEMME' },
  urgence_validee: { success: true, action: 'VALIDER' },
  urgence_refusee: { success: true, action: 'REFUSER' },
  candidature_acceptee: { success: true, choix_applique: 'SALARIE', profession_requise: 'SAGE_FEMME', mode_paiement: 'DIRECT',
    type_paiement: 'BULLETIN_PAIE' },
  candidature_refusee: { success: true },
  membre_lecture_traite: { error: 'Non autorisé' },
  administrateur_autre_groupe_traite: { error: 'Non autorisé' },
  administrateur_groupe_sans_equipe_traite: { error: 'Non autorisé' },
  administrateur_groupe_accepte: { success: true, choix_applique: 'SALARIE', profession_requise: 'SAGE_FEMME', mode_paiement: 'DIRECT',
    type_paiement: 'BULLETIN_PAIE' },
  lignes: {
    50: 'PROPOSEE:false:-',
    51: 'ACCEPTEE:true:-',
    52: 'REFUSEE:true:Mission attribuée',
    53: 'REFUSEE:true:-',
    54: 'EXPIREE:true:-',
    55: 'PROPOSEE:false:-',
    56: 'ACCEPTEE:true:-',
    57: 'REFUSEE:true:Mission attribuée à un autre soignant',
    58: 'REFUSEE:true:Banc',
    60: 'ACCEPTEE:true:-',
    61: 'REFUSEE:true:Un autre candidat a été sélectionné',
    62: 'REFUSEE:true:Banc',
    63: 'ACCEPTEE:true:-',
    64: 'REFUSEE:true:Un autre candidat a été sélectionné',
  },
  missions: { 11: 'OUVERTE:-', 12: 'ASSIGNEE:03', 13: 'OUVERTE:-', 14: 'OUVERTE:-', 15: 'OUVERTE:-', 16: 'ASSIGNEE:03', 17: 'ASSIGNEE:03',
    18: 'OUVERTE:-', 19: 'OUVERTE:-', 24: 'ASSIGNEE:03' },
  contexte_residuel: 0,
};
