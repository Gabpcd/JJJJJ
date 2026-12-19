import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RechercheRemplacantUrgence } from './RechercheRemplacantUrgence';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), auth: { user: { id: 'membre-id' } }, permissions: { role: 'PROPRIETAIRE', candidatures: true } }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: mocks.rpc },
}));

describe('RechercheRemplacantUrgence — parcours établissement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = { role: 'PROPRIETAIRE', candidatures: true };
    mocks.rpc.mockImplementation((nom: string) => {
      if (nom === 'fn_soignants_urgence') {
        return Promise.resolve({
          data: [{
            soignant_id: 'soignant-1',
            id: 'soignant-1',
            prenom: 'Marie',
            nom: 'Martin',
            score_fiabilite: 92,
            distance_km: 4.2,
            urgence_rayon_km: 15,
            telephone: null,
          }],
          error: null,
        });
      }
      if (nom === 'fn_mes_permissions_etab') {
        const { role, candidatures } = mocks.permissions;
        return Promise.resolve({ data: { success: true, role, etablissement_id: 'etab-1', permissions: { candidatures, lecture: true } }, error: null });
      }
      if (nom === 'fn_proposer_mission_soignant') {
        return Promise.resolve({ data: { success: true, candidature_id: 'cand-1' }, error: null });
      }
      return Promise.resolve({ data: null, error: { message: `RPC inattendue : ${nom}` } });
    });
  });

  it('cherche puis propose via la RPC atomique sans modifier directement une candidature', async () => {
    const onSuccess = vi.fn();
    render(
      <RechercheRemplacantUrgence
        missionId="mission-1"
        onPropose={vi.fn()}
        onError={vi.fn()}
        onSuccess={onSuccess}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Rechercher un remplaçant d'urgence/i }));
    expect(await screen.findByText('Marie Martin')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Proposer' }));

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith(
      'fn_proposer_mission_soignant',
      { p_mission_id: 'mission-1', p_soignant_id: 'soignant-1' },
    ));
    expect(onSuccess).toHaveBeenCalledWith('Mission proposée au soignant !');
  });

  // Proposer exige la permission candidatures (fn_proposer_mission_soignant, migration 20261220090000).
  for (const role of ['RH', 'ADMIN_GROUPE']) {
    it(`${role} (permission candidatures) : la commande « Proposer » est affichée`, async () => {
      mocks.permissions = { role, candidatures: true };
      render(<RechercheRemplacantUrgence missionId="mission-1" onPropose={vi.fn()} onError={vi.fn()} onSuccess={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /Rechercher un remplaçant d'urgence/i }));
      expect(await screen.findByRole('button', { name: 'Proposer' })).toBeInTheDocument();
    });
  }

  for (const role of ['LECTURE_SEULE', 'POINTAGE_ONLY']) {
    it(`${role} (sans permission candidatures) : la liste reste lisible, aucune commande « Proposer »`, async () => {
      mocks.permissions = { role, candidatures: false };
      const onError = vi.fn();
      render(<RechercheRemplacantUrgence missionId="mission-1" onPropose={vi.fn()} onError={onError} onSuccess={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /Rechercher un remplaçant d'urgence/i }));
      expect(await screen.findByText('Marie Martin')).toBeInTheDocument();
      await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: null }));
      expect(screen.queryByRole('button', { name: 'Proposer' })).toBeNull();
      expect(mocks.rpc).not.toHaveBeenCalledWith('fn_proposer_mission_soignant', expect.anything());
      expect(onError).not.toHaveBeenCalled();
    });
  }

  it('lecture des droits en échec : la liste reste lisible, aucune commande « Proposer »', async () => {
    const parDefaut = mocks.rpc.getMockImplementation();
    mocks.rpc.mockImplementation((nom: string) => (nom === 'fn_mes_permissions_etab'
      ? Promise.resolve({ data: null, error: { message: 'réseau' } }) : parDefaut(nom)));
    const onError = vi.fn();
    render(<RechercheRemplacantUrgence missionId="mission-1" etablissementId="etab-mission" onPropose={vi.fn()} onError={onError} onSuccess={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Rechercher un remplaçant d'urgence/i }));
    expect(await screen.findByText('Marie Martin')).toBeInTheDocument();
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: 'etab-mission' }));
    const lecture = mocks.rpc.mock.results[mocks.rpc.mock.calls.findIndex(([nom]) => nom === 'fn_mes_permissions_etab')];
    await lecture.value; await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.queryByRole('button', { name: 'Proposer' })).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_proposer_mission_soignant', expect.anything());
    expect(onError).not.toHaveBeenCalled();
  });

  it('établissement de la mission fourni : la permission de la commande « Proposer » est lue pour lui', async () => {
    mocks.permissions = { role: 'RH', candidatures: true };
    render(<RechercheRemplacantUrgence missionId="mission-1" etablissementId="etab-mission" onPropose={vi.fn()} onError={vi.fn()} onSuccess={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Rechercher un remplaçant d'urgence/i }));
    expect(await screen.findByRole('button', { name: 'Proposer' })).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: 'etab-mission' });
    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: null });
  });

  it('administration de la plateforme : commande affichée sans permission d’équipe', async () => {
    mocks.permissions = { role: null as unknown as string, candidatures: false };
    render(<RechercheRemplacantUrgence missionId="mission-1" administration onPropose={vi.fn()} onError={vi.fn()} onSuccess={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Rechercher un remplaçant d'urgence/i }));
    expect(await screen.findByRole('button', { name: 'Proposer' })).toBeInTheDocument();
  });
});
