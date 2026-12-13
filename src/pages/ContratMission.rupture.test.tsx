import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContratMission from './ContratMission';

// Contrat rompu (RUPTURE_SOIGNANT, RUPTURE_ETAB, migration 20261212121000) : un contrat clos, côté soignant et côté
// établissement. Ni zone « Votre signature », ni compte à rebours, ni « L'autre partie a déjà signé », ni demande de
// rendu du document, ni « En attente de signatures » dans l'en-tête. Réponses simulées : aucune base réelle.
const mocks = vi.hoisted(() => ({
  demandes: new Map<string, (v: any) => void>(),
  role: 'SOIGNANT' as string,
  userId: 'soignant-recette',
  notifications: [] as { type: string; message: string }[],
  invocations: [] as string[],
  rpcSignature: null as null | { data: any; error: any },
}));
vi.mock('react-router-dom', async importOriginal => ({ ...(await importOriginal<any>()), useParams: () => ({ id: 'contrat-rompu' }), useNavigate: () => vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: mocks.userId } }) }));
vi.mock('@/hooks/useRole', () => ({ useRole: () => ({ role: mocks.role }) }));
vi.mock('@/contexts/NotificationContext', () => ({ useNotification: () => ({ afficherNotification: (n: any) => mocks.notifications.push(n) }) }));
vi.mock('@/components/LayoutApp', () => ({ LayoutApp: ({ children }: any) => <main>{children}</main> }));
vi.mock('@/components/ChargementPage', () => ({ ChargementPage: () => <p>Chargement de recette</p> }));
vi.mock('@/components/Countdown72hSignature', () => ({ Countdown72hSignature: () => <p>Compte à rebours de signature</p> }));
vi.mock('@/components/CertificatSignature', () => ({ CertificatSignature: () => null }));
vi.mock('@/components/SignerContratOtp', () => ({ SignerContratOtp: ({ contratId }: any) => <p>Signature SMS {contratId}</p> }));
vi.mock('@/components/SignatureCanvas', () => ({ default: ({ onSave }: any) => <button type="button" onClick={() => onSave('data:image/png;base64,recette')}>Tracer la signature de recette</button> }));
vi.mock('@/components/ModalConfirmation', () => ({ ModalConfirmation: ({ ouvert, onConfirmer }: any) => ouvert ? <button type="button" onClick={onConfirmer}>Confirmer la signature de recette</button> : null }));
vi.mock('@/components/ui/radio-group', () => ({
  RadioGroup: ({ children, onValueChange }: any) => <div><button type="button" onClick={() => onValueChange('CANVAS')}>Choisir la signature manuscrite</button>{children}</div>,
  RadioGroupItem: () => null,
}));
vi.mock('@/integrations/supabase/client', () => ({ SUPABASE_URL: 'http://127.0.0.1', supabase: {
  rpc: vi.fn(async (nom: string) => nom.startsWith('fn_signer_contrat_') && mocks.rpcSignature
    ? mocks.rpcSignature : { data: { nom: 'Établissement de recette' }, error: null }),
  functions: { invoke: vi.fn(async (nom: string) => { mocks.invocations.push(nom); return { data: { success: false }, error: null }; }) },
  from: (table: string) => {
    let id = '';
    const query: any = { select: () => query, eq: (key: string, value: string) => { if (key === 'id') id = value; return query; },
      single: () => new Promise(resolve => { mocks.demandes.set(id, resolve); }),
      maybeSingle: async () => ({ data: table === 'soignants' ? { prenom: 'Camille', nom: 'Recette', est_compte_test: false } : table === 'etablissements' ? { id, est_compte_test: false } : {}, error: null }) };
    return query;
  },
} }));

const contrat = (statut: string, extra: Record<string, unknown> = {}) => ({
  id: 'contrat-rompu', mission_id: 'mission-recette', soignant_id: 'soignant-recette', etablissement_id: 'etab-recette',
  numero_contrat: 'contrat-rompu', type_contrat: 'LIBERAL', statut, cree_le: new Date().toISOString(),
  signature_soignant: false, signature_etablissement: false, hash_document: 'a'.repeat(64), storage_path: 'recette.pdf',
  contenu_html_rendu_le: new Date().toISOString(), contenu_html: '<p>Contrat fictif de recette</p>', ...extra,
});

beforeEach(() => {
  mocks.demandes.clear(); mocks.notifications = []; mocks.invocations = []; mocks.rpcSignature = null;
  mocks.role = 'SOIGNANT'; mocks.userId = 'soignant-recette';
});

async function afficher(donnees: ReturnType<typeof contrat>) {
  render(<ContratMission />);
  await act(async () => mocks.demandes.get('contrat-rompu')!({ data: donnees, error: null }));
  await screen.findByRole('heading', { name: 'Contrat contrat-rompu' });
}

const ROLES = [
  { role: 'SOIGNANT', userId: 'soignant-recette', autrePartie: { signature_etablissement: true, statut_signe: 'SIGNE_ETABLISSEMENT' } },
  { role: 'ADMIN_ETABLISSEMENT', userId: 'etab-recette', autrePartie: { signature_soignant: true, statut_signe: 'SIGNE_SOIGNANT' } },
] as const;

describe.each(ROLES)('$role', ({ role, userId, autrePartie }) => {
  beforeEach(() => { mocks.role = role; mocks.userId = userId; });

  it('témoin : un contrat en attente propose la signature et le compte à rebours', async () => {
    await afficher(contrat('EN_ATTENTE_SIGNATURES'));
    expect(screen.getByText(/^Statut :/)).toHaveTextContent('Statut : ⏳ En attente de signatures');
    expect(screen.getByRole('heading', { name: 'Votre signature' })).toBeInTheDocument();
    expect(screen.getByText('Compte à rebours de signature')).toBeInTheDocument();
  });

  it.each(['RUPTURE_SOIGNANT', 'RUPTURE_ETAB'])('un contrat %s s’affiche clos', async statut => {
    const { statut_signe: _ignore, ...signatureAutrePartie } = autrePartie;
    // Une partie a signé avant la rupture, aucun document figé : rien ne doit inviter à signer ni relancer le rendu.
    await afficher(contrat(statut, { ...signatureAutrePartie, storage_path: null, hash_document: null, contenu_html_rendu_le: null }));
    expect(screen.getByText(/^Statut :/)).toHaveTextContent('Statut : ❌ Annulé');
    expect(screen.queryByText(/En attente de signatures/)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Votre signature' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Signature SMS /)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Signer définitivement/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Compte à rebours de signature')).not.toBeInTheDocument();
    expect(screen.queryByText("⏳ L'autre partie a déjà signé")).not.toBeInTheDocument();
    // Pas de bandeau d'annulation de mission : aucun texte validé ne décrit une rupture.
    expect(screen.queryByText(/Ce contrat a été annulé suite à l'annulation de la mission/)).not.toBeInTheDocument();
    expect(mocks.invocations).toEqual([]);
  });

  it('un contrat rompu pendant la lecture : le refus serveur s’affiche tel quel', async () => {
    await afficher(contrat('EN_ATTENTE_SIGNATURES'));
    mocks.rpcSignature = { data: null, error: { code: '23514', message: 'Ce contrat ne peut plus être signé.', details: null, hint: null } };
    fireEvent.click(screen.getByRole('button', { name: 'Choisir la signature manuscrite' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tracer la signature de recette' }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Signer définitivement/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirmer la signature de recette' })); });
    expect(mocks.notifications).toEqual([{ type: 'erreur', message: 'Ce contrat ne peut plus être signé.' }]);
  });
});
