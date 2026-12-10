/**
 * appel-service.ts — reconnaître un appel de service (fonction → fonction, job
 * `pg_cron`, fonction SQL de la base) sans dépendre du seul `Authorization: Bearer`.
 *
 * Plan : docs/MIGRATION_CLES_API_SUPABASE.md (§ 3, lot B).
 *
 * Deux canaux, comparés aux mêmes clés :
 *   1. `apikey` : voie des nouvelles clés d'API ;
 *   2. `Authorization: Bearer …` : compatibilité avec les jobs `pg_cron` et les
 *      fonctions SQL qui l'envoient encore (lot C), et avec les fonctions pas
 *      encore redéployées.
 *
 * Clés acceptées : les clés SECRÈTES du projet, et elles seules —
 * celles de l'environnement (`clesSecretesConnues`) puis, si aucune ne
 * correspond, celle que la base lit dans le Vault (`service_role_key`, par
 * `fn_lire_secret_cron`). Tout ce qu'acceptaient `admin-auth.ts` et les contrôles
 * écrits dans chaque fonction reste accepté. S'ajoutent le canal `apikey` et,
 * pour les contrôles qui ne connaissaient qu'une partie de ces clés, les autres
 * clés secrètes du projet.
 *
 * Le secret d'automatisation des crons (`cron_automations_key`, en-tête
 * `x-jolene-cron-secret`) n'ouvre RIEN ici : il reste réservé aux fonctions de
 * cron qui appellent `verifyCronServiceAuth` (`cron-service-auth.ts`). Lui donner
 * la valeur d'une clé secrète sur toutes les fonctions serait une élévation.
 *
 * Deux garde-fous :
 *   - une clé publique n'est jamais une preuve, même si elle arrive par
 *     `apikey` (chaque client l'y envoie) ;
 *   - un jeton d'utilisateur ne déclenche aucune lecture du Vault.
 *
 * `verifyUserOrServiceRole` et `verifyAdminOrServiceRole` gardent le nom, la
 * signature et le résultat de ceux d'`admin-auth.ts`, qui reste seul juge des
 * jetons d'utilisateur et du rôle administrateur : une fonction change de
 * contrôle en changeant seulement le chemin de son import.
 */

import { createClient } from 'npm:@supabase/supabase-js@2.99.2';
import {
  type AdminAuthResult,
  type UserOrServiceAuthResult,
  verifyAdminOrServiceRole as verifierAdminParJeton,
  verifyUserOrServiceRole as verifierUtilisateurParJeton,
} from './admin-auth.ts';
import { cleSecrete, clesSecretesConnues, estClePublique } from './cles-supabase.ts';
import { timingSafeSecretEqual } from './cron-service-auth.ts';

export type CanalAppelService = 'apikey' | 'authorization';

export type ResultatAppelService =
  | { ok: true; canal: CanalAppelService }
  | { ok: false };

type ClientRpc = {
  rpc: (
    nom: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error?: { message?: string } | null }>;
};

type OptionsAppelService = {
  /** Client d'administration déjà construit par l'appelant, pour lire le Vault. */
  admin?: ClientRpc | null;
};

/**
 * Vrai pour un jeton qui porte un sujet (`sub`) : jeton d'utilisateur. Sert
 * uniquement à ÉVITER une lecture du Vault ; il reste vérifié par Supabase Auth.
 */
function ressembleAJetonUtilisateur(valeur: string): boolean {
  const segments = valeur.split('.');
  if (segments.length !== 3) return false;
  try {
    const base64 = segments[1].replace(/-/g, '+').replace(/_/g, '/');
    const contenu = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
    return typeof contenu?.sub === 'string' && contenu.sub.length > 0;
  } catch {
    return false;
  }
}

function candidats(req: Request): Array<{ canal: CanalAppelService; valeur: string }> {
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const presentes: Array<{ canal: CanalAppelService; valeur: string }> = [
    { canal: 'apikey', valeur: (req.headers.get('apikey') || '').trim() },
    { canal: 'authorization', valeur: bearer },
  ];
  return presentes.filter((entree) => entree.valeur && !estClePublique(entree.valeur));
}

function clientVault(options: OptionsAppelService): ClientRpc | null {
  if (options.admin) return options.admin;
  const url = Deno.env.get('SUPABASE_URL') || '';
  const cle = cleSecrete();
  if (!url || !cle) return null;
  return createClient(url, cle, {
    auth: { persistSession: false, autoRefreshToken: false },
  }) as unknown as ClientRpc;
}

async function correspond(
  presentes: ReadonlyArray<{ canal: CanalAppelService; valeur: string }>,
  secrets: readonly string[],
): Promise<CanalAppelService | null> {
  for (const candidat of presentes) {
    for (const secret of secrets) {
      if (secret && await timingSafeSecretEqual(candidat.valeur, secret)) return candidat.canal;
    }
  }
  return null;
}

const DUREE_CACHE_VAULT_MS = 5 * 60_000;
let cacheVault: { valeur: string; expireA: number } | null = null;

/**
 * Clé secrète que les jobs et les fonctions SQL lisent dans le Vault
 * (`service_role_key`). Cache de cinq minutes, pour qu'une rotation prenne effet
 * sur une instance chaude ; une lecture vide ou en erreur n'est jamais gardée.
 */
async function cleSecreteDuVault(options: OptionsAppelService): Promise<string> {
  if (cacheVault && cacheVault.expireA > Date.now()) return cacheVault.valeur;
  cacheVault = null;
  const client = clientVault(options);
  if (!client) return '';
  try {
    const { data, error } = await client.rpc('fn_lire_secret_cron');
    if (!error && typeof data === 'string' && data.trim()) {
      cacheVault = { valeur: data.trim(), expireA: Date.now() + DUREE_CACHE_VAULT_MS };
      return cacheVault.valeur;
    }
  } catch {
    // Vault illisible : échec fermé, la requête suit la voie utilisateur.
  }
  return '';
}

/** Vrai si la requête présente une clé secrète du projet, par `apikey` ou en Bearer. */
export async function verifierAppelDeService(
  req: Request,
  options: OptionsAppelService = {},
): Promise<ResultatAppelService> {
  const presentes = candidats(req);
  if (presentes.length === 0) return { ok: false };

  const parEnvironnement = await correspond(presentes, clesSecretesConnues());
  if (parEnvironnement) return { ok: true, canal: parEnvironnement };

  const pourVault = presentes.filter((entree) => !ressembleAJetonUtilisateur(entree.valeur));
  if (pourVault.length === 0) return { ok: false };
  const duVault = await cleSecreteDuVault(options);
  if (!duVault || estClePublique(duVault)) return { ok: false };
  const parVault = await correspond(pourVault, [duVault]);
  return parVault ? { ok: true, canal: parVault } : { ok: false };
}

const SERVICE_UTILISATEUR: UserOrServiceAuthResult = Object.freeze({
  ok: true,
  isServiceRole: true,
  userId: null,
  userEmail: null,
  emailConfirmedAt: null,
  role: 'service_role',
});

/**
 * Jeton d'utilisateur vérifié par Supabase Auth, ou appel de service (clé
 * secrète par `apikey` ou en Bearer). Remplace `verifyUserOrServiceRole`
 * d'`admin-auth.ts`.
 */
export async function verifyUserOrServiceRole(req: Request): Promise<UserOrServiceAuthResult> {
  const service = await verifierAppelDeService(req);
  if (service.ok) return { ...SERVICE_UTILISATEUR };
  return verifierUtilisateurParJeton(req);
}

/**
 * Administrateur actif, ou appel de service (clé secrète par `apikey` ou en
 * Bearer). Remplace `verifyAdminOrServiceRole` d'`admin-auth.ts`.
 */
export async function verifyAdminOrServiceRole(req: Request): Promise<AdminAuthResult> {
  const service = await verifierAppelDeService(req);
  if (service.ok) return { ok: true, isServiceRole: true, userId: null, userEmail: null };
  return verifierAdminParJeton(req);
}

/**
 * Client d'administration, après une authentification réussie. Ne jamais
 * l'exposer à l'appelant : il a tous les droits.
 */
export function getServiceRoleClient() {
  return createClient(Deno.env.get('SUPABASE_URL') || '', cleSecrete(), {
    auth: { persistSession: false },
  });
}
