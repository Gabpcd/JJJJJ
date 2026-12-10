import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useDebounce } from '@/hooks/useDebounce';
import {
  brutCreneauEnCentimes,
  estimerFraisMission,
  regimeEstimation,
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
 * Brut majorations incluses de chaque créneau, lu par la même RPC que
 * `dec_calculer_finance_mission` (fn_calculer_remuneration_mission, sans
 * soignant), puis frais estimés par `estimerFraisMission`. Le régime et le taux
 * de commission ne changent pas l'appel serveur : seule la formule pure en dépend.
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
  const [resultat, setResultat] = useState<{ demande: string; bruts: number[] | null } | null>(null);

  useEffect(() => {
    if (!demandeStable) return;
    let active = true;
    const lue = JSON.parse(demandeStable) as {
      etablissementId: string | null;
      tauxHoraire: number;
      creneaux: Array<{ debut: string; fin: string }>;
    };
    (async () => {
      try {
        const bruts = await Promise.all(lue.creneaux.map(async ({ debut, fin }) => {
          const { data, error } = await supabase.rpc('fn_calculer_remuneration_mission', {
            p_debut: debut,
            p_fin: fin,
            p_taux_base: lue.tauxHoraire,
            p_etablissement_id: lue.etablissementId as string,
          });
          const cents = error ? null : brutCreneauEnCentimes(data);
          if (cents == null) throw new Error('Calcul indisponible');
          return cents;
        }));
        if (active) setResultat({ demande: demandeStable, bruts });
      } catch {
        if (active) setResultat({ demande: demandeStable, bruts: null });
      }
    })();
    return () => { active = false; };
  }, [demandeStable]);

  if (!demande) return { statut: 'inactif' };
  if (resultat?.demande !== demande) return { statut: 'chargement' };
  const estimation = resultat.bruts && estimerFraisMission({
    brutsCreneauxCents: resultat.bruts,
    regime: regimeEstimation(contratPreference),
    tauxPourcent: tauxCommission,
  });
  return estimation ? { statut: 'pret', estimation } : { statut: 'erreur' };
}
