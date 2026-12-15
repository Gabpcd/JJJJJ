import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SiPermissionEtab } from './SiPermissionEtab';
import { BoutonExclusion } from './BoutonExclusion';

// Montage du détail de mission (DetailMission.tsx) : la commande « Ne plus travailler ensemble » côté établissement
// est enveloppée dans <SiPermissionEtab permission="candidatures"> ; le vrai hook useEtabPermissions lit
// fn_mes_permissions_etab sans identifiant d'établissement (mon_etablissement_id(), comme fn_exclure_utilisateur).
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), auth: { user: { id: 'membre-id' } } }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/contexts/NotificationContext', () => ({ useNotification: () => ({ afficherNotification: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: mocks.rpc } }));

const reponse = (role: string, candidatures: boolean) => ({
  data: { success: true, role, etablissement_id: 'etab-id', permissions: { candidatures, lecture: true } },
  error: null,
});

function monter() {
  render(
    <SiPermissionEtab permission="candidatures">
      <BoutonExclusion excluId="soignant-id" typeExcluPar="ETABLISSEMENT" />
    </SiPermissionEtab>,
  );
}

const commande = () => screen.queryByRole('button', { name: /Ne plus travailler ensemble/ });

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
    const arbre = () => (
      <SiPermissionEtab permission="candidatures">
        <BoutonExclusion excluId="soignant-id" typeExcluPar="ETABLISSEMENT" />
      </SiPermissionEtab>
    );
    const { rerender } = render(arbre());
    await waitFor(() => expect(commande()).not.toBeNull());
    mocks.rpc.mockReturnValue(new Promise(() => {}));
    mocks.auth = { user: { id: 'autre-membre-id' } };
    rerender(arbre());
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(commande()).toBeNull();
  });

  it('lecture des permissions en erreur : aucune commande', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'réseau' } });
    monter();
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalled());
    expect(commande()).toBeNull();
  });
});
