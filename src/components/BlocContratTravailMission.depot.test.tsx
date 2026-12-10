import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlocContratTravailMission } from './BlocContratTravailMission';

// Dépôt du contrat de travail par l'établissement : la notification du soignant est écrite par le serveur
// (déclencheur trg_notifier_depot_contrat_travail, migration 20261210110000). Le client n'accède à aucune
// autre table que contrats_travail_missions, et dit l'échec de l'email au lieu de l'avaler.
const mocks = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), invoke: vi.fn(), upload: vi.fn(),
  success: vi.fn(), error: vi.fn(), warning: vi.fn(),
  tables: [] as string[],
  contrat: null as Record<string, unknown> | null,
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  from: mocks.from, rpc: mocks.rpc, functions: { invoke: mocks.invoke },
  storage: { from: () => ({ upload: mocks.upload }) },
} }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'etablissement-synthetique' } }) }));
vi.mock('@/lib/documentUpload', () => ({
  verifierFichierDocument: vi.fn(async () => ({ ok: true, mime: 'application/pdf' })),
}));
vi.mock('@/lib/uuid', () => ({ creerUuidV4: () => 'uuid-synthetique' }));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error, warning: mocks.warning } }));

const MISSION = 'mission-synthetique';
const SOIGNANT = 'soignant-synthetique';
const contratDepose = {
  id: 'contrat-synthetique', pdf_s3_key: 'etablissement-synthetique/contrats-travail/mission-synthetique/ancien.pdf',
  nom_fichier: 'ancien.pdf', taille_octets: 2048, uploaded_at: '2026-12-01T10:00:00Z', uploaded_by: 'etablissement-synthetique',
};

function ouvrir() {
  return render(<BlocContratTravailMission missionId={MISSION} typeContratApplique="SALARIE" soignantAssigneId={SOIGNANT}
    etablissementId="etablissement-synthetique" debutLe="2026-12-20T08:00:00Z" role="ETABLISSEMENT" />);
}
async function choisirPuis(bouton: string, vue: ReturnType<typeof render>) {
  const champ = vue.container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(champ, { target: { files: [new File(['%PDF-1.4'], 'contrat.pdf', { type: 'application/pdf' })] } });
  await screen.findByText(/^contrat\.pdf \(/).catch(() => undefined);
  const action = screen.getAllByRole('button', { name: bouton }).at(-1)!;
  await waitFor(() => expect(action).toBeEnabled());
  fireEvent.click(action);
}
const emails = () => mocks.invoke.mock.calls.filter(([nom]) => nom === 'send-email');

beforeEach(() => {
  vi.clearAllMocks(); mocks.tables = []; mocks.contrat = null;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mocks.upload.mockResolvedValue({ error: null });
  mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null });
  mocks.invoke.mockResolvedValue({ data: { success: true }, error: null });
  mocks.from.mockImplementation((table: string) => {
    mocks.tables.push(table);
    if (table !== 'contrats_travail_missions') throw new Error(`Table inattendue : ${table}`);
    const q: any = {};
    q.select = () => q; q.eq = () => q;
    q.maybeSingle = async () => ({ data: mocks.contrat, error: null });
    return q;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('BlocContratTravailMission — dépôt et notification du soignant', () => {
  it('premier dépôt : la RPC, l’email, aucune écriture dans notifications', async () => {
    const vue = ouvrir();
    await screen.findByText('Contrat de travail à déposer');
    mocks.rpc.mockImplementation(async () => { mocks.contrat = { ...contratDepose }; return { data: { ok: true }, error: null }; });
    await choisirPuis('Déposer', vue);
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Contrat de travail déposé. Le soignant a été notifié.'));
    expect(mocks.rpc.mock.calls).toEqual([['fn_uploader_contrat_travail_mission', {
      p_mission_id: MISSION, p_pdf_s3_key: expect.stringMatching(/^etablissement-synthetique\/contrats-travail\/mission-synthetique\/\d+-uuid-synthetique-contrat\.pdf$/),
      p_nom_fichier: 'contrat.pdf', p_taille_octets: 8,
    }]]);
    expect(emails()).toEqual([['send-email', { body: {
      type: 'CONTRAT_TRAVAIL_DEPOSE', destinataire_id: SOIGNANT,
      data: { mission_id: MISSION, lien: `https://jolene.app/soignant/missions/${MISSION}` },
    } }]]);
    expect(new Set(mocks.tables)).toEqual(new Set(['contrats_travail_missions']));
    expect(mocks.warning).not.toHaveBeenCalled(); expect(mocks.error).not.toHaveBeenCalled();
    expect(await screen.findByText('Contrat de travail déposé')).toBeVisible();
  });

  it.each([
    ['refus de l’edge', { data: { success: false, error: 'refus' }, error: null }],
    ['erreur de transport', { data: null, error: new Error('réseau') }],
  ])('email en échec (%s) : le dépôt reste acquis, l’échec de l’email est dit', async (_cas, reponse) => {
    mocks.invoke.mockImplementation(async (nom: string) => (nom === 'send-email' ? reponse : { data: {}, error: null }));
    const vue = ouvrir();
    await screen.findByText('Contrat de travail à déposer');
    await choisirPuis('Déposer', vue);
    await waitFor(() => expect(mocks.warning).toHaveBeenCalledWith(
      'Contrat de travail déposé. Le soignant a été notifié dans l’application, mais l’email n’a pas pu être envoyé.'));
    expect(mocks.success).not.toHaveBeenCalled(); expect(mocks.error).not.toHaveBeenCalled();
    expect(new Set(mocks.tables)).toEqual(new Set(['contrats_travail_missions']));
  });

  it('email neutralisé (compte de test) : succès sans alerte', async () => {
    mocks.invoke.mockImplementation(async (nom: string) =>
      (nom === 'send-email' ? { data: { success: true, test_skipped: true }, error: null } : { data: {}, error: null }));
    const vue = ouvrir();
    await screen.findByText('Contrat de travail à déposer');
    await choisirPuis('Déposer', vue);
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Contrat de travail déposé. Le soignant a été notifié.'));
    expect(mocks.warning).not.toHaveBeenCalled();
  });

  it('dépôt refusé par le serveur : erreur affichée, ni email ni annonce de notification', async () => {
    mocks.rpc.mockResolvedValue({ data: { error: 'Accès refusé' }, error: null });
    const vue = ouvrir();
    await screen.findByText('Contrat de travail à déposer');
    await choisirPuis('Déposer', vue);
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('Accès refusé'));
    expect(emails()).toEqual([]);
    expect(mocks.success).not.toHaveBeenCalled(); expect(mocks.warning).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith('verify-contrat-travail', {
      body: { mission_id: MISSION, action: 'cleanup_orphan', pdf_s3_key: expect.stringContaining('/contrats-travail/') },
    });
  });

  it('remplacement : ni email ni nouvelle notification annoncée', async () => {
    mocks.contrat = { ...contratDepose };
    const vue = ouvrir();
    fireEvent.click(await screen.findByRole('button', { name: 'Remplacer' }));
    await choisirPuis('Remplacer', vue);
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Contrat de travail remplacé'));
    expect(emails()).toEqual([]);
    expect(new Set(mocks.tables)).toEqual(new Set(['contrats_travail_missions']));
  });
});
