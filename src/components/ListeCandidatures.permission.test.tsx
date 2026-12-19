import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ListeCandidatures } from './ListeCandidatures';

// Commandes « Accepter » et « Refuser » d'une candidature : rendues à l'administration de la plateforme, ou au compte
// qui a la permission candidatures sur l'établissement de la mission (SiPermissionCandidatures, vrai hook
// useEtabPermissions, fn_mes_permissions_etab simulée). Masquées pendant la lecture des droits et quand elle a abouti
// sans la permission ; rendues quand la lecture échoue (réseau, serveur), la décision ne dépendant pas de cette
// lecture. Contrôle serveur de chaque décision : fn_traiter_candidature. La liste, elle, reste lisible dans tous les cas.
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), auth: { user: { id: 'membre-id' } } }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc, from: mocks.from } }));

const ETAB_COURANT = 'etab-courant';
const ETAB_MISSION = 'etab-mission';
const creneaux = [{ id: 'creneau-1', debut: '2026-07-30T08:00:00+02:00', fin: '2026-07-30T16:00:00+02:00', est_pause: false, type_creneau: 'PREVISIONNEL' }];
const SOIGNANTS: Record<string, { id: string; prenom: string; nom: string; profession: string; total_missions_terminees: number }> = {
  'sg-1': { id: 'sg-1', prenom: 'Marie', nom: 'Lefèvre', profession: 'IDE', total_missions_terminees: 0 },
  'sg-2': { id: 'sg-2', prenom: 'Noé', nom: 'Garnier', profession: 'IDE', total_missions_terminees: 0 },
  'sg-3': { id: 'sg-3', prenom: 'Inès', nom: 'Roche', profession: 'IDE', total_missions_terminees: 0 },
};
const candidature = (id: string, soignant: string, statut = 'EN_ATTENTE') => (
  { id, soignant_id: soignant, message: null, statut, cree_le: '2026-07-01T10:00:00Z' }
);
let lignes: ReturnType<typeof candidature>[];

/**
 * Réponse de fn_mes_permissions_etab : droits lus, refus du serveur (`'refus'` : compte non connecté ou inactif,
 * `success: false`), compte sans rôle sur l'établissement (`'sans-role'`), lecture laissée sans réponse (`'en-cours'`)
 * ou en échec (`'echec'` : réseau, serveur).
 */
type Permissions = (etablissement: string) => { role: string; candidatures: boolean } | 'refus' | 'sans-role' | 'en-cours' | 'echec';
const parEtablissement = (droits: Record<string, boolean>): Permissions => etablissement => (
  { role: droits[etablissement] ? 'RH' : 'LECTURE_SEULE', candidatures: droits[etablissement] === true }
);

/**
 * Le « serveur » : candidatures et planning de la mission, profil de chaque candidat, permissions par établissement
 * demandé, réponse à une décision (`decision` ; par défaut acceptée).
 */
function servir(permissions: Permissions, decision: Record<string, unknown> = { success: true }) {
  mocks.from.mockImplementation((table: string) => {
    const builder: Record<string, unknown> = {};
    builder.select = vi.fn(() => builder);
    builder.eq = vi.fn(() => builder);
    builder.order = vi.fn(() => Promise.resolve({ data: table === 'mission_creneaux' ? creneaux : lignes, error: null }));
    return builder;
  });
  mocks.rpc.mockImplementation((nom: string, args: { p_etablissement_id?: string | null; p_soignant_id?: string }) => {
    if (nom === 'fn_soignant_pour_etablissement') return Promise.resolve({ data: SOIGNANTS[args.p_soignant_id ?? ''], error: null });
    if (nom === 'fn_mes_permissions_etab') {
      // Une lecture sans identifiant répond pour l'établissement courant du compte.
      const etablissement = args.p_etablissement_id ?? ETAB_COURANT;
      const droits = permissions(etablissement);
      if (droits === 'en-cours') return new Promise(() => {});
      if (droits === 'echec') return Promise.resolve({ data: null, error: { message: 'réseau' } });
      if (droits === 'refus') return Promise.resolve({ data: { success: false, role: null, permissions: {} }, error: null });
      if (droits === 'sans-role') return Promise.resolve({ data: { success: true, role: null, etablissement_id: null, permissions: {} }, error: null });
      return Promise.resolve({ data: { success: true, role: droits.role, etablissement_id: etablissement,
        permissions: { candidatures: droits.candidatures, lecture: true } }, error: null });
    }
    if (nom === 'fn_traiter_candidature_planning_v1') return Promise.resolve({ data: decision, error: null });
    return Promise.resolve({ data: { success: true }, error: null });
  });
}

const monter = (props: Partial<React.ComponentProps<typeof ListeCandidatures>> = {}) => render(
  <ListeCandidatures missionId="mission-1" etablissementId={ETAB_MISSION} missionCreneaux={creneaux} missionNbCreneaux={1}
    missionProfession="IDE" onAccepted={vi.fn()} onError={vi.fn()} onSuccess={vi.fn()} {...props} />,
);
const accepter = () => screen.queryAllByRole('button', { name: 'Accepter cette candidature' });
const refuser = () => screen.queryAllByRole('button', { name: 'Refuser cette candidature' });
const lecturesPermissions = () => mocks.rpc.mock.calls.filter(([nom]) => nom === 'fn_mes_permissions_etab').map(([, args]) => args);
const decisions = () => mocks.rpc.mock.calls.filter(([nom]) => nom === 'fn_traiter_candidature_planning_v1');
/** La liste est lue : candidat, section, rappel des conditions de l'article 8. */
async function listeLisible(nom = 'Marie Lefèvre') {
  expect(await screen.findByText(new RegExp(nom))).toBeInTheDocument();
  expect(screen.getByText(/^En attente \(\d+\)$/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /non-contournement et de recrutement direct — CGV art\. 8/ })).toBeInTheDocument();
}

beforeEach(() => {
  mocks.rpc.mockReset(); mocks.from.mockReset();
  lignes = [candidature('cand-1', 'sg-1')];
});

describe('Liste des candidatures — commandes « Accepter » et « Refuser » selon la permission candidatures', () => {
  for (const role of ['PROPRIETAIRE', 'ADMIN_GROUPE', 'RH']) {
    it(`${role} de l’établissement de la mission (permission candidatures) : les deux commandes`, async () => {
      servir(() => ({ role, candidatures: true }));
      monter({ etablissementId: ETAB_MISSION });
      await listeLisible();
      await waitFor(() => expect(accepter()).toHaveLength(1));
      expect(refuser()).toHaveLength(1);
      expect(accepter()[0]).toBeEnabled();
      expect(refuser()[0]).toBeEnabled();
      expect(lecturesPermissions()).toEqual([{ p_etablissement_id: ETAB_MISSION }]);
    });
  }

  for (const role of ['LECTURE_SEULE', 'POINTAGE_ONLY']) {
    it(`${role} (sans permission candidatures) : aucune des deux commandes, la liste reste lisible`, async () => {
      servir(() => ({ role, candidatures: false }));
      monter({ etablissementId: ETAB_MISSION });
      await listeLisible();
      await waitFor(() => expect(lecturesPermissions()).toEqual([{ p_etablissement_id: ETAB_MISSION }]));
      await waitFor(() => expect(accepter()).toHaveLength(0));
      expect(refuser()).toHaveLength(0);
      expect(screen.getByText('Pas encore d\'évaluation')).toBeInTheDocument();
      expect(decisions()).toEqual([]);
    });
  }

  it('permission inconnue (lecture en cours) : aucune commande, la liste est déjà lisible', async () => {
    servir(() => 'en-cours');
    monter({ etablissementId: ETAB_MISSION });
    await listeLisible();
    await waitFor(() => expect(lecturesPermissions()).toHaveLength(1));
    expect(accepter()).toHaveLength(0);
    expect(refuser()).toHaveLength(0);
  });

  for (const [reponse, titre] of [['refus', 'refusée par le serveur (`success: false`)'], ['sans-role', 'aboutie pour un compte sans rôle sur l’établissement']] as const) {
    it(`lecture de la permission ${titre} : aucune commande, la liste reste lisible`, async () => {
      servir(() => reponse);
      monter({ etablissementId: ETAB_MISSION });
      await listeLisible();
      await waitFor(() => expect(lecturesPermissions()).toEqual([{ p_etablissement_id: ETAB_MISSION }]));
      await waitFor(() => expect(screen.getByText('Pas encore d\'évaluation')).toBeInTheDocument());
      expect(accepter()).toHaveLength(0);
      expect(refuser()).toHaveLength(0);
      expect(decisions()).toEqual([]);
    });
  }

  it('administration de la plateforme : les deux commandes, sans lecture des permissions d’équipe', async () => {
    servir(() => ({ role: 'LECTURE_SEULE', candidatures: false }));
    monter({ administration: true, etablissementId: ETAB_MISSION });
    await listeLisible();
    expect(accepter()).toHaveLength(1);
    expect(refuser()).toHaveLength(1);
    expect(lecturesPermissions()).toEqual([]);
  });
});

// Lecture des droits en échec (réseau, serveur) : la permission est inconnue, pas refusée. Les deux commandes sont
// rendues, sans message ni reprise : décider d'une candidature ne dépend pas de cette lecture, et le serveur contrôle
// chaque décision (fn_traiter_candidature).
describe('Liste des candidatures — lecture des droits en échec', () => {
  it('les deux commandes sont rendues et agissent, aucun texte ajouté, la liste reste lisible', async () => {
    servir(() => 'echec');
    const onSuccess = vi.fn();
    monter({ etablissementId: ETAB_MISSION, onSuccess });
    await listeLisible();
    await waitFor(() => expect(accepter()).toHaveLength(1));
    expect(refuser()).toHaveLength(1);
    expect(accepter()[0]).toBeEnabled();
    expect(refuser()[0]).toBeEnabled();
    expect(lecturesPermissions()).toEqual([{ p_etablissement_id: ETAB_MISSION }]);
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    // « Accepter » ouvre le récapitulatif du planning, sans rien envoyer.
    fireEvent.click(accepter()[0]);
    expect(await screen.findByRole('heading', { name: 'Confirmer l’acceptation' })).toBeInTheDocument();
    expect(decisions()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Confirmer l’acceptation' })).toBeNull());

    // « Refuser » envoie la décision au serveur.
    fireEvent.click(refuser()[0]);
    await waitFor(() => expect(decisions()).toEqual([['fn_traiter_candidature_planning_v1', {
      p_candidature_id: 'cand-1', p_decision: 'REFUSEE', p_creneaux_confirmes: null, p_motif: 'Refusé par l\'établissement',
    }]]));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('Candidature refusée.'));
  });

  it('le serveur reste le contrôle : une décision qu’il refuse est dite par son message, la candidature reste en attente', async () => {
    // Réponse de fn_traiter_candidature à un compte sans la permission candidatures sur l'établissement de la mission.
    servir(() => 'echec', { error: 'Non autorisé' });
    const onError = vi.fn(); const onSuccess = vi.fn();
    monter({ etablissementId: ETAB_MISSION, onError, onSuccess });
    await waitFor(() => expect(refuser()).toHaveLength(1));
    fireEvent.click(refuser()[0]);
    await waitFor(() => expect(onError).toHaveBeenCalledWith('Non autorisé'));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(decisions()).toHaveLength(1);
    expect(screen.getByText('En attente (1)')).toBeInTheDocument();
    await waitFor(() => expect(refuser()[0]).toBeEnabled());
  });

  it('l’ouverture ne vaut que pour l’échec : relecture aboutie sans la permission, les commandes sont retirées', async () => {
    servir(etablissement => (etablissement === ETAB_MISSION ? 'echec' : { role: 'LECTURE_SEULE', candidatures: false }));
    const props = { missionId: 'mission-1', missionCreneaux: creneaux, missionNbCreneaux: 1, onAccepted: vi.fn(), onError: vi.fn(), onSuccess: vi.fn() };
    const { rerender } = render(<ListeCandidatures {...props} etablissementId={ETAB_MISSION} />);
    await waitFor(() => expect(accepter()).toHaveLength(1));
    expect(refuser()).toHaveLength(1);
    rerender(<ListeCandidatures {...props} etablissementId="etab-autre" />);
    await waitFor(() => expect(lecturesPermissions()).toContainEqual({ p_etablissement_id: 'etab-autre' }));
    await waitFor(() => expect(accepter()).toHaveLength(0));
    expect(refuser()).toHaveLength(0);
    expect(screen.getByText(/Marie Lefèvre/)).toBeInTheDocument();
  });

  it('pendant la relecture qui suit un échec : aucune commande', async () => {
    servir(etablissement => (etablissement === ETAB_MISSION ? 'echec' : 'en-cours'));
    const props = { missionId: 'mission-1', missionCreneaux: creneaux, missionNbCreneaux: 1, onAccepted: vi.fn(), onError: vi.fn(), onSuccess: vi.fn() };
    const { rerender } = render(<ListeCandidatures {...props} etablissementId={ETAB_MISSION} />);
    await waitFor(() => expect(accepter()).toHaveLength(1));
    rerender(<ListeCandidatures {...props} etablissementId="etab-autre" />);
    await waitFor(() => expect(lecturesPermissions()).toContainEqual({ p_etablissement_id: 'etab-autre' }));
    expect(accepter()).toHaveLength(0);
    expect(refuser()).toHaveLength(0);
  });

  it('plusieurs candidatures en attente : une paire de commandes par ligne', async () => {
    lignes = [candidature('cand-1', 'sg-1'), candidature('cand-2', 'sg-2'), candidature('cand-3', 'sg-3', 'REFUSEE')];
    servir(() => 'echec');
    monter({ etablissementId: ETAB_MISSION });
    await listeLisible();
    await waitFor(() => expect(accepter()).toHaveLength(2));
    expect(refuser()).toHaveLength(2);
    expect(lecturesPermissions()).toEqual([{ p_etablissement_id: ETAB_MISSION }, { p_etablissement_id: ETAB_MISSION }]);
  });
});

describe('Liste des candidatures — établissement de la mission obligatoire', () => {
  it('un montage sans `etablissementId` ne compile pas (contrôlé par `tsc -b`)', () => {
    // @ts-expect-error `etablissementId` est obligatoire : sans lui, la permission serait lue pour l'établissement courant du compte.
    const sansEtablissement = <ListeCandidatures missionId="mission-1" onAccepted={vi.fn()} onError={vi.fn()} onSuccess={vi.fn()} />;
    expect(sansEtablissement.props).not.toHaveProperty('etablissementId');
  });
});

// Compte membre de plusieurs établissements : les commandes suivent la permission de l'établissement de la mission
// (celui que le serveur contrôle), pas celle de l'établissement courant du compte.
describe('Liste des candidatures — permission lue pour l’établissement de la mission', () => {
  it('permission sur l’établissement courant seulement : aucune commande pour la mission d’un autre établissement', async () => {
    servir(parEtablissement({ [ETAB_COURANT]: true, [ETAB_MISSION]: false }));
    monter({ etablissementId: ETAB_MISSION });
    await listeLisible();
    await waitFor(() => expect(lecturesPermissions()).toEqual([{ p_etablissement_id: ETAB_MISSION }]));
    await waitFor(() => expect(accepter()).toHaveLength(0));
    expect(refuser()).toHaveLength(0);
  });

  it('permission sur l’établissement de la mission seulement : les deux commandes', async () => {
    servir(parEtablissement({ [ETAB_COURANT]: false, [ETAB_MISSION]: true }));
    monter({ etablissementId: ETAB_MISSION });
    await listeLisible();
    await waitFor(() => expect(accepter()).toHaveLength(1));
    expect(refuser()).toHaveLength(1);
    expect(lecturesPermissions()).toEqual([{ p_etablissement_id: ETAB_MISSION }]);
  });

  it('même règle avec les lectures bornées à la mission (adhésion secondaire)', async () => {
    servir(parEtablissement({ [ETAB_COURANT]: true, [ETAB_MISSION]: false }));
    const lire = vi.fn(async () => [{ ...candidature('cand-B', 'sg-1'), soignant: { ...SOIGNANTS['sg-1'], nom: 'L.' } }]);
    const { unmount } = monter({ etablissementId: ETAB_MISSION, chargerCandidaturesHabilitees: lire, chargerPlanningHabilite: async () => creneaux, afficherDetailScore: false });
    await listeLisible('Marie L\\.');
    await waitFor(() => expect(lecturesPermissions()).toEqual([{ p_etablissement_id: ETAB_MISSION }]));
    await waitFor(() => expect(accepter()).toHaveLength(0));
    expect(refuser()).toHaveLength(0);
    unmount();

    mocks.rpc.mockClear();
    servir(parEtablissement({ [ETAB_COURANT]: false, [ETAB_MISSION]: true }));
    monter({ etablissementId: ETAB_MISSION, chargerCandidaturesHabilitees: lire, chargerPlanningHabilite: async () => creneaux, afficherDetailScore: false });
    await waitFor(() => expect(accepter()).toHaveLength(1));
    expect(refuser()).toHaveLength(1);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('établissement de la mission modifié : la permission est relue pour le nouvel établissement', async () => {
    servir(parEtablissement({ [ETAB_MISSION]: true, 'etab-autre': false }));
    const props = { missionId: 'mission-1', missionCreneaux: creneaux, missionNbCreneaux: 1, onAccepted: vi.fn(), onError: vi.fn(), onSuccess: vi.fn() };
    const { rerender } = render(<ListeCandidatures {...props} etablissementId={ETAB_MISSION} />);
    await waitFor(() => expect(accepter()).toHaveLength(1));
    rerender(<ListeCandidatures {...props} etablissementId="etab-autre" />);
    await waitFor(() => expect(lecturesPermissions()).toContainEqual({ p_etablissement_id: 'etab-autre' }));
    await waitFor(() => expect(accepter()).toHaveLength(0));
    expect(refuser()).toHaveLength(0);
    expect(screen.getByText(/Marie Lefèvre/)).toBeInTheDocument();
  });

  // Le type exige une chaîne (bloc « établissement de la mission obligatoire »). Une valeur vide reçue malgré lui, d'un
  // appelant non typé, suit la règle de la garde : lecture pour l'établissement courant du compte.
  for (const absent of [undefined, null, '']) {
    it(`valeur vide à l’exécution (${JSON.stringify(absent) ?? 'undefined'}) : permission de l’établissement courant`, async () => {
      servir(parEtablissement({ [ETAB_COURANT]: true }));
      monter({ etablissementId: absent });
      await waitFor(() => expect(accepter()).toHaveLength(1));
      expect(refuser()).toHaveLength(1);
      expect(lecturesPermissions()).toEqual([{ p_etablissement_id: null }]);
    });
  }
});

describe('Liste des candidatures — plusieurs candidatures', () => {
  beforeEach(() => {
    lignes = [candidature('cand-1', 'sg-1'), candidature('cand-2', 'sg-2'), candidature('cand-3', 'sg-3', 'REFUSEE')];
  });

  it('sans la permission : aucune commande sur aucune ligne, candidatures en attente et traitées lisibles', async () => {
    servir(parEtablissement({ [ETAB_MISSION]: false }));
    monter({ etablissementId: ETAB_MISSION });
    await listeLisible();
    expect(screen.getByText('En attente (2)')).toBeInTheDocument();
    expect(screen.getByText(/Noé Garnier/)).toBeInTheDocument();
    expect(screen.getByText('Traitées (1)')).toBeInTheDocument();
    expect(screen.getByText(/Inès Roche/)).toBeInTheDocument();
    expect(screen.getByText('❌ Refusée')).toBeInTheDocument();
    await waitFor(() => expect(lecturesPermissions()).toHaveLength(2));
    await waitFor(() => expect(accepter()).toHaveLength(0));
    expect(refuser()).toHaveLength(0);
    expect(decisions()).toEqual([]);
  });

  it('avec la permission : une paire de commandes par candidature en attente, et la décision part au serveur', async () => {
    servir(parEtablissement({ [ETAB_MISSION]: true }));
    monter({ etablissementId: ETAB_MISSION });
    await listeLisible();
    await waitFor(() => expect(accepter()).toHaveLength(2));
    expect(refuser()).toHaveLength(2);
    expect(new Set(lecturesPermissions().map(lecture => lecture.p_etablissement_id))).toEqual(new Set([ETAB_MISSION]));

    fireEvent.click(refuser()[1]);
    await waitFor(() => expect(decisions()).toEqual([['fn_traiter_candidature_planning_v1', {
      p_candidature_id: 'cand-2', p_decision: 'REFUSEE', p_creneaux_confirmes: null, p_motif: 'Refusé par l\'établissement',
    }]]));
  });
});
