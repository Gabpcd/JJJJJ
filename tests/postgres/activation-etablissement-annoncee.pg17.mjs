// Activation de l'établissement annoncée (migration 20261221090000) : preuve en exécution.
//
// Schéma du dépôt épinglé AVANT la migration (re-baseline du 15/12/2026, #1261), puis la migration telle quelle.
// Chaque parcours tourne dans une transaction annulée ; les décisions passent par les RPC d'administration réelles
// (fn_admin_rejeter_dossier_etablissement, fn_admin_finaliser_verification_etablissement).
//
// Prouvé ici :
//   1. constat avant : refus et validation du dossier sans aucune notification ni demande de push ; dossier devenu
//      complet sans aucune notification aux administrateurs ; contre-épreuve : les assertions de l'après échouent ;
//   2. préflight : fonction de blocage de publication ou liste des administrateurs différentes du relevé, déclencheur
//      homonyme d'une autre fonction → refus avant toute écriture ;
//   3. après : REJETE puis VERIFIE → une notification et une demande PUSH_NOTIF par destinataire (compte de
//      l'établissement, membres PROPRIETAIRE et ADMIN_GROUPE ; ni RH ni membre inactif), nom de l'établissement,
//      ni motif ni SIRET ; « Vous pouvez publier » seulement si la publication est possible (officine, publication
//      suspendue → texte neutre et tableau de bord) ; prédicat de publication = fonction de blocage (hors
//      exemption des administrateurs) + refus des officines, sur plusieurs états ; échec de l'annonce avalé : la
//      décision aboutit ; même statut réécrit → rien ; dossier entré dans l'état « complet et en attente » → une
//      notification SYSTEM par administrateur ayant le groupe Utilisateurs, sans donnée de l'établissement, pas de
//      seconde alerte tant qu'il y reste, nouvelle alerte après refus puis pièce redéposée ; dossier incomplet → rien ;
//      échec du signalement avalé ;
//   4. attributs, droits et inventaire SECURITY DEFINER ; rejeu sans effet ;
//   5. retour arrière (db/activation-etablissement-annoncee/retour-arriere.sql) ; aucun résidu.
//
// Non prouvé ici : la remise du push (send-push, appareils) ni l'affichage, prouvés par la recette simulée.
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/activation-etablissement-annoncee.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { charger, decouper, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { spawnSync } from 'node:child_process';
import { DUMP_AVANT_ACTIVATION_ETABLISSEMENT, racineAvant } from './schema-avant-migration.mjs';


export const MIGRATION = 'supabase/migrations/20261221090000_activation_etablissement_annoncee.sql';
export const BASE_CI = 'activation_etablissement_banc';
export const RETOUR = 'db/activation-etablissement-annoncee/retour-arriere.sql';
/** Retours arrière des migrations postérieures qui ajoutent des fonctions `private.*` rejouées par le chargeur. */
const RETOURS_POSTERIEURS = ['db/emails-activation-etablissement/retour-arriere.sql'];

const id = n => `ac71a700-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ADMIN = id(1);
const ETAB = id(2);
const PROPRIETAIRE = id(3);
const RH = id(4);
const INACTIF = id(5);
const ADMIN_GROUPE = id(7);
const ADMIN_PARTIEL = id(8);
const SIRET = '99195000000202';
const NOM = 'Clinique du Banc';

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) {
    const base = pathToFileURL(join(resolve(process.env.JOLENE_PGLITE_MODULES), '@electric-sql/pglite/dist/'));
    const { PGlite } = await import(new URL('index.js', base).href);
    const extensions = {};
    for (const nom of ['pgcrypto', 'uuid_ossp', 'pg_trgm']) extensions[nom] = (await import(new URL(`contrib/${nom}.js`, base).href))[nom];
    const db = await PGlite.create({ extensions });
    const executer = async sql => {
      const resultats = await db.exec(sql);
      // Même règle que le moteur psql de la CI : seule une dernière instruction SELECT/WITH est relue.
      if (!/^(SELECT|WITH)\b/i.test((decouper(sql).at(-1) ?? '').trim())) return [];
      const avecLignes = resultats.filter(r => Array.isArray(r.rows) && r.fields?.length);
      return avecLignes.length ? avecLignes.at(-1).rows : [];
    };
    return { executer, fermer: () => db.close() };
  }
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  const psql = moteurPsql({ spawn: spawnSync });
  return { executer: psql.executer, lot: psql.lot, fermer: async () => {} };
}

const compteAuth = (compte, role) => `('${compte}', '00000000-0000-0000-0000-000000000000', 'banc-activation-${compte.slice(-2)}@example.invalid',
        'authenticated', 'authenticated', '${JSON.stringify({ role })}', now())`;
const TOUS_LES_GROUPES = `ARRAY['Dashboard', 'Utilisateurs', 'Missions', 'Litiges & contrats', 'Finances', 'Messagerie',
              'Conformité & Technique', 'Fondateur']::text[]`;

/** Établissement au dossier incomplet (contrat non signé), quatre membres, deux administrateurs. */
const FIXTURES = `
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at)
VALUES ${[[ADMIN, 'ADMIN_PLATEFORME'], [ADMIN_PARTIEL, 'ADMIN_PLATEFORME'], [ETAB, 'ADMIN_ETABLISSEMENT'],
    [PROPRIETAIRE, 'ADMIN_ETABLISSEMENT'], [RH, 'ADMIN_ETABLISSEMENT'], [INACTIF, 'ADMIN_ETABLISSEMENT'],
    [ADMIN_GROUPE, 'ADMIN_ETABLISSEMENT']]
    .map(([compte, role]) => compteAuth(compte, role)).join(',\n       ')};
SET LOCAL session_replication_role = replica;
INSERT INTO public.etablissements (id, nom, siret, finess, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact,
                                   est_compte_test, statut_verification, siret_verifie, finess_verifie,
                                   representant_identite_verifiee, rattachement_verifie, contrat_service_signe,
                                   representant_piece_s3_key, verification_source_version)
VALUES ('${ETAB}', '${NOM}', '${SIRET}', '750000001', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001',
        'banc-activation-02@example.invalid', true, 'EN_COURS', true, true, true, true, false,
        '${ETAB}/piece-identite.pdf', 1);
INSERT INTO public.membres_etablissement (etablissement_id, user_id, role, actif)
VALUES ('${ETAB}', '${PROPRIETAIRE}', 'PROPRIETAIRE', true), ('${ETAB}', '${RH}', 'RH', true),
       ('${ETAB}', '${INACTIF}', 'PROPRIETAIRE', false), ('${ETAB}', '${ADMIN_GROUPE}', 'ADMIN_GROUPE', true);
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${ADMIN}', 'Banc', 'Admin', 'banc-activation-01@example.invalid', true, ${TOUS_LES_GROUPES}),
       ('${ADMIN_PARTIEL}', 'Banc', 'Partiel', 'banc-activation-08@example.invalid', true, ARRAY['Dashboard', 'Finances']::text[]);
SET LOCAL session_replication_role = origin;`;

const sous = compte => `
SELECT set_config('request.jwt.claim.sub', '${compte}', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', '{"sub":"${compte}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;`;

/** Ce que le banc relit après un parcours. */
const RELECTURE = `
SELECT
  (SELECT coalesce(jsonb_agg(jsonb_build_object('dest', right(n.destinataire_id::text, 2), 'type', n.type,
           'type_destinataire', n.type_destinataire, 'titre', n.titre, 'corps', n.corps, 'lien', n.lien,
           'type_ressource', n.type_ressource) ORDER BY n.cree_le, n.type_destinataire, n.type, n.destinataire_id), '[]'::jsonb)
     FROM public.notifications n WHERE n.id_ressource = '${ETAB}') AS notifications,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('dest', right(a.payload->>'destinataire_id', 2), 'type_action', a.type_action,
           'source', a.source, 'evenement', a.payload->>'type_evenement', 'corps', a.payload->>'corps', 'lien', a.payload->>'lien',
           'data', a.payload->'data') ORDER BY a.payload->>'type_evenement', a.payload->>'destinataire_id'), '[]'::jsonb)
     FROM public.externalisation_actions a WHERE a.source_id = '${ETAB}') AS pushs,
  (SELECT statut_verification::text FROM public.etablissements WHERE id = '${ETAB}') AS statut;`;

const REJET = `
SELECT set_config('banc.version', verification_source_version::text, true) FROM public.etablissements WHERE id = '${ETAB}';
${sous(ADMIN)}
SELECT set_config('banc.rejet', public.fn_admin_rejeter_dossier_etablissement('${ETAB}',
  current_setting('banc.version')::bigint,
  'Banc : pièce d identité illisible, merci de la redéposer')::text, true);
RESET ROLE;`;
const VALIDATION = `
SET LOCAL session_replication_role = replica;
-- Contrat signé et justificatif vérifié : les portes de la finalisation (rattachement recalculé) sont ouvertes.
UPDATE public.etablissements SET contrat_service_signe = true, justificatif_fonction_verifie = true WHERE id = '${ETAB}';
SET LOCAL session_replication_role = origin;
SELECT set_config('banc.version', verification_source_version::text, true) FROM public.etablissements WHERE id = '${ETAB}';
${sous(ADMIN)}
SELECT set_config('banc.validation', public.fn_admin_finaliser_verification_etablissement('${ETAB}',
  current_setting('banc.version')::bigint)::text, true);
RESET ROLE;`;

// Contexte sans session (auth.uid() NULL) : la fonction de blocage n'exempte alors personne.
const SANS_SESSION = `
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claims', '', true);`;

// Facture de commission échue et impayée (posée sans ses déclencheurs).
const FACTURE_ECHUE = `INSERT INTO public.factures (etablissement_id, numero_facture, montant_ht, montant_tva, montant_ttc, statut,
                             type_document, date_echeance)
VALUES ('${ETAB}', 'BANC-ACTIVATION-ECHUE', 100, 20, 120, 'EMISE', 'FACTURE', current_date - 10);`;

// Liste des administrateurs élargie (simulation d'un changement futur de fn_list_admin_user_ids) : tout administrateur
// actif, quels que soient ses groupes. Le filtre « Utilisateurs » du signalement doit alors écarter ADMIN_PARTIEL.
const LISTE_ELARGIE = `CREATE OR REPLACE FUNCTION public.fn_list_admin_user_ids() RETURNS SETOF uuid LANGUAGE sql STABLE
 SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $banc$ SELECT user_id FROM public.equipe_admin WHERE actif $banc$;`;

/** L'administrateur refuse puis valide le dossier (RPC réelles). `prealable` : état posé avant (hors déclencheurs). */
const decisions = (prealable = '') => `
BEGIN;
${FIXTURES}
SET LOCAL session_replication_role = replica;
${prealable}
SET LOCAL session_replication_role = origin;
${REJET}
${VALIDATION}
${RELECTURE}`;

/** Le représentant signe le contrat : le dossier devient complet. */
const dossierComplet = (prealable = '', ensuite = '') => `
BEGIN;
${FIXTURES}
${prealable}
UPDATE public.etablissements SET contrat_service_signe = true WHERE id = '${ETAB}';
${ensuite}
${RELECTURE}`;

const NOTIF_REJET = Object.freeze({
  type: 'DOCUMENT_REJETE', type_destinataire: 'ETABLISSEMENT', titre: 'Votre dossier doit être complété',
  corps: `L’équipe Jolene n’a pas pu valider le dossier de ${NOM}. Le motif et la marche à suivre sont indiqués sur la page d’activation.`,
  lien: '/etablissement/activer', type_ressource: 'etablissement',
});
const NOTIF_VALIDE = Object.freeze({
  type: 'DOCUMENT_VERIFIE', type_destinataire: 'ETABLISSEMENT', titre: 'Votre établissement est vérifié',
  corps: `L’équipe Jolene a validé le dossier de ${NOM}. Vous pouvez publier vos missions.`,
  lien: '/etablissement/missions/creer', type_ressource: 'etablissement',
});
const NOTIF_VALIDE_NEUTRE = Object.freeze({
  ...NOTIF_VALIDE, corps: `L’équipe Jolene a validé le dossier de ${NOM}.`, lien: '/etablissement/tableau-de-bord',
});
const NOTIF_ADMIN = Object.freeze({
  dest: ADMIN.slice(-2), type: 'SYSTEM', type_destinataire: 'ADMIN', titre: 'Dossier établissement prêt à vérifier',
  corps: 'Un dossier d’établissement complet (contrat signé, pièces déposées) attend la vérification de l’équipe.',
  lien: '/admin/verification-etablissements', type_ressource: 'dossier_etablissement_complet',
});
// Ordre de relecture : notifications par date puis destinataire (uuid croissant : 02, 03, 07).
const destinataires = [ETAB.slice(-2), PROPRIETAIRE.slice(-2), ADMIN_GROUPE.slice(-2)];
const pushDe = (dest, notif, evenement) => ({ dest, type_action: 'PUSH_NOTIF', source: 'AUTRE', evenement,
  corps: notif.corps, lien: notif.lien, data: { lien: notif.lien, etablissement_id: ETAB } });

const erreurDe = async (executer, sql) => {
  try {
    await executer(sql);
    return null;
  } catch (e) {
    return String(e.message);
  } finally {
    await executer('ROLLBACK;').catch(() => {});
  }
};

/** Assertions de l'après ; la contre-épreuve les rejoue sur les corps d'avant. */
export async function verifierApres(executer) {
  const un = async sql => {
    try {
      return (await executer(sql))[0];
    } finally {
      await executer('ROLLBACK;').catch(() => {});
    }
  };
  // Refus puis validation, publication possible.
  const d = await un(decisions());
  assert.equal(d.statut, 'VERIFIE', 'validation appliquée');
  assert.deepEqual(d.notifications, [
    ...destinataires.map(dest => ({ dest, ...NOTIF_REJET })),
    ...destinataires.map(dest => ({ dest, ...NOTIF_VALIDE })),
  ], 'refus puis validation : une notification par destinataire et par décision (ni RH ni membre inactif)');
  assert.deepEqual(d.pushs, [
    ...destinataires.map(dest => pushDe(dest, NOTIF_REJET, 'ETABLISSEMENT_REJETE')),
    ...destinataires.map(dest => pushDe(dest, NOTIF_VALIDE, 'ETABLISSEMENT_VERIFIE')),
  ], 'une demande de push par notification');
  assert.doesNotMatch(JSON.stringify(d), /illisible|99195000000202/, 'ni motif ni SIRET annoncés');

  // Validation sans publication possible : texte neutre, tableau de bord.
  for (const [prealable, cas] of [
    [`UPDATE public.etablissements SET type = 'PHARMACIE_OFFICINE' WHERE id = '${ETAB}';`, 'officine'],
    [`UPDATE public.etablissements SET bloque_auto_le = now() WHERE id = '${ETAB}';`, 'publication suspendue'],
    [FACTURE_ECHUE, 'facture échue impayée'],
  ]) {
    const n = await un(decisions(prealable));
    assert.equal(n.statut, 'VERIFIE', `${cas} : validation appliquée`);
    assert.deepEqual(n.notifications.filter(x => x.type === 'DOCUMENT_VERIFIE'),
      destinataires.map(dest => ({ dest, ...NOTIF_VALIDE_NEUTRE })), `${cas} : texte neutre, sans « publier »`);
  }

  // Prédicat de publication = fonction de blocage (hors exemption des administrateurs) + officines.
  const equivalence = await un(`
BEGIN;
${FIXTURES}
${VALIDATION}
${SANS_SESSION}
SELECT jsonb_agg(jsonb_build_object('cas', c.cas, 'predicat', c.predicat, 'blocage', c.blocage) ORDER BY c.cas) AS cas FROM (
  SELECT 'a_valide' AS cas, private.fn_etablissement_peut_publier('${ETAB}') AS predicat, public.fn_blocage_publication_etab('${ETAB}') IS NULL AS blocage
) c;`);
  assert.deepEqual(equivalence.cas, [{ cas: 'a_valide', predicat: true, blocage: true }]);
  for (const [changement, cas] of [
    ['bloque_auto_le = now()', 'suspendu'], ['contrat_service_signe = false', 'contrat'],
    ['peut_publier_missions = false', 'non publiable'], ['finess_verifie = false', 'finess'],
    ["statut_verification = 'EN_COURS'", 'en cours'], ['supprime_le = now()', 'supprimé'],
  ]) {
    const e = await un(`
BEGIN;
${FIXTURES}
${VALIDATION}
${SANS_SESSION}
SET LOCAL session_replication_role = replica;
UPDATE public.etablissements SET ${changement} WHERE id = '${ETAB}';
SET LOCAL session_replication_role = origin;
SELECT private.fn_etablissement_peut_publier('${ETAB}') AS predicat, public.fn_blocage_publication_etab('${ETAB}') IS NULL AS blocage;`);
    assert.deepEqual({ ...e }, { predicat: false, blocage: false }, `${cas} : même verdict que la fonction de blocage`);
  }
  const officine = await un(`
BEGIN;
${FIXTURES}
${VALIDATION}
${SANS_SESSION}
SET LOCAL session_replication_role = replica;
UPDATE public.etablissements SET type = 'PHARMACIE_OFFICINE' WHERE id = '${ETAB}';
SET LOCAL session_replication_role = origin;
SELECT private.fn_etablissement_peut_publier('${ETAB}') AS predicat, public.fn_blocage_publication_etab('${ETAB}') IS NULL AS blocage;`);
  assert.deepEqual({ ...officine }, { predicat: false, blocage: true }, 'officine : seule différence, le refus des officines');
  const facture = await un(`
BEGIN;
${FIXTURES}
${VALIDATION}
${SANS_SESSION}
SET LOCAL session_replication_role = replica;
${FACTURE_ECHUE}
SET LOCAL session_replication_role = origin;
SELECT private.fn_etablissement_peut_publier('${ETAB}') AS predicat, public.fn_blocage_publication_etab('${ETAB}') IS NULL AS blocage;`);
  assert.deepEqual({ ...facture }, { predicat: false, blocage: false }, 'facture échue impayée : même verdict que la fonction de blocage');

  // Échec de l'annonce : avalé, la décision aboutit.
  const echec = await un(decisions(`ALTER TABLE public.notifications ADD CONSTRAINT banc_annonce_refusee CHECK (type NOT IN ('DOCUMENT_VERIFIE', 'DOCUMENT_REJETE')) NOT VALID;`));
  assert.equal(echec.statut, 'VERIFIE', 'annonce en échec : la validation aboutit quand même');
  assert.deepEqual([echec.notifications, echec.pushs], [[], []], 'annonce en échec : rien de partiel');

  // Statut inchangé ou EN_COURS : aucune annonce.
  const meme = await un(dossierComplet('', `
UPDATE public.etablissements SET statut_verification = 'EN_COURS' WHERE id = '${ETAB}';
UPDATE public.etablissements SET modifie_le = now() WHERE id = '${ETAB}';`));
  assert.deepEqual(meme.pushs, [], 'statut inchangé ou EN_COURS : aucune annonce');

  // Dossier prêt à vérifier.
  const complet = await un(dossierComplet());
  assert.deepEqual(complet.notifications, [NOTIF_ADMIN], 'une notification par administrateur ayant le groupe Utilisateurs');
  assert.deepEqual(complet.pushs, [], 'aucun push aux administrateurs');
  assert.doesNotMatch(JSON.stringify(complet), new RegExp(`${NOM}|${SIRET}`), 'aucune donnée de l’établissement');
  const elargie = await un(dossierComplet(LISTE_ELARGIE));
  assert.deepEqual(elargie.notifications, [NOTIF_ADMIN],
    'liste des administrateurs élargie : l’administrateur sans le groupe Utilisateurs reste écarté');
  const reste = await un(dossierComplet('', `
UPDATE public.etablissements SET modifie_le = now() WHERE id = '${ETAB}';
UPDATE public.etablissements SET finess = '750000002' WHERE id = '${ETAB}';`));
  assert.deepEqual(reste.notifications, [NOTIF_ADMIN], 'toujours complet et en attente : pas de seconde alerte');
  const cycle = await un(dossierComplet(`SET LOCAL session_replication_role = replica;
UPDATE public.etablissements SET justificatif_fonction_s3_key = '${ETAB}/justificatif.pdf' WHERE id = '${ETAB}';
SET LOCAL session_replication_role = origin;`, `${REJET}
UPDATE public.etablissements SET representant_piece_s3_key = '${ETAB}/piece-identite-2.pdf' WHERE id = '${ETAB}';`));
  assert.equal(cycle.statut, 'EN_COURS', 'pièce redéposée : le dossier refusé revient dans la file');
  assert.deepEqual(cycle.notifications.filter(n => n.type === 'SYSTEM'), [NOTIF_ADMIN, NOTIF_ADMIN],
    'refus puis pièce redéposée : une nouvelle alerte (une par cycle)');
  const incomplet = await un(dossierComplet(`UPDATE public.etablissements SET finess = NULL WHERE id = '${ETAB}';`));
  assert.deepEqual(incomplet.notifications, [], 'FINESS absent : dossier incomplet, aucune notification');
  const sansJustif = await un(dossierComplet(`SET LOCAL session_replication_role = replica;
UPDATE public.etablissements SET rattachement_verifie = false WHERE id = '${ETAB}';
SET LOCAL session_replication_role = origin;`));
  assert.deepEqual(sansJustif.notifications, [], 'rattachement non vérifié sans justificatif : incomplet');
  const signalEchec = await un(dossierComplet(`ALTER TABLE public.notifications ADD CONSTRAINT banc_signal_refuse CHECK (type <> 'SYSTEM') NOT VALID;`));
  assert.deepEqual(signalEchec.notifications, [], 'signalement en échec : avalé');
  const signe = await un(`BEGIN;
${FIXTURES}
ALTER TABLE public.notifications ADD CONSTRAINT banc_signal_refuse CHECK (type <> 'SYSTEM') NOT VALID;
UPDATE public.etablissements SET contrat_service_signe = true WHERE id = '${ETAB}';
SELECT contrat_service_signe FROM public.etablissements WHERE id = '${ETAB}';`);
  assert.equal(signe.contrat_service_signe, true, 'signalement en échec : la signature est gardée');
}

const ETAT = `SELECT
  (SELECT string_agg(i.signature || ':' || i.categorie || ':' || (i.definition_md5 = md5(p.prosrc))::text, ',' ORDER BY i.signature)
     FROM private.security_definer_inventory i JOIN pg_proc p ON p.oid = to_regprocedure(i.signature)
    WHERE i.signature LIKE 'private.fn_trg_%etablissement%') AS inventaire_nouveau,
  (SELECT string_agg(t.tgname || ':' || t.tgenabled::text, ',' ORDER BY t.tgname) FROM pg_trigger t
    WHERE t.tgrelid = 'public.etablissements'::regclass AND t.tgname IN ('trg_zz_annoncer_decision_etablissement', 'trg_zz_signaler_dossier_etablissement_complet')) AS declencheurs,
  (SELECT string_agg(p.oid::regprocedure::text || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':'
       || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || ':' || has_function_privilege('anon', p.oid, 'EXECUTE')::text, ','
       ORDER BY p.proname)
     FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace
      AND (p.proname LIKE 'fn_trg_%etablissement%' OR p.proname = 'fn_etablissement_peut_publier')) AS fonctions`;

const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'ac71a700%') AS comptes,
  (SELECT count(*)::int FROM public.etablissements WHERE id::text LIKE 'ac71a700%') AS etablissements,
  (SELECT count(*)::int FROM public.notifications WHERE destinataire_id::text LIKE 'ac71a700%') AS notifications,
  (SELECT count(*)::int FROM public.externalisation_actions WHERE source_id::text LIKE 'ac71a700%') AS pushs;`;

test('activation de l’établissement : décision et dossier prêt à vérifier annoncés', { timeout: 900_000 }, async () => {
  const m = await moteur();
  const { executer } = m;
  const refuse = async (sql, motif) => assert.match(String(await erreurDe(executer, sql) ?? 'aucun refus'), motif);
  const avant = racineAvant(DUMP_AVANT_ACTIVATION_ETABLISSEMENT);
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);
    const migration = readFileSync(join(RACINE, MIGRATION), 'utf8');

    // Le chargeur rejoue la dernière définition de chaque fonction `private.*` des migrations du dépôt, celles de
    // cette migration comprises : le retour arrière les retire, pour partir de l'état de production. Il en va de même
    // des migrations postérieures qui ajoutent des fonctions `private.*` (e-mails de l'activation, 20261222090000) :
    // leur retour arrière passe d'abord, sans sa partie contrainte (le dump épinglé porte déjà la liste de production).
    for (const posterieur of RETOURS_POSTERIEURS.filter(f => existsSync(join(RACINE, f)))) {
      await executer(readFileSync(join(RACINE, posterieur), 'utf8').replace(/ALTER TABLE public\.emails_envoyes[\s\S]*$/, ''));
    }
    await executer(readFileSync(join(RACINE, RETOUR), 'utf8'));

    // 1. Constat avant, puis contre-épreuve.
    const etatAvant = (await executer(ETAT))[0];
    assert.deepEqual({ ...etatAvant }, { inventaire_nouveau: null, declencheurs: null, fonctions: null });
    const constat = (await executer(decisions()))[0];
    await executer('ROLLBACK;');
    assert.equal(constat.statut, 'VERIFIE');
    assert.deepEqual([constat.notifications, constat.pushs], [[], []], 'avant : décisions muettes');
    const complet = (await executer(dossierComplet()))[0];
    await executer('ROLLBACK;');
    assert.deepEqual(complet.notifications, [], 'avant : dossier complet muet');
    await assert.rejects(() => verifierApres(executer), /une notification par destinataire/);

    // 2. Préflight : refus avant toute écriture.
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION public.fn_blocage_publication_etab(p_etab_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public' AS $banc$ BEGIN RETURN NULL; END $banc$;
${migration}`, /ACTIVATION_PREFLIGHT : fn_blocage_publication_etab\(uuid\) absente ou différente de la définition LIVE relue/);
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION public.fn_list_admin_user_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth' AS $banc$ SELECT id FROM auth.users $banc$;
${migration}`, /ACTIVATION_PREFLIGHT : fn_list_admin_user_ids\(\) absente ou différente de la définition LIVE relue/);
    await refuse(`BEGIN;
CREATE FUNCTION public.banc_autre() RETURNS trigger LANGUAGE plpgsql AS $banc$ BEGIN RETURN NULL; END $banc$;
CREATE TRIGGER trg_zz_annoncer_decision_etablissement AFTER UPDATE ON public.etablissements FOR EACH ROW EXECUTE FUNCTION public.banc_autre();
${migration}`, /ACTIVATION_PREFLIGHT : un déclencheur du même nom existe déjà avec une autre fonction/);
    assert.deepEqual((await executer(ETAT))[0], etatAvant, 'un refus du préflight a laissé une trace');

    // 3. Migration, puis rejeu sans effet.
    await executer(migration);
    const etatApres = (await executer(ETAT))[0];
    assert.equal(etatApres.inventaire_nouveau,
      'private.fn_trg_annoncer_decision_etablissement():SERVICE_ONLY_REVOQUE:true,private.fn_trg_signaler_dossier_etablissement_complet():SERVICE_ONLY_REVOQUE:true');
    assert.equal(etatApres.declencheurs, 'trg_zz_annoncer_decision_etablissement:O,trg_zz_signaler_dossier_etablissement_complet:O');
    assert.equal(etatApres.fonctions,
      'private.fn_etablissement_peut_publier(uuid):false:search_path="":false:false,'
      + 'private.fn_trg_annoncer_decision_etablissement():true:search_path="":false:false,'
      + 'private.fn_trg_signaler_dossier_etablissement_complet():true:search_path="":false:false');
    await executer(migration);
    const etatRejeu = (await executer(ETAT))[0];
    assert.deepEqual({ ...etatRejeu }, { ...etatApres }, 'le rejeu a modifié un objet');

    // 4. Parcours de l'après.
    await verifierApres(executer);

    // 5. Retour arrière (annulé) : déclencheurs et fonctions retirés.
    const retour = (await executer(`BEGIN;
${readFileSync(join(RACINE, RETOUR), 'utf8')}
${ETAT};`))[0];
    await executer('ROLLBACK;');
    assert.deepEqual({ ...retour }, { inventaire_nouveau: null, declencheurs: null, fonctions: null });
    assert.deepEqual((await executer(ETAT))[0], etatRejeu, 'le retour arrière annulé a laissé une trace');

    assert.deepEqual((await executer(RESIDUS))[0], { comptes: 0, etablissements: 0, notifications: 0, pushs: 0 });
    console.log('Banc activation : constat muet avant et contre-épreuve, préflight refusé trois fois, migration et rejeu, '
      + 'refus puis validation annoncés (3 destinataires, nom de l’établissement), texte neutre sans publication possible, '
      + 'prédicat de publication équivalent à la fonction de blocage, échecs avalés, alerte par cycle, retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
