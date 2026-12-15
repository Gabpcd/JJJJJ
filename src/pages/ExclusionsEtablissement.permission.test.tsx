import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExclusionsContent } from './ExclusionsEtablissement';

// Règle d'affichage du retrait d'une exclusion côté établissement : le bouton n'apparaît qu'avec la permission
// candidatures (fn_retirer_exclusion, migration 20261215150000), jamais pendant que la permission est inconnue.
const mocks = vi.hoisted(() => ({
  // Objets stables : le composant relit la liste quand le compte ou l'établissement change.
  scope: { user: { id: 'membre-id' }, etablissementId: 'etab-id', resolved: true },
  permissions: { loading: false, permissions: { candidatures: true } as Record<string, boolean>, error: null, recharger: vi.fn() },
  rpc: vi.fn(),
  notifier: vi.fn(),
}));

vi.mock('@/hooks/useEtablissementScope', () => ({
  useEtablissementScope: () => mocks.scope,
}));
vi.mock('@/hooks/useEtabPermissions', () => ({ useEtabPermissions: () => mocks.permissions }));
vi.mock('@/contexts/NotificationContext', () => ({ useNotification: () => ({ afficherNotification: mocks.notifier }) }));
vi.mock('@/components/LayoutApp', () => ({ LayoutApp: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/integrations/supabase/client', () => {
  const exclusion = { id: 'x1', exclu_id: 'soignant-id', exclu_par: 'etab-id', motif: 'Motif', type_exclu_par: 'ETABLISSEMENT', cree_le: '2026-12-01T09:00:00.000Z' };
  const builder: any = {
    select: () => builder,
    eq: () => builder,
    order: () => Promise.resolve({ data: [exclusion], error: null }),
  };
  return { supabase: { from: () => builder, rpc: mocks.rpc } };
});

const NOM_BOUTON = 'Retirer l’exclusion de Camille Recette';

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.notifier.mockReset();
  mocks.rpc.mockImplementation(async (nom: string) => (
    nom === 'fn_mes_soignants_etablissement'
      ? { data: [{ id: 'soignant-id', prenom: 'Camille', nom: 'Recette' }], error: null }
      : { data: { success: false, error: 'Accès refusé' }, error: null }
  ));
});

async function afficher() {
  render(<ExclusionsContent />);
  await screen.findByText('Camille Recette');
}

describe('ExclusionsContent — retrait réservé à la permission candidatures', () => {
  it('membre avec la permission : le bouton de retrait est affiché, le refus serveur reste affiché', async () => {
    mocks.permissions = { ...mocks.permissions, loading: false, permissions: { candidatures: true } };
    await afficher();
    fireEvent.click(screen.getByRole('button', { name: NOM_BOUTON }));
    fireEvent.click(await screen.findByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(mocks.notifier).toHaveBeenCalledWith({ type: 'erreur', message: 'Accès refusé' }));
    expect(mocks.rpc).toHaveBeenCalledWith('fn_retirer_exclusion', { p_exclu_id: 'soignant-id' });
  });

  it('membre sans la permission (lecture seule) : la liste est lue, aucun bouton de retrait', async () => {
    mocks.permissions = { ...mocks.permissions, loading: false, permissions: { candidatures: false } };
    await afficher();
    expect(screen.getByText('Motif')).toBeTruthy();
    expect(screen.queryByRole('button', { name: NOM_BOUTON })).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_retirer_exclusion', expect.anything());
  });

  it('permission inconnue (chargement en cours) : aucun bouton de retrait, même avec une permission vraie gardée', async () => {
    // Pendant un rechargement, le hook garde les permissions précédentes : seule la garde de chargement masque le bouton.
    mocks.permissions = { ...mocks.permissions, loading: true, permissions: { candidatures: true } };
    await afficher();
    expect(screen.queryByRole('button', { name: NOM_BOUTON })).toBeNull();
  });
});
