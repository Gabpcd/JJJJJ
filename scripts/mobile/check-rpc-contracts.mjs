#!/usr/bin/env node
/**
 * Test CI de dérive des contrats RPC consommés par le client Swift (plan §4.4, §11 jour 8).
 *
 * Pour chaque RPC listée dans `RPC_SUIVIES`, le script extrait :
 *   - la signature TypeScript `Args` / `Returns` de la section `Functions` de
 *     `src/integrations/supabase/types.ts` (ou `null` si la RPC n'y figure pas) ;
 *   - la signature SQL `CREATE OR REPLACE FUNCTION … RETURNS …` et ses qualificatifs
 *     (LANGUAGE, SECURITY, search_path) depuis `supabase/schema/public.sql` ;
 *   - les rôles GRANT EXECUTE connus dans le même fichier ;
 *   - la catégorie du manifeste `supabase/SECURITY_DEFINER_MANIFEST.json` (ou `null`).
 *
 * Il régénère ensuite `ios-native/rpc-contracts.json` en mémoire et le compare au
 * fichier versionné. Toute différence fait échouer le script avec un diff lisible,
 * champ par champ. Le fichier versionné est le contrat que le code Swift suppose ;
 * une divergence impose de relire les gateways avant de régénérer.
 *
 * Lot 2 (T0) : une RPC de recette STAGING (`statut: 'staging_seulement'`) n'existe ni dans
 * `public.sql` ni dans `types.ts` ; sa signature et ses GRANT sont lus dans le supplément SQL
 * indiqué par `source`, et sa présence dans le dump de production fait échouer le script.
 *
 * Usage :
 *   node scripts/mobile/check-rpc-contracts.mjs            # compare, code 1 si dérive
 *   node scripts/mobile/check-rpc-contracts.mjs --update   # réécrit le JSON
 *
 * Aucune valeur secrète n'est lue ni écrite : le script ne lit que des fichiers du dépôt.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SOURCES = {
  types: 'src/integrations/supabase/types.ts',
  schema: 'supabase/schema/public.sql',
  manifest: 'supabase/SECURITY_DEFINER_MANIFEST.json',
};
export const CONTRACTS_PATH = join(ROOT, 'ios-native', 'rpc-contracts.json');

/**
 * RPC consommées (ou à consommer) par le client Swift. `statut` :
 *   - `lot0`    : appelée par `JoleneSupabase` dès le lot 0 ;
 *   - `a_venir` : listée dans `docs/mobile-swift/CONTRATS_RPC_SOIGNANT.md`, lot cible indiqué.
 *   - `consommee` : appelée par une gateway Swift livrée (lot indiqué), passée par la PR qui la câble.
 *   - `staging_seulement` : RPC de recette définie par un supplément STAGING (`source`), absente de
 *     la production ; appelée seulement sur STAGING (lot 2, `fn_admission_otp_signature_recette`).
 * L'ordre est celui du plan §11 jour 8, puis celui des tranches du lot 1
 * (`docs/mobile-swift/LOT1_PLAN.md` §3 : T3 accueil, T6 candidature/présence, T7 annulation,
 * T4b favoris, T9 audit/drapeaux, T8 compte). Chaque ajout est accompagné de `--update` et
 * d'une fiche dans CONTRATS_RPC_SOIGNANT.md dans la même PR (LOT1_PLAN §4) ; les statuts
 * passent en consommé au fil des PR qui câblent la gateway.
 *
 * Lot 3 (T0, `docs/mobile-swift/LOT3_PLAN.md` §3) : quatorze RPC ajoutées en `a_venir` lot 3 après
 * `fn_upsert_token_push`, gardées par `tests/node/check-rpc-contracts-lot3.node.mjs`.
 *
 * Reclassements (suivies, mais pas au lot 1) : `fn_mon_profil_soignant_complet` passe en lot 3
 * (renvoie `numero_secu`, `siret_liberal`, `iban_last4` ; le soft-gate `peut_candidater` du lot 1
 * lit `soignants` par SELECT direct, LOT1_PLAN §2.6) ; `fn_suggestions_missions_pour_soignant`
 * passe en lot 4 (revue B8 de T3 : son seul appelant web, `SuggestionsMissions.tsx`, n'est monté
 * par aucune page ; l'Accueil natif ne la consomme pas).
 *
 * Lot 2 (T0, `docs/mobile-swift/LOT2_PLAN.md` §3 T0 et `DECISIONS_LOT2.md`) : le pointage passe par
 * le seul système rotatif (`fn_scanner_code_pointage`) ; les RPC du système ① sortent de cette liste
 * (`RPC_POINTAGE_SYSTEME_1`, décision 1). Dix RPC sont ajoutées après `fn_remplacer_document_soignant`.
 *
 * Les listes d'exclusion qui suivent sont vérifiées par `verifierExclusions` (fail-closed).
 */
export const RPC_SUIVIES = [
  { name: 'fn_get_my_role', statut: 'lot0', lot: 0 },
  { name: 'fn_etablissements_safe', statut: 'lot0', lot: 0 },
  { name: 'fn_mon_profil_soignant_complet', statut: 'consommee', lot: 3 }, // L3-T9 : SupabaseProfilGateway
  { name: 'fn_dashboard_soignant_complet', statut: 'consommee', lot: 1 }, // T3 : SupabaseDashboardGateway
  { name: 'fn_confirmer_action_planning_v1', statut: 'consommee', lot: 1 }, // T6a : SupabaseCandidatureGateway
  { name: 'fn_suggestions_missions_pour_soignant', statut: 'a_venir', lot: 4 }, // reclassée (revue B8 de T3)
  { name: 'fn_annuler_candidature_soignant', statut: 'consommee', lot: 1 }, // T7 : SupabaseCandidatureGateway
  { name: 'fn_annuler_mission_soignant', statut: 'consommee', lot: 1 }, // T7 : SupabaseCandidatureGateway
  { name: 'fn_repondre_proposition', statut: 'consommee', lot: 1 }, // T6a : SupabaseCandidatureGateway (refus seulement)
  { name: 'fn_toggle_favori_etablissement', statut: 'consommee', lot: 1 }, // T4b : SupabaseFavorisGateway (retrait seulement)
  { name: 'fn_mes_favoris_etablissements', statut: 'consommee', lot: 1 }, // T4b : SupabaseFavorisGateway
  { name: 'fn_modifier_favori_inscription', statut: 'consommee', lot: 1 }, // T4b (décision 8 amendée le 18/11/2026) : retrait des favoris de l'inscription
  { name: 'fn_audit_connexion', statut: 'consommee', lot: 1 }, // T1 SupabaseAuditGateway ; câblée le 10/12/2026 (SessionStore, T9 jamais intégrée)
  { name: 'fn_maj_activite_soignant', statut: 'consommee', lot: 1 }, // idem : après une connexion explicite d'un soignant servi
  { name: 'fn_ecrire_audit_safe', statut: 'consommee', lot: 1 }, // T1 SupabaseAuditGateway ; T6a MISSION_ASSIGNATION, T7 MISSION_ANNULATION
  { name: 'fn_supprimer_compte_rate_limited', statut: 'a_venir', lot: 1 },
  { name: 'fn_param_bool', statut: 'a_venir', lot: 1 },
  { name: 'fn_confirmer_presence_mission', statut: 'consommee', lot: 1 }, // T6c : SupabasePresenceGateway
  { name: 'fn_scanner_code_pointage', statut: 'consommee', lot: 2 }, // T3 : SupabasePointageGateway
  { name: 'fn_etat_pointage_mission', statut: 'consommee', lot: 2 }, // T3 : SupabasePointageGateway
  { name: 'fn_envoyer_otp_signature', statut: 'consommee', lot: 2 }, // T8 : SupabaseContratsGateway
  { name: 'fn_signer_contrat_otp', statut: 'consommee', lot: 2 }, // T8 : SupabaseContratsGateway
  { name: 'fn_remplacer_document_soignant', statut: 'consommee', lot: 2 }, // T6 : SupabaseDocumentsGateway
  // Lot 2, T0 : présences (T3, T4b, T5a, T5b), justificatifs (T6), contrats (T8).
  { name: 'fn_consentir_gps', statut: 'consommee', lot: 2 }, // T3 : SupabasePointageGateway
  { name: 'fn_relancer_validation_presence', statut: 'consommee', lot: 2 }, // T3 : SupabasePointageGateway
  { name: 'fn_presences_detail_mission', statut: 'consommee', lot: 2 }, // T3 : SupabasePointageGateway
  { name: 'fn_fenetre_contestation_ouverte', statut: 'consommee', lot: 2 }, // T5b : SupabaseContestationGateway
  { name: 'fn_ouvrir_litige_rate_limited', statut: 'consommee', lot: 2 }, // T5b : SupabaseContestationGateway
  { name: 'fn_creer_notation_mission', statut: 'consommee', lot: 2 }, // T5a : SupabaseNotationGateway
  { name: 'fn_demander_revue_document', statut: 'consommee', lot: 2 }, // T6 : SupabaseDocumentsGateway
  { name: 'fn_verifier_coherence_documents', statut: 'consommee', lot: 2 }, // T6 : SupabaseDocumentsGateway
  { name: 'fn_signer_attestation_sante', statut: 'consommee', lot: 2 }, // T6 : SupabaseDocumentsGateway
  { name: 'fn_admission_otp_signature_recette', statut: 'staging_seulement', lot: 2, source: 'scripts/ci/sms-signature-staging.sql' },
  { name: 'fn_upsert_token_push', statut: 'consommee', lot: 3 }, // L3-T4 : SupabasePushGateway
  // Lot 3, tranche T0 (`docs/mobile-swift/LOT3_PLAN.md` §3 T0) : push, préférences, inscription, profil,
  // compte, revenus, paiements déclarés, IBAN — ordre du blueprint, fiches dans CONTRATS_RPC_SOIGNANT.md.
  { name: 'fn_desactiver_mon_token_push', statut: 'consommee', lot: 3 }, // L3-T4 : SupabasePushGateway
  { name: 'fn_obtenir_mes_preferences_notifications', statut: 'consommee', lot: 3 }, // L3-T6 : SupabasePreferencesGateway
  { name: 'fn_modifier_preferences_notifications', statut: 'consommee', lot: 3 }, // L3-T6 : SupabasePreferencesGateway
  { name: 'fn_demarrer_inscription', statut: 'consommee', lot: 3 }, // L3-T7 : SupabaseInscriptionGateway
  { name: 'fn_enregistrer_parcours_inscription', statut: 'consommee', lot: 3 }, // L3-T8 : SupabaseInscriptionGateway
  { name: 'fn_types_exercice_autorises', statut: 'consommee', lot: 3 }, // L3-T8 : SupabaseInscriptionGateway
  { name: 'fn_modifier_mon_profil', statut: 'consommee', lot: 3 }, // L3-T9 : SupabaseProfilGateway
  { name: 'fn_rgpd_exporter_rate_limited', statut: 'consommee', lot: 3 }, // L3-T11 : SupabaseExportGateway
  { name: 'fn_confirmer_paiement_soignant', statut: 'consommee', lot: 3 }, // L3-T13 : SupabasePaiementsGateway
  { name: 'fn_contester_paiement_soignant', statut: 'consommee', lot: 3 }, // L3-T13 : SupabasePaiementsGateway (B3, #1118)
  { name: 'fn_consulter_mon_iban', statut: 'consommee', lot: 3 }, // L3-T14b : SupabaseIbanGateway
  { name: 'fn_enregistrer_mon_iban', statut: 'consommee', lot: 3 }, // L3-T14b : SupabaseIbanGateway
  { name: 'fn_mes_revenus_connect', statut: 'consommee', lot: 3 }, // L3-T12 : SupabaseRevenusGateway
  { name: 'fn_mes_paiements_escrow', statut: 'consommee', lot: 3 }, // L3-T12 : SupabaseRevenusGateway
  // Lot 4 (`docs/mobile-swift/LOT4_PLAN.md` §3 T0, fiches « Lot 4 » de CONTRATS_RPC_SOIGNANT.md) : les
  // 41 RPC propres au lot, dans l'ordre des tranches ; la 42e, partagée avec le lot 2, est dans
  // `RPC_PARTAGEES_LOT4` ci-dessous. Chaque tranche passe en `consommee` les RPC de la gateway qu'elle câble
  // (règle des lots 1 à 3, rétablie par L4-T3a sur consigne du 18/11/2026 ; le T0 prévoyait un passage en une fois
  // par T15) ; liste tenue par `LOT4_CONSOMMEES` de `tests/node/check-rpc-contracts-lot4.node.mjs`.
  // T3a — swipe
  { name: 'fn_obtenir_missions_swipe', statut: 'consommee', lot: 4 }, // T3a : SupabaseSwipeGateway.paquet
  { name: 'fn_enregistrer_swipe', statut: 'consommee', lot: 4 }, // T3a : SupabaseSwipeGateway.enregistrer (✕ / ⭐)
  { name: 'fn_retirer_candidature', statut: 'consommee', lot: 4 }, // T3a : SupabaseSwipeGateway.retirer
  { name: 'fn_initialiser_preferences_matching', statut: 'consommee', lot: 4 }, // T3a : SupabaseSwipeGateway (quiz)
  // T4 — filtres sauvegardés et alerte rapide
  { name: 'fn_lister_mes_filtres_sauvegardes', statut: 'consommee', lot: 4 }, // L4-T4 : SupabaseFiltresGateway
  { name: 'fn_creer_filtre_sauvegarde', statut: 'consommee', lot: 4 }, // L4-T4 : SupabaseFiltresGateway (alerte rapide)
  { name: 'fn_modifier_filtre_sauvegarde', statut: 'consommee', lot: 4 }, // L4-T4 : SupabaseFiltresGateway
  { name: 'fn_supprimer_filtre_sauvegarde', statut: 'consommee', lot: 4 }, // L4-T4 : SupabaseFiltresGateway
  // T5 — disponibilités
  { name: 'fn_definir_disponibilite', statut: 'consommee', lot: 4 }, // L4-T5 : SupabaseDisponibilitesGateway
  // T6 — parrainage
  { name: 'fn_obtenir_mes_parrainages', statut: 'consommee', lot: 4 }, // L4-T6 : SupabaseParrainageGateway.etat
  { name: 'fn_appliquer_parrainage', statut: 'consommee', lot: 4 }, // L4-T6 : SupabaseParrainageGateway.appliquer (code capté par lien)
  // T8 — litiges et réclamations générales (`fn_ouvrir_litige_rate_limited` : RPC_PARTAGEES_LOT4)
  { name: 'fn_ajouter_message_litige', statut: 'consommee', lot: 4 }, // L4-T8 : SupabaseLitigesGateway.ajouterMessage
  { name: 'fn_soumettre_reclamation', statut: 'consommee', lot: 4 }, // L4-T8 : SupabaseReclamationsGateway.soumettre
  // T9 — score, contestation et évaluations
  { name: 'fn_mon_breakdown_actuel', statut: 'consommee', lot: 4 }, // L4-T9 : SupabaseScoreGateway
  { name: 'fn_mes_evenements_score', statut: 'consommee', lot: 4 }, // L4-T9 : SupabaseScoreGateway (clé events)
  { name: 'fn_evolution_score_soignant', statut: 'consommee', lot: 4 }, // L4-T9 : SupabaseScoreGateway
  { name: 'fn_lister_notations_recues', statut: 'consommee', lot: 4 }, // L4-T9 : SupabaseScoreGateway
  { name: 'fn_creer_reclamation_score', statut: 'consommee', lot: 4 }, // L4-T9 : SupabaseScoreGateway (sans justificatif, D10)
  { name: 'fn_mes_notations_recues_avec_stats', statut: 'consommee', lot: 4 }, // L4-T9 : SupabaseEvaluationsGateway
  { name: 'fn_signaler_notation', statut: 'consommee', lot: 4 }, // L4-T9 : SupabaseEvaluationsGateway
  // T7a — messagerie, blocage, signalement, fil de mission (correction 20) : toute la gateway est câblée par T7a
  // (les écrans de T7b n'appellent aucune RPC de plus)
  { name: 'fn_lister_conversations_messagerie', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_interlocuteurs_conversations', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_marquer_messages_lus', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_messages_non_lus', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_typing_start', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_typing_stop', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_update_presence', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_est_bloque', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_bloquer_utilisateur', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_debloquer_utilisateur', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_signaler_utilisateur', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_user_id_pour_etablissement', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  { name: 'fn_obtenir_conversation', statut: 'consommee', lot: 4 }, // L4-T7a : SupabaseMessagerieGateway
  // T10 — copies officielles des bulletins
  { name: 'fn_lister_copies_bulletins', statut: 'consommee', lot: 4 }, // L4-T10 : SupabaseBulletinsGateway
  { name: 'fn_signaler_copie_bulletin', statut: 'consommee', lot: 4 }, // L4-T10 : SupabaseBulletinsGateway
  // T11 — pool urgence et exclusions
  { name: 'fn_pool_urgence_missions_pour_soignant', statut: 'consommee', lot: 4 }, // L4-T11 : SupabasePoolUrgenceGateway
  { name: 'fn_toggle_pool_urgence', statut: 'consommee', lot: 4 }, // L4-T11 : SupabasePoolUrgenceGateway (seule écriture du pool)
  { name: 'fn_toggle_pool_urgence_sms', statut: 'consommee', lot: 4 }, // L4-T11 : SupabasePoolUrgenceGateway
  { name: 'fn_mes_exclusions_recues', statut: 'consommee', lot: 4 }, // L4-T11 : SupabaseExclusionsGateway
  { name: 'fn_retirer_exclusion', statut: 'consommee', lot: 4 }, // L4-T11 : SupabaseExclusionsGateway
  { name: 'fn_exclure_utilisateur', statut: 'consommee', lot: 4 }, // L4-T11 : SupabaseExclusionsGateway (détail de mission)
];

/**
 * Consommées par le lot 4 mais suivies par un lot antérieur (précédent du T0 du lot 5,
 * `docs/mobile-swift/DECISIONS_LOT4.md` précision 10) : `fn_ouvrir_litige_rate_limited` est suivie par
 * le T0 du lot 2 en `lot: 2` (contestation d'une présence, `DESACCORD_HEURES_POINTAGE`, T5b) et appelée
 * aussi par le lot 4 (T8, litige `AUTRE`). Une seule entrée : celle du lot antérieur garde son lot et son
 * statut ; elle n'est ajoutée en `a_venir`, `lot: 4` qu'en son absence (branche sans le T0 du lot 2).
 * Les branches des deux lots se fusionnent donc sans doublon dans `RPC_SUIVIES`.
 */
export const RPC_PARTAGEES_LOT4 = Object.freeze(['fn_ouvrir_litige_rate_limited']);

/** Ajoute à `suivies` chaque RPC partagée du lot 4 qu'aucun lot antérieur ne suit encore ; renvoie `suivies`. */
export function ajouterPartageesLot4(suivies) {
  for (const name of RPC_PARTAGEES_LOT4) {
    if (!suivies.some(r => r.name === name)) suivies.push({ name, statut: 'a_venir', lot: 4 });
  }
  return suivies;
}
ajouterPartageesLot4(RPC_SUIVIES);

/**
 * Jamais suivies (donc jamais appelées par le client Swift) :
 *   - `fn_etablissement_public` : exclut `est_compte_test = true` → NULL pour tout établissement
 *     de recette STAGING ; le nom d'établissement vient exclusivement de `fn_etablissements_safe`.
 *   - `fn_creer_notification` (lot 2, décision 9) : le web l'appelle après une contestation de
 *     présence ; le trigger `trg_notifier_creation_litige` notifie déjà l'établissement, et l'appel
 *     client suppose le droit d'écrire une notification arbitraire.
 *   - `fn_lier_iban_verifie_document` (lot 3, T0) : GRANT au seul `service_role` ; un appel natif serait
 *     un 42501 et contournerait la garde de `fn_enregistrer_mon_iban` (titulaire, RIB `VERIFIE`), qui
 *     l'appelle elle-même côté serveur.
 */
export const RPC_JAMAIS_SUIVIES = ['fn_etablissement_public', 'fn_creer_notification', 'fn_lier_iban_verifie_document'];

/**
 * Système de pointage ① (lot 2, décision 1) : plus monté côté web depuis la PR #664 (seul
 * `PointageRotatifSoignant` l'est), contrat signé non contrôlé par `fn_valider_scan_qr` ni par
 * `fn_valider_code_secours` (seul le trigger de première arrivée
 * `trg_01_exiger_conformite_premier_pointage` le vérifie pour elles) et bloquant pour les missions
 * multi-jours. Jamais suivi, donc jamais appelé par le client Swift.
 * `fn_generer_code_secours_mission` (générateur du code de secours, appelé seulement par
 * `QRPointageEtab`, non monté) y entre par l'amendement de la décision 1 (seconde revue de T0).
 */
export const RPC_POINTAGE_SYSTEME_1 = [
  'fn_pointer_arrivee',
  'fn_pointer_depart',
  'fn_pointer_debut_pause',
  'fn_pointer_fin_pause',
  'fn_valider_scan_qr',
  'fn_generer_qr_mission',
  'fn_valider_code_secours',
  'fn_codes_pointage_mission',
  'fn_generer_code_secours_mission',
];

/**
 * Pas avant le lot 4 (suivie au plus tôt avec `lot: 4` ; ajoutée par le T0 du lot 4, `LOT4_PLAN.md` §3) :
 *   - `fn_retirer_candidature` (swipe).
 */
export const RPC_PAS_AVANT_LOT4 = ['fn_retirer_candidature'];

/**
 * Refuse une liste de RPC suivies qui contient une RPC interdite côté natif, ou une RPC du lot 4
 * classée dans un lot antérieur. Appelée par `buildContracts` : la CI échoue au lieu de régénérer
 * un contrat qui autoriserait l'appel.
 */
export function verifierExclusions(suivies) {
  for (const { name, lot } of suivies) {
    if (RPC_POINTAGE_SYSTEME_1.includes(name)) {
      throw new Error(`${name} appartient au système de pointage ①, interdit côté natif (DECISIONS_LOT2.md, décision 1).`);
    }
    if (RPC_JAMAIS_SUIVIES.includes(name)) {
      throw new Error(`${name} ne doit jamais être suivie côté natif (voir CONTRATS_RPC_SOIGNANT.md, « Interdite côté natif »).`);
    }
    if (RPC_PAS_AVANT_LOT4.includes(name) && !(Number.isInteger(lot) && lot >= 4)) {
      throw new Error(`${name} n'est pas suivie avant le lot 4 (lot demandé : ${lot}).`);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Lot 5 — espace établissement (docs/mobile-swift/LOT5_PLAN.md §3 T0 ; fiches dans
// docs/mobile-swift/CONTRATS_RPC_ETABLISSEMENT.md, gardées par tests/node/contrats-etablissement-ios.node.mjs).
// ---------------------------------------------------------------------------------------------

/**
 * RPC de l'espace établissement, suivies en `a_venir` lot 5, puis `consommee` dans la PR qui câble leur
 * gateway (T1 : session établissement). L'ajout est dédoublonné : une RPC déjà
 * suivie par un lot antérieur (le lot 2 suit `fn_creer_notation_mission`, le lot 4
 * `fn_obtenir_conversation`, LOT2_PLAN/LOT4_PLAN §3 T0) garde son entrée et son lot, et devient
 * « partagée » (`aussi_etablissement`). Les branches parallèles se fusionnent donc sans doublon.
 */
export const RPC_SUIVIES_ETABLISSEMENT = [
  { name: 'fn_mes_permissions_etab', statut: 'consommee', lot: 5 }, // T1 : SupabaseEtabSessionGateway.permissions
  { name: 'fn_mon_etablissement_complet', statut: 'consommee', lot: 5 }, // T1 : SupabaseEtabSessionGateway.profil
  { name: 'fn_stats_dashboard_etablissement', statut: 'consommee', lot: 5 }, // T4 : SupabaseEtabDashboardGateway.stats
  { name: 'fn_soignant_pour_etablissement', statut: 'consommee', lot: 5 }, // T5 : SupabaseEtabMissionsGateway.soignant
  { name: 'fn_lire_candidatures_mission_habilitee', statut: 'consommee', lot: 5 }, // T6 : SupabaseEtabCandidaturesGateway.lecture
  { name: 'fn_traiter_candidature_planning_v1', statut: 'consommee', lot: 5 }, // T6 : SupabaseEtabCandidaturesGateway.accepter/refuser
  { name: 'fn_contrat_signe_pour_pointage', statut: 'consommee', lot: 5 }, // T7 : SupabaseEtabPointageGateway.contratSigne
  { name: 'fn_valider_presence', statut: 'consommee', lot: 5 }, // T8 (B9) : SupabaseEtabPresencesGateway.valider
  { name: 'fn_valider_presences_lot', statut: 'consommee', lot: 5 }, // T8 (B9) : SupabaseEtabPresencesGateway.validerLot
  { name: 'fn_contester_presence', statut: 'consommee', lot: 5 }, // T8 (B9) : SupabaseEtabPresencesGateway.contester
  { name: 'fn_creer_notation_mission', statut: 'consommee', lot: 5 }, // T8 (B9) : SupabaseEtabPresencesGateway.noter
  { name: 'fn_declarer_fin_retroactive', statut: 'consommee', lot: 5 }, // T8 (B9) : SupabaseEtabPresencesGateway.cloturerSegment
  { name: 'fn_creer_mission_multi_jours_v4', statut: 'consommee', lot: 5 }, // T9 : SupabaseEtabPublicationGateway.publier
  // Suivi de #1188 (migration 20261125120000, re-baseline #1193) : plancher du taux horaire salarié.
  { name: 'fn_taux_horaire_minimum_salarie', statut: 'consommee', lot: 5 }, // SupabaseEtabPublicationGateway.tauxMinimumSalarie
  { name: 'fn_obtenir_conversation', statut: 'a_venir', lot: 5 },
];

/**
 * Déjà suivies par un lot soignant et consommées aussi par l'établissement (LOT5_PLAN §2.2, §2.8,
 * T0) : annotées `aussi_etablissement` dans le JSON, jamais dupliquées.
 */
export const RPC_PARTAGEES_ETABLISSEMENT = Object.freeze([
  'fn_get_my_role', 'fn_audit_connexion', 'fn_ecrire_audit_safe', 'fn_param_bool',
  'fn_etat_pointage_mission', 'fn_envoyer_otp_signature', 'fn_signer_contrat_otp',
]);

for (const rpc of RPC_SUIVIES_ETABLISSEMENT) {
  if (!RPC_SUIVIES.some(r => r.name === rpc.name)) RPC_SUIVIES.push(rpc);
}

/**
 * Exceptions PostgREST que l'espace établissement intercepte avant `SupabaseErrorMapping`
 * (LOT5_PLAN §2.5, D12) : liste blanche extraite du dump pour chaque RPC de
 * `RPC_SUIVIES_ETABLISSEMENT`, dans son corps, puis dans les fonctions qu'elle appelle et les
 * fonctions de trigger qu'elle atteint, nommées ici par RPC. Un `%` est instancié par l'argument du
 * trigger quand le message le formate depuis `TG_ARGV[n]` ; sinon il reste un joker non vide.
 * Toute modification serveur d'un message ou d'un SQLSTATE rougit le contrat.
 */
export const EXCEPTIONS_ETABLISSEMENT = {
  // fn_traiter_candidature lève P0001 (notification) ; l'UPDATE missions de
  // fn_finaliser_attribution_mission déclenche la garde de paiement (LOT5_PLAN correction 16).
  // T1 (revue B8 de T0, mineur 3) : les triggers RBAC des tables écrites (missions, contrats_mission,
  // candidatures), inatteignables avec le CASE actuel mais paramétrés : leur 42501 ne doit jamais
  // retomber en « session expirée » si la matrice évolue.
  fn_traiter_candidature_planning_v1: {
    fonctions: ['fn_traiter_candidature'],
    declencheurs: ['trg_gate_assignation_paiement', 'trg_p0_rbac_missions', 'trg_p0_rbac_contrats_mission',
      'trg_p0_rbac_candidatures'],
  },
  // UPDATE presences : RBAC `pointage` (correction 4) puis garde de fin de planning.
  fn_valider_presence: {
    declencheurs: ['trg_p0_rbac_presences', 'trg_bloquer_validation_presence_avant_fin_planning'],
  },
  fn_valider_presences_lot: {
    declencheurs: ['trg_p0_rbac_presences', 'trg_bloquer_validation_presence_avant_fin_planning'],
  },
  // UPDATE presences.motif_litige : RBAC seulement (valide_par_etablissement inchangé).
  fn_contester_presence: { declencheurs: ['trg_p0_rbac_presences'] },
  // T1 (revue B8 de T0, mineur 3) : UPDATE presences puis UPDATE missions (l.28734, l.28775).
  fn_declarer_fin_retroactive: { declencheurs: ['trg_p0_rbac_presences', 'trg_p0_rbac_missions'] },
};

/** SQLSTATE des noms de condition PL/pgSQL employés par `USING ERRCODE` (PostgreSQL, annexe A). */
const CONDITIONS_SQLSTATE = {
  raise_exception: 'P0001', no_data_found: 'P0002', too_many_rows: 'P0003', assert_failure: 'P0004',
  insufficient_privilege: '42501', invalid_authorization_specification: '28000',
  check_violation: '23514', foreign_key_violation: '23503', unique_violation: '23505',
  not_null_violation: '23502', restrict_violation: '23001', invalid_parameter_value: '22023',
  data_exception: '22000', invalid_text_representation: '22P02', invalid_datetime_format: '22007',
  numeric_value_out_of_range: '22003', object_not_in_prerequisite_state: '55000',
  lock_not_available: '55P03', serialization_failure: '40001', feature_not_supported: '0A000',
};

/**
 * Corps de la définition unique d'une fonction publique du dump : texte entre `AS $tag$` et la
 * ligne `$tag$;`. Lève si la fonction est absente ou surchargée (liste blanche ambiguë).
 */
export function corpsFonction(schemaSource, name) {
  const lines = schemaSource.split('\n');
  const prefix = `CREATE OR REPLACE FUNCTION "public"."${name}"(`;
  const debuts = lines.flatMap((l, i) => (l.startsWith(prefix) ? [i] : []));
  if (debuts.length !== 1) {
    throw new Error(`${name} : ${debuts.length} définition(s) dans public.sql, une seule attendue pour extraire ses exceptions.`);
  }
  for (let i = debuts[0] + 1; i < lines.length; i++) {
    const as = /^\s*AS (\$[A-Za-z_]*\$)\s*$/.exec(lines[i]);
    if (!as) continue;
    const fin = lines.indexOf(`${as[1]};`, i + 1);
    if (fin < 0) throw new Error(`${name} : fin de corps ${as[1]}; introuvable.`);
    return { corps: lines.slice(i + 1, fin).join('\n'), ligne: i + 2 };
  }
  throw new Error(`${name} : ligne « AS $tag$ » introuvable.`);
}

/** Littéraux SQL simples d'un fragment (`'…'`, `''` → `'`). */
function litterauxSql(fragment) {
  return [...fragment.matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1].replaceAll("''", "'"));
}

/** Trigger du dump : table visée, fonction exécutée et arguments littéraux. Lève s'il est absent. */
export function declencheur(schemaSource, nom) {
  const re = new RegExp(`^CREATE OR REPLACE TRIGGER "${nom}" .* ON "public"\\."(\\w+)" .*EXECUTE FUNCTION "public"\\."(\\w+)"\\((.*)\\);$`, 'm');
  const m = re.exec(schemaSource);
  if (!m) throw new Error(`Trigger ${nom} introuvable dans public.sql : liste blanche impossible.`);
  return { table: m[1], fonction: m[2], arguments: litterauxSql(m[3]) };
}

/**
 * Masque un corps PL/pgSQL : commentaires retirés, chaînes remplacées par `\u0000<n>\u0000`
 * (valeurs décodées dans `chaines`). Lève sur une chaîne `E'…'` (échappements non pris en charge).
 */
function masquerSql(corps) {
  const chaines = [];
  let sortie = '';
  for (let i = 0; i < corps.length; i++) {
    const c = corps[i];
    if (c === '-' && corps[i + 1] === '-') { while (i < corps.length && corps[i] !== '\n') i++; sortie += '\n'; continue; }
    if (c === '/' && corps[i + 1] === '*') { const fin = corps.indexOf('*/', i + 2); i = fin < 0 ? corps.length : fin + 1; sortie += ' '; continue; }
    if (c === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(corps.slice(i));
      if (tag) { const fin = corps.indexOf(tag[0], i + tag[0].length); i = (fin < 0 ? corps.length : fin + tag[0].length) - 1; sortie += ' '; continue; }
    }
    if (c === "'") {
      // Chaîne E'…' : la barre oblique échappe ; repérée pour être refusée si un RAISE l'emploie.
      const echappee = /(^|\W)[Ee]$/.test(sortie);
      if (echappee) sortie = sortie.slice(0, -1);
      let valeur = '';
      let j = i + 1;
      for (; j < corps.length; j++) {
        if (echappee && corps[j] === '\\') { valeur += corps[j] + (corps[j + 1] ?? ''); j++; continue; }
        if (corps[j] === "'" && corps[j + 1] === "'") { valeur += "'"; j++; } else if (corps[j] === "'") break; else valeur += corps[j];
      }
      chaines.push(echappee ? { echappee: valeur } : valeur);
      sortie += `\u0000${chaines.length - 1}\u0000`;
      i = j;
      continue;
    }
    sortie += c;
  }
  return { masque: sortie, chaines };
}

/** Découpe un fragment masqué sur les virgules de premier niveau (hors parenthèses). */
function virgulesHautes(fragment) {
  const parts = [];
  let profondeur = 0;
  let courant = '';
  for (const c of fragment) {
    if (c === '(' || c === '[') profondeur++;
    if (c === ')' || c === ']') profondeur--;
    if (c === ',' && profondeur === 0) { parts.push(courant.trim()); courant = ''; } else courant += c;
  }
  if (courant.trim()) parts.push(courant.trim());
  return parts;
}

const chaineMasquee = (fragment, chaines) => {
  const m = /^\u0000(\d+)\u0000$/.exec(fragment.trim());
  if (!m) return null;
  const valeur = chaines[Number(m[1])];
  if (typeof valeur !== 'string') throw new Error("chaîne E'' non prise en charge dans un RAISE (échappements).");
  return valeur;
};

/**
 * Exceptions levées par un corps PL/pgSQL (`RAISE EXCEPTION`, formes `'fmt'[, args] [USING …]` et
 * `USING ERRCODE = …, MESSAGE = '…'`). `RAISE NOTICE/WARNING/…` et `RAISE;` sont ignorés ; sans
 * `ERRCODE`, le SQLSTATE est `P0001`. `argumentsDeclencheur` instancie les `%` formatés depuis
 * `TG_ARGV[n]` (directement ou via une variable initialisée par `TG_ARGV[n]`). Fail-closed : message
 * entièrement dynamique, condition inconnue, `%%`, chaîne `E''` ou forme inconnue lèvent.
 */
export function exceptionsDuCorps(corps, { fonction, declencheur: nomDeclencheur, argumentsDeclencheur = null }) {
  const { masque, chaines } = masquerSql(corps);
  const variablesArgv = new Map([...masque.matchAll(/\b(\w+)\s+\w+(?:\s*\([^)]*\))?\s*:=\s*TG_ARGV\[(\d+)\]/g)].map(m => [m[1], Number(m[2])]));
  const sorties = [];
  for (const m of masque.matchAll(/\bRAISE\b([^;]*);/gi)) {
    let reste = m[1].trim();
    const niveau = /^(EXCEPTION|NOTICE|WARNING|INFO|LOG|DEBUG)\b/i.exec(reste);
    if (niveau && niveau[1].toUpperCase() !== 'EXCEPTION') continue;
    if (niveau) reste = reste.slice(niveau[0].length).trim();
    if (!reste) continue; // RAISE; (relance dans un bloc EXCEPTION)
    const using = /\bUSING\b/i.exec(reste);
    const tete = (using ? reste.slice(0, using.index) : reste).trim();
    const options = using ? virgulesHautes(reste.slice(using.index + using[0].length)) : [];
    let message = null;
    let args = [];
    if (tete) {
      const [format, ...suite] = virgulesHautes(tete);
      message = chaineMasquee(format, chaines);
      if (message === null) throw new Error(`${fonction} : forme RAISE non prise en charge « RAISE EXCEPTION ${tete} ».`);
      args = suite;
    }
    let sqlstate = 'P0001';
    for (const option of options) {
      const o = /^(\w+)\s*=\s*([\s\S]+)$/.exec(option);
      if (!o) throw new Error(`${fonction} : option USING illisible « ${option} ».`);
      const nom = o[1].toUpperCase();
      const valeur = chaineMasquee(o[2], chaines);
      if (nom === 'ERRCODE') {
        const code = valeur ?? o[2].trim();
        if (/^[0-9A-Z]{5}$/.test(code)) sqlstate = code;
        else if (CONDITIONS_SQLSTATE[code.toLowerCase()]) sqlstate = CONDITIONS_SQLSTATE[code.toLowerCase()];
        else throw new Error(`${fonction} : condition ${code} inconnue (table CONDITIONS_SQLSTATE).`);
      } else if (nom === 'MESSAGE') {
        if (valeur === null) throw new Error(`${fonction} : message entièrement dynamique (MESSAGE = ${o[2].trim()}) : liste blanche impossible.`);
        message = valeur;
      }
    }
    if (message === null) throw new Error(`${fonction} : RAISE EXCEPTION sans message.`);
    if (message.includes('%%')) throw new Error(`${fonction} : %% non pris en charge dans « ${message} ».`);
    let rang = 0;
    message = message.replace(/%/g, () => {
      const arg = (args[rang++] ?? '').trim();
      const direct = /^TG_ARGV\[(\d+)\]$/.exec(arg);
      const index = direct ? Number(direct[1]) : variablesArgv.get(arg);
      if (argumentsDeclencheur && index !== undefined && argumentsDeclencheur[index] !== undefined) return argumentsDeclencheur[index];
      return '%';
    });
    if (!message.replace(/%/g, '').trim()) throw new Error(`${fonction} : message entièrement dynamique « ${message} » : liste blanche impossible.`);
    const entree = { sqlstate, message, fonction };
    if (nomDeclencheur) entree.declencheur = nomDeclencheur;
    if (!sorties.some(e => JSON.stringify(e) === JSON.stringify(entree))) sorties.push(entree);
  }
  return sorties;
}

/** Liste blanche d'une RPC : son corps, puis `config.fonctions`, puis `config.declencheurs`. */
export function extraireExceptions(schemaSource, name, config = {}) {
  const sorties = [];
  const ajouter = liste => {
    for (const e of liste) if (!sorties.some(x => JSON.stringify(x) === JSON.stringify(e))) sorties.push(e);
  };
  for (const fonction of [name, ...(config.fonctions ?? [])]) {
    ajouter(exceptionsDuCorps(corpsFonction(schemaSource, fonction).corps, { fonction }));
  }
  for (const nom of config.declencheurs ?? []) {
    const t = declencheur(schemaSource, nom);
    ajouter(exceptionsDuCorps(corpsFonction(schemaSource, t.fonction).corps, {
      fonction: t.fonction, declencheur: nom, argumentsDeclencheur: t.arguments,
    }));
  }
  return sorties;
}

/**
 * Matrice rôle × permission de l'espace établissement, lue dans le dump : les 11 clés exposées par
 * `fn_mes_permissions_etab`, les rôles du CHECK `membres_etablissement_role_check` et le `CASE` de
 * `fn_a_permission_etablissement` (LOT5_PLAN §2.7). Documentation et fixtures démo seulement : le
 * natif lit les booléens servis, il n'écrit jamais cette correspondance.
 */
export function matricePermissionsEtablissement(schemaSource) {
  const permissions = corpsFonction(schemaSource, 'fn_mes_permissions_etab').corps;
  const cles = [...permissions.matchAll(/'(\w+)', public\.fn_a_permission_etablissement\('\1', v_etab_id\)/g)].map(m => m[1]);
  const check = /CONSTRAINT "membres_etablissement_role_check" CHECK \(\("role" = ANY \(ARRAY\[(.*)\]\)\)\)/.exec(schemaSource);
  if (!check || cles.length === 0) throw new Error('Matrice des permissions établissement illisible dans public.sql.');
  const roles = litterauxSql(check[1]);
  const casSql = corpsFonction(schemaSource, 'fn_a_permission_etablissement').corps;
  const branches = new Map([...casSql.matchAll(/^\s*WHEN '(\w+)' THEN (.+)$/gm)].map(m => [m[1], m[2].trim()]));
  const accorde = (expr, role) => {
    if (expr === 'true') return true;
    if (expr === 'false') return false;
    let m = /^v_role = '(\w+)'$/.exec(expr);
    if (m) return role === m[1];
    m = /^v_role <> '(\w+)'$/.exec(expr);
    if (m) return role !== m[1];
    m = /^v_role IN \((.+)\)$/.exec(expr);
    if (m) return litterauxSql(m[1]).includes(role);
    throw new Error(`fn_a_permission_etablissement : branche illisible « ${expr} ».`);
  };
  return {
    cles,
    roles: Object.fromEntries(roles.map(role => [role, Object.fromEntries(cles.map(cle => {
      if (!branches.has(cle)) throw new Error(`fn_a_permission_etablissement : clé ${cle} sans branche WHEN.`);
      return [cle, accorde(branches.get(cle), role)];
    }))])),
  };
}

const read = relative => readFileSync(join(ROOT, relative), 'utf8');

/** Retourne l'indice de l'accolade fermante équilibrée à partir de `open` (indice d'un `{`). */
function balancedEnd(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') { depth--; if (depth === 0) return i; }
  }
  throw new Error(`Accolade non équilibrée à partir de l'indice ${open}.`);
}

/** Normalise un fragment TypeScript multi-lignes en une seule ligne lisible. */
function compact(fragment) {
  return fragment
    .replace(/\r/g, '')
    .split('\n').map(l => l.trim()).filter(Boolean).join('; ')
    .replace(/\{;\s*/g, '{ ').replace(/;\s*\}/g, ' }')
    .replace(/;\s*;/g, ';').replace(/\s+/g, ' ').trim();
}

/**
 * Extrait `{ args, returns }` de la section `Functions` de types.ts pour une RPC,
 * ou `null` si elle n'y est pas déclarée (types.ts peut être en retard sur le schéma).
 */
export function extractTypesSignature(typesSource, name) {
  const functionsStart = typesSource.indexOf('\n    Functions: {');
  if (functionsStart < 0) throw new Error('Section `Functions` introuvable dans types.ts.');
  const functionsEnd = balancedEnd(typesSource, typesSource.indexOf('{', functionsStart + 1));
  const section = typesSource.slice(functionsStart, functionsEnd + 1);
  const marker = `\n      ${name}: `;
  const at = section.indexOf(marker);
  if (at < 0) return null;
  const open = section.indexOf('{', at + marker.length - 1);
  const block = section.slice(open, balancedEnd(section, open) + 1);
  const argsAt = block.indexOf('Args:');
  const returnsAt = block.indexOf('Returns:');
  if (argsAt < 0 || returnsAt < 0) throw new Error(`Bloc Args/Returns illisible pour ${name}.`);
  const argsRaw = block.slice(argsAt + 'Args:'.length, returnsAt).trim();
  const returnsRaw = block.slice(returnsAt + 'Returns:'.length, block.length - 1).trim();
  return { args: compact(argsRaw).replace(/;$/, ''), returns: compact(returnsRaw).replace(/;$/, '') };
}

/**
 * Extrait les définitions SQL (une par surcharge) d'une fonction publique depuis
 * le dump de schéma : signature complète, type de retour, qualificatifs.
 */
export function extractSqlDefinitions(schemaSource, name) {
  const lines = schemaSource.split('\n');
  const prefix = `CREATE OR REPLACE FUNCTION "public"."${name}"(`;
  const definitions = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith(prefix)) continue;
    const line = lines[i];
    const returnsAt = line.lastIndexOf(') RETURNS ');
    if (returnsAt < 0) throw new Error(`Ligne CREATE FUNCTION sans RETURNS pour ${name} (ligne ${i + 1}).`);
    const args = line.slice(prefix.length, returnsAt);
    const returns = line.slice(returnsAt + ') RETURNS '.length).trim();
    const qualifiers = [];
    for (let j = i + 1; j < lines.length && !/^\s*AS \$/.test(lines[j]); j++) qualifiers.push(lines[j].trim());
    const qualifierText = qualifiers.join(' ');
    const language = (qualifierText.match(/LANGUAGE "?([a-z_]+)"?/) ?? [])[1] ?? null;
    const security = /SECURITY DEFINER/.test(qualifierText) ? 'DEFINER' : 'INVOKER';
    const volatility = (qualifierText.match(/\b(STABLE|IMMUTABLE|VOLATILE)\b/) ?? [])[1] ?? 'VOLATILE';
    const searchPath = (qualifierText.match(/SET "search_path" TO (.+?)(?:\s+SET |$)/) ?? [])[1] ?? null;
    definitions.push({
      signature: `${name}(${args})`,
      returns,
      language,
      security,
      volatility,
      search_path: searchPath,
      ligne: i + 1,
    });
  }
  return definitions;
}

/** Rôles ayant un GRANT sur la fonction dans le dump (toutes surcharges confondues). */
export function extractGrants(schemaSource, name) {
  const re = new RegExp(`^GRANT ALL ON FUNCTION "public"\\."${name}"\\([^\\n]*\\) TO "([a-z_]+)";$`, 'gm');
  const roles = new Set();
  for (const match of schemaSource.matchAll(re)) roles.add(match[1]);
  return [...roles].sort();
}

/**
 * Définitions d'une fonction publique dans un supplément SQL STAGING, écrit à la main et non par
 * pg_dump : `CREATE [OR REPLACE] FUNCTION public.<name>(<args>)` puis `RETURNS … AS $tag$`.
 * Même forme de sortie que `extractSqlDefinitions` (sans numéro de ligne).
 */
export function extractStagingDefinitions(source, name) {
  const definitions = [];
  for (const match of source.matchAll(new RegExp(`^CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\(`, 'gm'))) {
    const debut = match.index + match[0].length;
    let profondeur = 1;
    let i = debut;
    for (; i < source.length && profondeur > 0; i++) {
      if (source[i] === '(') profondeur++;
      else if (source[i] === ')') profondeur--;
    }
    if (profondeur !== 0) throw new Error(`Arguments non équilibrés pour ${name} dans le supplément STAGING.`);
    const args = source.slice(debut, i - 1).replace(/\s+/g, ' ').trim();
    const finEntete = source.indexOf(' AS $', i);
    if (finEntete < 0) throw new Error(`Corps introuvable pour ${name} dans le supplément STAGING.`);
    const entete = source.slice(i, finEntete).replace(/\s+/g, ' ').trim();
    const returns = (entete.match(/^RETURNS (.+?) LANGUAGE /) ?? [])[1] ?? null;
    if (returns === null) throw new Error(`RETURNS illisible pour ${name} dans le supplément STAGING.`);
    definitions.push({
      signature: `${name}(${args})`,
      returns,
      language: (entete.match(/LANGUAGE "?([a-z_]+)"?/) ?? [])[1] ?? null,
      security: /SECURITY DEFINER/.test(entete) ? 'DEFINER' : 'INVOKER',
      volatility: (entete.match(/\b(STABLE|IMMUTABLE|VOLATILE)\b/) ?? [])[1] ?? 'VOLATILE',
      search_path: (entete.match(/SET "?search_path"?\s*(?:=|TO)\s*(.+?)(?:\s+SET |$)/) ?? [])[1] ?? null,
    });
  }
  return definitions;
}

/** Rôles ayant un GRANT sur la fonction dans un supplément SQL STAGING. */
export function extractStagingGrants(source, name) {
  const roles = new Set();
  const re = new RegExp(`^GRANT (?:ALL|EXECUTE) ON FUNCTION public\\.${name}\\([^)]*\\) TO ([a-z_, ]+);$`, 'gm');
  for (const match of source.matchAll(re)) for (const role of match[1].split(',')) roles.add(role.trim());
  return [...roles].sort();
}

/**
 * Contrat d'une RPC de recette STAGING (`statut: 'staging_seulement'`). Fail-closed : la RPC ne doit
 * exister ni dans le dump de production ni dans types.ts (généré depuis la production), et doit être
 * définie par le supplément indiqué.
 */
function contratStaging({ name, statut, lot, source, typesSource, schemaSource, lireSource }) {
  if (typeof source !== 'string' || source.length === 0) {
    throw new Error(`${name} : statut staging_seulement sans source de supplément STAGING.`);
  }
  if (extractSqlDefinitions(schemaSource, name).length > 0) {
    throw new Error(`${name} est une RPC de recette STAGING mais figure dans ${SOURCES.schema} (production) : jamais en production (DECISIONS_LOT2.md, décision 20).`);
  }
  if (extractTypesSignature(typesSource, name) !== null) {
    throw new Error(`${name} est une RPC de recette STAGING mais figure dans ${SOURCES.types} (types générés depuis la production).`);
  }
  const texte = lireSource(source);
  const sql = extractStagingDefinitions(texte, name);
  if (sql.length === 0) throw new Error(`${name} introuvable dans le supplément STAGING ${source}.`);
  return { name, statut, lot, source, types: null, sql, grants: extractStagingGrants(texte, name), manifeste: null };
}

export function manifestCategory(manifest, name) {
  const entries = manifest.entries.filter(e => typeof e.signature === 'string' && e.signature.startsWith(`${name}(`));
  if (entries.length === 0) return null;
  return entries.map(e => ({ signature: e.signature, category: e.category }));
}

export function buildContracts({ typesSource, schemaSource, manifest, lireSource = read }) {
  verifierExclusions(RPC_SUIVIES);
  const rpcs = RPC_SUIVIES.map(({ name, statut, lot, source }) => {
    if (statut === 'staging_seulement') {
      return contratStaging({ name, statut, lot, source, typesSource, schemaSource, lireSource });
    }
    if (source !== undefined) throw new Error(`${name} : une source hors dump est réservée aux RPC staging_seulement.`);
    const types = extractTypesSignature(typesSource, name);
    const sql = extractSqlDefinitions(schemaSource, name);
    if (types === null && sql.length === 0) {
      throw new Error(`RPC ${name} absente de types.ts ET de public.sql : contrat introuvable.`);
    }
    const contrat = {
      name,
      statut,
      lot,
      types,
      // La ligne du dump change à chaque re-baseline ; elle est utile au lecteur, pas au contrat.
      sql: sql.map(({ ligne, ...rest }) => rest),
      grants: extractGrants(schemaSource, name),
      manifeste: manifestCategory(manifest, name),
    };
    // Lot 5 : liste blanche des exceptions interceptées, annotation des RPC partagées.
    if (RPC_SUIVIES_ETABLISSEMENT.some(r => r.name === name)) {
      contrat.exceptions = extraireExceptions(schemaSource, name, EXCEPTIONS_ETABLISSEMENT[name]);
    }
    if (RPC_PARTAGEES_ETABLISSEMENT.includes(name) || (lot < 5 && RPC_SUIVIES_ETABLISSEMENT.some(r => r.name === name))) {
      contrat.aussi_etablissement = true;
    }
    return contrat;
  });
  return { schema_version: 1, sources: SOURCES, rpcs };
}

/** Diff lisible, champ par champ, entre deux contrats sérialisés. */
export function diffContracts(expected, actual) {
  const problems = [];
  const expectedByName = new Map((expected.rpcs ?? []).map(r => [r.name, r]));
  const actualByName = new Map(actual.rpcs.map(r => [r.name, r]));
  for (const name of new Set([...expectedByName.keys(), ...actualByName.keys()])) {
    const before = expectedByName.get(name);
    const after = actualByName.get(name);
    if (!before) { problems.push(`+ ${name} : nouvelle RPC suivie, absente du JSON versionné.`); continue; }
    if (!after) { problems.push(`- ${name} : présente dans le JSON versionné mais plus suivie par le script.`); continue; }
    for (const field of ['statut', 'lot', 'source', 'types', 'sql', 'grants', 'manifeste', 'exceptions', 'aussi_etablissement']) {
      const a = JSON.stringify(before[field] ?? null);
      const b = JSON.stringify(after[field] ?? null);
      if (a !== b) problems.push(`~ ${name}.${field}\n    versionné : ${a}\n    actuel    : ${b}`);
    }
  }
  if (expected.schema_version !== actual.schema_version) {
    problems.push(`~ schema_version : versionné ${expected.schema_version}, actuel ${actual.schema_version}`);
  }
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  const update = argv.includes('--update');
  const actual = buildContracts({
    typesSource: read(SOURCES.types),
    schemaSource: read(SOURCES.schema),
    manifest: JSON.parse(read(SOURCES.manifest)),
  });
  const serialized = `${JSON.stringify(actual, null, 2)}\n`;
  if (update) {
    writeFileSync(CONTRACTS_PATH, serialized);
    console.log(`Contrats RPC réécrits : ${CONTRACTS_PATH} (${actual.rpcs.length} RPC).`);
    return 0;
  }
  let expected;
  try {
    expected = JSON.parse(readFileSync(CONTRACTS_PATH, 'utf8'));
  } catch (error) {
    console.error(`Fichier de contrats illisible (${CONTRACTS_PATH}) : ${error.message}`);
    console.error('Lancez `node scripts/mobile/check-rpc-contracts.mjs --update` après relecture des gateways Swift.');
    return 1;
  }
  const problems = diffContracts(expected, actual);
  // Une RPC de recette STAGING n'est jamais dans types.ts : ce n'est pas un retard des types.
  const missingTypes = actual.rpcs.filter(r => r.types === null && r.statut !== 'staging_seulement').map(r => r.name);
  if (missingTypes.length) {
    console.log(`Note : ${missingTypes.length} RPC absentes de types.ts (contrat tenu par public.sql seul) : ${missingTypes.join(', ')}.`);
  }
  if (problems.length === 0) {
    console.log(`Contrats RPC à jour : ${actual.rpcs.length} RPC, aucune dérive entre ${SOURCES.types}, ${SOURCES.schema} et ${CONTRACTS_PATH}.`);
    return 0;
  }
  console.error(`Dérive des contrats RPC (${problems.length} différence${problems.length > 1 ? 's' : ''}) :`);
  for (const problem of problems) console.error(problem);
  console.error('\nRelisez les gateways Swift concernées, puis `node scripts/mobile/check-rpc-contracts.mjs --update`.');
  return 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`check-rpc-contracts : ${error.message}`);
    process.exitCode = 1;
  }
}
