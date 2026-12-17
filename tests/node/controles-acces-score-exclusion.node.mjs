// Contrôles d'accès du détail du score et du type d'exclusion (migration 20261215130000).
//
// Contrôles statiques, sans base ni réseau : la migration redéfinit exactement deux fonctions à partir de leur
// définition LIVE (db/controles-acces-score-exclusion/avant/), sans toucher à l'en-tête ni aux droits d'exécution, et
// retire un seul droit de table (l'écriture directe dans exclusions, que nul client n'utilise) ; chaque corps
// garde son nombre de lignes et ses textes de refus aux mêmes lignes (le relevé du schéma ne décale aucune
// citation) ; le dump versionné, re-baseliné par #1261, porte le corps de la migration pour fn_soignant_score_breakdown,
// celui de la redéfinition déclarée 20261215150000 pour fn_exclure_utilisateur et le droit de table d'après, rien
// d'autre (ni l'état d'avant, ni le corps intermédiaire de fn_exclure_utilisateur) ; les écrans appelants
// sont ceux pour lesquels la règle a été écrite. L'exécution est prouvée par
// tests/postgres/controles-acces-score-exclusion.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');
const occurrences = (texte, motif) => texte.split(motif).length - 1;

const VERSION = '20261215130000';
const MIGRATION = `supabase/migrations/${VERSION}_controles_acces_detail_score_et_exclusion.sql`;
const DOSSIER = 'db/controles-acces-score-exclusion';
const BANC = 'tests/postgres/controles-acces-score-exclusion.pg17.mjs';
const migration = lire(MIGRATION);
const REVOCATION = 'REVOKE INSERT ON TABLE public.exclusions FROM authenticated;';
// Ligne des droits de la table dans le dump pg_dump, avant puis après la migration (même nombre de lignes).
const DROITS_DUMP = {
  AVANT: 'GRANT SELECT,INSERT,DELETE ON TABLE "public"."exclusions" TO "authenticated";',
  APRES: 'GRANT SELECT,DELETE ON TABLE "public"."exclusions" TO "authenticated";',
};

const FONCTIONS = [
  {
    nom: 'fn_exclure_utilisateur', signature: 'fn_exclure_utilisateur(uuid,text,text)', volatilite: 'v',
    avant: '7db3f93f74ad3c182cf1473350b43557', apres: '55fc2afa50e9fd86977552a94a374d6a',
    // Redéfinie ensuite par 20261215150000 (#1259) : le dump re-baseliné porte ce corps-là, et seulement lui.
    redefinition: { migration: 'supabase/migrations/20261215150000_exclusions_auteur_etablissement.sql', md5: '0a71e636df2de93b012a830babaa4a3c' },
    entete: `CREATE OR REPLACE FUNCTION public.fn_exclure_utilisateur(p_exclu_id uuid, p_type text, p_motif text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
`,
    lignes: 44, lignesChangees: [8, 9],
    // Textes de refus et de succès : ligne du corps (0 = ligne de l'étiquette d'ouverture), inchangée.
    reperes: [[6, "'Non authentifié'"], [10, "'Type invalide'"], [15, "'Impossible de s''exclure soi-même'"],
      [20, "'Exclusion déjà existante'"], [41, "jsonb_build_object('success', true)"]],
    attendus: ['public.mon_etablissement_id() IS NOT NULL', 'FROM public.soignants s WHERE s.id = v_caller_id AND s.supprime_le IS NULL',
      "IF NOT COALESCE(CASE p_type WHEN 'SOIGNANT' THEN EXISTS (", "WHEN 'ETABLISSEMENT' THEN", 'END, false) THEN'],
  },
  {
    nom: 'fn_soignant_score_breakdown', signature: 'fn_soignant_score_breakdown(uuid)', volatilite: 's',
    avant: '35d5495ca0137a6ebbd29cb3b5ebb496', apres: 'e84da7ed98879cdd1c390f8f04e2536c',
    entete: `CREATE OR REPLACE FUNCTION public.fn_soignant_score_breakdown(p_soignant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
`,
    lignes: 27, lignesChangees: [4, 5, 6, 7],
    reperes: [[9, "jsonb_build_object('success', false, 'composantes', '[]'::jsonb)"], [13, "'success', true,"]],
    attendus: ['p_soignant_id = auth.uid()', 'OR public.est_admin()', 'c.soignant_id = p_soignant_id',
      'm.etablissement_id = public.mon_etablissement_id()', "public.fn_a_permission_etablissement('lecture_candidatures', m.etablissement_id)"],
  },
];

/** En-tête (jusqu'à `AS`), étiquette et corps de la définition de `public.<nom>` dans un texte SQL. */
function definition(sql, nom) {
  const debut = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${nom}(`);
  assert.ok(debut >= 0, `${nom} : définition absente`);
  assert.equal(occurrences(sql, `CREATE OR REPLACE FUNCTION public.${nom}(`), 1, `${nom} : une seule définition`);
  const ouverture = /\nAS (\$[a-z_]+\$)/.exec(sql.slice(debut));
  assert.ok(ouverture, `${nom} : étiquette d'ouverture absente`);
  const entete = sql.slice(debut, debut + ouverture.index + 1);
  const corpsDebut = debut + ouverture.index + ouverture[0].length;
  const fin = sql.indexOf(`${ouverture[1]};`, corpsDebut);
  assert.ok(fin > corpsDebut, `${nom} : étiquette de fermeture absente`);
  return { entete, etiquette: ouverture[1], corps: sql.slice(corpsDebut, fin) };
}

/** Corps de `public.<nom>` dans le dump pg_dump (noms entre guillemets, délimiteur `$$`). */
function corpsDuDump(dump, nom) {
  const i = dump.indexOf(`CREATE OR REPLACE FUNCTION "public"."${nom}"(`);
  if (i < 0) return null;
  const debut = dump.indexOf('AS $$', i) + 'AS $$'.length;
  return dump.slice(debut, dump.indexOf('$$;', debut));
}

function fichiers(dossier, sorties = []) {
  for (const entree of readdirSync(join(RACINE, dossier), { withFileTypes: true })) {
    const chemin = `${dossier}/${entree.name}`;
    if (entree.isDirectory()) fichiers(chemin, sorties);
    else if (/\.(ts|tsx)$/.test(entree.name)) sorties.push(chemin);
  }
  return sorties;
}

test('migration : deux fonctions, en-têtes et droits inchangés, corps attendus', () => {
  assert.equal(occurrences(migration, 'CREATE OR REPLACE FUNCTION'), 2);
  // Hors commentaires de ligne : l'en-tête de la migration nomme ce qu'elle ne fait pas.
  const instructions = migration.split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
  for (const interdit of ['GRANT ', 'DROP ', 'ALTER ', 'BEGIN;', 'COMMIT;', '$$', 'TRUNCATE', 'DELETE ']) {
    assert.equal(occurrences(instructions, interdit), 0, `« ${interdit.trim()} » interdit dans cette migration`);
  }
  // Un seul droit retiré : l'écriture directe dans la table des exclusions.
  assert.equal(occurrences(instructions, 'REVOKE '), 1);
  assert.equal(occurrences(instructions, `\n${REVOCATION}\n`), 1);
  assert.equal(occurrences(migration, '\nUPDATE '), 1, 'une seule écriture de données : la ligne d\'inventaire');
  assert.match(migration, /\nUPDATE private\.security_definer_inventory i\n   SET definition_md5 = pg_catalog\.md5\(p\.prosrc\),\n       recense_le = pg_catalog\.now\(\)\n/);
  for (const f of FONCTIONS) {
    const d = definition(migration, f.nom);
    assert.equal(d.entete, f.entete, `${f.nom} : en-tête modifié`);
    assert.equal(md5(d.corps), f.apres, `${f.nom} : corps différent de l'empreinte annoncée`);
    for (const fragment of f.attendus) assert.equal(occurrences(d.corps, fragment), 1, `${f.nom} : « ${fragment} » attendu une fois`);
    // Préflight et post-condition portent la même ligne : signature, empreinte d'avant, empreinte d'après, volatilité.
    assert.equal(occurrences(migration, `('${f.signature}', '${f.avant}', '${f.apres}', '${f.volatilite}')`), 2,
      `${f.nom} : ligne du préflight et de la post-condition`);
  }
  const etiquettes = [...migration.matchAll(/\$[a-z_]+\$/g)].map(m => m[0]);
  assert.deepEqual([...new Set(etiquettes)].sort(), ['$acces_exclusion$', '$acces_postcondition$', '$acces_preflight$', '$acces_score$']);
  assert.ok(etiquettes.every(e => occurrences(migration, e) === 2), 'chaque étiquette ouvre et ferme une seule fois');
});

test('définitions d\'avant : celles relues en production ; seules les lignes prévues changent', () => {
  for (const f of FONCTIONS) {
    const avant = definition(lire(`${DOSSIER}/avant/${f.nom}.sql`), f.nom);
    const apres = definition(migration, f.nom);
    assert.equal(md5(avant.corps), f.avant, `${f.nom} : définition d'avant différente de l'empreinte LIVE`);
    assert.equal(avant.entete, f.entete, `${f.nom} : en-tête d'avant`);
    const la = avant.corps.split('\n');
    const lp = apres.corps.split('\n');
    assert.equal(la.length, f.lignes);
    assert.equal(lp.length, f.lignes, `${f.nom} : le nombre de lignes du corps change, le relevé du schéma décalerait ses citations`);
    assert.deepEqual(la.map((l, i) => (l === lp[i] ? null : i)).filter(i => i !== null), f.lignesChangees, `${f.nom} : lignes modifiées`);
    for (const [ligne, texte] of f.reperes) {
      assert.ok(la[ligne].includes(texte) && lp[ligne].includes(texte), `${f.nom} : « ${texte} » attendu ligne ${ligne} avant et après`);
    }
  }
});

test('dump versionné : état réel du relevé re-baseliné (#1261), pour les deux fonctions et le droit de table à la fois', () => {
  const dump = lire('supabase/schema/public.sql');
  // Une redéfinition déclarée n'est admise que si sa migration porte exactement ce corps. Depuis la re-baseline #1261,
  // le relevé porte ce corps-là pour fn_exclure_utilisateur : son corps intermédiaire (empreinte `apres`, celui de
  // 20261215130000 avant 20261215150000) et l'état d'avant sont des retours en arrière.
  for (const f of FONCTIONS.filter(f => f.redefinition)) {
    const r = definition(lire(f.redefinition.migration), f.nom);
    assert.equal(md5(r.corps), f.redefinition.md5, `${f.nom} : corps de la redéfinition déclarée`);
    assert.equal(r.entete, f.entete, `${f.nom} : en-tête de la redéfinition déclarée`);
  }
  const etats = FONCTIONS.map(f => {
    const empreinte = md5(corpsDuDump(dump, f.nom) ?? '');
    if (empreinte === f.avant) return 'AVANT';
    if (empreinte === f.apres) return 'APRES';
    if (f.redefinition && empreinte === f.redefinition.md5) return 'REDEFINIE';
    return `AUTRE (${empreinte})`;
  });
  const droits = dump.split('\n').filter(l => l.includes('ON TABLE "public"."exclusions" TO "authenticated"'));
  assert.equal(droits.length, 1, 'une seule ligne de droits de authenticated sur la table exclusions');
  etats.push(droits[0] === DROITS_DUMP.AVANT ? 'AVANT' : droits[0] === DROITS_DUMP.APRES ? 'APRES' : `AUTRE (${droits[0]})`);
  // Ordre : fonctions de FONCTIONS (fn_exclure_utilisateur, fn_soignant_score_breakdown), puis le droit de table.
  assert.deepEqual(etats, ['REDEFINIE', 'APRES', 'APRES'],
    `relevé différent de l'état re-baseliné (#1261) : ${etats.join(', ')} — un retour en arrière, ou une nouvelle `
    + 'redéfinition à déclarer ici avec sa migration');
  assert.equal(occurrences(dump, 'ON TABLE "public"."exclusions" TO "anon"'), 0, 'anon sans droit sur la table exclusions');
});

test('écriture directe dans exclusions : aucun client, la table n\'est que lue', () => {
  // Le droit INSERT direct est retiré : un client qui écrirait dans la table sans passer par les RPC casserait.
  const motif = /\.from\((['"])exclusions\1\)\s*\.([a-zA-Z]+)\(/g;
  const usages = [];
  for (const dossier of ['src', 'supabase/functions']) {
    for (const f of fichiers(dossier)) for (const m of lire(f).matchAll(motif)) usages.push(`${f}:${m[2]}`);
  }
  assert.deepEqual(usages.sort(), ['src/pages/ExclusionsEtablissement.tsx:select', 'src/pages/ExclusionsSoignant.tsx:select']);
  const ios = lire('ios-native/Packages/JoleneSupabase/Sources/JoleneSupabase/Exclusions/SupabaseExclusionsGateway.swift');
  assert.deepEqual([...ios.matchAll(motif)].map(m => m[2]), ['select']);
  // Le retrait passe par la RPC, sur les deux pages.
  for (const page of ['src/pages/ExclusionsEtablissement.tsx', 'src/pages/ExclusionsSoignant.tsx']) {
    assert.equal(occurrences(lire(page), "supabase.rpc('fn_retirer_exclusion'"), 1, page);
  }
  assert.ok(lire(`${DOSSIER}/avant/droits_exclusions.sql`).includes('\nGRANT INSERT ON TABLE public.exclusions TO authenticated;\n'));
});

test('appelants : les écrans pour lesquels la règle est écrite, et le type envoyé est celui de l\'écran', () => {
  const sources = fichiers('src').filter(f => f !== 'src/integrations/supabase/types.ts' && !/\.test\.tsx?$/.test(f));
  const contenant = motif => sources.filter(f => lire(f).includes(motif)).sort();
  // Détail du score : un seul lecteur, la liste des candidatures de l'établissement. Un nouvel écran qui l'appelle
  // doit faire relire la règle d'accès de la fonction (soignant lui-même, administration, lecteur d'une candidature).
  assert.deepEqual(contenant('fn_soignant_score_breakdown'), ['src/components/score/PopoverScoreSoignant.tsx']);
  assert.deepEqual(contenant('<PopoverScoreSoignant'), ['src/components/ListeCandidatures.tsx']);
  // Exclusion : le type est fixé par l'écran, jamais saisi ; l'écran établissement envoie ETABLISSEMENT, l'écran
  // soignant et l'application iOS envoient SOIGNANT.
  assert.deepEqual(contenant('fn_exclure_utilisateur'), ['src/components/BoutonExclusion.tsx']);
  assert.match(lire('src/components/BoutonExclusion.tsx'), /p_type: typeExcluPar,/);
  // Côté établissement, le bouton est rendu par CommandeExclusionEtablissement (garde de la permission candidatures),
  // monté par le seul détail de mission.
  assert.deepEqual(contenant('<BoutonExclusion'), ['src/components/CommandeExclusionEtablissement.tsx', 'src/pages/DetailMissionSoignant.tsx']);
  assert.deepEqual(contenant('<CommandeExclusionEtablissement'), ['src/pages/DetailMission.tsx']);
  const types = f => [...lire(f).matchAll(/<BoutonExclusion[^>]*typeExcluPar="([A-Z]+)"/g)].map(m => m[1]);
  assert.deepEqual([...new Set(types('src/components/CommandeExclusionEtablissement.tsx'))], ['ETABLISSEMENT']);
  assert.deepEqual([...new Set(types('src/pages/DetailMissionSoignant.tsx'))], ['SOIGNANT']);
  assert.match(lire('ios-native/Packages/JoleneCore/Sources/JoleneCore/Models/Exclusions.swift'), /public static let typeAuteur = "SOIGNANT"/);
});

test('câblage : test statique et banc lancés par validate-pr, dump d\'avant épinglé', () => {
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.equal(occurrences(ci, 'node --test tests/node/controles-acces-score-exclusion.node.mjs'), 1);
  assert.equal(occurrences(ci, `PGDATABASE=controles_acces_banc node --test ${BANC}`), 1);
  assert.equal(occurrences(ci, "psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE controles_acces_banc'"), 1);
  const epingle = /export const DUMP_AVANT_CONTROLES_ACCES = Object\.freeze\(\{\s*commit: '([0-9a-f]{40})'/.exec(lire('tests/postgres/schema-avant-migration.mjs'));
  assert.ok(epingle, 'dump d\'avant épinglé');
  assert.equal(occurrences(ci, `git fetch --no-tags --depth=1 origin ${epingle[1]}`), 1, 'la CI récupère le commit du dump épinglé');
  const banc = lire(BANC);
  assert.ok(banc.includes(`export const MIGRATION = '${MIGRATION}';`));
  for (const f of FONCTIONS) assert.ok(banc.includes(`avant: '${f.avant}', apres: '${f.apres}'`), `${f.nom} : empreintes du banc`);
});
