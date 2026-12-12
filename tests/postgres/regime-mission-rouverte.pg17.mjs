// Réouverture et réattribution d'une mission (migrations du 12/12/2026 : 20261212120000 régime, 20261212121000 statuts
// de rupture des contrats, 20261212122000 validation du pool d'urgence), sur une vraie base chargée avec
// supabase/schema/public.sql :
//   1. constat avant les migrations, sur les corps LIVE :
//      * une mission « au choix » attribuée puis rouverte garde le régime de l'ancien titulaire (RPC du soignant,
//        dec_penalite_annulation_tardive, trg_coherence_statut_soignant) ; ses montants diffèrent de ceux d'une
//        mission jumelle jamais attribuée ;
//      * la validation d'une acceptation du pool d'urgence sur cette mission applique au libéral validé le régime
//        salarié de l'ancien titulaire ; sur une mission jamais attribuée, elle échoue (régime jamais posé) ;
//      * l'annulation par le soignant d'une candidature acceptée dont le contrat attend les signatures échoue
//        (RUPTURE_SOIGNANT refusé par contrats_mission_statut_check) ;
//      * sur une mission à deux contrats (24), l'annulation par le nouveau titulaire vise le contrat de l'ancien et
//        enfile une DPAE_ANNULATION pour lui (migration 20261212123000 : contrat du soignant qui annule) ;
//   2. les trois migrations, puis la suite SQL tests/security/regime-mission-rouverte.test.sql telle que le staging
//      l'exécute (BEGIN … ROLLBACK) ;
//   3. le même constat après : régime NULL sur les trois chemins, montants égaux à ceux de la jumelle, validations du
//      pool d'urgence acceptées avec le régime du NOUVEAU titulaire, candidature annulée avec contrat RUPTURE_SOIGNANT ;
//      puis aucun résidu.
// Schéma chargé : le dump épinglé d'avant les migrations (tests/postgres/schema-avant-migration.mjs), jamais le dump
// courant ; un test sans base vérifie que le dump courant est AVANT ou APRÈS, rien d'autre.
// Moteurs : PostgreSQL 17 éphémère de la CI (job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée
// regime_mission_rouverte_banc) ou PGlite local (`JOLENE_PGLITE_MODULES=<dossier node_modules contenant
// @electric-sql/pglite>`). Aucun réseau, aucune donnée hors du dépôt. La preuve sur le schéma réel reste la suite sur
// le staging.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { charger, moteurPglite, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_REGIME_ROUVERTE, etatDuDumpCourant, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATIONS = [
  'supabase/migrations/20261212120000_regime_mission_rouverte.sql',
  'supabase/migrations/20261212121000_contrats_mission_statuts_rupture.sql',
  'supabase/migrations/20261212122000_pool_urgence_validation_attribution.sql',
  'supabase/migrations/20261212123000_annulation_candidature_contrat_du_soignant.sql',
];
export const SUITE = 'tests/security/regime-mission-rouverte.test.sql';
export const BASE_CI = 'regime_mission_rouverte_banc';

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

const id = n => `7e9b0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ETAB = id(1), SAL = id(3), LIB = id(4);
const sous = compte => `SELECT set_config('request.jwt.claim.sub', '${compte}', true),
  set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"${compte}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;`;
const SERVICE = `RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);`;
const ETAT = `jsonb_build_object('statut', statut::text, 'titulaire', soignant_assigne_id IS NOT NULL,
  'regime', type_contrat_applique::text, 'paiement', type_paiement_soignant,
  'montants', jsonb_build_object('brut', total_brut, 'net', net_a_payer, 'net_estime', net_estime, 'ifm', montant_ifm,
    'icp', montant_icp, 'commission_ht', montant_commission_ht))`;
/** Appel capturé : résultat jsonb ou message d'erreur, rangé sous `cle` (le bloc ne laisse aucun état partiel). */
const capture = (cle, appel) => `DO $capture$
BEGIN
  INSERT INTO banc_etats SELECT '${cle}', jsonb_build_object('resultat', ${appel});
EXCEPTION WHEN OTHERS THEN
  INSERT INTO banc_etats SELECT '${cle}', jsonb_build_object('erreur', SQLERRM, 'code', SQLSTATE);
END $capture$;`;

/**
 * Une mission jumelle jamais attribuée (10) et des missions « au choix » attribuées puis rouvertes : 11 par
 * fn_annuler_mission_soignant, 13 par le déclencheur dec_penalite_annulation_tardive (contexte système), 14 par
 * trg_coherence_statut_soignant (titulaire retiré seul, contexte système), 18 par fn_annuler_mission_soignant puis
 * acceptation du pool d'urgence par le libéral et validation de l'établissement ; 12 attribuée au salarié avec
 * candidature acceptée, annulée par lui ; 20 urgente jamais attribuée, acceptée par le libéral et validée.
 * Transaction annulée.
 */
export const CONSTAT = `
BEGIN;
SET LOCAL row_security = on;
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('jolene.admin_seed_override_reason', 'Banc régime mission rouverte : fixtures annulées', true);
INSERT INTO public.regles_exercice_profession (profession, types_exercice_autorises)
SELECT 'SAGE_FEMME', ARRAY['SALARIE','LIBERAL']
 WHERE NOT EXISTS (SELECT 1 FROM public.regles_exercice_profession WHERE profession = 'SAGE_FEMME');
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at) VALUES
 ('${ETAB}','00000000-0000-0000-0000-000000000000','banc-rrb-etab@example.invalid','authenticated','authenticated','{"role":"ADMIN_ETABLISSEMENT","is_test_playwright":true}',now()),
 ('${SAL}','00000000-0000-0000-0000-000000000000','banc-rrb-sal@example.invalid','authenticated','authenticated','{"role":"SOIGNANT","is_test_playwright":true}',now()),
 ('${LIB}','00000000-0000-0000-0000-000000000000','banc-rrb-lib@example.invalid','authenticated','authenticated','{"role":"SOIGNANT","is_test_playwright":true}',now());
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test)
VALUES ('${ETAB}','Banc régime rouverte B','99293120000201','CLINIQUE_PRIVEE','1 rue du Banc','Paris','75001','banc-rrb-etab@example.invalid',true);
UPDATE public.etablissements SET mode_paiement_commission = 'SEPA_DEBIT', stripe_sepa_payment_method_id = 'pm_banc_rrb',
  stripe_customer_id = 'cus_banc_rrb' WHERE id = '${ETAB}';
INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test) VALUES
 ('${SAL}','banc-rrb-sal@example.invalid','RRBanc','Sal','SAGE_FEMME','SALARIE',true),
 ('${LIB}','banc-rrb-lib@example.invalid','RRBanc','Lib','SAGE_FEMME','LIBERAL',true);
UPDATE public.soignants SET rpps_verifie = true WHERE id IN ('${SAL}', '${LIB}');
UPDATE public.soignants SET statut_liberal = 'ACTIF', siret_liberal = '99293120000299', siret_liberal_verifie = true,
  siret_liberal_verifie_le = now(), siret_liberal_coherence_identite = true, mandat_facturation_signe = true WHERE id = '${LIB}';
DO $docs$
DECLARE t text; s uuid;
BEGIN
  FOREACH s IN ARRAY ARRAY['${SAL}', '${LIB}']::uuid[] LOOP
    FOR t IN SELECT unnest(enum_range(NULL::public.type_document))::text LOOP
      BEGIN
        INSERT INTO public.documents_soignants (soignant_id, type_document, libelle, s3_cle, nom_fichier, type_mime,
          statut_verification, verifie_le, valide_depuis, valide_jusqua)
        VALUES (s, t::public.type_document, 'banc', 'banc-rrb/' || s || '/' || t || '.pdf', t || '.pdf', 'application/pdf',
          'VERIFIE', now(), current_date - 30, current_date + 3650);
      EXCEPTION WHEN OTHERS THEN NULL;
      END;
    END LOOP;
  END LOOP;
END $docs$;
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures,
  taux_horaire_base, statut, type_contrat_recherche, est_urgente)
SELECT ('7e9b0000-0000-4000-8000-0000000000' || n)::uuid, '${ETAB}', 'Banc régime B ' || n, 'SAGE_FEMME',
  (jour || ' 09:00+02')::timestamptz, (jour || ' 17:00+02')::timestamptz, 8, 30, 'OUVERTE', 'TOUS', n IN (18, 20)
FROM (VALUES (10, '2035-06-05'), (11, '2035-06-12'), (12, '2035-06-13'), (13, '2035-06-14'), (14, '2035-06-15'),
             (18, '2035-06-22'), (20, '2035-06-27'), (24, '2035-07-05')) AS t(n, jour);
SELECT public.fn_finaliser_attribution_mission(('7e9b0000-0000-4000-8000-0000000000' || n)::uuid, '${LIB}', 'LIBERAL')
  FROM unnest(ARRAY[11, 13, 14]) AS n;
SELECT public.fn_finaliser_attribution_mission('${id(18)}', '${SAL}', 'SALARIE');
SELECT public.fn_finaliser_attribution_mission('${id(12)}', '${SAL}', 'SALARIE');
SELECT public.fn_finaliser_attribution_mission('${id(24)}', '${SAL}', 'SALARIE');
UPDATE public.contrats_mission SET statut = 'SIGNE_COMPLET', signature_soignant = true, signature_soignant_le = now(),
  signature_etablissement = true, signature_etablissement_le = now(), modifie_le = now() WHERE mission_id = '${id(24)}';
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, acceptee_a, type_contrat_choisi)
VALUES ('${id(112)}', '${id(12)}', '${SAL}', 'ACCEPTEE', now() - interval '2 days', 'SALARIE');
SELECT set_config('jolene.admin_seed_override_reason', '', true);
CREATE TEMP TABLE banc_etats (cle text, etat jsonb);
GRANT ALL ON banc_etats TO authenticated;
INSERT INTO banc_etats SELECT 'attribuee_' || right(id::text, 2), ${ETAT} FROM public.missions WHERE id IN ('${id(11)}', '${id(18)}');
${sous(LIB)}
SELECT public.fn_annuler_mission_soignant('${id(11)}', 'Banc : annulation');
${sous(SAL)}
SELECT public.fn_annuler_mission_soignant('${id(18)}', 'Banc : urgence');
SELECT public.fn_annuler_mission_soignant('${id(24)}', 'Banc : deux contrats');
${capture('annulation_candidature_12', `public.fn_annuler_candidature_soignant('${id(112)}', 'AUTRE', 'Banc : candidature retirée', NULL)`)}
${sous(LIB)}
CREATE TEMP TABLE banc_candidature AS
  SELECT n, public.fn_accepter_mission_urgence(('7e9b0000-0000-4000-8000-0000000000' || n)::uuid) AS r
    FROM unnest(ARRAY[18, 20]) AS n;
${SERVICE}
UPDATE public.missions SET statut = 'ANNULEE_PAR_SOIGNANT', modifie_le = now() WHERE id = '${id(13)}';
UPDATE public.missions SET soignant_assigne_id = NULL, modifie_le = now() WHERE id = '${id(14)}';
INSERT INTO banc_etats SELECT 'rouverte_' || right(id::text, 2), ${ETAT} FROM public.missions WHERE id::text LIKE '7e9b0000-%';
INSERT INTO banc_etats SELECT 'contrat_12', jsonb_build_object('statut', statut) FROM public.contrats_mission WHERE mission_id = '${id(12)}';
INSERT INTO banc_etats SELECT 'candidature_12', jsonb_build_object('statut', statut) FROM public.candidatures WHERE id = '${id(112)}';
-- Deux contrats sur la mission 24 : ancien titulaire salarié (contrat signé), nouveau titulaire libéral qui annule.
SELECT public.fn_finaliser_attribution_mission('${id(24)}', '${LIB}', 'LIBERAL');
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, acceptee_a, type_contrat_choisi)
VALUES ('${id(124)}', '${id(24)}', '${LIB}', 'ACCEPTEE', now() - interval '2 days', 'LIBERAL');
CREATE TEMP TABLE banc_contrat_ancien AS
  SELECT id, statut, modifie_le FROM public.contrats_mission WHERE mission_id = '${id(24)}' AND soignant_id = '${SAL}';
${sous(LIB)}
${capture('annulation_candidature_24', `public.fn_annuler_candidature_soignant('${id(124)}', 'AUTRE', 'Banc : deux contrats', NULL)`)}
${SERVICE}
INSERT INTO banc_etats SELECT 'deux_contrats_24', jsonb_build_object(
  'contrats', (SELECT count(*) FROM public.contrats_mission WHERE mission_id = '${id(24)}'),
  'ancien_statut_avant', (SELECT statut FROM banc_contrat_ancien),
  'ancien_modifie', (SELECT c.modifie_le IS DISTINCT FROM a.modifie_le OR c.statut IS DISTINCT FROM a.statut
                       FROM banc_contrat_ancien a JOIN public.contrats_mission c ON c.id = a.id),
  'nouveau_statut', (SELECT statut FROM public.contrats_mission WHERE mission_id = '${id(24)}' AND soignant_id = '${LIB}'),
  'dpae_sur_ancien', (SELECT count(*) FROM public.externalisation_actions a, banc_contrat_ancien c
                       WHERE a.type_action = 'DPAE_ANNULATION' AND a.source_id = '${id(124)}'
                         AND (a.payload->>'contrat_id')::uuid = c.id),
  'dpae', (SELECT count(*) FROM public.externalisation_actions
            WHERE type_action = 'DPAE_ANNULATION' AND source_id = '${id(124)}'));
GRANT SELECT ON banc_candidature TO authenticated;
${sous(ETAB)}
${capture('validation_urgence', `public.fn_etab_valider_acceptation_urgence((SELECT (r->>'candidature_id')::uuid FROM banc_candidature WHERE n = 18), 'VALIDER', NULL)`)}
${capture('validation_urgence_neuve', `public.fn_etab_valider_acceptation_urgence((SELECT (r->>'candidature_id')::uuid FROM banc_candidature WHERE n = 20), 'VALIDER', NULL)`)}
${SERVICE}
INSERT INTO banc_etats SELECT 'apres_validation_' || right(id::text, 2), ${ETAT} FROM public.missions WHERE id IN ('${id(18)}', '${id(20)}');
SELECT jsonb_object_agg(cle, etat) AS etats FROM banc_etats;`;

/**
 * Fonctions créées ou redéfinies par les migrations : empreinte du corps (md5 de prosrc) dans le dump d'avant (null :
 * absente) et après.
 */
export const CREATIONS = [
  { schema: 'public', nom: 'dec_reinitialiser_regime_mission_rouverte', avant: null, apres: '74bc8c3f6a5a7202faee83e58baacaac' },
  { schema: 'public', nom: 'dec_contrat_rupture_terminale', avant: null, apres: '7a313d30a85ae2d185c163d4b949a71b' },
  { schema: 'public', nom: 'fn_etab_valider_acceptation_urgence', avant: 'e6612d5b3bb4f8e838d2fe7b6d5926e9', apres: '09110a0bc8eb8c8ed39b93d359049a83' },
  { schema: 'public', nom: 'fn_annuler_candidature_soignant', avant: 'de94f91ff48fb57c98bd5e4963560452', apres: 'dfbeda88b24c726d8cb66c980b1bbda5' },
];

test('dump épinglé AVANT les migrations ; dump courant AVANT ou APRÈS (sans base)', () => {
  const avant = racineAvant(DUMP_AVANT_REGIME_ROUVERTE);
  try {
    const dump = readFileSync(join(avant.racine, 'supabase/schema/public.sql'), 'utf8');
    assert.equal(etatDuDumpCourant(CREATIONS, dump).etat, 'AVANT');
    assert.doesNotMatch(dump, /regime_mission_rouverte|RUPTURE_SOIGNANT'::text/, 'migration déjà présente dans le dump épinglé');
  } finally {
    avant.nettoyer();
  }
  const courant = etatDuDumpCourant(CREATIONS);
  assert.ok(['AVANT', 'APRES'].includes(courant.etat), `dump courant incohérent avec les migrations : ${JSON.stringify(courant.fonctions)}`);
});

test('réouverture et réattribution d\'une mission : constat sur le LIVE, corrigé par les migrations', { timeout: 900_000 }, async () => {
  const m = await moteur();
  const executer = m.executer;
  const avant = racineAvant(DUMP_AVANT_REGIME_ROUVERTE);
  const lire = async sql => {
    try {
      return (await executer(sql)).at(-1);
    } finally {
      await executer('ROLLBACK;').catch(() => {});
    }
  };
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);

    // 1. Constat sur les corps LIVE.
    const e1 = (await lire(CONSTAT)).etats;
    assert.equal(e1.attribuee_11.regime, 'LIBERAL');
    assert.equal(e1.attribuee_18.regime, 'SALARIE');
    for (const n of ['11', '13', '14']) {
      assert.deepEqual([e1[`rouverte_${n}`].statut, e1[`rouverte_${n}`].titulaire, e1[`rouverte_${n}`].regime],
        ['OUVERTE', false, 'LIBERAL'], `constat non reproduit : mission ${n} rouverte sans garder le régime`);
    }
    assert.equal(e1.rouverte_10.regime, null);
    assert.notDeepEqual(e1.rouverte_11.montants, e1.rouverte_10.montants,
      'constat non reproduit : montants de la mission rouverte déjà égaux à ceux de la jumelle');
    assert.equal(e1.validation_urgence.resultat?.success, true, `constat non reproduit : ${JSON.stringify(e1.validation_urgence)}`);
    assert.deepEqual([e1.apres_validation_18.titulaire, e1.apres_validation_18.regime, e1.apres_validation_18.paiement],
      [true, 'SALARIE', 'BULLETIN_PAIE'], 'constat non reproduit : le libéral validé hérite du régime salarié de l\'ancien titulaire');
    assert.equal(e1.validation_urgence_neuve.erreur, 'Le contrat appliqué doit être déterminé avant l\'affectation.',
      `constat non reproduit (pool d'urgence, mission jamais attribuée) : ${JSON.stringify(e1.validation_urgence_neuve)}`);
    assert.deepEqual([e1.apres_validation_20.statut, e1.apres_validation_20.titulaire], ['OUVERTE', false]);
    assert.equal(e1.annulation_candidature_12.code, '23514',
      `constat non reproduit (RUPTURE_SOIGNANT refusé) : ${JSON.stringify(e1.annulation_candidature_12)}`);
    assert.match(e1.annulation_candidature_12.erreur, /contrats_mission_statut_check/);
    assert.equal(e1.candidature_12.statut, 'ACCEPTEE', 'annulation refusée : candidature inchangée');
    // Deux contrats : le corps LIVE (LIMIT 1 sans filtre) vise le contrat de l'ancien titulaire, le premier dans l'ordre
    // physique (inséré et modifié avant celui du nouveau, jamais touché ensuite), et y évalue la DPAE_ANNULATION : une
    // DPAE_ANNULATION part pour le contrat salarié signé de l'ancien titulaire. Son statut, recalculé par
    // dec_proteger_signature_contrat, reste SIGNE_COMPLET (même horodatage de transaction : ancien_modifie faux) ; le
    // contrat du nouveau titulaire n'est jamais rompu, seulement ANNULE par fn_trg_annuler_contrat_orphelin.
    assert.equal(e1.annulation_candidature_24.resultat?.success, true, JSON.stringify(e1.annulation_candidature_24));
    assert.deepEqual(e1.deux_contrats_24, { contrats: 2, ancien_statut_avant: 'SIGNE_COMPLET', ancien_modifie: false,
      nouveau_statut: 'ANNULE', dpae_sur_ancien: 1, dpae: 1 },
    'constat non reproduit : contrat de l\'ancien titulaire visé par l\'annulation du nouveau');

    // 2. Migrations, puis la suite du staging telle quelle.
    for (const migration of MIGRATIONS) await executer(readFileSync(join(RACINE, migration), 'utf8'));
    await executer(readFileSync(join(RACINE, SUITE), 'utf8'));
    for (const { nom, apres } of CREATIONS) {
      const [fonction] = await executer(`SELECT md5(prosrc) AS empreinte FROM pg_proc
        WHERE oid = (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                      WHERE n.nspname = 'public' AND p.proname = '${nom}')`);
      assert.equal(fonction.empreinte, apres, `empreinte du corps installé : ${nom}`);
    }

    // 3. Le même constat après.
    const e2 = (await lire(CONSTAT)).etats;
    for (const n of ['11', '13', '14']) {
      assert.deepEqual([e2[`rouverte_${n}`].statut, e2[`rouverte_${n}`].titulaire, e2[`rouverte_${n}`].regime],
        ['OUVERTE', false, null], `mission ${n} rouverte : régime de l'ancien titulaire conservé`);
    }
    assert.deepEqual(e2.rouverte_11.montants, e2.rouverte_10.montants, 'montants de la mission rouverte ≠ jumelle jamais attribuée');
    assert.deepEqual(e2.rouverte_10, e1.rouverte_10, 'mission jamais attribuée modifiée par les migrations');
    for (const [cle, n] of [['validation_urgence', '18'], ['validation_urgence_neuve', '20']]) {
      assert.equal(e2[cle].resultat?.success, true, `${cle} : ${JSON.stringify(e2[cle])}`);
      assert.deepEqual([e2[`apres_validation_${n}`].statut, e2[`apres_validation_${n}`].titulaire,
        e2[`apres_validation_${n}`].regime, e2[`apres_validation_${n}`].paiement],
      ['ASSIGNEE', true, 'LIBERAL', 'NOTE_HONORAIRES'], `mission ${n} : régime du nouveau titulaire attendu`);
    }
    assert.equal(e2.annulation_candidature_12.resultat?.success, true, JSON.stringify(e2.annulation_candidature_12));
    assert.equal(e2.candidature_12.statut, 'ANNULEE');
    assert.equal(e2.contrat_12.statut, 'RUPTURE_SOIGNANT');
    assert.deepEqual([e2.rouverte_12.statut, e2.rouverte_12.titulaire, e2.rouverte_12.regime], ['OUVERTE', false, null]);
    assert.equal(e2.annulation_candidature_24.resultat?.success, true, JSON.stringify(e2.annulation_candidature_24));
    assert.deepEqual(e2.deux_contrats_24, { contrats: 2, ancien_statut_avant: 'SIGNE_COMPLET', ancien_modifie: false,
      nouveau_statut: 'RUPTURE_SOIGNANT', dpae_sur_ancien: 0, dpae: 0 }, 'deux contrats : seul celui du soignant qui annule');

    const [residus] = await executer(`SELECT
      (SELECT count(*)::int FROM auth.users WHERE id::text LIKE '7e9_0000-%') AS comptes,
      (SELECT count(*)::int FROM public.missions WHERE id::text LIKE '7e9_0000-%') AS missions,
      (SELECT count(*)::int FROM public.contrats_mission WHERE mission_id::text LIKE '7e9_0000-%') AS contrats,
      (SELECT count(*)::int FROM public.candidatures WHERE mission_id::text LIKE '7e9_0000-%') AS candidatures,
      (SELECT count(*)::int FROM public.externalisation_actions WHERE source_id::text LIKE '7e9_0000-%') AS actions;`);
    assert.deepEqual(residus, { comptes: 0, missions: 0, contrats: 0, candidatures: 0, actions: 0 });
    console.log('Banc réouverture : régime périmé, pool d\'urgence et rupture refusée reproduits avant migrations ; suite SQL '
      + 'complète après ; régime NULL sur les trois chemins, montants de la jumelle, pool d\'urgence au régime du nouveau '
      + 'titulaire, rupture enregistrée, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
