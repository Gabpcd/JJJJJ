// Prospection : zones, textes, rotation et relance unique (20261218090000) — contrôle hors réseau.
// Ne remplace ni le banc PostgreSQL (tests/postgres/prospection-zones-textes.pg17.mjs, exécution réelle) ni la suite
// SQL du staging (tests/security/agents-croissance-brouillons.test.sql) ; verrouille ce qu'ils ne voient pas :
//   * les empreintes du préflight sont celles des derniers corps du dépôt (relus égaux en production le 17/12/2026) ;
//   * les anciennes phrases (agence, « Nous démarrons dans votre secteur », délai promis, montant de la mission) ont
//     quitté les corps, et aucune n'y revient ;
//   * la phrase de commission reprend mot pour mot les deux réponses publiées sur le site, et le contrat de service
//     comme les CGV calculent la commission sur la même base ;
//   * aucun envoi, aucun SECURITY DEFINER, aucun GRANT, aucune suppression ; brouillons expirés, jamais effacés ;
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
  const INTERDIT = /(agence|intérim|interim|Nous démarrons dans votre secteur|en 2 minutes|en quelques minutes|montant de la mission|marge d)/i;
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

test('phrase de commission : fragments publiés sur /recruter-soignants, sans détailler l\'assiette', () => {
  const corps = derniereDefinition(migration, 'private.fn_growth_phrase_commission').corps;
  const phrase = /'((?:[^']|'')+)'/.exec(corps)[1].replaceAll("''", "'");
  assert.equal(phrase, 'Une commission de 15 % HT, soit 18 % TTC avec la TVA de 20 %, sans abonnement ni frais d\'entrée. Vous ne payez que lorsque vous recrutez.');
  // Deux fragments publiés mot pour mot (docs/COMMISSION_ASSIETTE_ECART.md : l'assiette n'est pas détaillée ici).
  assert.ok(read('src/pages/RecruterSoignants.tsx').includes('Une commission de 15 % HT, soit 18 % TTC avec la TVA de 20 %, '));
  assert.ok(read('src/lib/seo-contenu/recruter-soignants.ts').includes("sans abonnement ni frais d'entrée. Vous ne payez que lorsque vous recrutez."));
  assert.doesNotMatch(phrase, /base|montant|honoraires|rémunération|majoration/i, 'assiette non détaillée');
  // Une seule source : le script d'appel, l'email et la publication « combien ça coûte » l'appellent.
  for (const nom of ['private.fn_growth_script_appel', 'private.fn_growth_agent_prospection', 'private.fn_growth_agent_posts']) {
    assert.match(derniereDefinition(migration, nom).corps, /private\.fn_growth_phrase_commission\(\)/, `${nom} : phrase recopiée`);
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
  assert.doesNotMatch(code, /\bDELETE\b|\bTRUNCATE\b|\bDROP\b/i);
  const updates = [...code.matchAll(/\bUPDATE\s+([a-z_.]+)/gi)].map(m => m[1]);
  assert.deepEqual([...new Set(updates)].sort(), ['public.growth_brouillons', 'public.growth_config']);
  assert.match(code, /SET statut = 'EXPIRE'/);
  assert.match(code, /idempotence_key = b\.idempotence_key \|\| ':expire:' \|\| b\.id/);
  assert.doesNotMatch(code, /\bGRANT\b/);
  assert.doesNotMatch(code, /net\.http_|cron\.schedule/);
  for (const [, signature] of [...REDEFINIES, ...NEUVES]) {
    assert.ok(code.includes(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, authenticated;`), `${signature} : REVOKE absent`);
  }
});

test('câblage CI : banc PostgreSQL 17 dédié et ce contrôle', () => {
  assert.match(workflow, /PGDATABASE=prospection_zones_banc node --test tests\/postgres\/prospection-zones-textes\.pg17\.mjs/);
  assert.match(workflow, /node --test tests\/node\/prospection-zones-textes\.node\.mjs/);
  const banc = read('tests/postgres/prospection-zones-textes.pg17.mjs');
  assert.match(banc, /BASE_CI = 'prospection_zones_banc'/);
  // Données fictives seulement dans le banc : FINESS « BZ », domaines réservés.
  for (const [, adresse] of banc.matchAll(/'([a-z0-9._-]+@[a-z0-9.-]+)'/g)) {
    assert.match(adresse, /\.(test|invalid)$|\.mssante\.fr$|\.apicrypt\.org$/, `${adresse} : domaine non réservé`);
  }
});
