import { ReactNode } from 'react';
import { useEtabPermissions, type PermissionsEtab } from '@/hooks/useEtabPermissions';
import { useReessaiDroitsEtab } from '@/hooks/useReessaiDroitsEtab';

interface Props {
  /** Permission requise (clé de PermissionsEtab) */
  permission: keyof PermissionsEtab;
  /** Plusieurs permissions : toutes requises (AND) */
  permissions?: Array<keyof PermissionsEtab>;
  /** Mode : 'all' (toutes requises) ou 'any' (au moins une) */
  mode?: 'all' | 'any';
  /** Composant affiché si autorisé */
  children: ReactNode;
  /** Composant affiché si refusé (par défaut : rien) */
  fallback?: ReactNode;
  /**
   * Affiché à la place de `fallback` quand la lecture des droits a échoué (réseau, serveur), avec de quoi relancer la
   * lecture. Absent (par défaut) : un échec de lecture se comporte comme un refus. Jamais affiché pour un compte qui
   * n'a simplement pas la permission. `occupe` : relecture en cours après « Réessayer » ; le bloc reste monté (le
   * focus reste sur son bouton), puis le résultat est annoncé dans une région `role="status"` et, si la lecture
   * aboutit, le focus va à la commande revenue (useReessaiDroitsEtab).
   */
  siErreur?: (reessayer: () => void, occupe: boolean) => ReactNode;
  /**
   * Établissement dont la permission est lue. Absent : l'établissement courant du compte. À fournir quand la commande
   * porte sur un objet d'un établissement précis (une mission) : le serveur contrôle la permission sur cet
   * établissement, et un compte membre de plusieurs établissements n'y a pas forcément le même rôle.
   */
  etablissementId?: string | null;
}

/**
 * Wrapper composant pour afficher conditionnellement selon permissions étab (Sprint 5.7 PR 3).
 *
 * Usage :
 * ```tsx
 * <SiPermissionEtab permission="paiement">
 *   <BoutonPayer />
 * </SiPermissionEtab>
 *
 * <SiPermissionEtab permissions={['paiement', 'profil_etab']} mode="all">
 *   <FormulaireSensible />
 * </SiPermissionEtab>
 *
 * <SiPermissionEtab permission="profil_etab" fallback={<MessageRefus />}>
 *   <EditeurProfil />
 * </SiPermissionEtab>
 * ```
 *
 * Notes :
 * - Pendant le chargement initial : rien n'est affiché (évite flash UI).
 * - Si pas de session étab (role null) : rien n'est affiché.
 * - Lecture des droits en échec : `siErreur` s'il est fourni, sinon `fallback`.
 * - Vérification côté backend reste source de vérité (RPC sécurisées).
 */
export function SiPermissionEtab({ permission, permissions, mode = 'all', children, fallback = null, siErreur, etablissementId }: Props) {
  const { loading, permissions: perms, echecLecture, recharger } = useEtabPermissions(etablissementId || undefined);
  const reessai = useReessaiDroitsEtab({ loading, echecLecture, recharger });

  const liste = permissions ?? [permission];
  const autorise = mode === 'all'
    ? liste.every((p) => perms[p])
    : liste.some((p) => perms[p]);

  // Sans siErreur : rendu historique, inchangé.
  if (!siErreur) {
    if (loading) return null;
    return <>{autorise ? children : fallback}</>;
  }

  let contenu: ReactNode = null;
  if (reessai.relance || (!loading && echecLecture)) contenu = siErreur(reessai.reessayer, reessai.relance);
  else if (!loading) contenu = autorise ? <div ref={reessai.refCible} className="contents">{children}</div> : fallback;
  return (
    <>
      {contenu}
      <div ref={reessai.refStatut} role="status" tabIndex={-1} className="sr-only">{reessai.annonce}</div>
    </>
  );
}

/**
 * Commandes de candidature (proposer une mission à un soignant) : affichées à l'administration de la plateforme, ou
 * au membre d'équipe qui a la permission candidatures (même prédicat que les autres commandes de candidature).
 * Contrôle serveur : fn_proposer_mission_soignant exige la même habilitation (migration 20261220090000). Rien n'est
 * affiché tant que la permission n'est pas connue. `etablissementId` : établissement de la mission concernée, quand
 * la commande porte sur une mission (la permission est lue pour lui, comme le serveur la contrôle) ; absent,
 * l'établissement courant du compte.
 */
export function SiPermissionCandidatures({ administration = false, etablissementId, children }: {
  administration?: boolean;
  etablissementId?: string | null;
  children: ReactNode;
}) {
  if (administration) return <>{children}</>;
  return <SiPermissionEtab permission="candidatures" etablissementId={etablissementId}>{children}</SiPermissionEtab>;
}
