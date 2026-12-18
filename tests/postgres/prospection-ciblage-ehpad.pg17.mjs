// Prospection : premier contact « EHPAD » réservé à la catégorie FINESS des EHPAD, départage sans le nom
// (migration 20261224090000) — preuve en exécution.
//
// Schéma du dépôt (dump public courant : la migration ne touche qu'une fonction `private`), fonctions `private` relues
// dans les migrations ANTÉRIEURES à celle-ci (état LIVE d'avant, celui de 20261218090000), droits LIVE rejoués
// (REVOKE de la migration d'origine), puis la migration telle quelle. Chaque parcours tourne dans une transaction
// annulée, sous le rôle de connexion (l'agent est une fonction `private` appelée par le cron) ; aucune donnée réelle :
// FINESS « CB… », adresses en .test, numéros fictifs. Les catégories sont des libellés de la nomenclature FINESS.
//
// Prouvé ici :
//   1. constat avant : une structure classée EHPAD d'une autre catégorie reçoit le texte EHPAD, et le départage à
//      score égal suit l'ordre alphabétique du nom ;
//   2. préflight : corps inattendu ou droit ouvert à authenticated, refus avant toute écriture ;
//   3. migration : les brouillons existants restent identiques ligne pour ligne, aucune ligne ajoutée ni supprimée ;
//   4. après : aucune structure classée EHPAD hors de la catégorie des EHPAD (centre de jour, résidence autonomie,
//      catégorie absente) ne reçoit de brouillon, chacune est comptée (exclus_categorie_sans_texte) ; un EHPAD en
//      reçoit un, texte inchangé mot pour mot (libellé reconnu malgré casse, accents et apostrophe typographique) ;
//      les autres types gardent leur texte ;
//   5. départage à score égal par md5(finess), plus par le nom ; quota du jour, plafond de file, alternance par
//      département et « jamais proposés d'abord » tenus ;
//   6. rejeu sans effet (même corps, mêmes droits) ; retour arrière versionné : corps d'avant rétabli.
//
// Non prouvé ici : la production (relue après déploiement), l'écran, la suite SQL du staging
// (tests/security/agents-croissance-brouillons.test.sql, § 14).
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/prospection-ciblage-ehpad.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { charger, moteurPglite, moteurPsql, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';

export const MIGRATION = '20261224090000_prospection_ciblage_ehpad.sql';
export const BASE_CI = 'prospection_ciblage_banc';
export const RETOUR = 'db/prospection-ciblage-ehpad/avant/fn_growth_agent_prospection.sql';
const EMPREINTE_AVANT = '6e0c5155fec9f01cbef081ccf77e729a';

const md5 = v => createHash('md5').update(v, 'utf8').digest('hex');

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

/** Racine temporaire : le dump courant et toutes les migrations du dépôt antérieures à celle-ci (état d'avant). */
function racineSansMigration() {
  const dossier = mkdtempSync(join(tmpdir(), 'jolene-prospection-ciblage-'));
  mkdirSync(join(dossier, 'supabase/schema'), { recursive: true });
  mkdirSync(join(dossier, 'supabase/migrations'), { recursive: true });
  symlinkSync(join(RACINE, 'supabase/schema/public.sql'), join(dossier, 'supabase/schema/public.sql'));
  for (const f of readdirSync(join(RACINE, 'supabase/migrations')).filter(n => n.endsWith('.sql') && n < MIGRATION)) {
    symlinkSync(join(RACINE, 'supabase/migrations', f), join(dossier, 'supabase/migrations', f));
  }
  return { racine: dossier, nettoyer: () => rmSync(dossier, { recursive: true, force: true }) };
}

const MENTION = 'Vos coordonnées professionnelles proviennent des annuaires publics des établissements de santé (répertoire FINESS et Annuaire Santé). Si vous ne souhaitez plus être contacté par Jolene, répondez simplement « STOP » à cet email : nous ne vous écrirons plus.';
const SIGNATURE = 'Gabrielle\nFondatrice de Jolene\nhttps://jolene.app';
const COMMISSION = '15 % HT de commission sur le montant de la mission, soit 18 % TTC avec la TVA de 20 %, sans abonnement ni frais d\'entrée. Vous ne payez que lorsque vous recrutez.';
/** Texte attendu, écrit ici indépendamment de la migration (identique à celui de 20261218090000). */
const EMAIL_EHPAD = [
  'Bonjour,',
  'Je suis Gabrielle, fondatrice de Jolene, une plateforme qui met en relation directe les établissements de santé et des soignants pour des vacations, des CDD courts et des remplacements.',
  'Pour un EHPAD, cela permet de couvrir un arrêt, un week-end ou des congés avec des aides-soignants et des infirmiers.',
  `Vous publiez le besoin, des soignants dont l'identité et les qualifications professionnelles sont contrôlées candidatent, et vous choisissez. ${COMMISSION}`,
  'Jolene démarre et je cherche les premiers établissements avec qui travailler dans votre département. Si une absence se profile, répondez simplement à ce message : je publie la mission avec vous.',
  `Bien cordialement,\n${SIGNATURE}`,
  MENTION,
].join('\n\n');
const ACCROCHE_HANDICAP = 'Pour un établissement médico-social, cela permet de trouver des aides-soignants, des AES ou des infirmiers pour une absence ou un renfort.';

// Libellés de la nomenclature FINESS (colonne libcategetab), tels qu'import-finess les écrit dans categorie_lib.
const CAT_EHPAD = 'Etablissement d\'hébergement pour personnes âgées dépendantes';
const CAT_CENTRE_JOUR = 'Centre de Jour pour Personnes Agées';
const CAT_RESIDENCE = 'Résidences autonomie';
const CAT_HANDICAP = 'Maison d\'Accueil Spécialisée (M.A.S.)';

const q = v => (v === null ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);

const CONFIG = `
DELETE FROM public.growth_config;
INSERT INTO public.growth_config (cle, valeur, maj_le) VALUES
  ('agents_croissance_actifs', 'false', now()),
  ('agents_departements_cibles', '75,92', now()),
  ('agents_types_cibles', 'EHPAD,HANDICAP,DOMICILE,CENTRE_SANTE,HOPITAL,DIALYSE,ECOLE_SANTE', now()),
  ('agents_prospection_quota_jour', '40', now()),
  ('agents_prospection_file_max', '150', now()),
  ('automatisations_marketing_actives', 'false', now()),
  ('prospection_signature', ${q(SIGNATURE)}, now()),
  ('prospection_mention_opposition', ${q(MENTION)}, now());
DELETE FROM public.acquisition_territoires WHERE departement IN ('75', '92');`;

/** Prospects fictifs : [finess, nom, type, catégorie, département]. Tous : adresse « contact@ » et téléphone (même score). */
const prospects = lignes => `INSERT INTO public.prospects_etablissements
  (finess, nom, type_jolene, categorie_lib, email, telephone, ville, departement, statut_sourcing)
VALUES ${lignes.map(([f, n, t, c, d]) => `(${q(f)}, ${q(n)}, ${q(t)}, ${q(c)}, ${q(`contact@${f.toLowerCase()}.test`)}, ${q(`0100${f.slice(-6)}`)}, 'Bancville', ${q(d)}, 'A_QUALIFIER')`).join(',\n       ')};`;

// Ciblage : un EHPAD, trois structures classées EHPAD d'une autre catégorie ou sans catégorie, un EHPAD au libellé
// en capitales sans accents et à l'apostrophe typographique, un établissement pour personnes handicapées.
const CIBLAGE = [
  ['CB0000001', 'Accueil de jour Banc Alpha', 'EHPAD', CAT_CENTRE_JOUR, '75'],
  ['CB0000002', 'Banc Résidence Beta', 'EHPAD', CAT_RESIDENCE, '75'],
  ['CB0000003', 'Banc Structure Gamma', 'EHPAD', null, '92'],
  ['CB0000004', 'Banc Maison Delta', 'EHPAD', CAT_EHPAD, '75'],
  ['CB0000005', 'Banc Maison Epsilon', 'EHPAD', 'ETABLISSEMENT D’HEBERGEMENT POUR PERSONNES  AGEES DEPENDANTES ', '92'],
  ['CB0000006', 'Banc Foyer Zeta', 'HANDICAP', CAT_HANDICAP, '92'],
];

// Départage : deux EHPAD de même score et même département. Le premier par le nom a la plus grande empreinte.
const DEPARTAGE = [
  ['CB0000004', 'Banc A premier par le nom', 'EHPAD', CAT_EHPAD, '75'],
  ['CB0000009', 'Banc Z dernier par le nom', 'EHPAD', CAT_EHPAD, '75'],
];

// Rotation : trois EHPAD par département, un centre de jour dans chacun (classés EHPAD, jamais retenus).
const ROTATION = [
  ['CB0000001', 'Banc Rotation 1', 'EHPAD', CAT_EHPAD, '75'],
  ['CB0000002', 'Banc Rotation 2', 'EHPAD', CAT_EHPAD, '75'],
  ['CB0000003', 'Banc Rotation 3', 'EHPAD', CAT_EHPAD, '75'],
  ['CB0000010', 'Accueil de jour Banc Rotation A', 'EHPAD', CAT_CENTRE_JOUR, '75'],
  ['CB0000005', 'Banc Rotation 5', 'EHPAD', CAT_EHPAD, '92'],
  ['CB0000006', 'Banc Rotation 6', 'EHPAD', CAT_EHPAD, '92'],
  ['CB0000007', 'Banc Rotation 7', 'EHPAD', CAT_EHPAD, '92'],
  ['CB0000011', 'Accueil de jour Banc Rotation B', 'EHPAD', CAT_CENTRE_JOUR, '92'],
];

/** Brouillons déjà en file : la migration ne doit pas les toucher. */
const FILE_EXISTANTE = `
INSERT INTO public.growth_brouillons (agent, canal, cible_type, cible_id, destinataire_email, departement, sequence_etape, corps, contexte, statut, idempotence_key, cree_le, expire_le)
VALUES
  ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'CB0000901', 'contact@cb0000901.test', '75', 1, 'Pour un EHPAD, texte déjà en file', '{"type_etablissement":"EHPAD"}', 'BROUILLON', 'banc:ciblage:file', now() - interval '1 day', now() + interval '10 days'),
  ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'CB0000902', 'contact@cb0000902.test', '92', 1, 'Validé', '{}', 'VALIDE', 'banc:ciblage:valide', now() - interval '1 day', now() + interval '10 days');
UPDATE public.growth_brouillons SET maj_le = cree_le WHERE idempotence_key LIKE 'banc:ciblage:%';`;

const INSTANTANE = "SELECT md5(string_agg(to_jsonb(b)::text, '|' ORDER BY b.id)) FROM public.growth_brouillons b";
const ranger = (cle, sql) => `INSERT INTO banc_resultat VALUES (${q(cle)}, (${sql})::text);`;
const LIRE = 'SELECT jsonb_object_agg(cle, valeur) AS r FROM banc_resultat;';
const DEBUT = 'BEGIN;\nCREATE TEMP TABLE banc_resultat (cle text PRIMARY KEY, valeur text) ON COMMIT DROP;';
const RETENUS = "SELECT string_agg(cible_id, ',' ORDER BY ctid) FROM public.growth_brouillons WHERE statut = 'BROUILLON' AND agent = 'PROSPECTION_ETABLISSEMENT' AND cible_id LIKE 'CB00000%'";
const EMPREINTE = "SELECT md5(prosrc) FROM pg_proc WHERE oid = 'private.fn_growth_agent_prospection()'::regprocedure";

test('prospection : texte EHPAD réservé à la catégorie des EHPAD, départage sans le nom, quota et rotation tenus', { timeout: 900_000 }, async () => {
  const m = await moteur();
  const executer = m.executer;
  const un = async sql => {
    try {
      const [ligne] = await executer(sql);
      const r = ligne?.r;
      return typeof r === 'string' ? JSON.parse(r) : r;
    } finally {
      await executer('ROLLBACK;').catch(() => {});
    }
  };
  const refuse = async (sql, motif) => {
    let erreur = null;
    try { await executer(sql); } catch (e) { erreur = e; }
    await executer('ROLLBACK;').catch(() => {});
    assert.match(String(erreur?.message ?? 'aucun refus'), motif);
  };
  const avant = racineSansMigration();
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    // Droits LIVE de la fonction (REVOKE de 20261218090000, que le chargement des corps ne rejoue pas).
    await executer('REVOKE ALL ON FUNCTION private.fn_growth_agent_prospection() FROM PUBLIC, anon, authenticated;');
    const migration = readFileSync(join(RACINE, 'supabase/migrations', MIGRATION), 'utf8');
    const retour = readFileSync(join(RACINE, RETOUR), 'utf8');
    const [etat] = await executer(`SELECT (${EMPREINTE}) AS r;`);
    assert.equal(etat.r, EMPREINTE_AVANT, 'état de départ : corps de 20261218090000');

    // 1. Constat avant : le centre de jour reçoit le texte EHPAD ; le nom départage (quota d'une place).
    const constat = await un(`${DEBUT}
${CONFIG}
${prospects(CIBLAGE)}
${ranger('res', 'private.fn_growth_agent_prospection()')}
${ranger('retenus', RETENUS)}
${ranger('corps_centre_jour', "SELECT corps FROM public.growth_brouillons WHERE cible_id = 'CB0000001'")}
${LIRE}`);
    assert.equal(constat.retenus.split(',').sort().join(','), 'CB0000001,CB0000002,CB0000003,CB0000004,CB0000005,CB0000006',
      'défaut non reproduit : toutes les structures classées EHPAD reçoivent un brouillon avant la migration');
    assert.equal(constat.corps_centre_jour, EMAIL_EHPAD, 'avant : le centre de jour reçoit le texte écrit pour un EHPAD');
    const departageAvant = await un(`${DEBUT}
${CONFIG}
UPDATE public.growth_config SET valeur = '1' WHERE cle = 'agents_prospection_quota_jour';
${prospects(DEPARTAGE)}
${ranger('res', 'private.fn_growth_agent_prospection()')}
${ranger('retenus', RETENUS)}
${LIRE}`);
    assert.equal(departageAvant.retenus, 'CB0000004', 'avant : le premier par le nom passe en tête à score égal');
    assert.ok(md5('CB0000004') > md5('CB0000009'), 'fixture : le premier par le nom a la plus grande empreinte');

    // 2. Préflight : corps inattendu, droit ouvert à authenticated ; refus avant toute écriture.
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION private.fn_growth_agent_prospection() RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $banc$ BEGIN RETURN NULL; END $banc$;
REVOKE ALL ON FUNCTION private.fn_growth_agent_prospection() FROM PUBLIC, anon, authenticated;
${migration}`, /PROSPECTION_CIBLAGE_SOURCE_AVANT_DIVERGENTE/);
    await refuse(`BEGIN;
GRANT EXECUTE ON FUNCTION private.fn_growth_agent_prospection() TO authenticated;
${migration}`, /PROSPECTION_CIBLAGE_ACL_DIVERGENTE/);

    // 3 et 4. Migration sur une file existante, puis passage de l'agent.
    const apres = await un(`${DEBUT}
${CONFIG}
${prospects(CIBLAGE)}
${FILE_EXISTANTE}
${ranger('lignes_avant', 'SELECT count(*) FROM public.growth_brouillons')}
${ranger('file_avant', INSTANTANE)}
${migration}
${ranger('lignes_apres', 'SELECT count(*) FROM public.growth_brouillons')}
${ranger('file_apres', INSTANTANE)}
${ranger('empreinte', EMPREINTE)}
${ranger('droits', "SELECT has_function_privilege('anon', 'private.fn_growth_agent_prospection()', 'EXECUTE') OR has_function_privilege('authenticated', 'private.fn_growth_agent_prospection()', 'EXECUTE')")}
${ranger('res', 'private.fn_growth_agent_prospection()')}
${ranger('retenus', RETENUS)}
${ranger('corps_ehpad', "SELECT corps FROM public.growth_brouillons WHERE cible_id = 'CB0000004' AND statut = 'BROUILLON'")}
${ranger('sujet_ehpad', "SELECT sujet FROM public.growth_brouillons WHERE cible_id = 'CB0000004' AND statut = 'BROUILLON'")}
${ranger('corps_capitales', "SELECT corps FROM public.growth_brouillons WHERE cible_id = 'CB0000005' AND statut = 'BROUILLON'")}
${ranger('corps_handicap', "SELECT corps FROM public.growth_brouillons WHERE cible_id = 'CB0000006' AND statut = 'BROUILLON'")}
${ranger('second', 'private.fn_growth_agent_prospection()')}
${ranger('envois', "SELECT count(*) FROM public.growth_brouillons WHERE statut IN ('ENVOYE', 'VALIDE') AND idempotence_key NOT LIKE 'banc:%'")}
${LIRE}`);
    assert.equal(apres.lignes_apres, apres.lignes_avant, 'aucune ligne ajoutée ni supprimée par la migration');
    assert.equal(apres.file_apres, apres.file_avant, 'brouillons existants identiques ligne pour ligne');
    assert.equal(apres.empreinte, md5(/AS \$body\$([\s\S]*?)\$body\$;/.exec(migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION private.fn_growth_agent_prospection')))[1]));
    assert.equal(apres.droits, 'false', 'aucun droit pour anon ni authenticated');
    const res = JSON.parse(apres.res);
    assert.equal(apres.retenus.split(',').sort().join(','), 'CB0000004,CB0000005,CB0000006',
      'centre de jour, résidence autonomie et catégorie absente : aucun brouillon');
    assert.equal(res.exclus_categorie_sans_texte, 3, 'les trois structures écartées sont comptées');
    assert.equal(res.premiers_contacts, 3);
    assert.equal(apres.corps_ehpad, EMAIL_EHPAD, 'texte EHPAD inchangé mot pour mot');
    assert.equal(apres.sujet_ehpad, 'Vos remplacements de soignants');
    assert.equal(apres.corps_capitales, EMAIL_EHPAD, 'libellé reconnu malgré capitales, accents, espaces et apostrophe typographique');
    assert.ok(apres.corps_handicap.includes(ACCROCHE_HANDICAP), 'les autres types gardent leur texte');
    assert.doesNotMatch(apres.corps_handicap, /Pour un EHPAD/);
    const second = JSON.parse(apres.second);
    assert.equal(second.brouillons_crees, 0, 'idempotence');
    assert.equal(second.exclus_categorie_sans_texte, 3, 'toujours écartées au passage suivant');
    assert.equal(apres.envois, '0', 'aucun envoi');

    // 5 a. Départage : à score égal, l'empreinte du FINESS, plus le nom.
    const departage = await un(`${DEBUT}
${CONFIG}
UPDATE public.growth_config SET valeur = '1' WHERE cle = 'agents_prospection_quota_jour';
${prospects(DEPARTAGE)}
${migration}
${ranger('res', 'private.fn_growth_agent_prospection()')}
${ranger('retenus', RETENUS)}
${LIRE}`);
    assert.equal(departage.retenus, 'CB0000009', 'après : la plus petite empreinte md5(finess), pas le premier par le nom');
    assert.equal(JSON.parse(departage.res).premiers_contacts, 1);

    // 5 b. Quota, rotation par département, « jamais proposés d'abord », plafond de file.
    const ordreAttendu = dep => ROTATION.filter(([, , , c, d]) => c === CAT_EHPAD && d === dep).map(([f]) => f)
      .sort((a, b) => (md5(a) < md5(b) ? -1 : 1));
    const rotation = await un(`${DEBUT}
${CONFIG}
UPDATE public.growth_config SET valeur = '4' WHERE cle = 'agents_prospection_quota_jour';
${prospects(ROTATION)}
INSERT INTO public.growth_brouillons (agent, canal, cible_type, cible_id, destinataire_email, departement, sequence_etape, corps, statut, idempotence_key, cree_le, maj_le, expire_le)
VALUES ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', ${q(ordreAttendu('75')[0])}, 'ancien@cb.test', '75', 1, 'ancien',
        'EXPIRE', 'banc:ciblage:expire', now() - interval '20 days', now() - interval '6 days', now() - interval '6 days');
${migration}
${ranger('res', 'private.fn_growth_agent_prospection()')}
${ranger('retenus', RETENUS)}
${ranger('par_dep', "SELECT string_agg(departement || ':' || n, ',' ORDER BY departement) FROM (SELECT departement, count(*) AS n FROM public.growth_brouillons WHERE statut = 'BROUILLON' AND cible_id LIKE 'CB00000%' GROUP BY departement) x")}
UPDATE public.growth_config SET valeur = '40' WHERE cle = 'agents_prospection_quota_jour';
UPDATE public.growth_config SET valeur = '5' WHERE cle = 'agents_prospection_file_max';
${ranger('res_plafond', 'private.fn_growth_agent_prospection()')}
${ranger('file', "SELECT count(*) FROM public.growth_brouillons WHERE statut = 'BROUILLON' AND agent = 'PROSPECTION_ETABLISSEMENT'")}
${ranger('centres_jour', "SELECT count(*) FROM public.growth_brouillons WHERE cible_id IN ('CB0000010', 'CB0000011')")}
${LIRE}`);
    const resRotation = JSON.parse(rotation.res);
    assert.equal(resRotation.places_du_jour, 4);
    assert.equal(resRotation.premiers_contacts, 4, 'quota du jour tenu');
    assert.equal(rotation.par_dep, '75:2,92:2', 'alternance par département');
    // Jamais proposés d'abord : le 75 donne ses deux EHPAD jamais proposés, l'EHPAD déjà proposé attend.
    const [deja, ...neufs75] = ordreAttendu('75');
    const neufs92 = ordreAttendu('92');
    const retenus = rotation.retenus.split(',');
    assert.deepEqual(retenus.slice().sort(), [...neufs75, ...neufs92.slice(0, 2)].sort());
    assert.ok(!retenus.includes(deja), 'le déjà proposé passe après les jamais proposés');
    // Rang 1 avant rang 2 dans chaque département ; à rang égal, l'empreinte départage les départements.
    const rang = f => (neufs75.includes(f) ? neufs75.indexOf(f) : neufs92.indexOf(f));
    assert.deepEqual(retenus.map(rang), [0, 0, 1, 1], `ordre d'insertion : ${rotation.retenus}`);
    const resPlafond = JSON.parse(rotation.res_plafond);
    assert.equal(resPlafond.places_du_jour, 1, 'plafond de file : cinq brouillons au plus');
    assert.equal(rotation.file, '5');
    assert.equal(rotation.centres_jour, '0', 'les centres de jour classés EHPAD ne sont jamais retenus');
    assert.equal(resPlafond.exclus_categorie_sans_texte, 2);

    // 6. Rejeu sans effet, puis retour arrière.
    const rejeu = await un(`${DEBUT}
${CONFIG}
${migration}
${ranger('premiere', EMPREINTE)}
${migration}
${ranger('seconde', EMPREINTE)}
${ranger('droits', "SELECT has_function_privilege('anon', 'private.fn_growth_agent_prospection()', 'EXECUTE') OR has_function_privilege('authenticated', 'private.fn_growth_agent_prospection()', 'EXECUTE')")}
${retour}
${ranger('retour', EMPREINTE)}
${ranger('droits_retour', "SELECT has_function_privilege('anon', 'private.fn_growth_agent_prospection()', 'EXECUTE') OR has_function_privilege('authenticated', 'private.fn_growth_agent_prospection()', 'EXECUTE')")}
${LIRE}`);
    assert.equal(rejeu.seconde, rejeu.premiere, 'rejeu : même corps');
    assert.equal(rejeu.droits, 'false');
    assert.equal(rejeu.retour, EMPREINTE_AVANT, 'retour arrière : corps de 20261218090000');
    assert.equal(rejeu.droits_retour, 'false');
    console.log('Banc ciblage : constat reproduit, préflight refusé, file intacte, structures hors catégorie écartées et comptées, texte EHPAD inchangé, départage par empreinte, quota et rotation tenus, rejeu sans effet, retour arrière.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
