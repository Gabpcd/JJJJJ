import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ModaleAnnulationMissionEtab } from './ModaleAnnulationMissionEtab';

// Aperçu des conséquences quand une mission porte plusieurs contrats
// (contrat rompu ou annulé d'un ancien titulaire, puis contrat du titulaire
// actuel ; même soignant rompu puis réattribué). Le serveur
// (fn_annuler_mission_etab) retient le contrat le plus récent de la mission :
// ORDER BY cree_le DESC LIMIT 1. La fausse base ci-dessous applique les filtres,
// l'ordre et la limite comme PostgREST, et `.maybeSingle()` sur plusieurs lignes
// renvoie l'erreur PGRST116, comme en production.

type Ligne = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  afficherNotification: vi.fn(),
  fermer: vi.fn(),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock('@/contexts/NotificationContext', () => ({
  useNotification: () => ({ afficherNotification: mocks.afficherNotification }),
}));
vi.mock('@/components/ui/DialogResponsive', () => ({
  DialogResponsive: ({ open, children }: React.PropsWithChildren<{ open: boolean }>) => open ? <div>{children}</div> : null,
  DialogResponsiveContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DialogResponsiveHeader: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DialogResponsiveTitle: ({ children }: React.PropsWithChildren) => <h2>{children}</h2>,
  DialogResponsiveDescription: ({ children }: React.PropsWithChildren) => <p>{children}</p>,
  DialogResponsiveBody: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DialogResponsiveFooter: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

function fausseTable(lignes: Ligne[], erreur: { message: string; code?: string } | null = null) {
  let resultat = [...lignes];
  const reponse = () => (erreur ? { data: null, error: erreur } : { data: resultat, error: null });
  const builder: any = {
    select: () => builder,
    eq: (col: string, val: unknown) => { resultat = resultat.filter((l) => l[col] === val); return builder; },
    order: (col: string, { ascending = true }: { ascending?: boolean } = {}) => {
      resultat = [...resultat].sort((a, b) => {
        const ordre = String(a[col]).localeCompare(String(b[col]));
        return ascending ? ordre : -ordre;
      });
      return builder;
    },
    limit: (n: number) => { resultat = resultat.slice(0, n); return builder; },
    maybeSingle: () => Promise.resolve(
      erreur ? { data: null, error: erreur }
        : resultat.length > 1
          ? { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } }
          : { data: resultat[0] ?? null, error: null },
    ),
    then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(reponse()).then(ok, ko),
  };
  return builder;
}

const mission = {
  id: 'mission-1',
  intitule: 'Mission IDE de nuit',
  statut: 'ASSIGNEE',
  debut_le: '2099-08-20T20:00:00Z',
  fin_le: '2099-08-21T08:00:00Z',
  duree_heures: 12,
  taux_horaire_base: 30,
  total_brut: 360,
  type_contrat_applique: 'SALARIE',
};

const ancienRompu = {
  id: 'contrat-ancien', mission_id: 'mission-1', soignant_id: 'soignant-a',
  statut: 'RUPTURE_SOIGNANT', type_contrat: 'REMPLACEMENT_LIBERAL', cree_le: '2099-08-01T10:00:00Z',
};
const ancienAnnule = { ...ancienRompu, statut: 'ANNULE' };
const actuelSigne = {
  id: 'contrat-actuel', mission_id: 'mission-1', soignant_id: 'soignant-b',
  statut: 'SIGNE_COMPLET', type_contrat: 'CDD', cree_le: '2099-08-05T10:00:00Z',
};

let tables: Record<string, () => any>;

function rendre() {
  return render(<ModaleAnnulationMissionEtab ouvert onFermer={mocks.fermer} mission={mission} />);
}

describe('ModaleAnnulationMissionEtab — contrat retenu pour l’aperçu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tables = {
      presences: () => fausseTable([]),
      contrats_mission: () => fausseTable([actuelSigne]),
    };
    mocks.from.mockImplementation((table: string) => tables[table]());
    mocks.rpc.mockImplementation((name: string, args: { p_type_contrat: string }) => {
      if (name === 'fn_calculer_indemnite_annulation_etab') {
        return Promise.resolve({
          data: { montant: 396, motif: 'cdd', base_calcul: '12 h × 30 € × 1,10', type_contrat: args.p_type_contrat },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: { message: `RPC inattendue : ${name}` } });
    });
  });

  it('un seul contrat signé des deux côtés : l’indemnité est calculée', async () => {
    rendre();
    expect(await screen.findByText(/Indemnité à verser au soignant/)).toHaveTextContent('396,00');
    expect(screen.getByText('Contrat signé avant pointage')).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenCalledWith('fn_calculer_indemnite_annulation_etab', expect.objectContaining({ p_type_contrat: 'CDD' }));
  });

  it.each([
    ['rompu', ancienRompu],
    ['annulé', ancienAnnule],
  ])('ancien contrat %s + contrat actuel signé : l’indemnité du contrat actuel est calculée', async (_libelle, ancien) => {
    tables.contrats_mission = () => fausseTable([ancien, actuelSigne]);
    rendre();
    expect(await screen.findByText(/Indemnité à verser au soignant/)).toHaveTextContent('396,00');
    expect(screen.queryByText(/Pas d'indemnité due/)).not.toBeInTheDocument();
    expect(screen.queryByText('Mission acceptée, contrat non encore signé')).not.toBeInTheDocument();
    // Type du contrat actuel (CDD), pas celui de l'ancien titulaire (libéral).
    expect(mocks.rpc).toHaveBeenCalledWith('fn_calculer_indemnite_annulation_etab', expect.objectContaining({ p_type_contrat: 'CDD' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('même soignant : contrat rompu puis nouveau contrat signé, le plus récent compte', async () => {
    tables.contrats_mission = () => fausseTable([
      { ...actuelSigne, id: 'contrat-nouveau' },
      { ...ancienRompu, soignant_id: 'soignant-b', type_contrat: 'CDD' },
    ]);
    rendre();
    expect(await screen.findByText(/Indemnité à verser au soignant/)).toHaveTextContent('396,00');
  });

  it('le contrat le plus récent n’est pas signé : même palier que le serveur, sans indemnité', async () => {
    // Le serveur ne regarde que le contrat le plus récent ; un ancien contrat
    // resté SIGNE_COMPLET ne déclenche pas l'indemnité.
    tables.contrats_mission = () => fausseTable([
      { ...actuelSigne, id: 'contrat-ancien-signe', soignant_id: 'soignant-a', cree_le: '2099-08-01T10:00:00Z' },
      { ...actuelSigne, statut: 'EN_ATTENTE_SIGNATURES', cree_le: '2099-08-05T10:00:00Z' },
    ]);
    rendre();
    expect(await screen.findByText('Mission acceptée, contrat non encore signé')).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalledWith('fn_calculer_indemnite_annulation_etab', expect.anything());
  });

  it.each([
    ['contrats_mission', 'la lecture du contrat'],
    ['presences', 'la lecture du pointage'],
  ])('erreur sur %s (%s) : aucune affirmation « aucune indemnité », confirmation bloquée', async (table) => {
    tables[table] = () => fausseTable([], { message: 'Failed to fetch' });
    rendre();
    expect(await screen.findByRole('alert')).toHaveTextContent('Erreur de connexion. Vérifiez votre accès internet.');
    expect(screen.queryByText(/Pas d'indemnité due/)).not.toBeInTheDocument();
    expect(screen.queryByText('Mission acceptée, contrat non encore signé')).not.toBeInTheDocument();
    expect(screen.queryByText(/J'ai compris les conséquences financières/)).not.toBeInTheDocument();
    expect(screen.queryByText('Calcul des conséquences…')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirmer l’annulation' })).toBeDisabled();
  });

  it('erreur du pré-calcul serveur : aucun montant nul affiché comme indemnité', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'Une erreur serveur' } });
    rendre();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(/Indemnité à verser au soignant/)).not.toBeInTheDocument();
    expect(screen.queryByText('Contrat signé avant pointage')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmer l’annulation' })).toBeDisabled());
  });

  it('aperçu en échec : la demande de revue pour force majeure reste possible, l’annulation reste bloquée', async () => {
    // La revue n'annule rien et n'applique aucune conséquence : elle ne dépend pas de l'aperçu.
    tables.contrats_mission = () => fausseTable([], { message: 'Failed to fetch' });
    rendre();
    expect(await screen.findByRole('alert')).toHaveTextContent('Erreur de connexion. Vérifiez votre accès internet.');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Inondation du service, fermeture décidée.' } });

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'CAS_FORCE_MAJEURE' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Demander la revue' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Demander la revue' })).toBeEnabled();

    // Retour à un motif d'annulation : l'aperçu manque toujours, la confirmation reste bloquée.
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'AUTRE' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Erreur de connexion. Vérifiez votre accès internet.');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirmer l’annulation' })).toBeDisabled();
  });

  it('la case cochée pour la revue ne vaut pas acceptation des conséquences d’une annulation', async () => {
    rendre();
    expect(await screen.findByText('Contrat signé avant pointage')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Inondation du service, fermeture décidée.' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'CAS_FORCE_MAJEURE' } });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Demander la revue' })).toBeEnabled();

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'AUTRE' } });
    expect(screen.getByText(/J'ai compris les conséquences financières/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Confirmer l’annulation' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Confirmer l’annulation' })).toBeEnabled();
  });
});
