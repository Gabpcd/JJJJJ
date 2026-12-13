import { estStatutContratRompu, estStatutContratTerminal } from '@/lib/disponibilite-pointage';

// Pages du contrat : même prédicat que le pointage, jamais une liste de statuts recopiée.
export { estStatutContratTerminal };

const VARIABLE_CONTRAT = /\{\{\s*[^}]+\s*\}\}/;

type PreuveSignature = {
  statut?: string | null;
  signature_soignant?: boolean | null;
  signature_etablissement?: boolean | null;
  signature_soignant_le?: string | null;
  signature_etablissement_le?: string | null;
};

export function contratPossedeSignature(contrat?: PreuveSignature | null): boolean {
  return /^SIGNE/.test(contrat?.statut || '') || contrat?.signature_soignant === true
    || contrat?.signature_etablissement === true || !!contrat?.signature_soignant_le
    || !!contrat?.signature_etablissement_le;
}

export function contientVariablesContratNonRendues(html?: string | null): boolean {
  return VARIABLE_CONTRAT.test(html || '');
}

export function contratNecessiteRenduServeur(
  _html?: string | null,
  storagePath?: string | null,
  contrat?: PreuveSignature | null,
): boolean {
  // Un changement de template ne justifie jamais de réécrire un document figé.
  return !storagePath && !contratPossedeSignature(contrat);
}

export function choisirContenuContratAffiche(
  contenuServeur?: string | null,
  contenuReconstitue?: string | null,
  conserverOriginal = false,
): string {
  if (conserverOriginal) return contenuServeur || '';
  if (contenuServeur && !contientVariablesContratNonRendues(contenuServeur)) {
    return contenuServeur;
  }
  return contenuReconstitue || '';
}

/**
 * Contrat encore ouvert aux signatures : ni signé des deux côtés, ni terminal (annulé, expiré, refusé ou rompu,
 * source unique `estStatutContratTerminal`). Gouverne la zone « Votre signature », le compte à rebours, le bandeau
 * « L'autre partie a déjà signé », l'appel « Signer » et le filtre « En attente » de la liste.
 */
export function contratAttendSignatures(statut: string | null | undefined): boolean {
  return statut !== 'SIGNE_COMPLET' && !estStatutContratTerminal(statut);
}

/** Statut dont le libellé est affiché (en-tête du contrat, pastille et filtre de la liste). */
export type StatutContratAffiche = 'SIGNE_COMPLET' | 'ANNULE' | 'EN_ATTENTE';

/**
 * Un contrat rompu (`RUPTURE_SOIGNANT`, `RUPTURE_ETAB`) reprend le libellé existant d'un contrat annulé : aucun
 * libellé propre à la rupture n'est validé (HARD STOP n°4, aucun texte à portée contractuelle inventé ici).
 * `EXPIRE` et `REFUSE` gardent leur libellé actuel (« En attente »), hors du périmètre de ce changement.
 */
export function statutContratAffiche(statut: string | null | undefined): StatutContratAffiche {
  if (statut === 'SIGNE_COMPLET') return 'SIGNE_COMPLET';
  if (statut === 'ANNULE' || estStatutContratRompu(statut)) return 'ANNULE';
  return 'EN_ATTENTE';
}

/**
 * Refus serveur d'une signature sur un contrat clos : déclencheur `dec_contrat_rupture_terminale` (migration
 * `20261212121000_contrats_mission_statuts_rupture.sql`), même texte que le refus `CONTRAT_INACTIF` des fonctions de
 * signature. Il arrive en erreur PostgREST (exception SQL), pas en `error_code` : le message est rendu tel quel.
 */
export const MESSAGE_REFUS_CONTRAT_CLOS = 'Ce contrat ne peut plus être signé.';

export function messageRefusContratClos(erreur: unknown): string | null {
  const message = (erreur as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' && message.trim() === MESSAGE_REFUS_CONTRAT_CLOS ? MESSAGE_REFUS_CONTRAT_CLOS : null;
}

/** Ligne de `contrats_mission` lue pour choisir le contrat courant d'une mission. */
export interface ContratDeMission {
  id: string;
  statut: string | null;
  soignant_id?: string | null;
  cree_le?: string | null;
}

/**
 * Contrat courant d'une mission : `contrat` = le plus récent des contrats du titulaire actuel
 * (`soignant_id = missions.soignant_assigne_id`, même critère que `fn_contrat_signe_pour_pointage`) qui n'est pas
 * terminal (source unique `estStatutContratTerminal`) ; `clos` = le titulaire n'a que des contrats terminaux (rompu,
 * annulé, expiré, refusé). Une mission réattribuée garde le contrat de l'ancien titulaire : il n'est jamais retenu.
 */
export interface ContratCourantMission<T extends ContratDeMission> {
  contrat: T | null;
  clos: boolean;
}

function plusRecentDabord(a: ContratDeMission, b: ContratDeMission): number {
  const ecart = new Date(b.cree_le ?? 0).getTime() - new Date(a.cree_le ?? 0).getTime();
  if (ecart !== 0 && Number.isFinite(ecart)) return ecart;
  return b.id.localeCompare(a.id);
}

export function choisirContratCourantMission<T extends ContratDeMission>(
  contrats: readonly T[] | null | undefined,
  titulaireId: string | null | undefined,
): ContratCourantMission<T> {
  if (!titulaireId) return { contrat: null, clos: false };
  const duTitulaire = (contrats ?? []).filter((contrat) => contrat.soignant_id === titulaireId);
  const vivants = duTitulaire.filter((contrat) => !estStatutContratTerminal(contrat.statut)).sort(plusRecentDabord);
  return { contrat: vivants[0] ?? null, clos: vivants.length === 0 && duTitulaire.length > 0 };
}
