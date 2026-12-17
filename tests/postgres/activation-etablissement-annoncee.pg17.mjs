// Activation de l'établissement annoncée (migration 20261221090000) : preuve en exécution.
//
// Schéma du dépôt épinglé AVANT la migration (re-baseline du 15/12/2026, #1261), puis la migration telle quelle.
// Chaque parcours tourne dans une transaction annulée ; les décisions passent par les RPC d'administration réelles
// (fn_admin_rejeter_dossier_etablissement, fn_admin_finaliser_verification_etablissement) et le brouillon par la RPC réelle
// fn_enregistrer_parcours_inscription, sous le rôle authenticated.
//
// Prouvé ici :
//   1. constat avant : refus et validation du dossier sans aucune notification ni demande de push ; dossier devenu
//      complet sans aucune notification aux administrateurs ; nature TVA refusée dans le brouillon ; contre-épreuve :
//      les assertions de l'après échouent sur ces corps ;
//   2. préflight : corps de fn_enregistrer_parcours_inscription différent, droit anon, catégorie d'inventaire
//      inattendue, déclencheur homonyme d'une autre fonction → refus avant toute écriture ;
//   3. après : REJETE puis VERIFIE → une notification et une demande PUSH_NOTIF par destinataire (compte de
//      l'établissement et membre PROPRIETAIRE ; ni le membre RH ni le membre inactif), lien attendu, motif absent ;
//      même statut réécrit → rien de plus ; dossier devenu complet → une notification SYSTEM par administrateur, sans
//      nom ni SIRET, une seule fois même si le dossier redevient incomplet puis complet ; dossier incomplet → rien ;
//      brouillon : natureTvaPrestation acceptée pour les deux valeurs, refusée pour une autre valeur, un non-texte ou
//      une mission salariée ; brouillon sans la clé et ancien brouillon relus tels quels ;
//   4. attributs, droits et inventaire SECURITY DEFINER ; rejeu sans effet ;
//   5. retour arrière (db/activation-etablissement-annoncee/) : définition d'avant et retrait des déclencheurs ;
//      aucun résidu.
//
// Non prouvé ici : la remise du push (send-push, appareils) ni l'affichage, prouvés par la recette simulée.
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/activation-etablissement-annoncee.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { charger, decouper, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { spawnSync } from 'node:child_process';
import { DUMP_AVANT_ACTIVATION_ETABLISSEMENT, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION = 'supabase/migrations/20261221090000_activation_etablissement_annoncee.sql';
export const BASE_CI = 'activation_etablissement_banc';
export const AVANT = 'db/activation-etablissement-annoncee/avant/fn_enregistrer_parcours_inscription.sql';
export const RETOUR = 'db/activation-etablissement-annoncee/retour-arriere.sql';
export const CORPS = Object.freeze({ avant: '264710000d64df17a90ac5ac280ab6e5', apres: '7b0fe478cf5173e369fa31dbb1f41ca1' });

const id = n => `ac71a700-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ADMIN = id(1);
const ETAB = id(2);
const PROPRIETAIRE = id(3);
const RH = id(4);
const INACTIF = id(5);
const BROUILLON = id(6);
const SIRET = '99195000000202';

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

/** Établissement au dossier incomplet (contrat non signé), trois membres, un administrateur, un brouillon. */
const FIXTURES = `
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at)
VALUES ${[[ADMIN, 'ADMIN_PLATEFORME'], [ETAB, 'ADMIN_ETABLISSEMENT'], [PROPRIETAIRE, 'ADMIN_ETABLISSEMENT'],
    [RH, 'ADMIN_ETABLISSEMENT'], [INACTIF, 'ADMIN_ETABLISSEMENT'], [BROUILLON, 'INCONNU']]
    .map(([compte, role]) => compteAuth(compte, role)).join(',\n       ')};
SET LOCAL session_replication_role = replica;
INSERT INTO public.etablissements (id, nom, siret, finess, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact,
                                   est_compte_test, statut_verification, siret_verifie, finess_verifie,
                                   representant_identite_verifiee, rattachement_verifie, contrat_service_signe,
                                   representant_piece_s3_key, verification_source_version)
VALUES ('${ETAB}', 'Banc activation', '${SIRET}', '750000001', 'CLINIQUE_PRIVEE', '1 rue du Banc', 'Paris', '75001',
        'banc-activation-02@example.invalid', true, 'EN_COURS', true, true, true, true, false,
        '${ETAB}/piece-identite.pdf', 1);
INSERT INTO public.membres_etablissement (etablissement_id, user_id, role, actif)
VALUES ('${ETAB}', '${PROPRIETAIRE}', 'PROPRIETAIRE', true), ('${ETAB}', '${RH}', 'RH', true),
       ('${ETAB}', '${INACTIF}', 'PROPRIETAIRE', false);
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${ADMIN}', 'Banc', 'Admin', 'banc-activation-01@example.invalid', true,
        ARRAY['Dashboard', 'Utilisateurs', 'Missions', 'Litiges & contrats', 'Finances', 'Messagerie',
              'Conformité & Technique', 'Fondateur']::text[]);
INSERT INTO public.parcours_inscription (user_id, type_compte, donnees, consentement_cgv_le)
VALUES ('${BROUILLON}', 'ETABLISSEMENT',
        '{"brouillonMission":true,"missionFormulaire":{"intitule":"Ancien brouillon","contratPreference":"TOUS"}}', now());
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
           'type_ressource', n.type_ressource) ORDER BY n.type_destinataire, n.type, n.destinataire_id), '[]'::jsonb)
     FROM public.notifications n WHERE n.id_ressource = '${ETAB}') AS notifications,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('dest', right(a.payload->>'destinataire_id', 2), 'type_action', a.type_action,
           'source', a.source, 'evenement', a.payload->>'type_evenement', 'lien', a.payload->>'lien',
           'data', a.payload->'data') ORDER BY a.payload->>'type_evenement', a.payload->>'destinataire_id'), '[]'::jsonb)
     FROM public.externalisation_actions a WHERE a.source_id = '${ETAB}') AS pushs,
  (SELECT statut_verification FROM public.etablissements WHERE id = '${ETAB}') AS statut;`;

/** L'administrateur refuse puis valide le dossier (RPC réelles), avec un refus réécrit entre les deux. */
const DECISIONS = `
BEGIN;
${FIXTURES}
${sous(ADMIN)}
SELECT set_config('banc.rejet', public.fn_admin_rejeter_dossier_etablissement('${ETAB}', 1,
  'Banc : pièce d identité illisible, merci de la redéposer')::text, true);
RESET ROLE;
SET LOCAL session_replication_role = replica;
-- Contrat signé et justificatif vérifié : les portes de la finalisation (rattachement recalculé) sont ouvertes.
UPDATE public.etablissements SET contrat_service_signe = true, justificatif_fonction_verifie = true WHERE id = '${ETAB}';
SET LOCAL session_replication_role = origin;
SELECT set_config('banc.version', verification_source_version::text, true) FROM public.etablissements WHERE id = '${ETAB}';
${sous(ADMIN)}
SELECT set_config('banc.validation', public.fn_admin_finaliser_verification_etablissement('${ETAB}',
  current_setting('banc.version')::bigint)::text, true);
RESET ROLE;
${RELECTURE}`;

/** Le représentant signe le contrat : le dossier devient complet. `prealable` : contexte avant la signature. */
const dossierComplet = (prealable = '', ensuite = '') => `
BEGIN;
${FIXTURES}
${prealable}
UPDATE public.etablissements SET contrat_service_signe = true WHERE id = '${ETAB}';
${ensuite}
${RELECTURE}`;

/** Brouillon de mission envoyé par le compte en inscription ; rend la ligne relue ou l'erreur. */
const brouillon = mission => `
BEGIN;
${FIXTURES}
${sous(BROUILLON)}
SELECT public.fn_enregistrer_parcours_inscription('${JSON.stringify({ brouillonMission: true, missionFormulaire: mission }).replace(/'/g, "''")}'::jsonb)
  #> '{donnees,missionFormulaire}' AS mission;`;

// Ancien brouillon (sans nature TVA) : un nouvel enregistrement d'une autre clé le rend intact.
// Aucun commentaire SQL devant le SELECT final : le moteur psql de la CI ne relit qu'une instruction qui commence par SELECT.
const ANCIEN = `
BEGIN;
${FIXTURES}
${sous(BROUILLON)}
SELECT public.fn_enregistrer_parcours_inscription('{"missionVille":"Lyon"}'::jsonb) #> '{donnees,missionFormulaire}' AS mission;`;

const NOTIF_REJET = Object.freeze({
  type: 'DOCUMENT_REJETE', type_destinataire: 'ETABLISSEMENT', titre: 'Votre dossier doit être complété',
  corps: 'L’équipe Jolene n’a pas pu valider votre dossier. Le motif et les éléments à reprendre sont indiqués sur la page d’activation.',
  lien: '/etablissement/activer', type_ressource: 'etablissement',
});
const NOTIF_VALIDE = Object.freeze({
  type: 'DOCUMENT_VERIFIE', type_destinataire: 'ETABLISSEMENT', titre: 'Votre établissement est vérifié',
  corps: 'L’équipe Jolene a validé votre dossier. Vous pouvez publier vos missions.',
  lien: '/etablissement/missions/creer', type_ressource: 'etablissement',
});
const NOTIF_ADMIN = Object.freeze({
  dest: ADMIN.slice(-2), type: 'SYSTEM', type_destinataire: 'ADMIN', titre: 'Dossier établissement prêt à vérifier',
  corps: 'Un établissement a terminé son dossier (contrat signé, pièces déposées). Il attend la vérification de l’équipe.',
  lien: '/admin/verification-etablissements', type_ressource: 'dossier_etablissement_complet',
});
const destinataires = [ETAB.slice(-2), PROPRIETAIRE.slice(-2)];
const push = (dest, evenement, lien) => ({ dest, type_action: 'PUSH_NOTIF', source: 'AUTRE', evenement, lien,
  data: { lien, etablissement_id: ETAB } });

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
  const decisions = await un(DECISIONS);
  assert.equal(decisions.statut, 'VERIFIE', 'validation appliquée');
  assert.deepEqual(decisions.notifications, [
    ...destinataires.map(dest => ({ dest, ...NOTIF_REJET })),
    ...destinataires.map(dest => ({ dest, ...NOTIF_VALIDE })),
  ], 'refus puis validation : une notification par destinataire et par décision (ni RH ni membre inactif)');
  assert.deepEqual(decisions.pushs, [
    ...destinataires.map(dest => push(dest, 'ETABLISSEMENT_REJETE', '/etablissement/activer')),
    ...destinataires.map(dest => push(dest, 'ETABLISSEMENT_VERIFIE', '/etablissement/missions/creer')),
  ], 'une demande de push par notification');
  assert.doesNotMatch(JSON.stringify(decisions), /illisible|Banc activation|99195000000202/, 'ni motif, ni nom, ni SIRET annoncés');

  const meme = await un(dossierComplet('', `
UPDATE public.etablissements SET statut_verification = 'EN_COURS' WHERE id = '${ETAB}';
UPDATE public.etablissements SET modifie_le = now() WHERE id = '${ETAB}';`));
  assert.deepEqual(meme.pushs, [], 'statut inchangé ou EN_COURS : aucune annonce');

  const complet = await un(dossierComplet());
  assert.deepEqual(complet.notifications, [NOTIF_ADMIN], 'dossier complet : une notification par administrateur');
  assert.deepEqual(complet.pushs, [], 'aucun push aux administrateurs');
  const deuxFois = await un(dossierComplet('', `
UPDATE public.etablissements SET representant_piece_s3_key = NULL WHERE id = '${ETAB}';
UPDATE public.etablissements SET representant_piece_s3_key = '${ETAB}/piece-identite-2.pdf' WHERE id = '${ETAB}';`));
  assert.deepEqual(deuxFois.notifications, [NOTIF_ADMIN], 'une seule fois par dossier');
  const incomplet = await un(dossierComplet(`UPDATE public.etablissements SET finess = NULL WHERE id = '${ETAB}';`));
  assert.deepEqual(incomplet.notifications, [], 'FINESS absent : dossier incomplet, aucune notification');
  const sansJustif = await un(dossierComplet(`SET LOCAL session_replication_role = replica;
UPDATE public.etablissements SET rattachement_verifie = false WHERE id = '${ETAB}';
SET LOCAL session_replication_role = origin;`));
  assert.deepEqual(sansJustif.notifications, [], 'rattachement non vérifié sans justificatif : incomplet');

  for (const nature of ['SOIN_THERAPEUTIQUE_EXONERE', 'PRESTATION_TAXABLE']) {
    const lu = await un(brouillon({ intitule: 'Renfort', contratPreference: 'TOUS', natureTvaPrestation: nature }));
    assert.deepEqual(lu.mission, { intitule: 'Renfort', contratPreference: 'TOUS', natureTvaPrestation: nature }, `${nature} gardée`);
  }
  const sansCle = await un(brouillon({ intitule: 'Renfort', contratPreference: 'SALARIE' }));
  assert.deepEqual(sansCle.mission, { intitule: 'Renfort', contratPreference: 'SALARIE' }, 'brouillon sans nature TVA accepté');
  assert.deepEqual((await un(ANCIEN)).mission, { intitule: 'Ancien brouillon', contratPreference: 'TOUS' }, 'ancien brouillon lisible');
  for (const [mission, cas] of [
    [{ contratPreference: 'TOUS', natureTvaPrestation: 'AUTRE' }, 'valeur inconnue'],
    [{ contratPreference: 'TOUS', natureTvaPrestation: true }, 'non-texte'],
    [{ contratPreference: 'LIBERAL', natureTvaPrestation: null }, 'null'],
    [{ contratPreference: 'SALARIE', natureTvaPrestation: 'PRESTATION_TAXABLE' }, 'mission salariée'],
  ]) {
    assert.match(String(await erreurDe(executer, brouillon(mission))), /Brouillon de mission invalide\./, `refus : ${cas}`);
  }
}

const ETAT = `SELECT
  (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.fn_enregistrer_parcours_inscription(jsonb)')) AS corps,
  (SELECT md5(concat_ws('|', pg_get_userbyid(p.proowner), p.prosecdef::text, p.provolatile::text, format_type(p.prorettype, NULL),
      pg_get_function_arguments(p.oid), coalesce(p.proconfig::text, ''), coalesce(p.proacl::text, '')))
     FROM pg_proc p WHERE p.oid = to_regprocedure('public.fn_enregistrer_parcours_inscription(jsonb)')) AS attributs,
  (SELECT i.definition_md5 FROM private.security_definer_inventory i WHERE i.signature = 'fn_enregistrer_parcours_inscription(jsonb)') AS inventaire,
  (SELECT string_agg(i.signature || ':' || i.categorie || ':' || (i.definition_md5 = md5(p.prosrc))::text, ',' ORDER BY i.signature)
     FROM private.security_definer_inventory i JOIN pg_proc p ON p.oid = to_regprocedure(i.signature)
    WHERE i.signature LIKE 'private.fn_trg_%etablissement%') AS inventaire_nouveau,
  (SELECT string_agg(t.tgname || ':' || t.tgenabled::text, ',' ORDER BY t.tgname) FROM pg_trigger t
    WHERE t.tgrelid = 'public.etablissements'::regclass AND t.tgname IN ('trg_zz_annoncer_decision_etablissement', 'trg_zz_signaler_dossier_etablissement_complet')) AS declencheurs,
  (SELECT string_agg(p.oid::regprocedure::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':'
       || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || ':' || has_function_privilege('anon', p.oid, 'EXECUTE')::text, ','
       ORDER BY p.proname)
     FROM pg_proc p WHERE p.pronamespace = 'private'::regnamespace AND p.proname LIKE 'fn_trg_%etablissement%') AS fonctions,
  to_regclass('public.uniq_notif_dossier_etablissement_complet')::text AS index_unique`;

const RESIDUS = `SELECT
  (SELECT count(*)::int FROM auth.users WHERE id::text LIKE 'ac71a700%') AS comptes,
  (SELECT count(*)::int FROM public.etablissements WHERE id::text LIKE 'ac71a700%') AS etablissements,
  (SELECT count(*)::int FROM public.notifications WHERE destinataire_id::text LIKE 'ac71a700%') AS notifications,
  (SELECT count(*)::int FROM public.externalisation_actions WHERE source_id::text LIKE 'ac71a700%') AS pushs;`;

test('activation de l’établissement : décision et dossier complet annoncés, nature TVA gardée', { timeout: 900_000 }, async () => {
  const m = await moteur();
  const { executer } = m;
  const refuse = async (sql, motif) => assert.match(String(await erreurDe(executer, sql) ?? 'aucun refus'), motif);
  const avant = racineAvant(DUMP_AVANT_ACTIVATION_ETABLISSEMENT);
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);
    // Inventaire : données absentes d'un dump de schéma ; ligne de production relue le 17/12/2026.
    await executer(`INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
VALUES ('fn_enregistrer_parcours_inscription(jsonb)', 'RPC_UTILISATEUR_AUTH_INTERNE', '${CORPS.avant}', 'Banc : ligne de production', now())
ON CONFLICT (signature) DO UPDATE SET categorie = EXCLUDED.categorie, definition_md5 = EXCLUDED.definition_md5;`);
    const migration = readFileSync(join(RACINE, MIGRATION), 'utf8');

    // 1. Constat avant, puis contre-épreuve.
    const etatAvant = (await executer(ETAT))[0];
    assert.equal(etatAvant.corps, CORPS.avant, 'corps LIVE du relevé');
    assert.equal(etatAvant.declencheurs, null);
    const constat = (await executer(DECISIONS))[0];
    await executer('ROLLBACK;');
    assert.equal(constat.statut, 'VERIFIE');
    assert.deepEqual([constat.notifications, constat.pushs], [[], []], 'avant : décisions muettes');
    const complet = (await executer(dossierComplet()))[0];
    await executer('ROLLBACK;');
    assert.deepEqual(complet.notifications, [], 'avant : dossier complet muet');
    assert.match(String(await erreurDe(executer, brouillon({ contratPreference: 'TOUS', natureTvaPrestation: 'PRESTATION_TAXABLE' }))),
      /Brouillon de mission invalide\./, 'avant : nature TVA refusée dans le brouillon');
    await assert.rejects(() => verifierApres(executer), /une notification par destinataire/);

    // 2. Préflight : refus avant toute écriture.
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION public.fn_enregistrer_parcours_inscription(p_donnees jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth' AS $banc$ BEGIN RETURN p_donnees; END $banc$;
${migration}`, /ACTIVATION_PREFLIGHT : fn_enregistrer_parcours_inscription différente de la définition LIVE relue/);
    await refuse(`BEGIN;
GRANT EXECUTE ON FUNCTION public.fn_enregistrer_parcours_inscription(jsonb) TO anon;
${migration}`, /ACTIVATION_PREFLIGHT : fn_enregistrer_parcours_inscription : droits inattendus/);
    await refuse(`BEGIN;
UPDATE private.security_definer_inventory SET categorie = 'MIXTE_TENANT_ADMIN' WHERE signature = 'fn_enregistrer_parcours_inscription(jsonb)';
${migration}`, /ACTIVATION_PREFLIGHT : inventaire SECURITY DEFINER de fn_enregistrer_parcours_inscription inattendu/);
    await refuse(`BEGIN;
CREATE FUNCTION public.banc_autre() RETURNS trigger LANGUAGE plpgsql AS $banc$ BEGIN RETURN NULL; END $banc$;
CREATE TRIGGER trg_zz_annoncer_decision_etablissement AFTER UPDATE ON public.etablissements FOR EACH ROW EXECUTE FUNCTION public.banc_autre();
${migration}`, /ACTIVATION_PREFLIGHT : un déclencheur du même nom existe déjà avec une autre fonction/);
    assert.deepEqual((await executer(ETAT))[0], etatAvant, 'un refus du préflight a laissé une trace');

    // 3. Migration, puis rejeu sans effet.
    await executer(migration);
    const etatApres = (await executer(ETAT))[0];
    assert.equal(etatApres.corps, CORPS.apres);
    assert.equal(etatApres.attributs, etatAvant.attributs, 'propriétaire, SECURITY DEFINER, search_path, droits ou signature modifiés');
    assert.equal(etatApres.inventaire, CORPS.apres, 'inventaire réaligné');
    assert.equal(etatApres.inventaire_nouveau,
      'private.fn_trg_annoncer_decision_etablissement():SERVICE_ONLY_REVOQUE:true,private.fn_trg_signaler_dossier_etablissement_complet():SERVICE_ONLY_REVOQUE:true');
    assert.equal(etatApres.declencheurs, 'trg_zz_annoncer_decision_etablissement:O,trg_zz_signaler_dossier_etablissement_complet:O');
    assert.equal(etatApres.fonctions,
      'private.fn_trg_annoncer_decision_etablissement():search_path="":false:false,private.fn_trg_signaler_dossier_etablissement_complet():search_path="":false:false');
    assert.equal(etatApres.index_unique, 'uniq_notif_dossier_etablissement_complet');
    await executer(migration);
    const etatRejeu = (await executer(ETAT))[0];
    assert.deepEqual({ ...etatRejeu }, { ...etatApres }, 'le rejeu a modifié un objet');

    // 4. Parcours de l'après.
    await verifierApres(executer);

    // 5. Retour arrière (annulé) : corps d'avant, déclencheurs et fonctions retirés.
    const retour = (await executer(`BEGIN;
${readFileSync(join(RACINE, RETOUR), 'utf8')}
${readFileSync(join(RACINE, AVANT), 'utf8')}
${ETAT};`))[0];
    await executer('ROLLBACK;');
    assert.equal(retour.corps, CORPS.avant, 'le retour arrière ne rend pas le corps de départ');
    assert.deepEqual([retour.declencheurs, retour.fonctions, retour.inventaire_nouveau], [null, null, null]);
    assert.deepEqual((await executer(ETAT))[0], etatRejeu, 'le retour arrière annulé a laissé une trace');

    assert.deepEqual((await executer(RESIDUS))[0], { comptes: 0, etablissements: 0, notifications: 0, pushs: 0 });
    console.log('Banc activation : constat muet avant et contre-épreuve, préflight refusé quatre fois, migration et rejeu, '
      + 'refus puis validation annoncés (2 destinataires), dossier complet signalé une fois, nature TVA gardée et validée, '
      + 'retour arrière, aucun résidu.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
