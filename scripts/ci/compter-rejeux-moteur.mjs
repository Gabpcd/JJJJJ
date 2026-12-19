#!/usr/bin/env node
/**
 * Décompte des rejeux du moteur dans le rapport JSON d'un lot de la recette simulée.
 *
 * `e2e/recette-complete-prechargement-reprise.spec.ts` rejoue une fois, par test, le rechargement
 * que WebKit sous Linux ne mène pas, et le consigne par une annotation « rejeu-moteur ». La seconde
 * forme de cette tolérance ne repose pas sur un texte du moteur, mais sur une absence d'événement :
 * une garde qui se déclencherait à chaque test laisserait tous les tests verts. Ce décompte est son
 * seul témoin. Ce script le rend lisible (une ligne au journal, le détail au résumé du job, un
 * avertissement par rejeu) et borné (échec du lot au-delà du maximum).
 *
 * Maximum par défaut, 2 par lot : un lot ne contient cette spec qu'une fois, soit six tests. Trois
 * rejeux dans un lot signalent une garde qui se déclenche à tort ou un moteur en panne durable.
 *
 * Où Playwright 1.58.2 range une annotation ajoutée pendant le test (lu dans un vrai rapport et
 * dans `runner/dispatcher.js`) : aux deux niveaux, celui du résultat (`results[].annotations`) et
 * celui du test (`tests[].annotations`, copie des annotations du dernier résultat). Pour ne pas
 * compter deux fois, chaque test vaut le plus grand des deux décomptes : la somme de ses résultats
 * ou son propre niveau, pour un rapport qui ne remplirait que celui-là.
 *
 * Rapport absent ou illisible : une ligne d'information et code 0. L'étape de tests a alors échoué
 * avant d'écrire son rapport et le job est déjà rouge. Le cas où elle réussirait sans rapport est
 * fermé avant la CI : `tests/node/compter-rejeux-moteur.node.mjs` lie le chemin lu par l'étape à
 * celui que la configuration de la recette écrit.
 *
 * Usage : node scripts/ci/compter-rejeux-moteur.mjs <chemin de results.json> [--max N]
 * Codes : 0 décompte dans la borne (ou rapport absent), 1 maximum dépassé, 2 arguments invalides.
 */
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const TYPE_ANNOTATION = 'rejeu-moteur';
export const MAXIMUM_PAR_LOT = 2;
export const SPEC = 'e2e/recette-complete-prechargement-reprise.spec.ts';

const rejeuxParmi = annotations => (Array.isArray(annotations) ? annotations : [])
  .filter(annotation => annotation?.type === TYPE_ANNOTATION)
  .map(annotation => String(annotation.description ?? ''));

/**
 * Lit un rapport JSON de Playwright déjà analysé.
 * @returns {{ tests: number, rejeux: { projet: string, fichier: string, titre: string, description: string }[] }}
 */
export function compterRejeux(rapport) {
  if (!rapport || typeof rapport !== 'object' || !Array.isArray(rapport.suites)) {
    throw new Error('ce n\'est pas un rapport JSON de Playwright (suites absentes)');
  }
  let tests = 0;
  const rejeux = [];
  const parcourir = suite => {
    for (const spec of suite?.specs ?? []) {
      for (const test of spec?.tests ?? []) {
        tests += 1;
        const parResultat = (test?.results ?? []).flatMap(resultat => rejeuxParmi(resultat?.annotations));
        const auNiveauDuTest = rejeuxParmi(test?.annotations);
        for (const description of parResultat.length >= auNiveauDuTest.length ? parResultat : auNiveauDuTest) {
          rejeux.push({ projet: String(test?.projectName ?? ''), fichier: String(spec?.file ?? suite?.file ?? ''),
            titre: String(spec?.title ?? ''), description });
        }
      }
    }
    for (const enfant of suite?.suites ?? []) parcourir(enfant);
  };
  for (const suite of rapport.suites) parcourir(suite);
  return { tests, rejeux };
}

// Données d'une commande de workflow GitHub, puis d'une cellule de tableau Markdown.
const pourCommande = texte => String(texte).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const pourCellule = texte => String(texte).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const nombreDeTests = n => `${n} test${n > 1 ? 's' : ''}`;

export function lireArguments(argv) {
  let chemin;
  let max = MAXIMUM_PAR_LOT;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--max') {
      const valeur = argv[i += 1];
      if (!/^\d+$/.test(valeur ?? '')) throw new Error('--max attend un nombre entier positif ou nul');
      max = Number(valeur);
    } else if (argv[i].startsWith('--')) {
      throw new Error(`option inconnue : ${argv[i]}`);
    } else if (chemin === undefined) {
      chemin = argv[i];
    } else {
      throw new Error('un seul rapport à la fois');
    }
  }
  if (!chemin) throw new Error('chemin du rapport manquant');
  return { chemin, max };
}

/** @returns {number} le code de sortie */
export function main(argv = process.argv.slice(2), env = process.env, ecrire = ligne => console.log(ligne)) {
  let chemin;
  let max;
  try {
    ({ chemin, max } = lireArguments(argv));
  } catch (erreur) {
    ecrire(`${TYPE_ANNOTATION} : ${erreur.message}. Usage : node scripts/ci/compter-rejeux-moteur.mjs <chemin de results.json> [--max N]`);
    return 2;
  }
  let texte;
  try {
    texte = readFileSync(chemin, 'utf8');
  } catch {
    ecrire(`${TYPE_ANNOTATION} : rapport absent (${chemin}), rien à compter : l'étape de tests ne l'a pas écrit.`);
    return 0;
  }
  let decompte;
  try {
    decompte = compterRejeux(JSON.parse(texte));
  } catch (erreur) {
    ecrire(`${TYPE_ANNOTATION} : rapport illisible (${chemin}), rien à compter : ${String(erreur.message).split('\n')[0]}.`);
    return 0;
  }
  const { tests, rejeux } = decompte;
  const bilan = `${TYPE_ANNOTATION} : ${rejeux.length} sur ${nombreDeTests(tests)}`;
  const depasse = rejeux.length > max;
  const refus = `${bilan}, maximum ${max} par lot. Une garde se déclenche à tort ou le moteur est en panne durable : `
    + `lire le commentaire d'en-tête de ${SPEC} avant de relancer.`;
  ecrire(bilan);
  for (const rejeu of rejeux) {
    ecrire(`::warning::${pourCommande(`${TYPE_ANNOTATION} — [${rejeu.projet}] ${rejeu.fichier} › ${rejeu.titre} : ${rejeu.description}`)}`);
  }
  if (depasse) ecrire(`::error::${pourCommande(refus)}`);
  if (env.GITHUB_STEP_SUMMARY) {
    const lignes = [`**${bilan}** (maximum ${max} par lot)`];
    if (rejeux.length) {
      lignes.push('', '| Format | Test | Rejeu |', '|---|---|---|',
        ...rejeux.map(rejeu => `| ${pourCellule(rejeu.projet)} | ${pourCellule(`${rejeu.fichier} › ${rejeu.titre}`)} | ${pourCellule(rejeu.description)} |`));
    }
    if (depasse) lignes.push('', refus);
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${lignes.join('\n')}\n`);
    } catch (erreur) {
      // Le journal porte déjà le décompte : un résumé non écrit ne change pas le verdict.
      ecrire(`${TYPE_ANNOTATION} : résumé du job non écrit (${String(erreur.message).split('\n')[0]}).`);
    }
  }
  return depasse ? 1 : 0;
}

const lanceDirectement = () => {
  try {
    return Boolean(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
};
if (lanceDirectement()) process.exitCode = main();
