// E-mails des décisions d'activation d'un établissement (migration 20261222090000) : preuve en exécution.
//
// Schéma du dépôt épinglé AVANT 20261221090000 (même dump que le banc des annonces), puis 20261221090000 (annonces dans
// l'application) et 20261222090000 telles quelles. Simulés : `net.http_post` (enregistre URL, en-têtes et charge) et le
// Vault (URL et clé factices). Chaque parcours tourne dans une transaction annulée ; les décisions passent par les RPC
// d'administration réelles.
//
// Prouvé ici :
//   1. avant : refus et validation n'appellent pas send-email ; contre-épreuve ;
//   2. préflight : contrainte de types différente du relevé, ligne SERIE_ETAB_J0 présente, déclencheur homonyme →
//      refus sans trace ;
//   3. après : déclencheur du refus non créé (texte non validé) → refus sans e-mail, validation publiable → un
//      appel ETABLISSEMENT_VERIFIE par destinataire (compte, PROPRIETAIRE, ADMIN_GROUPE ; ni RH ni inactif) ; une fois
//      le déclencheur du refus créé (dans la transaction annulée, par l'instruction du LISEZMOI), un appel
//      ETABLISSEMENT_DOSSIER_A_COMPLETER par destinataire, celui de la validation inchangé ; charge réduite à
//      l'identifiant de l'établissement (ni nom, ni motif, ni SIRET) ; officine ou publication suspendue → aucun
//      e-mail « vérifié » ; Vault incomplet ou pg_net en échec → avertissement sans donnée personnelle, décision
//      appliquée ;
//      contrainte : nouveaux types admis, SERIE_ETAB_J0 refusé ; attributs, droits, inventaire ; rejeu sans effet ;
//   4. retour arrière ; aucun résidu.
//
// Non prouvé ici : le Vault et pg_net réels, l'accueil par send-email déployée, la remise des e-mails.
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/emails-activation-etablissement.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { charger, decouper, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_ACTIVATION_ETABLISSEMENT, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION = 'supabase/migrations/20261222090000_emails_activation_etablissement.sql';
export const MIGRATION_ANNONCES = 'supabase/migrations/20261221090000_activation_etablissement_annoncee.sql';
export const BASE_CI = 'emails_activation_banc';
export const RETOUR = 'db/emails-activation-etablissement/retour-arriere.sql';
const RETOUR_ANNONCES = 'db/activation-etablissement-annoncee/retour-arriere.sql';
export const CONTRAINTE = Object.freeze({ avant: '051baffe821d2608aa3e399eb1a4af05', apres: 'a0c640ed20e32ddbc5566b822e311f7f' });

const CLE = 'valeur-factice-du-banc-emails-activation';
const URL_BANC = 'https://banc-emails-activation.invalid';

const id = n => `e7a11a00-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ADMIN = id(1);
const ETAB = id(2);
const PROPRIETAIRE = id(3);
const RH = id(4);
const INACTIF = id(5);
const ADMIN_GROUPE = id(7);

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
      // Même règle que le moteur psql de la CI : seule une dernière instruction SELECT/WITH est relue.
      if (!/^(SELECT|WITH)\b/i.test((decouper(sql).at(-1) ?? '').trim())) return { lignes: [], avertissements };
      const avecLignes = resultats.filter(r => Array.isArray(r.rows) && r.fields?.length);
      return { lignes: avecLignes.length ? avecLignes.at(-1).rows : [], avertissements };
    };
    return { executer: async sql => (await lancer(sql)).lignes, avecAvertissements: lancer, fermer: () => db.close() };
  }
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  const psql = moteurPsql({ spawn: spawnSync });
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

const SIMULATIONS = `
CREATE SCHEMA IF NOT EXISTS emails_activation_banc;
CREATE TABLE emails_activation_banc.appels (id bigserial PRIMARY KEY, url text, headers jsonb, body jsonb);
CREATE OR REPLACE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
  headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  INSERT INTO emails_activation_banc.appels (url, headers, body) VALUES (http_post.url, http_post.headers, http_post.body)
  RETURNING id INTO v_id;
  RETURN v_id;
END $f$;
INSERT INTO vault.secrets (name, secret) VALUES ('service_role_key', ${q(CLE)}), ('supabase_url', ${q(URL_BANC)});`;

const ECHEC_ENVOI = `CREATE OR REPLACE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
  headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds integer DEFAULT 5000) RETURNS bigint LANGUAGE plpgsql AS $f$
BEGIN RAISE EXCEPTION 'banc : pg_net indisponible'; END $f$;`;

const compteAuth = (compte, role) => `('${compte}', '00000000-0000-0000-0000-000000000000', 'banc-emails-activation-${compte.slice(-2)}@example.invalid',
        'authenticated', 'authenticated', '${JSON.stringify({ role })}', now())`;

const FIXTURES = `
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at)
VALUES ${[[ADMIN, 'ADMIN_PLATEFORME'], [ETAB, 'ADMIN_ETABLISSEMENT'], [PROPRIETAIRE, 'ADMIN_ETABLISSEMENT'], [RH, 'ADMIN_ETABLISSEMENT'],
    [INACTIF, 'ADMIN_ETABLISSEMENT'], [ADMIN_GROUPE, 'ADMIN_ETABLISSEMENT']]
    .map(([compte, role]) => compteAuth(compte, role)).join(',\n       ')};
SET LOCAL session_replication_role = replica;
INSERT INTO public.etablissements (id, nom, siret, finess, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact,
                                   est_compte_test, statut_verification, siret_verifie, finess_verifie,
                                   representant_identite_verifiee, rattachement_verifie, contrat_service_signe,
                                   justificatif_fonction_verifie, representant_piece_s3_key, verification_source_version)
VALUES ('${ETAB}', 'Clinique des E-mails', '99195000000203', '750000003', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001',
        'banc-emails-activation-02@example.invalid', true, 'EN_COURS', true, true, true, true, true, true,
        '${ETAB}/piece-identite.pdf', 1);
INSERT INTO public.membres_etablissement (etablissement_id, user_id, role, actif)
VALUES ('${ETAB}', '${PROPRIETAIRE}', 'PROPRIETAIRE', true), ('${ETAB}', '${RH}', 'RH', true),
       ('${ETAB}', '${INACTIF}', 'PROPRIETAIRE', false), ('${ETAB}', '${ADMIN_GROUPE}', 'ADMIN_GROUPE', true);
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${ADMIN}', 'Banc', 'Admin', 'banc-emails-activation-01@example.invalid', true,
        ARRAY['Dashboard', 'Utilisateurs', 'Missions', 'Litiges & contrats', 'Finances', 'Messagerie',
              'Conformité & Technique', 'Fondateur']::text[]);
SET LOCAL session_replication_role = origin;`;

const sousAdmin = `
SELECT set_config('banc.version', verification_source_version::text, true) FROM public.etablissements WHERE id = '${ETAB}';
SELECT set_config('request.jwt.claim.sub', '${ADMIN}', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;`;

const REJET = `${sousAdmin}
SELECT set_config('banc.rejet', public.fn_admin_rejeter_dossier_etablissement('${ETAB}', current_setting('banc.version')::bigint,
  'Banc : pièce d identité illisible, merci de la redéposer')::text, true);
RESET ROLE;`;
const VALIDATION = `${sousAdmin}
SELECT set_config('banc.validation', public.fn_admin_finaliser_verification_etablissement('${ETAB}',
  current_setting('banc.version')::bigint)::text, true);
RESET ROLE;`;

const RELECTURE = `
SELECT (SELECT statut_verification::text FROM public.etablissements WHERE id = '${ETAB}') AS statut,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('url', a.url, 'headers', a.headers, 'type', a.body->>'type',
                 'dest', right(a.body->>'destinataire_id', 2), 'data', a.body->'data') ORDER BY a.id), '[]'::jsonb)
          FROM emails_activation_banc.appels a) AS appels,
       (SELECT count(*)::int FROM public.notifications n WHERE n.id_ressource = '${ETAB}') AS notifications;`;

/** Refus puis validation, après `prealable` (contexte, hors déclencheurs si besoin). */
const decisions = (prealable = '') => `
BEGIN;
${FIXTURES}
${prealable}
${REJET}
${VALIDATION}
${RELECTURE}`;

// Ce que posera la migration ultérieure, après l'accord de la fondatrice sur le texte du refus : l'instruction exacte
// du LISEZMOI (bloc sql), lue ici pour que le banc et la documentation ne divergent pas.
const ACTIVER_REFUS = /```sql\n([\s\S]*?)```/.exec(readFileSync(join(RACINE, 'db/emails-activation-etablissement/LISEZMOI.md'), 'utf8'))[1];

const destinataires = [ETAB, PROPRIETAIRE, ADMIN_GROUPE].map(x => x.slice(-2));
const appel = (type, dest) => ({
  url: `${URL_BANC}/functions/v1/send-email`,
  headers: { 'Content-Type': 'application/json', apikey: CLE, Authorization: `Bearer ${CLE}` },
  type, dest, data: { etablissement_id: ETAB },
});
const REFUS = destinataires.map(d => appel('ETABLISSEMENT_DOSSIER_A_COMPLETER', d));
const VERIFIE = destinataires.map(d => appel('ETABLISSEMENT_VERIFIE', d));
const trier = appels => [...appels].sort((a, b) => (a.type + a.dest).localeCompare(b.type + b.dest));

export async function verifierApres(lancer) {
  const livre = (await lancer(decisions())).lignes[0];
  assert.equal(livre.statut, 'VERIFIE');
  assert.deepEqual(trier(livre.appels), trier(VERIFIE),
    'tel que livré : aucun e-mail de refus (déclencheur non créé), la validation garde le sien');

  const d = await lancer(decisions(ACTIVER_REFUS));
  assert.equal(d.lignes[0].statut, 'VERIFIE', 'validation appliquée');
  assert.deepEqual(trier(d.lignes[0].appels), trier([...REFUS, ...VERIFIE]),
    'refus (déclencheur créé) puis validation : un e-mail par destinataire et par décision (ni RH ni inactif)');
  assert.deepEqual(d.avertissements, []);
  assert.doesNotMatch(JSON.stringify(d.lignes[0].appels), /Clinique|illisible|99195000000203/, 'charge : identifiant seul');

  for (const [prealable, cas] of [
    [`SET LOCAL session_replication_role = replica;
UPDATE public.etablissements SET type = 'PHARMACIE_OFFICINE' WHERE id = '${ETAB}';
SET LOCAL session_replication_role = origin;`, 'officine'],
    [`SET LOCAL session_replication_role = replica;
UPDATE public.etablissements SET bloque_auto_le = now() WHERE id = '${ETAB}';
SET LOCAL session_replication_role = origin;`, 'publication suspendue'],
  ]) {
    const n = (await lancer(decisions(`${prealable}\n${ACTIVER_REFUS}`))).lignes[0];
    assert.equal(n.statut, 'VERIFIE', `${cas} : validation appliquée`);
    assert.deepEqual(trier(n.appels), trier(REFUS), `${cas} : aucun e-mail « vérifié »`);
  }

  const sansCle = await lancer(decisions(`DELETE FROM vault.secrets WHERE name = 'supabase_url';\n${ACTIVER_REFUS}`));
  assert.equal(sansCle.lignes[0].statut, 'VERIFIE');
  assert.deepEqual(sansCle.lignes[0].appels, []);
  assert.deepEqual(sansCle.avertissements, [
    'EMAILS_ACTIVATION : e-mail ETABLISSEMENT_DOSSIER_A_COMPLETER non envoyé (URL ou clé absente du Vault)',
    'EMAILS_ACTIVATION : e-mail ETABLISSEMENT_VERIFIE non envoyé (URL ou clé absente du Vault)',
  ], 'Vault incomplet : un avertissement par décision, sans donnée personnelle');

  const echec = await lancer(decisions(`${ECHEC_ENVOI}\n${ACTIVER_REFUS}`));
  assert.equal(echec.lignes[0].statut, 'VERIFIE', 'pg_net en échec : la validation aboutit');
  assert.equal(echec.lignes[0].notifications, 6, 'pg_net en échec : annonces dans l’application gardées');
  assert.deepEqual(echec.avertissements, ['EMAIL_DOSSIER_A_COMPLETER_ECHEC : P0001', 'EMAIL_ETABLISSEMENT_VERIFIE_ECHEC : P0001']);

  const contrainte = (await lancer(`BEGIN;
INSERT INTO public.emails_envoyes (destinataire_email, type, sujet, statut)
VALUES ('banc@example.invalid', 'ETABLISSEMENT_VERIFIE', 'banc', 'ENVOYE'),
       ('banc@example.invalid', 'ETABLISSEMENT_DOSSIER_A_COMPLETER', 'banc', 'ENVOYE');
SELECT count(*)::int AS n FROM public.emails_envoyes WHERE destinataire_email = 'banc@example.invalid';`)).lignes[0];
  assert.equal(contrainte.n, 2, 'nouveaux types admis');
  let erreur = null;
  try {
    await lancer(`BEGIN;
INSERT INTO public.emails_envoyes (destinataire_email, type, sujet, statut) VALUES ('banc@example.invalid', 'SERIE_ETAB_J0', 'banc', 'ENVOYE');
SELECT 1 AS un;`);
  } catch (e) {
    erreur = e;
  }
  assert.match(String(erreur?.message), /emails_envoyes_type_check/, 'SERIE_ETAB_J0 refusé');
}

const ETAT = `SELECT
  (SELECT md5(pg_get_constraintdef(c.oid)) FROM pg_constraint c
    WHERE c.conrelid = 'public.emails_envoyes'::regclass AND c.conname = 'emails_envoyes_type_check') AS contrainte,
  (SELECT string_agg(t.tgname || ':' || t.tgenabled::text, ',' ORDER BY t.tgname) FROM pg_trigger t
    WHERE t.tgrelid = 'public.etablissements'::regclass AND t.tgname LIKE 'trg_zzz_email_%') AS declencheurs,
  (SELECT string_agg(p.oid::regprocedure::text || ':' || pg_get_userbyid(p.proowner) || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':'
       || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || ':' || has_function_privilege('anon', p.oid, 'EXECUTE')::text, ','
       ORDER BY p.proname)
     FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace
      AND p.proname IN ('fn_envoyer_email_activation_etablissement', 'fn_trg_email_etablissement_verifie',
                        'fn_trg_email_dossier_etablissement_a_completer')) AS fonctions,
  (SELECT string_agg(i.signature || ':' || i.categorie || ':' || (i.definition_md5 = md5(p.prosrc))::text, ',' ORDER BY i.signature)
     FROM private.security_definer_inventory i JOIN pg_proc p ON p.oid = to_regprocedure(i.signature)
    WHERE i.signature LIKE 'private.fn_%email%') AS inventaire;`;

const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'e7a11a00%') AS comptes,
  (SELECT count(*)::int FROM public.etablissements WHERE id::text LIKE 'e7a11a00%') AS etablissements,
  (SELECT count(*)::int FROM emails_activation_banc.appels) AS appels,
  (SELECT count(*)::int FROM public.emails_envoyes WHERE destinataire_email = 'banc@example.invalid') AS journaux;`;

test('e-mails des décisions d’activation : envoyés après la migration, jamais bloquants', { timeout: 900_000 }, async () => {
  const m = await moteur();
  const { executer } = m;
  const lancer = async sql => {
    try {
      return await m.avecAvertissements(sql);
    } finally {
      await executer('ROLLBACK;').catch(() => {});
    }
  };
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
  const avant = racineAvant(DUMP_AVANT_ACTIVATION_ETABLISSEMENT);
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);
    // Le chargeur rejoue les fonctions `private.*` des migrations du dépôt : les deux retours arrière ramènent l'état
    // de production, puis la migration des annonces (prérequis) est appliquée telle quelle.
    await executer(readFileSync(join(RACINE, RETOUR), 'utf8').replace(/ALTER TABLE public\.emails_envoyes[\s\S]*$/, ''));
    await executer(readFileSync(join(RACINE, RETOUR_ANNONCES), 'utf8'));
    await executer(readFileSync(join(RACINE, MIGRATION_ANNONCES), 'utf8'));
    await executer(SIMULATIONS);
    const migration = readFileSync(join(RACINE, MIGRATION), 'utf8');

    // 1. Avant.
    const etatAvant = (await executer(ETAT))[0];
    assert.deepEqual({ ...etatAvant }, { contrainte: CONTRAINTE.avant, declencheurs: null, fonctions: null, inventaire: null });
    const constat = await lancer(decisions());
    assert.equal(constat.lignes[0].statut, 'VERIFIE');
    assert.deepEqual(constat.lignes[0].appels, [], 'avant : aucun e-mail');
    await assert.rejects(() => verifierApres(lancer), /tel que livré/);

    // 2. Préflight.
    await refuse(`BEGIN;
ALTER TABLE public.emails_envoyes DROP CONSTRAINT emails_envoyes_type_check;
ALTER TABLE public.emails_envoyes ADD CONSTRAINT emails_envoyes_type_check CHECK (type = ANY (ARRAY['GENERAL']::text[]));
${migration}`, /EMAILS_ACTIVATION_PREFLIGHT : emails_envoyes_type_check différente de la définition LIVE relue/);
    await refuse(`BEGIN;
INSERT INTO public.emails_envoyes (destinataire_email, type, sujet, statut) VALUES ('banc@example.invalid', 'SERIE_ETAB_J0', 'banc', 'ENVOYE');
${migration}`, /EMAILS_ACTIVATION_PREFLIGHT : des lignes SERIE_ETAB_J0 existent dans emails_envoyes/);
    await refuse(`BEGIN;
CREATE FUNCTION public.banc_autre() RETURNS trigger LANGUAGE plpgsql AS $banc$ BEGIN RETURN NULL; END $banc$;
CREATE TRIGGER trg_zzz_email_etablissement_verifie AFTER UPDATE ON public.etablissements FOR EACH ROW EXECUTE FUNCTION public.banc_autre();
${migration}`, /EMAILS_ACTIVATION_PREFLIGHT : un déclencheur du même nom existe déjà avec une autre fonction/);
    assert.deepEqual((await executer(ETAT))[0], etatAvant, 'un refus du préflight a laissé une trace');

    // 3. Migration, rejeu, parcours.
    await executer(migration);
    const etatApres = (await executer(ETAT))[0];
    assert.equal(etatApres.contrainte, CONTRAINTE.apres);
    assert.equal(etatApres.declencheurs, 'trg_zzz_email_etablissement_verifie:O');
    assert.equal(etatApres.fonctions,
      'private.fn_envoyer_email_activation_etablissement(text,uuid):postgres:true:search_path="":false:false,'
      + 'private.fn_trg_email_dossier_etablissement_a_completer():postgres:true:search_path="":false:false,'
      + 'private.fn_trg_email_etablissement_verifie():postgres:true:search_path="":false:false');
    assert.equal(etatApres.inventaire,
      'private.fn_envoyer_email_activation_etablissement(text,uuid):SERVICE_ONLY_REVOQUE:true,'
      + 'private.fn_trg_email_dossier_etablissement_a_completer():SERVICE_ONLY_REVOQUE:true,'
      + 'private.fn_trg_email_etablissement_verifie():SERVICE_ONLY_REVOQUE:true');
    await executer(migration);
    const etatRejeu = (await executer(ETAT))[0];
    assert.deepEqual({ ...etatRejeu }, { ...etatApres }, 'le rejeu a modifié un objet');

    await verifierApres(lancer);

    // 4. Retour arrière (annulé).
    const retour = (await executer(`BEGIN;
${readFileSync(join(RACINE, RETOUR), 'utf8')}
${ETAT}`))[0];
    await executer('ROLLBACK;');
    assert.equal(retour.declencheurs, null);
    assert.equal(retour.fonctions, null);
    assert.equal(retour.inventaire, null);
    assert.deepEqual((await executer(ETAT))[0], etatRejeu, 'le retour arrière annulé a laissé une trace');
    assert.deepEqual({ ...(await executer(RESIDUS))[0] }, { comptes: 0, etablissements: 0, appels: 0, journaux: 0 });
    console.log('Banc e-mails d’activation : avant muet et contre-épreuve, préflight refusé trois fois, migration et rejeu, '
      + 'refus livré sans e-mail (déclencheur absent), validation envoyée (3 destinataires), refus envoyé une fois le '
      + 'déclencheur créé, aucun « vérifié » '
      + 'sans publication possible, échecs avalés, contrainte, retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
