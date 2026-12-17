import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SiPermissionEtab } from './SiPermissionEtab';
import { BoutonExclusion } from './BoutonExclusion';
import { CommandeExclusionEtablissement } from './CommandeExclusionEtablissement';
import { ANNONCE_DROITS_ECHEC, ANNONCE_DROITS_VERIFIES } from '@/hooks/useReessaiDroitsEtab';

// Montage du détail de mission (DetailMission.tsx → CommandeExclusionEtablissement) : la commande « Ne plus travailler
// ensemble » côté établissement est enveloppée dans <SiPermissionEtab permission="candidatures" siErreur=…> ; le vrai
// hook useEtabPermissions lit fn_mes_permissions_etab sans identifiant d'établissement (mon_etablissement_id(), comme
// fn_exclure_utilisateur).
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), auth: { user: { id: 'membre-id' } } }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/contexts/NotificationContext', () => ({ useNotification: () => ({ afficherNotification: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc } }));

const reponse = (role: string, candidatures: boolean) => ({
  data: { success: true, role, etablissement_id: 'etab-id', permissions: { candidatures, lecture: true } },
  error: null,
});

function monter() {
  render(<CommandeExclusionEtablissement soignantId="soignant-id" />);
}

const commande = () => screen.queryByRole('button', { name: /Ne plus travailler ensemble/ });
const MESSAGE_ECHEC = 'Vos droits d’accès n’ont pas pu être vérifiés : la commande « Ne plus travailler ensemble » est indisponible pour le moment.';
const message = () => screen.queryByText(MESSAGE_ECHEC);
const reessayer = () => screen.queryByRole('button', { name: 'Réessayer' });

beforeEach(() => { mocks.rpc.mockReset(); mocks.auth = { user: { id: 'membre-id' } }; });

describe('Commande d’exclusion côté établissement — permission candidatures', () => {
  for (const role of ['PROPRIETAIRE', 'ADMIN_GROUPE', 'RH']) {
    it(`${role} (permission candidatures) : la commande est affichée`, async () => {
      mocks.rpc.mockResolvedValue(reponse(role, true));
      monter();
      await waitFor(() => expect(commande()).not.toBeNull());
      expect(mocks.rpc).toHaveBeenCalledWith('fn_mes_permissions_etab', { p_etablissement_id: null });
    });
  }

  for (const role of ['LECTURE_SEULE', 'POINTAGE_ONLY']) {
    it(`${role} (sans permission candidatures) : aucune commande`, async () => {
      mocks.rpc.mockResolvedValue(reponse(role, false));
      monter();
      await waitFor(() => expect(mocks.rpc).toHaveBeenCalled());
      await waitFor(() => expect(commande()).toBeNull());
    });
  }

  it('permission inconnue (lecture en cours) : aucune commande', () => {
    mocks.rpc.mockReturnValue(new Promise(() => {}));
    monter();
    expect(commande()).toBeNull();
  });

  it('permission en relecture : aucune commande, même si la lecture précédente l’accordait', async () => {
    // Le hook garde les permissions précédentes pendant une relecture (changement de compte) : seule la garde de
    // chargement de SiPermissionEtab masque la commande.
    mocks.rpc.mockResolvedValueOnce(reponse('RH', true));
    const arbre = () => <CommandeExclusionEtablissement soignantId="soignant-id" />;
    const { rerender } = render(arbre());
    await waitFor(() => expect(commande()).not.toBeNull());
    mocks.rpc.mockReturnValue(new Promise(() => {}));
    mocks.auth = { user: { id: 'autre-membre-id' } };
    rerender(arbre());
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(commande()).toBeNull();
  });

  it('lecture des permissions en échec : aucune commande, un message et « Réessayer »', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'réseau' } });
    monter();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(message()).not.toBeNull();
    expect(reessayer()).not.toBeNull();
    // Le message décrit le bouton (aria-describedby) : un autre « Réessayer » de la page reste distinguable.
    expect(document.getElementById(reessayer()!.getAttribute('aria-describedby') ?? '')).toBe(message());
    expect(commande()).toBeNull();
  });

  it('échec puis « Réessayer » réussi : le message disparaît, la commande revient', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'réseau' } });
    mocks.rpc.mockResolvedValueOnce(reponse('RH', true));
    monter();
    fireEvent.click(await screen.findByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(commande()).not.toBeNull());
    expect(message()).toBeNull();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenLastCalledWith('fn_mes_permissions_etab', { p_etablissement_id: null });
  });

  it('échec puis « Réessayer » qui lit un refus de permission : ni message ni commande', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'réseau' } });
    mocks.rpc.mockResolvedValueOnce(reponse('LECTURE_SEULE', false));
    monter();
    fireEvent.click(await screen.findByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(message()).toBeNull());
    expect(commande()).toBeNull();
  });

  // Défauts de rôle lus sans erreur (fn_mes_permissions_etab, supabase/schema/public.sql) : aucun message.
  const defauts: Array<[string, unknown]> = [
    ['compte sans rôle d’établissement (success, rôle nul, aucune permission)', { success: true, role: null, etablissement_id: null, permissions: {} }],
    ['compte non connecté ou inactif (success: false, sans error_code)', { success: false, role: null, permissions: {} }],
  ];
  for (const [cas, data] of defauts) {
    it(`${cas} : ni message ni commande`, async () => {
      mocks.rpc.mockResolvedValue({ data, error: null });
      monter();
      await waitFor(() => expect(mocks.rpc).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 0));
      expect(message()).toBeNull();
      expect(reessayer()).toBeNull();
      expect(commande()).toBeNull();
    });
  }
});

/** Réponse retenue : resolve(valeur) la libère. */
function differee<T>() {
  let resolve!: (v: T) => void;
  const promesse = new Promise<T>((r) => { resolve = r; });
  return { promesse, resolve };
}
const ECHEC = { data: null, error: { message: 'réseau' } };
const statut = () => screen.getByRole('status');

describe('Réponses périmées : seule la dernière lecture lancée écrit l’état', () => {
  it('échec tardif du compte précédent après le succès du compte courant : ni message, la commande reste', async () => {
    const lectureA = differee<unknown>();
    mocks.rpc.mockReturnValueOnce(lectureA.promesse).mockResolvedValueOnce(reponse('RH', true));
    const { rerender } = render(<CommandeExclusionEtablissement soignantId="soignant-id" />);
    mocks.auth = { user: { id: 'membre-b' } };
    rerender(<CommandeExclusionEtablissement soignantId="soignant-id" />);
    await waitFor(() => expect(commande()).not.toBeNull());
    await act(async () => { lectureA.resolve(ECHEC); await lectureA.promesse; });
    expect(message()).toBeNull();
    expect(commande()).not.toBeNull();
  });

  it('lectures croisées : « Réessayer » doublé par une relecture du nouveau compte, la réponse du réessai arrive après', async () => {
    const reessai = differee<unknown>();
    const nouveauCompte = differee<unknown>();
    mocks.rpc
      .mockResolvedValueOnce(ECHEC)
      .mockReturnValueOnce(reessai.promesse)
      .mockReturnValueOnce(nouveauCompte.promesse);
    const { rerender } = render(<CommandeExclusionEtablissement soignantId="soignant-id" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Réessayer' }));
    mocks.auth = { user: { id: 'membre-b' } };
    rerender(<CommandeExclusionEtablissement soignantId="soignant-id" />);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(3));
    // La lecture du nouveau compte (la dernière) aboutit d'abord, puis le réessai (périmé) répond en échec.
    await act(async () => { nouveauCompte.resolve(reponse('RH', true)); await nouveauCompte.promesse; });
    await waitFor(() => expect(commande()).not.toBeNull());
    await act(async () => { reessai.resolve(ECHEC); await reessai.promesse; });
    expect(message()).toBeNull();
    expect(commande()).not.toBeNull();
  });

  it('lectures croisées dans l’autre ordre : le succès périmé n’écrase pas l’échec de la dernière lecture', async () => {
    const lectureA = differee<unknown>();
    const lectureB = differee<unknown>();
    mocks.rpc.mockReturnValueOnce(lectureA.promesse).mockReturnValueOnce(lectureB.promesse);
    const { rerender } = render(<CommandeExclusionEtablissement soignantId="soignant-id" />);
    mocks.auth = { user: { id: 'membre-b' } };
    rerender(<CommandeExclusionEtablissement soignantId="soignant-id" />);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    await act(async () => { lectureB.resolve(ECHEC); await lectureB.promesse; });
    expect(await screen.findByText(MESSAGE_ECHEC)).toBeTruthy();
    await act(async () => { lectureA.resolve(reponse('RH', true)); await lectureA.promesse; });
    expect(message()).not.toBeNull();
    expect(commande()).toBeNull();
  });
});

describe('« Réessayer » : bloc gardé pendant la relecture, focus et annonce', () => {
  it('relecture en cours : message et bouton restent montés, bouton occupé et toujours focalisé', async () => {
    const relecture = differee<unknown>();
    mocks.rpc.mockResolvedValueOnce(ECHEC).mockReturnValueOnce(relecture.promesse);
    monter();
    const bouton = await screen.findByRole('button', { name: 'Réessayer' });
    bouton.focus();
    fireEvent.click(bouton);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(message()).not.toBeNull();
    expect(bouton.isConnected).toBe(true);
    expect(bouton.getAttribute('aria-busy')).toBe('true');
    expect(bouton.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(bouton);
    // Second appui pendant la relecture : ignoré.
    fireEvent.click(bouton);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    await act(async () => { relecture.resolve(reponse('RH', true)); await relecture.promesse; });
  });

  it('relecture aboutie : la commande revient, reçoit le focus, « droits vérifiés » est annoncé', async () => {
    mocks.rpc.mockResolvedValueOnce(ECHEC).mockResolvedValueOnce(reponse('RH', true));
    monter();
    const bouton = await screen.findByRole('button', { name: 'Réessayer' });
    bouton.focus();
    fireEvent.click(bouton);
    await waitFor(() => expect(commande()).not.toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(commande()));
    expect(statut().textContent).toBe(ANNONCE_DROITS_VERIFIES);
    expect(message()).toBeNull();
  });

  it('relecture qui lit un refus : ni commande ni message, le focus va à l’annonce', async () => {
    mocks.rpc.mockResolvedValueOnce(ECHEC).mockResolvedValueOnce(reponse('LECTURE_SEULE', false));
    monter();
    const bouton = await screen.findByRole('button', { name: 'Réessayer' });
    bouton.focus();
    fireEvent.click(bouton);
    await waitFor(() => expect(statut().textContent).toBe(ANNONCE_DROITS_VERIFIES));
    await waitFor(() => expect(document.activeElement).toBe(statut()));
    expect(commande()).toBeNull();
    expect(message()).toBeNull();
  });

  it('relecture de nouveau en échec : le bouton garde le focus, l’échec est annoncé', async () => {
    mocks.rpc.mockResolvedValueOnce(ECHEC).mockResolvedValueOnce(ECHEC);
    monter();
    const bouton = await screen.findByRole('button', { name: 'Réessayer' });
    bouton.focus();
    fireEvent.click(bouton);
    await waitFor(() => expect(statut().textContent).toBe(ANNONCE_DROITS_ECHEC));
    expect(message()).not.toBeNull();
    expect(document.activeElement).toBe(bouton);
    expect(bouton.getAttribute('aria-busy')).toBeNull();
    expect(commande()).toBeNull();
  });
});

describe('SiPermissionEtab sans siErreur — rendu par défaut inchangé pour ses autres usages', () => {
  it('lecture des permissions en échec : rien n’est affiché (ni enfant ni message)', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'réseau' } });
    render(
      <SiPermissionEtab permission="candidatures">
        <BoutonExclusion excluId="soignant-id" typeExcluPar="ETABLISSEMENT" />
      </SiPermissionEtab>,
    );
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(commande()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('lecture des permissions en échec : le fallback est affiché', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'réseau' } });
    render(
      <SiPermissionEtab permission="candidatures" fallback={<p>Refus affiché</p>}>
        <BoutonExclusion excluId="soignant-id" typeExcluPar="ETABLISSEMENT" />
      </SiPermissionEtab>,
    );
    expect(await screen.findByText('Refus affiché')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });
});
