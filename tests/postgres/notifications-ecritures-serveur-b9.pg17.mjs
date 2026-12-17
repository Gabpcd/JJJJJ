// B9 : dernières écritures directes des clients dans public.notifications (migration 20261210110000), sur une vraie
// base chargée avec supabase/schema/public.sql :
//   1. constat avant la migration, sur les corps LIVE : l'établissement dépose le contrat de travail (dépôt accepté),
//      le soignant ne reçoit aucune notification, et l'insertion directe que faisait l'écran est refusée (42501) ;
//      l'insertion directe de la relance de facture par un administrateur est refusée de même (42501) ;
//   2. la migration, puis la migration 20261220090000 (ligne de contrat de travail bornée à la mission, que la suite
//      prouve), puis la suite SQL tests/security/notifications-ecritures-serveur-b9.test.sql telle que le staging
//      l'exécute (BEGIN … ROLLBACK) ;
//   3. les mêmes gestes après : le dépôt notifie le soignant une fois, l'administrateur relance par la RPC, les deux
//      insertions directes restent refusées (le correctif ne rend aucun droit d'écriture), puis aucun résidu.
// Schéma chargé : le dump d'une révision épinglée antérieure à la migration (tests/postgres/schema-avant-migration.mjs),
// jamais le dump courant, qui contient les objets de la migration dès la re-baseline suivant le déploiement ;
// un test sans base vérifie que le dump courant est AVANT ou APRÈS, rien d'autre.
// Moteurs : PostgreSQL 17 éphémère de la CI (job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée
// notifications_ecritures_b9_banc) ou PGlite local (`JOLENE_PGLITE_MODULES=<dossier node_modules contenant
// @electric-sql/pglite>`). Aucun réseau, aucune donnée hors du dépôt. La preuve sur le schéma réel reste la suite
// sur le staging.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { charger, moteurPglite, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_B9_ECRITURES_NOTIFICATIONS, etatDuDumpCourant, racineAvant } from './schema-avant-migration.mjs';

// Mêmes lecteurs que tests/postgres/notifications-classement-b9.pg17.mjs (non importé : ses tests s'y enregistreraient).
const avecVerbosite = spawn => (commande, args, options) => spawn(commande, ['-v', 'VERBOSITY=verbose', ...args], options);
function sqlstate(erreur) {
  if (typeof erreur?.code === 'string' && /^[0-9A-Z]{5}$/.test(erreur.code)) return erreur.code;
  return /\bERROR:\s+([0-9A-Z]{5}):/.exec(String(erreur?.message ?? ''))?.[1];
}

export const MIGRATION = 'supabase/migrations/20261210110000_notifications_depot_contrat_et_relance_facture.sql';
export const SUITE = 'tests/security/notifications-ecritures-serveur-b9.test.sql';
/** Règle des lignes de contrat de travail prouvée par la suite (bloc B4). */
export const MIGRATION_CONTRATS = 'supabase/migrations/20261220090000_missions_contrats_ecritures_serveur.sql';
export const BASE_CI = 'notifications_ecritures_b9_banc';
const ETAB = 'b9e2c0ff-0000-4000-8000-000000000001';
const SOIGNANT = 'b9e2c0ff-0000-4000-8000-000000000002';
const ADMIN = 'b9e2c0ff-0000-4000-8000-000000000003';
const MISSION = 'b9e2c0ff-0000-4000-8000-000000000011';
const FACTURE = 'b9e2c0ff-0000-4000-8000-000000000021';

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: avecVerbosite(spawnSync) }), fermer: async () => {} };
}

/** Un établissement, le soignant assigné à sa mission, une facture échue, un administrateur ; contexte service. */
const FIXTURES = `
SET LOCAL row_security = on; -- le chargement du dump pose row_security = off dans la session PGlite
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('jolene.admin_seed_override_reason', 'Banc B9 écritures notifications : fixtures annulées', true);
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at)
VALUES ('${ETAB}', '00000000-0000-0000-0000-000000000000', 'banc-b9e-etab@example.invalid', 'authenticated', 'authenticated',
        '{"role":"ADMIN_ETABLISSEMENT","is_test_playwright":true}', now()),
       ('${SOIGNANT}', '00000000-0000-0000-0000-000000000000', 'banc-b9e-soignant@example.invalid', 'authenticated',
        'authenticated', '{"role":"SOIGNANT","is_test_playwright":true}', now()),
       ('${ADMIN}', '00000000-0000-0000-0000-000000000000', 'banc-b9e-admin@example.invalid', 'authenticated',
        'authenticated', '{"role":"ADMIN_PLATEFORME","is_test_playwright":true}', now());
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test)
VALUES ('${ETAB}', 'Banc B9 écritures', '99293000000001', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001', 'banc-b9e-etab@example.invalid', true);
INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test)
VALUES ('${SOIGNANT}', 'banc-b9e-soignant@example.invalid', 'B9Banc', 'Fixture', 'IDE', 'SALARIE', true);
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${ADMIN}', 'Fixture', 'Admin', 'banc-b9e-admin@example.invalid', true,
        ARRAY['Dashboard', 'Utilisateurs', 'Missions', 'Litiges & contrats', 'Finances', 'Messagerie',
              'Conformité & Technique', 'Fondateur']::text[]);
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures,
  taux_horaire_base, statut, soignant_assigne_id, type_contrat_recherche, type_contrat_applique, type_paiement_soignant)
VALUES ('${MISSION}', '${ETAB}', 'Banc B9 écritures', 'IDE', '2035-06-18 09:00:00+02', '2035-06-18 17:00:00+02', 8,
        20, 'TERMINEE', '${SOIGNANT}', 'SALARIE', 'SALARIE', 'BULLETIN_PAIE');
INSERT INTO public.factures (id, etablissement_id, numero_facture, montant_ht, montant_tva, montant_ttc, statut, date_emission, date_echeance)
VALUES ('${FACTURE}', '${ETAB}', 'JOL-' || to_char(now(), 'YYYY') || '-H-B9E2C0FF21', 10, 2, 12, 'EMISE',
        now() - interval '60 days', (now() AT TIME ZONE 'Europe/Paris')::date - 3);
DELETE FROM public.notifications WHERE destinataire_id IN ('${ETAB}', '${SOIGNANT}', '${ADMIN}');
SELECT set_config('jolene.admin_seed_override_reason', '', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);`;

const sous = compte => `
SELECT set_config('request.jwt.claim.sub', '${compte}', true);
SELECT set_config('request.jwt.claims', '{"sub":"${compte}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;`;

/** Le dépôt de l'établissement, puis ce que le soignant a reçu (lu hors du rôle utilisateur). */
export const DEPOT = `
BEGIN;
${FIXTURES}
${sous(ETAB)}
SELECT public.fn_uploader_contrat_travail_mission('${MISSION}', 'contrats-travail/banc-b9e/contrat.pdf', 'contrat.pdf', 2048);
RESET ROLE;
SELECT
  (SELECT count(*)::int FROM public.contrats_travail_missions WHERE mission_id = '${MISSION}') AS contrats_deposes,
  (SELECT count(*)::int FROM public.notifications WHERE destinataire_id = '${SOIGNANT}') AS notifications_soignant,
  (SELECT count(*)::int FROM public.notifications
    WHERE destinataire_id = '${SOIGNANT}' AND type = 'CONTRAT_TRAVAIL_DEPOSE' AND id_ressource = '${MISSION}'
      AND lien = '/soignant/missions/${MISSION}') AS notifications_du_depot;`;

/** L'insertion que faisait BlocContratTravailMission.tsx, sous l'établissement connecté. */
export const INSERTION_DEPOT = `
BEGIN;
${FIXTURES}
${sous(ETAB)}
INSERT INTO public.notifications (destinataire_id, type_destinataire, type, titre, corps, type_ressource, id_ressource, lien)
VALUES ('${SOIGNANT}', 'SOIGNANT', 'CONTRAT_GENERE', 'Contrat de travail déposé',
        'Votre établissement a déposé votre contrat de travail pour cette mission.', 'mission', '${MISSION}',
        '/soignant/missions/${MISSION}');`;

/** L'insertion que faisait AdminImpayees.tsx, sous l'administrateur connecté. */
export const INSERTION_RELANCE = `
BEGIN;
${FIXTURES}
${sous(ADMIN)}
INSERT INTO public.notifications (destinataire_id, type, type_destinataire, titre, corps, lien, type_ressource, id_ressource,
  email_envoye, email_envoye_le)
VALUES ('${ETAB}', 'MESSAGE_ADMIN', 'ETABLISSEMENT', 'Relance facture', 'Rappel', '/etablissement/facturation', 'facture',
        '${FACTURE}', true, now());`;

/** Après la migration : la relance par la RPC, sous l'administrateur connecté. */
export const RELANCE = `
BEGIN;
${FIXTURES}
${sous(ADMIN)}
SELECT public.fn_admin_notifier_relance_facture('${FACTURE}') IS NOT NULL AS relance_notifiee;
RESET ROLE;
SELECT (SELECT count(*)::int FROM public.notifications
         WHERE destinataire_id = '${ETAB}' AND type = 'MESSAGE_ADMIN' AND type_ressource = 'facture'
           AND id_ressource = '${FACTURE}') AS relances_journalisees;`;

// Fonctions créées par la migration : absentes du dump d'avant (empreinte null), présentes ensuite.
const CREATIONS = [
  { schema: 'public', nom: 'dec_notifier_depot_contrat_travail', avant: null, apres: 'ff5aee79957753561100450e239a8892' },
  { schema: 'public', nom: 'fn_admin_notifier_relance_facture', avant: null, apres: '2126446d802a9f33527ed5883643aec3' },
];

test('dump épinglé AVANT la migration ; dump courant AVANT ou APRÈS (sans base)', () => {
  const avant = racineAvant(DUMP_AVANT_B9_ECRITURES_NOTIFICATIONS);
  try {
    const dump = readFileSync(join(avant.racine, 'supabase/schema/public.sql'), 'utf8');
    assert.equal(etatDuDumpCourant(CREATIONS, dump).etat, 'AVANT');
    assert.doesNotMatch(dump, /CONTRAT_TRAVAIL_DEPOSE'::"text"\]\)\)\)/, 'type déjà dans notifications_type_check');
    assert.doesNotMatch(dump, /\nGRANT [^\n]*INSERT[^\n]* ON TABLE "public"\."notifications" TO "authenticated";\n/);
  } finally {
    avant.nettoyer();
  }
  const courant = etatDuDumpCourant(CREATIONS);
  assert.ok(['AVANT', 'APRES'].includes(courant.etat), `dump courant incohérent avec la migration : ${JSON.stringify(courant.fonctions)}`);
});

test('B9 écritures des notifications : silence reproduit sur le LIVE, corrigé par la migration', { timeout: 900_000 }, async () => {
  const m = await moteur();
  const executer = m.executer;
  const avant = racineAvant(DUMP_AVANT_B9_ECRITURES_NOTIFICATIONS);
  /** Dernière ligne rendue par un lot, dans une transaction annulée. */
  const lire = async sql => {
    try {
      return (await executer(sql)).at(-1);
    } finally {
      await executer('ROLLBACK;').catch(() => {});
    }
  };
  /** SQLSTATE du refus d'un lot (undefined s'il passe), dans une transaction annulée. */
  const refus = async sql => {
    try {
      await executer(sql);
      return undefined;
    } catch (e) {
      return sqlstate(e) ?? `erreur sans SQLSTATE : ${e?.message}`;
    } finally {
      await executer('ROLLBACK;').catch(() => {});
    }
  };
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);

    // 1. Constat sur les corps LIVE : dépôt accepté, soignant jamais notifié, écritures directes refusées.
    assert.deepEqual(await lire(DEPOT), { contrats_deposes: 1, notifications_soignant: 0, notifications_du_depot: 0 },
      'constat non reproduit : le dépôt notifie déjà, ou échoue');
    assert.equal(await refus(INSERTION_DEPOT), '42501', 'constat non reproduit : insertion directe du dépôt');
    assert.equal(await refus(INSERTION_RELANCE), '42501', 'constat non reproduit : insertion directe de la relance');

    // 2. Migrations, puis la suite du staging telle quelle.
    await executer(readFileSync(join(RACINE, MIGRATION), 'utf8'));
    await executer(readFileSync(join(RACINE, MIGRATION_CONTRATS), 'utf8'));
    await executer(readFileSync(join(RACINE, SUITE), 'utf8'));

    // 3. Les mêmes gestes après : le serveur notifie, les insertions directes restent refusées.
    assert.deepEqual(await lire(DEPOT), { contrats_deposes: 1, notifications_soignant: 1, notifications_du_depot: 1 });
    assert.deepEqual(await lire(RELANCE), { relances_journalisees: 1 });
    assert.equal(await refus(INSERTION_DEPOT), '42501', 'insertion directe du dépôt rouverte');
    assert.equal(await refus(INSERTION_RELANCE), '42501', 'insertion directe de la relance rouverte');

    const [residus] = await executer(`SELECT
      (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'b9e2%') AS comptes,
      (SELECT count(*)::int FROM public.missions WHERE id::text LIKE 'b9e2%') AS missions,
      (SELECT count(*)::int FROM public.factures WHERE id::text LIKE 'b9e2%') AS factures,
      (SELECT count(*)::int FROM public.contrats_travail_missions WHERE mission_id::text LIKE 'b9e2%') AS contrats,
      (SELECT count(*)::int FROM public.notifications WHERE destinataire_id::text LIKE 'b9e2%') AS notifications;`);
    assert.deepEqual(residus, { comptes: 0, missions: 0, factures: 0, contrats: 0, notifications: 0 });
    console.log('Banc B9 écritures : silence et refus reproduits avant migration, suite SQL complète après, dépôt et relance notifiés, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
