/**
 * Majorations affichées au soignant sur la carte d'une mission.
 *
 * Aucune règle n'est calculée ici : tout vient de ce que le serveur a déjà
 * calculé et stocké sur la mission (trigger `dec_calculer_finance_mission`,
 * qui appelle `fn_calculer_remuneration_mission` créneau par créneau) :
 *  - la nature (nuit, dimanche, jour férié) se lit dans `heures_nuit`,
 *    `heures_dimanche`, `heures_ferie` (à défaut dans les montants stockés) ;
 *  - le montant se lit dans `montant_majoration_*` ;
 *  - le pourcentage est le taux de l'établissement (`taux_majoration_*_pourcent`,
 *    servi par `fn_etablissements_safe`), affiché SEULEMENT s'il retrouve le
 *    montant stocké pour cette mission (heures × taux horaire × pourcentage).
 *    Sinon (taux absent, taux modifié depuis le calcul, heures non chargées),
 *    la carte dit la nature de la majoration sans chiffre.
 *
 * Remplace `majorationsCCN.ts` (bornes, pourcentages et jours fériés en dur,
 * qui ne correspondaient pas au calcul du serveur).
 */

export type TypeMajoration = 'nuit' | 'dimanche' | 'ferie';

export interface MajorationAffichee {
  type: TypeMajoration;
  libelle: string;
  /** Pourcentage de l'établissement, ou null s'il ne peut pas être relié au montant stocké. */
  pourcentage: number | null;
  /** Montant stocké sur la mission, ou null s'il n'est pas connu. */
  montant: number | null;
}

type Valeur = number | string | null | undefined;

export interface MissionMajorations {
  taux_horaire_base?: Valeur;
  taux_rist_plafonne?: Valeur;
  heures_nuit?: Valeur;
  heures_dimanche?: Valeur;
  heures_ferie?: Valeur;
  montant_majoration_nuit?: Valeur;
  montant_majoration_dimanche?: Valeur;
  montant_majoration_ferie?: Valeur;
}

export interface EtablissementMajorations {
  taux_majoration_nuit_pourcent?: Valeur;
  taux_majoration_dimanche_pourcent?: Valeur;
  taux_majoration_ferie_pourcent?: Valeur;
}

const ORDRE: Array<{ type: TypeMajoration; libelle: string; heures: keyof MissionMajorations; montant: keyof MissionMajorations; taux: keyof EtablissementMajorations }> = [
  { type: 'nuit', libelle: 'Nuit', heures: 'heures_nuit', montant: 'montant_majoration_nuit', taux: 'taux_majoration_nuit_pourcent' },
  { type: 'dimanche', libelle: 'Dimanche', heures: 'heures_dimanche', montant: 'montant_majoration_dimanche', taux: 'taux_majoration_dimanche_pourcent' },
  { type: 'ferie', libelle: 'Jour férié', heures: 'heures_ferie', montant: 'montant_majoration_ferie', taux: 'taux_majoration_ferie_pourcent' },
];

function nombre(v: Valeur): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Le pourcentage de l'établissement explique-t-il le montant stocké ?
 * Le serveur arrondit heures et montants au centime : tolérance d'un demi-
 * centième d'heure au taux majoré, plus un centime.
 */
function pourcentageCoherent(heures: number, tauxHoraire: number, pourcentage: number, montant: number): boolean {
  const attendu = heures * tauxHoraire * (pourcentage / 100);
  const tolerance = 0.005 * tauxHoraire * (pourcentage / 100) + 0.011;
  return Math.abs(attendu - montant) <= tolerance;
}

export function majorationsAfficheesMission(
  mission: MissionMajorations | null | undefined,
  etablissement?: EtablissementMajorations | null,
): MajorationAffichee[] {
  if (!mission) return [];
  const tauxHoraire = nombre(mission.taux_rist_plafonne) ?? nombre(mission.taux_horaire_base);
  const resultat: MajorationAffichee[] = [];

  for (const def of ORDRE) {
    const heures = nombre(mission[def.heures]);
    const montantBrut = nombre(mission[def.montant]);
    const montant = montantBrut !== null && montantBrut > 0 ? montantBrut : null;
    // Pas d'heure majorée connue et aucun montant : rien à dire.
    if (!(heures !== null && heures > 0) && montant === null) continue;
    // Heures majorées mais montant calculé nul : l'établissement n'applique
    // pas de majoration (taux 0) ; on n'annonce rien.
    if (montantBrut === 0) continue;

    const taux = nombre(etablissement?.[def.taux]);
    const pourcentage = taux !== null && taux > 0 && heures !== null && heures > 0
      && tauxHoraire !== null && tauxHoraire > 0 && montant !== null
      && pourcentageCoherent(heures, tauxHoraire, taux, montant)
      ? taux
      : null;

    resultat.push({ type: def.type, libelle: def.libelle, pourcentage, montant });
  }
  return resultat;
}

function formaterPourcentage(p: number): string {
  return `+${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(p)}\u00a0%`;
}

function formaterMontant(v: number): string {
  return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(v);
}

/** Texte du badge : « Nuit +25 % » ou « Nuit » sans chiffre vérifiable. */
export function libelleBadgeMajoration(m: MajorationAffichee): string {
  return m.pourcentage !== null ? `${m.libelle} ${formaterPourcentage(m.pourcentage)}` : m.libelle;
}

/** Infobulle : nature, pourcentage et montant tels que stockés pour cette mission. */
export function infobulleMajorations(majorations: MajorationAffichee[]): string | undefined {
  if (majorations.length === 0) return undefined;
  const lignes = majorations.map((m) => {
    const details = [
      m.pourcentage !== null ? formaterPourcentage(m.pourcentage) : null,
      m.montant !== null ? formaterMontant(m.montant) : null,
    ].filter(Boolean);
    return details.length > 0 ? `${m.libelle} : ${details.join(', ')}` : m.libelle;
  });
  return `Majorations calculées sur les horaires prévus de cette mission :\n${lignes.join('\n')}`;
}
