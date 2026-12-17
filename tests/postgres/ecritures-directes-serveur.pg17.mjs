// Écritures réservées aux fonctions serveur (migration 20261217230000) — preuve en exécution.
//
// Schéma du dépôt épinglé AVANT la migration (dump de main au 17/12/2026, DUMP_AVANT_ECRITURES_DIRECTES), puis la
// migration telle quelle. Chaque parcours tourne dans une transaction annulée ; chaque étape d'un compte s'exécute sous
// le rôle `authenticated` et le JWT de ce compte (RLS active).
//
// Prouvé ici :
//   1. avant : sur l'état relu en production, chaque table de ce lot accepte une création directe par un compte
//      connecté, et un soignant ou un établissement crée directement une candidature de n'importe quel statut ;
//   2. préflight : politique différente, droit anon inattendu, ou fonction d'écriture sans SECURITY DEFINER arrêtent la
//      migration avant toute écriture ;
//   3. la migration, puis son rejeu sans effet ; droits et politique attendus ;
//   4. après : toutes ces écritures directes sont refusées ; l'invitation directe d'un établissement (PROPOSEE) passe,
//      tout autre statut ou colonne de traitement est refusé ;
//   5. chemins légitimes identiques avant et après, et réussis : candidature (RPC), swipe, proposition par RPC et
//      réponse, urgence, pointage arrivée, pause, fin de pause, départ, scan de pointage, clôture du pointage par
//      l'établissement, réclamation, parrainage, notation ; validation par l'établissement avant la fin du planning :
//      même refus métier avant et après ;
//   6. retour arrière (db/ecritures-directes-serveur/avant/) ; aucun résidu.
//
// Non prouvé ici : le schéma réel (production), relu après déploiement ; les écrans (aucun client modifié).
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/ecritures-directes-serveur.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { charger, moteurPglite, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_ECRITURES_DIRECTES, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION = 'supabase/migrations/20261217230000_ecritures_directes_reservees_serveur.sql';
export const BASE_CI = 'ecritures_directes_banc';
export const RETOUR = 'db/ecritures-directes-serveur/avant/droits_et_politique.sql';
export const TABLES = Object.freeze(['presences', 'pauses_presence', 'scans_pointage', 'notations_missions',
  'parrainages_etablissements', 'reclamations', 'reclamations_scoring', 'candidatures']);
export const POLITIQUE_AVANT = '81186cc3ab20bfd43a9d295309c3ba93';
export const POLITIQUE_APRES = 'b2942de9a26801e1baaf239f0c6f7aaa';

const U = n => `ed170000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ETAB = U(1);      // établissement de toutes les missions (compte propriétaire)
const ETAB2 = U(2);     // autre établissement (filleul du parrainage)
const S1 = U(3);        // soignant titulaire de la mission 10 (contrat signé)
const S2 = U(4);        // soignant titulaire de la mission 16
const M = n => U(n);    // 10 du jour (S1) ; 11 candidature ; 12 invitation ; 13 urgente ; 14 swipe ; 15 proposition ; 16 scan (S2)

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

const compteAuth = (id, role) => `('${id}', '00000000-0000-0000-0000-000000000000', 'banc-ed-${id.slice(-2)}@example.invalid', 'authenticated', 'authenticated', '{"role":"${role}"}', now())`;
const mission = (n, debut, urgente = false) => `('${M(n)}', '${ETAB}', 'Banc ED ${n}', 'SAGE_FEMME', ${debut}, ${debut} + interval '8 hours', 8, 30, 'OUVERTE', 'SALARIE', ${urgente})`;

/** Deux établissements, deux soignants (documents vérifiés), sept missions ; 10 et 16 attribuées, contrats signés. */
const FIXTURES = `
BEGIN;
SET LOCAL row_security = on;
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('jolene.admin_seed_override_reason', 'Banc écritures directes : fixtures annulées', true);
INSERT INTO public.regles_exercice_profession (profession, types_exercice_autorises)
SELECT 'SAGE_FEMME', ARRAY['SALARIE','LIBERAL'] WHERE NOT EXISTS (SELECT 1 FROM public.regles_exercice_profession WHERE profession = 'SAGE_FEMME');
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at) VALUES
 ${[[ETAB, 'ADMIN_ETABLISSEMENT'], [ETAB2, 'ADMIN_ETABLISSEMENT'], [S1, 'SOIGNANT'], [S2, 'SOIGNANT']].map(([i, r]) => compteAuth(i, r)).join(',\n ')};
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test, adresse_lat, adresse_lng)
VALUES ('${ETAB}', 'Banc ED', '99317000000101', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001', 'banc-ed-01@example.invalid', false, 48.8566, 2.3522),
       ('${ETAB2}', 'Banc ED 2', '99317000000102', 'CLINIQUE_PRIVEE', '2 rue du Banc', 'Paris', '75001', 'banc-ed-02@example.invalid', false, 48.8566, 2.3522);
UPDATE public.etablissements SET code_parrainage = 'BANCED17' WHERE id = '${ETAB}';
INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test, date_naissance) VALUES
 ('${S1}', 'banc-ed-03@example.invalid', 'EDBanc', 'Un', 'SAGE_FEMME', 'SALARIE', false, date '1990-01-01'),
 ('${S2}', 'banc-ed-04@example.invalid', 'EDBanc', 'Deux', 'SAGE_FEMME', 'SALARIE', false, date '1991-01-01');
UPDATE public.soignants SET rpps_verifie = true WHERE id IN ('${S1}', '${S2}');
DO $docs$
DECLARE t text; s uuid;
BEGIN
  FOREACH s IN ARRAY ARRAY['${S1}', '${S2}']::uuid[] LOOP
    FOR t IN SELECT unnest(enum_range(NULL::public.type_document))::text LOOP
      BEGIN
        INSERT INTO public.documents_soignants (soignant_id, type_document, libelle, s3_cle, nom_fichier, type_mime, statut_verification, verifie_le, valide_depuis, valide_jusqua)
        VALUES (s, t::public.type_document, 'banc', 'banc-ed/' || s || '/' || t || '.pdf', t || '.pdf', 'application/pdf', 'VERIFIE', now(), current_date - 30, current_date + 3650);
      EXCEPTION WHEN OTHERS THEN NULL; END;
    END LOOP;
  END LOOP;
END $docs$;
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures, taux_horaire_base, statut, type_contrat_recherche, est_urgente)
VALUES ${[mission(10, "now() + interval '10 minutes'"), mission(11, "now() + interval '10 days'"), mission(12, "now() + interval '11 days'"),
    mission(13, "now() + interval '1 day'", true), mission(14, "now() + interval '12 days'"), mission(15, "now() + interval '13 days'"),
    mission(16, "now() + interval '10 minutes'")].join(',\n       ')};
UPDATE public.missions SET mode_attribution = 'CANDIDATURE' WHERE id IN ('${M(11)}', '${M(14)}', '${M(15)}');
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
/** Appel capturé : résultat jsonb, ou code SQLSTATE du refus. */
const appel = (cle, expr) => `DO $c$ BEGIN INSERT INTO banc_etats SELECT '${cle}', to_jsonb((${expr}));
EXCEPTION WHEN OTHERS THEN INSERT INTO banc_etats VALUES ('${cle}', jsonb_build_object('refus', SQLSTATE)); END $c$;`;
/** Écriture capturée : « ok », ou code SQLSTATE du refus (le bloc ne laisse aucun état partiel). */
const ecrit = (cle, sql) => `DO $c$ BEGIN ${sql};
  INSERT INTO banc_etats VALUES ('${cle}', '"ok"');
EXCEPTION WHEN OTHERS THEN INSERT INTO banc_etats VALUES ('${cle}', jsonb_build_object('refus', SQLSTATE)); END $c$;`;
const lire = (cle, expr) => `RESET ROLE;\nINSERT INTO banc_etats SELECT '${cle}', to_jsonb((${expr}));`;
const scenario = (etapes, prealable = '') => `${FIXTURES}
${prealable}
${etapes.join('\n')}
RESET ROLE;
SELECT jsonb_object_agg(cle, etat) AS etats FROM banc_etats;`;

const presenceDe = (m, s) => `(SELECT id FROM public.presences WHERE mission_id = '${m}' AND soignant_id = '${s}')`;

/** Créations directes (hors fonction serveur) par des comptes connectés, colonnes minimales. */
const DIRECTES = [
  sous(S1),
  ecrit('presences', `INSERT INTO public.presences (mission_id, soignant_id) VALUES ('${M(10)}', '${S1}')`),
  ecrit('pauses_presence', `INSERT INTO public.pauses_presence (presence_id, soignant_id, motif) SELECT ${presenceDe(M(10), S1)}, '${S1}', 'AUTRE'`),
  ecrit('scans_pointage', `INSERT INTO public.scans_pointage (mission_id, soignant_id, code_saisi, numero_scan, type_scan, horodatage_arrondi)
    VALUES ('${M(10)}', '${S1}', 'banc', 1, 'OUVERTURE', now())`),
  ecrit('notations_missions', `INSERT INTO public.notations_missions (mission_id, note_id, notateur_id, sens, critere_1, critere_2, critere_3, critere_4)
    VALUES ('${M(10)}', '${ETAB}', '${S1}', 'SOIGNANT_VERS_ETAB', 5, 5, 5, 5)`),
  ecrit('reclamations', `INSERT INTO public.reclamations (utilisateur_id, type_utilisateur, categorie, sujet, details) VALUES ('${S1}', 'SOIGNANT', 'AUTRE', 'banc', 'banc')`),
  ecrit('reclamations_scoring', `INSERT INTO public.reclamations_scoring (soignant_id, mission_id, motif) VALUES ('${S1}', '${M(11)}', 'AUTRE')`),
  ecrit('candidature_soignant', `INSERT INTO public.candidatures (mission_id, soignant_id, statut) VALUES ('${M(14)}', '${S1}', 'EN_ATTENTE')`),
  sous(ETAB2),
  ecrit('parrainages_etablissements', `INSERT INTO public.parrainages_etablissements (parrain_etab_id, filleul_etab_id, code_parrainage) VALUES ('${ETAB}', '${ETAB2}', 'BANCED17')`),
  sous(ETAB),
  ecrit('invitation_proposee', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message) VALUES ('${M(12)}', '${S1}', 'PROPOSEE', 'banc')`),
  ecrit('invitation_acceptee', `INSERT INTO public.candidatures (mission_id, soignant_id, statut) VALUES ('${M(15)}', '${S1}', 'ACCEPTEE')`),
  ecrit('invitation_statut_defaut', `INSERT INTO public.candidatures (mission_id, soignant_id) VALUES ('${M(14)}', '${S2}')`),
  ecrit('invitation_traitee', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, traite_le) VALUES ('${M(13)}', '${S1}', 'PROPOSEE', now())`),
  ecrit('invitation_contrat', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, type_contrat_choisi) VALUES ('${M(13)}', '${S2}', 'PROPOSEE', 'SALARIE')`),
];

/** Chemins légitimes : RPC des clients (web, iOS, Android) et invitation directe d'un établissement. */
const LEGITIMES = [
  sous(S2), appel('postuler', `public.fn_postuler_mission('${M(11)}', 'banc')`),
  sous(S1), appel('swipe', `public.fn_enregistrer_swipe('${M(14)}', 'LIKE')`),
  sous(ETAB), appel('proposer_rpc', `public.fn_proposer_mission_soignant('${M(15)}', '${S2}')`),
  ecrit('invitation_directe', `INSERT INTO public.candidatures (mission_id, soignant_id, statut, message) VALUES ('${M(12)}', '${S1}', 'PROPOSEE', 'banc')`),
  sous(S2), appel('repondre', `public.fn_repondre_proposition((SELECT id FROM public.candidatures WHERE mission_id = '${M(15)}' AND soignant_id = '${S2}'), false)`),
  appel('urgence', `public.fn_accepter_mission_urgence('${M(13)}')`),
  appel('scan', `public.fn_scanner_code_pointage((SELECT code_pointage_actif FROM public.missions WHERE id = '${M(16)}')) - 'horodatage_arrondi' - 'horodatage_effectif' - 'creneau_effectif_id'`),
  sous(S1),
  appel('arrivee', `public.fn_pointer_arrivee('${M(10)}', 48.8566, 2.3522, 10, 'banc', 'banc') - 'warnings'`),
  appel('pause_debut', `public.fn_pointer_debut_pause(${presenceDe(M(10), S1)}) - 'debut' - 'pause_id'`),
  appel('pause_fin', `public.fn_pointer_fin_pause(${presenceDe(M(10), S1)})`),
  appel('depart', `public.fn_pointer_depart(${presenceDe(M(10), S1)}, 48.8566, 2.3522, 10, 'banc', 'banc')`),
  appel('reclamation', `public.fn_soumettre_reclamation('AUTRE', 'banc', 'banc') ->> 'statut'`),
  sous(ETAB2), appel('parrainage', `public.fn_appliquer_parrainage_etab('banced17') ->> 'success'`),
  sous(ETAB), appel('cloture_etab', `(SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(public.fn_declarer_fin_retroactive('${M(16)}', now() + interval '1 hour', 'banc')) k)`),
  appel('validation_etab', `public.fn_valider_presences_lot(ARRAY[${presenceDe(M(10), S1)}])`),
  SERVICE, `UPDATE public.missions SET statut = 'TERMINEE' WHERE id = '${M(10)}';`,
  sous(S1), appel('notation', `public.fn_creer_notation_mission('${M(10)}', 'SOIGNANT_VERS_ETAB', 5, 5, 5, 5) ->> 'success'`),
  lire('lignes', `jsonb_build_object(
    'presences', (SELECT count(*) FROM public.presences WHERE mission_id::text LIKE 'ed170000%'),
    'pauses', (SELECT count(*) FROM public.pauses_presence WHERE soignant_id::text LIKE 'ed170000%'),
    'scans', (SELECT count(*) FROM public.scans_pointage WHERE mission_id::text LIKE 'ed170000%'),
    'notations', (SELECT count(*) FROM public.notations_missions WHERE mission_id::text LIKE 'ed170000%'),
    'reclamations', (SELECT count(*) FROM public.reclamations WHERE utilisateur_id::text LIKE 'ed170000%'),
    'parrainages', (SELECT count(*) FROM public.parrainages_etablissements WHERE filleul_etab_id::text LIKE 'ed170000%'),
    'candidatures', (SELECT string_agg(right(mission_id::text, 2) || ':' || right(soignant_id::text, 2) || ':' || statut, ','
       ORDER BY mission_id, soignant_id) FROM public.candidatures WHERE mission_id::text LIKE 'ed170000%'))`),
];

const ETAT = `SELECT jsonb_build_object(
  'droits', (SELECT jsonb_object_agg(t, (SELECT string_agg(d, '+' ORDER BY o) FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) WITH ORDINALITY AS x(d, o)
      WHERE has_table_privilege('authenticated', 'public.' || t, d))) FROM unnest(ARRAY[${TABLES.map(t => `'${t}'`).join(', ')}]) AS t),
  'politique', (SELECT md5(pg_get_expr(polwithcheck, polrelid)) FROM pg_policy WHERE polrelid = 'public.candidatures'::regclass AND polname = 'pol_cand_insert'),
  'politiques', (SELECT count(*) FROM pg_policy WHERE polrelid = ANY (ARRAY[${TABLES.map(t => `'public.${t}'::regclass`).join(', ')}]))
) AS etat;`;
const DROITS_AVANT = { presences: 'SELECT+INSERT+UPDATE+DELETE', pauses_presence: 'SELECT+INSERT+UPDATE+DELETE',
  scans_pointage: 'SELECT+INSERT+UPDATE', notations_missions: 'SELECT+INSERT+UPDATE', parrainages_etablissements: 'SELECT+INSERT',
  reclamations: 'SELECT+INSERT', reclamations_scoring: 'SELECT+INSERT+UPDATE', candidatures: 'SELECT+INSERT+UPDATE' };
const DROITS_APRES = { presences: 'SELECT+UPDATE+DELETE', pauses_presence: 'SELECT+UPDATE+DELETE', scans_pointage: 'SELECT+UPDATE',
  notations_missions: 'SELECT+UPDATE', parrainages_etablissements: 'SELECT', reclamations: 'SELECT', reclamations_scoring: 'SELECT+UPDATE',
  candidatures: 'SELECT+INSERT+UPDATE' };

const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'ed170000%') AS comptes,
  (SELECT count(*)::int FROM public.missions WHERE id::text LIKE 'ed170000%') AS missions,
  (SELECT count(*)::int FROM public.presences WHERE soignant_id::text LIKE 'ed170000%') AS presences,
  (SELECT count(*)::int FROM public.candidatures WHERE soignant_id::text LIKE 'ed170000%') AS candidatures;`;

const REFUS = { refus: '42501' };
const DIRECTES_AVANT = Object.freeze({
  presences: 'ok', pauses_presence: 'ok', scans_pointage: 'ok', notations_missions: 'ok', reclamations: 'ok',
  reclamations_scoring: 'ok', candidature_soignant: 'ok', parrainages_etablissements: 'ok', invitation_proposee: 'ok',
  invitation_acceptee: 'ok', invitation_statut_defaut: 'ok', invitation_traitee: 'ok', invitation_contrat: 'ok',
});
const DIRECTES_APRES = Object.freeze({
  presences: REFUS, pauses_presence: REFUS, scans_pointage: REFUS, notations_missions: REFUS, reclamations: REFUS,
  reclamations_scoring: REFUS, candidature_soignant: REFUS, parrainages_etablissements: REFUS, invitation_proposee: 'ok',
  invitation_acceptee: REFUS, invitation_statut_defaut: REFUS, invitation_traitee: REFUS, invitation_contrat: REFUS,
});

test('écritures réservées aux fonctions serveur : constat, migration, chemins légitimes inchangés', { timeout: 900_000 }, async () => {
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
  const etats = async sql => (await un(sql)).etats;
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
  const avant = racineAvant(DUMP_AVANT_ECRITURES_DIRECTES);
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);
    const migration = readFileSync(join(RACINE, MIGRATION), 'utf8');
    const etatDepart = (await executer(ETAT))[0].etat;
    assert.deepEqual(etatDepart.droits, DROITS_AVANT, 'droits de départ : ceux relus en production');
    assert.equal(etatDepart.politique, POLITIQUE_AVANT, 'politique de départ : celle relue en production');

    // 1. Avant : état relu en production.
    assert.deepEqual(await etats(scenario(DIRECTES)), DIRECTES_AVANT, 'état de départ différent de celui relu en production');
    const legitimesAvant = await etats(scenario(LEGITIMES));

    // 2. Préflight : refus avant toute écriture.
    await refuse(`BEGIN;
ALTER POLICY "pol_cand_insert" ON "public"."candidatures" WITH CHECK (true);
${migration}`, /ECRITURES_PREFLIGHT : politique pol_cand_insert différente de la définition LIVE relue/);
    await refuse(`BEGIN;
GRANT INSERT ON TABLE public.reclamations TO anon;
${migration}`, /ECRITURES_PREFLIGHT : anon peut insérer dans reclamations/);
    await refuse(`BEGIN;
CREATE FUNCTION public.banc_ecriture_invoker() RETURNS void LANGUAGE sql AS $banc$ INSERT INTO public.presences (mission_id, soignant_id) SELECT NULL, NULL WHERE false $banc$;
${migration}`, /ECRITURES_PREFLIGHT : public\.banc_ecriture_invoker insère dans une table de ce lot sans SECURITY DEFINER/);
    await refuse(`BEGIN;
GRANT DELETE ON TABLE public.reclamations TO authenticated;
${migration}`, /ECRITURES_PREFLIGHT : droits inattendus de authenticated sur reclamations/);
    assert.deepEqual((await executer(ETAT))[0].etat, etatDepart, 'un refus du préflight a laissé une trace');

    // 3. La migration telle quelle, puis une seconde fois (rejeu sans effet).
    await executer(migration);
    const etatApres = (await executer(ETAT))[0].etat;
    assert.deepEqual(etatApres, { droits: DROITS_APRES, politique: POLITIQUE_APRES, politiques: etatDepart.politiques });
    await executer(migration);
    assert.deepEqual((await executer(ETAT))[0].etat, etatApres, 'le rejeu a modifié un droit ou une politique');

    // 4. Après : créations directes refusées, invitation PROPOSEE conservée.
    assert.deepEqual(await etats(scenario(DIRECTES)), DIRECTES_APRES);

    // 5. Chemins légitimes : mêmes réponses qu'avant, et réussis.
    const legitimesApres = await etats(scenario(LEGITIMES));
    // Identifiants générés à chaque parcours (candidature, swipe) écartés de la comparaison.
    const sansIds = o => JSON.parse(JSON.stringify(o, (k, v) => (/_id$/.test(k) ? undefined : v)));
    assert.deepEqual(sansIds(legitimesApres), sansIds(legitimesAvant), 'un chemin légitime a changé de réponse');
    assert.deepEqual(sansIds(legitimesApres), {
      postuler: { success: true, choix_contrat: 'SALARIE', docs_a_completer: false, profession_requise: 'SAGE_FEMME', documents_requis_pour: 'SALARIE' },
      swipe: { ok: true, warning: null, direction: 'LIKE', choix_contrat: 'SALARIE', docs_a_completer: false, profession_requise: 'SAGE_FEMME' },
      proposer_rpc: { success: true, reactivation: false, choix_persiste: 'SALARIE', profession_requise: 'SAGE_FEMME' },
      invitation_directe: 'ok',
      repondre: { success: true, message: 'Proposition refusée' },
      urgence: { success: true, choix_contrat: 'SALARIE', profession_requise: 'SAGE_FEMME',
        message: "Acceptation enregistrée. En attente de validation par l'établissement." },
      scan: { numero_scan: 1, prochain_type_scan: 'FERMETURE', type_scan_effectue: 'OUVERTURE', validation_etab_requise: true },
      arrivee: { success: true, methode: 'GPS', distance_m: 0, perimetre_valide: true },
      pause_debut: { success: true },
      pause_fin: { success: true, total_pauses_min: 0, duree_cette_pause_min: 0 },
      depart: { success: true, methode: 'GPS', distance_m: 0, perimetre_valide: true },
      reclamation: 'EN_ATTENTE', parrainage: 'true',
      // Validation demandée avant la fin du planning : refus métier du déclencheur de planning, le même avant et après.
      cloture_etab: 'creneau_effectif_id,debut_creneau,fin_declaree,horodatage_arrondi,numero_scan,prochain_type_scan,validation_etab_requise',
      validation_etab: { refus: 'P0001' }, notation: 'true',
      lignes: { presences: 2, pauses: 1, scans: 2, notations: 1, reclamations: 1, parrainages: 1,
        candidatures: '11:04:EN_ATTENTE,12:03:PROPOSEE,13:04:EN_ATTENTE_VALIDATION_ETAB,14:03:EN_ATTENTE,15:04:REFUSEE' },
    });

    // 6. Retour arrière : exécuté tel quel, il rend l'état de départ (transaction annulée).
    const retour = await un(`BEGIN;
${readFileSync(join(RACINE, RETOUR), 'utf8')}
${ETAT}`);
    assert.deepEqual(retour.etat, etatDepart, 'le retour arrière ne rend pas l\'état de départ');
    assert.deepEqual((await executer(ETAT))[0].etat, etatApres, 'le retour arrière annulé a laissé une trace');

    assert.deepEqual((await executer(RESIDUS))[0], { comptes: 0, missions: 0, presences: 0, candidatures: 0 });
    console.log('Banc écritures directes : état de départ relu, préflight refusé quatre fois, migration et rejeu, créations directes refusées, chemins légitimes inchangés, retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
