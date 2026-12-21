#!/usr/bin/env node
// Clés d'API legacy (`anon`, `service_role`) du projet Supabase de production :
// lire leur état, les désactiver, les réactiver. Lancé par cles-legacy-supabase.yml.
//
// Plan : docs/MIGRATION_CLES_API_SUPABASE.md (§ 3, lot F ; § 4, retour arrière).
// L'appel passe par l'API de gestion avec le jeton SUPABASE_ACCESS_TOKEN, déjà
// secret des workflows du lot D : personne n'ouvre de session dans le Dashboard et
// aucune clé d'API n'est lue. Supabase documente cette désactivation comme
// réversible ; les clés réactivées gardent leur valeur.
//
// Configuration (variables d'environnement) :
//   SUPABASE_ACCESS_TOKEN  jeton de l'API de gestion ;
//   SUPABASE_PROJECT_REF   référence du projet ;
//   ACTION                 `etat` (lecture seule, défaut), `desactiver` ou `reactiver` ;
//   CONFIRMATION           phrase à recopier pour `desactiver` ou `reactiver` ;
//   GITHUB_REF             un changement d'état n'est admis que depuis `refs/heads/main` ;
//   GITHUB_RUN_ATTEMPT     un changement d'état n'est admis qu'au premier essai du run :
//                          relancer un ancien run rejouerait sa phrase sans nouvelle saisie.
//
// La branche et l'essai sont des garde-fous contre l'erreur, pas un contrôle d'accès :
// qui peut écrire dans le dépôt peut déjà se servir du jeton par un autre workflow.
//
// Les journaux Actions du dépôt sont publics. Ce script n'imprime que des libellés
// fixes écrits ici, complétés au plus d'entiers (code HTTP, numéro de tentative) :
// jamais le jeton, la référence du projet, un message d'exception, une saisie ni un
// extrait de réponse. De la réponse, seul le booléen `enabled` est lu. (Le runner, lui,
// recopie les variables non secrètes de l'étape : ne rien saisir d'autre que la phrase.)

import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const API_DE_GESTION = 'https://api.supabase.com/v1/projects';

/** Phrase à recopier pour chaque changement d'état : un lancement distrait ne change rien. */
export const PHRASES = Object.freeze({
  desactiver: 'DESACTIVER-CLES-LEGACY',
  reactiver: 'REACTIVER-CLES-LEGACY',
});

export const ACTIONS = Object.freeze(['etat', 'desactiver', 'reactiver']);

/** Seule branche d'où un changement d'état est admis. */
export const BRANCHE_ADMISE = 'refs/heads/main';

/** Délai accordé à chaque appel à l'API de gestion. */
export const DELAI_APPEL_MS = 30_000;

/**
 * Attentes entre deux essais quand l'API de gestion est passagèrement indisponible :
 * quatre essais au plus par appel, cinquante secondes d'attente en tout.
 */
export const DELAIS_ENTRE_TENTATIVES_MS = Object.freeze([5_000, 15_000, 30_000]);

/**
 * Attentes entre deux relectures après un changement accepté : trois relectures au
 * plus, pour laisser à l'API le temps de rendre l'état qu'elle vient de poser.
 */
export const DELAIS_DE_RELECTURE_MS = Object.freeze([2_000, 5_000]);

export class EchecClesLegacy extends Error {
  constructor(libelle, { passager = false, sansCertitude = false } = {}) {
    super(libelle);
    this.libelle = libelle;
    this.passager = passager;
    // Au moins un essai est resté sans réponse exploitable : l'appel a pu aboutir sans
    // qu'on le sache (essais épuisés, ou refus net arrivé après un essai sans réponse).
    this.sansCertitude = sansCertitude;
  }
}

const echec = (libelle, options) => { throw new EchecClesLegacy(libelle, options); };

const STATUTS_PASSAGERS = new Set([408, 425, 429]);

const libelleEtat = actives => (actives ? 'actives' : 'désactivées');

async function appelerUneFois({ ref, token, fetcher, cible }) {
  const lecture = cible === undefined;
  const url = `${API_DE_GESTION}/${ref}/api-keys/legacy${lecture ? '' : `?enabled=${cible ? 'true' : 'false'}`}`;
  let reponse;
  try {
    reponse = await fetcher(url, {
      method: lecture ? 'GET' : 'PUT',
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(DELAI_APPEL_MS),
    });
  } catch {
    echec('API de gestion Supabase injoignable (réseau ou délai de 30 s)', { passager: true });
  }
  if (!reponse.ok) {
    const statut = Number.isInteger(reponse.status) ? reponse.status : 0;
    if (statut === 401) {
      echec('HTTP 401 : jeton SUPABASE_ACCESS_TOKEN refusé (expiré ou révoqué), à renouveler dans Supabase (Account, Access Tokens)');
    }
    if (statut === 403) {
      echec(lecture
        ? 'HTTP 403 : jeton SUPABASE_ACCESS_TOKEN sans droit de lire l’état des clés legacy de ce projet'
        : 'HTTP 403 : jeton SUPABASE_ACCESS_TOKEN sans droit de changer l’état des clés legacy de ce projet');
    }
    if (statut === 404) {
      echec('HTTP 404 : projet inconnu de l’API de gestion, ou point d’accès retiré par Supabase (passer alors par le Dashboard, Settings, API Keys)');
    }
    echec(`HTTP ${statut} de l’API de gestion`, { passager: STATUTS_PASSAGERS.has(statut) || statut >= 500 || statut === 0 });
  }
  // Un changement accepté n'est jugé que par la relecture qui suit : son corps n'est pas lu.
  if (!lecture) return cible;
  let corps;
  try {
    corps = await reponse.json();
  } catch {
    echec('réponse illisible de l’API de gestion', { passager: true });
  }
  if (corps === null || typeof corps !== 'object' || typeof corps.enabled !== 'boolean') {
    echec('réponse inattendue de l’API de gestion (pas de booléen `enabled`)');
  }
  return corps.enabled;
}

/**
 * Lit l'état (sans `cible`) et le rend, ou le pose (`cible` booléen). Une
 * indisponibilité passagère (réseau, délai, 408, 425, 429, 5xx, corps illisible) est
 * retentée après chaque délai ; un refus durable arrête aussitôt. Poser un état est
 * idempotent : le rejouer ne change rien de plus.
 */
export async function appelerClesLegacy({ ref, token, fetcher, attendre, journal, cible, delais = DELAIS_ENTRE_TENTATIVES_MS }) {
  const total = delais.length + 1;
  for (let tentative = 1; ; tentative += 1) {
    try {
      return await appelerUneFois({ ref, token, fetcher, cible });
    } catch (erreur) {
      const connu = erreur instanceof EchecClesLegacy ? erreur : new EchecClesLegacy('erreur interne de l’appel à l’API de gestion');
      if (!connu.passager) {
        // Refus net au premier essai : rien n'est parti. Après un essai resté sans
        // réponse, le même refus ne dit plus si cet essai-là avait abouti.
        connu.sansCertitude = tentative > 1;
        throw connu;
      }
      if (tentative >= total) echec(`${connu.libelle}, ${total} tentatives sans succès`, { sansCertitude: true });
      const delai = delais[tentative - 1];
      journal(`::warning::Clés legacy : appel non abouti (tentative ${tentative}/${total} : ${connu.libelle}) ; nouvel essai dans ${Math.round(delai / 1000)} s.`);
      await attendre(delai);
    }
  }
}

/**
 * Exécute l'action demandée. Rend `{ action, avant, apres, change }` (booléens :
 * clés actives ou non). Rejette avec un `EchecClesLegacy` (libellé publiable) dès
 * qu'une condition manque ; aucun changement n'est demandé avant que l'action, la
 * phrase, la branche, l'essai et l'état de départ aient été établis. Un changement
 * refusé net dès son premier essai n'a rien changé, et l'échec porte le motif du refus.
 * Dans tous les autres cas, l'échec dit l'état relu, ou dit qu'il est incertain.
 */
export async function gererClesLegacy({
  env = {},
  fetcher = (...args) => globalThis.fetch(...args),
  attendre = ms => new Promise(suite => setTimeout(suite, ms)),
  ecrire = appendFileSync,
  journal = ligne => console.log(ligne),
  delais = DELAIS_ENTRE_TENTATIVES_MS,
  delaisDeRelecture = DELAIS_DE_RELECTURE_MS,
} = {}) {
  const action = String(env.ACTION ?? '').trim() || 'etat';
  if (!ACTIONS.includes(action)) echec('ACTION inconnue : attendu `etat`, `desactiver` ou `reactiver`');

  const changement = action !== 'etat';
  if (changement) {
    if (String(env.CONFIRMATION ?? '').trim() !== PHRASES[action]) {
      echec(`confirmation absente ou différente : pour \`${action}\`, recopier ${PHRASES[action]}`);
    }
    if (String(env.GITHUB_REF ?? '') !== BRANCHE_ADMISE) {
      echec('un changement d’état des clés legacy ne se lance que depuis la branche main');
    }
    if (String(env.GITHUB_RUN_ATTEMPT ?? '').trim() !== '1') {
      echec('un changement d’état des clés legacy ne se rejoue pas : lancer un nouveau run, avec sa phrase');
    }
  }

  const ref = String(env.SUPABASE_PROJECT_REF ?? '').trim();
  if (!ref) echec('SUPABASE_PROJECT_REF absent');
  if (!/^[a-z]{20}$/.test(ref)) echec('SUPABASE_PROJECT_REF inattendu : 20 lettres minuscules attendues');
  const token = String(env.SUPABASE_ACCESS_TOKEN ?? '').trim();
  if (!token) echec('SUPABASE_ACCESS_TOKEN absent');

  const appel = cible => appelerClesLegacy({ ref, token, fetcher, attendre, journal, cible, delais });

  const avant = await appel();
  journal(`::notice::Clés legacy avant : ${libelleEtat(avant)}.`);

  let apres = avant;
  let change = false;
  if (changement) {
    const cible = action === 'reactiver';
    if (avant === cible) {
      journal(`::notice::Rien à faire : les clés legacy sont déjà ${libelleEtat(cible)}.`);
    } else {
      let envoiSansCertitude = null;
      try {
        await appel(cible);
      } catch (erreur) {
        // Refus net dès le premier essai (401, 403, 404, autre 4xx) : rien n'a été changé, l'erreur le dit.
        if (!(erreur instanceof EchecClesLegacy) || !erreur.sansCertitude) throw erreur;
        // Un essai au moins est resté sans réponse : le changement a pu être appliqué. Seule la relecture le dira.
        envoiSansCertitude = erreur.libelle;
        journal('::warning::Changement envoyé sans réponse exploitable de l’API de gestion ; l’état est relu.');
      }
      // L'état n'est tenu pour acquis que relu : la réponse du changement ne suffit pas.
      try {
        for (let relecture = 0; ; relecture += 1) {
          apres = await appel();
          if (apres === cible || relecture >= delaisDeRelecture.length) break;
          await attendre(delaisDeRelecture[relecture]);
        }
      } catch (erreur) {
        const cause = erreur instanceof EchecClesLegacy ? erreur.libelle : 'erreur interne de la relecture';
        echec(`état incertain : le changement a été envoyé mais l’état n’a pas pu être relu (${cause}) ; relancer ce workflow avec \`etat\``);
      }
      if (apres !== cible) {
        echec(envoiSansCertitude
          ? `changement non abouti (${envoiSansCertitude}) : les clés legacy sont restées ${libelleEtat(apres)}`
          : `état relu différent de l’état demandé : les clés legacy sont ${libelleEtat(apres)}`);
      }
      change = true;
      journal(`::notice::Clés legacy après : ${libelleEtat(apres)}.`);
    }
  }

  const resume = env.GITHUB_STEP_SUMMARY;
  if (resume) {
    const lignes = [
      '## Clés d’API legacy (`anon`, `service_role`) du projet de production',
      '',
      '| Action | Avant | Après | Changement |',
      '|---|---|---|---|',
      `| ${action} | ${libelleEtat(avant)} | ${libelleEtat(apres)} | ${change ? 'oui' : 'non'} |`,
      '',
      change && !apres
        ? 'Retour arrière : relancer ce workflow avec `reactiver` et la phrase REACTIVER-CLES-LEGACY. Les clés réactivées gardent leur valeur.'
        : 'Procédure et contrôles : `docs/MIGRATION_CLES_API_SUPABASE.md`, lot F.',
      '',
    ];
    try {
      ecrire(resume, `${lignes.join('\n')}\n`);
    } catch {
      // Le résumé est un confort : l'état a déjà été écrit au journal par les notices.
      journal('::warning::Résumé du job non écrit.');
    }
  }

  return { action, avant, apres, change };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  gererClesLegacy({ env: process.env }).catch((erreur) => {
    const libelle = erreur instanceof EchecClesLegacy ? erreur.libelle : 'erreur interne du script';
    console.log(`::error::CLES_LEGACY_SUPABASE_NON_TRAITE : ${libelle}`);
    process.exitCode = 1;
  });
}
