export type EtatContratEtablissement = {
  contrat_service_signe?: boolean | null;
  /** Ancien statut de validation d'un PDF téléversé, non bloquant depuis D9. */
  contrat_valide?: boolean | null;
};

/**
 * Source canonique du droit de publier une mission.
 *
 * Le backend (`fn_blocage_publication_etab`) exige une signature de contrat de
 * service active. L'ancien champ `contrat_valide` ne doit donc jamais être
 * utilisé comme équivalent, même lorsqu'il vaut true.
 */
export function contratServiceEstSigne(
  etablissement: EtatContratEtablissement | null | undefined,
): boolean {
  return etablissement?.contrat_service_signe === true;
}

/**
 * Ligne « contrat signé » de l'activation. La version affichée est celle de la
 * signature active (contrats_service_signatures, lisible par l'établissement
 * via la politique css_select), jamais la version courante du modèle : un
 * établissement qui a signé la v1.0 ne doit pas lire « v1.0.1 ». Sans preuve
 * lisible (comptes marqués signés sans ligne de signature), aucun numéro.
 */
export function libelleSignatureContrat(
  versionSignee: string | null | undefined,
  signeLe: string | null | undefined,
): string {
  const signe = signeLe ? `signé le ${new Date(signeLe).toLocaleDateString('fr-FR')}` : "signé aujourd'hui";
  const version = versionSignee?.trim();
  return version ? `Version ${version} — ${signe}` : `${signe.charAt(0).toUpperCase()}${signe.slice(1)}`;
}
