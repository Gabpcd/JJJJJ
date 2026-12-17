import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import InscriptionEtablissement from './InscriptionEtablissement';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: mocks.invoke }, rpc: vi.fn() } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ inscriptionEtablissement: vi.fn() }) }));
vi.mock('@/contexts/NotificationContext', () => ({ useNotification: () => ({ afficherNotification: vi.fn() }) }));
vi.mock('@/hooks/usePageTitle', () => ({ usePageTitle: vi.fn() }));
vi.mock('@/components/CaptchaTurnstile', () => ({ CaptchaTurnstile: () => null }));

const parcours = { user_id: 'recette', type_compte: 'ETABLISSEMENT' as const, donnees: { nom: 'Résidence de recette' }, modifie_le: '2026-12-17T10:00:00Z' };

function verifierSiret(statut: 'VERIFIE' | 'ALERTE') {
  mocks.invoke.mockResolvedValue({ data: {
    statut, raison_sociale: 'RESIDENCE DE RECETTE', est_actif: true, est_sante: statut === 'VERIFIE', est_public: false,
    code_naf: '87.10A', libelle_naf: null, categorie_juridique: null, message: `Message ${statut}`,
  }, error: null });
  render(<MemoryRouter><InscriptionEtablissement parcours={parcours} /></MemoryRouter>);
  const siret = screen.getByLabelText('SIRET * (14 chiffres)');
  fireEvent.change(siret, { target: { value: '90000000000001' } });
  fireEvent.blur(siret);
}

beforeEach(() => { vi.clearAllMocks(); });

describe('Complétion établissement : vérification du SIRET', () => {
  it('un SIRET vérifié n’annonce pas une publication immédiate et nomme ce qui reste', async () => {
    verifierSiret('VERIFIE');
    expect(await screen.findByText(/Avant de publier, il restera à signer le contrat de service/)).toBeInTheDocument();
    expect(screen.queryByText(/publier des missions immédiatement/)).not.toBeInTheDocument();
  });

  it('contre-épreuve : un SIRET à contrôler n’annonce ni délai ni publication', async () => {
    verifierSiret('ALERTE');
    expect(await screen.findByText('Le SIRET sera contrôlé par l’équipe Jolene avant toute publication.')).toBeInTheDocument();
    expect(screen.queryByText(/Avant de publier, il restera/)).not.toBeInTheDocument();
    expect(screen.queryByText(/24-48/)).not.toBeInTheDocument();
  });
});
