import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Les journaux Actions sont publics. Chaque échec ne publie qu'un libellé fixe écrit ici,
// au plus complété d'entiers (code HTTP, nombre de clés) : jamais un message d'exception,
// un extrait de réponse, une URL ni une pile.
class StagingEnvError extends Error {
  constructor(libelle) {
    super(libelle);
    this.libelle = libelle;
  }
}

const echec = libelle => { throw new StagingEnvError(libelle); };

export async function main() {
// Une seule destination autorisée : aucune charge ni fixture sur production.
const ref = process.env.STAGING_SUPABASE_PROJECT_REF;
if (ref !== 'mejpriaetwgtcstbgfid') echec('secret STAGING_SUPABASE_PROJECT_REF absent ou différent du staging Jolene');
const token = process.env.STAGING_SUPABASE_ACCESS_TOKEN;
if (!token) echec('secret STAGING_SUPABASE_ACCESS_TOKEN absent');
if (!process.env.GITHUB_ENV) echec('fichier GITHUB_ENV absent');
let response;
try {
  response = await fetch(`https://api.supabase.com/v1/projects/${ref}/api-keys`, {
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
let keys;
try {
  keys = await response.json();
} catch {
  echec('réponse illisible');
}
if (!Array.isArray(keys)) echec('réponse inattendue (pas une liste de clés)');
// Une clé désactivée n'est jamais retenue.
const active = keys.filter(k => k && k.disabled !== true);
const anon = active.find(k => k.name === 'anon')?.api_key;
const service = active.find(k => k.name === 'service_role')?.api_key;
if (!anon || !service) {
  // Seuls des compteurs par type connu sont publiés, jamais un nom ni une valeur de clé.
  const types = ['legacy', 'publishable', 'secret'];
  const compte = type => keys.filter(k => k?.type === type).length;
  const autres = keys.length - types.reduce((total, type) => total + compte(type), 0);
  const desactivees = keys.filter(k => k?.disabled === true).length;
  echec(`clés legacy anon ou service_role absentes ou désactivées sur le projet staging (anon : ${anon ? 'oui' : 'non'}, service_role : ${service ? 'oui' : 'non'} ; reçues : legacy ${compte('legacy')}, publishable ${compte('publishable')}, secret ${compte('secret')}, autre ${autres}, dont désactivées ${desactivees}). Réactiver les clés legacy du staging (Settings, API Keys) ou migrer les scripts staging vers les clés publishable et secret`);
}
const vars = {
  STAGING_SUPABASE_URL: `https://${ref}.supabase.co`,
  STAGING_SUPABASE_ANON_KEY: anon,
  STAGING_SUPABASE_SERVICE_ROLE_KEY: service,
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
console.log('Accès staging résolus ; production exclue.');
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
