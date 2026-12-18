// Prospection : zones, textes, rotation et relance unique (migration 20261218090000) — preuve en exécution.
//
// Schéma du dépôt : dump public épinglé d'avant la migration (tests/postgres/schema-avant-migration.mjs ; la migration
// redéfinit aussi public.fn_admin_growth_brouillon_decider, que le dump re-baseliné porte déjà), fonctions `private`
// relues dans les migrations SANS celle-ci (état LIVE d'avant), puis la migration telle quelle. Un test sans base
// vérifie que le dump courant porte le corps d'avant ou celui de la migration, rien d'autre. Chaque parcours tourne dans une transaction annulée, sous le rôle de connexion (les agents sont des
// fonctions `private` appelées par le cron) ; aucune donnée réelle : établissements, adresses et numéros fictifs.
//
// Prouvé ici :
//   1. constat avant : l'agent email repropose d'abord un établissement dont le brouillon a déjà expiré, et son texte
//      porte « sans passer par une agence » et « Nous démarrons dans votre secteur » ;
//   2. préflight : corps inattendu, refus avant toute écriture ;
//   3. migration : zones, quota et file posés ; brouillons à l'ancien texte (emails d'étape 1, fiches d'appel,
//      publications) expirés avec leur motif et leur clé libérée ; brouillon validé, envoyé, rejeté, retouché à la
//      main, relance et réactivation intacts ; aucune ligne supprimée ; valeur de configuration changée à la main laissée telle quelle ;
//   4. agent email après : uniquement les zones ciblées, adresses ouvertes (ni MSSanté ni Apicrypt), ni opposé, ni
//      déjà contacté, ni déjà au CRM, ni déjà inscrit, ni STOP, ni type hors cible ; les jamais proposés d'abord ;
//      quota du jour intact malgré les expirations du lot ; file plafonnée ; idempotence ; textes exacts ;
//   5. relance : une seule (étape 2), pas avant 7 jours, ni après une réponse, ni après une opposition ; jamais
//      d'étape 3 ; le constat d'envoi de l'étape 2 ferme la séquence CRM (contre-épreuve sur le décideur d'avant :
//      séquence active, tâche « Rappeler » ouverte) : aucune tâche ni relance ensuite ;
//   6. liste d'appels et publications : script et texte attendus, zones lues dans la configuration, quota de la
//      semaine intact ; aucun envoi (aucun brouillon ENVOYE ni activité CRM créés par les agents).
//
// Non prouvé ici : la production (relue après déploiement), l'écran (e2e/recette-complete-admin-agents-croissance.spec.ts),
// la suite SQL du staging (tests/security/agents-croissance-brouillons.test.sql, job « Migrations + sécurité SQL »).
//
// Local : JOLENE_PGLITE_MODULES=<node_modules contenant @electric-sql/pglite> node --test tests/postgres/prospection-zones-textes.pg17.mjs
// CI : PostgreSQL 17 éphémère du job « Paiements — verrous PostgreSQL 17 éphémère », base dédiée.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { charger, moteurPglite, moteurPsql, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { corpsDuDump, DUMP_AVANT_PROSPECTION_ZONES, md5, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION = '20261218090000_prospection_zones_et_textes.sql';
export const BASE_CI = 'prospection_zones_banc';

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

/** Racine temporaire : le dump épinglé d'avant et toutes les migrations du dépôt antérieures à celle-ci (état d'avant). */
const racineSansMigration = () => racineAvant(DUMP_AVANT_PROSPECTION_ZONES, { avantVersion: MIGRATION.slice(0, 14) });

/** Corps LIVE d'avant de public.fn_admin_growth_brouillon_decider, celui qu'exige le préflight de la migration. */
export const DECIDEUR_AVANT = 'db09549ce03961bae2e18a89dad6a12b';

/** Corps de public.fn_admin_growth_brouillon_decider dans une migration écrite au format pg_get_functiondef. */
function corpsDeMigration(sql, nom) {
  const i = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${nom}(`);
  assert.ok(i >= 0, `${nom} absente de la migration`);
  const suite = sql.slice(i);
  const ouverture = /\bAS\s+(\$[A-Za-z0-9_]*\$)/.exec(suite);
  const debut = ouverture.index + ouverture[0].length;
  return suite.slice(debut, suite.indexOf(ouverture[1], debut));
}

test('dump épinglé AVANT la migration ; dump courant AVANT ou APRÈS (sans base)', () => {
  const avant = racineSansMigration();
  try {
    const dump = readFileSync(join(avant.racine, 'supabase/schema/public.sql'), 'utf8');
    assert.equal(md5(corpsDuDump(dump, 'public', 'fn_admin_growth_brouillon_decider') ?? ''), DECIDEUR_AVANT, 'dump épinglé : corps d\'avant');
  } finally {
    avant.nettoyer();
  }
  const apres = md5(corpsDeMigration(readFileSync(join(RACINE, 'supabase/migrations', MIGRATION), 'utf8'), 'fn_admin_growth_brouillon_decider'));
  assert.notEqual(apres, DECIDEUR_AVANT);
  const courant = md5(corpsDuDump(readFileSync(join(RACINE, 'supabase/schema/public.sql'), 'utf8'), 'public', 'fn_admin_growth_brouillon_decider') ?? '');
  assert.ok([DECIDEUR_AVANT, apres].includes(courant), `dump courant : corps ${courant}, ni celui d'avant ni celui de la migration`);
});

export const MENTION = 'Vos coordonnées professionnelles proviennent des annuaires publics des établissements de santé (répertoire FINESS et Annuaire Santé). Si vous ne souhaitez plus être contacté par Jolene, répondez simplement « STOP » à cet email : nous ne vous écrirons plus.';
export const SIGNATURE = 'Gabrielle\nFondatrice de Jolene\nhttps://jolene.app';
/** Réponse de la FAQ de /recruter-soignants (src/lib/seo-contenu/recruter-soignants.ts), mot pour mot. */
export const COMMISSION = '15 % HT de commission sur le montant de la mission, soit 18 % TTC avec la TVA de 20 %, sans abonnement ni frais d\'entrée. Vous ne payez que lorsque vous recrutez.';
/** Phrases du baromètre (src/lib/seo-routes.ts, phraseBmo) pour deux départements : total minimum sans part, part calculable. */
export const BMO_56 = 'Dans le département 56, les employeurs déclarent au moins 971 projets de recrutement d’aides-soignants en 2026 (Enquête BMO 2026, France Travail).';
export const BMO_75 = 'Dans le département 75, les employeurs déclarent 1\u202f104 projets de recrutement d’aides-soignants en 2026, dont 28 % jugés difficiles (Enquête BMO 2026, France Travail).';

/** Textes attendus, écrits ici indépendamment de la migration. */
export const EMAIL_EHPAD = [
  'Bonjour,',
  'Je suis Gabrielle, fondatrice de Jolene, une plateforme qui met en relation directe les établissements de santé et des soignants pour des vacations, des CDD courts et des remplacements.',
  'Pour un EHPAD, cela permet de couvrir un arrêt, un week-end ou des congés avec des aides-soignants et des infirmiers.',
  `Vous publiez le besoin, des soignants dont l'identité et les qualifications professionnelles sont contrôlées candidatent, et vous choisissez. ${COMMISSION}`,
  'Jolene démarre et je cherche les premiers établissements avec qui travailler dans votre département. Si une absence se profile, répondez simplement à ce message : je publie la mission avec vous.',
  `Bien cordialement,\n${SIGNATURE}`,
  MENTION,
].join('\n\n');
export const EMAIL_ECOLE = [
  'Bonjour,',
  'Je suis Gabrielle, fondatrice de Jolene, une plateforme qui met en relation des soignants et des établissements de santé pour des vacations, des CDD courts et des remplacements. L\'inscription est gratuite pour les soignants.',
  'Jolene démarre et j\'aimerais la faire connaître aux jeunes diplômés de votre établissement. Accepteriez-vous un échange de quinze minutes pour voir comment la présenter à vos promotions ? Il suffit de répondre à ce message.',
  `Bien cordialement,\n${SIGNATURE}`,
  MENTION,
].join('\n\n');
export const RELANCE = [
  'Bonjour,',
  'Je me permets de revenir vers vous au sujet de Jolene, la plateforme de remplacements soignants dont je vous ai parlé. Si une absence se profile, répondez simplement à ce message : je publie la mission avec vous.',
  `Bien cordialement,\n${SIGNATURE}`,
  MENTION,
].join('\n\n');
export const SCRIPT_APPEL = [
  'Bonjour, Gabrielle, fondatrice de Jolene. Pourrais-je parler à la personne qui organise les remplacements de soignants ?',
  'Jolene est une plateforme de mise en relation directe entre les établissements de santé et des soignants vérifiés, pour des missions et remplacements ponctuels. Vous publiez votre besoin, des soignants vérifiés candidatent, et le contrat est signé en ligne.',
  COMMISSION,
  'Jolene démarre et je cherche les premiers établissements avec qui travailler dans votre département. Auriez-vous une absence à venir que nous pourrions publier ensemble ?',
  'Je vous appelle au numéro de votre établissement, publié dans les annuaires publics des établissements de santé (répertoire FINESS et Annuaire Santé). Si vous préférez ne pas être rappelé, dites-le-moi : je le note et Jolene ne vous rappellera plus.',
].join('\n\n');

const q = v => (v === null ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);

const CONFIG = `
DELETE FROM public.growth_config;
INSERT INTO public.growth_config (cle, valeur, maj_le) VALUES
  ('agents_croissance_actifs', 'false', now()),
  ('agents_departements_cibles', '75,92,56', now()),
  ('agents_types_cibles', 'EHPAD,HANDICAP,DOMICILE,CENTRE_SANTE,HOPITAL,DIALYSE,ECOLE_SANTE', now()),
  ('agents_prospection_quota_jour', '20', now()),
  ('agents_prospection_file_max', '60', now()),
  ('automatisations_marketing_actives', 'false', now()),
  ('prospection_signature', ${q(SIGNATURE)}, now()),
  ('prospection_mention_opposition', ${q(MENTION)}, now());`;

// Établissements fictifs (FINESS « BZ… », adresses en .test). [finess, nom, type, email, téléphone, département, extra]
const P = [
  ['BZ0000001', 'EHPAD Banc Zeta', 'EHPAD', 'contact@banc-zeta.test', '0100009001', '75'],
  ['BZ0000002', 'EHPAD Banc Seine-et-Marne', 'EHPAD', 'accueil@banc-77.test', '0100009002', '77'],
  ['BZ0000003', 'Foyer Banc Loire', 'HANDICAP', 'direction@banc-44.test', '0100009003', '44'],
  ['BZ0000004', 'Centre Banc Finistère', 'CENTRE_SANTE', 'secretariat@banc-29.test', '0100009004', '29'],
  ['BZ0000005', 'Institut Banc Morbihan', 'ECOLE_SANTE', 'info@banc-56.test', '0100009005', '56'],
  ['BZ0000006', 'EHPAD Banc MSSanté', 'EHPAD', 'contact@banc-91.mssante.fr', '0100009006', '91'],
  ['BZ0000007', 'EHPAD Banc Apicrypt', 'EHPAD', 'contact@interop-mssante.apicrypt.org', '0100009007', '93'],
  ['BZ0000008', 'EHPAD Banc Opposé', 'EHPAD', 'contact@banc-35.test', '0100009008', '35', 'OPPOSITION'],
  ['BZ0000009', 'EHPAD Banc Déjà contacté', 'EHPAD', 'contact@banc-22.test', '0100009009', '22', 'CONTACTE'],
  ['BZ0000010', 'EHPAD Banc Déjà client', 'EHPAD', 'contact@banc-95.test', '0100009010', '95'],
  ['BZ0000011', 'EHPAD Banc Déjà au CRM', 'EHPAD', 'contact@banc-78.test', '0100009011', '78'],
  ['BZ0000012', 'EHPAD Banc Stop', 'EHPAD', 'stop@banc-94.test', '0100009012', '94'],
  ['BZ0000013', 'EHPAD Banc Hors zone', 'EHPAD', 'contact@banc-13.test', '0100009013', '13'],
  ['BZ0000014', 'Pharmacie Banc', 'PHARMACIE', 'contact@banc-pharma.test', '0100009014', '92'],
  // Déjà proposé une fois (brouillon jamais validé, expiré) : nom choisi pour passer en tête de l'ordre alphabétique.
  ['BZ0000015', 'EHPAD Banc Alpha déjà proposé', 'EHPAD', 'contact@banc-alpha.test', '0100009015', '75'],
];
const ETAB_CLIENT = 'b2000000-0000-4000-8000-000000000010';

const FIXTURES = `
${CONFIG}
INSERT INTO public.prospects_etablissements (finess, nom, type_jolene, email, telephone, ville, departement, statut_sourcing, email_envoye_le)
VALUES ${P.map(([f, n, t, e, tel, d, x]) => `(${q(f)}, ${q(n)}, ${q(t)}, ${q(e)}, ${q(tel)}, 'Bancville', ${q(d)}, ${q(x === 'OPPOSITION' ? 'OPPOSITION' : 'A_QUALIFIER')}, ${x === 'CONTACTE' ? "now() - interval '30 days'" : 'NULL'})`).join(',\n       ')};
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at)
VALUES ('${ETAB_CLIENT}', '00000000-0000-0000-0000-000000000000', 'banc-prospection-client@example.invalid', 'authenticated', 'authenticated', '{"role":"ADMIN_ETABLISSEMENT"}', now());
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test, finess)
VALUES ('${ETAB_CLIENT}', 'Banc client', '99195000000310', 'EHPAD', '1 rue du Banc', 'Bancville', '95000', 'banc-prospection-client@example.invalid', false, 'BZ0000010');
INSERT INTO public.sales_contacts (type, nom, email, finess, statut)
VALUES ('ETABLISSEMENT', 'Banc déjà au CRM', 'autre@banc-78.test', 'BZ0000011', 'PROSPECT');
INSERT INTO public.sales_contacts (type, nom, email, statut, ne_plus_contacter)
VALUES ('ETABLISSEMENT', 'Banc STOP', 'stop@banc-94.test', 'PERDU', true);
INSERT INTO public.growth_brouillons (agent, canal, cible_type, cible_id, destinataire_email, departement, sequence_etape, corps, statut, idempotence_key, cree_le, maj_le, expire_le)
VALUES ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'BZ0000015', 'contact@banc-alpha.test', '75', 1, 'ancien',
        'EXPIRE', 'prospection:BZ0000015:etape1:expire:banc', now() - interval '20 days', now() - interval '6 days', now() - interval '6 days');
-- Valeurs de acquisition_territoires relues en production le 17/12/2026 (ancienne méthode : part sans valeur masquée).
INSERT INTO public.acquisition_territoires (departement, profession, bmo_annee, bmo_projets_recrutement, bmo_difficulte_pct, bmo_precision)
VALUES ('56', 'AS', 2026, 971, 74.01, 'EXACT'), ('75', 'AS', 2026, 1104, 28.08, 'EXACT'), ('56', 'IDE', 2026, 450, 65.17, 'AGREGAT')
ON CONFLICT (departement, profession) DO UPDATE SET bmo_projets_recrutement = EXCLUDED.bmo_projets_recrutement,
  bmo_difficulte_pct = EXCLUDED.bmo_difficulte_pct, bmo_precision = EXCLUDED.bmo_precision, bmo_annee = EXCLUDED.bmo_annee;
CREATE TEMP TABLE banc_resultat (cle text PRIMARY KEY, valeur text) ON COMMIT DROP;`;

/** Brouillons en file avant la migration (créés hier : ils ne pèsent pas sur le quota du jour). */
const FILE_AVANT = `
INSERT INTO public.growth_brouillons (agent, canal, cible_type, cible_id, destinataire_email, departement, sequence_etape, corps, contexte, statut, valide_le, envoye_le, motif_rejet, idempotence_key, cree_le, expire_le)
VALUES
  ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'BZ0000901', 'a@banc-file.test', '75', 1, 'ancien texte', '{}', 'BROUILLON', NULL, NULL, NULL, 'banc:file:email', now() - interval '1 day', now() + interval '10 days'),
  ('APPEL_ETABLISSEMENT', 'TELEPHONE', 'PROSPECT_ETABLISSEMENT', 'BZ0000902', NULL, '92', NULL, 'ancien script', '{"telephone":"0100009902"}', 'BROUILLON', NULL, NULL, NULL, 'banc:file:appel', now(), now() + interval '10 days'),
  ('POST_SOCIAL', 'LINKEDIN', 'PUBLIC', NULL, NULL, NULL, NULL, 'Nous démarrons en Île-de-France et dans le Morbihan.', '{}', 'BROUILLON', NULL, NULL, NULL, 'banc:file:post', now() - interval '1 day', now() + interval '5 days'),
  ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'BZ0000903', 'b@banc-file.test', '75', 1, 'validé', '{}', 'VALIDE', now(), NULL, NULL, 'banc:file:valide', now() - interval '1 day', now() + interval '10 days'),
  ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'BZ0000904', 'c@banc-file.test', '56', 1, 'envoyé', '{}', 'ENVOYE', now(), now(), NULL, 'banc:file:envoye', now() - interval '1 day', now() + interval '10 days'),
  ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'BZ0000905', 'd@banc-file.test', '92', 1, 'rejeté', '{}', 'REJETE', NULL, NULL, 'Rejeté par l''admin', 'banc:file:rejete', now() - interval '1 day', now() + interval '10 days'),
  ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'CONTACT_CRM', 'b2000000-0000-4000-8000-000000000999', 'e@banc-file.test', '92', 2, 'relance', '{}', 'BROUILLON', NULL, NULL, NULL, 'banc:file:relance', now() - interval '1 day', now() + interval '5 days'),
  ('REACTIVATION', 'EMAIL', 'SOIGNANT', 'b2000000-0000-4000-8000-000000000998', 'f@banc-file.test', NULL, NULL, 'réactivation', '{}', 'BROUILLON', NULL, NULL, NULL, 'banc:file:reactivation', now() - interval '1 day', now() + interval '5 days'),
  ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'BZ0000906', 'g@banc-file.test', '75', 1, 'texte retouché à la main', '{}', 'BROUILLON', NULL, NULL, NULL, 'banc:file:modifie', now() - interval '1 day', now() + interval '10 days');
-- Créés par un agent : maj_le = cree_le ; le brouillon « modifie » a été retouché depuis l'écran (MODIFIER) ce matin.
UPDATE public.growth_brouillons SET maj_le = cree_le WHERE idempotence_key LIKE 'banc:file:%';
UPDATE public.growth_brouillons SET maj_le = now() - interval '2 hours' WHERE idempotence_key = 'banc:file:modifie';`;

const ranger = (cle, sql) => `INSERT INTO banc_resultat VALUES (${q(cle)}, (${sql})::text);`;
const LIRE = 'SELECT jsonb_object_agg(cle, valeur) AS r FROM banc_resultat;';

test('prospection : rotation reproduite, migration, zones, textes, relance unique, aucun envoi', { timeout: 900_000 }, async () => {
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
    const migration = readFileSync(join(RACINE, 'supabase/migrations', MIGRATION), 'utf8');

    // 1. Constat avant : quota d'une place ; l'établissement déjà proposé passe devant (ordre alphabétique).
    const constat = await un(`BEGIN;
${FIXTURES}
UPDATE public.growth_config SET valeur = '1' WHERE cle = 'agents_prospection_quota_jour';
${ranger('res', 'private.fn_growth_agent_prospection()')}
${ranger('cible', "(SELECT string_agg(cible_id, ',') FROM public.growth_brouillons WHERE statut = 'BROUILLON' AND agent = 'PROSPECTION_ETABLISSEMENT')")}
${ranger('corps', "(SELECT corps FROM public.growth_brouillons WHERE statut = 'BROUILLON' AND agent = 'PROSPECTION_ETABLISSEMENT')")}
${ranger('posts', 'private.fn_growth_agent_posts()')}
${ranger('post_56', "(SELECT corps FROM public.growth_brouillons WHERE canal = 'FACEBOOK_GROUPE' AND departement = '56' AND profession = 'AS')")}
${LIRE}`);
    assert.equal(constat.cible, 'BZ0000015', 'défaut de rotation non reproduit avant la migration');
    assert.match(constat.corps, /sans passer par une agence/);
    assert.match(constat.corps, /Nous démarrons dans votre secteur/);
    // Constat BMO de la production : part de 74 % citée pour le Morbihan, que le baromètre ne publie pas.
    assert.match(constat.post_56, /recense 971 projets de recrutement d'aides-soignants dans le 56 en 2026, dont 74 % jugés difficiles/);

    // 2. Préflight : un corps qui n'est plus celui de la production arrête la migration avant toute écriture.
    await refuse(`BEGIN;
CREATE OR REPLACE FUNCTION private.fn_growth_agent_posts() RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $banc$ BEGIN RETURN NULL; END $banc$;
${migration}`, /PROSPECTION_ZONES_SOURCE_AVANT_DIVERGENTE : private\.fn_growth_agent_posts\(\)/);

    // Décideur des brouillons (SECURITY DEFINER) : droits LIVE vérifiés, une ouverture à anon arrête la migration.
    await refuse(`BEGIN;
GRANT EXECUTE ON FUNCTION public.fn_admin_growth_brouillon_decider(uuid, text, text, text, text) TO anon;
${migration}`, /PROSPECTION_ZONES_ACL_DIVERGENTE/);

    // 3. Migration sur une file existante.
    const apres = await un(`BEGIN;
${FIXTURES}
${FILE_AVANT}
${ranger('lignes_avant', 'SELECT count(*) FROM public.growth_brouillons')}
${migration}
${ranger('lignes_apres', 'SELECT count(*) FROM public.growth_brouillons')}
${ranger('config', "SELECT string_agg(cle || '=' || valeur, ';' ORDER BY cle) FROM public.growth_config WHERE cle IN ('agents_departements_cibles', 'agents_prospection_quota_jour', 'agents_prospection_file_max', 'automatisations_marketing_actives')")}
${ranger('expires', "SELECT string_agg(split_part(idempotence_key, ':', 3) || ':' || statut || ':' || coalesce((motif_rejet = private.fn_growth_motif_texte_remplace())::text, 'null') || ':' || (idempotence_key LIKE '%:expire:' || id), ',' ORDER BY idempotence_key) FROM public.growth_brouillons WHERE idempotence_key LIKE 'banc:file:%'")}
${ranger('prospection', 'private.fn_growth_agent_prospection()')}
${ranger('cibles', "SELECT string_agg(cible_id || ':' || departement || ':' || (contexte->>'deja_proposes'), ',' ORDER BY cree_le, cible_id) FROM public.growth_brouillons WHERE statut = 'BROUILLON' AND agent = 'PROSPECTION_ETABLISSEMENT' AND cible_id LIKE 'BZ00000%'")}
${ranger('ordre', "SELECT string_agg(cible_id, ',' ORDER BY ctid) FROM public.growth_brouillons WHERE statut = 'BROUILLON' AND agent = 'PROSPECTION_ETABLISSEMENT' AND cible_id LIKE 'BZ00000%'")}
${ranger('email_ehpad', "SELECT corps FROM public.growth_brouillons WHERE cible_id = 'BZ0000001' AND statut = 'BROUILLON'")}
${ranger('sujet_ehpad', "SELECT sujet FROM public.growth_brouillons WHERE cible_id = 'BZ0000001' AND statut = 'BROUILLON'")}
${ranger('lien_ehpad', "SELECT lien FROM public.growth_brouillons WHERE cible_id = 'BZ0000001' AND statut = 'BROUILLON'")}
${ranger('email_ecole', "SELECT corps FROM public.growth_brouillons WHERE cible_id = 'BZ0000005' AND statut = 'BROUILLON'")}
${ranger('sujet_ecole', "SELECT sujet FROM public.growth_brouillons WHERE cible_id = 'BZ0000005' AND statut = 'BROUILLON'")}
${ranger('second', 'private.fn_growth_agent_prospection()')}
${ranger('appels', 'private.fn_growth_agent_appels()')}
${ranger('script', "SELECT corps FROM public.growth_brouillons WHERE agent = 'APPEL_ETABLISSEMENT' AND cible_id = 'BZ0000006' AND statut = 'BROUILLON'")}
${ranger('cibles_appel', "SELECT string_agg(cible_id, ',' ORDER BY cible_id) FROM public.growth_brouillons WHERE agent = 'APPEL_ETABLISSEMENT' AND statut = 'BROUILLON'")}
${ranger('posts', 'private.fn_growth_agent_posts()')}
${ranger('linkedin', "SELECT corps FROM public.growth_brouillons WHERE canal = 'LINKEDIN' AND statut = 'BROUILLON'")}
${ranger('post_56', "SELECT corps FROM public.growth_brouillons WHERE canal = 'FACEBOOK_GROUPE' AND statut = 'BROUILLON' AND departement = '56' AND profession = 'AS'")}
${ranger('post_75', "SELECT corps FROM public.growth_brouillons WHERE canal = 'FACEBOOK_GROUPE' AND statut = 'BROUILLON' AND departement = '75' AND profession = 'AS'")}
${ranger('posts_bmo', "SELECT count(*) FILTER (WHERE corps LIKE '%France Travail%') || ':' || count(*) FILTER (WHERE corps ~ 'recense|enquête BMO' OR (departement = '56' AND corps LIKE '%74 %%')) FROM public.growth_brouillons WHERE canal = 'FACEBOOK_GROUPE' AND statut = 'BROUILLON'")}
${ranger('bmo_contexte', "SELECT string_agg(cible_id || '=' || coalesce(contexte->'bmo_as'->>'difficulte_pct', 'null') || '/' || coalesce(contexte->'bmo_as'->>'partiel', 'null') || '/' || coalesce(contexte->>'tension_bmo', 'null'), ' | ' ORDER BY cible_id) FROM public.growth_brouillons WHERE cible_id IN ('BZ0000001', 'BZ0000005') AND statut = 'BROUILLON' AND agent = 'PROSPECTION_ETABLISSEMENT'")}
${ranger('facebook', "SELECT count(*) || ':' || count(*) FILTER (WHERE corps ~ '(minutes|générés automatiquement|agence|intérim)') FROM public.growth_brouillons WHERE canal = 'FACEBOOK_GROUPE' AND statut = 'BROUILLON'")}
${ranger('envois', "SELECT (SELECT count(*) FROM public.growth_brouillons WHERE statut IN ('ENVOYE', 'VALIDE') AND idempotence_key NOT LIKE 'banc:%') || ':' || (SELECT count(*) FROM public.sales_activites)")}
${LIRE}`);
    assert.equal(apres.lignes_apres, apres.lignes_avant, 'aucune ligne supprimée');
    assert.equal(apres.config, 'agents_departements_cibles=75,77,78,91,92,93,94,95,22,29,35,56,44;agents_prospection_file_max=150;agents_prospection_quota_jour=40;automatisations_marketing_actives=false');
    assert.equal(apres.expires, [
      'appel:EXPIRE:true:true', 'email:EXPIRE:true:true', 'envoye:ENVOYE:null:false', 'modifie:BROUILLON:null:false',
      'post:EXPIRE:true:true', 'reactivation:BROUILLON:null:false', 'rejete:REJETE:false:false', 'relance:BROUILLON:null:false', 'valide:VALIDE:null:false',
    ].join(','), 'seuls les brouillons jamais validés ni retouchés des trois agents (étape 1) expirent');

    const prospection = JSON.parse(apres.prospection);
    // Quota du jour intact (40) : les expirations du lot ne le consomment pas ; la file a de la place.
    assert.equal(prospection.places_du_jour, 40);
    assert.equal(prospection.premiers_contacts, 6);
    assert.equal(prospection.cibles_reproposees, 1);
    assert.equal(prospection.exclus_stop, 1, 'le STOP par adresse est compté');
    assert.equal(prospection.relances, 0);
    assert.deepEqual(prospection.departements, ['22', '29', '35', '44', '56', '75', '77', '78', '91', '92', '93', '94', '95']);
    // Zones, adresses ouvertes, opposés, contactés, clients, CRM, STOP, hors zone, hors type : exclus.
    assert.deepEqual(apres.cibles.split(',').sort(), [
      'BZ0000001:75:0', 'BZ0000002:77:0', 'BZ0000003:44:0', 'BZ0000004:29:0', 'BZ0000005:56:0', 'BZ0000015:75:1'].sort());
    // Les jamais proposés d'abord : l'établissement déjà proposé est le dernier inséré.
    assert.equal(apres.ordre.split(',').at(-1), 'BZ0000015');
    assert.equal(apres.email_ehpad, EMAIL_EHPAD);
    assert.equal(apres.sujet_ehpad, 'Vos remplacements de soignants');
    assert.match(apres.lien_ehpad, /utm_campaign=agent-prospection/);
    assert.equal(apres.email_ecole, EMAIL_ECOLE);
    assert.doesNotMatch(apres.email_ecole, /Institut Banc/, 'aucun nom d\'établissement dans le corps');
    assert.equal(apres.sujet_ecole, 'Missions pour vos jeunes diplômés');
    // Idempotence.
    const second = JSON.parse(apres.second);
    assert.equal(second.brouillons_crees, 0);
    assert.equal(second.places_du_jour, 34);
    // Liste d'appels : quota de la semaine intact (la fiche expirée par le lot ne compte pas), script attendu.
    const appels = JSON.parse(apres.appels);
    assert.equal(appels.places_de_la_semaine, 30);
    // Un établissement joignable par email attend l'agent email : les fiches vont aux adresses fermées (MSSanté, Apicrypt).
    assert.equal(apres.cibles_appel, 'BZ0000006,BZ0000007');
    assert.equal(appels.exclus_stop, 1);
    assert.equal(apres.script, SCRIPT_APPEL);
    // Publications : zones lues dans la configuration, une seule phrase de commission, aucune comparaison.
    assert.match(apres.linkedin, /Jolene démarre en Île-de-France, en Bretagne et en Loire-Atlantique\./);
    assert.doesNotMatch(apres.linkedin, /agence|intérim|Morbihan/);
    if (apres.linkedin.includes('combien')) assert.ok(apres.linkedin.includes(COMMISSION));
    assert.equal(apres.facebook, '26:0', 'treize départements, deux professions, aucun délai promis');
    // BMO : la phrase du baromètre, « au moins » et sans part pour le 56, part pour le 75 ; infirmiers jamais chiffrés.
    assert.ok(apres.post_56.includes(BMO_56), apres.post_56);
    assert.ok(apres.post_75.includes(BMO_75), apres.post_75);
    // Treize posts aides-soignants chiffrés (tous les départements de la table), aucun reste de l'ancienne phrase.
    assert.equal(apres.posts_bmo, '13:0');
    assert.equal(apres.bmo_contexte, `BZ0000001=28/false/${BMO_75} | BZ0000005=null/true/${BMO_56}`);
    // Aucun envoi : rien de validé ni d'envoyé par les agents, aucune activité CRM.
    assert.equal(apres.envois, '0:0');

    // 4. Plafond de file : la file pleine borne les places, même avec du quota.
    const plafond = await un(`BEGIN;
${FIXTURES}
${migration}
UPDATE public.growth_config SET valeur = '2' WHERE cle = 'agents_prospection_file_max';
${ranger('res', 'private.fn_growth_agent_prospection()')}
${LIRE}`);
    const resPlafond = JSON.parse(plafond.res);
    assert.equal(resPlafond.places_du_jour, 2);
    assert.equal(resPlafond.premiers_contacts, 2);

    // 5. Relance : une seule, au plus tôt 7 jours après l'envoi constaté de l'étape 1.
    const contact = (n, etape, reponse, stop) => `INSERT INTO public.sales_contacts (id, type, nom, email, finess, departement, type_etab, statut, sequence_active, prochaine_action_le, derniere_action_type, sequence_etape, reponse, ne_plus_contacter)
VALUES ('b2000000-0000-4000-8000-0000000001${n}', 'ETABLISSEMENT', 'Banc relance ${n}', 'relance${n}@banc-relance.test', 'BZ0000R${n}', '75', 'EHPAD', 'CONTACTE', true, now() - interval '1 day', 'EMAIL_ENVOYE', ${etape}, ${q(reponse)}, ${stop});
INSERT INTO public.growth_brouillons (agent, canal, cible_type, cible_id, destinataire_email, sequence_etape, corps, statut, valide_le, envoye_le, idempotence_key)
VALUES ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'BZ0000R${n}', 'relance${n}@banc-relance.test', 1, 'Étape 1', 'ENVOYE', now(), now() - interval '8 days', 'banc:relance:${n}');`;
    const relance = await un(`BEGIN;
${FIXTURES}
${migration}
${contact('01', 1, 'EN_ATTENTE', false)}
${contact('02', 2, 'EN_ATTENTE', false)}
${contact('03', 1, 'POSITIVE', false)}
${contact('04', 1, 'EN_ATTENTE', true)}
${contact('05', 1, 'EN_ATTENTE', false)}
UPDATE public.growth_brouillons SET envoye_le = now() - interval '6 days 23 hours' WHERE idempotence_key = 'banc:relance:05';
${ranger('res', 'private.fn_growth_agent_prospection()')}
${ranger('relances', "SELECT string_agg(right(cible_id, 2) || ':' || sequence_etape, ',' ORDER BY cible_id) FROM public.growth_brouillons WHERE cible_type = 'CONTACT_CRM' AND statut = 'BROUILLON'")}
${ranger('corps', "SELECT corps FROM public.growth_brouillons WHERE cible_type = 'CONTACT_CRM' AND statut = 'BROUILLON'")}
${ranger('sujet', "SELECT sujet FROM public.growth_brouillons WHERE cible_type = 'CONTACT_CRM' AND statut = 'BROUILLON'")}
UPDATE public.growth_brouillons SET envoye_le = now() - interval '8 days' WHERE idempotence_key = 'banc:relance:05';
${ranger('res2', 'private.fn_growth_agent_prospection()')}
${ranger('relances2', "SELECT string_agg(right(cible_id, 2) || ':' || sequence_etape, ',' ORDER BY cible_id) FROM public.growth_brouillons WHERE cible_type = 'CONTACT_CRM' AND statut = 'BROUILLON'")}
${LIRE}`);
    assert.equal(relance.relances, '01:2', 'étape 2 seule ; ni étape 3, ni après réponse, ni après opposition, ni avant 7 jours');
    assert.equal(relance.corps, RELANCE);
    assert.equal(relance.sujet, 'Vos remplacements de soignants (relance)');
    assert.equal(relance.relances2, '01:2,05:2', 'au-delà de 7 jours, la relance est préparée');

    // 5 bis. Constat d'envoi de la relance (étape 2) : la séquence CRM se ferme, plus de tâche ni de relance.
    const ADMIN = 'b2000000-0000-4000-8000-0000000000a1';
    const CONTACT_SEQ = 'b2000000-0000-4000-8000-000000000201';
    const sequence = `
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at)
VALUES ('${ADMIN}', '00000000-0000-0000-0000-000000000000', 'banc-prospection-admin@example.invalid', 'authenticated', 'authenticated', '{"role":"ADMIN_PLATEFORME"}', now());
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${ADMIN}', 'Banc', 'Admin', 'banc-prospection-admin@example.invalid', true, ARRAY[
  'Dashboard', 'Utilisateurs', 'Missions', 'Litiges & contrats', 'Finances', 'Messagerie', 'Conformité & Technique', 'Fondateur']::text[]);
INSERT INTO public.sales_contacts (id, type, nom, email, finess, departement, type_etab, statut, sequence_active, prochaine_action_le, derniere_action_type, sequence_etape, reponse, ne_plus_contacter)
VALUES ('${CONTACT_SEQ}', 'ETABLISSEMENT', 'Banc séquence', 'sequence@banc-relance.test', 'BZ0000S01', '75', 'EHPAD', 'CONTACTE', true, now() - interval '1 day', 'EMAIL_ENVOYE', 1, 'EN_ATTENTE', false);
INSERT INTO public.growth_brouillons (agent, canal, cible_type, cible_id, destinataire_email, sequence_etape, sujet, corps, statut, valide_le, envoye_le, idempotence_key)
VALUES ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'PROSPECT_ETABLISSEMENT', 'BZ0000S01', 'sequence@banc-relance.test', 1, 'Étape 1', 'Étape 1', 'ENVOYE', now() - interval '9 days', now() - interval '8 days', 'banc:sequence:etape1'),
       ('PROSPECTION_ETABLISSEMENT', 'EMAIL', 'CONTACT_CRM', '${CONTACT_SEQ}', 'sequence@banc-relance.test', 2, 'Relance', 'Relance', 'VALIDE', now(), NULL, 'banc:sequence:etape2');
SELECT set_config('request.jwt.claim.sub', '${ADMIN}', true), set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
${ranger('decision', "SELECT public.fn_admin_growth_brouillon_decider((SELECT id FROM public.growth_brouillons WHERE idempotence_key = 'banc:sequence:etape2'), 'MARQUER_ENVOYE')->>'statut'")}
${ranger('contact', `SELECT sequence_etape || ':' || sequence_active || ':' || a_rappeler || ':' || (prochaine_action_le IS NULL) FROM public.sales_contacts WHERE id = '${CONTACT_SEQ}'`)}
${ranger('ouvertes', `SELECT count(*) FROM public.sales_taches WHERE contact_id = '${CONTACT_SEQ}' AND statut IN ('A_FAIRE', 'EN_COURS')`)}
UPDATE public.sales_contacts SET prochaine_action_le = COALESCE(prochaine_action_le, now()) - interval '30 days' WHERE id = '${CONTACT_SEQ}';
${ranger('generees', `SELECT (public.fn_crm_generer_taches()->>'taches_creees') || ':' || (SELECT count(*) FROM public.sales_taches WHERE contact_id = '${CONTACT_SEQ}' AND statut IN ('A_FAIRE', 'EN_COURS'))`)}
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
${ranger('agent', 'private.fn_growth_agent_prospection()')}
${ranger('relances', `SELECT count(*) FROM public.growth_brouillons WHERE cible_type = 'CONTACT_CRM' AND cible_id = '${CONTACT_SEQ}' AND statut = 'BROUILLON'`)}
${LIRE}`;
    // Contre-épreuve sur le décideur d'avant : la séquence reste active et une tâche « Rappeler » reste ouverte.
    const sequenceAvant = await un(`BEGIN;
${FIXTURES}
${sequence}`);
    assert.equal(sequenceAvant.decision, 'ENVOYE');
    assert.equal(sequenceAvant.contact, '2:true:true:false', 'défaut non reproduit : séquence encore active après l\'étape 2');
    assert.equal(sequenceAvant.ouvertes, '1');
    const sequenceApres = await un(`BEGIN;
${FIXTURES}
${migration}
${sequence}`);
    assert.equal(sequenceApres.decision, 'ENVOYE');
    assert.equal(sequenceApres.contact, '2:false:false:true', 'séquence fermée au constat de l\'étape 2');
    assert.equal(sequenceApres.ouvertes, '0', 'tâche « Rappeler » annulée');
    assert.equal(sequenceApres.generees, '0:0', 'aucune nouvelle tâche, même échéance dépassée');
    assert.equal(JSON.parse(sequenceApres.agent).relances, 0);
    assert.equal(sequenceApres.relances, '0', 'aucune nouvelle relance après l\'étape 2');

    // 6. Valeur changée à la main depuis l'écran : laissée telle quelle, le reste posé.
    const manuel = await un(`BEGIN;
${FIXTURES}
UPDATE public.growth_config SET valeur = '75,92' WHERE cle = 'agents_departements_cibles';
${migration}
${ranger('config', "SELECT string_agg(cle || '=' || valeur, ';' ORDER BY cle) FROM public.growth_config WHERE cle IN ('agents_departements_cibles', 'agents_prospection_quota_jour', 'agents_prospection_file_max')")}
${LIRE}`);
    assert.equal(manuel.config, 'agents_departements_cibles=75,92;agents_prospection_file_max=150;agents_prospection_quota_jour=40');

    // 7. Libellé des zones : région entière, départements isolés, département inconnu (phrase omise).
    const zones = await un(`BEGIN;
${FIXTURES}
${migration}
${ranger('tout', "private.fn_growth_zones_libelle(ARRAY['75','77','78','91','92','93','94','95','22','29','35','56','44'])")}
${ranger('pilotes', "private.fn_growth_zones_libelle(ARRAY['75','92','56'])")}
${ranger('un', "private.fn_growth_zones_libelle(ARRAY['44'])")}
${ranger('inconnu', "coalesce(private.fn_growth_zones_libelle(ARRAY['75','13']), 'NULL')")}
${ranger('vide', "coalesce(private.fn_growth_zones_libelle(ARRAY[]::text[]), 'NULL')")}
UPDATE public.growth_config SET valeur = '75,13' WHERE cle = 'agents_departements_cibles';
${ranger('posts', 'private.fn_growth_agent_posts()')}
${ranger('linkedin', "SELECT corps FROM public.growth_brouillons WHERE canal = 'LINKEDIN' AND statut = 'BROUILLON'")}
${LIRE}`);
    assert.deepEqual({ tout: zones.tout, pilotes: zones.pilotes, un: zones.un, inconnu: zones.inconnu, vide: zones.vide }, {
      tout: 'en Île-de-France, en Bretagne et en Loire-Atlantique', pilotes: 'à Paris, dans les Hauts-de-Seine et dans le Morbihan',
      un: 'en Loire-Atlantique', inconnu: 'NULL', vide: 'NULL' });
    assert.match(zones.linkedin, /Jolene démarre\. /, 'département sans libellé connu : aucune zone affirmée');

    // 8. Rejeu : le préflight refuse (les corps ne sont plus ceux d'avant), rien n'est réécrit.
    await refuse(`BEGIN;
${FIXTURES}
${migration}
${migration}`, /PROSPECTION_ZONES_SOURCE_AVANT_DIVERGENTE/);
    console.log('Banc prospection : rotation reproduite, préflight refusé, migration, six premiers contacts attendus, relance unique, séquence fermée après l\'étape 2, zones, aucun envoi.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
