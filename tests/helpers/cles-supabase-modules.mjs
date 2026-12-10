// Charge les VRAIS modules partagés des clés d'API (`cles-supabase.ts`,
// `cron-service-auth.ts`, `appel-service.ts`) dans un bac à sable, pour les bancs
// qui exécutent une fonction Edge avec une table d'imports fermée.
//
// Un banc n'écrit donc jamais sa propre imitation du helper : il passe son
// environnement simulé et reçoit le code de production.
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// Chemins en chaînes : sous vitest (jsdom), `URL` n'est pas celui de Node et
// `readFileSync(new URL(...))` est refusé.
const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '../../supabase/functions/_shared');
const transpiler = (nom) => ts.transpileModule(readFileSync(resolve(RACINE, nom), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const SOURCES = Object.freeze({
  cles: transpiler('cles-supabase.ts'),
  cron: transpiler('cron-service-auth.ts'),
  appel: transpiler('appel-service.ts'),
});

/**
 * `Deno` minimal. `env` est l'objet d'environnement du banc, ou une fonction
 * `(nom) => valeur` quand le banc remplace cet objet en cours de test. Une
 * variable absente vaut `undefined` : le helper lit des noms que tous les bancs
 * ne déclarent pas.
 */
export function denoSimule(env) {
  const lire = typeof env === 'function'
    ? env
    : (nom) => (Object.hasOwn(env, nom) ? env[nom] : undefined);
  return { env: { get: (nom) => lire(nom) ?? undefined } };
}

/** Le vrai `_shared/cles-supabase.ts`, lu sur l'environnement simulé du banc. */
export function chargerClesSupabase(env) {
  const exports = {};
  runInNewContext(SOURCES.cles, { exports, Deno: denoSimule(env), atob });
  return exports;
}

/** Le vrai `_shared/cron-service-auth.ts`, lu sur l'environnement simulé du banc. */
export function chargerCronServiceAuth(env) {
  const exports = {};
  runInNewContext(SOURCES.cron, {
    exports, Deno: denoSimule(env), TextEncoder, crypto: webcrypto, Date, Response,
    console: { log() {}, warn() {}, error() {} },
  });
  return exports;
}

/**
 * Le vrai `_shared/appel-service.ts`.
 *
 * @param {object} options
 * @param {Record<string, string|undefined>} options.env environnement simulé
 * @param {Function} [options.createClient] fabrique du client d'administration (lecture du Vault)
 * @param {object} [options.adminAuth] remplaçant d'`admin-auth.ts` (jetons d'utilisateur)
 */
export function chargerAppelService({ env, createClient, adminAuth } = {}) {
  const refus = async () => ({ ok: false, status: 401, error: 'Authorization Bearer manquant' });
  const modules = {
    'npm:@supabase/supabase-js@2.99.2': {
      createClient: createClient ?? (() => ({ rpc: async () => ({ data: null, error: null }) })),
    },
    './admin-auth.ts': adminAuth ?? { verifyUserOrServiceRole: refus, verifyAdminOrServiceRole: refus },
    './cles-supabase.ts': chargerClesSupabase(env),
    './cron-service-auth.ts': chargerCronServiceAuth(env),
  };
  const exports = {};
  runInNewContext(SOURCES.appel, {
    exports, Deno: denoSimule(env), atob,
    require: (nom) => {
      if (!Object.hasOwn(modules, nom)) throw new Error(`Import inattendu dans appel-service : ${nom}`);
      return modules[nom];
    },
  });
  return exports;
}
