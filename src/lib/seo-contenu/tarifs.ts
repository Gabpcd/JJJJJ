/**
 * Textes de `/tarifs` partagés entre le composant React et le HTML statique
 * (`src/lib/seo-routes.ts`). Module pur. Déplacé tel quel depuis `src/pages/Tarifs.tsx`.
 */
/** Intitulé et montants de la carte de prix, affichés tels quels par la page. */
export const TITRE_COMMISSION = 'Commission Jolene';
export const TAUX_HT = '15 % HT';
export const TAUX_TTC = 'soit 18 % TTC avec TVA à 20 %';

export const INCLUS_TARIFS = [
  'Publication de missions illimitée',
  'Identité professionnelle et pièces réglementaires adaptées à la mission vérifiées',
  'Contrats générés et signés électroniquement',
  'Pointage GPS et suivi des présences',
  'Documents de facturation par période et suivi Chorus Pro pour le secteur public',
  'Aucun abonnement, aucun frais caché',
];

/**
 * Réponse « Combien coûte le service ? » de /recruter-soignants, telle qu'elle est publiée.
 * Cette PR ne change l'assiette décrite sur aucune page publique : chaque page garde le texte de
 * commission qu'elle avait (docs/COMMISSION_ASSIETTE_ECART.md, décision réservée, HARD STOP n°4).
 * Gardé par `seo-contenus.test.ts`.
 */
export const PHRASE_COMMISSION = "15 % HT de commission sur le montant de la mission, soit 18 % TTC avec la TVA de 20 %, sans abonnement ni frais d'entrée";
