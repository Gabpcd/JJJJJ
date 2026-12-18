// Purge des empreintes du formulaire de contact (migration 20261223090000) — preuve en exécution.
//
// Base dédiée, schéma minimal : public.rate_limits (colonnes de supabase/schema/public.sql) et un substitut de pg_cron
// (schéma cron, table cron.job, cron.schedule / unschedule / alter_job avec les mêmes paramètres nommés, ligne
// pg_extension « pg_cron »). Aucun PostgreSQL de la CI ni PGlite ne charge le vrai pg_cron : le substitut porte l'état
// de la tâche, la commande est exécutée telle que la tâche la porte (EXECUTE de cron.job.command).
//
// Prouvé ici :
//   1. préflight : tâche absente, en double, horaire ou commande différents de ceux de 20261220090000 → refus
//      PURGE_EMPREINTES_CONTACT_PREFLIGHT, tâche inchangée ;
//   2. état de départ posé par le bloc pg_cron de 20261220090000 lui-même (extrait du fichier), puis la migration :
//      même tâche (identifiant, nom, horaire, état actif), nouvelle commande ; rejeu sans effet ;
//   3. commande de la tâche : lignes edge_contact_email et edge_contact_ip de 21 h gardées, de 22 h 01 supprimées ;
//      autre clé de 24 h gardée, de 25 h 01 supprimée ;
//   4. tâche inactive : reste inactive ; sans pg_cron (branches preview) : aucune action, aucune erreur.
//
// Non prouvé ici : le vrai pg_cron (passages réels à :15), la production (relue après déploiement).
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/purge-empreintes-contact.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { moteurPglite, moteurPsql, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';

export const MIGRATION = 'supabase/migrations/20261223090000_purge_empreintes_contact.sql';
const PRECEDENTE = 'supabase/migrations/20261220090000_missions_contrats_ecritures_serveur.sql';
export const BASE_CI = 'purge_empreintes_banc';
const OID_EXTENSION = 987654;

const sql = readFileSync(join(RACINE, MIGRATION), 'utf8');
const precedente = readFileSync(join(RACINE, PRECEDENTE), 'utf8');
const debut = precedente.indexOf('DO $nettoyage_rate_limits_cron$');
const fin = precedente.indexOf('$nettoyage_rate_limits_cron$;', debut + 10);
assert.ok(debut > 0 && fin > debut, 'bloc pg_cron de 20261220090000 introuvable');
const BLOC_PRECEDENT = precedente.slice(debut, fin + '$nettoyage_rate_limits_cron$;'.length);

const COMMANDE_AVANT = "DELETE FROM public.rate_limits WHERE premiere_tentative < now() - interval '25 hours'";
const COMMANDE_APRES = "DELETE FROM public.rate_limits WHERE premiere_tentative < now() - CASE WHEN action IN ('edge_contact_email', 'edge_contact_ip') THEN interval '22 hours' ELSE interval '25 hours' END";

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

const SOCLE = `
DROP SCHEMA IF EXISTS cron CASCADE;
DELETE FROM pg_catalog.pg_extension WHERE oid = ${OID_EXTENSION};
DROP TABLE IF EXISTS public.rate_limits;
CREATE TABLE public.rate_limits (
  id uuid DEFAULT gen_random_uuid() NOT NULL, cle text NOT NULL, action text NOT NULL, tentatives integer DEFAULT 1,
  premiere_tentative timestamptz DEFAULT now(), derniere_tentative timestamptz DEFAULT now());
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, schedule text NOT NULL, command text NOT NULL,
  jobname text, active boolean NOT NULL DEFAULT true);
CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS $f$
  INSERT INTO cron.job (jobname, schedule, command) VALUES (job_name, schedule, command) RETURNING jobid $f$;
CREATE FUNCTION cron.unschedule(job_id bigint) RETURNS boolean LANGUAGE sql AS $f$
  WITH d AS (DELETE FROM cron.job WHERE jobid = job_id RETURNING 1) SELECT EXISTS (SELECT 1 FROM d) $f$;
CREATE FUNCTION cron.alter_job(job_id bigint, schedule text DEFAULT NULL, command text DEFAULT NULL,
  database text DEFAULT NULL, username text DEFAULT NULL, active boolean DEFAULT NULL) RETURNS void LANGUAGE sql AS $f$
  UPDATE cron.job SET schedule = coalesce(alter_job.schedule, job.schedule), command = coalesce(alter_job.command, job.command),
    active = coalesce(alter_job.active, job.active) WHERE jobid = job_id $f$;
INSERT INTO pg_catalog.pg_extension (oid, extname, extowner, extnamespace, extrelocatable, extversion)
VALUES (${OID_EXTENSION}, 'pg_cron', (SELECT oid FROM pg_roles WHERE rolname = current_user), 'cron'::regnamespace, false, '1.6');
`;

const tache = async m => m.executer(`SELECT jobid::text AS jobid, jobname, schedule, command, active FROM cron.job WHERE jobname = 'nettoyage-rate-limits' ORDER BY jobid`);
const refus = async (m, texte) => {
  await assert.rejects(m.executer(texte), /PURGE_EMPREINTES_CONTACT_PREFLIGHT/);
};

let m;
test.before(async () => { m = await moteur(); });
test.after(async () => {
  if (!m) return;
  await m.executer(`DROP SCHEMA IF EXISTS cron CASCADE; DELETE FROM pg_catalog.pg_extension WHERE oid = ${OID_EXTENSION}; DROP TABLE IF EXISTS public.rate_limits;`);
  const residus = await m.executer(`SELECT count(*)::int AS n FROM pg_catalog.pg_extension WHERE oid = ${OID_EXTENSION}`);
  assert.equal(residus[0].n, 0, 'aucun résidu');
  await m.fermer();
});

test('préflight : tâche absente, en double, horaire ou commande inattendus → refus, rien d\'écrit', async () => {
  await m.executer(SOCLE);
  await refus(m, sql);
  assert.deepEqual(await tache(m), []);

  await m.executer(`SELECT cron.schedule('nettoyage-rate-limits', '15 * * * *', $c$${COMMANDE_AVANT}$c$);
    SELECT cron.schedule('nettoyage-rate-limits', '15 * * * *', $c$${COMMANDE_AVANT}$c$);`);
  await refus(m, sql);
  assert.equal((await tache(m)).length, 2);

  await m.executer(SOCLE);
  await m.executer(`SELECT cron.schedule('nettoyage-rate-limits', '0 * * * *', $c$${COMMANDE_AVANT}$c$);`);
  await refus(m, sql);
  assert.equal((await tache(m))[0].schedule, '0 * * * *');

  await m.executer(SOCLE);
  const autre = "DELETE FROM public.rate_limits WHERE premiere_tentative < now() - interval '1 hour'";
  await m.executer(`SELECT cron.schedule('nettoyage-rate-limits', '15 * * * *', $c$${autre}$c$);`);
  await refus(m, sql);
  assert.equal((await tache(m))[0].command, autre);
});

test('état posé par 20261220090000, migration, rejeu : même tâche, nouvelle commande', async () => {
  await m.executer(SOCLE);
  // Une autre tâche active : la tâche de nettoyage est créée active par 20261220090000.
  await m.executer(`SELECT cron.schedule('autre-tache', '0 3 * * *', 'SELECT 1');`);
  await m.executer(BLOC_PRECEDENT);
  const avant = await tache(m);
  assert.equal(avant.length, 1);
  assert.deepEqual({ ...avant[0], jobid: undefined }, { jobid: undefined, jobname: 'nettoyage-rate-limits', schedule: '15 * * * *', command: COMMANDE_AVANT, active: true });

  await m.executer(sql);
  const apres = await tache(m);
  assert.deepEqual(apres, [{ ...avant[0], command: COMMANDE_APRES }]);

  await m.executer(sql); // rejeu
  assert.deepEqual(await tache(m), apres);
  const autres = await m.executer(`SELECT jobname, command FROM cron.job WHERE jobname <> 'nettoyage-rate-limits'`);
  assert.deepEqual(autres, [{ jobname: 'autre-tache', command: 'SELECT 1' }]);
});

test('commande de la tâche : 22 h pour les deux clés du formulaire, 25 h pour les autres', async () => {
  await m.executer(SOCLE);
  await m.executer(`SELECT cron.schedule('autre-tache', '0 3 * * *', 'SELECT 1');`);
  await m.executer(BLOC_PRECEDENT);
  await m.executer(sql);
  const lignes = [
    ['email-21h', 'edge_contact_email', "21 hours"], ['email-22h01', 'edge_contact_email', "22 hours 1 minute"],
    ['ip-21h', 'edge_contact_ip', "21 hours"], ['ip-22h01', 'edge_contact_ip', "22 hours 1 minute"],
    ['autre-24h', 'edge_send_email', "24 hours"], ['autre-25h01', 'edge_send_email', "25 hours 1 minute"],
  ];
  await m.executer(`INSERT INTO public.rate_limits (cle, action, premiere_tentative, derniere_tentative) VALUES
    ${lignes.map(([c, a, age]) => `('${c}', '${a}', now() - interval '${age}', now() - interval '${age}')`).join(',\n    ')};`);
  await m.executer(`DO $passage$ BEGIN EXECUTE (SELECT command FROM cron.job WHERE jobname = 'nettoyage-rate-limits'); END $passage$;`);
  const restantes = (await m.executer(`SELECT cle FROM public.rate_limits ORDER BY cle`)).map(r => r.cle);
  assert.deepEqual(restantes, ['autre-24h', 'email-21h', 'ip-21h']);
});

test('tâche inactive reste inactive ; sans pg_cron, aucune action', async () => {
  await m.executer(SOCLE);
  await m.executer(BLOC_PRECEDENT); // aucune autre tâche active : créée inactive
  const avant = await tache(m);
  assert.equal(avant[0].active, false);
  await m.executer(sql);
  assert.deepEqual(await tache(m), [{ ...avant[0], command: COMMANDE_APRES }]);

  await m.executer(SOCLE);
  await m.executer(`DELETE FROM pg_catalog.pg_extension WHERE oid = ${OID_EXTENSION};`);
  await m.executer(sql); // ni préflight ni écriture : la garde sort avant
  assert.deepEqual(await tache(m), []);
});
