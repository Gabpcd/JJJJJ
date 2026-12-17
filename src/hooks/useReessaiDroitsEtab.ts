import { useCallback, useEffect, useRef, useState } from 'react';

export const ANNONCE_DROITS_VERIFIES = 'Vos droits d’accès ont été vérifiés.';
export const ANNONCE_DROITS_ECHEC = 'La vérification de vos droits d’accès a de nouveau échoué.';

const FOCALISABLES = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * « Réessayer » après un échec de lecture des droits d'établissement (useEtabPermissions().echecLecture).
 *
 * - Pendant la relecture, `relance` vaut true : l'appelant garde le message et le bouton montés (bouton occupé), pour que
 *   le focus reste sur le bouton au lieu de tomber sur `body`.
 * - Relecture en échec : le focus reste sur le bouton, `annonce` dit que la vérification a de nouveau échoué.
 * - Relecture lue (permission accordée ou non) : `annonce` dit que les droits sont vérifiés et le focus va au premier
 *   élément activable de `refCible` (la commande revenue), sinon à la région d'annonce `refStatut` (tabIndex -1).
 *
 * L'appelant rend `<div ref={refStatut} role="status" tabIndex={-1} className="sr-only">{annonce}</div>`, monté en
 * permanence pour que l'annonce soit lue.
 */
export function useReessaiDroitsEtab({ loading, echecLecture, recharger }: {
  loading: boolean;
  echecLecture: boolean;
  recharger: () => Promise<void>;
}) {
  const [relance, setRelance] = useState(false);
  const [annonce, setAnnonce] = useState('');
  const [aFocaliser, setAFocaliser] = useState(false);
  const refCible = useRef<HTMLDivElement | null>(null);
  const refStatut = useRef<HTMLDivElement | null>(null);

  const reessayer = useCallback(() => {
    if (relance) return;
    setRelance(true);
    setAnnonce('');
    void recharger();
  }, [relance, recharger]);

  useEffect(() => {
    if (!relance || loading) return;
    setRelance(false);
    if (echecLecture) {
      setAnnonce(ANNONCE_DROITS_ECHEC);
      return;
    }
    setAnnonce(ANNONCE_DROITS_VERIFIES);
    setAFocaliser(true);
  }, [relance, loading, echecLecture]);

  // Après le rendu qui a remplacé le message par la commande.
  useEffect(() => {
    if (!aFocaliser) return;
    setAFocaliser(false);
    const cible = refCible.current?.querySelector<HTMLElement>(FOCALISABLES) ?? refStatut.current;
    cible?.focus();
  }, [aFocaliser]);

  return { relance, annonce, reessayer, refCible, refStatut };
}
