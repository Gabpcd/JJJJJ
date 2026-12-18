/**
 * quota-memoire.ts — quota en mémoire de l'instance Edge dont chaque entrée est retirée au plus tard à la fin de
 * sa fenêtre (jamais conservée au-delà), pour le formulaire de contact et de rappel (`contact-form`).
 *
 * Différence avec `_shared/rate-limit.ts` (utilisé par les autres fonctions, inchangé) : là, une entrée expirée
 * reste dans la Map jusqu'au prochain appel avec la même clé, ou jusqu'au recyclage de l'instance. Ici :
 *   - un minuteur retire l'entrée à la fin de sa fenêtre (minuteur détaché : il ne retient pas l'instance) ;
 *   - chaque appel retire aussi les entrées échues du même périmètre (si un minuteur n'a pas pu tourner).
 * Les clés sont des empreintes à clé serveur (`_shared/empreinte-quota.ts`), jamais une IP ou un contact en clair.
 */

interface Entree { compte: number; finLe: number; minuteur: ReturnType<typeof setTimeout> | null }

const perimetres = new Map<string, Map<string, Entree>>();

function detacher(minuteur: ReturnType<typeof setTimeout>): void {
  try {
    (globalThis as { Deno?: { unrefTimer?: (id: unknown) => void } }).Deno?.unrefTimer?.(minuteur);
  } catch { /* minuteur laissé attaché : il se termine de toute façon à la fin de la fenêtre */ }
  (minuteur as { unref?: () => void })?.unref?.();
}

function retirerEchues(entrees: Map<string, Entree>, maintenant: number): void {
  for (const [cle, entree] of entrees) {
    if (maintenant >= entree.finLe) {
      if (entree.minuteur) clearTimeout(entree.minuteur);
      entrees.delete(cle);
    }
  }
}

/**
 * Compte une demande. Renvoie `true` si elle dépasse `max` dans la fenêtre courante de la clé (à refuser).
 * Fenêtre fixe à partir de la première demande, comme `applyRateLimit`.
 */
export function appliquerQuotaMemoire(perimetre: string, cle: string, opts: { max: number; fenetreMs: number }): boolean {
  if (!cle) return false;
  const maintenant = Date.now();
  let entrees = perimetres.get(perimetre);
  if (!entrees) {
    entrees = new Map();
    perimetres.set(perimetre, entrees);
  }
  retirerEchues(entrees, maintenant);
  const existante = entrees.get(cle);
  if (existante) {
    existante.compte += 1;
    return existante.compte > opts.max;
  }
  const entree: Entree = { compte: 1, finLe: maintenant + opts.fenetreMs, minuteur: null };
  const carte = entrees;
  entree.minuteur = setTimeout(() => {
    if (carte.get(cle) === entree) carte.delete(cle);
  }, opts.fenetreMs);
  detacher(entree.minuteur);
  entrees.set(cle, entree);
  return false;
}

/** Nombre d'entrées gardées pour un périmètre (tests). */
export function entreesQuotaMemoire(perimetre: string): number {
  return perimetres.get(perimetre)?.size ?? 0;
}
