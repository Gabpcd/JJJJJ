import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FormulaireMission } from './FormulaireMission';

// Brouillon de mission du parcours d'inscription établissement (migration 20261221090000).
// Pendant le parcours (profil non créé), le type d'établissement est inconnu : la question TVA n'est pas posée,
// mais une nature déjà présente dans le brouillon est gardée et renvoyée telle quelle. À la reprise après création
// du profil, elle est restaurée dans le formulaire.

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverMock);
Element.prototype.scrollIntoView = vi.fn();

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  chargerParcours: vi.fn(),
  enregistrerParcours: vi.fn(),
  navigate: vi.fn(),
  afficherNotification: vi.fn(),
  user: { id: 'inscription-test', email: 'inscription-test@example.invalid' },
  parcours: { type_compte: 'ETABLISSEMENT', donnees: {} } as Record<string, unknown> | null,
}));

vi.mock('@/hooks/useRole', () => ({ useRole: () => ({ parcours: mocks.parcours, loading: false }) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('@/contexts/NotificationContext', () => ({
  useNotification: () => ({ afficherNotification: mocks.afficherNotification }),
}));
vi.mock('@/lib/inscriptionProgressive', () => ({
  chargerParcours: mocks.chargerParcours,
  enregistrerParcours: mocks.enregistrerParcours,
}));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: mocks.rpc,
    from: vi.fn(() => { throw new Error('Aucune lecture de table attendue.'); }),
  },
}));
vi.mock('@/components/WarningRist', () => ({ WarningRist: () => null }));
vi.mock('@/components/EncartCommissionDegressif', () => ({
  EncartFraisMission: () => null,
  FournisseurCacheEstimationFrais: ({ children }: { children: React.ReactNode }) => children,
}));

const brouillon = (mission: Record<string, unknown>) => ({
  type_compte: 'ETABLISSEMENT',
  donnees: {
    brouillonMission: true,
    missionFormulaire: {
      intitule: 'Renfort de nuit', profession: 'IDE', tauxHoraire: '32', modeAttribution: 'CANDIDATURE',
      creneaux: [{ debut: '2099-08-03T19:00:00.000Z', fin: '2099-08-04T07:00:00.000Z' }],
      ...mission,
    },
  },
});

function rendre() {
  return render(
    <MemoryRouter initialEntries={['/etablissement/missions/creer?inscription=1']}>
      <FormulaireMission />
    </MemoryRouter>,
  );
}

describe('FormulaireMission — nature TVA du brouillon d’inscription', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockImplementation((fonction: string) => {
      if (fonction === 'fn_param_bool') return Promise.resolve({ data: false, error: null });
      if (fonction === 'fn_mode_exercice') {
        return Promise.resolve({
          data: { niveau: 'NON_PROPOSE', categorie: 'prive', source_libelle: 'Mission proposée en salarié.',
            source_force: 'CONFORMITE_JOLENE', source_url: null },
          error: null,
        });
      }
      if (fonction === 'fn_mon_etablissement_complet') {
        return Promise.resolve({ data: { id: 'inscription-test', type: 'CLINIQUE_PRIVEE', est_secteur_public: false,
          siret: '12345678901234', contrat_service_signe: false, statut_verification: 'EN_COURS' }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });
    mocks.enregistrerParcours.mockResolvedValue({});
    mocks.parcours = { type_compte: 'ETABLISSEMENT', donnees: {} };
  });

  it('reprise après création du profil : la nature TVA du brouillon est cochée', async () => {
    mocks.parcours = null;
    mocks.chargerParcours.mockResolvedValue(brouillon({ contratPreference: 'TOUS', natureTvaPrestation: 'PRESTATION_TAXABLE' }));
    rendre();
    const taxable = await screen.findByRole('radio', { name: /Prestation taxable/i });
    await waitFor(() => expect(taxable).toBeChecked());
    expect(screen.getByRole('radio', { name: /Soin à finalité thérapeutique/i })).not.toBeChecked();
    expect(screen.getByLabelText('Intitulé *')).toHaveValue('Renfort de nuit');
  });

  it('reprise d’un ancien brouillon sans nature TVA : la question reste posée, rien n’est coché', async () => {
    mocks.parcours = null;
    mocks.chargerParcours.mockResolvedValue(brouillon({ contratPreference: 'TOUS' }));
    rendre();
    const soin = await screen.findByRole('radio', { name: /Soin à finalité thérapeutique/i });
    await waitFor(() => expect(screen.getByLabelText('Intitulé *')).toHaveValue('Renfort de nuit'));
    expect(soin).not.toBeChecked();
    expect(screen.getByRole('radio', { name: /Prestation taxable/i })).not.toBeChecked();
  });

  it('reprise : une valeur inconnue n’est pas restaurée', async () => {
    mocks.parcours = null;
    mocks.chargerParcours.mockResolvedValue(brouillon({ contratPreference: 'TOUS', natureTvaPrestation: 'AUTRE' }));
    rendre();
    const soin = await screen.findByRole('radio', { name: /Soin à finalité thérapeutique/i });
    await waitFor(() => expect(screen.getByLabelText('Intitulé *')).toHaveValue('Renfort de nuit'));
    expect(soin).not.toBeChecked();
    expect(screen.getByRole('radio', { name: /Prestation taxable/i })).not.toBeChecked();
  });

  const envoye = () => mocks.enregistrerParcours.mock.calls[0][0].missionFormulaire as Record<string, unknown>;
  const enregistrer = async () => {
    await waitFor(() => expect(mocks.chargerParcours).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByLabelText('Intitulé *')).toHaveValue('Renfort de nuit'));
    await act(async () => { fireEvent.submit(screen.getByLabelText('Intitulé *').closest('form')!); });
    await waitFor(() => expect(mocks.enregistrerParcours).toHaveBeenCalledTimes(1));
  };

  it('pendant le parcours : la nature déjà présente est renvoyée, jamais perdue', async () => {
    mocks.chargerParcours.mockResolvedValue(brouillon({ contratPreference: 'TOUS', natureTvaPrestation: 'SOIN_THERAPEUTIQUE_EXONERE' }));
    rendre();
    await enregistrer();
    expect(envoye()).toMatchObject({ intitule: 'Renfort de nuit', contratPreference: 'TOUS', natureTvaPrestation: 'SOIN_THERAPEUTIQUE_EXONERE' });
  });

  it('pendant le parcours : ancien brouillon sans nature, rien n’est ajouté', async () => {
    mocks.chargerParcours.mockResolvedValue(brouillon({ contratPreference: 'TOUS' }));
    rendre();
    await enregistrer();
    expect(envoye()).not.toHaveProperty('natureTvaPrestation');
  });

  it('pendant le parcours : mission salariée, la nature n’est ni restaurée ni renvoyée', async () => {
    mocks.chargerParcours.mockResolvedValue(brouillon({ contratPreference: 'SALARIE', natureTvaPrestation: 'PRESTATION_TAXABLE' }));
    rendre();
    await enregistrer();
    expect(envoye()).toMatchObject({ contratPreference: 'SALARIE' });
    expect(envoye()).not.toHaveProperty('natureTvaPrestation');
  });
});
