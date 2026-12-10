import { createContext, useContext, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useDebounce } from '@/hooks/useDebounce';
import {
  brutCreneauEnCentimes,
  calculerBrutsCreneaux,
  estimerFraisMission,
  regimeEstimation,
  type CacheBrutsCreneaux,
  type DemandeBrutCreneau,
  type EstimationFraisMission,
  type PreferenceContrat,
} from '@/lib/estimationFraisMission';

export type EtatEstimationFrais =
  | { statut: 'inactif' }
  | { statut: 'chargement' }
  | { statut: 'erreur' }
  | { statut: 'pret'; estimation: EstimationFraisMission };

interface Parametres {
  actif: boolean;
  /** `null` accepté seulement si `sansEtablissement` (brouillon d'inscription). */
  etablissementId: string | null | undefined;
  sansEtablissement?: boolean;
  tauxHoraire: number;
  tauxCommission: number;
  contratPreference: PreferenceContrat;
  creneaux: ReadonlyArray<{ debut: string; fin: string }>;
  /** Attente avant d'interroger le serveur pendant la saisie. */
  delaiMs?: number;
}

/**
 * Cache partagé par l'encart du formulaire et le récapitulatif, fourni par
 * `FormulaireMission` pour la durée de son montage. Sans fournisseur, chaque
 * appel du hook garde son propre cache local.
 */
export const CacheBrutsCreneauxContext = createContext<CacheBrutsCreneaux | null>(null);

const appelerRpc = async ({ debut, fin, tauxHoraire, etablissementId }: DemandeBrutCreneau) => {
  const { data, error } = await supabase.rpc('fn_calculer_remuneration_mission', {
    p_debut: debut,
    p_fin: fin,
    p_taux_base: tauxHoraire,
    p_etablissement_id: etablissementId as string,
  });
  return error ? null : brutCreneauEnCentimes(data);
};

/**
 * Brut majorations incluses de chaque créneau, lu par la même RPC que
 * `dec_calculer_finance_mission` (fn_calculer_remuneration_mission, sans
 * soignant), puis frais estimés par `estimerFraisMission`. Appels bornés,
 * mis en cache par créneau le temps du montage du formulaire et abandonnés dès qu'une demande est dépassée
 * (`calculerBrutsCreneaux`). Le régime et le taux de commission ne changent
 * pas l'appel serveur : seule la formule pure en dépend.
 */
export function useEstimationFraisMission({
  actif, etablissementId, sansEtablissement = false, tauxHoraire, tauxCommission,
  contratPreference, creneaux, delaiMs = 0,
}: Parametres): EtatEstimationFrais {
  const pret = actif && (!!etablissementId || sansEtablissement)
    && tauxHoraire > 0 && creneaux.length > 0;
  const demande = pret ? JSON.stringify({
    etablissementId: etablissementId ?? null,
    tauxHoraire,
    creneaux: creneaux.map(({ debut, fin }) => ({ debut, fin })),
  }) : null;
  const demandeStable = useDebounce(demande, delaiMs);
  const cachePartage = useContext(CacheBrutsCreneauxContext);
  const [cacheLocal] = useState<CacheBrutsCreneaux>(() => new Map());
  const cache = cachePartage ?? cacheLocal;
  const [resultat, setResultat] = useState<{ demande: string; bruts: number[] | null } | null>(null);

  useEffect(() => {
    if (!demandeStable) return;
    let active = true;
    const lue = JSON.parse(demandeStable) as {
      etablissementId: string | null;
      tauxHoraire: number;
      creneaux: Array<{ debut: string; fin: string }>;
    };
    calculerBrutsCreneaux(
      lue.creneaux.map(({ debut, fin }) => ({
        debut, fin, tauxHoraire: lue.tauxHoraire, etablissementId: lue.etablissementId,
      })),
      appelerRpc,
      { estAbandonnee: () => !active, cache },
    ).then(
      (bruts) => { if (active) setResultat({ demande: demandeStable, bruts }); },
      () => { if (active) setResultat({ demande: demandeStable, bruts: null }); },
    );
    return () => { active = false; };
  }, [demandeStable, cache]);

  if (!demande) return { statut: 'inactif' };
  if (resultat?.demande !== demande) return { statut: 'chargement' };
  const estimation = resultat.bruts && estimerFraisMission({
    brutsCreneauxCents: resultat.bruts,
    regime: regimeEstimation(contratPreference),
    tauxPourcent: tauxCommission,
  });
  return estimation ? { statut: 'pret', estimation } : { statut: 'erreur' };
}
