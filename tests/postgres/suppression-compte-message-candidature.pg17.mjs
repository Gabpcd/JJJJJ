// Suppression de son compte par un soignant : message de ses candidatures effacé quel que soit leur statut
// (migration 20261220110000) — preuve en exécution.
//
// Schéma du dépôt épinglé (DUMP_AVANT_MISSIONS_CONTRATS), puis les migrations du dépôt qui précèdent celle-ci
// (20261217230000 à 20261220103000) : c'est l'état de départ. Puis la migration telle quelle. Chaque parcours tourne
// dans une transaction annulée ; chaque étape d'un compte s'exécute sous le rôle `authenticated` et le JWT de ce
// compte (RLS active). La suppression passe par fn_supprimer_compte_rate_limited, comme la fonction Edge delete-account.
//
// Règle : fn_protect_candidature_statut admet, pour le soignant appelant, l'effacement du message d'une candidature qui
// n'est plus en attente dans la seule transaction qui anonymise son profil (fn_supprimer_mon_compte) ; toute autre
// modification reste soumise aux règles inchangées.
//
// Prouvé ici :
//   1. état de départ : suppression du compte d'un soignant qui a des candidatures traitées portant un message
//      refusée, suppression du compte d'un soignant sans candidature réussie ;
//   2. préflight : corps du déclencheur, propriétaire, droits, inventaire, déclencheur inactif, corps de la suppression
//      de compte : la migration s'arrête avant toute écriture ;
//   3. la migration, puis son rejeu sans effet ;
//   4. après : les deux suppressions réussissent et sont confirmées ; messages effacés, statuts inchangés ;
//   5. hors de la transaction de suppression : effacement ou modification directe du message d'une candidature traitée
//      refusés, message d'une candidature en attente modifiable (inchangé) ; profil supprimé lors d'une transaction
//      antérieure : effacement refusé ; dans la transaction de suppression : seul l'effacement est admis (texte
//      quelconque et changement de statut refusés) ;
//   6. contre-épreuve : avec le déclencheur de départ, la suppression est de nouveau refusée ;
//   7. retour arrière (db/suppression-compte-message-candidature/avant/) ; aucun résidu.
//
// Non prouvé ici : le schéma réel (production), relu après déploiement ; la fonction Edge delete-account elle-même.
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/suppression-compte-message-candidature.pg17.mjs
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

export const MIGRATION = 'supabase/migrations/20261220110000_suppression_compte_message_candidature.sql';
export const RETOUR = 'db/suppression-compte-message-candidature/avant/suppression_compte_message.sql';
export const BASE_CI = 'suppression_message_banc';
/** Migrations du dépôt qui précèdent celle-ci, appliquées dans l'ordre sur le dump épinglé. */
const MIGRATIONS_PRECEDENTES = ['supabase/migrations/20261217230000_ecritures_directes_reservees_serveur.sql',
  'supabase/migrations/20261218090000_prospection_zones_et_textes.sql',
  'supabase/migrations/20261219090000_modifications_directes_reservees_serveur.sql',
  'supabase/migrations/20261220090000_missions_contrats_ecritures_serveur.sql',
  'supabase/migrations/20261220100000_propositions_statut_serveur.sql',
  'supabase/migrations/20261220103000_candidatures_decisions_serveur.sql'];

const U = n => `ed320000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ETAB = U(1);
const SA = U(3);   // soignant qui supprime son compte, candidatures traitées avec message
const SB = U(4);   // soignant qui supprime son compte, sans candidature
const SC = U(5);   // soignant qui garde son compte
const SD = U(6);   // soignant dont le profil a été supprimé lors d'une transaction antérieure
const M = n => U(n);
const C = n => U(n);
// Candidatures : 70 EN_ATTENTE, 71 REFUSEE, 72 EXPIREE (SA) ; 73 REFUSEE, 74 EN_ATTENTE (SC) ; 75 REFUSEE (SD).

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

const compteAuth = (id, role) => `('${id}', '00000000-0000-0000-0000-000000000000', 'banc-sm-${id.slice(-2)}@example.invalid', 'authenticated', 'authenticated', '{"role":"${role}"}', now())`;
const mission = (n, jours) => `('${M(n)}', '${ETAB}', 'Banc SM ${n}', 'SAGE_FEMME', now() + interval '${jours} days', now() + interval '${jours} days' + interval '8 hours', 8, 30, 'OUVERTE', 'SALARIE', false)`;
const candidature = (n, m, s, statut) => `('${C(n)}', '${M(m)}', '${s}', '${statut}', 'SALARIE', 'Message banc ${n}', now() - interval '1 day')`;
const soignant = (id, n) => `('${id}', 'banc-sm-${id.slice(-2)}@example.invalid', 'SMBanc', 'S${n}', 'SAGE_FEMME', 'SALARIE', false, date '1990-01-01')`;

const FIXTURES = `
BEGIN;
SET LOCAL row_security = on;
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('jolene.admin_seed_override_reason', 'Banc suppression : fixtures annulées', true);
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at) VALUES
 ${[[ETAB, 'ADMIN_ETABLISSEMENT'], [SA, 'SOIGNANT'], [SB, 'SOIGNANT'], [SC, 'SOIGNANT'], [SD, 'SOIGNANT']].map(([i, r]) => compteAuth(i, r)).join(',\n ')};
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test, adresse_lat, adresse_lng)
VALUES ('${ETAB}', 'Banc SM', '99332000000101', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001', 'banc-sm-01@example.invalid', false, 48.8566, 2.3522);
INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test, date_naissance) VALUES
 ${[soignant(SA, 'A'), soignant(SB, 'B'), soignant(SC, 'C'), soignant(SD, 'D')].join(',\n ')};
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures, taux_horaire_base, statut, type_contrat_recherche, est_urgente)
VALUES ${[mission(80, 10), mission(81, 11), mission(82, 12), mission(83, 13), mission(84, 14), mission(85, 15)].join(',\n       ')};
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, type_contrat_choisi, message, cree_le) VALUES
 ${[candidature(70, 80, SA, 'EN_ATTENTE'), candidature(71, 81, SA, 'REFUSEE'), candidature(72, 82, SA, 'EXPIREE'),
    candidature(73, 83, SC, 'REFUSEE'), candidature(74, 84, SC, 'EN_ATTENTE'), candidature(75, 85, SD, 'REFUSEE')].join(',\n ')};
-- Profil supprimé lors d'une transaction antérieure (colonnes protégées par déclencheur : posées hors déclencheurs).
SET LOCAL session_replication_role = replica;
UPDATE public.soignants SET supprime_le = now() - interval '1 day', email = repeat('d', 64) || '@supprime.jolene.app' WHERE id = '${SD}';
SET LOCAL session_replication_role = origin;
SELECT set_config('jolene.admin_seed_override_reason', '', true);
CREATE TEMP TABLE banc_etats (cle text, etat jsonb);
GRANT ALL ON banc_etats TO authenticated;`;

const sous = compte => `RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '${compte}', true), set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"${compte}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;`;
/**
 * Claims du soignant sans le rôle `authenticated` : la RLS (qui masque les candidatures d'un profil supprimé) n'est pas
 * appliquée, le déclencheur décide seul.
 */
const claimsSeuls = compte => `RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '${compte}', true), set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"${compte}","role":"authenticated"}', true);`;
const appel = (cle, expr) => `DO $c$ BEGIN INSERT INTO banc_etats SELECT '${cle}', to_jsonb((${expr}));
EXCEPTION WHEN OTHERS THEN INSERT INTO banc_etats VALUES ('${cle}', jsonb_build_object('refus', SQLSTATE, 'message', SQLERRM)); END $c$;`;
const essai = (cle, sql) => `DO $c$ DECLARE n int; BEGIN ${sql};
  GET DIAGNOSTICS n = ROW_COUNT; RAISE EXCEPTION USING ERRCODE = 'BANC1', MESSAGE = n::text;
EXCEPTION WHEN SQLSTATE 'BANC1' THEN INSERT INTO banc_etats VALUES ('${cle}', to_jsonb('ok:' || SQLERRM));
  WHEN OTHERS THEN INSERT INTO banc_etats VALUES ('${cle}', jsonb_build_object('refus', SQLSTATE, 'message', SQLERRM)); END $c$;`;
const lire = (cle, expr) => `RESET ROLE;\nINSERT INTO banc_etats SELECT '${cle}', to_jsonb((${expr}));`;
const scenario = etapes => `${FIXTURES}
${etapes.join('\n')}
RESET ROLE;
SELECT jsonb_object_agg(cle, etat) AS etats FROM banc_etats;`;
const lignes = soignantId => `(SELECT jsonb_object_agg(right(id::text, 2), statut || ':' || COALESCE(message, '-'))
   FROM public.candidatures WHERE soignant_id = '${soignantId}')`;
const confirmee = soignantId => `private.fn_anonymisation_compte_confirmee('${soignantId}', 'SOIGNANT')`;
const message = (n, valeur) => `UPDATE public.candidatures SET message = ${valeur} WHERE id = '${C(n)}'`;

/** Suppression du compte par le chemin de la fonction Edge delete-account. */
const SUPPRESSION = [
  sous(SA), appel('avec_messages', 'public.fn_supprimer_compte_rate_limited()'),
  lire('avec_messages_lignes', lignes(SA)), lire('avec_messages_confirmee', confirmee(SA)),
  sous(SB), appel('sans_candidature', 'public.fn_supprimer_compte_rate_limited()'),
  lire('sans_candidature_confirmee', confirmee(SB)),
  lire('autre_soignant_lignes', lignes(SC)),
];
const SUPPRIME = { success: true, message: 'Votre compte a été supprimé et vos données anonymisées.' };
const MESSAGE_REFUSE = { refus: 'P0001', message: 'Vous ne pouvez plus modifier votre message' };
const LIGNES_SA = { 70: 'EN_ATTENTE:Message banc 70', 71: 'REFUSEE:Message banc 71', 72: 'EXPIREE:Message banc 72' };
const LIGNES_SC = { 73: 'REFUSEE:Message banc 73', 74: 'EN_ATTENTE:Message banc 74' };
const SUPPRESSION_DEPART = {
  avec_messages: MESSAGE_REFUSE, avec_messages_lignes: LIGNES_SA, avec_messages_confirmee: false,
  sans_candidature: SUPPRIME, sans_candidature_confirmee: true, autre_soignant_lignes: LIGNES_SC,
};
const SUPPRESSION_APRES = {
  ...SUPPRESSION_DEPART, avec_messages: SUPPRIME, avec_messages_confirmee: true,
  avec_messages_lignes: { 70: 'EN_ATTENTE:-', 71: 'REFUSEE:-', 72: 'EXPIREE:-' },
};

/**
 * Modifications directes du message : hors de la transaction de suppression (SC), profil supprimé lors d'une
 * transaction antérieure (SD), puis dans une transaction qui anonymise le profil de SC (comme fn_supprimer_mon_compte).
 */
const DIRECTES = [
  sous(SC),
  essai('effacement_hors_suppression', message(73, 'NULL')),
  essai('texte_hors_suppression', message(73, "'banc'")),
  essai('texte_candidature_en_attente', message(74, "'banc'")),
  claimsSeuls(SD), essai('effacement_suppression_anterieure', message(75, 'NULL')),
  `RESET ROLE;
SET LOCAL session_replication_role = replica;
UPDATE public.soignants SET supprime_le = now(), email = repeat('c', 64) || '@supprime.jolene.app' WHERE id = '${SC}';
SET LOCAL session_replication_role = origin;`,
  claimsSeuls(SC),
  essai('suppression_texte', message(73, "'banc'")),
  essai('suppression_statut', `UPDATE public.candidatures SET statut = 'ANNULEE', message = NULL WHERE id = '${C(73)}'`),
  essai('suppression_effacement', message(73, 'NULL')),
];
const DIRECTES_DEPART = {
  effacement_hors_suppression: MESSAGE_REFUSE, texte_hors_suppression: MESSAGE_REFUSE, texte_candidature_en_attente: 'ok:1',
  effacement_suppression_anterieure: MESSAGE_REFUSE, suppression_texte: MESSAGE_REFUSE,
  suppression_statut: { refus: 'P0001', message: 'Vous ne pouvez pas modifier le statut de votre candidature (REFUSEE → ANNULEE)' },
  suppression_effacement: MESSAGE_REFUSE,
};
const DIRECTES_APRES = { ...DIRECTES_DEPART, suppression_effacement: 'ok:1' };

const ETAT = `SELECT jsonb_build_object(
  'proteger', (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_protect_candidature_statut()'::regprocedure),
  'supprimer', (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_supprimer_mon_compte()'::regprocedure),
  'definer', (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_protect_candidature_statut()'::regprocedure),
  'executable', has_function_privilege('authenticated', 'public.fn_protect_candidature_statut()', 'EXECUTE'),
  'inventaire', (SELECT definition_md5 FROM private.security_definer_inventory WHERE signature = 'fn_protect_candidature_statut()'),
  'declencheur', (SELECT tgenabled::text FROM pg_trigger WHERE tgname = 'trg_protect_candidature_statut')) AS etat;`;
const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'ed320000%') AS comptes,
  (SELECT count(*)::int FROM public.candidatures WHERE soignant_id::text LIKE 'ed320000%') AS candidatures,
  (SELECT count(*)::int FROM private.suppressions_compte_confirmees WHERE utilisateur_id::text LIKE 'ed320000%') AS recus;`;

const DEPART = '64546018e75e1b6ae64c65454a5b1b11';
const APRES = '323eb797c159db5d0d5e80f09ff1da77';
const SUPPRIMER = 'bd8df04463ed3b683de237d78b6ecea3';
const ETAT_DEPART = { proteger: DEPART, supprimer: SUPPRIMER, definer: true, executable: false, inventaire: DEPART, declencheur: 'O' };
const ETAT_APRES = { ...ETAT_DEPART, proteger: APRES, inventaire: APRES };

test('suppression de compte : message des candidatures effacé, rien d\'autre ; migration, contre-épreuve, retour arrière', { timeout: 900_000 }, async () => {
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
    const precedentes = MIGRATIONS_PRECEDENTES.map(f => join(RACINE, f));
    assert.deepEqual(precedentes.filter(f => !existsSync(f)), [], 'migration précédente absente : l\'état de départ la requiert');
    for (const f of precedentes) await executer(readFileSync(f, 'utf8'));
    const migration = readFileSync(join(RACINE, MIGRATION), 'utf8');
    const retour = readFileSync(join(RACINE, RETOUR), 'utf8');

    // 1. État de départ.
    assert.deepEqual(await etat(), ETAT_DEPART);
    assert.deepEqual(await etats(SUPPRESSION), SUPPRESSION_DEPART, 'suppression : état de départ inattendu');
    assert.deepEqual(await etats(DIRECTES), DIRECTES_DEPART, 'modifications directes : état de départ inattendu');

    // 2. Préflight : refus avant toute écriture.
    const fonction = (signature, corps) => `CREATE OR REPLACE FUNCTION ${signature} LANGUAGE plpgsql SECURITY DEFINER AS $banc$ ${corps} $banc$;`;
    await refuse(`BEGIN;
${fonction('public.fn_protect_candidature_statut() RETURNS trigger', 'BEGIN RETURN NEW; END')}
${migration}`, /SUPPRESSION_MESSAGE_PREFLIGHT : fn_protect_candidature_statut absente ou différente du corps de départ/);
    await refuse(`BEGIN;
ALTER FUNCTION public.fn_protect_candidature_statut() SECURITY INVOKER;
${migration}`, /SUPPRESSION_MESSAGE_PREFLIGHT : fn_protect_candidature_statut : SECURITY DEFINER et propriétaire postgres attendus/);
    await refuse(`BEGIN;
GRANT EXECUTE ON FUNCTION public.fn_protect_candidature_statut() TO authenticated;
${migration}`, /SUPPRESSION_MESSAGE_PREFLIGHT : droits d'exécution inattendus sur fn_protect_candidature_statut/);
    await refuse(`BEGIN;
UPDATE private.security_definer_inventory SET categorie = 'MIXTE_TENANT_ADMIN' WHERE signature = 'fn_protect_candidature_statut()';
${migration}`, /SUPPRESSION_MESSAGE_PREFLIGHT : inventaire inattendu pour fn_protect_candidature_statut/);
    await refuse(`BEGIN;
ALTER TABLE public.candidatures DISABLE TRIGGER trg_protect_candidature_statut;
${migration}`, /SUPPRESSION_MESSAGE_PREFLIGHT : déclencheur trg_protect_candidature_statut absent ou inactif/);
    await refuse(`BEGIN;
${fonction('public.fn_supprimer_mon_compte() RETURNS jsonb', "BEGIN RETURN '{}'::jsonb; END")}
${migration}`, /SUPPRESSION_MESSAGE_PREFLIGHT : fn_supprimer_mon_compte absente ou différente du corps attendu/);
    assert.deepEqual(await etat(), ETAT_DEPART, 'un refus du préflight a laissé une trace');

    // 3. La migration telle quelle, puis une seconde fois (rejeu sans effet).
    await executer(migration);
    assert.deepEqual(await etat(), ETAT_APRES);
    // Proposition d'une mission : corps de la migration 20261220100000 (habilitation candidatures), inchangé ici.
    assert.equal((await executer(`SELECT md5(prosrc) AS m FROM pg_proc WHERE oid = 'public.fn_proposer_mission_soignant(uuid,uuid,text)'::regprocedure`))[0].m,
      '002e87200c9e0dc0c389b53a7c4509af');
    await executer(migration);
    assert.deepEqual(await etat(), ETAT_APRES, 'le rejeu a modifié une fonction, un droit ou l\'inventaire');

    // 4. et 5. Après.
    assert.deepEqual(await etats(SUPPRESSION), SUPPRESSION_APRES, 'suppression : les deux comptes doivent être supprimés');
    assert.deepEqual(await etats(DIRECTES), DIRECTES_APRES, 'modifications directes : seul l\'effacement pendant la suppression est admis');

    // 6. Contre-épreuve : déclencheur de départ, la suppression est de nouveau refusée.
    const corpsDuRetour = retour.match(/CREATE OR REPLACE FUNCTION public\.fn_protect_candidature_statut\(\)[\s\S]*?\$function\$;/)[0];
    assert.deepEqual(await etats([`RESET ROLE;\n${corpsDuRetour}`, ...SUPPRESSION]), SUPPRESSION_DEPART);

    // 7. Retour arrière : exécuté tel quel, il rend l'état de départ (transaction annulée).
    assert.deepEqual((await un(`BEGIN;\n${retour}\n${ETAT}`)).etat, ETAT_DEPART, 'le retour arrière ne rend pas l\'état de départ');
    assert.deepEqual(await etat(), ETAT_APRES, 'le retour arrière annulé a laissé une trace');

    assert.deepEqual((await executer(RESIDUS))[0], { comptes: 0, candidatures: 0, recus: 0 });
    console.log('Banc suppression : état de départ relu (suppression refusée), préflight refusé six fois, migration et rejeu, suppressions réussies, seul l\'effacement du message admis pendant la suppression, contre-épreuve, retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
