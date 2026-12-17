// E-mail COMPTE_SUSPENDU de la suspension automatique (migration 20261217100000) : preuve en exécution.
//
// Schéma du dépôt épinglé AVANT la migration (relevé de production re-basé le 15/12/2026, #1261), puis la migration
// telle quelle. Simulés par le banc : `net.http_post` (enregistre URL, en-têtes et charge au lieu d'appeler) et le
// Vault (une URL et une clé factices). Chaque parcours tourne dans une transaction annulée : l'administration marque
// la troisième (ou deuxième) absence sans prévenir par sa RPC réelle (`fn_admin_marquer_absence_sans_prevenir`), et
// tous les déclencheurs de `missions` s'exécutent.
//
// Prouvé ici :
//   1. constat avant, sur le corps LIVE : à la troisième absence, suspension et notification posées, aucun appel à
//      send-email (lecture du secret par une signature inexistante), aucun avertissement ; contre-épreuve : les
//      assertions de l'après échouent sur ce corps ;
//   2. préflight : corps différent, corps de dec_email_invitation_equipe_etab() différent ou catégorie d'inventaire
//      inattendue arrêtent la migration avant toute écriture ;
//   3. après : troisième absence → un appel, URL `<supabase_url>/functions/v1/send-email`, `apikey` et
//      `Authorization: Bearer` avec la clé du Vault, charge {type, destinataire_id, data {prenom, raison, nb_absences}} ;
//      deuxième absence → aucun appel ; compte déjà suspendu → aucun appel ; URL ou clé absente du Vault, ou échec de
//      `net.http_post` → aucun appel, un avertissement sans donnée personnelle, mission, suspension et notification
//      enregistrées quand même ; suspension, compteur, notification et audit identiques à l'avant ;
//   4. corps attendu, aucun autre attribut modifié (propriétaire, SECURITY DEFINER, volatilité, search_path, droits,
//      signature), déclencheur inchangé ; inventaire SECURITY DEFINER : ligne de dec_email_invitation_equipe_etab()
//      réalignée, ligne de la fonction (si elle existe et suivait le corps d'avant) réalignée ; rejeu sans effet ;
//   5. retour arrière : la définition d'avant (db/email-suspension-absences/avant/) s'exécute telle quelle ; aucun résidu.
//
// Non prouvé ici : le Vault et pg_net réels, l'accueil de l'appel par send-email déployée et la remise de l'e-mail.
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/email-suspension-absences.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { charger, decouper, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_EMAIL_SUSPENSION, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION = 'supabase/migrations/20261217100000_email_suspension_absences_sans_prevenir.sql';
export const BASE_CI = 'email_suspension_banc';
export const AVANT = 'db/email-suspension-absences/avant/fn_trg_compteur_absences_sans_prevenir.sql';
export const CORPS = Object.freeze({ avant: 'd40ef473e3a16e00ee4d446f0dc3dc9d', apres: 'fba1dc0d4525f53bc6615b34b8ad82b6' });
export const INVITATION = Object.freeze({ signature: 'dec_email_invitation_equipe_etab()', corps: 'd79e4637db7aa6d0f80b8e3ed38b0691' });

/** Valeurs factices du banc : aucune clé réelle, aucun format de clé. */
const CLE = 'valeur-factice-du-banc-suspension';
const URL_BANC = 'https://banc-suspension.invalid';
const AVERTISSEMENT_SECRET = 'fn_trg_compteur_absences_sans_prevenir : e-mail COMPTE_SUSPENDU non envoyé (URL ou clé absente du Vault)';
const AVERTISSEMENT_ECHEC = 'fn_trg_compteur_absences_sans_prevenir : e-mail COMPTE_SUSPENDU non envoyé (SQLSTATE P0001)';

const id = n => `e5a15500-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ADMIN = id(1);
const ETAB = id(2);
const S_TROIS = id(3);      // deux absences sans prévenir déjà comptées, la troisième est marquée
const S_DEUX = id(4);       // une absence déjà comptée, la deuxième est marquée
const S_SUSPENDU = id(5);   // compte déjà suspendu, deux absences déjà comptées, la troisième est marquée
const MISSION = { [S_TROIS]: id(30), [S_DEUX]: id(40), [S_SUSPENDU]: id(50) };
const PRENOM = { [S_TROIS]: 'BancTrois', [S_DEUX]: 'BancDeux', [S_SUSPENDU]: 'BancSuspendu' };

/** Moteur : `executer` (lignes de la dernière instruction) et `avecAvertissements` (lignes et avertissements). */
async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) {
    const base = pathToFileURL(join(resolve(process.env.JOLENE_PGLITE_MODULES), '@electric-sql/pglite/dist/'));
    const { PGlite } = await import(new URL('index.js', base).href);
    const extensions = {};
    for (const nom of ['pgcrypto', 'uuid_ossp', 'pg_trgm']) extensions[nom] = (await import(new URL(`contrib/${nom}.js`, base).href))[nom];
    const db = await PGlite.create({ extensions });
    const lancer = async sql => {
      const avertissements = [];
      const resultats = await db.exec(sql, { onNotice: n => { if (n.severity === 'WARNING') avertissements.push(n.message); } });
      const avecLignes = resultats.filter(r => Array.isArray(r.rows) && r.fields?.length);
      return { lignes: avecLignes.length ? avecLignes.at(-1).rows : [], avertissements };
    };
    return { executer: async sql => (await lancer(sql)).lignes, avecAvertissements: lancer, fermer: () => db.close() };
  }
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  const psql = moteurPsql({ spawn: spawnSync });
  // Même forme que moteurPsql (dernière instruction relue en JSON), avec la sortie d'erreur gardée pour les WARNING.
  const avecAvertissements = async sql => {
    const instructions = decouper(sql);
    const derniere = instructions.pop() ?? '';
    const script = `\\o /dev/null\n${instructions.join('\n')}\n\\o\n`
      + `SELECT coalesce(jsonb_agg(banc_ligne), '[]'::jsonb) FROM (${derniere.replace(/;\s*$/, '')}) banc_ligne;\n`;
    const r = spawnSync('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-f', '-'],
      { input: script, env: process.env, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 240_000 });
    if (r.status !== 0) throw new Error((r.stderr || r.error?.message || 'psql en échec').trim());
    const avertissements = (r.stderr || '').split('\n').map(l => /WARNING:\s+(.*)$/.exec(l)?.[1]).filter(Boolean);
    return { lignes: JSON.parse(r.stdout.trim().split('\n').at(-1) || '[]'), avertissements };
  };
  return { executer: psql.executer, lot: psql.lot, avecAvertissements, fermer: async () => {} };
}

const q = texte => `'${String(texte).replace(/'/g, "''")}'`;

/** Simulations : appels enregistrés, Vault factice, inventaire (données absentes d'un dump de schéma). */
const SIMULATIONS = `
CREATE SCHEMA IF NOT EXISTS email_suspension_banc;
CREATE TABLE email_suspension_banc.appels (id bigserial PRIMARY KEY, url text, headers jsonb, body jsonb);
CREATE OR REPLACE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
  headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  INSERT INTO email_suspension_banc.appels (url, headers, body) VALUES (http_post.url, http_post.headers, http_post.body)
  RETURNING id INTO v_id;
  RETURN v_id;
END $f$;
INSERT INTO vault.secrets (name, secret) VALUES ('service_role_key', ${q(CLE)}), ('supabase_url', ${q(URL_BANC)});
-- Ligne de dec_email_invitation_equipe_etab() qui ne suit plus le corps LIVE (constat du lot C, 14/12/2026).
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
VALUES ('${INVITATION.signature}', 'SERVICE_ONLY_REVOQUE', repeat('0', 32), 'Banc : ligne qui ne suit plus le corps LIVE', '2026-08-04T00:00:00Z');`;

const compteAuth = (compte, role) => `('${compte}', '00000000-0000-0000-0000-000000000000', 'banc-suspension-${compte.slice(-2)}@example.invalid',
        'authenticated', 'authenticated', '${JSON.stringify({ role })}', now())`;

/** Absence sans prévenir déjà comptée (sans déclencheurs) ; `n` jours avant maintenant. */
const absence = (mission, soignant, jours, marquee) => `('${mission}', '${ETAB}', 'Banc absence', 'IDE',
        now() - interval '${jours} days' - interval '8 hours', now() - interval '${jours} days', 20, 'ABSENCE', '${soignant}', ${marquee})`;

/** Comptes, établissement, trois soignants, leurs absences passées et la mission à marquer. */
const FIXTURES = `
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at)
VALUES ${[[ADMIN, 'ADMIN_PLATEFORME'], [ETAB, 'ADMIN_ETABLISSEMENT'], [S_TROIS, 'SOIGNANT'], [S_DEUX, 'SOIGNANT'], [S_SUSPENDU, 'SOIGNANT']]
    .map(([compte, role]) => compteAuth(compte, role)).join(',\n       ')};
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test)
VALUES ('${ETAB}', 'Banc suspension', '99195000000201', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001', 'banc-suspension-02@example.invalid', false);
INSERT INTO public.soignants (id, prenom, nom, email, profession, est_compte_test, date_naissance)
VALUES ${[S_TROIS, S_DEUX, S_SUSPENDU].map((s, k) => `('${s}', '${PRENOM[s]}', 'Suspension', 'banc-suspension-${s.slice(-2)}@example.invalid', 'IDE', false, date '199${k}-03-1${k}')`).join(',\n       ')};
-- Lignes de contexte posées sans leurs déclencheurs : seules la RPC d'administration et les déclencheurs de missions
-- qu'elle met en route sont exercés.
SET LOCAL session_replication_role = replica;
UPDATE public.soignants SET statut_compte = 'SUSPENDU', suspension_raison = 'Banc : suspension antérieure', suspension_le = now() - interval '1 day'
 WHERE id = '${S_SUSPENDU}';
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${ADMIN}', 'Banc', 'Admin', 'banc-suspension-01@example.invalid', true,
        ARRAY['Dashboard', 'Utilisateurs', 'Missions', 'Litiges & contrats', 'Finances', 'Messagerie',
              'Conformité & Technique', 'Fondateur']::text[]);
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, taux_horaire_base, statut,
                             soignant_assigne_id, absence_sans_prevenir)
VALUES ${absence(id(31), S_TROIS, 40, true)}, ${absence(id(32), S_TROIS, 20, true)}, ${absence(MISSION[S_TROIS], S_TROIS, 2, false)},
       ${absence(id(41), S_DEUX, 30, true)}, ${absence(MISSION[S_DEUX], S_DEUX, 2, false)},
       ${absence(id(51), S_SUSPENDU, 40, true)}, ${absence(id(52), S_SUSPENDU, 20, true)}, ${absence(MISSION[S_SUSPENDU], S_SUSPENDU, 2, false)};
SET LOCAL session_replication_role = origin;`;

const sousAdmin = `
SELECT set_config('request.jwt.claim.sub', '${ADMIN}', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;`;

/**
 * L'administration marque l'absence de `soignant` sans prévenir (RPC réelle), après `prealable` (SQL de contexte,
 * hors rôle authenticated) ; rend ce que le banc relit, dans une transaction que l'appelant annule.
 */
export function parcours(soignant, prealable = '') {
  return `
BEGIN;
${FIXTURES}
${prealable}
${sousAdmin}
SELECT set_config('banc.rpc', public.fn_admin_marquer_absence_sans_prevenir('${MISSION[soignant]}', 'banc')::text, true);
RESET ROLE;
SELECT (current_setting('banc.rpc')::jsonb ->> 'success')::boolean AS rpc_ok,
       (SELECT absence_sans_prevenir FROM public.missions WHERE id = '${MISSION[soignant]}') AS mission_marquee,
       s.statut_compte::text AS statut_compte, s.suspension_raison, s.nb_absences_sans_prevenir_6_mois AS compteur,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('type', n.type, 'type_destinataire', n.type_destinataire, 'titre', n.titre,
                 'corps', n.corps, 'lien', n.lien) ORDER BY n.cree_le), '[]'::jsonb)
          FROM public.notifications n WHERE n.destinataire_id = s.id) AS notifications,
       (SELECT count(*)::int FROM public.journaux_audit j WHERE j.id_ressource = s.id AND j.action = 'COMPTE_SUSPENDU') AS audits_suspension,
       (SELECT count(*)::int FROM public.journaux_audit j WHERE j.id_ressource = '${MISSION[soignant]}' AND j.action = 'ADMIN_ACTION') AS audits_marquage,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('url', a.url, 'headers', a.headers, 'body', a.body) ORDER BY a.id), '[]'::jsonb)
          FROM email_suspension_banc.appels a) AS appels
  FROM public.soignants s WHERE s.id = '${soignant}';`;
}

const SUSPENDU = 'Suspension auto : 3 absences sans prévenir sur 6 mois';
const NOTIFICATION = Object.freeze({
  type: 'SYSTEM', type_destinataire: 'SOIGNANT', titre: '🚫 Compte suspendu',
  corps: 'Votre compte est suspendu suite à 3 absences sans prévenir sur 6 mois. Pour faire un recours, écrivez à bonjour@jolene.app.',
  lien: '/soignant/profil',
});
const appelAttendu = soignant => ({
  url: `${URL_BANC}/functions/v1/send-email`,
  headers: { 'Content-Type': 'application/json', apikey: CLE, Authorization: `Bearer ${CLE}` },
  body: { type: 'COMPTE_SUSPENDU', destinataire_id: soignant, data: { prenom: PRENOM[soignant], raison: 'absences_sans_prevenir', nb_absences: 3 } },
});
/** Effets métier attendus d'une troisième absence, appels mis à part (identiques avant et après la migration). */
const suspensionAttendue = { rpc_ok: true, mission_marquee: true, statut_compte: 'SUSPENDU', suspension_raison: SUSPENDU, compteur: 3,
  notifications: [NOTIFICATION], audits_suspension: 0, audits_marquage: 1 };
const sansSuspension = { rpc_ok: true, mission_marquee: true, statut_compte: 'ACTIF', suspension_raison: null, compteur: 2,
  notifications: [], audits_suspension: 0, audits_marquage: 1, appels: [] };
const dejaSuspendu = { rpc_ok: true, mission_marquee: true, statut_compte: 'SUSPENDU', suspension_raison: 'Banc : suspension antérieure',
  compteur: 3, notifications: [], audits_suspension: 0, audits_marquage: 1, appels: [] };

const ECHEC_ENVOI = `CREATE OR REPLACE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
  headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'banc : pg_net indisponible'; END $f$;`;

/** Les assertions de l'après, sur les cinq parcours ; la contre-épreuve les rejoue sur le corps LIVE d'avant. */
export async function verifierApres(lancer) {
  const trois = await lancer(parcours(S_TROIS));
  assert.deepEqual(trois.lignes[0], { ...suspensionAttendue, appels: [appelAttendu(S_TROIS)] }, 'troisième absence : un appel à send-email');
  assert.deepEqual(trois.avertissements, [], 'troisième absence : aucun avertissement');
  const deux = await lancer(parcours(S_DEUX));
  assert.deepEqual(deux.lignes[0], sansSuspension, 'deuxième absence : ni suspension ni appel');
  assert.deepEqual(deux.avertissements, []);
  const suspendu = await lancer(parcours(S_SUSPENDU));
  assert.deepEqual(suspendu.lignes[0], dejaSuspendu, 'compte déjà suspendu : ni nouvelle notification ni appel');
  assert.deepEqual(suspendu.avertissements, []);
  for (const secret of ['supabase_url', 'service_role_key']) {
    const sans = await lancer(parcours(S_TROIS, `DELETE FROM vault.secrets WHERE name = '${secret}';`));
    assert.deepEqual(sans.lignes[0], { ...suspensionAttendue, appels: [] }, `${secret} absent : aucun appel, mission et suspension enregistrées`);
    assert.deepEqual(sans.avertissements, [AVERTISSEMENT_SECRET], `${secret} absent : un avertissement`);
  }
  const vide = await lancer(parcours(S_TROIS, "UPDATE vault.secrets SET secret = '  ' WHERE name = 'supabase_url';"));
  assert.deepEqual(vide.lignes[0], { ...suspensionAttendue, appels: [] }, 'URL vide : aucun appel');
  assert.deepEqual(vide.avertissements, [AVERTISSEMENT_SECRET]);
  const echec = await lancer(parcours(S_TROIS, ECHEC_ENVOI));
  assert.deepEqual(echec.lignes[0], { ...suspensionAttendue, appels: [] }, 'échec de net.http_post : sans effet sur la transaction');
  assert.deepEqual(echec.avertissements, [AVERTISSEMENT_ECHEC], 'échec de net.http_post : un avertissement');
  for (const a of [...trois.avertissements, ...deux.avertissements, ...echec.avertissements]) {
    assert.doesNotMatch(a, /e5a15500|Banc|@|valeur-factice|invalid/, 'avertissement sans donnée personnelle ni secret');
  }
}

/** Corps, attributs et inventaire de la fonction ; `attributs` ne dépend pas du corps. */
const ETAT = `SELECT md5(p.prosrc) AS corps,
  md5(concat_ws('|', pg_get_userbyid(p.proowner), p.prolang::text, p.prosecdef::text, p.provolatile::text, p.proparallel::text,
    p.proleakproof::text, p.proisstrict::text, p.proretset::text, p.prokind::text, p.procost::text, p.prorows::text,
    format_type(p.prorettype, NULL), pg_get_function_identity_arguments(p.oid), pg_get_function_arguments(p.oid),
    coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''))) AS attributs,
  (SELECT string_agg(t.tgname || ':' || pg_get_triggerdef(t.oid), ',') FROM pg_trigger t WHERE t.tgfoid = p.oid AND NOT t.tgisinternal) AS declencheurs,
  (SELECT i.definition_md5 FROM private.security_definer_inventory i WHERE i.signature = '${INVITATION.signature}') AS inventaire_invitation,
  (SELECT i.categorie || '|' || i.justification FROM private.security_definer_inventory i WHERE i.signature = '${INVITATION.signature}') AS invitation_reste,
  (SELECT count(*)::int FROM private.security_definer_inventory i WHERE i.signature = 'fn_trg_compteur_absences_sans_prevenir()') AS lignes_fonction
  FROM pg_proc p WHERE p.oid = to_regprocedure('public.fn_trg_compteur_absences_sans_prevenir()')`;

const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'e5a15500%') AS comptes,
  (SELECT count(*)::int FROM public.soignants WHERE id::text LIKE 'e5a15500%') AS soignants,
  (SELECT count(*)::int FROM public.missions WHERE id::text LIKE 'e5a15500%') AS missions,
  (SELECT count(*)::int FROM public.notifications WHERE destinataire_id::text LIKE 'e5a15500%') AS notifications,
  (SELECT count(*)::int FROM email_suspension_banc.appels) AS appels;`;

test('e-mail de suspension automatique : muet sur le LIVE, envoyé après la migration', { timeout: 900_000 }, async () => {
  const m = await moteur();
  const { executer } = m;
  const lancer = async sql => {
    try {
      return await m.avecAvertissements(sql);
    } finally {
      await executer('ROLLBACK;').catch(() => {});
    }
  };
  const un = async sql => (await lancer(sql)).lignes[0];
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
  const avant = racineAvant(DUMP_AVANT_EMAIL_SUSPENSION);
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);
    await executer(SIMULATIONS);
    const migration = readFileSync(join(RACINE, MIGRATION), 'utf8');

    // 1. Constat sur le corps LIVE : suspension et notification posées, aucun appel, aucun avertissement.
    const etatAvant = (await executer(ETAT))[0];
    assert.equal(etatAvant.corps, CORPS.avant, 'corps LIVE du relevé');
    assert.equal(etatAvant.inventaire_invitation, '0'.repeat(32));
    assert.equal(etatAvant.lignes_fonction, 0);
    assert.match(etatAvant.declencheurs, /^trg_compteur_absences_sans_prevenir:CREATE TRIGGER trg_compteur_absences_sans_prevenir AFTER INSERT OR UPDATE OF statut, absence_sans_prevenir ON public\.missions FOR EACH ROW EXECUTE FUNCTION (public\.)?fn_trg_compteur_absences_sans_prevenir\(\)$/);
    const constat = await lancer(parcours(S_TROIS));
    assert.deepEqual(constat.lignes[0], { ...suspensionAttendue, appels: [] }, 'constat non reproduit sur le corps LIVE');
    assert.deepEqual(constat.avertissements, [], 'le corps LIVE est muet');
    // Contre-épreuve : les assertions de l'après échouent sur le corps LIVE.
    await assert.rejects(() => verifierApres(lancer), /troisième absence : un appel à send-email/);

    // 2. Préflight : refus avant toute écriture.
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION public.fn_trg_compteur_absences_sans_prevenir() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'public', 'extensions' AS $banc$ BEGIN RETURN NEW; END $banc$;
${migration}`, /EMAIL_SUSPENSION_PREFLIGHT : fn_trg_compteur_absences_sans_prevenir\(\) différente de la définition LIVE relue/);
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION public.dec_email_invitation_equipe_etab() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO '' AS $banc$ BEGIN RETURN NEW; END $banc$;
${migration}`, /EMAIL_SUSPENSION_PREFLIGHT : dec_email_invitation_equipe_etab\(\) absente ou différente du corps relu/);
    await refuse(`BEGIN;
UPDATE private.security_definer_inventory SET categorie = 'MIXTE_TENANT_ADMIN' WHERE signature = '${INVITATION.signature}';
${migration}`, /EMAIL_SUSPENSION_PREFLIGHT : dec_email_invitation_equipe_etab\(\) : catégorie d'inventaire inattendue/);
    await refuse(`BEGIN;
GRANT EXECUTE ON FUNCTION public.fn_trg_compteur_absences_sans_prevenir() TO authenticated;
${migration}`, /EMAIL_SUSPENSION_PREFLIGHT : fn_trg_compteur_absences_sans_prevenir\(\) : droits inattendus/);
    assert.deepEqual((await executer(ETAT))[0], etatAvant, 'un refus du préflight a laissé une trace');

    // Ligne d'inventaire de la fonction alignée sur le corps d'avant : suivie par la migration (transaction annulée).
    const avecLigne = await un(`BEGIN;
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
VALUES ('fn_trg_compteur_absences_sans_prevenir()', 'SERVICE_ONLY_REVOQUE', '${CORPS.avant}', 'Banc : ligne alignée', '2026-08-04T00:00:00Z');
${migration}
SELECT definition_md5 FROM private.security_definer_inventory WHERE signature = 'fn_trg_compteur_absences_sans_prevenir()';`);
    assert.deepEqual(avecLigne, { definition_md5: CORPS.apres });
    assert.deepEqual((await executer(ETAT))[0], etatAvant, 'la transaction annulée a laissé une trace');

    // 3. La migration telle quelle, puis une seconde fois (rejeu sans effet).
    await executer(migration);
    const etatApres = (await executer(ETAT))[0];
    assert.equal(etatApres.corps, CORPS.apres);
    assert.equal(etatApres.attributs, etatAvant.attributs, 'propriétaire, SECURITY DEFINER, volatilité, search_path, droits ou signature modifiés');
    assert.equal(etatApres.declencheurs, etatAvant.declencheurs, 'déclencheur modifié');
    assert.equal(etatApres.inventaire_invitation, INVITATION.corps, 'ligne d\'inventaire de l\'invitation réalignée sur md5(prosrc)');
    assert.equal(etatApres.invitation_reste, etatAvant.invitation_reste, 'catégorie et justification inchangées');
    assert.equal(etatApres.lignes_fonction, 0, 'aucune ligne d\'inventaire créée');
    await executer(migration);
    const etatRejeu = (await executer(ETAT))[0];
    assert.deepEqual({ ...etatRejeu }, { ...etatApres }, 'le rejeu a modifié un objet');

    // 4. Les parcours de l'après.
    await verifierApres(lancer);

    // 5. Retour arrière : la définition d'avant s'exécute telle quelle et rend le corps de départ (annulé).
    const retour = await un(`BEGIN;
${readFileSync(join(RACINE, AVANT), 'utf8')}
SELECT md5(prosrc) AS corps FROM pg_proc WHERE oid = to_regprocedure('public.fn_trg_compteur_absences_sans_prevenir()');`);
    assert.deepEqual(retour, { corps: CORPS.avant }, 'le retour arrière ne rend pas le corps de départ');
    assert.deepEqual((await executer(ETAT))[0], etatRejeu, 'le retour arrière annulé a laissé une trace');

    assert.deepEqual((await executer(RESIDUS))[0], { comptes: 0, soignants: 0, missions: 0, notifications: 0, appels: 0 });
    console.log('Banc suspension : constat muet reproduit avant et contre-épreuve, préflight refusé quatre fois, migration et rejeu, '
      + 'troisième absence (un appel), deuxième absence et compte déjà suspendu (aucun), secret absent ou envoi en échec '
      + '(avertissement, suspension conservée), retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
