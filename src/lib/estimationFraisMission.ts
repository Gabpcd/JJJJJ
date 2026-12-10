import { estimerCommissionEnCentimes } from './commissionEstimee';

/**
 * Estimation des frais Jolene avant publication d'une mission.
 *
 * Source unique de la formule pour le formulaire de mission (encart « Frais
 * Jolene distincts ») et le récapitulatif avant publication. Elle reproduit le
 * calcul serveur (définitions LIVE lues le 10/12/2026) :
 * - `dec_calculer_finance_mission` additionne le `total_brut` (arrondi au
 *   centime) de `fn_calculer_remuneration_mission` pour chaque créneau, puis,
 *   hors libéral : IFM = ROUND(brut × 0,10, 2), ICP = ROUND((brut + IFM) × 0,10, 2),
 *   `net_a_payer` = brut + IFM + ICP ;
 * - `dec_calculer_commission` : HT = ROUND(net_a_payer × taux / 100, 2),
 *   TVA = ROUND(HT × 0,20, 2).
 * Tant que le soignant n'est pas assigné, le serveur traite une mission
 * « TOUS » comme salariée (`type_contrat_applique` absent et
 * `type_contrat_recherche` différent de LIBERAL).
 *
 * Affichage seulement : la commission facturée reste celle du serveur.
 */
export type RegimeEstimation = 'SALARIE' | 'LIBERAL';
export type PreferenceContrat = 'TOUS' | 'SALARIE' | 'LIBERAL';

export interface EstimationFraisMission {
  regime: RegimeEstimation;
  /** Brut majorations incluses (honoraires HT en libéral). */
  brutCents: number;
  ifmCents: number;
  icpCents: number;
  /** Assiette des frais : `net_a_payer` du serveur. */
  baseCents: number;
  fraisHtCents: number;
  tvaCents: number;
  /** Base + frais HT + TVA sur les frais. */
  totalCents: number;
}

/** Régime appliqué par le serveur avant assignation (dec_calculer_finance_mission). */
export function regimeEstimation(preference: PreferenceContrat): RegimeEstimation {
  return preference === 'LIBERAL' ? 'LIBERAL' : 'SALARIE';
}

/** ROUND(centimes × 0,10) de Postgres sur un montant positif : demi vers le haut. */
const dixPourCent = (cents: number) => Math.floor((cents + 5) / 10);

export function estimerFraisMission(params: {
  brutsCreneauxCents: readonly number[];
  regime: RegimeEstimation;
  tauxPourcent: number;
}): EstimationFraisMission | null {
  const { brutsCreneauxCents, regime, tauxPourcent } = params;
  if (brutsCreneauxCents.some((c) => !Number.isSafeInteger(c) || c < 0)) return null;
  const brutCents = brutsCreneauxCents.reduce((somme, c) => somme + c, 0);
  if (!Number.isSafeInteger(brutCents)) return null;
  const ifmCents = regime === 'SALARIE' ? dixPourCent(brutCents) : 0;
  const icpCents = regime === 'SALARIE' ? dixPourCent(brutCents + ifmCents) : 0;
  const baseCents = brutCents + ifmCents + icpCents;
  const frais = estimerCommissionEnCentimes(baseCents, tauxPourcent);
  if (!frais) return null;
  return {
    regime, brutCents, ifmCents, icpCents, baseCents,
    fraisHtCents: frais.ht, tvaCents: frais.tva,
    totalCents: baseCents + frais.ht + frais.tva,
  };
}

/** `total_brut` d'une réponse de fn_calculer_remuneration_mission, en centimes. */
export function brutCreneauEnCentimes(reponse: unknown): number | null {
  const montant = reponse && typeof reponse === 'object' && !Array.isArray(reponse)
    ? (reponse as { total_brut?: unknown }).total_brut : null;
  if (typeof montant !== 'number' || !Number.isFinite(montant) || montant < 0) return null;
  return Math.round(montant * 100);
}

/** Montant en euros, deux décimales, comme les surfaces d'estimation existantes. */
export const eurosDepuisCentimes = (cents: number) => (cents / 100).toFixed(2);

/** Libellés partagés par l'encart du formulaire et le récapitulatif. */
export const LIBELLE_BRUT_ESTIME: Record<PreferenceContrat, string> = {
  LIBERAL: 'Honoraires estimés HT, majorations incluses',
  SALARIE: 'Total brut estimé, majorations incluses',
  TOUS: 'Base proposée — brut salarié ou honoraires HT, majorations incluses',
};

export const libelleCalculEnCours = (preference: PreferenceContrat) => (preference === 'LIBERAL'
  ? 'Calcul des honoraires et majorations…'
  : 'Calcul du brut et des majorations…');
