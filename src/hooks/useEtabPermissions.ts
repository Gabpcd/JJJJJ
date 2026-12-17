import { useEffect, useState, useCallback, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';

export type RoleEtab = 'PROPRIETAIRE' | 'ADMIN_GROUPE' | 'RH' | 'POINTAGE_ONLY' | 'LECTURE_SEULE';

export interface PermissionsEtab {
  gerer_equipe: boolean;
  supprimer_compte: boolean;
  profil_etab: boolean;
  paiement: boolean;
  lecture_paiement: boolean;
  missions: boolean;
  candidatures: boolean;
  contrats: boolean;
  pointage: boolean;
  rh: boolean;
  lecture: boolean;
}

const PERMISSIONS_VIDES: PermissionsEtab = {
  gerer_equipe: false,
  supprimer_compte: false,
  profil_etab: false,
  paiement: false,
  lecture_paiement: false,
  missions: false,
  candidatures: false,
  contrats: false,
  pointage: false,
  rh: false,
  lecture: false,
};

interface State {
  loading: boolean;
  role: RoleEtab | null;
  permissions: PermissionsEtab;
  etablissementId: string | null;
  error: string | null;
  /**
   * Vrai seulement quand l'appel à fn_mes_permissions_etab a échoué (réseau, serveur) : la permission est inconnue
   * et une nouvelle lecture peut aboutir. Faux pour une réponse lue, y compris un refus (`success: false`, compte
   * non connecté ou inactif : `error` vaut alors « Erreur ») et un compte sans rôle d'établissement (réponse
   * `success: true`, rôle nul, aucune permission).
   */
  echecLecture: boolean;
}

/**
 * Hook permissions équipe étab (Sprint 5.7 PR 3).
 *
 * Appelle fn_mes_permissions_etab et expose role + matrix de permissions.
 *
 * Usage :
 * ```tsx
 * const { permissions, role, loading } = useEtabPermissions();
 * if (!permissions.paiement) return <AccesRefuse />;
 * ```
 *
 * Aucun cache : chaque composant qui appelle le hook lit fn_mes_permissions_etab à son montage, puis à chaque
 * changement de compte, d'établissement ou de `enabled`. `recharger()` relance la lecture à la demande ; pendant une
 * lecture, `loading` vaut true et les permissions précédentes sont gardées. Seule la DERNIÈRE lecture lancée écrit
 * l'état : une réponse tardive (compte précédent, « Réessayer » doublé par une relecture, composant démonté) est
 * ignorée.
 */
export function useEtabPermissions(
  etablissementId?: string,
  enabled = true,
): State & { recharger: () => Promise<void> } {
  const { user } = useAuth();
  const [state, setState] = useState<State>({
    loading: true,
    role: null,
    permissions: PERMISSIONS_VIDES,
    etablissementId: etablissementId ?? null,
    error: null,
    echecLecture: false,
  });

  // Numéro de la dernière lecture lancée : une réponse dont le numéro n'est plus le dernier est périmée.
  const derniereLecture = useRef(0);

  const recharger = useCallback(async () => {
    const lecture = ++derniereLecture.current;
    if (!enabled || !user) {
      setState({ loading: false, role: null, permissions: PERMISSIONS_VIDES, etablissementId: null, error: null, echecLecture: false });
      return;
    }
    setState((s) => ({ ...s, loading: true, error: null, echecLecture: false }));
    const { data, error } = await supabase.rpc('fn_mes_permissions_etab' as any, {
      p_etablissement_id: etablissementId ?? null,
    });
    if (lecture !== derniereLecture.current) return;
    if (error) {
      setState({
        loading: false,
        role: null,
        permissions: PERMISSIONS_VIDES,
        etablissementId: etablissementId ?? null,
        error: error.message,
        echecLecture: true,
      });
      return;
    }
    const result = data as any;
    if (!result?.success) {
      setState({
        loading: false,
        role: null,
        permissions: PERMISSIONS_VIDES,
        etablissementId: etablissementId ?? null,
        error: result?.error_code || 'Erreur',
        echecLecture: false,
      });
      return;
    }
    const role = (result.role as RoleEtab | null) ?? null;
    const perms = (result.permissions ?? PERMISSIONS_VIDES) as Partial<PermissionsEtab>;
    setState({
      loading: false,
      role,
      permissions: { ...PERMISSIONS_VIDES, ...perms },
      etablissementId: etablissementId ?? null,
      error: null,
      echecLecture: false,
    });
  }, [user, etablissementId, enabled]);

  useEffect(() => {
    void recharger();
    // Changement de compte, d'établissement ou démontage : la lecture en cours devient périmée.
    return () => { derniereLecture.current += 1; };
  }, [recharger]);

  return { ...state, recharger };
}

/**
 * Vérifie si l'utilisateur courant a une permission donnée.
 * Retourne null tant que le chargement est en cours.
 */
export function usePermissionEtab(perm: keyof PermissionsEtab): boolean | null {
  const { loading, permissions } = useEtabPermissions();
  if (loading) return null;
  return permissions[perm];
}
