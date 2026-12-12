import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ListeContratsContent, contratCorrespondAuFiltre } from './ListeContrats';

// Liste des contrats (soignant : onglet de « Mes documents », établissement : /etablissement/contrats) : un contrat
// rompu porte la pastille existante « ❌ Annulé », plus d'appel « Signer », et quitte le filtre « En attente ».
const mocks = vi.hoisted(() => ({ contrats: [] as any[], viewport: 'desktop' as 'desktop' | 'mobile',
  scope: { user: { id: 'utilisateur-recette' }, etablissementId: 'etab-recette' } }));
vi.mock('@/hooks/useEtablissementScope', () => ({ useEtablissementScope: () => mocks.scope }));
vi.mock('@/components/AccesEtablissement', () => ({
  AccesEtablissement: ({ children }: any) => <>{children}</>,
  ErreurRubriqueEtablissement: () => <p>Contrats indisponibles</p>,
}));
vi.mock('@/hooks/useViewport', () => ({ useViewport: () => ({ estMobile: mocks.viewport === 'mobile' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => {
  const query: any = { select: () => query, eq: () => query, order: async () => ({ data: mocks.contrats, error: null }) };
  return query;
} } }));

const contrat = (numero: string, statut: string, extra: Record<string, unknown> = {}) => ({
  id: `id-${numero}`, mission_id: 'mission-recette', numero_contrat: numero, type_contrat: 'LIBERAL', statut,
  soignant_id: 'utilisateur-recette', etablissement_id: 'etab-recette', signature_soignant: false,
  signature_etablissement: false, cree_le: '2026-12-12T08:00:00Z', missions: { intitule: 'Mission fictive' }, ...extra,
});

beforeEach(() => {
  mocks.contrats = [
    contrat('SIM-ATTENTE', 'EN_ATTENTE_SIGNATURES'),
    contrat('SIM-RUPTURE-SOIGNANT', 'RUPTURE_SOIGNANT'),
    contrat('SIM-RUPTURE-ETAB', 'RUPTURE_ETAB', { signature_soignant: true, signature_etablissement: true }),
  ];
});

describe('filtres', () => {
  it.each(['RUPTURE_SOIGNANT', 'RUPTURE_ETAB'])('%s sort de « En attente » et rejoint « Annulés »', statut => {
    expect(contratCorrespondAuFiltre(statut, 'EN_ATTENTE_SIGNATURES')).toBe(false);
    expect(contratCorrespondAuFiltre(statut, 'ANNULE')).toBe(true);
    expect(contratCorrespondAuFiltre(statut, 'SIGNE_COMPLET')).toBe(false);
    expect(contratCorrespondAuFiltre(statut, 'Tous')).toBe(true);
  });

  it('les statuts existants restent dans leurs filtres', () => {
    for (const statut of ['BROUILLON', 'EN_ATTENTE_SIGNATURES', 'SIGNE_SOIGNANT', 'SIGNE_ETABLISSEMENT']) {
      expect(contratCorrespondAuFiltre(statut, 'EN_ATTENTE_SIGNATURES')).toBe(true);
    }
    for (const statut of ['SIGNE_COMPLET', 'ANNULE', 'EXPIRE', 'REFUSE']) {
      expect(contratCorrespondAuFiltre(statut, 'EN_ATTENTE_SIGNATURES')).toBe(false);
    }
    expect(contratCorrespondAuFiltre('SIGNE_COMPLET', 'SIGNE_COMPLET')).toBe(true);
    expect(contratCorrespondAuFiltre('ANNULE', 'ANNULE')).toBe(true);
    expect(contratCorrespondAuFiltre('EXPIRE', 'ANNULE')).toBe(false);
  });
});

describe.each(['SOIGNANT', 'ADMIN_ETABLISSEMENT'] as const)('%s', role => {
  it.each(['mobile', 'desktop'] as const)('cartes et tableau (%s) : un contrat rompu est clos', async viewport => {
    mocks.viewport = viewport;
    render(<MemoryRouter><ListeContratsContent role={role} /></MemoryRouter>);
    const attente = (await screen.findAllByText('SIM-ATTENTE'))[0];
    const conteneur = (numero: string) => {
      const cellule = screen.getAllByText(numero)[0];
      const ligne = viewport === 'desktop' ? cellule.closest('tr') : cellule.closest('.space-y-2');
      expect(ligne).not.toBeNull();
      return ligne as HTMLElement;
    };
    const ligneAttente = conteneur('SIM-ATTENTE');
    expect(within(ligneAttente).getByText('⏳ En attente')).toBeInTheDocument();
    expect(within(ligneAttente).getByRole('button', { name: /Signer/ })).toBeInTheDocument();
    expect(attente).toBeInTheDocument();
    for (const numero of ['SIM-RUPTURE-SOIGNANT', 'SIM-RUPTURE-ETAB']) {
      const ligne = conteneur(numero);
      expect(within(ligne).getByText('❌ Annulé')).toBeInTheDocument();
      expect(within(ligne).queryByText('⏳ En attente')).not.toBeInTheDocument();
      expect(within(ligne).queryByRole('button', { name: /Signer/ })).not.toBeInTheDocument();
      expect(within(ligne).getByRole('button', { name: /^Voir/ })).toBeInTheDocument();
    }
  });
});
