#!/usr/bin/env node
/**
 * Banc SQL local de la cohorte STAGING du lot 5 (`staging-lot5-fixture.mjs`) : exécute TOUT le SQL que le script
 * génère sur une vraie base PostgreSQL chargée avec le schéma du dépôt, sans réseau ni projet Supabase.
 *
 * Pourquoi (premier run STAGING, 25/11/2026) : deux défauts n'apparaissaient qu'à l'exécution — un type
 * (`uuid = uuid[]` sur `ANY(sous-requête)`) et un déclencheur (`trg_zz_geler_mission` régénère le code de pointage à
 * l'assignation). Aucun test sur transport simulé ne pouvait les voir.
 *
 * Ce que fait le banc :
 *   1. socle Supabase minimal : rôles `anon`, `authenticated`, `service_role` ; schémas `auth` (table `users`,
 *      `auth.uid()`, `auth.role()`, `auth.jwt()` lus dans `request.jwt.claim*`), `extensions` (pgcrypto, uuid-ossp,
 *      pg_trgm), `net` (`http_post` sans effet), `vault` (`decrypted_secrets` vide), `cron` (tables et `schedule`
 *      sans effet), `storage` ;
 *   2. `supabase/schema/public.sql` instruction par instruction (corps de fonction non validés à la création, comme le
 *      dump l'impose), puis la dernière définition de chaque fonction `private.*` qu'il référence, relue dans
 *      `supabase/migrations/` ; les instructions qui échouent faute d'objet hors du dépôt sont comptées, jamais
 *      ignorées en silence : le banc exige que toutes les tables et fonctions touchées par la cohorte soient chargées ;
 *      enfin les lignes de `parametres_systeme` sans lesquelles un verrou du dump refuse tout (`PARAMETRES_REQUIS`),
 *      relues dans la migration qui les pose ;
 *   3. le parcours complet de la cohorte avec le SQL EXACT du script : préparation (déclencheurs réels), candidature et
 *      scans sous JWT simulé, relectures, résidus, nettoyage par graphe, compte final à 0 ; puis une cohorte PARTIELLE
 *      (comptes Auth seuls, comme après l'échec du premier run) retrouvée par étiquette et nettoyée ; enfin une cohorte
 *      dont M2 porte un bulletin de paie (table non supprimable) : résidu compté, conservé avec ses parents, reste supprimé.
 *
 * Moteurs : PGlite (local, `--pglite <dossier node_modules>`) ou PostgreSQL 17 éphémère de la CI (`psql`, voir
 * `tests/postgres/staging-lot5-fixture.pg17.mjs`). Aide au développement et garde de CI : la preuve d'intégration
 * reste le workflow `ios-swift-lot5-staging.yml` sur le STAGING.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  manifeste, sqlPreparer, sqlCode, sqlCandidature, sqlPresence, sqlVerifier, sqlNettoyer, sqlCompter, sqlResidus,
  sqlRetrouverRun, cibleDepuisRecherche, lireResidus, totalMarques, GRAPHE_NETTOYAGE, lireGraphe, KIND,
  controlerSessionEtablissement, chargeRefusTaux, messageTauxMinimum, sqlCompterRefusTaux, CLE_TAUX_MINIMUM,
  sqlJournalSession, validerJournalSession, versionAgentIosDuDepot, AGENT_IOS,
} from './staging-lot5-fixture.mjs';

/** Littéral SQL d'un argument nommé (charge JSON du natif) : `NULL`, nombre, booléen, texte, ou `jsonb`. */
const litteral = v => (v === null ? 'NULL' : typeof v === 'number' || typeof v === 'boolean' ? String(v)
  : typeof v === 'string' ? `'${v.replaceAll("'", "''")}'` : `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`);
const appelNomme = (fonction, params) => `SELECT public.${fonction}(${Object.entries(params)
  .map(([k, v]) => `${k} => ${litteral(v)}`).join(', ')})::text AS r;`;

export const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Découpe un script SQL en instructions (guillemets, identifiants, dollar-quotes et commentaires respectés). */
export function decouper(sql) {
  const sortie = [];
  let debut = 0, i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (c === '-' && sql[i + 1] === '-') { const fin = sql.indexOf('\n', i); i = fin < 0 ? n : fin + 1; continue; }
    if (c === '/' && sql[i + 1] === '*') { const fin = sql.indexOf('*/', i + 2); i = fin < 0 ? n : fin + 2; continue; }
    if (c === "'") { i += 1; while (i < n) { if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue; } break; } i += 1; } i += 1; continue; }
    if (c === '"') { const fin = sql.indexOf('"', i + 1); i = fin < 0 ? n : fin + 1; continue; }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 64));
      if (m) { const fin = sql.indexOf(m[0], i + m[0].length); i = fin < 0 ? n : fin + m[0].length; continue; }
    }
    if (c === ';') { const s = sql.slice(debut, i + 1).trim(); if (s.replace(/;$/, '').trim()) sortie.push(s); debut = i + 1; }
    i += 1;
  }
  const reste = sql.slice(debut).trim();
  if (reste) sortie.push(reste);
  return sortie;
}

/** Socle Supabase minimal, sans aucun objet de `public`. */
export const SOCLE = `
DO $r$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'supabase_admin') THEN CREATE ROLE supabase_admin NOLOGIN; END IF;
END $r$;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS private;
CREATE SCHEMA IF NOT EXISTS net;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE SCHEMA IF NOT EXISTS cron;
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY, instance_id uuid, aud text, role text, email text, phone text, encrypted_password text,
  email_confirmed_at timestamptz, phone_confirmed_at timestamptz, last_sign_in_at timestamptz,
  raw_app_meta_data jsonb DEFAULT '{}'::jsonb, raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), banned_until timestamptz,
  deleted_at timestamptz, is_anonymous boolean DEFAULT false, is_sso_user boolean DEFAULT false);
CREATE TABLE IF NOT EXISTS auth.sessions (id uuid PRIMARY KEY, user_id uuid, created_at timestamptz);
CREATE TABLE IF NOT EXISTS auth.identities (id uuid PRIMARY KEY, user_id uuid);
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $f$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), auth.jwt()->>'sub'), '')::uuid $f$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), auth.jwt()->>'role') $f$;
CREATE OR REPLACE FUNCTION auth.email() RETURNS text LANGUAGE sql STABLE AS $f$ SELECT auth.jwt()->>'email' $f$;
CREATE OR REPLACE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
  headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE sql AS $f$ SELECT 0::bigint $f$;
CREATE TABLE IF NOT EXISTS net._http_response (id bigint, status_code integer, created timestamptz, content text, error_msg text);
CREATE TABLE IF NOT EXISTS vault.secrets (name text, secret text);
CREATE OR REPLACE VIEW vault.decrypted_secrets AS SELECT name, secret AS decrypted_secret FROM vault.secrets;
CREATE TABLE IF NOT EXISTS cron.job (jobid bigint, jobname text, schedule text, command text, active boolean);
CREATE TABLE IF NOT EXISTS cron.job_run_details (jobid bigint, status text, start_time timestamptz, end_time timestamptz, return_message text);
CREATE OR REPLACE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $f$ SELECT 0::bigint $f$;
CREATE OR REPLACE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS $f$ SELECT true $f$;
CREATE TABLE IF NOT EXISTS storage.objects (id uuid, bucket_id text, name text);
GRANT USAGE ON SCHEMA auth, extensions, public, private TO anon, authenticated, service_role;
`;

/** Tables et fonctions sans lesquelles le parcours ne prouve rien : leur absence fait échouer le banc. */
export const REQUIS = {
  tables: ['etablissements', 'soignants', 'missions', 'mission_creneaux', 'candidatures', 'contrats_mission', 'presences',
    'scans_pointage', 'notifications', 'preferences_notifications', 'documents_soignants', 'paiements_escrow',
    'escrow_release_queue', 'notations_missions', 'email_queue', 'membres_etablissement', 'journaux_audit'],
  fonctions: ['fn_test_update_mission', 'fn_blocage_publication_etab', 'fn_postuler_mission', 'fn_scanner_code_pointage',
    'fn_geler_mission_a_assignation', 'dec_proteger_mission_soignant', 'fn_audit_connexion', 'mon_role'],
};

/** Instruction sans ses commentaires de tête. */
const sansCommentairesDeTete = instr => instr.replace(/^(?:\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*/, '');

/**
 * Objets du schéma `private` relus dans les migrations du dépôt (le dump ne couvre que `public`) : tables, types,
 * séquences, index et ALTER TABLE dans l'ordre des migrations, puis la DERNIÈRE définition de chaque fonction.
 */
export function objetsPrives(racine = RACINE) {
  const structure = [];
  const fonctions = new Map();
  const dossier = join(racine, 'supabase/migrations');
  for (const fichier of readdirSync(dossier).filter(f => f.endsWith('.sql')).sort()) {
    for (const brute of decouper(readFileSync(join(dossier, fichier), 'utf8'))) {
      const instr = sansCommentairesDeTete(brute);
      const f = /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+"?private"?\."?([a-z0-9_]+)"?\s*\(/i.exec(instr);
      if (f) { fonctions.set(f[1], instr.replace(/^CREATE\s+FUNCTION/i, 'CREATE OR REPLACE FUNCTION')); continue; }
      if (/^(?:CREATE\s+(?:TABLE|TYPE|SEQUENCE|(?:UNIQUE\s+)?INDEX)\b[^;(]*?\bprivate\.|ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?private\.)/i.test(instr)) {
        structure.push(instr);
      }
    }
  }
  return { structure, fonctions: [...fonctions.values()] };
}

/**
 * Paramètres sans lesquels un verrou du dump refuse toute écriture (fail-closed) : le dump ne porte pas de données,
 * la ligne est relue dans la migration qui la pose (dernière insertion de la clé), jamais recopiée ici. Exemple :
 * `taux_horaire_minimum_salarie`, sans lequel les déclencheurs `trg_zz_taux_minimum_salarie_*` (migration
 * 20261125120000, entrés au dump au re-baseline du 25/11/2026) refusent toute mission SALARIE ou TOUS.
 */
export const PARAMETRES_REQUIS = ['taux_horaire_minimum_salarie'];

/** Tuple de VALUES dont la première valeur est `cle` (colonne `cle` en tête de la liste des colonnes). */
export const tupleDeCle = cle => new RegExp(`^INSERT\\s+INTO\\s+(?:"?public"?\\.)?"?parametres_systeme"?\\s*\\(\\s*"?cle"?\\s*,[\\s\\S]*?(?:\\bVALUES\\s*|\\)\\s*,\\s*)\\(\\s*'${cle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'\\s*,`, 'i');

export function parametresRequis(racine = RACINE, cles = PARAMETRES_REQUIS) {
  const trouves = new Map();
  const dossier = join(racine, 'supabase/migrations');
  for (const fichier of readdirSync(dossier).filter(f => f.endsWith('.sql')).sort()) {
    for (const brute of decouper(readFileSync(join(dossier, fichier), 'utf8'))) {
      const instr = sansCommentairesDeTete(brute);
      if (!/^INSERT\s+INTO\s+(?:"?public"?\.)?"?parametres_systeme"?\s*\(/i.test(instr)) continue;
      // Strict (revue de #1193, m3) : la clé doit ouvrir un tuple de VALUES (première valeur, après `VALUES` ou `),`),
      // jamais une occurrence quelconque entre apostrophes (description d'un autre paramètre, par exemple).
      for (const cle of cles) if (tupleDeCle(cle).test(instr)) trouves.set(cle, instr);
    }
  }
  const absents = cles.filter(c => !trouves.has(c));
  if (absents.length) throw new Error(`Banc L5 : paramètre(s) requis introuvable(s) dans supabase/migrations : ${absents.join(', ')}`);
  return [...trouves.values()];
}

/**
 * Charge le schéma : `executer(sql)` lève sur une erreur. Rend le nombre d'instructions et les échecs (par motif).
 */
export async function charger(executer, { racine = RACINE, journal = () => {}, lot } = {}) {
  const dump = decouper(readFileSync(join(racine, 'supabase/schema/public.sql'), 'utf8'))
    .filter(s => !/^SELECT pg_catalog\.set_config\('search_path'/.test(s));
  const prives = objetsPrives(racine);
  // Ordre : socle, `private` (avant le dump : types et tables dont public dépend), le dump, puis `private` de nouveau
  // (objets qui dépendent de public) ; corps de fonction non validés à la création, comme le dump l'impose.
  const instructions = [...decouper(SOCLE), 'SET check_function_bodies = false', 'SET search_path = public, extensions',
    ...prives.structure, ...prives.fonctions, ...dump, ...prives.structure, ...prives.fonctions,
    ...parametresRequis(racine), 'RESET check_function_bodies', 'SET search_path = public, extensions'];
  const executerLot = lot ?? (async liste => {
    const echecs = [];
    let passe = 0;
    for (const instr of liste) {
      try { await executer(instr); passe += 1; } catch (e) { echecs.push(String(e?.message ?? e).slice(0, 200)); }
    }
    return { passe, echecs };
  });
  const { passe, echecs } = await executerLot(instructions);
  journal(`schéma chargé : ${instructions.length} instruction(s), ${passe} exécutée(s), ${echecs.length} en échec `
    + '(objets hors du dépôt, ou objets `private` rejoués avant leurs dépendances puis rechargés)');
  const requis = [...REQUIS.tables.map(t => `public.${t}`), ...lireGraphe(GRAPHE_NETTOYAGE).map(t => `public.${t.table}`)];
  const [verif] = await executer(`SELECT
    (SELECT coalesce(json_agg(t), '[]') FROM unnest(ARRAY[${requis.map(t => `'${t}'`).join(', ')}]) t WHERE to_regclass(t) IS NULL) AS tables,
    (SELECT coalesce(json_agg(f), '[]') FROM unnest(ARRAY[${REQUIS.fonctions.map(f => `'${f}'`).join(', ')}]) f
       WHERE NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = f)) AS fonctions,
    (SELECT coalesce(json_agg(c), '[]') FROM unnest(ARRAY[${PARAMETRES_REQUIS.map(c => `'${c}'`).join(', ')}]::text[]) c
       WHERE NOT EXISTS (SELECT 1 FROM public.parametres_systeme p WHERE p.cle = c)) AS parametres;`);
  const lire = v => (typeof v === 'string' ? JSON.parse(v) : v) ?? [];
  const manquants = [...lire(verif?.tables), ...lire(verif?.fonctions).map(f => `${f}()`),
    ...lire(verif?.parametres).map(c => `parametres_systeme.${c}`)];
  if (manquants.length) throw new Error(`Banc L5 : objets requis non chargés : ${manquants.join(', ')}`);
  return { instructions: instructions.length, passe, echecs };
}

/** Exécute une requête en contexte utilisateur simulé (JWT `authenticated`), dans une transaction annulée ou validée. */
const sousJwt = (sub, sql) => `BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${sub}', true), set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"${sub}","role":"authenticated"}', true);
${sql}
COMMIT;`;

/**
 * Rôle `authenticated` et JWT simulé, au niveau de la session (pas d'une transaction) : la requête qui suit est
 * validée tout de suite (une écriture RPC reste écrite) et ses lignes sont relues ; `FIN_UTILISATEUR` rétablit le rôle
 * de connexion. Même effet sur PGlite (session persistante) et sur psql (une session par étape).
 */
const commeUtilisateur = sub => `SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '${sub}', false), set_config('request.jwt.claim.role', 'authenticated', false),
  set_config('request.jwt.claims', '{"sub":"${sub}","role":"authenticated"}', false);`;
const FIN_UTILISATEUR = `RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', '', false),
  set_config('request.jwt.claims', '', false);`;

/** Comptes Auth du run tels que l'API d'administration les crée (`preparer`). */
const sqlAuth = m => [['etablissement', 'ETABLISSEMENT'], ['soignant', 'SOIGNANT']].map(([qui, role]) =>
  `INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, role, aud)
   VALUES ('${m[qui].id}', '${m[qui].email}', now(), '${JSON.stringify({ role, est_compte_test: true, is_test_playwright: true,
     load_fixture_kind: KIND, load_fixture_run: m.runId })}'::jsonb, 'authenticated', 'authenticated');`).join('\n');

/**
 * Parcours complet. `executer(sql)` rend les lignes de la dernière instruction. Chaque étape est le SQL EXACT du script
 * (préparation, relectures, résidus, nettoyage, compte, recherche par étiquette) ; seules les étapes jouées côté
 * client par le script (API Auth, RPC sous JWT) sont reproduites ici en SQL.
 */
export async function parcours(executer, { journal = () => {}, maintenant = new Date() } = {}) {
  const etapes = [];
  const pas = async (nom, sql) => {
    try {
      const lignes = await executer(sql);
      etapes.push({ nom, ok: true });
      return lignes;
    } catch (e) {
      etapes.push({ nom, ok: false, erreur: String(e?.message ?? e) });
      throw new Error(`Banc L5, étape « ${nom} » : ${String(e?.message ?? e)}`);
    }
  };

  // 1. Cohorte complète.
  const m = manifeste(`banc-${maintenant.getTime().toString(36)}`, maintenant);
  await pas('comptes Auth', sqlAuth(m));
  const [prep] = await pas('préparation (sqlPreparer)', sqlPreparer(m));
  if (prep?.prepare !== true) throw new Error('Banc L5 : préparation non confirmée.');
  // Pré-vol de la session établissement (second parcours STAGING) : les trois lectures de SessionController sous le
  // rôle `authenticated` et le JWT d'E1 (revue de #1187, m5 : GRANT du dump réellement éprouvés, plus de superutilisateur),
  // contrôlées par la même fonction que le script.
  const [session] = await pas('session établissement d E1 (pré-vol, rôle authenticated)', `${commeUtilisateur(m.etablissement.id)}
  SELECT public.fn_get_my_role() AS role, public.fn_mes_permissions_etab(NULL) AS permissions,
    public.fn_mon_etablissement_complet() AS profil;`);
  await pas('fin du rôle authenticated (pré-vol)', FIN_UTILISATEUR);
  const lire = v => (typeof v === 'string' ? JSON.parse(v) : v);
  controlerSessionEtablissement(m, { role: { corps: lire(session?.role) }, permissions: { corps: lire(session?.permissions) },
    profil: { corps: lire(session?.profil) } }, 'banc');
  // Suivi de #1188 : même preuve que le script (prouverRefusTauxMinimum), sur le schéma du dépôt. Plancher annoncé et lu
  // sous le JWT d'E1, création SALARIE à un centime sous le plancher refusée à la validation de la transaction (verrou
  // différé), message validé exact, 0 mission à l'intitulé du run.
  // Lecture au niveau de la session (comme le pré-vol) : la ligne lue est celle de la DERNIÈRE instruction, ce que
  // les deux moteurs rendent (psql ne relit que la dernière ; un `COMMIT` final ne rendrait aucune ligne).
  const [plancher] = await pas('plancher annoncé et lu sous le JWT d E1 (rôle authenticated)', `${commeUtilisateur(m.etablissement.id)}
  SELECT public.fn_param_bool('${CLE_TAUX_MINIMUM}', false) AS annonce, public.fn_taux_horaire_minimum_salarie()::text AS minimum;`);
  await pas('fin du rôle authenticated (plancher)', FIN_UTILISATEUR);
  if (plancher?.annonce !== true || !(Number(plancher?.minimum) > 0)) {
    throw new Error(`Banc L5 : plancher du taux non annoncé ou illisible (${JSON.stringify(plancher)}).`);
  }
  const minimum = Number(plancher.minimum);
  const tauxRefuse = Math.round((minimum - 0.01) * 100) / 100;
  let refus = null;
  try {
    await executer(sousJwt(m.etablissement.id, appelNomme('fn_creer_mission_multi_jours_v4', chargeRefusTaux(m, tauxRefuse))));
  } catch (e) {
    refus = String(e?.message ?? e);
    await executer('ROLLBACK;').catch(() => {});
  }
  if (!refus?.includes(messageTauxMinimum(minimum))) {
    etapes.push({ nom: 'refus du plancher du taux (fn_creer_mission_multi_jours_v4 sous JWT)', ok: false, erreur: refus });
    throw new Error(`Banc L5 : ${tauxRefuse} €/h non refusé avec « ${messageTauxMinimum(minimum)} » (${refus ?? 'aucune erreur'}).`);
  }
  etapes.push({ nom: 'refus du plancher du taux (fn_creer_mission_multi_jours_v4 sous JWT)', ok: true });
  const [fuite] = await pas('aucune mission créée par le refus du plancher', sqlCompterRefusTaux(m));
  if (fuite?.n !== 0) throw new Error(`Banc L5 : ${fuite?.n} mission(s) créée(s) malgré le refus du plancher.`);
  journal(`plancher du taux : ${tauxRefuse.toFixed(2).replace('.', ',')} €/h refusé (« ${messageTauxMinimum(minimum)} »), 0 mission créée`);
  await pas('candidature de S1 (fn_postuler_mission sous JWT)', sousJwt(m.soignant.id,
    `SELECT public.fn_postuler_mission('${m.m1.id}'::uuid, '${m.marker}', 'SALARIE');`));
  const candidatures = await pas('relecture de la candidature (sqlCandidature)', sqlCandidature(m));
  if (candidatures.length !== 1 || candidatures[0].statut !== 'EN_ATTENTE') {
    throw new Error(`Banc L5 : candidature EN_ATTENTE attendue, relu ${JSON.stringify(candidatures)}.`);
  }
  m.candidatureId = candidatures[0].id;
  // Acceptation par E1 telle que l'app l'envoie (SupabaseEtabCandidaturesGateway : créneaux relus tels quels, D26),
  // sous le rôle `authenticated` (revue de #1187, m5) : documents du salarié, passerelle de paiement
  // (FACTURE_MENSUELLE), planning, contrat créé. Les créneaux sont relus avant, hors du rôle, comme une lecture préalable.
  const [creneaux] = await pas('créneaux de M1 relus (banc)', `SELECT coalesce(jsonb_agg(jsonb_build_object('debut',
    to_jsonb(c.debut) #>> '{}', 'fin', to_jsonb(c.fin) #>> '{}') ORDER BY c.debut), '[]'::jsonb) AS liste
    FROM public.mission_creneaux c WHERE c.mission_id = '${m.m1.id}' AND c.type_creneau = 'PREVISIONNEL';`);
  const liste = JSON.stringify(typeof creneaux?.liste === 'string' ? JSON.parse(creneaux.liste) : creneaux?.liste).replaceAll("'", "''");
  const [acceptation] = await pas('acceptation de la candidature par E1 (fn_traiter_candidature_planning_v1, rôle authenticated)',
    `${commeUtilisateur(m.etablissement.id)}
  SELECT public.fn_traiter_candidature_planning_v1('${m.candidatureId}'::uuid, 'ACCEPTEE', '${liste}'::jsonb, NULL) AS r;`);
  await pas('fin du rôle authenticated (acceptation)', FIN_UTILISATEUR);
  const issue = typeof acceptation?.r === 'string' ? JSON.parse(acceptation.r) : acceptation?.r;
  if (!issue || issue.success === false || issue.error) {
    throw new Error(`Banc L5 : acceptation refusée par le serveur : ${JSON.stringify(issue)}.`);
  }
  const [code] = await pas('code de pointage (sqlCode)', sqlCode(m));
  if (!/^\d{6}$/.test(code?.code ?? '') || code.statut !== 'ASSIGNEE' || code.prochain_type_scan !== 'OUVERTURE') {
    throw new Error(`Banc L5 : M2 non prête au pointage (${JSON.stringify({ ...code, code: code?.code ? 'six chiffres ?' : null })}).`);
  }
  await pas('scan d arrivée de S1 (fn_scanner_code_pointage sous JWT)', sousJwt(m.soignant.id,
    `SELECT public.fn_scanner_code_pointage('${code.code}', '{"id_terminal":"banc-l5"}'::jsonb);`));
  // L'anti-rejeu serveur exige deux minutes entre deux scans : le banc recule l'horodatage du premier (banc seul).
  await pas('recul du premier scan (banc)', `UPDATE public.scans_pointage SET scanne_le = scanne_le - interval '3 minutes'
    WHERE mission_id = '${m.m2.id}';`);
  const [milieu] = await pas('code après l arrivée (sqlCode)', sqlCode(m));
  if (milieu?.prochain_type_scan !== 'FERMETURE') throw new Error('Banc L5 : arrivée non relue.');
  await pas('scan de départ de S1 (fn_scanner_code_pointage sous JWT)', sousJwt(m.soignant.id,
    `SELECT public.fn_scanner_code_pointage('${milieu.code}', '{"id_terminal":"banc-l5"}'::jsonb);`));
  const presences = await pas('présence de S1 (sqlPresence)', sqlPresence(m));
  if (presences.length !== 1 || presences[0].arrivee !== true || presences[0].depart !== true) {
    throw new Error(`Banc L5 : présence attendue, relu ${JSON.stringify(presences)}.`);
  }
  m.presenceId = presences[0].id;
  const [relu] = await pas('relectures (sqlVerifier)', sqlVerifier(m));
  for (const [cle, attendu] of [['candidature_statut', 'ACCEPTEE'], ['candidature_traitee', true], ['m1_statut', 'ASSIGNEE'],
    ['m1_assignee_s1', true], ['m2_contrat_statut', 'SIGNE_COMPLET']]) {
    if (relu?.[cle] !== attendu) throw new Error(`Banc L5 : relecture ${cle} = ${JSON.stringify(relu?.[cle])}, attendu ${attendu}.`);
  }
  if (!(relu?.m1_contrats >= 1)) throw new Error(`Banc L5 : aucun contrat créé pour M1 par l'acceptation.`);
  for (const cle of ['escrow', 'escrow_file', 'emails_cohorte', 'canaux_ouverts']) {
    if (relu?.[cle] !== 0) throw new Error(`Banc L5 : relecture ${cle} = ${relu?.[cle]}, attendu 0.`);
  }
  // Journal de session (preuve de journalisation de l'app iOS, LOT7.md §6) : `fn_audit_connexion` appelée sous le JWT
  // d'E1 avec l'en-tête `User-Agent` que pose l'app (`request.headers`, comme PostgREST), une connexion puis une
  // déconnexion ; journal relu par le SQL EXACT du script et validé par la même fonction. Les lignes restent
  // (`journaux_audit` est immuable) ; l'acteur est l'E1 de ce banc, neuf à chaque parcours.
  const version = versionAgentIosDuDepot();
  const [audit] = await pas('journal de session d E1 (fn_audit_connexion sous JWT, en-tête User-Agent de l app)',
    `${commeUtilisateur(m.etablissement.id)}
  SELECT set_config('request.headers', '{"user-agent":"${AGENT_IOS}/${version}"}', false);
  SELECT public.fn_audit_connexion('CONNEXION')::text AS connexion, public.fn_audit_connexion('DECONNEXION')::text AS deconnexion;`);
  await pas('fin du rôle authenticated (journal de session)', `${FIN_UTILISATEUR}
SELECT set_config('request.headers', '', false);`);
  for (const cle of ['connexion', 'deconnexion']) {
    if (JSON.parse(audit?.[cle] ?? 'null')?.success !== true) {
      throw new Error(`Banc L5 : fn_audit_connexion (${cle}) non écrite : ${audit?.[cle] ?? 'aucune réponse'}.`);
    }
  }
  const relecture = validerJournalSession(await pas('journal de session relu (sqlJournalSession)', sqlJournalSession(m)), version);
  if (relecture.ecarts.length || relecture.connexions !== 1) {
    throw new Error(`Banc L5 : journal de session non conforme (${relecture.connexions} connexion(s)) : ${relecture.ecarts.join(' ; ')}.`);
  }
  journal(`journal de session : 1 CONNEXION et 1 DECONNEXION sous ${AGENT_IOS}/${version}, relues par sqlJournalSession`);
  const residus = lireResidus((await pas('résidus non supprimables (sqlResidus)', sqlResidus(m)))[0]);
  if (residus.length) throw new Error(`Banc L5 : résidus inattendus ${JSON.stringify(residus)}.`);
  const [nettoye] = await pas('nettoyage (sqlNettoyer)', sqlNettoyer(m));
  if (nettoye?.nettoye !== true) throw new Error('Banc L5 : nettoyage non confirmé.');
  await pas('suppression Auth (API d administration)', `DELETE FROM auth.users WHERE id IN ('${m.etablissement.id}', '${m.soignant.id}');`);
  const [compte] = await pas('compte final (sqlCompter)', sqlCompter(m));
  const total = totalMarques(compte);
  if (total !== 0) throw new Error(`Banc L5 : ${total} objet(s) marqué(s) restant(s) : ${JSON.stringify(compte)}.`);
  journal(`cohorte complète : préparée, parcourue, nettoyée, 0 objet marqué`);

  // 2. Cohorte PARTIELLE (comptes Auth seuls, comme après l'échec de la préparation du premier run) : reprise par étiquette.
  const p = manifeste(`banc-p-${maintenant.getTime().toString(36)}`, maintenant);
  await pas('comptes Auth (cohorte partielle)', sqlAuth(p));
  const [trouve] = await pas('recherche par étiquette (sqlRetrouverRun)', sqlRetrouverRun(p.runId));
  const cible = cibleDepuisRecherche(p.runId, trouve);
  if (cible.auth.length !== 2 || cible.etablissement.id !== p.etablissement.id || cible.soignant.id !== p.soignant.id) {
    throw new Error(`Banc L5 : cohorte partielle mal retrouvée (${cible.auth.length} identité(s)).`);
  }
  lireResidus((await pas('résidus (cohorte partielle)', sqlResidus(cible)))[0]);
  await pas('nettoyage (cohorte partielle)', sqlNettoyer(cible));
  await pas('suppression Auth (cohorte partielle)', `DELETE FROM auth.users WHERE id IN ('${p.etablissement.id}', '${p.soignant.id}');`);
  const [comptePartiel] = await pas('compte final (cohorte partielle)', sqlCompter(cible));
  if (totalMarques(comptePartiel) !== 0) throw new Error('Banc L5 : cohorte partielle non nettoyée.');
  const [vide] = await pas('recherche après nettoyage', sqlRetrouverRun(p.runId));
  const apres = cibleDepuisRecherche(p.runId, vide);
  if (apres.auth.length || apres.etablissement.id || apres.soignant.id) throw new Error('Banc L5 : la recherche retrouve encore le run.');
  journal('cohorte partielle : retrouvée par étiquette, nettoyée, 0 objet marqué');

  // 3. Résidu non supprimable : un bulletin de paie de M2 (créé ici par le banc, comme le ferait le passage TERMINEE).
  //    Il est compté avant, jamais supprimé ; ses parents (M2, S1, E1) restent ; tout le reste de la cohorte part.
  const r = manifeste(`banc-r-${maintenant.getTime().toString(36)}`, maintenant);
  await pas('comptes Auth (résidu)', sqlAuth(r));
  await pas('préparation (résidu)', sqlPreparer(r));
  await pas('bulletin de paie de M2 (banc)', `INSERT INTO public.bulletins_paie (numero_bulletin, soignant_id, mission_id,
    etablissement_id, periode_debut, periode_fin, salaire_brut, net_avant_impot)
    VALUES ('${r.marker}-BP', '${r.soignant.id}', '${r.m2.id}', '${r.etablissement.id}', current_date, current_date, 0, 0);`);
  const residusR = lireResidus((await pas('résidus (résidu)', sqlResidus(r)))[0]);
  if (residusR.length !== 1 || residusR[0][0] !== 'bulletins_paie' || residusR[0][1].length !== 1) {
    throw new Error(`Banc L5 : résidu attendu dans bulletins_paie, relu ${JSON.stringify(residusR)}.`);
  }
  await pas('nettoyage (résidu)', sqlNettoyer(r));
  const [compteR] = await pas('compte final (résidu)', sqlCompter(r));
  // Restent les parents du bulletin et ce qui part par cascade avec eux (créneau PREVISIONNEL de M2, justificatifs de S1).
  const attendu = { missions: 1, creneaux: 1, soignants: 1, etablissements: 1, auth: 2, documents: 2 };
  for (const [cle, n] of Object.entries(compteR)) {
    if ((attendu[cle] ?? 0) !== n) throw new Error(`Banc L5 : après nettoyage avec résidu, ${cle} = ${n} (attendu ${attendu[cle] ?? 0}).`);
  }
  journal('résidu non supprimable : compté avant, conservé avec ses parents (M2, S1, E1), reste de la cohorte supprimé');
  return etapes;
}

/** Moteur PGlite : `executer` rend les lignes de la dernière instruction qui en rend. */
export async function moteurPglite(dossierModules) {
  const base = pathToFileURL(join(resolve(dossierModules), '@electric-sql/pglite/dist/'));
  const { PGlite } = await import(new URL('index.js', base).href);
  const extensions = {};
  for (const nom of ['pgcrypto', 'uuid_ossp', 'pg_trgm']) {
    const mod = await import(new URL(`contrib/${nom}.js`, base).href);
    extensions[nom] = mod[nom];
  }
  const db = await PGlite.create({ extensions });
  return {
    executer: async sql => {
      const resultats = await db.exec(sql);
      const avecLignes = resultats.filter(r => Array.isArray(r.rows) && r.fields?.length);
      return avecLignes.length ? avecLignes.at(-1).rows : [];
    },
    fermer: () => db.close(),
  };
}

/**
 * Moteur `psql` (PostgreSQL 17 éphémère de la CI) : une invocation par étape. Seule la dernière instruction de l'étape
 * est relue (sortie JSON) ; les autres s'exécutent dans la même session, sortie écartée. Le chargement du schéma passe en
 * une seule invocation, sans arrêt sur erreur, échecs comptés sur la sortie d'erreur.
 */
export function moteurPsql({ spawn, env = process.env }) {
  const lancer = (script, arreter = true) => spawn('psql', ['-X', '-qAt', '-v', `ON_ERROR_STOP=${arreter ? 1 : 0}`, '-f', '-'],
    { input: script, env, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 240_000 });
  const executer = async sql => {
    const instructions = decouper(sql);
    const derniere = instructions.pop() ?? '';
    const lisible = /^(SELECT|WITH)\b/i.test(derniere.trim());
    const script = `\\o /dev/null\n${instructions.join('\n')}\n\\o\n`
      // Alias de ligne réservé : un alias court (`r`) serait masqué par une colonne du même nom (« … AS r »), et
      // json_agg agrégerait alors la colonne au lieu de la ligne (job PostgreSQL 17 de #1187, 25/11/2026).
      // jsonb_agg, jamais json_agg : json_agg sépare les éléments par « ,\n » ; dès deux lignes, la sortie de psql tient
      // sur plusieurs lignes et la dernière ligne lue n'est plus un document JSON (job PostgreSQL 17 de #1230,
      // 11/12/2026, journal de session : une ligne par action et par agent). Le texte d'un jsonb tient sur une ligne.
      // Même forme que la Management API du vrai script : un tableau d'objets, un par ligne.
      + (lisible ? `SELECT coalesce(jsonb_agg(l5_banc_ligne), '[]'::jsonb) FROM (${derniere.replace(/;\s*$/, '')}) l5_banc_ligne;\n` : `${derniere}\n`);
    const r = lancer(script);
    if (r.status !== 0) throw new Error((r.stderr || r.error?.message || 'psql en échec').trim().split('\n').filter(l => /ERROR|ERREUR/.test(l)).join(' ') || r.stderr);
    return lisible ? JSON.parse(r.stdout.trim().split('\n').at(-1) || '[]') : [];
  };
  const lot = async liste => {
    const r = lancer(liste.map(i => (i.endsWith(';') ? i : `${i};`)).join('\n'), false);
    const echecs = (r.stderr || '').split('\n').filter(l => /ERROR:/.test(l));
    return { passe: liste.length - echecs.length, echecs };
  };
  return { executer, lot };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const i = process.argv.indexOf('--pglite');
  if (i < 0 || !process.argv[i + 1]) {
    console.error('Usage : node scripts/mobile/staging-lot5-banc-sql.mjs --pglite <dossier node_modules contenant @electric-sql/pglite>');
    process.exit(2);
  }
  const debut = Date.now();
  const moteur = await moteurPglite(process.argv[i + 1]);
  try {
    const { passe, echecs } = await charger(moteur.executer, { journal: console.log });
    const motifs = new Map();
    for (const e of echecs) { const k = e.replace(/"[^"]*"/g, '"…"').slice(0, 90); motifs.set(k, (motifs.get(k) ?? 0) + 1); }
    for (const [k, v] of [...motifs].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  échec ×${v} : ${k}`);
    const etapes = await parcours(moteur.executer, { journal: console.log });
    console.log(`Banc L5 : ${passe} instruction(s) de schéma exécutée(s), ${etapes.length} étape(s) du parcours exécutée(s), `
      + `toutes réussies (${Math.round((Date.now() - debut) / 1000)} s au total).`);
  } catch (e) {
    console.error(String(e?.message ?? e));
    process.exitCode = 1;
  } finally {
    await moteur.fermer();
  }
}
