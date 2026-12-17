const role = vi.hoisted(() => ({ parcours: null as null | Record<string, unknown> }));
vi.mock('@/hooks/useRole', () => ({ useRole: () => ({ parcours: role.parcours, loading: false }) }));
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FormulaireMission } from './FormulaireMission';

type ReponseRpc = { data: unknown; error: unknown };

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.stubGlobal('ResizeObserver', ResizeObserverMock);
Element.prototype.scrollIntoView = vi.fn();

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  afficherNotification: vi.fn(),
  recapData: null as Record<string, unknown> | null,
  user: { id: 'etablissement-test', email: 'etab-test@jolene.app' },
  // Ligne parcours_inscription du compte : absente pour un membre invité ou un compte de l'ancien parcours.
  ligneParcours: { user_id: 'etablissement-test', type_compte: 'ETABLISSEMENT', donnees: {} } as Record<string, unknown> | null,
}));

vi.mock('@/lib/inscriptionProgressive', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/inscriptionProgressive')>()),
  chargerParcours: () => Promise.resolve(mocks.ligneParcours),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mocks.user }),
}));

vi.mock('@/contexts/NotificationContext', () => ({
  useNotification: () => ({ afficherNotification: mocks.afficherNotification }),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: mocks.rpc,
    from: vi.fn(() => {
      throw new Error('Aucune lecture de table attendue dans ce parcours de création.');
    }),
  },
}));

vi.mock('@/components/WarningRist', () => ({ WarningRist: () => null }));
vi.mock('@/components/EncartCommissionDegressif', () => ({
  EncartFraisMission: () => null,
  FournisseurCacheEstimationFrais: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/components/mission/ModalRecapMission', () => ({
  ModalRecapMission: ({ data, onConfirmer }: { data: Record<string, unknown>; onConfirmer: () => void }) => {
    mocks.recapData = data;
    return (
      <div role="dialog" aria-label="Récapitulatif avant publication">
        <p>Récapitulatif avant publication</p>
        <p>{String(data.intitule)}</p>
        <p>{String(data.profession)}</p>
        <button type="button" onClick={onConfirmer}>Confirmer la publication</button>
      </div>
    );
  },
}));

function promesseControlee<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const etablissementVerifie = {
  id: 'etablissement-test',
  type: 'CLINIQUE_PRIVEE',
  est_secteur_public: false,
  rist_plafond_actif: false,
  taux_commission_negocie: 15,
  tolerance_gps_metres: 100,
  siret: '12345678901234',
  contrat_service_signe: true,
  statut_verification: 'VERIFIE',
  peut_publier_missions: true,
};

async function remplirChampsEtPlanning() {
  act(() => {
    fireEvent.change(screen.getByLabelText('Intitulé *'), {
      target: { value: 'IDE — test conservation du formulaire' },
    });
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Description conservée pendant la vérification.' },
    });
    fireEvent.change(screen.getByLabelText('Service'), {
      target: { value: 'Soins continus' },
    });
    fireEvent.change(screen.getByLabelText(/Taux horaire (?:proposé|brut|des honoraires)/i), {
      target: { value: '32' },
    });
    fireEvent.input(screen.getByLabelText('Première date affichée *'), {
      target: { value: '2099-08-03' },
    });
    fireEvent.input(screen.getByLabelText('Dernière date affichée *'), {
      target: { value: '2099-08-03' },
    });
  });
  const toutesLesDates = await screen.findByRole('button', { name: 'Toutes les dates' });
  act(() => fireEvent.click(toutesLesDates));
  await waitFor(() => {
    expect(within(screen.getByTestId('jour-planning-2099-08-03')).getByRole('checkbox')).toBeChecked();
  });
}

function verifierValeursConservees() {
  expect(screen.getByLabelText('Intitulé *')).toHaveValue('IDE — test conservation du formulaire');
  expect(screen.getByLabelText('Description')).toHaveValue('Description conservée pendant la vérification.');
  expect(screen.getByLabelText('Service')).toHaveValue('Soins continus');
  expect(screen.getByLabelText(/Taux horaire (?:proposé|brut|des honoraires)/i)).toHaveValue(32);
  expect(screen.getByLabelText('Première date affichée *')).toHaveValue('2099-08-03');
  expect(screen.getByLabelText('Dernière date affichée *')).toHaveValue('2099-08-03');
  expect(within(screen.getByTestId('jour-planning-2099-08-03')).getByRole('checkbox')).toBeChecked();
  expect(document.getElementById('mission-profession')).toHaveTextContent(/Infirmier.*IDE/i);
}

async function choisirIde() {
  const profession = document.getElementById('mission-profession');
  expect(profession).not.toBeNull();
  act(() => fireEvent.click(profession!));
  const optionIde = await screen.findByTestId('profession-option-IDE');
  act(() => fireEvent.click(optionIde));
}


const etablissementNonActive = {
  ...etablissementVerifie,
  contrat_service_signe: false,
  contrat_service_signe_le: null,
  statut_verification: 'EN_COURS',
  peut_publier_missions: false,
};

function simulerRpc(etablissement: Record<string, unknown>, brouillon: () => Promise<ReponseRpc> = () => Promise.resolve({ data: { user_id: 'etablissement-test', type_compte: 'ETABLISSEMENT', donnees: {} }, error: null })) {
  mocks.rpc.mockImplementation((fonction: string) => {
    if (fonction === 'fn_param_bool') return Promise.resolve({ data: false, error: null });
    if (fonction === 'fn_mon_etablissement_complet') return Promise.resolve({ data: etablissement, error: null });
    if (fonction === 'fn_mode_exercice') {
      return Promise.resolve({ data: { niveau: 'NON_PROPOSE', categorie: 'prive', source_libelle: 'Mission proposée en salarié.', source_force: 'CONFORMITE_JOLENE', source_url: null }, error: null });
    }
    if (fonction === 'fn_enregistrer_parcours_inscription') return brouillon();
    if (fonction === 'fn_obtenir_parcours_inscription' || fonction === 'fn_mon_parcours_inscription') return Promise.resolve({ data: null, error: null });
    throw new Error(`RPC inattendue : ${fonction}`);
  });
}

async function remplirMissionComplete() {
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('fn_mon_etablissement_complet'));
  await remplirChampsEtPlanning();
  await choisirIde();
  await waitFor(() => expect(screen.queryByText("Vérification du mode d'exercice…")).not.toBeInTheDocument());
  act(() => fireEvent.click(screen.getByRole('radio', { name: /Soin à finalité thérapeutique/i })));
}

function rendre(url = '/etablissement/missions/creer?inscription=1') {
  render(<MemoryRouter initialEntries={[url]}><FormulaireMission /></MemoryRouter>);
}

describe('FormulaireMission — établissement pas encore activé', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    role.parcours = null;
    mocks.ligneParcours = { user_id: 'etablissement-test', type_compte: 'ETABLISSEMENT', donnees: {} };
  });

  it('dit ce qui manque pour publier et garde la saisie en brouillon', async () => {
    simulerRpc(etablissementNonActive);
    rendre();
    await remplirMissionComplete();

    const publier = screen.getByRole('button', { name: /Publier la mission/ });
    expect(publier).toBeDisabled();
    expect(publier).toHaveAccessibleDescription('Pour publier, il reste : signer le contrat de service ; terminer la vérification de l’établissement.');
    expect(screen.getByText(/vous la retrouverez sur cette page/)).toBeInTheDocument();
    // La nature TVA n'est pas une clé du brouillon : l'écran le dit au lieu de la perdre en silence.
    expect(screen.getByText('La nature de TVA n’est pas gardée dans le brouillon : elle sera à choisir de nouveau.')).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' })); });
    expect(mocks.rpc).toHaveBeenCalledWith('fn_enregistrer_parcours_inscription', {
      p_donnees: {
        brouillonMission: true,
        missionFormulaire: expect.objectContaining({
          intitule: 'IDE — test conservation du formulaire',
          description: 'Description conservée pendant la vérification.',
          profession: 'IDE',
          service: 'Soins continus',
          tauxHoraire: '32',
          contratPreference: 'TOUS',
          creneaux: [expect.objectContaining({ debut: expect.stringContaining('2099-08-03') })],
        }),
      },
    });
    expect(await screen.findByText('Brouillon enregistré. Il vous attend sur cette page.')).toBeInTheDocument();
    verifierValeursConservees();
  });

  it('annonce l’échec de l’enregistrement du brouillon sans perdre la saisie', async () => {
    simulerRpc(etablissementNonActive, () => Promise.resolve({ data: null, error: { code: 'P0002', message: 'Inscription introuvable' } }));
    rendre();
    await remplirMissionComplete();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le brouillon' })); });
    await waitFor(() => expect(mocks.afficherNotification).toHaveBeenCalledWith({
      type: 'erreur', message: 'Le brouillon n’a pas pu être enregistré. Réessayez ou contactez l’équipe Jolene.',
    }));
    expect(screen.queryByText('Brouillon enregistré. Il vous attend sur cette page.')).not.toBeInTheDocument();
    verifierValeursConservees();
  });

  it('compte sans ligne d’inscription (membre invité, ancien parcours) : pas de bouton, la perte de la saisie est dite', async () => {
    mocks.ligneParcours = null;
    simulerRpc(etablissementNonActive);
    rendre();
    await remplirMissionComplete();
    expect(screen.queryByRole('button', { name: 'Enregistrer le brouillon' })).not.toBeInTheDocument();
    expect(screen.getByTestId('brouillon-indisponible')).toHaveTextContent(
      'Votre établissement n’est pas encore activé. Cette saisie ne peut pas être enregistrée depuis ce compte : elle sera perdue si vous quittez la page. Vous pourrez publier la mission une fois l’activation terminée.');
    expect(screen.queryByText(/vous la retrouverez sur cette page/)).not.toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_enregistrer_parcours_inscription', expect.anything());
  });

  it('la liste n’est pas une région vivante ; seule l’étape ou la liste vide est annoncée', async () => {
    simulerRpc(etablissementVerifie);
    rendre();
    await waitFor(() => expect(screen.getByText(/Pour publier, il reste/)).toBeInTheDocument());
    const liste = screen.getByText(/Pour publier, il reste/);
    expect(liste).not.toHaveAttribute('role');
    expect(liste.closest('[aria-live],[role="status"]')).toBeNull();
    const annonce = screen.getByTestId('annonce-manques-publication');
    expect(annonce).toHaveAttribute('aria-live', 'polite');
    expect(annonce).toHaveTextContent('');
    await remplirChampsEtPlanning();
    await choisirIde();
    // Un champ rempli ne déclenche aucune annonce tant que la liste n'est pas vide.
    expect(annonce).toHaveTextContent('');
    await waitFor(() => expect(screen.queryByText("Vérification du mode d'exercice…")).not.toBeInTheDocument());
    act(() => fireEvent.click(screen.getByRole('radio', { name: /Soin à finalité thérapeutique/i })));
    await waitFor(() => expect(annonce).toHaveTextContent('Tout est renseigné pour publier.'));
  });

  it('modification d’une mission : jamais « Pour publier, il reste »', async () => {
    simulerRpc(etablissementVerifie);
    render(<MemoryRouter initialEntries={['/etablissement/missions/m1/modifier']}><FormulaireMission modeEdition missionSource={{ id: 'm1', intitule: '', statut: 'OUVERTE' }} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/il reste/)).toBeInTheDocument());
    expect(screen.getByText(/il reste/)).toHaveTextContent(/^Pour enregistrer les modifications, il reste : /);
    expect(screen.queryByText(/Pour publier, il reste/)).not.toBeInTheDocument();
  });

  it('officine : le bouton grisé est expliqué dans la liste', async () => {
    simulerRpc({ ...etablissementVerifie, type: 'PHARMACIE_OFFICINE' });
    rendre();
    await waitFor(() => expect(screen.getByText(/Pour publier, il reste/)).toHaveTextContent(
      'une mission proposée sur Jolene (les remplacements de titulaire d’officine ne le sont pas)'));
  });

  it('contre-épreuve : établissement activé, ni liste de manques ni brouillon', async () => {
    simulerRpc(etablissementVerifie);
    rendre();
    await remplirMissionComplete();
    expect(screen.getByRole('button', { name: /Publier la mission/ })).toBeEnabled();
    expect(screen.queryByText(/Pour publier, il reste/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enregistrer le brouillon' })).not.toBeInTheDocument();
  });

  it('liste les champs manquants du formulaire, dérivés des mêmes conditions que le bouton', async () => {
    simulerRpc(etablissementVerifie);
    rendre();
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('fn_mon_etablissement_complet'));
    await waitFor(() => expect(screen.getByText(/Pour publier, il reste/)).toHaveTextContent(
      'Pour publier, il reste : l’intitulé ; la profession ; le taux horaire ; la nature TVA de la prestation ; au moins un créneau valide.',
    ));
    expect(screen.getByRole('button', { name: /Publier la mission/ })).toBeDisabled();
  });
});

describe('FormulaireMission — préparation avant la création de l’établissement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    role.parcours = { user_id: 'etablissement-test', type_compte: 'ETABLISSEMENT', donnees: {} };
  });

  it('le bouton dit ce qu’il fait : enregistrer puis compléter l’établissement, rien n’est publié', async () => {
    mocks.rpc.mockImplementation(() => Promise.resolve({ data: null, error: null }));
    rendre('/etablissement/missions/creer');
    const bouton = await screen.findByRole('button', { name: 'Enregistrer et compléter mon établissement' });
    expect(bouton).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Publier la mission/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Rien n’est publié à cette étape/)).toBeInTheDocument();
    expect(screen.queryByText(/Pour publier, il reste/)).not.toBeInTheDocument();
  });
});
