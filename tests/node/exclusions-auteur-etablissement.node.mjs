// Exclusions posées côté établissement : l'auteur est l'établissement (migration 20261215150000).
//
// Contrôles statiques, sans base ni réseau : la migration redéfinit exactement deux fonctions à partir de leur
// définition de départ (db/exclusions-auteur-etablissement/avant/), sans toucher à l'en-tête ni aux droits d'exécution ;
// elle modifie une politique, en supprime une, ne rend aucun droit de table ; chaque corps garde son nombre de lignes et
// ses textes aux mêmes lignes ; le seul texte ajouté (« Accès refusé ») existe déjà dans une RPC d'établissement pour
// un défaut de permission ; le dump versionné, re-baseliné par #1261, est dans l'état d'après cette migration, et
// seulement lui (ni l'état d'avant 20261215130000, ni l'état intermédiaire d'après elle) ; la page établissement lit la liste par l'identifiant de l'établissement ;
// la page soignant, le bouton et l'application iOS sont inchangés. L'exécution est prouvée par
// tests/postgres/exclusions-auteur-etablissement.pg17.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');
const occurrences = (texte, motif) => texte.split(motif).length - 1;

const VERSION = '20261215150000';
const MIGRATION = `supabase/migrations/${VERSION}_exclusions_auteur_etablissement.sql`;
const PRECEDENTE = 'supabase/migrations/20261215130000_controles_acces_detail_score_et_exclusion.sql';
const DOSSIER = 'db/exclusions-auteur-etablissement';
const BANC = 'tests/postgres/exclusions-auteur-etablissement.pg17.mjs';
const migration = lire(MIGRATION);
const REFUS = "jsonb_build_object('success', false, 'error', 'Accès refusé')";

const FONCTIONS = [
  {
    nom: 'fn_exclure_utilisateur', signature: 'fn_exclure_utilisateur(uuid,text,text)',
    // Corps LIVE d'avant 20261215130000, corps de 20261215130000 (départ de cette migration), corps de cette migration.
    live: '7db3f93f74ad3c182cf1473350b43557', avant: '55fc2afa50e9fd86977552a94a374d6a', apres: '0a71e636df2de93b012a830babaa4a3c',
    entete: `CREATE OR REPLACE FUNCTION public.fn_exclure_utilisateur(p_exclu_id uuid, p_type text, p_motif text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
`,
    lignes: 44, lignesChangees: [3, 8, 12, 14, 19, 24],
    reperes: [[6, "'Non authentifié'"], [10, "'Type invalide'"], [15, "'Impossible de s''exclure soi-même'"],
      [20, "'Exclusion déjà existante'"], [41, "jsonb_build_object('success', true)"]],
    attendus: ["v_auteur uuid := CASE p_type WHEN 'ETABLISSEMENT' THEN public.mon_etablissement_id() ELSE auth.uid() END;",
      "IF p_type = 'ETABLISSEMENT' AND public.fn_a_permission_etablissement('candidatures', v_auteur) IS NOT TRUE THEN RETURN " + REFUS + '; END IF;',
      'IF p_exclu_id IN (v_caller_id, v_auteur) THEN', 'WHERE exclu_par = v_auteur AND exclu_id = p_exclu_id',
      'VALUES (p_exclu_id, v_auteur, p_type, p_motif);', '    v_caller_id, v_type_acteur, \'EXCLUSION_CREEE\','],
  },
  {
    nom: 'fn_retirer_exclusion', signature: 'fn_retirer_exclusion(uuid)',
    live: '99f8949ca6d96f73c99c5fc8e55cbf41', avant: '99f8949ca6d96f73c99c5fc8e55cbf41', apres: '8604e8e522dba7bb878b041d36dc9d0e',
    entete: `CREATE OR REPLACE FUNCTION public.fn_retirer_exclusion(p_exclu_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
`,
    lignes: 33, lignesChangees: [3, 4, 9, 10, 12, 13, 14],
    reperes: [[7, "'Non authentifié'"], [16, "'Exclusion introuvable'"], [30, "jsonb_build_object('success', true)"]],
    attendus: ['v_etab uuid := public.mon_etablissement_id();',
      "WHERE exclu_id = p_exclu_id AND (exclu_par = v_caller_id OR (exclu_par = v_etab AND type_exclu_par = 'ETABLISSEMENT'))",
      'ORDER BY (exclu_par = v_caller_id) DESC LIMIT 1;',
      "IF v_auteur IS DISTINCT FROM v_caller_id AND v_etab IS NOT NULL AND public.fn_a_permission_etablissement('candidatures', v_etab) IS NOT TRUE THEN RETURN " + REFUS + '; END IF;'],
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

const instructions = migration.split('\n').filter(l => !/^\s*--/.test(l)).join('\n');

test('migration : deux fonctions, une politique modifiée, une supprimée, aucun droit, corps attendus', () => {
  assert.equal(occurrences(migration, 'CREATE OR REPLACE FUNCTION'), 2);
  for (const interdit of ['GRANT ', 'REVOKE ', 'BEGIN;', 'COMMIT;', '$$', 'TRUNCATE', 'CREATE POLICY', 'DISABLE ROW LEVEL', 'SECURITY INVOKER']) {
    assert.equal(occurrences(instructions, interdit), 0, `« ${interdit.trim()} » interdit dans cette migration`);
  }
  // DDL : exactement une politique modifiée et une politique supprimée.
  assert.equal(occurrences(instructions, 'ALTER '), 1);
  assert.equal(occurrences(instructions, '\nALTER POLICY pol_exclusion_select ON public.exclusions\n'), 1);
  assert.equal(occurrences(instructions, 'DROP '), 1);
  assert.equal(occurrences(instructions, '\nDROP POLICY IF EXISTS pol_exclusion_insert ON public.exclusions;\n'), 1);
  // Écritures de données : la ligne d'inventaire et la normalisation des lignes existantes ; une seule suppression,
  // celle de fn_retirer_exclusion (inchangée).
  assert.equal(occurrences(instructions, 'UPDATE '), 2);
  assert.match(migration, /\nUPDATE private\.security_definer_inventory i\n   SET definition_md5 = pg_catalog\.md5\(p\.prosrc\),\n       recense_le = pg_catalog\.now\(\)\n/);
  assert.equal(occurrences(instructions, '  UPDATE public.exclusions e SET exclu_par = u.etab FROM uniques u WHERE e.id = u.id;'), 1);
  assert.equal(occurrences(instructions, 'DELETE '), 1);
  assert.equal(occurrences(instructions, '  DELETE FROM exclusions WHERE id = v_exclusion_id;'), 1);
  // Normalisation : type établissement, auteur qui n'est pas un établissement, membre actif d'un seul établissement
  // non supprimé, ni auto-exclusion ni doublon ; décompte en NOTICE, jamais d'exception.
  // Les deux premiers fragments servent aussi au décompte des lignes laissées telles quelles.
  for (const fragment of ["WHERE e.type_exclu_par = 'ETABLISSEMENT'", 'NOT EXISTS (SELECT 1 FROM public.etablissements x WHERE x.id = e.exclu_par)']) {
    assert.equal(occurrences(migration, fragment), 2, `normalisation : « ${fragment} »`);
  }
  for (const fragment of ['pg_catalog.cardinality(m.etablissements) = 1', 'WHERE mb.user_id = e.exclu_par AND mb.actif = true', 'et.supprime_le IS NULL',
    'm.etablissements[1] <> e.exclu_id', 'NOT EXISTS (SELECT 1 FROM public.exclusions d WHERE d.exclu_par = m.etablissements[1] AND d.exclu_id = e.exclu_id)',
    'SELECT DISTINCT ON (c.etab, c.exclu_id)', "RAISE NOTICE 'EXCLUSIONS_NORMALISATION"]) {
    assert.equal(occurrences(migration, fragment), 1, `normalisation : « ${fragment} »`);
  }
  const normalisation = migration.slice(migration.indexOf('$exclusions_normalisation$'), migration.lastIndexOf('$exclusions_normalisation$'));
  assert.equal(occurrences(normalisation, 'RAISE EXCEPTION'), 0, 'la normalisation ne fait jamais échouer le déploiement');
  // Lecture : les trois branches d'avant, plus l'établissement du membre habilité.
  assert.ok(migration.includes(`ALTER POLICY pol_exclusion_select ON public.exclusions
  USING ((exclu_id = (SELECT auth.uid())) OR (exclu_par = (SELECT auth.uid())) OR (SELECT public.est_admin())
    OR (type_exclu_par = 'ETABLISSEMENT' AND exclu_par = (SELECT public.mon_etablissement_id())
        AND (SELECT public.fn_a_permission_etablissement('lecture_candidatures', (SELECT public.mon_etablissement_id()))) IS TRUE));`));
  for (const f of FONCTIONS) {
    const d = definition(migration, f.nom);
    assert.equal(d.entete, f.entete, `${f.nom} : en-tête modifié`);
    assert.equal(md5(d.corps), f.apres, `${f.nom} : corps différent de l'empreinte annoncée`);
    for (const fragment of f.attendus) assert.equal(occurrences(d.corps, fragment), 1, `${f.nom} : « ${fragment} » attendu une fois`);
    assert.equal(occurrences(d.corps, REFUS), 1, `${f.nom} : un seul refus « Accès refusé »`);
    assert.equal(occurrences(migration, `('${f.signature}', '${f.avant}', '${f.apres}')`), 2, `${f.nom} : ligne du préflight et de la post-condition`);
  }
  // Préflight : 20261215130000 doit être appliquée (droit INSERT direct absent).
  assert.ok(migration.includes("IF pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'INSERT')"));
  const etiquettes = [...migration.matchAll(/\$[a-z_]+\$/g)].map(m => m[0]);
  assert.deepEqual([...new Set(etiquettes)].sort(), ['$exclusions_exclure$', '$exclusions_normalisation$', '$exclusions_postcondition$',
    '$exclusions_preflight$', '$exclusions_retirer$']);
  assert.ok(etiquettes.every(e => occurrences(migration, e) === 2), 'chaque étiquette ouvre et ferme une seule fois');
  // Horodatage : après 20261215130000 et seule migration de ce lot.
  assert.ok(VERSION > '20261215130000');
});

test('définitions d\'avant : départ attendu ; seules les lignes prévues changent ; textes aux mêmes lignes', () => {
  // fn_exclure_utilisateur part du corps de 20261215130000 (le LIVE après son déploiement).
  assert.equal(md5(definition(lire(PRECEDENTE), 'fn_exclure_utilisateur').corps), FONCTIONS[0].avant);
  for (const f of FONCTIONS) {
    const avant = definition(lire(`${DOSSIER}/avant/${f.nom}.sql`), f.nom);
    const apres = definition(migration, f.nom);
    assert.equal(avant.etiquette, '$function$', `${f.nom} : définition d'avant au format pg_get_functiondef`);
    assert.equal(md5(avant.corps), f.avant, `${f.nom} : définition d'avant différente de l'empreinte de départ`);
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
  const politiques = lire(`${DOSSIER}/avant/politiques_exclusions.sql`);
  assert.ok(politiques.includes('USING ((exclu_id = (SELECT auth.uid())) OR (exclu_par = (SELECT auth.uid())) OR (SELECT public.est_admin()));'));
  assert.ok(politiques.includes('CREATE POLICY pol_exclusion_insert ON public.exclusions FOR INSERT TO authenticated\n  WITH CHECK (exclu_par = (SELECT auth.uid()));'));
});

test('texte de refus : « Accès refusé » existe déjà pour un défaut de permission d\'établissement (fn_terminer_mission)', () => {
  const dump = lire('supabase/schema/public.sql');
  const terminer = corpsDuDump(dump, 'fn_terminer_mission');
  assert.ok(terminer, 'fn_terminer_mission absente du relevé');
  assert.ok(terminer.includes(`OR public.fn_a_permission_etablissement('missions', v_etablissement_id) IS NOT TRUE THEN
      RETURN ${REFUS};`), 'refus d\'origine introuvable');
  // La fiche des RPC consommées par l'application soignant cite déjà ce texte pour les deux fonctions (garde du lot 4,
  // qui confronte les réponses du relevé à la fiche à chaque re-baseline).
  const fiche = lire('docs/mobile-swift/CONTRATS_RPC_SOIGNANT.md');
  for (const nom of ['fn_exclure_utilisateur', 'fn_retirer_exclusion']) {
    const debut = fiche.indexOf(`## ${nom}\n`);
    const section = fiche.slice(debut, fiche.indexOf('\n## ', debut + 1));
    assert.ok(section.includes("`'Accès refusé'`"), `${nom} : « Accès refusé » absent de la fiche`);
  }
});

test('dump versionné : état d\'après cette migration (re-baseline #1261), ni l\'état d\'avant ni l\'intermédiaire', () => {
  const dump = lire('supabase/schema/public.sql');
  const empreinte = nom => md5(corpsDuDump(dump, nom) ?? '');
  const politique = nom => dump.split('\n').filter(l => l.startsWith(`CREATE POLICY "${nom}" ON "public"."exclusions"`));
  const insertion = politique('pol_exclusion_insert').length;
  const [lecture] = politique('pol_exclusion_select');
  assert.ok(lecture, 'pol_exclusion_select absente du relevé');
  const lectureEtendue = lecture.includes('"mon_etablissement_id"') && lecture.includes("'lecture_candidatures'");
  const droits = dump.split('\n').filter(l => l.includes('ON TABLE "public"."exclusions" TO "authenticated"'));
  const etat = [empreinte('fn_exclure_utilisateur'), empreinte('fn_retirer_exclusion'), insertion, lectureEtendue, droits[0]];
  const admis = {
    AVANT_20261215130000: [FONCTIONS[0].live, FONCTIONS[1].live, 1, false, 'GRANT SELECT,INSERT,DELETE ON TABLE "public"."exclusions" TO "authenticated";'],
    APRES_20261215130000: [FONCTIONS[0].avant, FONCTIONS[1].avant, 1, false, 'GRANT SELECT,DELETE ON TABLE "public"."exclusions" TO "authenticated";'],
    APRES: [FONCTIONS[0].apres, FONCTIONS[1].apres, 0, true, 'GRANT SELECT,DELETE ON TABLE "public"."exclusions" TO "authenticated";'],
  };
  const trouve = Object.entries(admis).find(([, v]) => JSON.stringify(v) === JSON.stringify(etat));
  assert.ok(trouve, `dump incohérent avec les migrations 20261215130000 et ${VERSION} : ${JSON.stringify(etat)}`);
  // Depuis la re-baseline #1261, seul l'état APRES est admis : les deux autres (gardés ci-dessus pour nommer l'état
  // trouvé dans le message) sont des retours en arrière.
  assert.equal(trouve[0], 'APRES', `relevé revenu à l'état ${trouve[0]} : il porte l'état d'après ${VERSION} depuis la re-baseline #1261`);
  assert.equal(droits.length, 1);
});

test('lecteurs : fn_est_exclu et ses voisines comparent déjà exclu_par à l\'établissement (non redéfinies)', () => {
  const dump = lire('supabase/schema/public.sql');
  assert.ok(corpsDuDump(dump, 'fn_est_exclu').includes('WHERE (exclu_par = p_etablissement_id AND exclu_id = p_soignant_id)'));
  assert.ok(corpsDuDump(dump, 'fn_est_exclu_par_etablissement').includes('(exclu_id = auth.uid() AND exclu_par = p_etablissement_id)'));
  assert.ok(corpsDuDump(dump, 'fn_mes_exclusions_recues').includes('LEFT JOIN etablissements et ON e.exclu_par = et.id'));
  // Suppression du compte établissement : par le compte propriétaire (v_uid = établissement), qui couvre les lignes normalisées.
  const suppression = corpsDuDump(dump, 'fn_supprimer_mon_compte_etablissement');
  assert.ok(suppression.includes('SELECT id INTO v_etab_id FROM etablissements WHERE id = v_uid FOR UPDATE;'));
  assert.ok(suppression.includes('DELETE FROM exclusions WHERE exclu_par = v_uid OR exclu_id = v_uid;'));
  for (const nom of ['fn_est_exclu', 'fn_est_exclu_par_etablissement', 'fn_mes_exclusions_recues', 'fn_supprimer_mon_compte_etablissement']) {
    assert.ok(!migration.includes(`FUNCTION public.${nom}(`), `${nom} non redéfinie`);
  }
});

test('écrans : la page établissement lit par l\'établissement ; page soignant, bouton et iOS inchangés', () => {
  const etab = lire('src/pages/ExclusionsEtablissement.tsx');
  assert.ok(etab.includes("import { useEtablissementScope } from '@/hooks/useEtablissementScope';"));
  assert.ok(etab.includes('const { user, etablissementId, resolved } = useEtablissementScope();'));
  assert.match(etab, /\.from\('exclusions'\)\s*\.select\('id, exclu_id, exclu_par, motif, type_exclu_par, cree_le'\)\s*\.eq\('exclu_par', etablissementId\)\s*\.eq\('type_exclu_par', 'ETABLISSEMENT'\)/);
  assert.equal(occurrences(etab, "eq('exclu_par', user.id)"), 0, 'la page établissement ne lit plus par le compte du membre');
  assert.equal(occurrences(etab, "supabase.rpc('fn_retirer_exclusion'"), 1);
  // useEtablissementScope rend l'établissement de fn_get_my_role, c'est-à-dire mon_etablissement_id().
  assert.ok(lire('src/hooks/useEtablissementScope.ts').includes('etablissement_id ?? legacyEtablissementId'));
  assert.ok(corpsDuDump(lire('supabase/schema/public.sql'), 'fn_get_my_role').includes('v_etab_id := public.mon_etablissement_id();'));
  // Soignant : ses propres exclusions, par son compte ; bouton : type fixé par l'écran ; iOS : SOIGNANT seulement.
  assert.match(lire('src/pages/ExclusionsSoignant.tsx'), /\.from\('exclusions'\)\s*\.select\('id, exclu_id, exclu_par, motif, type_exclu_par, cree_le'\)\s*\.eq\('exclu_par', user\.id\)/);
  assert.match(lire('src/components/BoutonExclusion.tsx'), /p_type: typeExcluPar,/);
  assert.match(lire('ios-native/Packages/JoleneCore/Sources/JoleneCore/Models/Exclusions.swift'), /public static let typeAuteur = "SOIGNANT"/);
  // Recette à réponses simulées : la page d'un membre lit par l'identifiant de son établissement.
  const recette = lire('e2e/recette-complete-etablissement.spec.ts');
  assert.ok(recette.includes("test('exclusions : un membre de l’équipe lit les exclusions de son établissement et voit le refus du retrait'"));
  assert.ok(recette.includes("expect(l.get('exclu_par')).toBe(`eq.${etabDuMembre}`);"));
});

test('câblage : test statique et banc lancés par validate-pr, dump d\'avant épinglé', () => {
  const ci = lire('.github/workflows/validate-pr.yml');
  assert.equal(occurrences(ci, 'node --test tests/node/exclusions-auteur-etablissement.node.mjs'), 1);
  assert.equal(occurrences(ci, `PGDATABASE=exclusions_auteur_banc node --test ${BANC}`), 1);
  assert.equal(occurrences(ci, "psql -X -v ON_ERROR_STOP=1 -c 'CREATE DATABASE exclusions_auteur_banc'"), 1);
  const epingle = /export const DUMP_AVANT_CONTROLES_ACCES = Object\.freeze\(\{\s*commit: '([0-9a-f]{40})'/.exec(lire('tests/postgres/schema-avant-migration.mjs'));
  assert.ok(epingle);
  // Le commit du dump est récupéré par l'étape du banc de 20261215130000, placée avant celle-ci dans le même job.
  const recuperation = ci.indexOf(`git fetch --no-tags --depth=1 origin ${epingle[1]}`);
  assert.ok(recuperation > 0 && recuperation < ci.indexOf(`PGDATABASE=exclusions_auteur_banc node --test ${BANC}`));
  const banc = lire(BANC);
  assert.ok(banc.includes(`export const MIGRATION = '${MIGRATION}';`));
  assert.ok(banc.includes(`export const MIGRATION_PRECEDENTE = '${PRECEDENTE}';`));
  assert.ok(banc.includes('DUMP_AVANT_CONTROLES_ACCES'));
  for (const f of FONCTIONS) assert.ok(banc.includes(`avant: '${f.avant}', apres: '${f.apres}'`), `${f.nom} : empreintes du banc`);
});
