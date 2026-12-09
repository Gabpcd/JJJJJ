import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { choisirClesSupabase, decompterClesSupabase } from './cles-api-supabase.mjs';

// Les journaux Actions sont publics. Chaque échec ne publie qu'un libellé fixe écrit ici,
// au plus complété d'entiers (code HTTP, nombre de clés) ou d'un statut de projet pris
// dans la liste fermée ci-dessous : jamais un message d'exception, un extrait de réponse,
// une URL ni une pile.
class StagingEnvError extends Error {
  constructor(libelle) {
    super(libelle);
    this.libelle = libelle;
  }
}

const echec = libelle => { throw new StagingEnvError(libelle); };

// Statuts documentés de l'API de gestion ; tout autre texte est publié comme « inconnu ».
const STATUTS_PROJET = new Set(['ACTIVE_HEALTHY', 'ACTIVE_UNHEALTHY', 'COMING_UP', 'GOING_DOWN', 'INACTIVE', 'INIT_FAILED',
  'REMOVED', 'RESTARTING', 'UNKNOWN', 'UPGRADING', 'PAUSING', 'PAUSE_FAILED', 'RESTORING', 'RESTORE_FAILED', 'RESIZING']);
const STATUTS_EN_PAUSE = new Set(['INACTIVE', 'PAUSING', 'PAUSE_FAILED']);

export async function main() {
// Une seule destination autorisée : aucune charge ni fixture sur production.
const ref = process.env.STAGING_SUPABASE_PROJECT_REF;
if (ref !== 'mejpriaetwgtcstbgfid') echec('secret STAGING_SUPABASE_PROJECT_REF absent ou différent du staging Jolene');
const token = process.env.STAGING_SUPABASE_ACCESS_TOKEN;
if (!token) echec('secret STAGING_SUPABASE_ACCESS_TOKEN absent');
if (!process.env.GITHUB_ENV) echec('fichier GITHUB_ENV absent');

const lire = async (chemin) => {
  let response;
  try {
    response = await fetch(`https://api.supabase.com/v1/projects/${ref}${chemin}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000),
    });
  } catch {
    echec('API de gestion Supabase injoignable (réseau ou délai de 30 s)');
  }
  if (!response.ok) {
    const status = Number.isInteger(response.status) ? response.status : 0;
    if (status === 401) {
      echec('HTTP 401 : jeton STAGING_SUPABASE_ACCESS_TOKEN refusé (expiré ou révoqué), à renouveler dans Supabase (Account, Access Tokens)');
    }
    if (status === 403) echec('HTTP 403 : jeton STAGING_SUPABASE_ACCESS_TOKEN sans droit sur le projet staging');
    echec(`HTTP ${status}`);
  }
  try {
    return await response.json();
  } catch {
    echec('réponse illisible');
  }
};

// Un projet en pause ne sert ni Auth, ni PostgREST, ni les edge functions : son hôte
// ne résout même plus. Le dire avant de chercher des clés évite un faux diagnostic.
const projet = await lire('');
if (!projet || typeof projet !== 'object' || Array.isArray(projet)) echec('réponse inattendue (pas un projet)');
// ACTIVE_UNHEALTHY : un service secondaire est signalé en mauvaise santé, mais Auth et
// PostgREST peuvent répondre ; l'ancien script ne bloquait pas ce cas. On le signale et on poursuit.
if (projet.status === 'ACTIVE_UNHEALTHY') {
  console.log('::warning::Projet staging signalé ACTIVE_UNHEALTHY par Supabase : poursuite, un échec suivant peut en venir.');
} else if (projet.status !== 'ACTIVE_HEALTHY') {
  const statut = STATUTS_PROJET.has(projet.status) ? projet.status : 'inconnu';
  if (STATUTS_EN_PAUSE.has(statut)) {
    echec(`projet staging en pause (statut ${statut}) : le restaurer (Dashboard Supabase, projet staging, Restore project) puis relancer le job`);
  }
  echec(`projet staging indisponible (statut ${statut}, attendu ACTIVE_HEALTHY)`);
}

// `reveal=true` : sans lui, la clé secret revient masquée et ne sert à rien.
const keys = await lire('/api-keys?reveal=true');
if (!Array.isArray(keys)) echec('réponse inattendue (pas une liste de clés)');
const { publishable, secret } = choisirClesSupabase(keys);
if (!publishable || !secret) {
  // Seuls des compteurs par type connu sont publiés, jamais un nom ni une valeur de clé.
  const n = decompterClesSupabase(keys);
  echec(`clés publishable ou secret « default » absentes, désactivées ou illisibles sur le projet staging (publishable : ${publishable ? 'oui' : 'non'}, secret : ${secret ? 'oui' : 'non'} ; reçues : legacy ${n.legacy}, publishable ${n.publishable}, secret ${n.secret}, autre ${n.autre}, dont désactivées ${n.desactivees}). Créer ou réactiver les clés « default » du staging (Settings, API Keys, Publishable and secret API keys)`);
}
const vars = {
  STAGING_SUPABASE_URL: `https://${ref}.supabase.co`,
  // Clé publishable : en-tête apikey des appels publics et des sessions utilisateur.
  STAGING_SUPABASE_PUBLISHABLE_KEY: publishable,
  // Clé secret : en-tête apikey des appels d'administration, jamais un Bearer.
  STAGING_SUPABASE_SECRET_KEY: secret,
};
for (const [name, value] of Object.entries(vars)) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) echec(`valeur de ${name} invalide`);
  if (name !== 'STAGING_SUPABASE_URL') console.log(`::add-mask::${value}`);
  try {
    appendFileSync(process.env.GITHUB_ENV, `${name}=${value}\n`);
  } catch {
    echec('écriture de GITHUB_ENV impossible');
  }
}
console.log('Accès staging résolus (clés publishable et secret) ; production exclue.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    // Parsing, transport and filesystem errors can contain response excerpts.
    // Only the fixed labels written above are printed, never another error's message, cause or stack.
    console.error(error instanceof StagingEnvError
      ? `STAGING_API_ENV_FAILED : ${error.libelle}`
      : 'STAGING_API_ENV_FAILED');
    process.exitCode = 1;
  });
}
