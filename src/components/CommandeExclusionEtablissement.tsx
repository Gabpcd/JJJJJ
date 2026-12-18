import { SiPermissionEtab } from '@/components/SiPermissionEtab';
import { BoutonExclusion } from '@/components/BoutonExclusion';
import { EchecLecturePermissionsEtab } from '@/components/EchecLecturePermissionsEtab';

/**
 * Commande « Ne plus travailler ensemble » côté établissement, dans la fiche du soignant assigné (DetailMission).
 * Poser une exclusion côté établissement exige la permission candidatures (contrôle serveur, migration
 * 20261215150000) : rien n'est affiché tant qu'elle n'est pas connue, ni pour un membre qui ne l'a pas. Lecture des
 * droits en échec (réseau, serveur) : un message et de quoi relire.
 */
export function CommandeExclusionEtablissement({ soignantId }: { soignantId: string }) {
  return (
    <SiPermissionEtab
      permission="candidatures"
      siErreur={(reessayer, occupe) => (
        <div className="mt-2 pt-2 border-t border-border">
          <EchecLecturePermissionsEtab
            message="Vos droits d’accès n’ont pas pu être vérifiés : la commande « Ne plus travailler ensemble » est indisponible pour le moment."
            onReessayer={reessayer}
            occupe={occupe}
          />
        </div>
      )}
    >
      <div className="mt-2 pt-2 border-t border-border space-y-2">
        <BoutonExclusion excluId={soignantId} typeExcluPar="ETABLISSEMENT" />
      </div>
    </SiPermissionEtab>
  );
}
