import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ListeCandidatures } from './ListeCandidatures';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(), auth: { user: { id: 'membre-id' } },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: mocks.from, rpc: mocks.rpc },
}));

function builderCandidatures(resultat: { data: unknown; error: unknown }) {
  const builder: Record<string, any> = {};
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn(() => builder);
  builder.order = vi.fn(() => Promise.resolve(resultat));
  return builder;
}

function builderPlanning(resultat: { data: unknown; error: unknown }) {
  const builder: Record<string, any> = {};
  builder.select = vi.fn(() => builder);
  builder.eq = vi.fn(() => builder);
  builder.order = vi.fn(() => Promise.resolve(resultat));
  return builder;
}

const creneaux = [
  {
    id: 'creneau-nuit',
    debut: '2026-07-30T20:00:00+02:00',
    fin: '2026-07-31T06:00:00+02:00',
    est_pause: false,
    type_creneau: 'PREVISIONNEL',
  },
];

describe('ListeCandidatures — confirmation établissement', () => {
  let resultatCandidatures: { data: unknown; error: unknown };
  let resultatsPlanning: Array<{ data: unknown; error: unknown }>;

  beforeEach(() => {
    mocks.from.mockReset();
    mocks.rpc.mockReset();
    resultatCandidatures = {
      data: [{ id: 'cand-1', soignant_id: 'sg-1', message: null, statut: 'EN_ATTENTE', cree_le: '2026-07-01T10:00:00Z' }],
      error: null,
    };
    resultatsPlanning = [
      { data: creneaux, error: null },
      { data: creneaux, error: null },
    ];
    mocks.from.mockImplementation((table: string) => {
      if (table === 'mission_creneaux') {
        return builderPlanning(resultatsPlanning.shift() ?? { data: creneaux, error: null });
      }
      return builderCandidatures(resultatCandidatures);
    });
    mocks.rpc.mockImplementation((nom: string) => {
      if (nom === 'fn_soignant_pour_etablissement') {
        return Promise.resolve({
          data: { id: 'sg-1', prenom: 'Marie', nom: 'Lefèvre', profession: 'IDE', total_missions_terminees: 0 },
          error: null,
        });
      }
      return Promise.resolve(reponseParDefaut(nom));
    });
  });

  it('affiche le planning exact avant de déclencher l’acceptation', async () => {
    render(
      <ListeCandidatures
        missionId="mission-1" etablissementId="etab-id"
        missionIntitule="Garde de nuit"
        missionCreneaux={creneaux}
        missionNbCreneaux={1}
        missionProfession="IDE"
        onAccepted={vi.fn()}
        onError={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Accepter cette candidature' }));

    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_traiter_candidature_planning_v1', expect.anything());
    expect(await screen.findByRole('heading', { name: 'Confirmer l’acceptation' })).toBeInTheDocument();
    expect(screen.getByText('jeudi 30 juillet 2026')).toBeInTheDocument();
    expect(screen.getByText(/20:00 → ven\. 31 juil\. · 06:00/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Confirmer et assigner' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('fn_traiter_candidature_planning_v1', {
      p_candidature_id: 'cand-1',
      p_decision: 'ACCEPTEE',
      p_creneaux_confirmes: [{
        debut: '2026-07-30T20:00:00+02:00',
        fin: '2026-07-31T06:00:00+02:00',
      }],
      p_motif: null,
    }));
  });

  it('relit la même mission lorsque le clic notification demande une actualisation', async () => {
    resultatCandidatures = { data: [], error: null };
    const props = { missionId: 'mission-1', etablissementId: 'etab-id', onAccepted: vi.fn(), onError: vi.fn(), onSuccess: vi.fn() };
    const view = render(<ListeCandidatures {...props} actualisation={0} />);
    await waitFor(() => expect(mocks.from).toHaveBeenCalledWith('candidatures'));
    await screen.findByText('En attente de candidats');
    resultatCandidatures = { data: [{ id: 'nouvelle', soignant_id: 'sg-1', message: 'Candidature après absence', statut: 'EN_ATTENTE', cree_le: '2026-07-01T10:00:00Z' }], error: null };
    view.rerender(<ListeCandidatures {...props} actualisation={1} />);
    expect(await screen.findByText(/Candidature après absence/)).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_traiter_candidature_planning_v1', expect.anything());
  });

  it('affiche une erreur de chargement au lieu d’un faux état vide', async () => {
    resultatCandidatures = { data: null, error: { message: 'Réseau indisponible' } };

    render(
      <ListeCandidatures
        missionId="mission-1" etablissementId="etab-id"
        missionCreneaux={creneaux}
        missionNbCreneaux={1}
        onAccepted={vi.fn()}
        onError={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de charger les candidatures');
    expect(screen.queryByText('En attente de candidats')).not.toBeInTheDocument();
  });

  it('bloque l’acceptation tant que le planning est incomplet', async () => {
    render(
      <ListeCandidatures
        missionId="mission-1" etablissementId="etab-id"
        missionCreneaux={[]}
        missionNbCreneaux={1}
        onAccepted={vi.fn()}
        onError={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Planning détaillé à confirmer avant toute acceptation');
    expect(screen.getByRole('button', { name: 'Accepter cette candidature' })).toBeDisabled();
  });

  it('bloque une liste partielle par rapport au nombre contractuel de créneaux', async () => {
    render(
      <ListeCandidatures
        missionId="mission-1" etablissementId="etab-id"
        missionCreneaux={creneaux}
        missionNbCreneaux={2}
        onAccepted={vi.fn()}
        onError={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('2 créneaux attendus, 1 chargé');
    expect(screen.getByRole('button', { name: 'Accepter cette candidature' })).toBeDisabled();
  });

  it('exige une nouvelle confirmation lorsque le planning change dans la boîte de dialogue', async () => {
    const planningModifie = [{
      ...creneaux[0],
      debut: '2026-07-30T21:00:00+02:00',
      fin: '2026-07-31T07:00:00+02:00',
    }];
    resultatsPlanning = [
      { data: creneaux, error: null },
      { data: planningModifie, error: null },
      { data: planningModifie, error: null },
    ];

    render(
      <ListeCandidatures
        missionId="mission-1" etablissementId="etab-id"
        missionCreneaux={creneaux}
        missionNbCreneaux={1}
        onAccepted={vi.fn()}
        onError={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Accepter cette candidature' }));
    expect(await screen.findByRole('heading', { name: 'Confirmer l’acceptation' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer et assigner' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Le planning a changé depuis l’ouverture');
    expect(screen.getByText(/21:00 → ven\. 31 juil\. · 07:00/)).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_traiter_candidature_planning_v1', expect.anything());

    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmer et assigner' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer et assigner' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith(
      'fn_traiter_candidature_planning_v1',
      expect.objectContaining({
        p_decision: 'ACCEPTEE',
        p_creneaux_confirmes: [{
          debut: '2026-07-30T21:00:00+02:00',
          fin: '2026-07-31T07:00:00+02:00',
        }],
      }),
    ));
  });

  it('utilise aussi le wrapper établissement pour refuser sans planning confirmé', async () => {
    render(
      <ListeCandidatures
        missionId="mission-1" etablissementId="etab-id"
        missionCreneaux={creneaux}
        missionNbCreneaux={1}
        onAccepted={vi.fn()}
        onError={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Refuser cette candidature' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('fn_traiter_candidature_planning_v1', {
      p_candidature_id: 'cand-1',
      p_decision: 'REFUSEE',
      p_creneaux_confirmes: null,
      p_motif: 'Refusé par l\'établissement',
    }));
  });

  it('exige et transmet la confirmation réglementaire pour un étudiant aide-soignant', async () => {
    mocks.rpc.mockImplementation((nom: string) => {
      if (nom === 'fn_soignant_pour_etablissement') {
        return Promise.resolve({
          data: { id: 'sg-1', prenom: 'Lina', nom: 'Martin', profession: 'AS', est_etudiant: true },
          error: null,
        });
      }
      return Promise.resolve(reponseParDefaut(nom));
    });

    render(
      <ListeCandidatures
        missionId="mission-1" etablissementId="etab-id"
        missionCreneaux={creneaux}
        missionNbCreneaux={1}
        missionProfession="AS"
        onAccepted={vi.fn()}
        onError={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Accepter cette candidature' }));
    const confirmer = await screen.findByRole('button', { name: 'Confirmer et assigner' });
    expect(confirmer).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /mission est salariée/i }));
    expect(confirmer).toBeEnabled();
    fireEvent.click(confirmer);

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith(
      'fn_traiter_candidature_planning_v1',
      expect.objectContaining({ p_motif: 'CADRE_ETUDIANT_AS_CONFIRME' }),
    ));
  });

  it('accepte un interne médecin sans lui demander l’attestation aide-soignant, même en vue bornée', async () => {
    const onAccepted = vi.fn();
    // La vue habilitée fournit profession et est_etudiant, sans détails de
    // scolarité : l’attestation AS ne doit pas dépendre de champs absents.
    const chargerCandidatures = vi.fn(async () => [{
      id: 'cand-interne', soignant_id: 'sg-interne', statut: 'EN_ATTENTE',
      soignant: { prenom: 'Camille', nom: 'R.', profession: 'MEDECIN', est_etudiant: true },
    }]);
    render(
      <ListeCandidatures
        missionId="mission-medecin" etablissementId="etab-id"
        missionCreneaux={creneaux}
        missionNbCreneaux={1}
        missionProfession="MEDECIN"
        chargerCandidaturesHabilitees={chargerCandidatures}
        chargerPlanningHabilite={async () => creneaux}
        afficherDetailScore={false}
        onAccepted={onAccepted}
        onError={vi.fn()}
        onSuccess={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Accepter cette candidature' }));
    const confirmer = await screen.findByRole('button', { name: 'Confirmer et assigner' });
    expect(screen.queryByRole('checkbox', { name: /mission est salariée/i })).not.toBeInTheDocument();
    expect(confirmer).toBeEnabled();
    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_traiter_candidature_planning_v1', expect.anything());
    fireEvent.click(confirmer);

    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('fn_traiter_candidature_planning_v1', {
      p_candidature_id: 'cand-interne', p_decision: 'ACCEPTEE', p_motif: null,
      p_creneaux_confirmes: [{ debut: creneaux[0].debut, fin: creneaux[0].fin }],
    }));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledOnce());
  });
});

// Compte qui a la permission candidatures : les commandes « Accepter » et « Refuser » sont rendues (comptes sans cette
// permission, établissement lu : ListeCandidatures.permission.test.tsx). Déclaré en fin de fichier : les lignes des
// cas planning ci-dessus sont citées par PlanningExactEtabTests.swift.
function reponseParDefaut(nom: string) {
  if (nom !== 'fn_mes_permissions_etab') return { data: { success: true }, error: null };
  return { data: { success: true, role: 'RH', etablissement_id: 'etab-id', permissions: { candidatures: true, lecture: true } }, error: null };
}
