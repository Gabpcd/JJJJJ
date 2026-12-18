import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ActiverEtablissement from './ActiverEtablissement';

// jsdom n'implémente pas scrollIntoView (le bouton « Vérifier mon établissement » fait défiler jusqu'à l'étape).
Element.prototype.scrollIntoView = vi.fn();

const mocks = vi.hoisted(() => ({
  dossier: {} as Record<string, unknown>,
  contact: [] as string[],
  scope: { user: { id: 'recette' }, etablissementId: 'etab-recette', loading: false },
}));

function requete(resultat: () => unknown) {
  const chaine: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'order', 'limit']) chaine[m] = () => chaine;
  chaine.maybeSingle = () => Promise.resolve({ data: resultat(), error: null });
  return chaine;
}

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: (table: string) => requete(() => (table === 'etablissements' ? mocks.dossier : { version: 'v-test' })),
    rpc: vi.fn(), functions: { invoke: vi.fn() }, storage: { from: vi.fn() },
  },
}));
vi.mock('@/hooks/useEtablissementScope', () => ({
  useEtablissementScope: () => mocks.scope,
}));
vi.mock('@/components/LayoutApp', () => ({ LayoutApp: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock('@/hooks/usePageTitle', () => ({ usePageTitle: vi.fn() }));
vi.mock('@/components/SignatureCanvas', () => ({ default: () => null }));
vi.mock('@/components/ModalContacterJolene', () => ({
  ModalContacterJolene: ({ open, source }: { open: boolean; source: string }) => {
    if (open) mocks.contact.push(source);
    return open ? <div role="dialog" aria-label="Contacter Jolene" /> : null;
  },
}));

const base = {
  verification_source_version: 1, nom: 'Résidence de recette', siret: '90000000000001', siret_verifie: true,
  statut_verification: 'EN_COURS', peut_publier_missions: false, type: 'EHPAD', email_contact: null,
  contrat_service_signe: true, contrat_service_signe_le: '2026-12-01T10:00:00Z',
  finess: '750000001', finess_verifie: true, finess_raison_sociale: null,
  representant_nom: 'Test', representant_prenom: 'Recette', representant_identite_verifiee: false,
  justificatif_fonction_verifie: false, email_contact_verifie: false, rattachement_methode: null, rattachement_verifie: false,
  representant_piece_s3_key: null, justificatif_fonction_s3_key: null, motif_rejet: null,
  mode_paiement_commission: null, stripe_sepa_payment_method_id: null, jour_paie_habituel: null,
};

function rendre() {
  render(<MemoryRouter initialEntries={['/etablissement/activer']}><Routes>
    <Route path="/etablissement/activer" element={<ActiverEtablissement />} />
    <Route path="/etablissement/missions/creer" element={<h1>Formulaire de mission</h1>} />
  </Routes></MemoryRouter>);
}

beforeEach(() => { mocks.dossier = { ...base }; mocks.contact = []; });

describe('Activation : ce qui reste à faire avant la première mission', () => {
  it('affiche le SIRET vérifié dans l’étape de vérification', async () => {
    rendre();
    expect(await screen.findByTestId('activation-siret')).toHaveTextContent('Vérifié auprès de l’INSEE — SIRET 90000000000001.');
  });

  it('contre-épreuve : un SIRET non vérifié est nommé comme bloquant, avec un contact', async () => {
    mocks.dossier = { ...base, siret_verifie: false };
    rendre();
    const siret = await screen.findByTestId('activation-siret');
    expect(siret).toHaveTextContent('Cette vérification est nécessaire pour publier');
    fireEvent.click(screen.getAllByRole('button', { name: 'Contacter l’équipe Jolene' })[1]);
    expect(mocks.contact).toContain('activation-etablissement');
  });

  it('dit qu’une pièce déposée est reçue, même après rechargement', async () => {
    mocks.dossier = { ...base, representant_piece_s3_key: 'etab/piece.pdf', justificatif_fonction_s3_key: 'etab/justif.pdf' };
    rendre();
    expect(await screen.findByText(/^Pièce d’identité reçue\./)).toBeInTheDocument();
    expect(screen.getByText(/^Justificatif reçu\./)).toBeInTheDocument();
  });

  it('contre-épreuve : sans pièce déposée, aucun « reçu »', async () => {
    rendre();
    await screen.findByTestId('activation-siret');
    expect(screen.queryByText(/^Pièce d’identité reçue\./)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Justificatif reçu\./)).not.toBeInTheDocument();
  });

  it('affiche le motif d’un refus', async () => {
    mocks.dossier = { ...base, statut_verification: 'REJETE', motif_rejet: 'Le justificatif ne mentionne pas l’établissement.' };
    rendre();
    expect(await screen.findByText('L’équipe Jolene n’a pas pu valider votre dossier.')).toBeInTheDocument();
    expect(screen.getByTestId('refus-dossier')).toHaveTextContent('Motif indiqué par l’équipe Jolene : Le justificatif ne mentionne pas l’établissement.');
  });

  it('refus du FINESS en revue manuelle (statut resté EN_COURS) : le motif est affiché', async () => {
    mocks.dossier = { ...base, finess_verifie: false, motif_rejet: 'FINESS rejete en revue manuelle : Le numéro correspond à une autre structure.' };
    rendre();
    expect(await screen.findByText('Le numéro FINESS n’a pas été validé par l’équipe Jolene : Le numéro correspond à une autre structure. Corrigez-le ci-dessous ou contactez l’équipe Jolene.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Vérifier mon établissement/ }));
    expect(await screen.findByTestId('motif-refus-finess')).toHaveTextContent('Numéro FINESS non validé par l’équipe Jolene : Le numéro correspond à une autre structure.');
  });

  it('contre-épreuve : FINESS validé depuis, l’ancien motif n’est plus montré', async () => {
    mocks.dossier = { ...base, finess_verifie: true, motif_rejet: 'FINESS rejete en revue manuelle : ancien motif.' };
    rendre();
    await screen.findByTestId('activation-siret');
    expect(screen.queryByText(/ancien motif/)).not.toBeInTheDocument();
  });

  it('dossier complet mais refusé : ne prétend pas qu’une validation est en cours', async () => {
    mocks.dossier = { ...base, statut_verification: 'REJETE', motif_rejet: 'Pièce illisible.', representant_identite_verifiee: true, rattachement_verifie: true, rattachement_methode: 'AUTO_DIRIGEANT' };
    rendre();
    expect((await screen.findAllByText('Dossier non validé')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Dossier complet — validation finale en cours')).not.toBeInTheDocument();
  });

  it('dossier complet : statut en clair, sans code brut', async () => {
    mocks.dossier = { ...base, representant_identite_verifiee: true, rattachement_verifie: true, rattachement_methode: 'AUTO_DIRIGEANT' };
    rendre();
    expect(await screen.findByText('Dossier complet — validation finale en cours')).toBeInTheDocument();
    expect(screen.queryByText(/EN_COURS/)).not.toBeInTheDocument();
  });

  it('pendant l’activation, la mission peut déjà être préparée', async () => {
    rendre();
    fireEvent.click(await screen.findByRole('button', { name: 'Préparer ma mission' }));
    expect(screen.getByRole('heading', { name: 'Formulaire de mission' })).toBeInTheDocument();
  });

  it('établissement activé : mène directement à la publication', async () => {
    mocks.dossier = { ...base, statut_verification: 'VERIFIE', peut_publier_missions: true, representant_identite_verifiee: true, rattachement_verifie: true, rattachement_methode: 'AUTO_DIRIGEANT' };
    rendre();
    expect(screen.queryByRole('button', { name: 'Préparer ma mission' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Publier une mission' }));
    expect(screen.getByRole('heading', { name: 'Formulaire de mission' })).toBeInTheDocument();
  });
});
