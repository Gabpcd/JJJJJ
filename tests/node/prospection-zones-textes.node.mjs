// Prospection : zones, textes, rotation et relance unique (20261218090000) — contrôle hors réseau.
// Ne remplace ni le banc PostgreSQL (tests/postgres/prospection-zones-textes.pg17.mjs, exécution réelle) ni la suite
// SQL du staging (tests/security/agents-croissance-brouillons.test.sql) ; verrouille ce qu'ils ne voient pas :
//   * les empreintes du préflight sont celles des derniers corps du dépôt (relus égaux en production le 17/12/2026) ;
//   * les anciennes phrases (agence, « Nous démarrons dans votre secteur », délai promis) ont quitté les corps, et
//     aucune n'y revient ; aucun nom d'établissement dans l'email aux écoles ;
//   * la phrase de commission est la réponse de la FAQ publiée sur /recruter-soignants, comparée à la source du site ;
//   * le décideur des brouillons (SECURITY DEFINER) est le corps LIVE à un seul écart près (séquence fermée dès la
//     relance), droits et inventaire rejoués ;
//   * aucun envoi, aucun autre SECURITY DEFINER ni GRANT, aucune suppression hors du décideur ; brouillons expirés,
//     jamais effacés, sauf ceux retouchés à la main, gardés ;
//   * câblage CI du banc et de ce contrôle.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const md5 = body => createHash('md5').update(body, 'utf8').digest('hex');

const MIGRATION = '20261218090000_prospection_zones_et_textes.sql';
const migration = read(`supabase/migrations/${MIGRATION}`);
const sansCommentaires = sql => sql.replace(/--[^\n]*/g, '');
const code = sansCommentaires(migration);
const workflow = read('.github/workflows/validate-pr.yml');

/** Corps (texte entre les délimiteurs dollar, comme pg_proc.prosrc) de la DERNIÈRE définition de `nom` dans `sql`. */
function derniereDefinition(sql, nom) {
  const marqueur = `CREATE OR REPLACE FUNCTION ${nom}(`;
  const debut = sql.lastIndexOf(marqueur);
  if (debut < 0) return null;
  const reste = sql.slice(debut);
  const ouverture = /\bAS\s+(\$[a-zA-Z_0-9]*\$)/.exec(reste);
  assert.ok(ouverture, `${nom} : corps dollar-quoted absent`);
  const corpsDebut = ouverture.index + ouverture[0].length;
  const corpsFin = reste.indexOf(ouverture[1], corpsDebut);
  assert.ok(corpsFin > corpsDebut, `${nom} : fin du corps absente`);
  return { entete: reste.slice(0, ouverture.index), corps: reste.slice(corpsDebut, corpsFin) };
}

/** Dernière définition de `nom` dans les migrations ANTÉRIEURES à celle-ci (état LIVE d'avant). */
function corpsAvant(nom) {
  const fichiers = readdirSync(new URL('../../supabase/migrations/', import.meta.url))
    .filter(f => f.endsWith('.sql') && f < MIGRATION).sort().reverse();
  for (const f of fichiers) {
    const d = derniereDefinition(read(`supabase/migrations/${f}`), nom);
    if (d) return { fichier: f, ...d };
  }
  assert.fail(`${nom} : aucune définition antérieure`);
}

const REDEFINIES = [
  ['private.fn_growth_agent_prospection', 'private.fn_growth_agent_prospection()', 'v'],
  ['private.fn_growth_agent_appels', 'private.fn_growth_agent_appels()', 'v'],
  ['private.fn_growth_script_appel', 'private.fn_growth_script_appel(text)', 'i'],
  ['private.fn_growth_agent_posts', 'private.fn_growth_agent_posts()', 'v'],
];
const DECIDEUR = 'public.fn_admin_growth_brouillon_decider';
const SIGNATURE_DECIDEUR = 'public.fn_admin_growth_brouillon_decider(uuid, text, text, text, text)';
// Seul écart admis avec le corps LIVE : la séquence CRM se ferme dès la relance (étape 2), plus seulement à l'étape 3.
const ECART_DECIDEUR = [
  `      -- L'étape 3 annonce « je ne vous relancerai plus » : le CRM ne doit plus
      -- programmer de relance ni garder de tâche ouverte.
      IF v_b.sequence_etape = 3 THEN`,
  `      -- La séquence s'arrête à la relance unique (étape 2 depuis le 18/12/2026 ;
      -- étape 3 pour une ancienne file) : le CRM ne doit plus programmer de
      -- relance ni garder de tâche ouverte.
      IF v_b.sequence_etape >= 2 THEN`,
];
/** Code hors du corps du décideur (corps LIVE repris tel quel, qui contient sa propre suppression de brouillon). */
const codeHorsDecideur = (() => {
  const d = derniereDefinition(migration, DECIDEUR);
  return sansCommentaires(migration.replace(d.corps, ''));
})();
const NEUVES = [
  ['private.fn_growth_motif_texte_remplace', 'private.fn_growth_motif_texte_remplace()'],
  ['private.fn_growth_phrase_commission', 'private.fn_growth_phrase_commission()'],
  ['private.fn_growth_zones_libelle', 'private.fn_growth_zones_libelle(text[])'],
  ['private.fn_growth_bmo_publie', 'private.fn_growth_bmo_publie(text, text)'],
  ['private.fn_growth_bmo_phrase', 'private.fn_growth_bmo_phrase(text, text)'],
];

test('une seule migration de ce lot, horodatée après le 17/12/2026', () => {
  const lot = readdirSync(new URL('../../supabase/migrations/', import.meta.url)).filter(f => /prospection_zones/.test(f));
  assert.deepEqual(lot, [MIGRATION]);
  assert.ok(MIGRATION.slice(0, 14) > '20261217235959');
  assert.doesNotMatch(code, /^\s*(BEGIN|COMMIT)\s*;/im, 'pas de transaction interne');
  assert.doesNotMatch(code, /\$\$/, 'délimiteurs nommés seulement');
});

test('préflight : empreintes = derniers corps du dépôt, attributs et volatilité attendus', () => {
  for (const [nom, signature, volatilite] of REDEFINIES) {
    const avant = corpsAvant(nom);
    const ligne = new RegExp(`\\('${signature.replace(/[()[\]]/g, '\\$&')}', '([0-9a-f]{32})', '([a-z])'\\)`).exec(migration);
    assert.ok(ligne, `${signature} absente du préflight`);
    assert.equal(ligne[1], md5(avant.corps), `${signature} : empreinte ≠ corps de ${avant.fichier}`);
    assert.equal(ligne[2], volatilite);
    assert.doesNotMatch(avant.entete, /SECURITY DEFINER/i);
  }
  for (const [, signature] of NEUVES) {
    assert.ok(migration.includes(`to_regprocedure('${signature.replace(', ', ',')}') IS NOT NULL`), `${signature} : absence non vérifiée`);
  }
});

test('nouveaux corps : anciennes phrases retirées, aucune promesse ni comparaison', () => {
  const INTERDIT = /(agence|intérim|interim|Nous démarrons dans votre secteur|en 2 minutes|en quelques minutes|marge d)/i;
  const ANCIENNES = ['sans passer par une agence', 'Nous démarrons dans votre secteur', 'Pas de marge d', 'en 2 minutes'];
  const avantTous = REDEFINIES.map(([nom]) => corpsAvant(nom).corps).join('\n');
  for (const phrase of ANCIENNES) assert.ok(avantTous.includes(phrase), `constat : « ${phrase} » absente des corps d'avant`);
  for (const [nom] of [...REDEFINIES, ...NEUVES]) {
    const d = derniereDefinition(migration, nom);
    assert.ok(d, `${nom} : définition absente`);
    assert.equal(migration.indexOf(`CREATE OR REPLACE FUNCTION ${nom}(`), migration.lastIndexOf(`CREATE OR REPLACE FUNCTION ${nom}(`), `${nom} : définie deux fois`);
    assert.doesNotMatch(d.entete, /SECURITY DEFINER/i, `${nom} : SECURITY INVOKER attendu`);
    assert.match(d.entete, /SET search_path TO ''/, `${nom} : search_path vide attendu`);
    assert.doesNotMatch(sansCommentaires(d.corps), INTERDIT, `${nom} : phrase interdite`);
    assert.doesNotMatch(d.corps, /net\.http|cron\.|send-email|resend/i, `${nom} : aucun envoi`);
  }
});

test('phrase de commission : réponse de la FAQ de /recruter-soignants, mot pour mot', () => {
  const corps = derniereDefinition(migration, 'private.fn_growth_phrase_commission').corps;
  const phrase = /'((?:[^']|'')+)'/.exec(corps)[1].replaceAll("''", "'");
  // Source du site : réponse à « Combien coûte le service ? » (FAQ_RECRUTER_SOIGNANTS).
  // Depuis #1267, la réponse cite PHRASE_COMMISSION (src/lib/seo-contenu/tarifs.ts), source unique des pages publiques :
  // la constante est résolue ici, le texte publié reste comparé mot pour mot.
  const commission = /export const PHRASE_COMMISSION = "([^"]+)";/.exec(read('src/lib/seo-contenu/tarifs.ts'))?.[1];
  const source = read('src/lib/seo-contenu/recruter-soignants.ts');
  const faq = /\{ q: "Combien coûte le service \?", r: "([^"]+)" \}/.exec(source)?.[1]
    ?? /\{ q: "Combien coûte le service \?", r: `\$\{PHRASE_COMMISSION\}([^`$]*)` \}/.exec(source)?.[1]?.replace(/^/, commission ?? '\u0000');
  assert.ok(faq && !faq.includes('\u0000'), 'réponse de la FAQ introuvable dans src/lib/seo-contenu/recruter-soignants.ts');
  assert.equal(phrase, faq, 'phrase de commission ≠ réponse publiée par la FAQ');
  assert.equal(phrase, '15 % HT de commission sur le montant de la mission, soit 18 % TTC avec la TVA de 20 %, sans abonnement ni frais d\'entrée. Vous ne payez que lorsque vous recrutez.');
  // Une seule source : le script d'appel, l'email et la publication « combien ça coûte » l'appellent, sans la recopier.
  for (const nom of ['private.fn_growth_script_appel', 'private.fn_growth_agent_prospection', 'private.fn_growth_agent_posts']) {
    const c = derniereDefinition(migration, nom).corps;
    assert.match(c, /private\.fn_growth_phrase_commission\(\)/, `${nom} : phrase non appelée`);
    assert.doesNotMatch(sansCommentaires(c), /15 % HT|18 % TTC/, `${nom} : commission recopiée`);
  }
});

test('chiffres BMO : valeurs du baromètre pour les treize départements, aucune autre source dans les textes', () => {
  const bmo = JSON.parse(read('src/lib/seo-bmo-2026.json'));
  const corps = derniereDefinition(migration, 'private.fn_growth_bmo_publie').corps;
  const lignes = [...corps.matchAll(/\('(\d{2,3})', (\d+), (true|false), (NULL|[\d.]+)\)/g)]
    .map(([, dep, projets, partiel, part]) => [dep, Number(projets), partiel === 'true', part === 'NULL' ? null : Number(part)]);
  const ZONES = ['75', '77', '78', '91', '92', '93', '94', '95', '22', '29', '35', '56', '44'];
  assert.deepEqual(lignes.map(l => l[0]), ZONES, 'une ligne par département ciblé, rien d\'autre');
  for (const [dep, projets, partiel, part] of lignes) {
    const [p, pct, partielSite] = bmo[dep].AS;
    assert.deepEqual([projets, partiel, part], [p, partielSite === 1, pct], `${dep} : écart avec src/lib/seo-bmo-2026.json`);
  }
  assert.match(corps, /WHERE p_profession = 'AS'/, 'aides-soignants seulement');
  // Les textes ne lisent plus acquisition_territoires (qui ne sert qu'au score de la sélection).
  for (const nom of ['private.fn_growth_agent_prospection', 'private.fn_growth_agent_posts']) {
    const c = sansCommentaires(derniereDefinition(migration, nom).corps);
    assert.doesNotMatch(c, /acquisition_territoires|r\.bmo\b|recense/, `${nom} : chiffre BMO hors du baromètre`);
  }
  const phrase = derniereDefinition(migration, 'private.fn_growth_bmo_phrase').corps;
  assert.ok(phrase.includes("'Dans le département %s, les employeurs déclarent %s%s projets de recrutement d’aides-soignants en %s%s (%s).'"));
  assert.ok(read('src/lib/seo-routes.ts').includes('return `Dans le département ${departement}, les employeurs déclarent ${nb} de recrutement ${LIBELLE_BMO[professionValeur]} en 2026${difficiles} (${SOURCE_BMO}).`;'));
});

test('emails : un seul appel à l\'action, mention d\'opposition en dernier, lien hors du corps', () => {
  const p = sansCommentaires(derniereDefinition(migration, 'private.fn_growth_agent_prospection').corps);
  assert.equal((p.match(/répondez simplement à ce message : je publie la mission avec vous/g) ?? []).length, 2, 'premier contact et relance');
  assert.equal((p.match(/Il suffit de répondre à ce message/g) ?? []).length, 1, 'école');
  // École : aucun nom d'établissement dans le corps ; relance : « dont je vous ai parlé. », sans canal.
  assert.ok(p.includes("aux jeunes diplômés de votre établissement. Accepteriez-vous"));
  assert.doesNotMatch(p, /format\('Jolene démarre|jeunes diplômés de %s/);
  assert.ok(p.includes('la plateforme de remplacements soignants dont je vous ai parlé. Si une absence se profile'));
  assert.doesNotMatch(p, /parlé par email/);
  assert.doesNotMatch(p, /v_lien\s*\|\|\s*E'\\n/, 'le lien reste dans la colonne lien');
  // Relance unique : étape 1 constatée envoyée depuis au moins 7 jours, jamais d'étape 3.
  assert.match(p, /sc\.sequence_etape = 1/);
  assert.match(p, /interval '7 days'/);
  assert.doesNotMatch(p, /v_etape\s*:=\s*3|sequence_etape\s*=\s*2\b[^\n]*relance/);
  const corps = [...p.matchAll(/v_corps := concat_ws\(E'\\n\\n',([\s\S]*?)\);/g)].map(m => m[1]);
  assert.equal(corps.length, 3, 'établissement, école, relance');
  for (const c of corps) assert.match(c, /,\s*v_mention_cible\s*$/, 'mention d\'opposition en dernier');
});

test('données : zones, quota et file posés sans écraser un réglage manuel ; brouillons expirés, jamais supprimés', () => {
  assert.match(migration, /\('agents_departements_cibles', '75,92,56', '75,77,78,91,92,93,94,95,22,29,35,56,44'\)/);
  assert.match(migration, /\('agents_prospection_quota_jour', '20', '40'\)/);
  assert.match(migration, /\('agents_prospection_file_max', '60', '150'\)/);
  assert.match(code, /PROSPECTION_ZONES_CONFIG_LAISSEE/);
  assert.doesNotMatch(code, /automatisations_marketing_actives'\s*,\s*'true'|SET valeur = 'true'/);
  assert.doesNotMatch(codeHorsDecideur, /\bDELETE\b|\bTRUNCATE\b|\bDROP\b/i);
  // (Hors l'inventaire du décideur, réaligné par INSERT … ON CONFLICT DO UPDATE.)
  const updates = [...codeHorsDecideur.matchAll(/\bUPDATE\s+((?:public|private)\.[a-z_]+)/gi)].map(m => m[1]);
  assert.deepEqual([...new Set(updates)].sort(), ['public.growth_brouillons', 'public.growth_config']);
  assert.match(code, /SET statut = 'EXPIRE'/);
  assert.match(code, /idempotence_key = b\.idempotence_key \|\| ':expire:' \|\| b\.id/);
  // Brouillon retouché à la main (MODIFIER : maj_le > cree_le) : gardé, à l'expiration comme à la post-condition.
  assert.equal((code.match(/AND b\.maj_le <= b\.cree_le/g) ?? []).length, 2);
  // Seul GRANT : les droits d'origine du décideur, rejoués.
  assert.deepEqual([...code.matchAll(/\bGRANT\b[^;]*;/g)].map(m => m[0]),
    [`GRANT EXECUTE ON FUNCTION ${SIGNATURE_DECIDEUR} TO authenticated, service_role;`]);
  assert.doesNotMatch(code, /net\.http_|cron\.schedule/);
  for (const [, signature] of [...REDEFINIES, ...NEUVES]) {
    assert.ok(code.includes(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, authenticated;`), `${signature} : REVOKE absent`);
  }
});

test('décideur : corps LIVE à un écart près, attributs, droits et inventaire rejoués', () => {
  const avant = corpsAvant(DECIDEUR);
  assert.equal(avant.fichier, '20261124123500_prospection_zero_visible_liste_appels.sql');
  assert.equal(md5(avant.corps), 'db09549ce03961bae2e18a89dad6a12b', 'corps du dépôt ≠ corps LIVE relu le 17/12/2026');
  assert.ok(code.includes("pg_catalog.md5(p.prosrc) <> 'db09549ce03961bae2e18a89dad6a12b'"), 'préflight du décideur absent');
  assert.match(code, /PROSPECTION_ZONES_ACL_DIVERGENTE/);
  const d = derniereDefinition(migration, DECIDEUR);
  assert.equal(migration.indexOf(`CREATE OR REPLACE FUNCTION ${DECIDEUR}(`), migration.lastIndexOf(`CREATE OR REPLACE FUNCTION ${DECIDEUR}(`));
  assert.equal(d.entete, avant.entete, 'en-tête modifié (SECURITY DEFINER, search_path, signature)');
  assert.match(d.entete, /SECURITY DEFINER\s+SET search_path TO ''/);
  assert.equal(avant.corps.split(ECART_DECIDEUR[0]).length, 2, 'écart introuvable dans le corps LIVE');
  assert.equal(d.corps, avant.corps.replace(ECART_DECIDEUR[0], ECART_DECIDEUR[1]), 'autre différence que la fermeture dès l\'étape 2');
  assert.ok(code.includes(`REVOKE ALL ON FUNCTION ${SIGNATURE_DECIDEUR} FROM PUBLIC, anon;`));
  assert.match(code, /INSERT INTO private\.security_definer_inventory \(signature, categorie, definition_md5, justification, recense_le\)\s+SELECT 'fn_admin_growth_brouillon_decider\(uuid,text,text,text,text\)', 'ADMIN_EST_ADMIN_VALIDE', pg_catalog\.md5\(p\.prosrc\)/);
  assert.match(code, /i\.definition_md5 = pg_catalog\.md5\(f\.prosrc\)/, 'post-condition d\'inventaire absente');
});

test('câblage CI : banc PostgreSQL 17 dédié et ce contrôle', () => {
  assert.match(workflow, /PGDATABASE=prospection_zones_banc node --test tests\/postgres\/prospection-zones-textes\.pg17\.mjs/);
  assert.match(workflow, /node --test tests\/node\/prospection-zones-textes\.node\.mjs/);
  const banc = read('tests/postgres/prospection-zones-textes.pg17.mjs');
  assert.match(banc, /BASE_CI = 'prospection_zones_banc'/);
  // Dump épinglé d'avant la migration (le dump re-baseliné porte le corps redéfini du décideur), récupéré par la CI
  // dans le même job, avant l'étape du banc.
  assert.ok(banc.includes('racineAvant(DUMP_AVANT_PROSPECTION_ZONES'), 'dump épinglé d\'avant chargé par le banc');
  const epingle = /DUMP_AVANT_PROSPECTION_ZONES = Object\.freeze\(\{\s+commit: '([0-9a-f]{40})'/.exec(read('tests/postgres/schema-avant-migration.mjs'))?.[1];
  const recuperation = epingle ? workflow.indexOf(`git fetch --no-tags --depth=1 origin ${epingle}`) : -1;
  const etape = workflow.indexOf('PGDATABASE=prospection_zones_banc node --test');
  assert.ok(recuperation >= 0 && recuperation < etape, 'dump épinglé récupéré par la CI avant le banc');
  assert.doesNotMatch(workflow.slice(recuperation, etape), /\n {2}[a-z0-9-]+:\n {4}name:/, 'récupération et banc dans le même job');
  // Données fictives seulement dans le banc : FINESS « BZ », domaines réservés.
  for (const [, adresse] of banc.matchAll(/'([a-z0-9._-]+@[a-z0-9.-]+)'/g)) {
    assert.match(adresse, /\.(test|invalid)$|\.mssante\.fr$|\.apicrypt\.org$/, `${adresse} : domaine non réservé`);
  }
});
