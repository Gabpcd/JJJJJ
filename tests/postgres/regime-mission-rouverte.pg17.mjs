// Régime d'une mission rouverte (migration 20261212120000), sur une vraie base chargée avec supabase/schema/public.sql :
//   1. constat avant la migration, sur les corps LIVE : une mission « au choix » attribuée puis rouverte garde le régime
//      de l'ancien titulaire, par la RPC du soignant, par le déclencheur dec_penalite_annulation_tardive et par
//      trg_coherence_statut_soignant ; ses montants recalculés diffèrent de ceux d'une mission jumelle jamais attribuée ;
//      la validation d'une acceptation du pool urgence applique ce régime périmé au nouveau titulaire ;
//   2. la migration, puis la suite SQL tests/security/regime-mission-rouverte.test.sql telle que le staging l'exécute
//      (BEGIN … ROLLBACK) ;
//   3. le même constat après : régime NULL sur les trois chemins, montants égaux à ceux de la jumelle, validation du pool
//      urgence refusée comme sur une mission jamais attribuée ; puis aucun résidu.
// Schéma chargé : le dump épinglé d'avant la migration (tests/postgres/schema-avant-migration.mjs), jamais le dump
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

export const MIGRATION = 'supabase/migrations/20261212120000_regime_mission_rouverte.sql';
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
const ETAT = `jsonb_build_object('statut', statut::text, 'titulaire', soignant_assigne_id IS NOT NULL,
  'regime', type_contrat_applique::text, 'paiement', type_paiement_soignant,
  'montants', jsonb_build_object('brut', total_brut, 'net', net_a_payer, 'net_estime', net_estime, 'ifm', montant_ifm,
    'icp', montant_icp, 'commission_ht', montant_commission_ht))`;

/**
 * Une mission jumelle jamais attribuée (10) et quatre missions « au choix » attribuées puis rouvertes : 11 par
 * fn_annuler_mission_soignant, 13 par le déclencheur dec_penalite_annulation_tardive (contexte système), 14 par
 * trg_coherence_statut_soignant (titulaire retiré seul, contexte système), 18 par fn_annuler_mission_soignant puis
 * acceptation du pool urgence par le libéral et validation de l'établissement. Transaction annulée.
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
SELECT set_config('jolene.admin_seed_override_reason', '', true);
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures,
  taux_horaire_base, statut, type_contrat_recherche, est_urgente)
SELECT ('7e9b0000-0000-4000-8000-0000000000' || n)::uuid, '${ETAB}', 'Banc régime B ' || n, 'SAGE_FEMME',
  (jour || ' 09:00+02')::timestamptz, (jour || ' 17:00+02')::timestamptz, 8, 30, 'OUVERTE', 'TOUS', n = 18
FROM (VALUES (10, '2035-06-05'), (11, '2035-06-12'), (13, '2035-06-14'), (14, '2035-06-15'), (18, '2035-06-22')) AS t(n, jour);
SELECT public.fn_finaliser_attribution_mission(('7e9b0000-0000-4000-8000-0000000000' || n)::uuid, '${LIB}', 'LIBERAL')
  FROM unnest(ARRAY[11, 13, 14]) AS n;
SELECT public.fn_finaliser_attribution_mission('${id(18)}', '${SAL}', 'SALARIE');
CREATE TEMP TABLE banc_etats (cle text, etat jsonb);
GRANT ALL ON banc_etats TO authenticated;
INSERT INTO banc_etats SELECT 'attribuee_' || right(id::text, 2), ${ETAT} FROM public.missions WHERE id IN ('${id(11)}', '${id(18)}');
${sous(LIB)}
SELECT public.fn_annuler_mission_soignant('${id(11)}', 'Banc : annulation');
${sous(SAL)}
SELECT public.fn_annuler_mission_soignant('${id(18)}', 'Banc : urgence');
${sous(LIB)}
CREATE TEMP TABLE banc_candidature AS SELECT public.fn_accepter_mission_urgence('${id(18)}') AS r;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
UPDATE public.missions SET statut = 'ANNULEE_PAR_SOIGNANT', modifie_le = now() WHERE id = '${id(13)}';
UPDATE public.missions SET soignant_assigne_id = NULL, modifie_le = now() WHERE id = '${id(14)}';
INSERT INTO banc_etats SELECT 'rouverte_' || right(id::text, 2), ${ETAT} FROM public.missions WHERE id::text LIKE '7e9b0000-%';
GRANT SELECT ON banc_candidature TO authenticated;
${sous(ETAB)}
DO $valider$
BEGIN
  INSERT INTO banc_etats SELECT 'validation_urgence', jsonb_build_object('resultat',
    public.fn_etab_valider_acceptation_urgence((SELECT (r->>'candidature_id')::uuid FROM banc_candidature), 'VALIDER', NULL));
EXCEPTION WHEN OTHERS THEN
  INSERT INTO banc_etats SELECT 'validation_urgence', jsonb_build_object('erreur', SQLERRM);
END $valider$;
RESET ROLE;
INSERT INTO banc_etats SELECT 'apres_validation_18', ${ETAT} FROM public.missions WHERE id = '${id(18)}';
SELECT jsonb_object_agg(cle, etat) AS etats FROM banc_etats;`;

/** Fonction créée par la migration : absente du dump d'avant (empreinte null), présente ensuite. */
export const CREATIONS = [
  { schema: 'public', nom: 'dec_reinitialiser_regime_mission_rouverte', avant: null, apres: '74bc8c3f6a5a7202faee83e58baacaac' },
];

test('dump épinglé AVANT la migration ; dump courant AVANT ou APRÈS (sans base)', () => {
  const avant = racineAvant(DUMP_AVANT_REGIME_ROUVERTE);
  try {
    const dump = readFileSync(join(avant.racine, 'supabase/schema/public.sql'), 'utf8');
    assert.equal(etatDuDumpCourant(CREATIONS, dump).etat, 'AVANT');
    assert.doesNotMatch(dump, /regime_mission_rouverte/, 'déclencheur déjà présent dans le dump épinglé');
  } finally {
    avant.nettoyer();
  }
  const courant = etatDuDumpCourant(CREATIONS);
  assert.ok(['AVANT', 'APRES'].includes(courant.etat), `dump courant incohérent avec la migration : ${JSON.stringify(courant.fonctions)}`);
});

test('régime d\'une mission rouverte : constat sur le LIVE, corrigé par la migration', { timeout: 900_000 }, async () => {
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

    // 2. Migration, puis la suite du staging telle quelle.
    await executer(readFileSync(join(RACINE, MIGRATION), 'utf8'));
    await executer(readFileSync(join(RACINE, SUITE), 'utf8'));
    const [fonction] = await executer(`SELECT md5(prosrc) AS empreinte FROM pg_proc
      WHERE oid = 'public.dec_reinitialiser_regime_mission_rouverte()'::regprocedure`);
    assert.equal(fonction.empreinte, CREATIONS[0].apres, 'empreinte du corps installé');

    // 3. Le même constat après.
    const e2 = (await lire(CONSTAT)).etats;
    for (const n of ['11', '13', '14']) {
      assert.deepEqual([e2[`rouverte_${n}`].statut, e2[`rouverte_${n}`].titulaire, e2[`rouverte_${n}`].regime],
        ['OUVERTE', false, null], `mission ${n} rouverte : régime de l'ancien titulaire conservé`);
    }
    assert.deepEqual(e2.rouverte_11.montants, e2.rouverte_10.montants, 'montants de la mission rouverte ≠ jumelle jamais attribuée');
    assert.deepEqual(e2.rouverte_10, e1.rouverte_10, 'mission jamais attribuée modifiée par la migration');
    assert.equal(e2.validation_urgence.erreur, 'Le contrat appliqué doit être déterminé avant l\'affectation.',
      `validation du pool urgence : ${JSON.stringify(e2.validation_urgence)}`);
    assert.deepEqual([e2.apres_validation_18.statut, e2.apres_validation_18.titulaire, e2.apres_validation_18.regime],
      ['OUVERTE', false, null]);

    const [residus] = await executer(`SELECT
      (SELECT count(*)::int FROM auth.users WHERE id::text LIKE '7e9_0000-%') AS comptes,
      (SELECT count(*)::int FROM public.missions WHERE id::text LIKE '7e9_0000-%') AS missions,
      (SELECT count(*)::int FROM public.contrats_mission WHERE mission_id::text LIKE '7e9_0000-%') AS contrats,
      (SELECT count(*)::int FROM public.candidatures WHERE mission_id::text LIKE '7e9_0000-%') AS candidatures;`);
    assert.deepEqual(residus, { comptes: 0, missions: 0, contrats: 0, candidatures: 0 });
    console.log('Banc régime mission rouverte : régime périmé reproduit avant migration, suite SQL complète après, '
      + 'régime NULL sur les trois chemins, montants de la jumelle, pool urgence refusé comme sur une mission neuve, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
