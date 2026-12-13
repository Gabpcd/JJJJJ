import { lazy, type ComponentType } from 'react';
import { recoverFromChunkLoadError, RELOAD_WATCHDOG_MS } from './chunkRecovery';

/**
 * Wrapper autour de React.lazy qui détecte les échecs de chargement de chunk
 * (typiquement après un déploiement : les anciens fichiers JS hachés n'existent
 * plus sur le CDN) et force un reload UNE SEULE FOIS pour charger la nouvelle
 * version. Évite la boucle infinie via sessionStorage.
 *
 * Si le rechargement n'aboutit pas (navigation échouée, annulée ou ignorée sans
 * remplacer le document), le document courant reste affiché : au bout de
 * RELOAD_WATCHDOG_MS, l'erreur d'origine remonte à l'ErrorBoundary, qui
 * propose « Rafraîchir la page », au lieu d'un écran de chargement sans fin.
 */
export function lazyRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  _chunkName?: string,
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (error) {
      if (recoverFromChunkLoadError(error)) {
        await new Promise(resolve => setTimeout(resolve, RELOAD_WATCHDOG_MS));
      }
      throw error;
    }
  });
}
