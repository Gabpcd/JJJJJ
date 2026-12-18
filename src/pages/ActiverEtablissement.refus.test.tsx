import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ActiverEtablissement from './ActiverEtablissement';

// Page d'activation d'un dossier refusé : l'adresse écrite dans le message de refus tient lieu de contact. Le bouton
// de contact du bandeau (il suivrait cette adresse), le lien de contact du bas de l'étape de vérification et la phrase
// sur la préparation de la mission « jusqu'à la fin de l'activation » ne sont pas affichés. Le bouton du bloc SIRET
// reste : sa phrase demande de contacter l'équipe, phrase et bouton vont ensemble. Aucun texte n'est modifié : les
// blocs existants sont affichés ou non selon le statut du dossier.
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
vi.mock('@/hooks/useEtablissementScope', () => ({ useEtablissementScope: () => mocks.scope }));
vi.mock('@/components/LayoutApp', () => ({ LayoutApp: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock('@/hooks/usePageTitle', () => ({ usePageTitle: vi.fn() }));
vi.mock('@/components/SignatureCanvas', () => ({ default: () => null }));
vi.mock('@/components/ModalContacterJolene', () => ({
  ModalContacterJolene: ({ open, source }: { open: boolean; source: string }) => {
    if (open) mocks.contact.push(source);
    return open ? <div role="dialog" aria-label="Contacter Jolene" /> : null;
  },
}));

// Dossier en cours, contrat signé, vérification incomplète (identité et rattachement à faire).
const enCours = {
  verification_source_version: 1, nom: 'Résidence de recette', siret: '90000000000001', siret_verifie: true,
  statut_verification: 'EN_COURS', peut_publier_missions: false, type: 'EHPAD', email_contact: null,
  contrat_service_signe: true, contrat_service_signe_le: '2026-12-01T10:00:00Z',
  finess: '750000001', finess_verifie: true, finess_raison_sociale: null,
  representant_nom: 'Test', representant_prenom: 'Recette', representant_identite_verifiee: false,
  justificatif_fonction_verifie: false, email_contact_verifie: false, rattachement_methode: null, rattachement_verifie: false,
  representant_piece_s3_key: null, justificatif_fonction_s3_key: null, motif_rejet: null,
  mode_paiement_commission: null, stripe_sepa_payment_method_id: null, jour_paie_habituel: null,
};
const complet = { representant_identite_verifiee: true, rattachement_verifie: true, rattachement_methode: 'AUTO_DIRIGEANT' };
const refuse = { statut_verification: 'REJETE', motif_rejet: 'Le justificatif ne mentionne pas l’établissement.' };

const PHRASE = 'Vous pouvez déjà préparer votre mission : elle reste en brouillon jusqu’à la fin de l’activation.';
const CONTACT = /Contacter l’équipe Jolene/;

function rendre() {
  render(<MemoryRouter initialEntries={['/etablissement/activer']}><Routes>
    <Route path="/etablissement/activer" element={<ActiverEtablissement />} />
    <Route path="/etablissement/missions/creer" element={<h1>Formulaire de mission</h1>} />
  </Routes></MemoryRouter>);
}
const liensAdresse = () => screen.queryAllByRole('link').filter((a) => a.getAttribute('href')?.startsWith('mailto:'));
const commandesContact = () => screen.queryAllByRole('button', { name: CONTACT });

beforeEach(() => { mocks.dossier = { ...enCours }; mocks.contact = []; });

describe('Activation — dossier refusé : pas de bouton de contact à la suite de l’adresse, pas de phrase sur le brouillon', () => {
  it('dossier complet refusé : l’adresse du message de refus, aucune commande de contact, phrase absente', async () => {
    mocks.dossier = { ...enCours, ...complet, ...refuse };
    rendre();
    const refus = await screen.findByTestId('refus-dossier');
    expect(refus).toHaveTextContent('Pour reprendre votre dossier, écrivez à support@jolene.app.');
    expect(within(refus).getByRole('link', { name: 'support@jolene.app' })).toHaveAttribute('href', 'mailto:support@jolene.app');
    expect(liensAdresse()).toHaveLength(1);
    expect(commandesContact()).toHaveLength(0);
    expect(screen.queryByText(PHRASE)).not.toBeInTheDocument();
    // Seuls la phrase et les commandes de contact sont retirées : les autres commandes du bandeau restent.
    expect(screen.getByRole('button', { name: /Vérifier mon établissement/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Préparer ma mission' })).toBeInTheDocument();
    expect(mocks.contact).toEqual([]);
  });

  it('dossier refusé avec des pièces à reprendre, SIRET vérifié : étape ouverte, aucune commande de contact', async () => {
    mocks.dossier = { ...enCours, ...refuse, motif_rejet: null };
    rendre();
    const refus = await screen.findByTestId('refus-dossier');
    expect(refus).toHaveTextContent('Reprenez les éléments à compléter ci-dessous, ou écrivez à support@jolene.app.');
    // L'étape 2 est ouverte : son texte de bas d'étape reste, sans son lien de contact.
    expect(await screen.findByTestId('activation-siret')).toHaveTextContent('Vérifié auprès de l’INSEE');
    expect(screen.getByText(/^Si aucune de ces méthodes n'aboutit/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Une question sur votre dossier/ })).not.toBeInTheDocument();
    expect(liensAdresse()).toHaveLength(1);
    expect(commandesContact()).toHaveLength(0);
    expect(screen.queryByText(PHRASE)).not.toBeInTheDocument();
  });

  it('dossier refusé, SIRET non vérifié : la phrase du bloc SIRET garde son bouton de contact, seul bouton de contact de la page', async () => {
    mocks.dossier = { ...enCours, ...refuse, motif_rejet: null, siret_verifie: false };
    rendre();
    const refus = await screen.findByTestId('refus-dossier');
    expect(refus).toHaveTextContent('Reprenez les éléments à compléter ci-dessous, ou écrivez à support@jolene.app.');
    const blocSiret = await screen.findByTestId('activation-siret');
    expect(blocSiret).toHaveTextContent('Cette vérification est nécessaire pour publier : contactez l’équipe Jolene pour la faire aboutir.');
    const bouton = within(blocSiret).getByRole('button', { name: 'Contacter l’équipe Jolene' });
    // Seul bouton de contact : ni celui du bandeau (à la suite de l'adresse), ni le lien du bas de l'étape.
    expect(commandesContact()).toEqual([bouton]);
    expect(screen.getByText(/^Si aucune de ces méthodes n'aboutit/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Une question sur votre dossier/ })).not.toBeInTheDocument();
    expect(liensAdresse()).toHaveLength(1);
    expect(screen.queryByText(PHRASE)).not.toBeInTheDocument();
    // Le bouton ouvre le formulaire de contact, comme sur un dossier en cours.
    expect(screen.queryByRole('dialog', { name: 'Contacter Jolene' })).not.toBeInTheDocument();
    fireEvent.click(bouton);
    expect(screen.getByRole('dialog', { name: 'Contacter Jolene' })).toBeInTheDocument();
    expect(mocks.contact.length).toBeGreaterThan(0);
  });

  it('contre-épreuve — dossier en cours : phrase affichée, commandes de contact présentes, aucune adresse', async () => {
    mocks.dossier = { ...enCours, siret_verifie: false };
    rendre();
    await screen.findByTestId('activation-siret');
    expect(screen.getByText(PHRASE)).toBeInTheDocument();
    // Bandeau de statut, bloc SIRET, bas de l'étape 2.
    expect(commandesContact()).toHaveLength(3);
    expect(liensAdresse()).toHaveLength(0);
    expect(screen.queryByTestId('refus-dossier')).not.toBeInTheDocument();
  });

  it('contre-épreuve — FINESS refusé en revue manuelle (dossier resté en cours) : phrase et contact inchangés', async () => {
    mocks.dossier = { ...enCours, finess_verifie: false, motif_rejet: 'FINESS rejete en revue manuelle : Le numéro correspond à une autre structure.' };
    rendre();
    expect(await screen.findByText(/Corrigez-le ci-dessous ou contactez l’équipe Jolene\.$/)).toBeInTheDocument();
    expect(screen.getByText(PHRASE)).toBeInTheDocument();
    expect(commandesContact().length).toBeGreaterThan(0);
  });

  it('contre-épreuve — dossier complet en attente de validation : phrase et contact inchangés', async () => {
    mocks.dossier = { ...enCours, ...complet };
    rendre();
    expect(await screen.findByText('Dossier complet — validation finale en cours')).toBeInTheDocument();
    expect(screen.getByText(PHRASE)).toBeInTheDocument();
    expect(commandesContact()).toHaveLength(1);
  });
});
