import { ReactNode } from 'react';
import { useEtabPermissions, type PermissionsEtab } from '@/hooks/useEtabPermissions';
import { useReessaiDroitsEtab } from '@/hooks/useReessaiDroitsEtab';

interface PropsCommunes {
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
   * Établissement dont la permission est lue. Absent : l'établissement courant du compte. À fournir quand la commande
   * porte sur un objet d'un établissement précis (une mission) : le serveur contrôle la permission sur cet
   * établissement, et un compte membre de plusieurs établissements n'y a pas forcément le même rôle.
   */
  etablissementId?: string | null;
}

/**
 * Lecture des droits en échec (réseau, serveur : `echecLecture` de useEtabPermissions) : sans l'une de ces deux props,
 * elle se comporte comme un refus (`fallback`). Les deux props sont deux réponses au même échec — un bloc de reprise à
 * la place du contenu, ou le contenu lui-même — et ne se fournissent pas ensemble : le type le refuse. Un appelant non
 * typé qui les fournirait toutes les deux obtient `siErreur` (le bloc de reprise, pas le contenu).
 */
type ReponseEchecLecture = {
  /**
   * Affiché à la place de `fallback` quand la lecture des droits a échoué (réseau, serveur), avec de quoi relancer la
   * lecture. Jamais affiché pour un compte qui n'a simplement pas la permission. `occupe` : relecture en cours après
   * « Réessayer » ; le bloc reste monté (le focus reste sur son bouton), puis le résultat est annoncé dans une région
   * `role="status"` et, si la lecture aboutit, le focus va à la commande revenue (useReessaiDroitsEtab).
   */
  siErreur?: (reessayer: () => void, occupe: boolean) => ReactNode;
  ouvertSiEchecLecture?: never;
} | {
  siErreur?: never;
  /**
   * Vrai : quand la lecture des droits a échoué, le contenu est rendu comme si la permission était accordée, sans
   * message ni reprise. Réservé à une commande que l'écran ne doit pas retirer pour une lecture annexe en panne et que
   * le serveur contrôle à chaque appel (décision sur une candidature). Sans effet pendant la lecture (rien n'est
   * rendu) et quand la lecture a abouti : un compte sans la permission, refus `success: false` compris, ne voit pas
   * le contenu.
   */
  ouvertSiEchecLecture?: boolean;
};

type Props = PropsCommunes & ReponseEchecLecture;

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
 * - Lecture des droits en échec : `siErreur` s'il est fourni, le contenu si `ouvertSiEchecLecture`, sinon `fallback`.
 * - Vérification côté backend reste source de vérité (RPC sécurisées).
 */
export function SiPermissionEtab({
  permission, permissions, mode = 'all', children, fallback = null, siErreur, etablissementId, ouvertSiEchecLecture = false,
}: Props) {
  const { loading, permissions: perms, echecLecture, recharger } = useEtabPermissions(etablissementId || undefined);
  const reessai = useReessaiDroitsEtab({ loading, echecLecture, recharger });

  const liste = permissions ?? [permission];
  const autorise = mode === 'all'
    ? liste.every((p) => perms[p])
    : liste.some((p) => perms[p]);

  // Sans siErreur : rien pendant la lecture, puis le contenu si la permission est accordée. Une lecture en échec vaut
  // refus, sauf `ouvertSiEchecLecture` : le contenu est alors rendu, parce que la commande ne doit pas disparaître pour
  // une lecture annexe en panne et que le serveur contrôle chaque appel. Une lecture aboutie sans la permission
  // (`echecLecture` faux, refus compris) ne l'ouvre jamais.
  if (!siErreur) {
    if (loading) return null;
    return <>{autorise || (ouvertSiEchecLecture && echecLecture) ? children : fallback}</>;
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
 * Commandes de candidature (proposer une mission à un soignant, accepter ou refuser une candidature) : affichées à
 * l'administration de la plateforme, ou au membre d'équipe qui a la permission candidatures (même prédicat pour
 * toutes). Contrôle serveur : fn_proposer_mission_soignant (migration 20261220090000) et fn_traiter_candidature
 * exigent la même habilitation. Rien n'est affiché pendant la lecture de la permission, ni quand elle a abouti sans
 * l'accorder.
 * `etablissementId` : établissement de la mission concernée, quand la commande porte sur une mission (la permission
 * est lue pour lui, comme le serveur la contrôle) ; absent, l'établissement courant du compte.
 * `ouvertSiEchecLecture` : la commande est affichée quand la lecture des droits échoue (réseau, serveur). Posé pour
 * « Accepter » et « Refuser » (ListeCandidatures) : décider d'une candidature ne dépend pas de cette lecture annexe,
 * et le serveur contrôle chaque décision. Absent pour « Proposer » : lecture en échec, rien n'est affiché.
 */
export function SiPermissionCandidatures({ administration = false, etablissementId, ouvertSiEchecLecture = false, children }: {
  administration?: boolean;
  etablissementId?: string | null;
  ouvertSiEchecLecture?: boolean;
  children: ReactNode;
}) {
  if (administration) return <>{children}</>;
  return (
    <SiPermissionEtab permission="candidatures" etablissementId={etablissementId} ouvertSiEchecLecture={ouvertSiEchecLecture}>
      {children}
    </SiPermissionEtab>
  );
}
