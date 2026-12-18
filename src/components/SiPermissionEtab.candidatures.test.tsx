import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SiPermissionCandidatures } from './SiPermissionEtab';

// Commande « Proposer » (DetailMission.tsx : recommandations et remplaçant d'urgence ; PoolUrgenceEtablissement.tsx) :
// même prédicat que les autres commandes de candidature (permission candidatures lue par fn_mes_permissions_etab),
// administration de la plateforme comprise. Contrôle serveur : fn_proposer_mission_soignant (migration 20261220090000).
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), auth: { user: { id: 'membre-id' } } }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc } }));

const reponse = (role: string, candidatures: boolean) => ({
  data: { success: true, role, etablissement_id: 'etab-id', permissions: { candidatures, lecture: true } },
  error: null,
});
const monter = (administration = false) => render(
  <SiPermissionCandidatures administration={administration}><button type="button">Proposer</button></SiPermissionCandidatures>,
);
const commande = () => screen.queryByRole('button', { name: 'Proposer' });

beforeEach(() => { mocks.rpc.mockReset(); });

describe('Commande « Proposer » — permission candidatures', () => {
  for (const role of ['PROPRIETAIRE', 'ADMIN_GROUPE', 'RH']) {
    it(`${role} (permission candidatures) : affichée`, async () => {
      mocks.rpc.mockResolvedValue(reponse(role, true));
      monter();
      await waitFor(() => expect(commande()).not.toBeNull());
      expect(mocks.rpc).toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: null });
    });
  }

  for (const role of ['LECTURE_SEULE', 'POINTAGE_ONLY']) {
    it(`${role} (sans permission candidatures) : absente`, async () => {
      mocks.rpc.mockResolvedValue(reponse(role, false));
      monter();
      await waitFor(() => expect(mocks.rpc).toHaveBeenCalled());
      await waitFor(() => expect(commande()).toBeNull());
    });
  }

  it('permission inconnue (lecture en cours) ou en erreur : absente', async () => {
    mocks.rpc.mockReturnValue(new Promise(() => {}));
    const { unmount } = monter();
    expect(commande()).toBeNull();
    unmount();
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'réseau' } });
    monter();
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(commande()).toBeNull();
  });

  it('administration de la plateforme : affichée, sans lecture des permissions d’équipe', () => {
    monter(true);
    expect(commande()).not.toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
