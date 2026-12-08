import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Seul le code HTTP, un entier, sort dans les journaux publics : jamais le corps de la réponse.
class StagingHttpError extends Error {
  constructor(status) {
    super('Lecture des accès staging impossible.');
    this.status = Number.isInteger(status) ? status : 0;
  }
}

export async function main() {
// Une seule destination autorisée : aucune charge ni fixture sur production.
const ref = process.env.STAGING_SUPABASE_PROJECT_REF;
if (ref !== 'mejpriaetwgtcstbgfid') throw new Error('Staging Jolene attendu ; aucun repli production.');
const token = process.env.STAGING_SUPABASE_ACCESS_TOKEN;
if (!token || !process.env.GITHUB_ENV) throw new Error('Accès staging ou fichier environnement CI absent.');
const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/api-keys`, {
  headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000),
});
if (!response.ok) throw new StagingHttpError(response.status);
const keys = await response.json();
const anon = keys.find(k => k.name === 'anon')?.api_key;
const service = keys.find(k => k.name === 'service_role')?.api_key;
if (!anon || !service) throw new Error('Clés staging attendues absentes.');
const vars = {
  STAGING_SUPABASE_URL: `https://${ref}.supabase.co`,
  STAGING_SUPABASE_ANON_KEY: anon,
  STAGING_SUPABASE_SERVICE_ROLE_KEY: service,
};
for (const [name, value] of Object.entries(vars)) {
  if (/[\r\n]/.test(value)) throw new Error('Valeur environnement invalide.');
  if (name !== 'STAGING_SUPABASE_URL') console.log(`::add-mask::${value}`);
  appendFileSync(process.env.GITHUB_ENV, `${name}=${value}\n`);
}
console.log('Accès staging résolus ; production exclue.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    // Parsing, transport and filesystem errors can contain response excerpts.
    // Do not print their message, cause or stack in public Actions logs.
    // Only an HTTP status, an integer, is printed: 401/403 means the access token was refused.
    if (error instanceof StagingHttpError && error.status > 0) {
      const cause = error.status === 401 || error.status === 403
        ? ' (jeton STAGING_SUPABASE_ACCESS_TOKEN refusé : à renouveler dans Supabase, Account, Access Tokens)'
        : '';
      console.error(`STAGING_API_ENV_FAILED HTTP ${error.status}${cause}`);
    } else {
      console.error('STAGING_API_ENV_FAILED');
    }
    process.exitCode = 1;
  });
}
