#!/usr/bin/env node
// Clé SECRÈTE « default » du projet Supabase pour la CI de production
// (deploy-supabase.yml, playwright-e2e.yml, apns-probe.yml).
//
// Plan : docs/MIGRATION_CLES_API_SUPABASE.md (§ 3, lot D). La CI ne lit plus de clé
// legacy (`service_role`) ni le secret GitHub de service : la clé est demandée à
// l'API de gestion avec le jeton SUPABASE_ACCESS_TOKEN, choisie par la règle unique
// de scripts/ci/cles-api-supabase.mjs (type `secret`, nom `default`, active, unique,
// au bon format), masquée, puis remise au job.
//
// Usage (une seule destination par appel, noms fermés) :
//   --env SUPABASE_SERVICE_ROLE_KEY   écrit dans GITHUB_ENV : toutes les étapes
//                                     suivantes du job la reçoivent (nom que lisent
//                                     les tests Playwright ; la valeur est la clé secrète) ;
//   --output cle_secrete              écrit dans GITHUB_OUTPUT : seules les étapes
//                                     qui la demandent par `steps.<id>.outputs.cle_secrete`
//                                     la reçoivent.
//
// Les journaux Actions du dépôt sont publics. Ce script n'imprime que des libellés
// fixes écrits ici, complétés au plus d'entiers (code HTTP, numéro de tentative,
// nombre de clés par type) : jamais une valeur de clé, le jeton, la référence du
// projet, un message d'exception ni un extrait de réponse. La seule ligne qui porte
// la clé est `::add-mask::`, que le runner consomme sans l'afficher.

import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { choisirClesSupabase, decompterClesSupabase } from './cles-api-supabase.mjs';

const API_DE_GESTION = 'https://api.supabase.com/v1/projects';

/** Destinations admises : fichier du runner et noms fermés. */
export const DESTINATIONS = Object.freeze({
  '--env': Object.freeze({ fichier: 'GITHUB_ENV', noms: Object.freeze(['SUPABASE_SERVICE_ROLE_KEY']) }),
  '--output': Object.freeze({ fichier: 'GITHUB_OUTPUT', noms: Object.freeze(['cle_secrete']) }),
});

/**
 * Attentes entre deux lectures quand l'API de gestion est passagèrement
 * indisponible : quatre tentatives au plus, cinquante secondes d'attente en tout.
 */
export const DELAIS_ENTRE_TENTATIVES_MS = Object.freeze([5_000, 15_000, 30_000]);

export class EchecResolution extends Error {
  constructor(libelle, { passager = false } = {}) {
    super(libelle);
    this.libelle = libelle;
    this.passager = passager;
  }
}

const echec = (libelle, options) => { throw new EchecResolution(libelle, options); };

const STATUTS_PASSAGERS = new Set([408, 425, 429]);

async function lireUneFois({ ref, token, fetcher }) {
  let reponse;
  try {
    // `reveal=true` : sans lui, la clé secrète revient masquée et ne sert à rien.
    reponse = await fetcher(`${API_DE_GESTION}/${ref}/api-keys?reveal=true`, {
      headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
  } catch {
    echec('API de gestion Supabase injoignable (réseau ou délai de 30 s)', { passager: true });
  }
  if (!reponse.ok) {
    const statut = Number.isInteger(reponse.status) ? reponse.status : 0;
    if (statut === 401) {
      echec('HTTP 401 : jeton SUPABASE_ACCESS_TOKEN refusé (expiré ou révoqué), à renouveler dans Supabase (Account, Access Tokens)');
    }
    if (statut === 403) echec('HTTP 403 : jeton SUPABASE_ACCESS_TOKEN sans droit de lire les clés de ce projet');
    if (statut === 404) echec('HTTP 404 : projet inconnu de l’API de gestion (SUPABASE_PROJECT_REF à vérifier)');
    echec(`HTTP ${statut} de l’API de gestion`, { passager: STATUTS_PASSAGERS.has(statut) || statut >= 500 || statut === 0 });
  }
  let corps;
  try {
    corps = await reponse.json();
  } catch {
    echec('réponse illisible de l’API de gestion', { passager: true });
  }
  if (!Array.isArray(corps)) echec('réponse inattendue de l’API de gestion (pas une liste de clés)');
  return corps;
}

/**
 * Lit la liste des clés du projet. Une indisponibilité passagère (réseau, délai,
 * 408, 425, 429, 5xx, corps illisible) est retentée après chaque délai ; un refus
 * durable (401, 403, 404, autre 4xx, corps qui n'est pas une liste) arrête aussitôt.
 */
export async function lireClesDuProjet({ ref, token, fetcher, attendre, journal, delais = DELAIS_ENTRE_TENTATIVES_MS }) {
  const total = delais.length + 1;
  for (let tentative = 1; ; tentative += 1) {
    try {
      return await lireUneFois({ ref, token, fetcher });
    } catch (erreur) {
      const connu = erreur instanceof EchecResolution ? erreur : new EchecResolution('erreur interne de la lecture des clés');
      if (!connu.passager) throw connu;
      if (tentative >= total) echec(`${connu.libelle}, ${total} tentatives sans succès`);
      const delai = delais[tentative - 1];
      journal(`::warning::Clés du projet non lues (tentative ${tentative}/${total} : ${connu.libelle}) ; nouvel essai dans ${Math.round(delai / 1000)} s.`);
      await attendre(delai);
    }
  }
}

/**
 * Résout la clé secrète « default », la masque puis l'écrit dans la destination
 * demandée. Rejette avec un `EchecResolution` (libellé publiable) sans rien écrire
 * dès que la clé n'est pas établie ; une clé legacy n'est jamais retenue.
 */
export async function resoudreCleSecrete({
  argv = [],
  env = {},
  fetcher = (...args) => globalThis.fetch(...args),
  attendre = ms => new Promise(suite => setTimeout(suite, ms)),
  ecrire = appendFileSync,
  journal = ligne => console.log(ligne),
  delais = DELAIS_ENTRE_TENTATIVES_MS,
} = {}) {
  const [option, nom, ...reste] = argv;
  const destination = Object.hasOwn(DESTINATIONS, option ?? '') ? DESTINATIONS[option] : null;
  if (!destination || reste.length > 0 || !destination.noms.includes(nom)) {
    echec('usage : --env SUPABASE_SERVICE_ROLE_KEY ou --output cle_secrete');
  }
  const ref = typeof env.SUPABASE_PROJECT_REF === 'string' ? env.SUPABASE_PROJECT_REF.trim() : '';
  if (!/^[a-z]{20}$/.test(ref)) echec('SUPABASE_PROJECT_REF absent ou mal formé');
  const token = typeof env.SUPABASE_ACCESS_TOKEN === 'string' ? env.SUPABASE_ACCESS_TOKEN.trim() : '';
  if (!token) echec('secret SUPABASE_ACCESS_TOKEN absent');
  const fichier = env[destination.fichier];
  if (typeof fichier !== 'string' || !fichier) echec(`fichier ${destination.fichier} absent`);

  const cles = await lireClesDuProjet({ ref, token, fetcher, attendre, journal, delais });
  const { secret } = choisirClesSupabase(cles);
  if (!secret) {
    // Seuls des compteurs par type connu sont publiés, jamais un nom ni une valeur de clé.
    const n = decompterClesSupabase(cles);
    if (n.secret === 0 && n.legacy > 0) {
      echec(`aucune clé secrète sur le projet, seules des clés legacy sont listées (legacy ${n.legacy}, publishable ${n.publishable}) : la CI ne retient plus de clé legacy (docs/MIGRATION_CLES_API_SUPABASE.md, lot D). Créer la clé secrète « default » (Settings, API Keys, Publishable and secret API keys)`);
    }
    echec(`clé secrète « default » absente, désactivée, en double ou illisible (reçues : legacy ${n.legacy}, publishable ${n.publishable}, secret ${n.secret}, autre ${n.autre}, dont désactivées ${n.desactivees}). Créer ou réactiver la clé secrète « default » (Settings, API Keys, Publishable and secret API keys)`);
  }

  // Masquée avant tout autre usage : rien de ce qui suit ne peut l'afficher.
  journal(`::add-mask::${secret}`);
  try {
    ecrire(fichier, `${nom}=${secret}\n`);
  } catch {
    echec(`écriture de ${destination.fichier} impossible`);
  }
  journal('Clé secrète « default » du projet résolue par l’API de gestion (valeur masquée) ; aucune clé legacy retenue.');
  return { fichier: destination.fichier, nom };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  resoudreCleSecrete({ argv: process.argv.slice(2), env: process.env }).catch((erreur) => {
    // Une erreur de transport, d'analyse ou de fichier peut porter un extrait de réponse :
    // seul un libellé fixe écrit ci-dessus est imprimé, jamais un autre message ni une pile.
    const libelle = erreur instanceof EchecResolution ? erreur.libelle : 'erreur interne';
    console.log(`::error::CLE_SECRETE_SUPABASE_NON_RESOLUE : ${libelle}`);
    process.exitCode = 1;
  });
}
