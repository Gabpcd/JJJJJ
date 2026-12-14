// Lot C des clés API (docs/MIGRATION_CLES_API_SUPABASE.md, migration 20261214090000) : preuve en exécution.
//
// Schéma du dépôt épinglé AVANT la migration (dump de main au 14/12/2026, corps relus en production le même jour),
// puis la migration telle quelle. Simulés par le banc, jamais par la migration : `net.http_post` (enregistre l'URL et
// les en-têtes au lieu d'appeler), le Vault (une clé factice), pg_cron (table `cron.job` et `cron.alter_job`, qui ne
// modifie que les champs fournis, comme l'extension).
//
// Prouvé ici :
//   1. préflight : corps LIVE acceptés, corps différent ou ligne d'inventaire inattendue refusés avant toute écriture ;
//   2. après la migration : les 24 corps attendus, aucun autre attribut modifié (propriétaire, SECURITY DEFINER,
//      volatilité, search_path, droits, signature, déclencheurs), inventaire SECURITY DEFINER à jour pour les 4 lignes
//      suivies, ligne périmée et fonctions exclues intactes ; rejeu sans effet ;
//   3. jobs : sans pg_cron la migration passe sans les toucher (branches de préversion) ; avec, seule la commande
//      change (planification, état actif ou inactif, utilisateur, base inchangés) ; job absent ignoré, commande
//      inconnue refusée ;
//   4. en-têtes : les 32 expressions d'en-têtes des 24 fonctions et les 8 des jobs, relues dans la base et évaluées
//      par PostgreSQL, rendent apikey ET Authorization: Bearer avec la même clé ; avant la migration, Authorization seul ;
//   5. de bout en bout, avant puis après : 3 fonctions (une RPC de service, une alerte, un déclencheur attaché à une
//      table du banc) et les 8 commandes de jobs exécutées, en-têtes reçus par `net.http_post` relus ;
//   6. recalage de tests/security/signature-canvas-controles.test.sql : son expression, appliquée aux corps installés,
//      redonne les empreintes qu'elle épingle ;
//   7. retour arrière : les définitions d'avant (db/lot-c-cles-api/avant/) s'exécutent telles quelles et rendent l'état
//      de départ.
//
// Non prouvé ici : l'extension pg_cron réelle, le Vault réel, l'accueil de l'en-tête par les Edge Functions déployées,
// et l'exécution de bout en bout des 21 autres fonctions (jeux de données métier), couvertes par le point 4.
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/cles-api-lot-c.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { charger, moteurPglite, moteurPsql, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { corpsDuDump, DUMP_AVANT_LOT_C_CLES_API, dumpEpingle, md5, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION = 'supabase/migrations/20261214090000_cles_api_lot_c_apikey_appels_base_edge.sql';
export const INVENTAIRE = 'db/lot-c-cles-api/inventaire.json';
export const SUITE_CANVAS = 'tests/security/signature-canvas-controles.test.sql';
export const BASE_CI = 'cles_api_lot_c_banc';

/** Valeur factice du banc : aucune clé réelle, aucun format de clé. */
const CLE = 'valeur-factice-du-banc-lot-c';
const URL_BANC = 'https://banc-lot-c.invalid';
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const inventaire = JSON.parse(lire(INVENTAIRE));
const nomDe = signature => signature.slice(0, signature.indexOf('('));
const q = texte => `'${String(texte).replace(/'/g, "''")}'`;
const FONCTIONS = inventaire.fonctions.map(f => ({ ...f, nom: nomDe(f.signature) }));
const EXCLUES = inventaire.exclus.map(e => nomDe(e.objet.replace(/^public\./, '')));
const NOMS = `ARRAY[${FONCTIONS.map(f => q(f.nom)).join(', ')}]`;

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

/** Expressions `headers := jsonb_build_object(…)` d'un texte SQL, dans l'ordre (parenthèses équilibrées). */
export function expressionsEntetes(texte) {
  const sorties = [];
  const motif = /headers\s*:=\s*((?:pg_catalog\.)?jsonb_build_object\()/g;
  let m;
  while ((m = motif.exec(texte)) !== null) {
    const debut = m.index + m[0].length - m[1].length;
    let i = m.index + m[0].length;
    for (let ouvertes = 1; ouvertes > 0; i += 1) {
      assert.ok(i < texte.length, 'parenthèses non fermées');
      if (texte[i] === '(') ouvertes += 1;
      else if (texte[i] === ')') ouvertes -= 1;
    }
    sorties.push(texte.slice(debut, i));
  }
  return sorties;
}

/** Bloc DO des jobs, extrait de la migration ; `avecPgCron` remplace la seule garde d'extension (indisponible au banc). */
export function blocJobs(migration, { avecPgCron = false } = {}) {
  const debut = migration.indexOf('DO $lot_c_jobs$');
  const fin = migration.indexOf('$lot_c_jobs$;', debut + 20);
  assert.ok(debut > 0 && fin > debut, 'bloc des jobs introuvable');
  const bloc = migration.slice(debut, fin + '$lot_c_jobs$;'.length);
  const garde = "WHERE extname = 'pg_cron'";
  assert.equal(bloc.split(garde).length - 1, 1, 'une seule garde pg_cron');
  return avecPgCron ? bloc.replace(garde, "WHERE extname = 'plpgsql'") : bloc;
}

const SIMULATIONS = `
CREATE SCHEMA IF NOT EXISTS lot_c_banc;
CREATE TABLE lot_c_banc.appels (id bigserial PRIMARY KEY, url text, headers jsonb, body jsonb);
CREATE TABLE lot_c_banc.entetes (etat text, objet text, rang integer, entetes jsonb);
CREATE TABLE lot_c_banc.litiges (type_litige text, motif text, mission_id uuid);
CREATE OR REPLACE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
  headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  INSERT INTO lot_c_banc.appels (url, headers, body) VALUES (http_post.url, http_post.headers, http_post.body)
  RETURNING id INTO v_id;
  RETURN v_id;
END $f$;
INSERT INTO vault.secrets (name, secret) VALUES ('service_role_key', ${q(CLE)}), ('supabase_url', ${q(URL_BANC)});
ALTER TABLE cron.job ADD COLUMN IF NOT EXISTS username text, ADD COLUMN IF NOT EXISTS database text;
CREATE OR REPLACE FUNCTION cron.alter_job(job_id bigint, schedule text DEFAULT NULL, command text DEFAULT NULL,
  database text DEFAULT NULL, username text DEFAULT NULL, active boolean DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  UPDATE cron.job j
     SET schedule = coalesce(alter_job.schedule, j.schedule), command = coalesce(alter_job.command, j.command),
         database = coalesce(alter_job.database, j.database), username = coalesce(alter_job.username, j.username),
         active = coalesce(alter_job.active, j.active)
   WHERE j.jobid = alter_job.job_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'cron.alter_job : job % introuvable', alter_job.job_id; END IF;
END $f$;
${inventaire.jobs.map((j, k) => `INSERT INTO cron.job (jobid, jobname, schedule, command, active, username, database)
VALUES (${k + 1}, ${q(j.jobname)}, ${q(j.planification)}, ${q(lire(`db/lot-c-cles-api/${j.avant}`))}, ${j.actif_avant}, 'postgres', 'postgres');`).join('\n')}
-- Inventaire SECURITY DEFINER (données absentes d'un dump de schéma) : les lignes suivies sont alignées sur le corps LIVE,
-- celle de dec_email_invitation_equipe_etab() ne l'est pas, comme relu en production le 14/12/2026.
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT v.signature, v.categorie, md5(p.prosrc), 'Banc lot C : ligne alignée sur le corps LIVE', '2026-11-01T00:00:00Z'
  FROM (VALUES ${FONCTIONS.filter(f => f.categorie_inventaire).map(f => `(${q(f.signature)}, ${q(f.categorie_inventaire)})`).join(', ')}) v(signature, categorie)
  JOIN pg_proc p ON p.oid = to_regprocedure('public.' || v.signature);
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
VALUES ('dec_email_invitation_equipe_etab()', 'SERVICE_ONLY_REVOQUE', repeat('0', 32), 'Banc lot C : ligne qui ne suit plus le corps LIVE', '2026-08-04T00:00:00Z');
CREATE TRIGGER lot_c_banc_litige AFTER INSERT ON lot_c_banc.litiges
  FOR EACH ROW EXECUTE FUNCTION public.fn_trg_litige_notify_support();
`;

/** Corps et attributs des fonctions du lot et des exclues ; `attributs` ne dépend pas du corps. */
const ETAT_FONCTIONS = `SELECT p.proname AS nom, md5(p.prosrc) AS corps,
  md5(concat_ws('|', pg_get_userbyid(p.proowner), p.prolang::text, p.prosecdef::text, p.provolatile::text, p.proparallel::text,
    p.proleakproof::text, p.proisstrict::text, p.proretset::text, p.prokind::text, p.procost::text, p.prorows::text,
    format_type(p.prorettype, NULL), pg_get_function_identity_arguments(p.oid), pg_get_function_arguments(p.oid),
    coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, ''),
    (SELECT coalesce(string_agg(t.tgrelid::regclass::text || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ',' ORDER BY t.tgname), '')
       FROM pg_trigger t WHERE t.tgfoid = p.oid AND NOT t.tgisinternal))) AS attributs
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname = ANY (${NOMS} || ARRAY[${EXCLUES.map(q).join(', ')}])
 ORDER BY p.proname`;
const ETAT_JOBS = 'SELECT jobname, md5(command) AS commande, schedule, active, username, database FROM cron.job ORDER BY jobname';
const ETAT_INVENTAIRE = `SELECT i.signature, i.categorie, i.definition_md5, i.recense_le::text AS recense_le,
  (i.definition_md5 = md5(p.prosrc)) AS aligne
  FROM private.security_definer_inventory i JOIN pg_proc p ON p.oid = to_regprocedure('public.' || i.signature)
 ORDER BY i.signature`;

/** Parcours de bout en bout : 3 fonctions puis les 8 commandes de jobs ; rend les appels reçus par `net.http_post`. */
const PARCOURS = `
TRUNCATE lot_c_banc.appels RESTART IDENTITY;
DELETE FROM public.parametres_litiges WHERE cle = 'generate_invoice_url';
INSERT INTO public.parametres_litiges (cle, valeur, description)
VALUES ('generate_invoice_url', ${q(`${URL_BANC}/functions/v1/generate-invoice`)}, 'Banc lot C');
SELECT public.fn_trigger_regen_pdf_immediate('00000000-0000-4000-8000-0000000c0001'::uuid);
SELECT public.fn_tripwire_alerte('Banc lot C', 'Alerte factice du banc');
INSERT INTO lot_c_banc.litiges (type_litige, motif, mission_id) VALUES ('AUTRE', 'Motif factice du banc', '00000000-0000-4000-8000-0000000c0002');
DO $b$ DECLARE j record; BEGIN
  FOR j IN SELECT command FROM cron.job ORDER BY jobname LOOP EXECUTE j.command; END LOOP;
END $b$;
SELECT a.id::int AS rang, a.url, a.headers->>'apikey' AS apikey, a.headers->>'Authorization' AS autorisation,
  a.headers->>'Content-Type' AS type_contenu, (SELECT count(*)::int FROM jsonb_object_keys(a.headers)) AS cles
  FROM lot_c_banc.appels a ORDER BY a.id;`;
const CIBLES_PARCOURS = ['generate-invoice', 'notify-support', 'notify-support', ...inventaire.jobs.map(j => j.cible)];

test('dump épinglé : les 24 corps sont ceux d\'avant, relus en production (sans base)', () => {
  const dump = dumpEpingle(DUMP_AVANT_LOT_C_CLES_API);
  assert.equal(FONCTIONS.length, 24);
  for (const f of FONCTIONS) assert.equal(md5(corpsDuDump(dump, 'public', f.nom)), f.md5_avant, f.signature);
  for (const j of inventaire.jobs) assert.equal(md5(lire(`db/lot-c-cles-api/${j.avant}`)), j.md5_avant, j.jobname);
});

test('lot C : apikey ajouté à côté du Bearer, rien d\'autre, sur les corps LIVE puis après la migration', { timeout: 900_000 }, async () => {
  const m = await moteur();
  const { executer } = m;
  const avant = racineAvant(DUMP_AVANT_LOT_C_CLES_API);
  const migration = lire(MIGRATION);
  const refuse = async (sql, motif) => {
    try {
      await assert.rejects(() => executer(`BEGIN;\n${sql}`), motif);
    } finally {
      await executer('ROLLBACK;').catch(() => {});
    }
  };
  /** Évalue par PostgreSQL chaque expression d'en-têtes relue dans la base ; rend une ligne par expression. */
  const evaluer = async etat => {
    const corps = await executer(`SELECT p.proname AS objet, p.prosrc AS texte FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = ANY (${NOMS})
      UNION ALL SELECT 'job:' || jobname, command FROM cron.job ORDER BY 1`);
    assert.equal(corps.length, FONCTIONS.length + inventaire.jobs.length);
    const insertions = corps.flatMap(({ objet, texte }) => {
      const expressions = expressionsEntetes(texte);
      const attendu = objet.startsWith('job:') ? 1 : FONCTIONS.find(f => f.nom === objet).appels;
      assert.equal(expressions.length, attendu, `expressions d'en-têtes de ${objet}`);
      assert.equal(texte.split('net.http_post(').length - 1, attendu, `appels net.http_post de ${objet}`);
      return expressions.map((e, k) => `  INSERT INTO lot_c_banc.entetes (etat, objet, rang, entetes) VALUES (${q(etat)}, ${q(objet)}, ${k + 1}, ${e});`);
    });
    // v_token et v_key : les deux variables où les corps tiennent la clé déjà lue (les autres sites relisent le Vault).
    return executer(`DELETE FROM lot_c_banc.entetes WHERE etat = ${q(etat)};
DO $b$ DECLARE v_token text := ${q(CLE)}; v_key text := ${q(CLE)}; BEGIN
${insertions.join('\n')}
END $b$;
SELECT e.objet, e.rang, e.entetes->>'apikey' AS apikey, e.entetes->>'Authorization' AS autorisation,
  e.entetes->>'Content-Type' AS type_contenu, (SELECT count(*)::int FROM jsonb_object_keys(e.entetes)) AS cles
  FROM lot_c_banc.entetes e WHERE e.etat = ${q(etat)} ORDER BY e.objet, e.rang;`);
  };
  const parParNom = lignes => Object.fromEntries(lignes.map(l => [l.nom, l]));
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    await executer(SIMULATIONS);

    // ── Avant : corps LIVE, Authorization seul ──────────────────────────────
    const f0 = parParNom(await executer(ETAT_FONCTIONS));
    for (const f of FONCTIONS) assert.equal(f0[f.nom]?.corps, f.md5_avant, `corps LIVE attendu : ${f.signature}`);
    for (const nom of EXCLUES) assert.ok(f0[nom]?.corps, `fonction exclue présente : ${nom}`);
    const j0 = await executer(ETAT_JOBS);
    assert.deepEqual(j0.map(j => [j.jobname, j.commande, j.schedule, j.active]),
      inventaire.jobs.map(j => [j.jobname, j.md5_avant, j.planification, j.actif_avant]));
    const i0 = await executer(ETAT_INVENTAIRE);
    assert.deepEqual(i0.map(i => [i.signature, i.aligne]), [['dec_email_invitation_equipe_etab()', false],
      ...FONCTIONS.filter(f => f.categorie_inventaire).map(f => [f.signature, true])].sort((a, b) => (a[0] < b[0] ? -1 : 1)));

    const e0 = await evaluer('avant');
    assert.equal(e0.length, 40, '32 expressions de fonctions et 8 de jobs');
    for (const e of e0) {
      assert.deepEqual([e.apikey, e.autorisation, e.type_contenu, e.cles], [null, `Bearer ${CLE}`, 'application/json', 2],
        `avant : ${e.objet} n°${e.rang}`);
    }
    const p0 = await executer(PARCOURS);
    assert.deepEqual(p0.map(a => /\/functions\/v1\/([a-z0-9-]+)$/.exec(a.url)?.[1]), CIBLES_PARCOURS);
    for (const a of p0) assert.deepEqual([a.apikey, a.autorisation, a.cles], [null, `Bearer ${CLE}`, 2], `avant : ${a.url}`);

    // ── Préflight : refus avant toute écriture ──────────────────────────────
    const tripwire = lire('db/lot-c-cles-api/avant/fonctions/fn_tripwire_alerte.sql');
    await refuse(`${tripwire.replace('AS $function$', 'AS $function$\n-- corps modifié par le banc').trimEnd()};\n${migration}`,
      /LOT_C_PREFLIGHT : fn_tripwire_alerte\(text,text\) différente de la définition LIVE relue/);
    await refuse(`UPDATE private.security_definer_inventory SET definition_md5 = repeat('f', 32) WHERE signature = 'fn_sourcing_lancer_import(text)';\n${migration}`,
      /LOT_C_PREFLIGHT : fn_sourcing_lancer_import\(text\) : inventaire SECURITY DEFINER inattendu/);
    await refuse(`GRANT EXECUTE ON FUNCTION public.fn_rappel_dpae_quotidien() TO authenticated;\n${migration}`,
      /LOT_C_PREFLIGHT : fn_rappel_dpae_quotidien\(\) : droits inattendus/);
    assert.deepEqual(await executer(ETAT_FONCTIONS), Object.values(f0), 'refus : aucune fonction modifiée');

    // ── Migration telle quelle : sans pg_cron, les jobs ne sont pas touchés ─
    await executer(migration);
    const f1 = parParNom(await executer(ETAT_FONCTIONS));
    for (const f of FONCTIONS) {
      assert.equal(f1[f.nom].corps, f.md5_apres, `corps installé : ${f.signature}`);
      assert.equal(f1[f.nom].attributs, f0[f.nom].attributs, `attributs, droits et déclencheurs inchangés : ${f.signature}`);
    }
    for (const nom of EXCLUES) assert.deepEqual(f1[nom], f0[nom], `fonction exclue intacte : ${nom}`);
    assert.deepEqual(await executer(ETAT_JOBS), j0, 'sans pg_cron : jobs intacts');
    const i1 = await executer(ETAT_INVENTAIRE);
    for (const [k, ligne] of i1.entries()) {
      if (ligne.signature === 'dec_email_invitation_equipe_etab()') assert.deepEqual(ligne, i0[k], 'ligne périmée intacte');
      else {
        assert.deepEqual([ligne.categorie, ligne.aligne], [i0[k].categorie, true], `inventaire à jour : ${ligne.signature}`);
        assert.notEqual(ligne.definition_md5, i0[k].definition_md5);
        assert.notEqual(ligne.recense_le, i0[k].recense_le);
      }
    }

    // ── Jobs, garde pg_cron levée par le banc : seule la commande change ────
    const jobs = blocJobs(migration, { avecPgCron: true });
    await refuse(`UPDATE cron.job SET command = command || ' -- modifiée' WHERE jobname = 'weekly-invoicing';\n${jobs}`,
      /LOT_C_JOBS : weekly-invoicing : commande différente de celle relue en production/);
    assert.deepEqual(await executer(ETAT_JOBS), j0, 'refus : aucun job modifié');
    // Job absent (branche de préversion, staging) : ignoré, les autres traités ; transaction annulée.
    const [absent] = await executer(`BEGIN;\nDELETE FROM cron.job WHERE jobname = 'digest-hebdo-soignants';\n${jobs}
SELECT count(*)::int AS jobs, (count(*) FILTER (WHERE command LIKE '%''apikey''%'))::int AS a_jour FROM cron.job;`);
    await executer('ROLLBACK;').catch(() => {});
    assert.deepEqual(absent, { jobs: 7, a_jour: 7 }, 'job absent ignoré, les autres traités');
    assert.deepEqual(await executer(ETAT_JOBS), j0, 'transaction annulée : jobs intacts');
    await executer(jobs);
    const j1 = await executer(ETAT_JOBS);
    assert.deepEqual(j1.map(j => [j.jobname, j.commande]), inventaire.jobs.map(j => [j.jobname, j.md5_apres]));
    assert.deepEqual(j1.map(({ commande, ...reste }) => reste), j0.map(({ commande, ...reste }) => reste),
      'planification, état actif ou inactif, utilisateur et base inchangés');
    assert.deepEqual(j1.filter(j => !j.active).map(j => j.jobname), ['jolene_acquisition_bmo_mensuel', 'jolene_acquisition_boamp_quotidien']);

    // ── Rejeu : aucune différence ───────────────────────────────────────────
    await executer(migration);
    await executer(jobs);
    assert.deepEqual(parParNom(await executer(ETAT_FONCTIONS)), f1, 'rejeu : fonctions identiques');
    assert.deepEqual(await executer(ETAT_JOBS), j1, 'rejeu : jobs identiques');
    assert.deepEqual(await executer(ETAT_INVENTAIRE), i1, 'rejeu : inventaire identique (date de recensement comprise)');

    // ── Après : apikey et Authorization, même clé ───────────────────────────
    const e1 = await evaluer('apres');
    assert.equal(e1.length, 40);
    assert.deepEqual(e1.map(e => [e.objet, e.rang]), e0.map(e => [e.objet, e.rang]), 'mêmes sites d\'appel qu\'avant');
    for (const e of e1) {
      assert.deepEqual([e.apikey, e.autorisation, e.type_contenu, e.cles], [CLE, `Bearer ${CLE}`, 'application/json', 3],
        `après : ${e.objet} n°${e.rang}`);
    }
    const p1 = await executer(PARCOURS);
    assert.deepEqual(p1.map(a => a.url), p0.map(a => a.url), 'mêmes cibles qu\'avant');
    for (const a of p1) {
      assert.deepEqual([a.apikey, a.autorisation, a.type_contenu, a.cles], [CLE, `Bearer ${CLE}`, 'application/json', 3], `après : ${a.url}`);
    }

    // ── Recalage de la suite canvas : l'expression de la suite, sur les corps installés ─
    const canvas = lire(SUITE_CANVAS);
    const repere = canvas.indexOf('-- Successeur 20261214090000');
    assert.ok(repere > 0, 'recalage du lot C absent de la suite canvas');
    const retrait = canvas.slice(canvas.indexOf('corps:=replace(corps,', repere) + 'corps:='.length, canvas.indexOf("'');", repere) + 3);
    const dpae = "replace(corps,'public.fn_type_contrat_salarie(NEW.type_contrat)','(NEW.type_contrat IN (''CDD'', ''CDD''))')";
    assert.ok(canvas.includes(`corps:=${dpae};`));
    for (const nom of ['dec_email_contrat_a_signer', 'dec_email_contrat_signe_complet', 'dec_notif_signature_soignant_recue',
      'dec_push_contrat_a_signer', 'dec_push_contrat_signe_complet']) {
      const epingle = new RegExp(`\\('public\\.${nom}\\(\\)','([0-9a-f]{32})'\\)`).exec(canvas)?.[1];
      assert.ok(epingle, `empreinte épinglée par la suite : ${nom}`);
      const expression = nom === 'dec_email_contrat_signe_complet' ? retrait.replace('corps', `(${dpae.replace('corps', 'prosrc')})`)
        : retrait.replace('corps', 'prosrc');
      const [{ empreinte }] = await executer(`SELECT md5(${expression}) AS empreinte FROM pg_proc WHERE oid = 'public.${nom}()'::regprocedure`);
      assert.equal(empreinte, epingle, `recalage de la suite canvas : corps épinglé non retrouvé (${nom})`);
    }

    // ── Retour arrière : les définitions d'avant s'exécutent telles quelles ──
    for (const f of FONCTIONS) await executer(`${lire(`db/lot-c-cles-api/${f.avant}`).trimEnd()};`);
    await executer(`DO $b$ BEGIN
${inventaire.jobs.map(j => `  PERFORM cron.alter_job(job_id := (SELECT jobid FROM cron.job WHERE jobname = ${q(j.jobname)}), command := ${q(lire(`db/lot-c-cles-api/${j.avant}`))});`).join('\n')}
END $b$;`);
    assert.deepEqual(parParNom(await executer(ETAT_FONCTIONS)), f0, 'retour arrière : corps, attributs, droits et déclencheurs d\'avant');
    assert.deepEqual(await executer(ETAT_JOBS), j0, 'retour arrière : commandes d\'avant, planifications et états inchangés');

    console.log('Banc lot C : 24 fonctions et 8 jobs ; avant, Authorization seul ; après, apikey et Authorization avec la même '
      + 'clé (40 expressions évaluées, 11 appels de bout en bout) ; attributs, droits, planifications et états inchangés ; '
      + 'rejeu sans effet ; refus du préflight et du bloc des jobs vérifiés ; retour arrière par les définitions d\'avant.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
