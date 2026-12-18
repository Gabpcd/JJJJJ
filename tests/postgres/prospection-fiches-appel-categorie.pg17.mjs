// Prospection : une seule règle de catégorie pour l'email, la liste d'appels et le décompte ; fiches d'appel hors
// catégorie expirées, départage des fiches sans le nom (migration 20261225090000) — preuve en exécution.
//
// Schéma du dépôt (dump public courant : la migration ne touche que des fonctions `private` et des lignes de
// growth_brouillons), fonctions `private` relues dans les migrations ANTÉRIEURES à celle-ci (état LIVE d'avant),
// droits LIVE rejoués (REVOKE des migrations d'origine), puis la migration telle quelle. Chaque parcours tourne dans
// une transaction annulée, sous le rôle de connexion (les agents sont des fonctions `private` appelées par le cron) ;
// aucune donnée réelle : FINESS « CF… », adresses en .test, numéros fictifs. Les catégories sont des libellés de la
// nomenclature FINESS.
//
// Prouvé ici :
//   1. constat avant : une structure classée EHPAD d'une autre catégorie reçoit une fiche d'appel, le départage à
//      score égal suit le nom, le décompte la compte, une fiche hors catégorie en file retient le numéro d'un EHPAD
//      qui le partage ; le test-garde des émetteurs échoue (il discrimine) ;
//   2. préflight : corps inattendu (chacune des trois fonctions), droit ouvert, fonction neuve déjà présente sous un
//      autre corps ou une autre liste d'arguments, refus avant toute écriture ;
//   3. migration sur une file existante : seules les fiches d'appel BROUILLON jamais validées d'une cible hors
//      catégorie passent à EXPIRE (jamais REJETE, valide_le NULL, motif dédié, clé libérée) ; tout le reste est
//      identique ligne pour ligne, brouillons d'email compris ; l'EHPAD qui partageait le numéro reçoit sa fiche au
//      passage suivant ; le motif ne consomme pas le quota de la semaine ;
//   4. après : fiches seulement pour la catégorie ciblée, structures hors catégorie comptées
//      (exclus_categorie_sans_texte), script d'appel inchangé, départage par md5(finess), quota, plafond de file,
//      alternance par département et « jamais proposés d'abord » tenus ; décompte des cibles ; agent email
//      identique avant et après, hors sous-objet « cibles » ;
//   5. prédicat : égal à l'expression de 20261224090000 sur une grille de cas, jamais NULL, motif ancré aux deux
//      bouts, libellé bordé d'une tabulation ou d'une espace insécable refusé ; test-garde des émetteurs ;
//   6. rejeu sans effet, base sans brouillon, retour arrière versionné (corps d'avant, fiches remises en file quand
//      elles peuvent l'être, fonctions du lot supprimées, ordre gardé).
//
// Non prouvé ici : la production (relue après déploiement), l'écran, la suite SQL du staging
// (tests/security/agents-croissance-brouillons.test.sql, § 15).
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/prospection-fiches-appel-categorie.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { charger, moteurPglite, moteurPsql, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';

export const MIGRATION = '20261225090000_prospection_fiches_appel_categorie.sql';
export const MIGRATION_REGLE = '20261224090000_prospection_ciblage_ehpad.sql';
export const BASE_CI = 'prospection_fiches_appel_banc';
export const DOSSIER = 'db/prospection-fiches-appel-categorie';
export const RETOURS = ['fn_growth_agent_prospection', 'fn_growth_agent_appels', 'fn_growth_cibles_prospection']
  .map(nom => `${DOSSIER}/avant/${nom}.sql`);
export const RETOUR_FICHES = `${DOSSIER}/retour-fiches-et-fonctions.sql`;
/** Corps d'avant (relevé de production du 18/12/2026, égal au dernier fichier du dépôt). */
const AVANT = { prospection: '1d5e0d9d95044239fffcbd145c1ada0d', appels: '26dbf7420f2c2eae7edadbfabeec7238', cibles: '5b8d02f0eb7311f4619965dff5c5db3a' };
/** Script d'appel : jamais touché par ce lot. */
const SCRIPT_APPEL = '8b18b098d033a40ba2853f02f6955289';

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
  const dossier = mkdtempSync(join(tmpdir(), 'jolene-prospection-fiches-'));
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

// Libellés de la nomenclature FINESS (colonne libcategetab), tels qu'import-finess les écrit dans categorie_lib.
const CAT_EHPAD = 'Etablissement d\'hébergement pour personnes âgées dépendantes';
const CAT_EHPAD_CAPITALES = 'ETABLISSEMENT D’HEBERGEMENT POUR PERSONNES  AGEES DEPENDANTES ';
const CAT_CENTRE_JOUR = 'Centre de Jour pour Personnes Agées';
const CAT_RESIDENCE = 'Résidences autonomie';
const CAT_HANDICAP = 'Maison d\'Accueil Spécialisée (M.A.S.)';
// Libellés voisins : contiennent celui des EHPAD sans l'égaler (motif ancré), ou en sont bordés d'un blanc que btrim
// n'ôte pas (tabulation, espace insécable) : refus sûr, voulu.
const CAT_VOISIN_DEBUT = `Ancien ${CAT_EHPAD}`;
const CAT_VOISIN_FIN = `${CAT_EHPAD} (annexe)`;
const CAT_TABULATION = `\t${CAT_EHPAD}`;
const CAT_INSECABLE = `${CAT_EHPAD} `;

const q = v => (v === null || v === undefined ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
const tel = f => `0100${f.slice(-6)}`;

const CONFIG = `
DELETE FROM public.growth_config;
INSERT INTO public.growth_config (cle, valeur, maj_le) VALUES
  ('agents_croissance_actifs', 'false', now()),
  ('agents_departements_cibles', '75,92', now()),
  ('agents_types_cibles', 'EHPAD,HANDICAP,DOMICILE,CENTRE_SANTE,HOPITAL,DIALYSE,ECOLE_SANTE', now()),
  ('agents_prospection_quota_jour', '40', now()),
  ('agents_prospection_file_max', '150', now()),
  ('agents_appels_quota_semaine', '30', now()),
  ('agents_appels_file_max', '60', now()),
  ('automatisations_marketing_actives', 'false', now()),
  ('prospection_signature', ${q(SIGNATURE)}, now()),
  ('prospection_mention_opposition', ${q(MENTION)}, now());
DELETE FROM public.acquisition_territoires WHERE departement IN ('75', '92');`;
const config = (cle, valeur) => `UPDATE public.growth_config SET valeur = ${q(String(valeur))} WHERE cle = ${q(cle)};`;

/**
 * Prospects fictifs : [finess, nom, type, catégorie, département, options]. Par défaut : un téléphone propre au
 * FINESS, aucune adresse (la liste d'appels sert d'abord ceux qu'aucun email ne peut joindre).
 */
const prospects = lignes => `INSERT INTO public.prospects_etablissements
  (finess, nom, type_jolene, categorie_lib, email, telephone, ville, departement, statut_sourcing)
VALUES ${lignes.map(([f, n, t, c, d, o = {}]) => `(${q(f)}, ${q(n)}, ${q(t)}, ${q(c)}, ${q(o.email ? `contact@${f.toLowerCase()}.test` : null)}, ${q(o.tel ?? tel(f))}, 'Bancville', ${q(d)}, 'A_QUALIFIER')`).join(',\n       ')};`;

// Ciblage : quatre structures de la catégorie ciblée (deux EHPAD, un établissement pour personnes handicapées, une
// école), sept classées EHPAD hors de la catégorie des EHPAD.
const CIBLAGE = [
  ['CF0000001', 'Accueil de jour Banc Alpha', 'EHPAD', CAT_CENTRE_JOUR, '75'],
  ['CF0000002', 'Banc Résidence Beta', 'EHPAD', CAT_RESIDENCE, '75'],
  ['CF0000003', 'Banc Structure Gamma', 'EHPAD', null, '92'],
  ['CF0000004', 'Banc Maison Delta', 'EHPAD', CAT_EHPAD, '75'],
  ['CF0000005', 'Banc Maison Epsilon', 'EHPAD', CAT_EHPAD_CAPITALES, '92'],
  ['CF0000006', 'Banc Foyer Zeta', 'HANDICAP', CAT_HANDICAP, '92'],
  ['CF0000007', 'Banc Libellé voisin Eta', 'EHPAD', CAT_VOISIN_DEBUT, '75'],
  ['CF0000008', 'Banc Libellé voisin Theta', 'EHPAD', CAT_VOISIN_FIN, '92'],
  ['CF0000009', 'Banc Tabulation Iota', 'EHPAD', CAT_TABULATION, '75'],
  ['CF0000010', 'Banc Insécable Kappa', 'EHPAD', CAT_INSECABLE, '92'],
  ['CF0000011', 'Banc Institut Lambda', 'ECOLE_SANTE', null, '75'],
];
const CIBLES = ['CF0000004', 'CF0000005', 'CF0000006', 'CF0000011'];

// Départage : deux EHPAD de même score et même département. Le premier par le nom a la plus grande empreinte.
const DEPARTAGE = [
  ['CF0000002', 'Banc A premier par le nom', 'EHPAD', CAT_EHPAD, '75'],
  ['CF0000004', 'Banc Z dernier par le nom', 'EHPAD', CAT_EHPAD, '75'],
];

// Rotation : trois EHPAD par département, un centre de jour dans chacun (classés EHPAD, jamais retenus).
const ROTATION = [
  ['CF0000001', 'Banc Rotation 1', 'EHPAD', CAT_EHPAD, '75'],
  ['CF0000002', 'Banc Rotation 2', 'EHPAD', CAT_EHPAD, '75'],
  ['CF0000003', 'Banc Rotation 3', 'EHPAD', CAT_EHPAD, '75'],
  ['CF0000012', 'Accueil de jour Banc Rotation A', 'EHPAD', CAT_CENTRE_JOUR, '75'],
  ['CF0000005', 'Banc Rotation 5', 'EHPAD', CAT_EHPAD, '92'],
  ['CF0000006', 'Banc Rotation 6', 'EHPAD', CAT_EHPAD, '92'],
  ['CF0000007', 'Banc Rotation 7', 'EHPAD', CAT_EHPAD, '92'],
  ['CF0000013', 'Accueil de jour Banc Rotation B', 'EHPAD', CAT_CENTRE_JOUR, '92'],
];

// Email : mêmes structures avec une adresse, pour comparer l'agent email avant et après.
const EMAILS = [
  ['CF0000001', 'Accueil de jour Banc Alpha', 'EHPAD', CAT_CENTRE_JOUR, '75', { email: true }],
  ['CF0000003', 'Banc Structure Gamma', 'EHPAD', null, '92', { email: true }],
  ['CF0000004', 'Banc Maison Delta', 'EHPAD', CAT_EHPAD, '75', { email: true }],
  ['CF0000005', 'Banc Maison Epsilon', 'EHPAD', CAT_EHPAD_CAPITALES, '92', { email: true }],
  ['CF0000006', 'Banc Foyer Zeta', 'HANDICAP', CAT_HANDICAP, '92', { email: true }],
];

// File existante. L'accueil de jour 001 est adossé à l'EHPAD 004 : même numéro.
const FILE_PROSPECTS = [
  ['CF0000001', 'Accueil de jour Banc File', 'EHPAD', CAT_CENTRE_JOUR, '75', { tel: tel('CF0000004') }],
  ['CF0000002', 'Banc File Résidence', 'EHPAD', CAT_RESIDENCE, '75'],
  ['CF0000003', 'Banc File Sans catégorie', 'EHPAD', null, '92'],
  ['CF0000004', 'Banc File Maison', 'EHPAD', CAT_EHPAD, '75'],
  ['CF0000005', 'Banc File Maison bis', 'EHPAD', CAT_EHPAD, '92'],
  ['CF0000006', 'Banc File Foyer', 'HANDICAP', CAT_HANDICAP, '92'],
  ['CF0000007', 'Banc File Libellé voisin', 'EHPAD', CAT_VOISIN_DEBUT, '75'],
  ['CF0000008', 'Banc File Libellé voisin bis', 'EHPAD', CAT_VOISIN_FIN, '92'],
  ['CF0000009', 'Banc File Tabulation', 'EHPAD', CAT_TABULATION, '75'],
  ['CF0000010', 'Accueil de jour Banc File Email', 'EHPAD', CAT_CENTRE_JOUR, '92', { email: true }],
  ['CF0000012', 'Banc File Résidence validée', 'EHPAD', CAT_RESIDENCE, '75'],
];
const fiche = (finess, { statut = 'BROUILLON', cle = `appel:${finess}`, corps = 'Script du banc', telephone = tel(finess) } = {}) =>
  `('APPEL_ETABLISSEMENT', 'TELEPHONE', 'PROSPECT_ETABLISSEMENT', ${q(finess)}, NULL, '75', NULL, ${q(corps)}, ${q(JSON.stringify({ telephone }))}::jsonb, ${q(statut)}, ${q(cle)}, now() + interval '10 days')`;
/**
 * Brouillons déjà en file. Attendu de la migration : A et B expirent (cible hors catégorie, jamais validées) ; tout
 * le reste est intact (validée, notée, rejetée, déjà expirée, cible de la catégorie, autre type, prospect absent,
 * brouillons d'email, post).
 */
const FILE_EXISTANTE = `
INSERT INTO public.growth_brouillons (agent, canal, cible_type, cible_id, destinataire_email, departement, sequence_etape, corps, contexte, statut, idempotence_key, expire_le)
VALUES
  ${fiche('CF0000001', { telephone: tel('CF0000004') })},
  ${fiche('CF0000002', { corps: 'Script retouché à la main' })},
  ${fiche('CF0000003', { statut: 'VALIDE' })},
  ${fiche('CF0000007', { statut: 'ENVOYE' })},
  ${fiche('CF0000005')},
  ${fiche('CF0000006')},
  ${fiche('CF0000999')},
  ${fiche('CF0000008', { statut: 'REJETE' })},
  ${fiche('CF0000009', { statut: 'EXPIRE', cle: 'appel:CF0000009:expire:banc' })},
  ${fiche('CF0000012')},
  ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'CF0000010', 'contact@cf0000010.test', '92', 1, 'Email déjà en file pour une structure hors catégorie', '{"type_etablissement":"EHPAD"}', 'BROUILLON', 'banc:fiches:email', now() + interval '10 days'),
  ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'CF0000902', 'contact@cf0000902.test', '92', 1, 'Email validé', '{}', 'VALIDE', 'banc:fiches:email-valide', now() + interval '10 days'),
  ('POST_SOCIAL', 'LINKEDIN', 'PUBLIC', NULL, NULL, NULL, NULL, 'Post du banc', '{}', 'BROUILLON', 'banc:fiches:post', now() + interval '10 days');
UPDATE public.growth_brouillons SET maj_le = cree_le;
UPDATE public.growth_brouillons SET maj_le = cree_le + interval '1 minute' WHERE cible_id = 'CF0000002';
UPDATE public.growth_brouillons SET valide_le = now() WHERE statut IN ('VALIDE', 'ENVOYE') OR cible_id = 'CF0000012';
UPDATE public.growth_brouillons SET envoye_le = now() WHERE statut = 'ENVOYE';`;
const EXPIREES = "('CF0000001', 'CF0000002')";

const INSTANTANE = (filtre = 'true', sans = '') =>
  `SELECT md5(string_agg((to_jsonb(b)${sans})::text, '|' ORDER BY b.id)) FROM public.growth_brouillons b WHERE ${filtre}`;
const ranger = (cle, sql) => `INSERT INTO banc_resultat VALUES (${q(cle)}, (${sql})::text);`;
const LIRE = 'SELECT jsonb_object_agg(cle, valeur) AS r FROM banc_resultat;';
const DEBUT = 'BEGIN;\nCREATE TEMP TABLE banc_resultat (cle text PRIMARY KEY, valeur text) ON COMMIT DROP;';
const FICHES = "SELECT string_agg(cible_id, ',' ORDER BY ctid) FROM public.growth_brouillons WHERE statut = 'BROUILLON' AND agent = 'APPEL_ETABLISSEMENT' AND cible_id LIKE 'CF00000%'";
const empreinte = signature => `SELECT md5(prosrc) FROM pg_proc WHERE oid = '${signature}'::regprocedure`;
const EMPREINTES = `SELECT jsonb_build_object(
  'prospection', (${empreinte('private.fn_growth_agent_prospection()')}),
  'appels', (${empreinte('private.fn_growth_agent_appels()')}),
  'cibles', (${empreinte('private.fn_growth_cibles_prospection()')}),
  'script', (${empreinte('private.fn_growth_script_appel(text)')}))`;
const SIGNATURES = ['private.fn_growth_agent_prospection()', 'private.fn_growth_agent_appels()', 'private.fn_growth_cibles_prospection()',
  'private.fn_growth_categorie_ciblee(text,text)', 'private.fn_growth_motif_hors_categorie()'];
const DROITS = signatures => `SELECT bool_or(has_function_privilege('public', s, 'EXECUTE') OR has_function_privilege('anon', s, 'EXECUTE') OR has_function_privilege('authenticated', s, 'EXECUTE'))
  FROM unnest(ARRAY[${signatures.map(q).join(', ')}]) AS t(s)`;
/** Test-garde : émetteurs d'un brouillon destiné à un établissement prospect, et ceux qui ignorent le prédicat. */
const GARDE = `SELECT jsonb_build_object(
    'emetteurs', COALESCE(jsonb_agg(n.nspname || '.' || p.proname ORDER BY n.nspname, p.proname), '[]'::jsonb),
    'sans_predicat', count(*) FILTER (WHERE strpos(p.prosrc, 'private.fn_growth_categorie_ciblee(') = 0))
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'private')
    AND p.prosrc ~* 'insert\\s+into\\s+(public\\.)?growth_brouillons'
    AND strpos(p.prosrc, '''PROSPECT_ETABLISSEMENT''') > 0`;
/** Brouillons créés par l'agent email, sans les colonnes propres à la ligne (identifiant, dates). */
const EMAILS_CREES = `SELECT md5(string_agg((to_jsonb(b) - 'id' - 'cree_le' - 'maj_le' - 'expire_le')::text, '|' ORDER BY b.cible_id, b.idempotence_key))
  FROM public.growth_brouillons b WHERE b.agent = 'PROSPECTION_ETABLISSEMENT'`;

test('prospection : une règle de catégorie pour l\'email, la liste d\'appels et le décompte ; fiches hors catégorie expirées', { timeout: 900_000 }, async () => {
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
    // Droits LIVE des fonctions (REVOKE des migrations d'origine, que le chargement des corps ne rejoue pas).
    await executer(`REVOKE ALL ON FUNCTION private.fn_growth_agent_prospection() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.fn_growth_agent_appels() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.fn_growth_cibles_prospection() FROM PUBLIC, anon, authenticated;`);
    const migration = readFileSync(join(RACINE, 'supabase/migrations', MIGRATION), 'utf8');
    const retours = RETOURS.map(f => readFileSync(join(RACINE, f), 'utf8')).join('\n');
    const retourFiches = readFileSync(join(RACINE, RETOUR_FICHES), 'utf8');
    const corpsPose = nom => md5(/AS \$body\$([\s\S]*?)\$body\$;/.exec(migration.slice(migration.indexOf(`CREATE OR REPLACE FUNCTION ${nom}(`)))[1]);
    const [etat] = await executer(`SELECT (${EMPREINTES}) AS r;`);
    const depart = typeof etat.r === 'string' ? JSON.parse(etat.r) : etat.r;
    assert.deepEqual(depart, { ...AVANT, script: SCRIPT_APPEL }, 'état de départ : corps LIVE d\'avant');

    // ── 1. Constat avant ────────────────────────────────────────────────────────────────────────────────────────
    const constat = await un(`${DEBUT}
${CONFIG}
${prospects(CIBLAGE)}
${ranger('cibles', 'private.fn_growth_cibles_prospection()')}
${ranger('res', 'private.fn_growth_agent_appels()')}
${ranger('fiches', FICHES)}
${ranger('garde', GARDE)}
${LIRE}`);
    assert.equal(constat.fiches.split(',').sort().join(','), CIBLAGE.map(([f]) => f).sort().join(','),
      'défaut non reproduit : avant la migration, toute structure classée EHPAD reçoit une fiche');
    assert.equal(JSON.parse(constat.res).exclus_categorie_sans_texte, undefined, 'avant : l\'agent d\'appels ne compte rien');
    assert.equal(JSON.parse(constat.cibles).etablissements_cibles, CIBLAGE.length, 'avant : le décompte compte toutes les structures');
    const gardeAvant = JSON.parse(constat.garde);
    assert.deepEqual(gardeAvant.emetteurs, ['private.fn_growth_agent_appels', 'private.fn_growth_agent_prospection']);
    assert.equal(gardeAvant.sans_predicat, 2, 'le test-garde discrimine : avant la migration, aucun émetteur ne lit le prédicat');
    const departageAvant = await un(`${DEBUT}
${CONFIG}
${config('agents_appels_quota_semaine', 1)}
${prospects(DEPARTAGE)}
${ranger('res', 'private.fn_growth_agent_appels()')}
${ranger('fiches', FICHES)}
${LIRE}`);
    assert.equal(departageAvant.fiches, 'CF0000002', 'avant : le premier par le nom passe en tête à score égal');
    assert.ok(md5('CF0000002') > md5('CF0000004'), 'fixture : le premier par le nom a la plus grande empreinte');
    // Numéro retenu : la fiche de l'accueil de jour porte le numéro de l'EHPAD 004, qui n'est pas proposé.
    const numeroAvant = await un(`${DEBUT}
${CONFIG}
${prospects(FILE_PROSPECTS)}
${FILE_EXISTANTE}
${ranger('res', 'private.fn_growth_agent_appels()')}
${ranger('fiche_004', "SELECT count(*) FROM public.growth_brouillons WHERE agent = 'APPEL_ETABLISSEMENT' AND cible_id = 'CF0000004'")}
${LIRE}`);
    assert.equal(numeroAvant.fiche_004, '0', 'avant : l\'EHPAD qui partage le numéro d\'une fiche hors catégorie n\'est pas proposé');
    assert.equal(JSON.parse(numeroAvant.res).numeros_deja_en_file, 1);
    assert.equal(JSON.parse(numeroAvant.res).fiches_de_la_semaine - JSON.parse(numeroAvant.res).fiches_appel, 10,
      'avant : les dix fiches de la semaine comptent au quota');

    // ── 2. Préflight ────────────────────────────────────────────────────────────────────────────────────────────
    for (const [signature, entete] of [
      ['private.fn_growth_agent_prospection()', 'RETURNS jsonb LANGUAGE plpgsql SET search_path TO \'\' AS $banc$ BEGIN RETURN NULL; END $banc$'],
      ['private.fn_growth_agent_appels()', 'RETURNS jsonb LANGUAGE plpgsql SET search_path TO \'\' AS $banc$ BEGIN RETURN NULL; END $banc$'],
      ['private.fn_growth_cibles_prospection()', 'RETURNS jsonb LANGUAGE sql STABLE SET search_path TO \'\' AS $banc$ SELECT NULL::jsonb $banc$'],
    ]) {
      await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION ${signature} ${entete};
REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, authenticated;
${migration}`, new RegExp(`PROSPECTION_FICHES_SOURCE_AVANT_DIVERGENTE : ${signature.replace(/[.()]/g, '\\$&')}`));
    }
    await refuse(`BEGIN;
GRANT EXECUTE ON FUNCTION private.fn_growth_agent_appels() TO authenticated;
${migration}`, /PROSPECTION_FICHES_ACL_DIVERGENTE : private\.fn_growth_agent_appels\(\)/);
    await refuse(`BEGIN;
CREATE FUNCTION private.fn_growth_categorie_ciblee(p_type_jolene text, p_categorie_lib text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO '' AS $banc$ SELECT true $banc$;
REVOKE ALL ON FUNCTION private.fn_growth_categorie_ciblee(text, text) FROM PUBLIC, anon, authenticated;
${migration}`, /PROSPECTION_FICHES_HELPER_DEJA_PRESENT : private\.fn_growth_categorie_ciblee\(text,text\)/);
    await refuse(`BEGIN;
CREATE FUNCTION private.fn_growth_categorie_ciblee(p_type_jolene text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO '' AS $banc$ SELECT true $banc$;
${migration}`, /PROSPECTION_FICHES_HELPER_DEJA_PRESENT : une fonction private de ce lot existe déjà sous une autre liste/);
    await refuse(`BEGIN;
CREATE FUNCTION private.fn_growth_motif_hors_categorie() RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $banc$ SELECT 'autre'::text $banc$;
REVOKE ALL ON FUNCTION private.fn_growth_motif_hors_categorie() FROM PUBLIC, anon, authenticated;
${migration}`, /PROSPECTION_FICHES_HELPER_DEJA_PRESENT : private\.fn_growth_motif_hors_categorie\(\)/);

    // ── 3. Migration sur une file existante, puis passage de l'agent d'appels ───────────────────────────────────
    const AUTRES = `b.cible_id IS NULL OR b.cible_id NOT IN ${EXPIREES}`;
    const STABLE = " - 'statut' - 'motif_rejet' - 'maj_le' - 'idempotence_key'";
    const file = await un(`${DEBUT}
${CONFIG}
${prospects(FILE_PROSPECTS)}
${FILE_EXISTANTE}
${ranger('lignes_avant', 'SELECT count(*) FROM public.growth_brouillons')}
${ranger('autres_avant', INSTANTANE(AUTRES))}
${ranger('emails_avant', INSTANTANE("b.agent <> 'APPEL_ETABLISSEMENT'"))}
${ranger('expirees_stable_avant', INSTANTANE(`b.cible_id IN ${EXPIREES}`, STABLE))}
${ranger('cles_avant', `SELECT string_agg(b.cible_id || '=' || b.idempotence_key || ':expire:' || b.id, ',' ORDER BY b.cible_id) FROM public.growth_brouillons b WHERE b.cible_id IN ${EXPIREES}`)}
${migration}
${ranger('lignes_apres', 'SELECT count(*) FROM public.growth_brouillons')}
${ranger('autres_apres', INSTANTANE(AUTRES))}
${ranger('emails_apres', INSTANTANE("b.agent <> 'APPEL_ETABLISSEMENT'"))}
${ranger('expirees_stable_apres', INSTANTANE(`b.cible_id IN ${EXPIREES}`, STABLE))}
${ranger('cles_apres', `SELECT string_agg(b.cible_id || '=' || b.idempotence_key, ',' ORDER BY b.cible_id) FROM public.growth_brouillons b WHERE b.cible_id IN ${EXPIREES}`)}
${ranger('expirees', `SELECT count(*) FROM public.growth_brouillons b WHERE b.cible_id IN ${EXPIREES} AND b.statut = 'EXPIRE' AND b.valide_le IS NULL AND b.maj_le >= b.cree_le AND b.motif_rejet = private.fn_growth_motif_hors_categorie()`)}
${ranger('motif_ailleurs', `SELECT count(*) FROM public.growth_brouillons b WHERE b.motif_rejet IS NOT NULL AND (b.cible_id IS NULL OR b.cible_id NOT IN ${EXPIREES})`)}
${ranger('motif', 'private.fn_growth_motif_hors_categorie()')}
${ranger('empreintes', EMPREINTES)}
${ranger('droits', DROITS(SIGNATURES))}
${ranger('disponibles', "SELECT string_agg(c.finess, ',' ORDER BY c.finess) FROM private.fn_growth_prospects_cibles() c WHERE c.disponible AND c.finess IN ('CF0000001', 'CF0000002', 'CF0000004')")}
${ranger('res', 'private.fn_growth_agent_appels()')}
${ranger('fiches_creees', "SELECT string_agg(cible_id, ',' ORDER BY cible_id) FROM public.growth_brouillons WHERE agent = 'APPEL_ETABLISSEMENT' AND statut = 'BROUILLON' AND idempotence_key = 'appel:' || cible_id AND cible_id IN ('CF0000001', 'CF0000002', 'CF0000004', 'CF0000009')")}
${ranger('script_004', "SELECT corps = private.fn_growth_script_appel('EHPAD') AND contexte->>'telephone' = '" + tel('CF0000004') + "' FROM public.growth_brouillons WHERE agent = 'APPEL_ETABLISSEMENT' AND statut = 'BROUILLON' AND cible_id = 'CF0000004'")}
${ranger('second', 'private.fn_growth_agent_appels()')}
${ranger('envois', "SELECT count(*) FROM public.growth_brouillons WHERE statut IN ('ENVOYE', 'VALIDE', 'REJETE') AND cible_id NOT IN ('CF0000003', 'CF0000007', 'CF0000008', 'CF0000902')")}
${LIRE}`);
    assert.equal(file.lignes_apres, file.lignes_avant, 'aucune ligne ajoutée ni supprimée par la migration');
    assert.equal(file.autres_apres, file.autres_avant, 'tout le reste de la file est identique ligne pour ligne');
    assert.equal(file.emails_apres, file.emails_avant, 'brouillons d\'email et post : aucun touché');
    assert.equal(file.expirees, '2', 'les deux fiches hors catégorie jamais validées : EXPIRE, motif dédié, valide_le NULL');
    assert.equal(file.expirees_stable_apres, file.expirees_stable_avant, 'fiches expirées : rien d\'autre que statut, motif, date et clé');
    assert.equal(file.cles_apres, file.cles_avant, 'clé libérée : clé d\'origine suivie de :expire: et de l\'identifiant');
    assert.equal(file.motif_ailleurs, '0', 'aucun motif posé sur une autre ligne');
    assert.match(file.motif, /^Cible hors catégorie \(migration 20261225090000\)/);
    const empreintes = JSON.parse(file.empreintes);
    assert.equal(empreintes.prospection, corpsPose('private.fn_growth_agent_prospection'));
    assert.equal(empreintes.appels, corpsPose('private.fn_growth_agent_appels'));
    assert.equal(empreintes.cibles, corpsPose('private.fn_growth_cibles_prospection'));
    assert.equal(empreintes.script, SCRIPT_APPEL, 'script d\'appel : corps inchangé');
    assert.equal(file.droits, 'false', 'aucun droit pour PUBLIC, anon ni authenticated sur les cinq fonctions');
    assert.equal(file.disponibles, 'CF0000001,CF0000002,CF0000004', 'une fiche jamais validée qui expire libère sa cible');
    const resFile = JSON.parse(file.res);
    assert.equal(file.fiches_creees, 'CF0000004', 'l\'EHPAD qui partageait le numéro reçoit sa fiche ; aucune structure hors catégorie');
    assert.equal(file.script_004, 'true', 'fiche de l\'EHPAD : script inchangé, son numéro');
    assert.equal(resFile.fiches_appel, 1);
    assert.equal(resFile.numeros_deja_en_file, 0, 'le numéro de la fiche expirée est libre');
    // Hors catégorie et disponibles : 001 et 002 (libérées par la migration), 009 (expirée auparavant).
    assert.equal(resFile.exclus_categorie_sans_texte, 3);
    // Quota : les deux fiches expirées sous le motif ne comptent plus (dix avant, huit après, plus celle créée).
    assert.equal(resFile.fiches_de_la_semaine, 9, 'le motif hors catégorie ne consomme pas le quota de la semaine');
    const secondFile = JSON.parse(file.second);
    assert.equal(secondFile.fiches_appel, 0, 'idempotence');
    assert.equal(secondFile.exclus_categorie_sans_texte, 3, 'toujours écartées au passage suivant');
    assert.equal(file.envois, '0', 'aucune validation, aucun envoi, aucun rejet');

    // ── 4 a. Après : fiches pour la catégorie ciblée seulement, comptées, script inchangé, décompte ─────────────
    const apres = await un(`${DEBUT}
${CONFIG}
${prospects(CIBLAGE)}
${migration}
${ranger('cibles', 'private.fn_growth_cibles_prospection()')}
${ranger('res', 'private.fn_growth_agent_appels()')}
${ranger('fiches', FICHES)}
${ranger('scripts', "SELECT bool_and(b.corps = private.fn_growth_script_appel(b.contexte->>'type_etablissement')) FROM public.growth_brouillons b WHERE b.agent = 'APPEL_ETABLISSEMENT'")}
${ranger('scripts_distincts', "SELECT count(DISTINCT b.corps) FROM public.growth_brouillons b WHERE b.agent = 'APPEL_ETABLISSEMENT'")}
${ranger('second', 'private.fn_growth_agent_appels()')}
${ranger('email', 'private.fn_growth_agent_prospection()')}
${ranger('garde', GARDE)}
${ranger('regle_ailleurs', "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'private') AND p.proname <> 'fn_growth_categorie_ciblee' AND strpos(p.prosrc, 'personnes agees dependantes') > 0")}
${LIRE}`);
    assert.equal(apres.fiches.split(',').sort().join(','), CIBLES.join(','), 'fiches pour la catégorie ciblée seulement');
    const res = JSON.parse(apres.res);
    assert.equal(res.exclus_categorie_sans_texte, CIBLAGE.length - CIBLES.length, 'les sept structures hors catégorie sont comptées');
    assert.equal(res.fiches_appel, CIBLES.length);
    assert.equal(res.candidats_examines, CIBLES.length, 'écartées avant la sélection : ni place ni rang');
    assert.equal(apres.scripts, 'true', 'chaque fiche porte le script de private.fn_growth_script_appel, inchangé');
    assert.equal(apres.scripts_distincts, '2', 'script général et script des écoles');
    const second = JSON.parse(apres.second);
    assert.equal(second.fiches_appel, 0, 'idempotence');
    assert.equal(second.exclus_categorie_sans_texte, CIBLAGE.length - CIBLES.length);
    const cibles = JSON.parse(apres.cibles);
    assert.deepEqual({ ...cibles, departements: undefined }, {
      departements: undefined, etablissements_cibles: 4, etablissements_hors_categorie: 7, adresses_fermees: 0,
      adresses_utilisables: 0, adresses_annuaire_public: 0, adresses_restantes: 0, telephones_utilisables: 4, telephones_restants: 4,
    }, 'décompte : seules les structures de la catégorie ciblée, les autres comptées à part');
    // Sans adresse, l'agent email ne prépare rien ; son décompte suit le nouveau (quatre fiches en file depuis).
    const email = JSON.parse(apres.email);
    assert.equal(email.premiers_contacts, 0);
    assert.equal(email.cibles.etablissements_hors_categorie, 7);
    assert.equal(email.cibles.telephones_restants, 0);
    const garde = JSON.parse(apres.garde);
    assert.deepEqual(garde.emetteurs, ['private.fn_growth_agent_appels', 'private.fn_growth_agent_prospection'],
      'émetteurs d\'un brouillon destiné à un établissement prospect');
    assert.equal(garde.sans_predicat, 0, 'test-garde : chaque émetteur passe par le prédicat unique');
    assert.equal(apres.regle_ailleurs, '0', 'la règle n\'est écrite que dans le prédicat');

    // ── 4 b. Départage : à score égal, l'empreinte du FINESS, plus le nom ───────────────────────────────────────
    const departage = await un(`${DEBUT}
${CONFIG}
${config('agents_appels_quota_semaine', 1)}
${prospects(DEPARTAGE)}
${migration}
${ranger('res', 'private.fn_growth_agent_appels()')}
${ranger('fiches', FICHES)}
${LIRE}`);
    assert.equal(departage.fiches, 'CF0000004', 'après : la plus petite empreinte md5(finess), pas le premier par le nom');
    assert.equal(JSON.parse(departage.res).fiches_appel, 1);

    // ── 4 c. Quota de la semaine, rotation par département, « jamais proposés d'abord », plafond de file ────────
    const ordreAttendu = dep => ROTATION.filter(([, , , c, d]) => c === CAT_EHPAD && d === dep).map(([f]) => f)
      .sort((a, b) => (md5(a) < md5(b) ? -1 : 1));
    const rotation = await un(`${DEBUT}
${CONFIG}
${config('agents_appels_quota_semaine', 4)}
${prospects(ROTATION)}
INSERT INTO public.growth_brouillons (agent, canal, cible_type, cible_id, departement, corps, contexte, statut, idempotence_key, cree_le, maj_le, expire_le)
VALUES ('APPEL_ETABLISSEMENT', 'TELEPHONE', 'PROSPECT_ETABLISSEMENT', ${q(ordreAttendu('75')[0])}, '75', 'ancienne fiche',
        ${q(JSON.stringify({ telephone: tel(ordreAttendu('75')[0]) }))}::jsonb, 'EXPIRE', 'banc:fiches:expire', now() - interval '20 days', now() - interval '6 days', now() - interval '6 days');
${migration}
${ranger('res', 'private.fn_growth_agent_appels()')}
${ranger('fiches', FICHES)}
${ranger('par_dep', "SELECT string_agg(departement || ':' || n, ',' ORDER BY departement) FROM (SELECT departement, count(*) AS n FROM public.growth_brouillons WHERE statut = 'BROUILLON' AND cible_id LIKE 'CF00000%' GROUP BY departement) x")}
${config('agents_appels_quota_semaine', 30)}
${config('agents_appels_file_max', 5)}
${ranger('res_plafond', 'private.fn_growth_agent_appels()')}
${ranger('file', "SELECT count(*) FROM public.growth_brouillons WHERE statut = 'BROUILLON' AND agent = 'APPEL_ETABLISSEMENT'")}
${ranger('centres_jour', "SELECT count(*) FROM public.growth_brouillons WHERE cible_id IN ('CF0000012', 'CF0000013')")}
${LIRE}`);
    const resRotation = JSON.parse(rotation.res);
    assert.equal(resRotation.places_de_la_semaine, 4);
    assert.equal(resRotation.fiches_appel, 4, 'quota de la semaine tenu');
    assert.equal(rotation.par_dep, '75:2,92:2', 'alternance par département');
    // Jamais proposés d'abord : le 75 donne ses deux EHPAD jamais proposés, l'EHPAD déjà proposé attend.
    const [deja, ...neufs75] = ordreAttendu('75');
    const neufs92 = ordreAttendu('92');
    const retenus = rotation.fiches.split(',');
    assert.deepEqual(retenus.slice().sort(), [...neufs75, ...neufs92.slice(0, 2)].sort());
    assert.ok(!retenus.includes(deja), 'le déjà proposé passe après les jamais proposés');
    // Rang 1 avant rang 2 dans chaque département ; à rang égal, l'empreinte départage les départements.
    const rang = f => (neufs75.includes(f) ? neufs75.indexOf(f) : neufs92.indexOf(f));
    assert.deepEqual(retenus.map(rang), [0, 0, 1, 1], `ordre d'insertion : ${rotation.fiches}`);
    const resPlafond = JSON.parse(rotation.res_plafond);
    assert.equal(resPlafond.places_de_la_semaine, 1, 'plafond de file : cinq fiches au plus');
    assert.equal(rotation.file, '5');
    assert.equal(rotation.centres_jour, '0', 'les centres de jour classés EHPAD ne sont jamais retenus');
    assert.equal(resPlafond.exclus_categorie_sans_texte, 2);

    // ── 4 d. Agent email : identique avant et après, hors sous-objet « cibles » ─────────────────────────────────
    const emailScenario = avecMigration => `${DEBUT}
${CONFIG}
${prospects(EMAILS)}
${avecMigration ? migration : ''}
${ranger('res', "private.fn_growth_agent_prospection() - 'cibles'")}
${ranger('cibles', 'private.fn_growth_cibles_prospection()')}
${ranger('crees', EMAILS_CREES)}
${ranger('retenus', "SELECT string_agg(cible_id, ',' ORDER BY cible_id) FROM public.growth_brouillons WHERE agent = 'PROSPECTION_ETABLISSEMENT'")}
${LIRE}`;
    const emailAvant = await un(emailScenario(false));
    const emailApres = await un(emailScenario(true));
    assert.equal(emailAvant.retenus, 'CF0000004,CF0000005,CF0000006', 'agent email d\'avant : règle de 20261224090000');
    assert.deepEqual(JSON.parse(emailApres.res), JSON.parse(emailAvant.res), 'agent email : même résultat, hors décompte des cibles');
    assert.equal(emailApres.crees, emailAvant.crees, 'agent email : mêmes brouillons, mot pour mot');
    assert.equal(JSON.parse(emailApres.res).exclus_categorie_sans_texte, 2);
    assert.equal(JSON.parse(emailAvant.cibles).etablissements_cibles, 5, 'avant : le décompte compte les structures hors catégorie');
    assert.equal(JSON.parse(emailAvant.cibles).adresses_utilisables, 5);
    assert.equal(JSON.parse(emailApres.cibles).etablissements_cibles, 3);
    assert.equal(JSON.parse(emailApres.cibles).etablissements_hors_categorie, 2);
    assert.equal(JSON.parse(emailApres.cibles).adresses_utilisables, 3, 'après : adresses des seules structures de la catégorie ciblée');

    // ── 5. Prédicat : expression de 20261224090000, jamais NULL, motif ancré, blancs de bord refusés ────────────
    const regle = /AND NOT COALESCE\((lower\(regexp_replace\(translate\(btrim\(pe\.categorie_lib\),[\s\S]*?dependantes\$'), false\);/
      .exec(readFileSync(join(RACINE, 'supabase/migrations', MIGRATION_REGLE), 'utf8'))?.[1];
    assert.ok(regle, 'expression de la règle introuvable dans 20261224090000');
    const REGLE = regle.replaceAll('pe.categorie_lib', 'g.categorie');
    const TYPES = ['EHPAD', 'HANDICAP', 'HOPITAL', 'ECOLE_SANTE', 'ehpad', '', null];
    const CATEGORIES = [CAT_EHPAD, CAT_EHPAD_CAPITALES, CAT_CENTRE_JOUR, CAT_RESIDENCE, CAT_VOISIN_DEBUT, CAT_VOISIN_FIN,
      CAT_TABULATION, CAT_INSECABLE, ` ${CAT_EHPAD}`, `${CAT_EHPAD}\t`, CAT_EHPAD.replace(' ', '\t'),
      'Etablissement d\'hébergement pour personnes âgées', '', '   ', null];
    // [type, catégorie, attendu] : table de vérité écrite ici, indépendamment de la migration.
    const VERITE = [
      ['EHPAD', CAT_EHPAD, true], ['EHPAD', CAT_EHPAD_CAPITALES, true], ['EHPAD', CAT_EHPAD.replace(' ', '\t'), true],
      ['EHPAD', CAT_CENTRE_JOUR, false], ['EHPAD', CAT_RESIDENCE, false], ['EHPAD', null, false], ['EHPAD', '', false],
      ['EHPAD', CAT_VOISIN_DEBUT, false], ['EHPAD', CAT_VOISIN_FIN, false],
      ['EHPAD', CAT_TABULATION, false], ['EHPAD', `${CAT_EHPAD}\t`, false],
      ['EHPAD', CAT_INSECABLE, false], ['EHPAD', ` ${CAT_EHPAD}`, false],
      ['HANDICAP', null, true], ['HOPITAL', CAT_CENTRE_JOUR, true], ['ECOLE_SANTE', '', true],
      [null, null, false], [null, CAT_CENTRE_JOUR, false], [null, CAT_EHPAD, true],
    ];
    const predicat = await un(`${DEBUT}
${migration}
${ranger('grille', `SELECT jsonb_build_object(
    'cas', count(*),
    'nuls', count(*) FILTER (WHERE private.fn_growth_categorie_ciblee(g.type_jolene, g.categorie) IS NULL),
    'ecarts_selection', count(*) FILTER (WHERE private.fn_growth_categorie_ciblee(g.type_jolene, g.categorie)
      IS DISTINCT FROM COALESCE((g.type_jolene <> 'EHPAD' OR COALESCE(${REGLE}, false)), false)),
    'ecarts_decompte', count(*) FILTER (WHERE g.type_jolene IS NOT NULL
      AND (NOT private.fn_growth_categorie_ciblee(g.type_jolene, g.categorie))
        IS DISTINCT FROM (g.type_jolene = 'EHPAD' AND NOT COALESCE(${REGLE}, false))))
  FROM (SELECT t.type_jolene, c.categorie
        FROM (VALUES ${TYPES.map(t => `(${q(t)}::text)`).join(', ')}) AS t(type_jolene)
        CROSS JOIN (VALUES ${CATEGORIES.map(c => `(${q(c)}::text)`).join(', ')}) AS c(categorie)) g`)}
${ranger('verite', `SELECT count(*) FROM (VALUES ${VERITE.map(([t, c, a]) => `(${q(t)}::text, ${q(c)}::text, ${a})`).join(', ')}) AS v(type_jolene, categorie, attendu)
  WHERE private.fn_growth_categorie_ciblee(v.type_jolene, v.categorie) IS NOT DISTINCT FROM v.attendu`)}
${ranger('attributs', "SELECT p.provolatile::text || ':' || p.prosecdef::text || ':' || array_to_string(p.proconfig, ',') FROM pg_proc p WHERE p.oid = 'private.fn_growth_categorie_ciblee(text,text)'::regprocedure")}
${LIRE}`);
    assert.deepEqual(JSON.parse(predicat.grille), { cas: TYPES.length * CATEGORIES.length, nuls: 0, ecarts_selection: 0, ecarts_decompte: 0 },
      'prédicat : jamais NULL, égal à la sélection de 20261224090000, et à son décompte dès que le type est connu');
    assert.equal(predicat.verite, String(VERITE.length), 'table de vérité : motif ancré, tabulation ou espace insécable en bord refusées');
    assert.equal(predicat.attributs, 'i:false:search_path=""', 'IMMUTABLE, SECURITY INVOKER, search_path vide');

    // ── 6 a. Rejeu sans effet ; base sans brouillon ─────────────────────────────────────────────────────────────
    const rejeu = await un(`${DEBUT}
${CONFIG}
${ranger('vide_avant', 'SELECT count(*) FROM public.growth_brouillons')}
${migration}
${ranger('vide_apres', 'SELECT count(*) FROM public.growth_brouillons')}
${prospects(FILE_PROSPECTS)}
${FILE_EXISTANTE}
${migration}
${ranger('premiere', EMPREINTES)}
${ranger('file_premiere', INSTANTANE())}
${migration}
${ranger('seconde', EMPREINTES)}
${ranger('file_seconde', INSTANTANE())}
${ranger('droits', DROITS(SIGNATURES))}
${ranger('fonctions', "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'private' AND p.proname IN ('fn_growth_categorie_ciblee', 'fn_growth_motif_hors_categorie')")}
${LIRE}`);
    assert.equal(rejeu.vide_avant, '0');
    assert.equal(rejeu.vide_apres, '0', 'base sans brouillon : la migration passe et n\'écrit aucune ligne');
    assert.equal(rejeu.seconde, rejeu.premiere, 'rejeu : mêmes corps');
    assert.equal(rejeu.file_seconde, rejeu.file_premiere, 'rejeu : aucune ligne modifiée');
    assert.equal(rejeu.droits, 'false');
    assert.equal(rejeu.fonctions, '2', 'un prédicat, un motif');

    // ── 6 b. Retour arrière : corps d'avant, fiches remises en file, fonctions du lot supprimées ────────────────
    const SANS_DATE = " - 'maj_le'";
    const retour = await un(`${DEBUT}
${CONFIG}
${prospects(FILE_PROSPECTS)}
${FILE_EXISTANTE}
${ranger('file_avant', INSTANTANE('true', SANS_DATE))}
${migration}
${retours}
${retourFiches}
${ranger('file_retour', INSTANTANE('true', SANS_DATE))}
${ranger('empreintes', EMPREINTES)}
${ranger('droits', DROITS(SIGNATURES.slice(0, 3)))}
${ranger('fonctions', "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'private' AND p.proname IN ('fn_growth_categorie_ciblee', 'fn_growth_motif_hors_categorie')")}
${ranger('res', 'private.fn_growth_agent_appels()')}
${LIRE}`);
    assert.equal(retour.file_retour, retour.file_avant, 'retour arrière : file rétablie ligne pour ligne (hors date de mise à jour)');
    assert.deepEqual(JSON.parse(retour.empreintes), { ...AVANT, script: SCRIPT_APPEL }, 'retour arrière : corps d\'avant');
    assert.equal(retour.droits, 'false');
    assert.equal(retour.fonctions, '0', 'retour arrière : fonctions du lot supprimées');
    assert.equal(JSON.parse(retour.res).exclus_categorie_sans_texte, undefined, 'l\'agent d\'avant tourne sans les fonctions du lot');
    // Une fiche dont le numéro a été repris depuis reste expirée ; l'autre revient en file.
    const retourPartiel = await un(`${DEBUT}
${CONFIG}
${prospects(FILE_PROSPECTS)}
${FILE_EXISTANTE}
${migration}
${ranger('res', 'private.fn_growth_agent_appels()')}
${retours}
${retourFiches}
${ranger('statuts', `SELECT string_agg(b.cible_id || ':' || b.statut || ':' || b.idempotence_key, ',' ORDER BY b.cible_id) FROM public.growth_brouillons b WHERE b.cible_id IN ${EXPIREES} AND b.agent = 'APPEL_ETABLISSEMENT'`)}
${ranger('fiche_004', "SELECT statut FROM public.growth_brouillons WHERE agent = 'APPEL_ETABLISSEMENT' AND cible_id = 'CF0000004'")}
${LIRE}`);
    assert.match(retourPartiel.statuts, /^CF0000001:EXPIRE:appel:CF0000001:expire:[0-9a-f-]{36},CF0000002:BROUILLON:appel:CF0000002$/,
      'numéro repris par l\'EHPAD : la fiche reste expirée ; l\'autre revient en file sous sa clé d\'origine');
    assert.equal(retourPartiel.fiche_004, 'BROUILLON');
    // Ordre gardé : sans les trois corps d'avant, la suppression des fonctions du lot est refusée.
    await refuse(`BEGIN;
${migration}
${retourFiches}`, /PROSPECTION_FICHES_RETOUR_ORDRE/);
    console.log('Banc fiches d\'appel : constat reproduit, préflight refusé, seules les fiches hors catégorie jamais validées expirées, numéro libéré, quota, fiches pour la catégorie ciblée, départage par empreinte, rotation, agent email identique, prédicat égal à la règle, test-garde, rejeu sans effet, retour arrière.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
