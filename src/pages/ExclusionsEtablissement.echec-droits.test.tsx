import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExclusionsContent } from './ExclusionsEtablissement';
import { ANNONCE_DROITS_ECHEC, ANNONCE_DROITS_VERIFIES } from '@/hooks/useReessaiDroitsEtab';

// Retrait d'une exclusion côté établissement (Paramètres → Opérations → ExclusionsContent) avec le VRAI hook
// useEtabPermissions : lecture des droits réussie, refusée, en cours, en échec puis relue.
const mocks = vi.hoisted(() => ({
  // Objets stables : le composant relit la liste quand le compte ou l'établissement change.
  scope: { user: { id: 'membre-id' }, etablissementId: 'etab-id', resolved: true },
  auth: { user: { id: 'membre-id' } },
  rpc: vi.fn(),
  permissions: vi.fn(),
  exclusions: [] as unknown[],
}));

vi.mock('@/hooks/useEtablissementScope', () => ({ useEtablissementScope: () => mocks.scope }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/contexts/NotificationContext', () => ({ useNotification: () => ({ afficherNotification: vi.fn() }) }));
vi.mock('@/components/LayoutApp', () => ({ LayoutApp: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/integrations/supabase/client', () => {
  const builder: any = {
    select: () => builder,
    eq: () => builder,
    order: () => Promise.resolve({ data: mocks.exclusions, error: null }),
  };
  return { supabase: { from: () => builder, rpc: mocks.rpc } };
});

const EXCLUSION = { id: 'x1', exclu_id: 'soignant-id', exclu_par: 'etab-id', motif: 'Motif', type_exclu_par: 'ETABLISSEMENT', cree_le: '2026-12-01T09:00:00.000Z' };
const NOM_BOUTON = 'Retirer l’exclusion de Camille Recette';
const MESSAGE_ECHEC = 'Vos droits d’accès n’ont pas pu être vérifiés : le retrait d’une exclusion est indisponible pour le moment.';
const ECHEC = { data: null, error: { message: 'réseau' } };
const lu = (role: string | null, candidatures: boolean) => ({
  data: { success: true, role, etablissement_id: role ? 'etab-id' : null, permissions: role ? { candidatures, lecture: true } : {} },
  error: null,
});

const bouton = () => screen.queryByRole('button', { name: NOM_BOUTON });
const message = () => screen.queryByText(MESSAGE_ECHEC);
const reessayer = () => screen.queryByRole('button', { name: 'Réessayer' });

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.permissions.mockReset();
  mocks.exclusions = [EXCLUSION];
  mocks.rpc.mockImplementation((nom: string) => (
    nom === 'fn_mes_soignants_etablissement'
      ? Promise.resolve({ data: [{ id: 'soignant-id', prenom: 'Camille', nom: 'Recette' }], error: null })
      : nom === 'fn_mes_permissions_etab'
        ? mocks.permissions()
        : Promise.resolve({ data: { success: true }, error: null })
  ));
});

async function afficher() {
  render(<ExclusionsContent />);
  await screen.findByText('Camille Recette');
}

describe('ExclusionsContent — lecture des droits (vrai hook useEtabPermissions)', () => {
  it('succès (permission candidatures) : bouton de retrait, aucun message', async () => {
    mocks.permissions.mockResolvedValue(lu('RH', true));
    await afficher();
    await waitFor(() => expect(bouton()).not.toBeNull());
    expect(message()).toBeNull();
    expect(mocks.rpc).toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: null });
  });

  it('refus (sans permission candidatures) : ni bouton ni message', async () => {
    mocks.permissions.mockResolvedValue(lu('LECTURE_SEULE', false));
    await afficher();
    await waitFor(() => expect(mocks.permissions).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(bouton()).toBeNull();
    expect(message()).toBeNull();
  });

  it('compte sans rôle d’établissement (réponse lue, rôle nul) : ni bouton ni message', async () => {
    mocks.permissions.mockResolvedValue(lu(null, false));
    await afficher();
    await waitFor(() => expect(mocks.permissions).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(bouton()).toBeNull();
    expect(message()).toBeNull();
  });

  it('compte inactif (success: false, sans error_code) : ni bouton ni message', async () => {
    mocks.permissions.mockResolvedValue({ data: { success: false, role: null, permissions: {} }, error: null });
    await afficher();
    await waitFor(() => expect(mocks.permissions).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(bouton()).toBeNull();
    expect(message()).toBeNull();
  });

  it('chargement (lecture en cours) : la liste est là, ni bouton ni message', async () => {
    mocks.permissions.mockReturnValue(new Promise(() => {}));
    await afficher();
    expect(bouton()).toBeNull();
    expect(message()).toBeNull();
    expect(reessayer()).toBeNull();
  });

  it('échec puis « Réessayer » réussi : message, puis bouton de retrait et plus de message', async () => {
    mocks.permissions.mockResolvedValueOnce(ECHEC).mockResolvedValueOnce(lu('PROPRIETAIRE', true));
    await afficher();
    expect(await screen.findByText(MESSAGE_ECHEC)).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(bouton()).toBeNull();
    expect(screen.getByText('Motif')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(bouton()).not.toBeNull());
    expect(message()).toBeNull();
    expect(mocks.permissions).toHaveBeenCalledTimes(2);
  });

  it('« Réessayer » : bloc gardé et bouton occupé pendant la relecture, puis focus au bouton de retrait et annonce', async () => {
    let liberer!: (v: unknown) => void;
    mocks.permissions.mockResolvedValueOnce(ECHEC).mockReturnValueOnce(new Promise((r) => { liberer = r; }));
    await afficher();
    const r = await screen.findByRole('button', { name: 'Réessayer' });
    r.focus();
    fireEvent.click(r);
    await waitFor(() => expect(mocks.permissions).toHaveBeenCalledTimes(2));
    expect(message()).not.toBeNull();
    expect(r.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(r);
    await act(async () => { liberer(lu('RH', true)); });
    await waitFor(() => expect(document.activeElement).toBe(bouton()));
    expect(screen.getByRole('status').textContent).toBe(ANNONCE_DROITS_VERIFIES);
    expect(message()).toBeNull();
  });

  it('« Réessayer » de nouveau en échec : message gardé, focus sur « Réessayer », échec annoncé', async () => {
    mocks.permissions.mockResolvedValue(ECHEC);
    await afficher();
    const r = await screen.findByRole('button', { name: 'Réessayer' });
    r.focus();
    fireEvent.click(r);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(ANNONCE_DROITS_ECHEC));
    expect(message()).not.toBeNull();
    expect(document.activeElement).toBe(r);
    expect(bouton()).toBeNull();
  });

  it('échec sans aucune exclusion : rien à retirer, pas de message', async () => {
    mocks.exclusions = [];
    mocks.permissions.mockResolvedValue(ECHEC);
    render(<ExclusionsContent />);
    await screen.findByText('Aucune exclusion');
    await waitFor(() => expect(mocks.permissions).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(message()).toBeNull();
  });
});
