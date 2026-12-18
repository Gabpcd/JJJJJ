// Prospection : une seule règle de catégorie pour l'email, la liste d'appels et le décompte ; fiches d'appel hors
// catégorie expirées (20261225090000) — contrôle hors réseau.
// Ne remplace ni le banc PostgreSQL (tests/postgres/prospection-fiches-appel-categorie.pg17.mjs, exécution réelle) ni
// la suite SQL du staging (tests/security/agents-croissance-brouillons.test.sql, § 15) ; verrouille ce qu'ils ne
// voient pas :
//   * les empreintes du préflight sont celles des derniers corps du dépôt, celles d'après sont les corps posés ;
//   * chaque nouveau corps est l'ancien aux seuls écarts déclarés : textes, relance, script et droits inchangés par
//     construction ;
//   * le prédicat porte l'expression de 20261224090000, écrite une seule fois ;
//   * test-garde : toute fonction du dépôt qui insère un brouillon destiné à un établissement prospect appelle le
//     prédicat ;
//   * une seule écriture de données (fiches d'appel jamais validées, EXPIRE), aucun brouillon d'email, aucun GRANT ;
//   * retour arrière = corps d'avant ; suite du staging, câblage CI, données fictives, détecteur de secrets.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const md5 = body => createHash('md5').update(body, 'utf8').digest('hex');

const MIGRATION = '20261225090000_prospection_fiches_appel_categorie.sql';
const MIGRATION_REGLE = '20261224090000_prospection_ciblage_ehpad.sql';
const DOSSIER = 'db/prospection-fiches-appel-categorie';
const BANC = 'tests/postgres/prospection-fiches-appel-categorie.pg17.mjs';
const SUITE = 'tests/security/agents-croissance-brouillons.test.sql';
const PREDICAT = 'private.fn_growth_categorie_ciblee';
const MOTIF = 'private.fn_growth_motif_hors_categorie';
const migrations = readdirSync(new URL('../../supabase/migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort();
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
  return { entete: reste.slice(0, ouverture.index), corps: reste.slice(corpsDebut, corpsFin), debut, fin: debut + corpsFin + ouverture[1].length };
}

/** Dernière définition de `nom` dans les migrations ANTÉRIEURES à celle-ci (état LIVE d'avant). */
function corpsAvant(nom) {
  for (const f of migrations.filter(n => n < MIGRATION).reverse()) {
    const d = derniereDefinition(read(`supabase/migrations/${f}`), nom);
    if (d) return { fichier: f, ...d };
  }
  assert.fail(`${nom} : aucune définition antérieure`);
}

// Expression de la règle, telle que 20261224090000 l'écrit dans l'agent email.
const REGLE = `lower(regexp_replace(translate(btrim(pe.categorie_lib),
          'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇàâäéèêëîïôöùûüç', 'AAAEEEEIIOOUUUCaaaeeeeiioouuuc'), '\\s+', ' ', 'g'))
        ~ '^etablissement d.hebergement pour personnes agees dependantes$'`;
const indente = (texte, n) => texte.replaceAll('\n', `\n${' '.repeat(n)}`);

/** Fonctions redéfinies : corps d'avant attendu (fichier, empreinte relevée en production le 18/12/2026), volatilité, écarts admis. */
const REDEFINIES = [
  {
    nom: 'private.fn_growth_agent_prospection', source: '20261224090000_prospection_ciblage_ehpad.sql',
    empreinte: '1d5e0d9d95044239fffcbd145c1ada0d', volatilite: 'v', appels: 2, retour: 'fn_growth_agent_prospection.sql',
    ecarts: [
      [`  -- n'a pas de texte validé. Aucun brouillon ; comptée ici, avant la sélection.
  SELECT count(*) INTO v_exclus_categorie
  FROM private.fn_growth_prospects_cibles() p
  JOIN public.prospects_etablissements pe ON pe.finess = p.finess
  WHERE p.email_utilisable AND p.disponible
    AND p.type_jolene = 'EHPAD'
    AND NOT COALESCE(${REGLE}, false);
`, `  -- n'a pas de texte validé. Aucun brouillon ; comptée ici, avant la sélection.
  -- La règle est écrite une seule fois : private.fn_growth_categorie_ciblee (20261225090000).
  SELECT count(*) INTO v_exclus_categorie
  FROM private.fn_growth_prospects_cibles() p
  JOIN public.prospects_etablissements pe ON pe.finess = p.finess
  WHERE p.email_utilisable AND p.disponible
    AND NOT private.fn_growth_categorie_ciblee(p.type_jolene, pe.categorie_lib);
`],
      [`        -- Texte « EHPAD » : catégorie FINESS des EHPAD seulement (même règle que le décompte ci-dessus).
        AND (p.type_jolene <> 'EHPAD'
             OR COALESCE(${indente(REGLE, 8)}, false))
`, `        -- Texte « EHPAD » : catégorie FINESS des EHPAD seulement (même prédicat que le décompte ci-dessus).
        AND private.fn_growth_categorie_ciblee(p.type_jolene, pe.categorie_lib)
`],
    ],
  },
  {
    nom: 'private.fn_growth_agent_appels', source: '20261218090000_prospection_zones_et_textes.sql',
    empreinte: '26dbf7420f2c2eae7edadbfabeec7238', volatilite: 'v', appels: 2, retour: 'fn_growth_agent_appels.sql',
    ecarts: [
      ['  v_numero text;\n  r record;\nBEGIN', '  v_numero text;\n  v_exclus_categorie integer := 0;\n  r record;\nBEGIN'],
      [`    -- Une fiche expirée par le remplacement des textes (20261218090000) ne consomme pas le quota.
    AND NOT (b.statut = 'EXPIRE' AND b.motif_rejet IS NOT DISTINCT FROM private.fn_growth_motif_texte_remplace());
`, `    -- Une fiche expirée par le remplacement des textes (20261218090000) ne consomme pas le quota,
    -- ni une fiche retirée de la file parce que sa cible est hors de la catégorie ciblée (20261225090000).
    AND NOT (b.statut = 'EXPIRE' AND b.motif_rejet IS NOT DISTINCT FROM private.fn_growth_motif_texte_remplace())
    AND NOT (b.statut = 'EXPIRE' AND b.motif_rejet IS NOT DISTINCT FROM private.fn_growth_motif_hors_categorie());
`],
      ['  v_place := greatest(0, least(v_quota - v_deja, v_file_max - v_file));\n\n',
        `  v_place := greatest(0, least(v_quota - v_deja, v_file_max - v_file));

  -- Même ciblage que le premier contact par email (20261225090000) : une cible
  -- typée EHPAD doit être dans la catégorie FINESS des EHPAD
  -- (private.fn_growth_categorie_ciblee). Hors catégorie : aucune fiche. Comptée
  -- ici, avant la sélection : elle n'occupe ni place ni rang.
  SELECT count(*) INTO v_exclus_categorie
  FROM private.fn_growth_prospects_cibles() p
  JOIN public.prospects_etablissements pe ON pe.finess = p.finess
  WHERE p.telephone_utilisable AND p.disponible
    AND NOT private.fn_growth_categorie_ciblee(p.type_jolene, pe.categorie_lib);

  -- À score égal, l'ordre suit l'empreinte du FINESS, jamais le nom (20261225090000).
`],
      ['c.pts_type + c.pts_signal + c.pts_tension DESC, c.nom, c.finess', 'c.pts_type + c.pts_signal + c.pts_tension DESC, md5(c.finess), c.finess'],
      [`        FROM private.fn_growth_prospects_cibles() p
        WHERE p.telephone_utilisable AND p.disponible
`, `        FROM private.fn_growth_prospects_cibles() p
        JOIN public.prospects_etablissements pe ON pe.finess = p.finess
        WHERE p.telephone_utilisable AND p.disponible
          -- Catégorie FINESS ciblée par le type (même prédicat que le décompte ci-dessus).
          AND private.fn_growth_categorie_ciblee(p.type_jolene, pe.categorie_lib)
`],
      ['q.score_total DESC, q.nom, q.finess', 'q.score_total DESC, md5(q.finess), q.finess'],
      ["    'numeros_deja_en_file', v_numeros_deja_en_file);\n",
        `    'numeros_deja_en_file', v_numeros_deja_en_file,
    -- Cibles typées EHPAD hors de la catégorie FINESS des EHPAD : aucune fiche (20261225090000).
    'exclus_categorie_sans_texte', v_exclus_categorie);
`],
    ],
  },
  {
    nom: 'private.fn_growth_cibles_prospection', source: '20261124170000_prospection_adresses_annuaire_personnes_agees.sql',
    empreinte: '5b8d02f0eb7311f4619965dff5c5db3a', volatilite: 's', appels: 1, retour: 'fn_growth_cibles_prospection.sql',
    ecarts: [
      ["    'etablissements_cibles', count(*),\n",
        `    -- Le décompte ne porte que sur les structures de la catégorie FINESS ciblée par leur type
    -- (private.fn_growth_categorie_ciblee, 20261225090000) ; les autres sont comptées à part.
    'etablissements_cibles', count(*) FILTER (WHERE c.categorie_ciblee),
    'etablissements_hors_categorie', count(*) FILTER (WHERE NOT c.categorie_ciblee),
`],
      ['count(*) FILTER (WHERE c.email_ferme)', 'count(*) FILTER (WHERE c.categorie_ciblee AND c.email_ferme)'],
      ['count(*) FILTER (WHERE c.email_utilisable),', 'count(*) FILTER (WHERE c.categorie_ciblee AND c.email_utilisable),'],
      ['      WHERE c.email_utilisable\n        AND COALESCE(', '      WHERE c.categorie_ciblee AND c.email_utilisable\n        AND COALESCE('],
      ['count(*) FILTER (WHERE c.email_utilisable AND c.disponible)', 'count(*) FILTER (WHERE c.categorie_ciblee AND c.email_utilisable AND c.disponible)'],
      ['count(*) FILTER (WHERE c.telephone_utilisable),', 'count(*) FILTER (WHERE c.categorie_ciblee AND c.telephone_utilisable),'],
      ['count(*) FILTER (WHERE c.telephone_utilisable AND c.disponible)', 'count(*) FILTER (WHERE c.categorie_ciblee AND c.telephone_utilisable AND c.disponible)'],
      ['  FROM private.fn_growth_prospects_cibles() c;\n',
        `  FROM (
    SELECT u.*, private.fn_growth_categorie_ciblee(u.type_jolene, pe.categorie_lib) AS categorie_ciblee
    FROM private.fn_growth_prospects_cibles() u
    JOIN public.prospects_etablissements pe ON pe.finess = u.finess
  ) c;
`],
    ],
  },
];
for (const f of REDEFINIES) {
  f.avant = corpsAvant(f.nom);
  f.apres = derniereDefinition(migration, f.nom);
}
const predicat = derniereDefinition(migration, PREDICAT);
const motif = derniereDefinition(migration, MOTIF);
const NEUVES = [{ nom: PREDICAT, signature: `${PREDICAT}(text,text)`, arguments: 'text, text', def: predicat },
  { nom: MOTIF, signature: `${MOTIF}()`, arguments: '', def: motif }];

test('une seule migration de ce lot, horodatée après celle de la règle, sans transaction ni $$', () => {
  assert.deepEqual(migrations.filter(f => f.startsWith(MIGRATION.slice(0, 14))), [MIGRATION], 'une seule migration sous cette version');
  assert.ok(MIGRATION.slice(0, 14) > MIGRATION_REGLE.slice(0, 14));
  assert.doesNotMatch(code, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im, 'pas de transaction interne');
  assert.doesNotMatch(migration, /\$\$/, 'délimiteurs nommés seulement');
  assert.doesNotMatch(migration, /\r/);
});

test('préflight : empreintes d\'avant = derniers corps du dépôt, empreintes d\'après = corps posés, avant toute écriture', () => {
  const finPreflight = code.indexOf('$prospection_fiches_avant$;');
  assert.ok(finPreflight > 0 && finPreflight < code.indexOf('CREATE OR REPLACE FUNCTION'), 'le préflight précède toute définition');
  assert.ok(finPreflight < code.indexOf('UPDATE public.growth_brouillons'), 'le préflight précède l\'écriture de données');
  const preflight = code.slice(0, finPreflight);
  const post = code.slice(code.indexOf('DO $prospection_fiches_apres$'));
  for (const f of REDEFINIES) {
    assert.equal(f.avant.fichier, f.source, `${f.nom} : dernier corps du dépôt`);
    assert.equal(md5(f.avant.corps), f.empreinte, `${f.nom} : empreinte d'avant`);
    assert.ok(preflight.includes(`('${f.nom}()', '${f.empreinte}', '${md5(f.apres.corps)}', '${f.volatilite}')`),
      `${f.nom} : préflight sur le corps d'avant ou le corps de cette migration (rejeu)`);
    assert.ok(post.includes(`('${f.nom}()', '${md5(f.apres.corps)}', '${f.volatilite}', ${f.appels})`), `${f.nom} : post-condition sur le corps posé`);
  }
  for (const f of NEUVES) {
    assert.ok(preflight.includes(`('${f.signature}', '${md5(f.def.corps)}')`), `${f.nom} : absente, ou déjà posée par cette migration`);
    assert.ok(post.includes(`('${f.signature}', '${md5(f.def.corps)}', 'i', 0)`), `${f.nom} : post-condition`);
  }
  assert.match(preflight, /pg_catalog\.md5\(p\.prosrc\) NOT IN \(p\.avant, p\.apres\)/);
  assert.match(preflight, /p\.prosecdef IS DISTINCT FROM false/);
  assert.match(preflight, /p\.provolatile::text <> p\.volatilite/);
  assert.match(preflight, /p\.proconfig IS DISTINCT FROM ARRAY\['search_path=""'\]::text\[\]/);
  assert.match(preflight, /PROSPECTION_FICHES_SOURCE_AVANT_DIVERGENTE[^;]*CLAUDE\.md, garde-fous 9\.0 n°2/);
  assert.match(preflight, /PROSPECTION_FICHES_ACL_DIVERGENTE/);
  assert.match(preflight, /PROSPECTION_FICHES_HELPER_DEJA_PRESENT/);
  assert.match(preflight, /a\.attname IN \('type_jolene', 'categorie_lib'\)/);
  assert.match(post, /has_function_privilege\('public', p\.signature, 'EXECUTE'\)/);
});

test('chaque nouveau corps = corps LIVE aux seuls écarts déclarés (textes, relance, script, quota inchangés)', () => {
  for (const f of REDEFINIES) {
    let attendu = f.avant.corps;
    for (const [ancien, nouveau] of f.ecarts) {
      assert.equal(attendu.split(ancien).length, 2, `${f.nom} : écart introuvable ou répété dans le corps LIVE : ${ancien.slice(0, 60)}`);
      attendu = attendu.replace(ancien, () => nouveau);   // fonction : « $' » du motif SQL n'est pas un motif de remplacement
    }
    assert.equal(f.apres.corps, attendu, `${f.nom} : autre différence que les écarts déclarés`);
    assert.equal(f.apres.entete.replace(/^[\s\S]*?CREATE/, 'CREATE'), f.avant.entete.replace(/^[\s\S]*?CREATE/, 'CREATE'), `${f.nom} : en-tête modifié`);
    assert.doesNotMatch(f.apres.entete, /SECURITY DEFINER/i);
    assert.match(f.apres.entete, /SET search_path TO ''/);
    assert.equal(migration.indexOf(`CREATE OR REPLACE FUNCTION ${f.nom}(`), f.apres.debut, `${f.nom} : définie une seule fois`);
    const c = sansCommentaires(f.apres.corps);
    // Le prédicat est appelé le nombre de fois attendu ; la règle n'est plus recopiée ; aucun classement par le nom.
    assert.equal(c.split(`${PREDICAT}(`).length - 1, f.appels, `${f.nom} : appels du prédicat`);
    assert.doesNotMatch(c, /personnes agees dependantes/);
    for (const ordre of c.match(/ORDER BY[^\n]*/g) ?? []) assert.doesNotMatch(ordre, /\.nom\b/, ordre);
  }
  // Cinq fonctions, pas une de plus ; le script d'appel et l'univers ciblé ne sont pas redéfinis.
  assert.deepEqual([...code.matchAll(/CREATE OR REPLACE FUNCTION ([a-z_.]+)\(/g)].map(m => m[1]),
    [PREDICAT, MOTIF, ...REDEFINIES.map(f => f.nom)]);
  // Agent d'appels : le script reste appelé, jamais recopié ; la clé de résultat est celle de l'agent email.
  const appels = REDEFINIES[1].apres.corps;
  assert.ok(appels.includes('private.fn_growth_script_appel(r.type_jolene)'));
  assert.ok(appels.includes("'exclus_categorie_sans_texte', v_exclus_categorie"));
  assert.ok(REDEFINIES[0].apres.corps.includes("'exclus_categorie_sans_texte', v_exclus_categorie"));
});

test('prédicat : l\'expression de 20261224090000, écrite une seule fois, jamais NULL', () => {
  // L'expression que l'agent email portait (décompte de 20261224090000), lue dans le fichier de cette migration-là.
  const origine = /AND NOT COALESCE\((lower\(regexp_replace\(translate\(btrim\(pe\.categorie_lib\),[\s\S]*?dependantes\$'), false\);/
    .exec(read(`supabase/migrations/${MIGRATION_REGLE}`))?.[1];
  assert.equal(origine, REGLE, 'expression de la règle dans 20261224090000');
  const sansBlancs = v => v.replace(/\s+/g, ' ');
  const c = sansCommentaires(predicat.corps);
  assert.equal(sansBlancs(c).trim(),
    sansBlancs(`SELECT COALESCE(p_type_jolene <> 'EHPAD', false) OR COALESCE(${REGLE.replace('pe.categorie_lib', 'p_categorie_lib')}, false);`),
    'prédicat : la règle de 20261224090000, type et catégorie absents ramenés à faux');
  assert.match(predicat.entete, /RETURNS boolean\nLANGUAGE sql\nIMMUTABLE\nSET search_path TO ''\n$/);
  assert.match(predicat.entete, /\(p_type_jolene text, p_categorie_lib text\)/);
  assert.doesNotMatch(predicat.entete, /SECURITY DEFINER/i);
  assert.equal(code.split("'^etablissement d.hebergement pour personnes agees dependantes$'").length, 2, 'la règle est écrite une seule fois');
  assert.match(motif.entete, /RETURNS text\nLANGUAGE sql\nIMMUTABLE\nSET search_path TO ''\n$/);
  // Motif : interne à l'administration, renvoie à la migration, ne promet rien à un prospect.
  assert.match(motif.corps, /^\n {2}SELECT 'Cible hors catégorie \(migration 20261225090000\) : [^']*(''[^']*)*'::text;\n$/);

  // Reproduction JavaScript de l'expression SQL : btrim n'ôte que les espaces, translate, lower ASCII, blancs, motif ancré.
  const de = 'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇàâäéèêëîïôöùûüç';
  const vers = 'AAAEEEEIIOOUUUCaaaeeeeiioouuuc';
  const normalise = v => [...v.replace(/^ +| +$/g, '')].map(ch => (de.includes(ch) ? vers[[...de].indexOf(ch)] : ch)).join('')
    .replace(/\s+/g, ' ').replace(/[A-Z]/g, ch => ch.toLowerCase());
  const regle = v => v !== null && /^etablissement d.hebergement pour personnes agees dependantes$/.test(normalise(v));
  const ciblee = (type, categorie) => (type !== null && type !== 'EHPAD') || regle(categorie);
  const controle = /cle: 'ehpad', codes: \{ 500: \/([^/]+)\/i \}/.exec(read('scripts/seo/extraire-finess.mjs'))?.[1];
  assert.equal(controle, 'hébergement pour personnes âgées dépendantes', 'contrôle du libellé de la catégorie 500 introuvable');
  const libelle = 'Etablissement d\'hébergement pour personnes âgées dépendantes';
  assert.match(libelle, new RegExp(controle, 'i'));
  for (const [type, categorie, attendu] of [
    ['EHPAD', libelle, true],
    ['EHPAD', 'ETABLISSEMENT D’HEBERGEMENT POUR PERSONNES  AGEES DEPENDANTES ', true],
    ['EHPAD', 'Centre de Jour pour Personnes Agées', false], ['EHPAD', 'Résidences autonomie', false],
    ['EHPAD', 'Etablissement d\'hébergement pour personnes âgées', false], ['EHPAD', '', false], ['EHPAD', null, false],
    // Motif ancré : un libellé qui contient celui des EHPAD sans l'égaler est refusé.
    ['EHPAD', `Ancien ${libelle}`, false], ['EHPAD', `${libelle} (annexe)`, false],
    // Bordé d'une tabulation ou d'une espace insécable : refusé (refus sûr, voulu : btrim n'ôte que les espaces).
    ['EHPAD', `\t${libelle}`, false], ['EHPAD', `${libelle}\t`, false],
    ['EHPAD', ` ${libelle}`, false], ['EHPAD', `${libelle} `, false],
    ['HANDICAP', null, true], ['HOPITAL', 'Centre de Jour pour Personnes Agées', true],
    [null, null, false], [null, libelle, true],
  ]) assert.equal(ciblee(type, categorie), attendu, `${type} / ${JSON.stringify(categorie)}`);
});

test('test-garde : toute fonction qui insère un brouillon pour un établissement prospect appelle le prédicat unique', () => {
  // Dernière définition de chaque fonction, toutes migrations confondues (dans l'ordre des versions).
  const definitions = new Map();
  for (const f of migrations) {
    const sql = read(`supabase/migrations/${f}`);
    const motifDefinition = /CREATE (?:OR REPLACE )?FUNCTION\s+"?(\w+)"?\."?(\w+)"?\s*\(/g;
    let m;
    while ((m = motifDefinition.exec(sql))) {
      const reste = sql.slice(m.index);
      const ouverture = /\bAS\s+(\$[A-Za-z_0-9]*\$)/.exec(reste);
      if (!ouverture) continue;
      const corpsDebut = ouverture.index + ouverture[0].length;
      const corpsFin = reste.indexOf(ouverture[1], corpsDebut);
      if (corpsFin < 0) continue;
      definitions.set(`${m[1]}.${m[2]}`, { fichier: f, corps: reste.slice(corpsDebut, corpsFin) });
      motifDefinition.lastIndex = m.index + corpsFin;
    }
  }
  const insere = corps => /insert\s+into\s+(public\.)?growth_brouillons/i.test(corps);
  const emetteurs = [...definitions].filter(([, d]) => insere(d.corps) && d.corps.includes("'PROSPECT_ETABLISSEMENT'"));
  const noms = emetteurs.map(([nom]) => nom).sort();
  // Énumération non vide : les deux émetteurs connus y figurent (sinon le motif de recherche est à revoir).
  for (const connu of ['private.fn_growth_agent_appels', 'private.fn_growth_agent_prospection']) {
    assert.ok(noms.includes(connu), `énumération incomplète : ${connu} absent de ${noms.join(', ')}`);
  }
  for (const [nom, d] of emetteurs) {
    assert.ok(sansCommentaires(d.corps).includes(`${PREDICAT}(`),
      `${nom} (${d.fichier}) insère un brouillon destiné à un établissement prospect sans appeler ${PREDICAT}`);
  }
  // Les agents qui n'écrivent pas à un établissement prospect sont vus par l'énumération, et hors du périmètre.
  const autres = [...definitions].filter(([, d]) => insere(d.corps) && !d.corps.includes("'PROSPECT_ETABLISSEMENT'")).map(([nom]) => nom).sort();
  assert.deepEqual(autres, ['private.fn_growth_agent_missions', 'private.fn_growth_agent_posts', 'private.fn_growth_agent_reactivation']);
  // Aucune fonction du schéma public n'insère de brouillon (le dump n'en porte aucune) : la garde reste dans private.
  assert.doesNotMatch(read('supabase/schema/public.sql'), /insert\s+into\s+("?public"?\.)?"?growth_brouillons"?/i);
  // La règle n'est recopiée dans aucun autre dernier corps du dépôt.
  const copies = [...definitions].filter(([nom, d]) => nom !== PREDICAT && d.corps.includes('personnes agees dependantes')).map(([nom]) => nom);
  assert.deepEqual(copies, []);
});

test('une seule écriture de données : fiches d\'appel jamais validées, EXPIRE ; aucun brouillon d\'email, aucun droit ouvert', () => {
  // Hors des corps de fonction : préflight, REVOKE, UPDATE, post-conditions.
  let hors = migration;
  for (const d of [...NEUVES.map(f => f.def), ...REDEFINIES.map(f => f.apres)].sort((a, b) => b.debut - a.debut)) {
    hors = hors.slice(0, d.debut) + hors.slice(d.fin);
  }
  hors = sansCommentaires(hors);
  assert.doesNotMatch(hors, /\b(INSERT|DELETE|TRUNCATE|DROP|ALTER|GRANT)\b/, 'aucune autre écriture, aucune structure, aucun droit ouvert');
  const ecritures = hors.match(/\bUPDATE\b[\s\S]*?;/g);
  assert.equal(ecritures.length, 1, 'une seule écriture de données');
  const [ecriture] = ecritures;
  assert.match(ecriture, /^UPDATE public\.growth_brouillons b\s+SET statut = 'EXPIRE',/);
  assert.doesNotMatch(ecriture, /REJETE|valide_le\s*=|DELETE/, 'jamais REJETE, valide_le reste NULL');
  for (const condition of ["b.agent = 'APPEL_ETABLISSEMENT'", "b.cible_type = 'PROSPECT_ETABLISSEMENT'", "b.statut = 'BROUILLON'",
    'b.valide_le IS NULL', 'pe.finess = b.cible_id', `NOT ${PREDICAT}(pe.type_jolene, pe.categorie_lib)`,
    `motif_rejet = ${MOTIF}()`, "idempotence_key = b.idempotence_key || ':expire:' || b.id"]) {
    assert.ok(ecriture.includes(condition), `condition absente de l'écriture : ${condition}`);
  }
  assert.doesNotMatch(ecriture, /PROSPECTION_ETABLISSEMENT|POST_SOCIAL|MISSION_A_POURVOIR|REACTIVATION/, 'aucun autre agent');
  for (const signature of [`${PREDICAT}(text, text)`, `${MOTIF}()`, ...REDEFINIES.map(f => `${f.nom}()`)]) {
    assert.ok(code.includes(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, authenticated;`), signature);
  }
  assert.doesNotMatch(code, /net\.http_|cron\.schedule|send-email|resend|security_definer_inventory/i);
  // Aucun texte destiné à un prospect : ni le script d'appel ni les modèles d'email ne sont définis ici.
  assert.doesNotMatch(code, /CREATE OR REPLACE FUNCTION private\.fn_growth_(script_appel|phrase_commission|mention_opposition)/);
});

test('retour arrière : corps d\'avant, fiches remises en file, fonctions du lot supprimées, ordre gardé', () => {
  for (const f of REDEFINIES) {
    const retour = read(`${DOSSIER}/avant/${f.retour}`);
    const d = derniereDefinition(retour, f.nom);
    assert.equal(d.corps, f.avant.corps, `${f.nom} : retour arrière = corps d'avant`);
    assert.equal(md5(d.corps), f.empreinte);
    assert.ok(retour.includes(`REVOKE ALL ON FUNCTION ${f.nom}() FROM PUBLIC, anon, authenticated;`));
    const horsCorps = sansCommentaires(retour.slice(0, d.debut) + retour.slice(d.fin));
    assert.doesNotMatch(horsCorps, /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|GRANT)\b/, `${f.retour} : aucune écriture ni droit ouvert hors du corps`);
    assert.doesNotMatch(d.corps, /fn_growth_categorie_ciblee|fn_growth_motif_hors_categorie/, 'le corps d\'avant n\'appelle aucune fonction du lot');
  }
  const fiches = sansCommentaires(read(`${DOSSIER}/retour-fiches-et-fonctions.sql`));
  assert.match(fiches, /PROSPECTION_FICHES_RETOUR_ORDRE/);
  assert.ok(fiches.indexOf('PROSPECTION_FICHES_RETOUR_ORDRE') < fiches.indexOf('UPDATE public.growth_brouillons'), 'garde d\'ordre avant toute écriture');
  const ecritures = fiches.match(/\bUPDATE\b[\s\S]*?;/g);
  assert.equal(ecritures.length, 1);
  for (const condition of ["b.agent = 'APPEL_ETABLISSEMENT'", "b.statut = 'EXPIRE'", 'b.valide_le IS NULL',
    `b.motif_rejet IS NOT DISTINCT FROM ${MOTIF}()`, "SET statut = 'BROUILLON'", "split_part(b.idempotence_key, ':expire:', 1)"]) {
    assert.ok(ecritures[0].includes(condition), condition);
  }
  assert.deepEqual(fiches.match(/DROP FUNCTION IF EXISTS [^;]+;/g),
    [`DROP FUNCTION IF EXISTS ${PREDICAT}(text, text);`, `DROP FUNCTION IF EXISTS ${MOTIF}();`]);
  assert.doesNotMatch(fiches, /\b(INSERT|DELETE|TRUNCATE|GRANT|ALTER)\b/);
  const lisezmoi = read(`${DOSSIER}/LISEZMOI.md`);
  for (const f of REDEFINIES) assert.ok(lisezmoi.includes(`avant/${f.retour}`), f.retour);
  assert.ok(lisezmoi.includes('retour-fiches-et-fonctions.sql'));
});

test('suite du staging : fixtures et propriétés figées relues ici (elle ne tourne sur aucun banc local)', () => {
  const suite = read(SUITE);
  assert.match(suite, /-- §15 : prédicat unique de catégorie/);
  assert.match(suite, /-- 15\. Catégorie ciblée \(20261225090000\)/);
  // Clés du décompte : la suite les fige par une égalité exacte (11.b, 15.d) ; ce sont celles du corps posé.
  const cles = [...sansCommentaires(REDEFINIES[2].apres.corps).matchAll(/^\s{4}'([a-z_]+)',/gm)].map(m => m[1]).filter(c => c !== 'departements').sort();
  assert.deepEqual(cles, ['adresses_annuaire_public', 'adresses_fermees', 'adresses_restantes', 'adresses_utilisables',
    'etablissements_cibles', 'etablissements_hors_categorie', 'telephones_restants', 'telephones_utilisables']);
  const egalites = [...suite.matchAll(/v_cibles - 'departements' IS DISTINCT FROM jsonb_build_object\(([\s\S]*?)\)\n/g)].map(m => m[1]);
  assert.equal(egalites.length, 2, 'deux égalités exactes du décompte (11.b, 15.d)');
  for (const e of egalites) assert.deepEqual([...e.matchAll(/'([a-z_]+)',/g)].map(m => m[1]).sort(), cles);
  // Fixtures de départage : l'ordre des empreintes que la suite suppose.
  assert.ok(md5('ZYTEL012') < md5('ZYTEL013'), 'quota (11.d) : 012 avant 013');
  assert.ok(md5('ZUTXT005') < md5('ZUTXT004'), 'départage (15.g) : 005 avant 004, bien que 004 soit premier par le nom');
  assert.ok(md5('ZVCAT005') < md5('ZVCAT004'), 'départage email (14)');
  // Les témoins classés EHPAD des marchés ZY et ZU portent une catégorie, sauf ceux que le § 15 veut hors catégorie.
  assert.match(suite, /UPDATE public\.prospects_etablissements SET categorie_lib = v_categorie_ehpad\n\s+WHERE finess LIKE 'ZYTEL%' AND type_jolene = 'EHPAD';/);
  // Même test-garde que le banc et que ce fichier : émetteurs par le corps, prédicat exigé, énumération non vide.
  assert.ok(suite.includes("strpos(p.prosrc, 'private.fn_growth_categorie_ciblee(') = 0"));
  assert.ok(suite.includes("v_emetteurs @> ARRAY['private.fn_growth_agent_prospection', 'private.fn_growth_agent_appels']"));
  assert.ok(suite.includes("IF v_n IS DISTINCT FROM 14 THEN"), 'table de vérité du prédicat : quatorze cas');
  // Le job du staging lance bien cette suite.
  assert.match(workflow, /tests\/security\/agents-croissance-brouillons\.test\.sql/);
});

test('câblage CI, données fictives du banc, documentation, aucun faux positif du détecteur de secrets', () => {
  assert.match(workflow, /node --test tests\/node\/prospection-fiches-appel-categorie\.node\.mjs/);
  assert.match(workflow, /PGDATABASE=prospection_fiches_appel_banc node --test tests\/postgres\/prospection-fiches-appel-categorie\.pg17\.mjs/);
  // Étape du banc après celle de la migration précédente (ordre des migrations).
  assert.ok(workflow.indexOf('prospection-fiches-appel-categorie.pg17.mjs') > workflow.indexOf('prospection-ciblage-ehpad.pg17.mjs'));
  const banc = read(BANC);
  assert.match(banc, /BASE_CI = 'prospection_fiches_appel_banc'/);
  for (const [, adresse] of banc.matchAll(/'([a-z0-9._-]+@[a-z0-9.-]+)'/g)) assert.match(adresse, /\.test$/, adresse);
  for (const [, finess] of banc.matchAll(/\['([A-Z0-9]{9})'/g)) assert.match(finess, /^CF\d{7}$/, finess);
  const doc = read('docs/AGENTS_CROISSANCE.md');
  assert.ok(doc.includes('private.fn_growth_categorie_ciblee'), 'documentation : prédicat unique');
  assert.ok(doc.includes('private.fn_growth_motif_hors_categorie'), 'documentation : motif hors quota');
  // Détecteur de secrets : jamais un mot sensible suivi, sur la même ligne, de 32 hexadécimaux ou plus.
  const SENSIBLE = /(auth|secret|token|key|passw|pwd|credential|bearer|jwt)[^\n]*[0-9a-f]{32}/i;
  for (const chemin of [`supabase/migrations/${MIGRATION}`, ...REDEFINIES.map(f => `${DOSSIER}/avant/${f.retour}`),
    `${DOSSIER}/retour-fiches-et-fonctions.sql`, `${DOSSIER}/LISEZMOI.md`, BANC, SUITE,
    'tests/node/prospection-fiches-appel-categorie.node.mjs']) {
    read(chemin).split('\n').forEach((ligne, i) => assert.doesNotMatch(ligne, SENSIBLE, `${chemin}:${i + 1}`));
  }
});
