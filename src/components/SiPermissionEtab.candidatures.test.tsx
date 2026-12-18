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

// Compte membre de plusieurs établissements : la commande d'une mission suit la permission de l'établissement de
// cette mission (celui que le serveur contrôle), pas celle de l'établissement courant du compte.
describe('Commande « Proposer » — permission lue pour l’établissement de la mission', () => {
  const ETAB_COURANT = 'etab-courant';
  const ETAB_MISSION = 'etab-mission';
  // Rôle par établissement : la lecture sans identifiant répond pour l'établissement courant.
  const servir = (parEtablissement: Record<string, boolean>) => mocks.rpc.mockImplementation((_nom: string, args: { p_etablissement_id: string | null }) => {
    const etab = args.p_etablissement_id ?? ETAB_COURANT;
    const candidatures = parEtablissement[etab] === true;
    return Promise.resolve({ data: { success: true, role: candidatures ? 'RH' : 'LECTURE_SEULE', etablissement_id: etab, permissions: { candidatures, lecture: true } }, error: null });
  });
  const monterMission = (etablissementId?: string | null) => render(
    <SiPermissionCandidatures etablissementId={etablissementId}><button type="button">Proposer</button></SiPermissionCandidatures>,
  );

  it('permission sur l’établissement courant seulement : absente pour la mission d’un autre établissement', async () => {
    servir({ [ETAB_COURANT]: true, [ETAB_MISSION]: false });
    monterMission(ETAB_MISSION);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: ETAB_MISSION }));
    await waitFor(() => expect(commande()).toBeNull());
    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: null });
  });

  it('permission sur l’établissement de la mission seulement : affichée', async () => {
    servir({ [ETAB_COURANT]: false, [ETAB_MISSION]: true });
    monterMission(ETAB_MISSION);
    await waitFor(() => expect(commande()).not.toBeNull());
    expect(mocks.rpc).toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: ETAB_MISSION });
    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: null });
  });

  it('changement de mission affichée : la permission est relue pour le nouvel établissement', async () => {
    servir({ [ETAB_COURANT]: false, [ETAB_MISSION]: true, 'etab-autre': false });
    const { rerender } = monterMission(ETAB_MISSION);
    await waitFor(() => expect(commande()).not.toBeNull());
    rerender(<SiPermissionCandidatures etablissementId="etab-autre"><button type="button">Proposer</button></SiPermissionCandidatures>);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: 'etab-autre' }));
    await waitFor(() => expect(commande()).toBeNull());
  });

  for (const absent of [undefined, null, '']) {
    it(`établissement non fourni (${JSON.stringify(absent) ?? 'absent'}) : lecture de l’établissement courant, inchangée`, async () => {
      servir({ [ETAB_COURANT]: true });
      monterMission(absent);
      await waitFor(() => expect(commande()).not.toBeNull());
      expect(mocks.rpc).toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: null });
    });
  }

  it('administration de la plateforme : affichée sans lecture, établissement fourni ou non', () => {
    render(<SiPermissionCandidatures administration etablissementId={ETAB_MISSION}><button type="button">Proposer</button></SiPermissionCandidatures>);
    expect(commande()).not.toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
