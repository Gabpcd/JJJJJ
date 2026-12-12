// Contrat signé des deux côtés : annulation et rupture enregistrées, pointage sur le contrat du titulaire (migrations
// du 12/12/2026 : 20261212130000, 20261212130500 et 20261212131000), sur une vraie base chargée avec le dump épinglé d'avant la PR
// #1236 (tests/postgres/schema-avant-migration.mjs, DUMP_AVANT_REGIME_ROUVERTE) :
//   1. les quatre migrations de la PR #1236 (prérequis) ;
//   2. constat sur les corps LIVE de ce lot, avec les fixtures de tests/security/rupture-contrat-signe.test.sql :
//      * RUPTURE_ETAB (fn_annuler_mission_etab), RUPTURE_SOIGNANT (fn_annuler_candidature_soignant), ANNULE
//        (fn_annuler_mission_soignant, contexte système) redeviennent SIGNE_COMPLET sur un contrat signé ;
//      * réattribution au même soignant : le contrat signé rompu est réutilisé (un seul contrat) ;
//      * nouveau titulaire sans contrat signé, ancien contrat SIGNE_COMPLET : fn_pointer_arrivee et
//        fn_scanner_code_pointage ne rendent pas leur refus « Le contrat doit être signé avant le pointage. »
//        (le déclencheur de conformité de presences finit par refuser, avec un autre message) ;
//      * non-régressions : titulaire au contrat signé pointé, écritures client sans effet ;
//   3. les trois migrations, puis la suite SQL du lot et celle de la PR #1236 telles que le staging les exécute
//      (BEGIN … ROLLBACK) ; le recalage de signature-canvas-controles.test.sql est vérifié sur le corps installé (la
//      suite elle-même exige des données de référence absentes du dump) ;
//   4. le même constat après : statuts terminaux tenus, rappel DPAE_ANNULATION verrouillé (CANCELLED), nouveau contrat à la
//      réattribution, refus exacts du pointage ;
//      puis aucun résidu.
// Moteurs : PostgreSQL 17 éphémère de la CI (base dédiée rupture_contrat_signe_banc) ou PGlite local
// (`JOLENE_PGLITE_MODULES=<dossier node_modules contenant @electric-sql/pglite>`). Aucun réseau, aucune donnée hors du
// dépôt. La preuve sur le schéma réel reste la suite sur le staging.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { charger, moteurPglite, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_REGIME_ROUVERTE, etatDuDumpCourant, racineAvant } from './schema-avant-migration.mjs';
// Migrations de la PR #1236 (même liste que tests/postgres/regime-mission-rouverte.pg17.mjs, sans l'importer : un
// import y enregistrerait ses tests).
export const PREREQUIS = [
  'supabase/migrations/20261212120000_regime_mission_rouverte.sql',
  'supabase/migrations/20261212121000_contrats_mission_statuts_rupture.sql',
  'supabase/migrations/20261212122000_pool_urgence_validation_attribution.sql',
  'supabase/migrations/20261212123000_annulation_candidature_contrat_du_soignant.sql',
];
export const MIGRATIONS = [
  'supabase/migrations/20261212130000_pointage_contrat_du_titulaire.sql',
  'supabase/migrations/20261212130500_verrou_rappel_dpae_annulation.sql',
  'supabase/migrations/20261212131000_rupture_contrat_signe_enregistree.sql',
  'supabase/migrations/20261212131500_mes_dpae_contrat_signe_rompu.sql',
];
export const SUITE = 'tests/security/rupture-contrat-signe.test.sql';
export const SUITE_1236 = 'tests/security/regime-mission-rouverte.test.sql';
export const SUITE_CANVAS = 'tests/security/signature-canvas-controles.test.sql';
export const BASE_CI = 'rupture_contrat_signe_banc';

/** Corps des fonctions redéfinies : md5 de prosrc dans le dump épinglé (ou après #1236) et après ce lot. */
export const CREATIONS = [
  { schema: 'public', nom: 'fn_pointer_arrivee', avant: '1b7f48c277e8ec53a353fb13702f6f90', apres: '0c9abee2f3913b5bbd4b6035af786852' },
  { schema: 'public', nom: 'fn_scanner_code_pointage', avant: '4568c8a01be5be24587cffa9bdd9c1c3', apres: 'e7d16e35daa54ba46de82598558067f8' },
  { schema: 'public', nom: 'dec_proteger_signature_contrat', avant: '74fc529a241273583515084a5e27a1d5', apres: '0a9ca587f70235487c98088b19365708' },
  { schema: 'public', nom: 'fn_mes_dpae', avant: 'd039081ef6328df33c983199b984f240', apres: '22bb7f5e8d3c8ca2f9c7047127c274de' },
];
const ANNULATION_1236 = 'fe9d0ee952b031e342fe7886cfe71115';
const ANNULATION_APRES = '25b2d27564d0079592e1e3809638ed9f';

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

/** Fixtures de la suite (en-tête de session, fonctions pg_temp et section « Fixtures »), sans catalogue ni contrôles. */
function fixtures() {
  const suite = readFileSync(join(RACINE, SUITE), 'utf8');
  const entete = suite.slice(suite.indexOf('BEGIN;'), suite.indexOf('-- ── A. Catalogue'));
  const donnees = suite.slice(suite.indexOf('-- ── Fixtures'), suite.indexOf('-- ── C. Écritures directes'));
  assert.ok(entete.length > 200 && donnees.length > 2000, 'sections de la suite introuvables');
  return entete + donnees;
}

const sous = n => `SELECT pg_temp.rc_sous(${n === null ? "''" : `pg_temp.rc_id(${n})::text`});`;
/** Appel capturé : résultat jsonb, ou exception (message et SQLSTATE), rangé sous `cle`. */
const capture = (cle, appel) => `DO $capture$
BEGIN
  INSERT INTO rc_etats SELECT '${cle}', ${appel};
EXCEPTION WHEN OTHERS THEN
  INSERT INTO rc_etats SELECT '${cle}', jsonb_build_object('exception', SQLERRM, 'code', SQLSTATE);
END $capture$;`;
/** UPDATE direct d'un client sur le contrat de la mission 35 : nombre de lignes atteintes, ou exception. */
const ecritureClient = (cle, nouveau) => `DO $client$
DECLARE v_lignes int;
BEGIN
  UPDATE public.contrats_mission SET statut = '${nouveau}' WHERE id = pg_temp.rc_contrat(35, 3);
  GET DIAGNOSTICS v_lignes = ROW_COUNT;
  INSERT INTO rc_etats SELECT '${cle}', to_jsonb(v_lignes);
EXCEPTION WHEN OTHERS THEN
  INSERT INTO rc_etats SELECT '${cle}', jsonb_build_object('exception', SQLERRM, 'code', SQLSTATE);
END $client$;`;
const statut = (m, s) => `to_jsonb((SELECT statut FROM public.contrats_mission WHERE id = pg_temp.rc_contrat(${m}, ${s})))`;
const dpaeStatut = source => `to_jsonb((SELECT string_agg(statut, ',') FROM public.externalisation_actions
  WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rc_id(${source})))`;
const dpae = source => `to_jsonb((SELECT count(*) FROM public.externalisation_actions
  WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rc_id(${source})))`;

export const CONSTAT = () => `${fixtures()}
CREATE TEMP TABLE rc_etats (cle text, etat jsonb);
CREATE TEMP TABLE rc_codes AS SELECT id, code_arrivee, code_pointage_actif FROM public.missions WHERE id::text LIKE '7e9c0000-%';
GRANT ALL ON rc_etats, rc_codes TO authenticated;
SET LOCAL ROLE authenticated;
${sous(3)}
${ecritureClient('client_soignant', 'RUPTURE_SOIGNANT')}
${sous(1)}
${ecritureClient('client_etab', 'ANNULE')}
${capture('annulation_etab', `public.fn_annuler_mission_etab(pg_temp.rc_id(30), 'BESOIN_DISPARU', 'Banc : besoin disparu au planning')`)}
${sous(3)}
${capture('annulation_candidature', `public.fn_annuler_candidature_soignant(pg_temp.rc_id(131), 'AUTRE', 'Banc : candidature retirée', NULL)`)}
${capture('annulation_mission_soignant', `public.fn_annuler_mission_soignant(pg_temp.rc_id(32), 'Banc : annulation')`)}
${capture('mes_dpae', `(SELECT jsonb_agg(jsonb_build_object('m', right(x->>'mission_id', 2), 's', x->>'statut_contrat',
    'n', x->>'dpae_numero') ORDER BY x->>'mission_id')
   FROM jsonb_array_elements(public.fn_mes_dpae()->'dpae') x
  WHERE x->>'mission_id' IN (pg_temp.rc_id(30)::text, pg_temp.rc_id(31)::text, pg_temp.rc_id(32)::text))`)}
${sous(5)}
${capture('pointer_nouveau', `public.fn_pointer_arrivee(pg_temp.rc_id(34), NULL, NULL, NULL, NULL, NULL,
  (SELECT code_arrivee FROM rc_codes WHERE id = pg_temp.rc_id(34)))`)}
${capture('scanner_nouveau', `public.fn_scanner_code_pointage((SELECT code_pointage_actif FROM rc_codes WHERE id = pg_temp.rc_id(34)), NULL)`)}
${sous(3)}
${capture('pointer_titulaire', `public.fn_pointer_arrivee(pg_temp.rc_id(35), NULL, NULL, NULL, NULL, NULL,
  (SELECT code_arrivee FROM rc_codes WHERE id = pg_temp.rc_id(35)))`)}
${sous(6)}
${capture('scanner_titulaire', `public.fn_scanner_code_pointage((SELECT code_pointage_actif FROM rc_codes WHERE id = pg_temp.rc_id(36)), NULL)`)}
${sous(null)}
RESET ROLE;
-- Contexte système : auth.uid() NULL, rôle de maintenance.
${capture('pointer_systeme', `public.fn_pointer_arrivee(pg_temp.rc_id(34), NULL, NULL, NULL, NULL, NULL,
  (SELECT code_arrivee FROM rc_codes WHERE id = pg_temp.rc_id(34)))`)}
${capture('scanner_systeme', `public.fn_scanner_code_pointage((SELECT code_pointage_actif FROM rc_codes WHERE id = pg_temp.rc_id(34)), NULL)`)}
UPDATE public.contrats_mission SET modifie_le = now() WHERE mission_id IN (pg_temp.rc_id(30), pg_temp.rc_id(31), pg_temp.rc_id(32));
UPDATE public.missions SET modifie_le = now() WHERE id = pg_temp.rc_id(30);
UPDATE public.contrats_mission SET statut = 'ANNULE', modifie_le = now() WHERE id = pg_temp.rc_contrat(33, 3);
UPDATE public.contrats_mission SET modifie_le = now() WHERE id = pg_temp.rc_contrat(33, 3);
INSERT INTO rc_etats VALUES
  ('contrat_35', ${statut(35, 3)}), ('contrat_30', ${statut(30, 3)}), ('contrat_31', ${statut(31, 3)}),
  ('contrat_32', ${statut(32, 3)}), ('contrat_33', ${statut(33, 3)}), ('dpae_30', ${dpae(30)}), ('dpae_131', ${dpae(131)}),
  ('dpae_statut_30', ${dpaeStatut(30)}), ('dpae_statut_131', ${dpaeStatut(131)}),
  ('ecritures_34', to_jsonb((SELECT count(*) FROM public.presences WHERE mission_id = pg_temp.rc_id(34))
                          + (SELECT count(*) FROM public.scans_pointage WHERE mission_id = pg_temp.rc_id(34))));
${capture('reattribution_31', `public.fn_finaliser_attribution_mission(pg_temp.rc_id(31), pg_temp.rc_id(3), 'SALARIE')`)}
INSERT INTO rc_etats VALUES ('contrats_31', to_jsonb((SELECT count(*) FROM public.contrats_mission WHERE mission_id = pg_temp.rc_id(31))));
SELECT jsonb_object_agg(cle, etat) AS etats FROM rc_etats;`;

const REFUS_POINTER = { error: 'Le contrat doit être signé avant le pointage.' };
const REFUS_SCANNER = { exception: 'Le contrat doit être signé avant le pointage.', code: '23514' };

test('dump épinglé AVANT les migrations ; dump courant AVANT ou APRÈS (sans base)', () => {
  const avant = racineAvant(DUMP_AVANT_REGIME_ROUVERTE);
  try {
    const dump = readFileSync(join(avant.racine, 'supabase/schema/public.sql'), 'utf8');
    assert.equal(etatDuDumpCourant(CREATIONS, dump).etat, 'AVANT');
  } finally {
    avant.nettoyer();
  }
  const courant = etatDuDumpCourant(CREATIONS);
  assert.ok(['AVANT', 'APRES'].includes(courant.etat), `dump courant incohérent avec les migrations : ${JSON.stringify(courant.fonctions)}`);
});

test('contrat signé : rupture refusée en silence et pointage sur le contrat d\'un autre reproduits, corrigés par les migrations', { timeout: 900_000 }, async () => {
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
  const empreinte = async nom => (await executer(`SELECT md5(prosrc) AS empreinte FROM pg_proc
    WHERE oid = (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'public' AND p.proname = '${nom}')`))[0].empreinte;
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);
    for (const migration of PREREQUIS) await executer(readFileSync(join(RACINE, migration), 'utf8'));
    for (const { nom, avant: md5 } of CREATIONS) assert.equal(await empreinte(nom), md5, `corps LIVE attendu : ${nom}`);
    assert.equal(await empreinte('fn_annuler_candidature_soignant'), ANNULATION_1236);

    // 1. Constat sur les corps LIVE (après #1236).
    const e1 = (await lire(CONSTAT())).etats;
    console.log('Constat avant :', JSON.stringify(e1));
    assert.equal(e1.annulation_etab.success, true, JSON.stringify(e1.annulation_etab));
    assert.equal(e1.annulation_candidature.success, true, JSON.stringify(e1.annulation_candidature));
    assert.equal(e1.annulation_mission_soignant.success, true, JSON.stringify(e1.annulation_mission_soignant));
    assert.deepEqual([e1.contrat_30, e1.contrat_31, e1.contrat_32, e1.contrat_33],
      ['SIGNE_COMPLET', 'SIGNE_COMPLET', 'SIGNE_COMPLET', 'SIGNE_COMPLET'],
      'constat non reproduit : statut terminal tenu sur un contrat signé');
    assert.deepEqual([e1.dpae_30, e1.dpae_131], [1, 1], 'DPAE_ANNULATION enfilées (refusées ensuite par l\'Edge : statut SIGNE_COMPLET)');
    assert.deepEqual([e1.dpae_statut_30, e1.dpae_statut_131], ['PENDING', 'PENDING']);
    // « Mes DPAE » avant : les trois contrats, restés SIGNE_COMPLET, sont listés (numéro de DPAE de 30 visible).
    assert.deepEqual(e1.mes_dpae, [
      { m: '30', s: 'SIGNE_COMPLET', n: 'BANCRC0001' }, { m: '31', s: 'SIGNE_COMPLET', n: null }, { m: '32', s: 'SIGNE_COMPLET', n: null },
    ]);
    assert.equal(e1.reattribution_31.success, true, JSON.stringify(e1.reattribution_31));
    assert.equal(e1.contrats_31, 1, 'constat non reproduit : le contrat signé rompu est réutilisé à la réattribution');
    for (const cle of ['pointer_nouveau', 'pointer_systeme']) {
      assert.notDeepEqual(e1[cle], REFUS_POINTER, `constat non reproduit (${cle}) : refus exact déjà rendu`);
    }
    for (const cle of ['scanner_nouveau', 'scanner_systeme']) {
      assert.notDeepEqual(e1[cle], REFUS_SCANNER, `constat non reproduit (${cle}) : refus exact déjà rendu`);
    }
    // Atténuation existante : le déclencheur de conformité refuse quand même le titulaire non signé (autre message).
    assert.deepEqual(e1.pointer_nouveau, { exception: 'Le contrat signé par les deux parties est requis avant le pointage.', code: '23514' });
    assert.deepEqual(e1.scanner_nouveau, { exception: 'Le contrat signé par les deux parties est requis avant le pointage.', code: '23514' });
    assert.equal(e1.ecritures_34, 0, 'aucune écriture laissée par un pointage refusé');
    // Non-régressions : titulaire signé pointé ; écritures client sans effet.
    assert.equal(e1.pointer_titulaire.success, true, JSON.stringify(e1.pointer_titulaire));
    assert.equal(e1.scanner_titulaire.type_scan_effectue, 'OUVERTURE', JSON.stringify(e1.scanner_titulaire));
    assert.deepEqual([e1.client_soignant, e1.client_etab, e1.contrat_35], [0, 0, 'SIGNE_COMPLET']);

    // 2. Migrations, puis les suites du staging telles quelles.
    for (const migration of MIGRATIONS) await executer(readFileSync(join(RACINE, migration), 'utf8'));
    for (const { nom, apres } of CREATIONS) assert.equal(await empreinte(nom), apres, `empreinte du corps installé : ${nom}`);
    assert.equal(await empreinte('fn_annuler_candidature_soignant'), ANNULATION_APRES);
    // Rejeu : préflights acceptant les corps de ce lot, aucune différence.
    for (const migration of MIGRATIONS) await executer(readFileSync(join(RACINE, migration), 'utf8'));
    await executer(readFileSync(join(RACINE, SUITE), 'utf8'));
    await executer(readFileSync(join(RACINE, SUITE_1236), 'utf8'));
    // signature-canvas-controles.test.sql ne tourne pas sur ce banc (données de référence absentes d'un dump de
    // schéma : documents_requis_par_profession, inventaire SECURITY DEFINER) ; son recalage de
    // dec_proteger_signature_contrat est vérifié ici sur le corps installé : retirée la branche terminale, le corps
    // épinglé de la suite (74fc529a…) doit revenir à l'identique.
    const canvas = readFileSync(join(RACINE, SUITE_CANVAS), 'utf8');
    const debut = canvas.indexOf("    IF pin.signature='public.dec_proteger_signature_contrat()' THEN");
    const recalage = canvas.slice(canvas.indexOf('corps:=replace(corps,', debut) + 'corps:='.length, canvas.indexOf(');', debut) + 1);
    const [epingle] = await executer(`SELECT md5(${recalage.replaceAll('corps', 'prosrc')}) AS empreinte FROM pg_proc
      WHERE oid = 'public.dec_proteger_signature_contrat()'::regprocedure`);
    assert.equal(epingle.empreinte, '74fc529a241273583515084a5e27a1d5', 'recalage de la suite canvas : corps épinglé non retrouvé');

    // 3. Le même constat après.
    const e2 = (await lire(CONSTAT())).etats;
    console.log('Constat après :', JSON.stringify(e2));
    assert.deepEqual([e2.contrat_30, e2.contrat_31, e2.contrat_32, e2.contrat_33],
      ['RUPTURE_ETAB', 'RUPTURE_SOIGNANT', 'ANNULE', 'ANNULE'], 'statuts terminaux attendus');
    assert.deepEqual([e2.dpae_30, e2.dpae_131], [1, 1], 'DPAE_ANNULATION toujours enfilées une fois');
    // Rupture enregistrée, mais rappel verrouillé sans condition : rien à traiter pour le worker.
    assert.deepEqual([e2.dpae_statut_30, e2.dpae_statut_131], ['CANCELLED', 'CANCELLED'], 'rappel DPAE_ANNULATION verrouillé');
    // « Mes DPAE » après : le contrat rompu à la DPAE déclarée reste listé, numéro visible ; les contrats rompus ou
    // annulés sans DPAE déclarée ne sont plus listés (ils compteraient sinon dans les DPAE à confirmer).
    assert.deepEqual(e2.mes_dpae, [{ m: '30', s: 'RUPTURE_ETAB', n: 'BANCRC0001' }],
      'seul le contrat signé puis rompu à la DPAE déclarée reste listé dans « Mes DPAE »');
    assert.equal(e2.reattribution_31.success, true, JSON.stringify(e2.reattribution_31));
    assert.equal(e2.contrats_31, 2, 'réattribution : nouveau contrat attendu');
    assert.deepEqual([e2.pointer_nouveau, e2.pointer_systeme], [REFUS_POINTER, REFUS_POINTER]);
    assert.deepEqual([e2.scanner_nouveau, e2.scanner_systeme], [REFUS_SCANNER, REFUS_SCANNER]);
    assert.equal(e2.ecritures_34, 0);
    assert.equal(e2.pointer_titulaire.success, true, JSON.stringify(e2.pointer_titulaire));
    assert.equal(e2.scanner_titulaire.type_scan_effectue, 'OUVERTURE', JSON.stringify(e2.scanner_titulaire));
    assert.deepEqual([e2.client_soignant, e2.client_etab, e2.contrat_35], [0, 0, 'SIGNE_COMPLET']);

    const [residus] = await executer(`SELECT
      (SELECT count(*)::int FROM auth.users WHERE id::text LIKE '7e9_0000-%') AS comptes,
      (SELECT count(*)::int FROM public.missions WHERE id::text LIKE '7e9_0000-%') AS missions,
      (SELECT count(*)::int FROM public.contrats_mission WHERE mission_id::text LIKE '7e9_0000-%') AS contrats,
      (SELECT count(*)::int FROM public.presences WHERE mission_id::text LIKE '7e9_0000-%') AS presences,
      (SELECT count(*)::int FROM public.externalisation_actions WHERE source_id::text LIKE '7e9_0000-%') AS actions;`);
    assert.deepEqual(residus, { comptes: 0, missions: 0, contrats: 0, presences: 0, actions: 0 });
    console.log('Banc rupture contrat signé : statuts terminaux recalculés, contrat rompu réutilisé et pointage sur le '
      + 'contrat d\'un ancien titulaire reproduits avant ; suites SQL complètes après ; statuts tenus, nouveau contrat, '
      + 'refus exacts du pointage, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
