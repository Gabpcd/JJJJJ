// Prospection : premier contact « EHPAD » réservé à la catégorie FINESS des EHPAD, départage sans le nom
// (20261224090000) — contrôle hors réseau.
// Ne remplace ni le banc PostgreSQL (tests/postgres/prospection-ciblage-ehpad.pg17.mjs, exécution réelle) ni la suite
// SQL du staging (tests/security/agents-croissance-brouillons.test.sql, § 14) ; verrouille ce qu'ils ne voient pas :
//   * l'empreinte du préflight est celle du dernier corps du dépôt (20261218090000), celle d'après est le corps posé ;
//   * le nouveau corps est l'ancien à quatre écarts déclarés près : textes, commission, mention, relance et droits
//     inchangés par construction ;
//   * la règle de catégorie est la même au décompte et à la sélection, et reconnaît le libellé de la catégorie 500
//     tel que scripts/seo/extraire-finess.mjs le contrôle ;
//   * aucune donnée touchée, aucun GRANT, aucun envoi ; retour arrière = corps d'avant ;
//   * câblage CI, données fictives du banc, détecteur de secrets.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const md5 = body => createHash('md5').update(body, 'utf8').digest('hex');

const MIGRATION = '20261224090000_prospection_ciblage_ehpad.sql';
const RETOUR = 'db/prospection-ciblage-ehpad/avant/fn_growth_agent_prospection.sql';
const BANC = 'tests/postgres/prospection-ciblage-ehpad.pg17.mjs';
const NOM = 'private.fn_growth_agent_prospection';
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
  return { entete: reste.slice(0, ouverture.index), corps: reste.slice(corpsDebut, corpsFin), fin: debut + corpsFin + ouverture[1].length };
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

const avant = corpsAvant(NOM);
const apres = derniereDefinition(migration, NOM);

// Règle de catégorie : libellé normalisé (accents, casse, espaces), ancré, apostrophe droite ou typographique.
const REGLE = `lower(regexp_replace(translate(btrim(pe.categorie_lib),
          'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇàâäéèêëîïôöùûüç', 'AAAEEEEIIOOUUUCaaaeeeeiioouuuc'), '\\s+', ' ', 'g'))
        ~ '^etablissement d.hebergement pour personnes agees dependantes$'`;
const indente = (texte, n) => texte.replaceAll('\n', `\n${' '.repeat(n)}`);

/** Seuls écarts admis avec le corps LIVE (20261218090000). */
const ECARTS = [
  ['  v_sans_mention integer := 0;\nBEGIN',
    '  v_sans_mention integer := 0;\n  v_exclus_categorie integer := 0;\nBEGIN'],
  ['  v_place := greatest(0, least(v_quota - v_deja, v_file_max - v_file));\n\n',
    `  v_place := greatest(0, least(v_quota - v_deja, v_file_max - v_file));

  -- Le texte « EHPAD » ne vise que la catégorie FINESS des EHPAD (20261224090000) :
  -- une structure classée EHPAD d'une autre catégorie, ou sans catégorie connue,
  -- n'a pas de texte validé. Aucun brouillon ; comptée ici, avant la sélection.
  SELECT count(*) INTO v_exclus_categorie
  FROM private.fn_growth_prospects_cibles() p
  JOIN public.prospects_etablissements pe ON pe.finess = p.finess
  WHERE p.email_utilisable AND p.disponible
    AND p.type_jolene = 'EHPAD'
    AND NOT COALESCE(${REGLE}, false);

`],
  ['  -- tension BMO ne doit pas concentrer toute la file sur un seul marché.\n  FOR r IN',
    '  -- tension BMO ne doit pas concentrer toute la file sur un seul marché.\n  -- À score égal, l\'ordre suit l\'empreinte du FINESS, jamais le nom (20261224090000).\n  FOR r IN'],
  ['+ s.pts_tension DESC, s.nom, s.finess', '+ s.pts_tension DESC, md5(s.finess), s.finess'],
  [`      FROM private.fn_growth_prospects_cibles() p
      WHERE p.email_utilisable AND p.disponible
`, `      FROM private.fn_growth_prospects_cibles() p
      JOIN public.prospects_etablissements pe ON pe.finess = p.finess
      WHERE p.email_utilisable AND p.disponible
        -- Texte « EHPAD » : catégorie FINESS des EHPAD seulement (même règle que le décompte ci-dessus).
        AND (p.type_jolene <> 'EHPAD'
             OR COALESCE(${indente(REGLE, 8)}, false))
`],
  ['q.score_total DESC, q.nom, q.finess', 'q.score_total DESC, md5(q.finess), q.finess'],
  ["    'exclus_sans_mention', v_sans_mention,\n",
    `    'exclus_sans_mention', v_sans_mention,
    -- Structures classées EHPAD hors de la catégorie FINESS des EHPAD (ou sans catégorie) :
    -- aucun texte validé pour elles, aucun brouillon (20261224090000).
    'exclus_categorie_sans_texte', v_exclus_categorie,
`],
];

test('une seule migration de ce lot, horodatée après la dernière de main, sans transaction ni $$', () => {
  const noms = readdirSync(new URL('../../supabase/migrations/', import.meta.url)).filter(f => f.endsWith('.sql'));
  // Par la version, pas par un mot du nom : une autre migration de prospection ne doit pas faire rougir ce test.
  assert.deepEqual(noms.filter(f => f.startsWith(MIGRATION.slice(0, 14))), [MIGRATION]);
  assert.ok(MIGRATION.slice(0, 14) > '20261223090000');
  assert.doesNotMatch(code, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im, 'pas de transaction interne');
  assert.doesNotMatch(migration, /\$\$/, 'délimiteurs nommés seulement');
  assert.doesNotMatch(migration, /\r/);
});

test('préflight : empreinte d\'avant = dernier corps du dépôt, empreinte d\'après = corps posé, avant toute écriture', () => {
  assert.equal(avant.fichier, '20261218090000_prospection_zones_et_textes.sql');
  const empreinteAvant = md5(avant.corps);
  const empreinteApres = md5(apres.corps);
  assert.equal(empreinteAvant, '6e0c5155fec9f01cbef081ccf77e729a');
  assert.ok(code.includes(`pg_catalog.md5(p.prosrc) NOT IN ('${empreinteAvant}', '${empreinteApres}')`), 'préflight : corps d\'avant ou corps de cette migration (rejeu)');
  assert.ok(code.includes(`pg_catalog.md5(p.prosrc) <> '${empreinteApres}'`), 'post-condition sur le corps posé');
  const finPreflight = code.indexOf('$prospection_ciblage_avant$;');
  assert.ok(finPreflight > 0 && finPreflight < code.indexOf('CREATE OR REPLACE FUNCTION'), 'le préflight précède la redéfinition');
  const preflight = code.slice(0, finPreflight);
  assert.match(preflight, /p\.prosecdef IS DISTINCT FROM false/);
  assert.match(preflight, /p\.provolatile::text <> 'v'/);
  assert.match(preflight, /p\.proconfig IS DISTINCT FROM ARRAY\['search_path=""'\]::text\[\]/);
  assert.match(preflight, /PROSPECTION_CIBLAGE_SOURCE_AVANT_DIVERGENTE[^;]*CLAUDE\.md, garde-fous 9\.0 n°2/);
  assert.match(preflight, /PROSPECTION_CIBLAGE_ACL_DIVERGENTE/);
  assert.match(preflight, /a\.attname = 'categorie_lib'/);
});

test('nouveau corps = corps LIVE aux seuls écarts déclarés (textes, commission, mention, relance inchangés)', () => {
  let attendu = avant.corps;
  for (const [ancien, nouveau] of ECARTS) {
    assert.equal(attendu.split(ancien).length, 2, `écart introuvable ou répété dans le corps LIVE : ${ancien.slice(0, 60)}`);
    attendu = attendu.replace(ancien, () => nouveau);   // fonction : « $' » du motif SQL n'est pas un motif de remplacement
  }
  assert.equal(apres.corps, attendu, 'autre différence que les écarts déclarés');
  assert.equal(apres.entete.replace(/^[\s\S]*?CREATE/, 'CREATE'), avant.entete.replace(/^[\s\S]*?CREATE/, 'CREATE'), 'en-tête modifié');
  assert.doesNotMatch(apres.entete, /SECURITY DEFINER/i);
  assert.match(apres.entete, /SET search_path TO ''/);
  assert.equal(migration.indexOf(`CREATE OR REPLACE FUNCTION ${NOM}(`), migration.lastIndexOf(`CREATE OR REPLACE FUNCTION ${NOM}(`));
  // Une seule fonction redéfinie.
  assert.deepEqual([...code.matchAll(/CREATE OR REPLACE FUNCTION ([a-z_.]+)\(/g)].map(m => m[1]), [NOM]);
  // Départage : plus aucun nom dans les ORDER BY de la sélection.
  const c = sansCommentaires(apres.corps);
  for (const ordre of c.match(/ORDER BY[^\n]*/g)) assert.doesNotMatch(ordre, /\.nom\b/, ordre);
  // Même règle au décompte et à la sélection, libellé ancré.
  assert.equal(c.split("'^etablissement d.hebergement pour personnes agees dependantes$'").length, 3);
  // Le texte EHPAD et la phrase de commission restent appelés, jamais recopiés.
  assert.ok(apres.corps.includes("WHEN 'EHPAD' THEN 'Pour un EHPAD, cela permet de couvrir un arrêt, un week-end ou des congés avec des aides-soignants et des infirmiers.'"));
  assert.match(c, /private\.fn_growth_phrase_commission\(\)/);
});

test('la règle reconnaît le libellé de la catégorie 500 contrôlé par extraire-finess, et lui seul', () => {
  const source = read('scripts/seo/extraire-finess.mjs');
  const controle = /cle: 'ehpad', codes: \{ 500: \/([^/]+)\/i \}/.exec(source)?.[1];
  assert.equal(controle, 'hébergement pour personnes âgées dépendantes', 'contrôle du libellé de la catégorie 500 introuvable');
  // Reproduction JavaScript de l'expression SQL (translate, lower ASCII, espaces, motif ancré).
  const de = 'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇàâäéèêëîïôöùûüç';
  const vers = 'AAAEEEEIIOOUUUCaaaeeeeiioouuuc';
  assert.equal([...de].length, [...vers].length);
  const normalise = v => [...v.trim()].map(ch => (de.includes(ch) ? vers[[...de].indexOf(ch)] : ch)).join('')
    .replace(/\s+/g, ' ').replace(/[A-Z]/g, ch => ch.toLowerCase());
  const estEhpad = v => v !== null && /^etablissement d.hebergement pour personnes agees dependantes$/.test(normalise(v));
  const libelle = 'Etablissement d\'hébergement pour personnes âgées dépendantes';
  assert.match(libelle, new RegExp(controle, 'i'));
  assert.ok(estEhpad(libelle));
  assert.ok(estEhpad('ETABLISSEMENT D’HEBERGEMENT POUR PERSONNES  AGEES DEPENDANTES '));
  for (const autre of ['Centre de Jour pour Personnes Agées', 'Résidences autonomie', 'Etablissement d\'hébergement pour personnes âgées',
    'Etablissement de Soins Longue Durée', 'Etablissement Expérimental pour Personnes Agées', '', null]) {
    assert.equal(estEhpad(autre), false, String(autre));
  }
});

test('aucune donnée touchée, aucun droit ouvert, aucun envoi ; retour arrière = corps d\'avant', () => {
  const horsCorps = sansCommentaires(migration.slice(0, migration.indexOf(`CREATE OR REPLACE FUNCTION ${NOM}(`)) + migration.slice(apres.fin));
  assert.doesNotMatch(horsCorps, /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER)\b/i, 'aucune écriture de données ni de structure');
  assert.doesNotMatch(code, /\bGRANT\b/);
  assert.ok(code.includes(`REVOKE ALL ON FUNCTION ${NOM}() FROM PUBLIC, anon, authenticated;`));
  assert.doesNotMatch(code, /net\.http_|cron\.schedule|send-email|resend|security_definer_inventory/i);
  const retour = read(RETOUR);
  const d = derniereDefinition(retour, NOM);
  assert.equal(d.corps, avant.corps, 'retour arrière : corps de 20261218090000');
  assert.equal(md5(d.corps), '6e0c5155fec9f01cbef081ccf77e729a');
  assert.ok(retour.includes(`REVOKE ALL ON FUNCTION ${NOM}() FROM PUBLIC, anon, authenticated;`));
  // Hors du corps rétabli (qui insère ses brouillons), aucune écriture ni aucun droit ouvert.
  const horsCorpsRetour = sansCommentaires(retour.slice(0, retour.indexOf(`CREATE OR REPLACE FUNCTION ${NOM}(`)) + retour.slice(d.fin));
  assert.doesNotMatch(horsCorpsRetour, /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|GRANT)\b/);
});

test('câblage CI, données fictives du banc, aucun faux positif du détecteur de secrets', () => {
  assert.match(workflow, /node --test tests\/node\/prospection-ciblage-ehpad\.node\.mjs/);
  assert.match(workflow, /PGDATABASE=prospection_ciblage_banc node --test tests\/postgres\/prospection-ciblage-ehpad\.pg17\.mjs/);
  // Étape du banc après celle de la migration précédente (ordre des migrations).
  assert.ok(workflow.indexOf('prospection-ciblage-ehpad.pg17.mjs') > workflow.indexOf('purge-empreintes-contact.pg17.mjs'));
  const banc = read(BANC);
  assert.match(banc, /BASE_CI = 'prospection_ciblage_banc'/);
  for (const [, adresse] of banc.matchAll(/'([a-z0-9._-]+@[a-z0-9.-]+)'/g)) assert.match(adresse, /\.test$/, adresse);
  for (const [, finess] of banc.matchAll(/\['([A-Z0-9]{9})'/g)) assert.match(finess, /^CB\d{7}$/, finess);
  // Détecteur de secrets : jamais un mot sensible suivi, sur la même ligne, de 32 hexadécimaux ou plus.
  const SENSIBLE = /(auth|secret|token|key|passw|bearer|jwt)[^\n]*[0-9a-f]{32}/i;
  for (const chemin of [`supabase/migrations/${MIGRATION}`, RETOUR, BANC, 'db/prospection-ciblage-ehpad/LISEZMOI.md',
    'tests/node/prospection-ciblage-ehpad.node.mjs']) {
    read(chemin).split('\n').forEach((ligne, i) => assert.doesNotMatch(ligne, SENSIBLE, `${chemin}:${i + 1}`));
  }
});
