/**
 * empreinte-quota.ts — empreintes à clé des identifiants qui servent de clé de quota (adresse IP,
 * e-mail, téléphone) pour le formulaire de contact et de rappel (`contact-form`).
 *
 * Pourquoi une clé : un condensat SHA-256 sans clé d'une adresse IP ou d'un numéro de téléphone se
 * retrouve par essais (2³² adresses IPv4, quelques centaines de millions de numéros). Avec un
 * HMAC-SHA-256 à clé serveur, l'empreinte stockée dans `rate_limits` ou gardée en mémoire ne se
 * recalcule pas sans cette clé. La politique de confidentialité (§ 2.7) dit de l'empreinte
 * qu'elle « ne permet pas de lire ces données » : ce module tient cette phrase.
 *
 * Clé, par ordre de priorité (noms de variables seulement, aucune valeur dans le dépôt) :
 *   1. `CONTACT_FORM_EMPREINTE_CLE`, secret Edge dédié, facultatif : prend le pas s'il est défini ;
 *   2. sinon, une clé dérivée par HMAC de la clé secrète du projet (`cleSecrete()`, toujours
 *      injectée dans le runtime Edge), avec un préfixe de domaine propre au formulaire : la clé
 *      secrète elle-même n'est jamais utilisée telle quelle ni journalisée.
 * Sans aucune des deux : `null`, et l'appelant refuse la demande. Jamais d'empreinte sans clé.
 *
 * Effet d'un changement de clé (secret dédié posé, rotation de la clé secrète du projet) : les
 * empreintes changent, les quotas en cours repartent de zéro. Aucun autre effet.
 */
import { cleSecrete } from './cles-supabase.ts';

/** Domaine de dérivation : une clé dérivée ici ne vaut pour rien d'autre que ce formulaire. */
export const DOMAINE_CLE_EMPREINTE = 'jolene.contact-form.empreinte-quota.v1';
/** Variable d'environnement du secret dédié, facultative. */
export const VARIABLE_CLE_EMPREINTE = 'CONTACT_FORM_EMPREINTE_CLE';

const encodeur = new TextEncoder();

async function cleHmac(octets: Uint8Array): Promise<CryptoKey> {
  return await crypto.subtle.importKey('raw', octets, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

/** Clé d'empreinte à partir de secrets explicites (testable sans environnement). */
export async function cleEmpreinteDepuis(dediee: string, secretProjet: string): Promise<CryptoKey | null> {
  const directe = dediee.trim();
  if (directe) return await cleHmac(encodeur.encode(`${DOMAINE_CLE_EMPREINTE}\n${directe}`));
  const base = secretProjet.trim();
  if (!base) return null;
  const derivee = await crypto.subtle.sign('HMAC', await cleHmac(encodeur.encode(base)), encodeur.encode(DOMAINE_CLE_EMPREINTE));
  return await cleHmac(new Uint8Array(derivee));
}

/** Clé d'empreinte lue dans l'environnement Edge ; `null` si aucun secret n'est disponible. */
export async function cleEmpreinte(): Promise<CryptoKey | null> {
  return await cleEmpreinteDepuis(Deno.env.get(VARIABLE_CLE_EMPREINTE) ?? '', cleSecrete());
}

/**
 * Empreinte d'un identifiant : HMAC-SHA-256 (clé serveur) de `type|valeur`, tronqué à 16 octets,
 * en hexadécimal (32 caractères, même forme que l'ancien condensat). Le type sépare les espaces de
 * clés : une IP et un contact de même texte ne donnent pas la même empreinte.
 */
export async function empreinteQuota(cle: CryptoKey, type: 'ip' | 'contact', valeur: string): Promise<string> {
  const signature = await crypto.subtle.sign('HMAC', cle, encodeur.encode(`${type}|${valeur}`));
  return [...new Uint8Array(signature)].slice(0, 16)
    .map((octet) => octet.toString(16).padStart(2, '0')).join('');
}
