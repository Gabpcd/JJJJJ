import { useState, type ReactNode } from 'react';
import { Tag } from 'lucide-react';
import {
  CacheBrutsCreneauxContext,
  useEstimationFraisMission,
  type EtatEstimationFrais,
} from '@/hooks/useEstimationFraisMission';
import {
  eurosDepuisCentimes,
  LIBELLE_BRUT_ESTIME,
  libelleCalculEnCours,
  type CacheBrutsCreneaux,
  type PreferenceContrat,
} from '@/lib/estimationFraisMission';

interface EncartCommissionDegressifProps {
  /** Estimation issue de `useEstimationFraisMission` (même formule que le récapitulatif). */
  etat: EtatEstimationFrais;
  tauxActuel: number;
  contratPreference: PreferenceContrat;
  /** Conservé pour compatibilité d'appel — n'est plus affiché (modèle par paliers abandonné). */
  palierNom?: string;
}

/**
 * Encart commission : taux unique de 15 % HT (ou taux HT négocié de l'établissement).
 * Le modèle « paliers dégressifs par volume » a été abandonné (décision
 * produit 12/06/2026) — cascade établissement, groupe, puis 15 % HT.
 * Les frais sont ceux que le serveur calculera : majorations incluses, et IFM +
 * ICP pour une mission salariée (cf. `src/lib/estimationFraisMission.ts`).
 */
export function EncartCommissionDegressif({ etat, tauxActuel, contratPreference }: EncartCommissionDegressifProps) {
  if (etat.statut === 'inactif') return null;
  if (etat.statut === 'pret' && etat.estimation.baseCents <= 0) return null;

  return (
    <div className="bg-gradient-to-r from-accent/5 to-primary/5 border border-accent/20 rounded-2xl p-5">
      <div className="flex items-center gap-2 mb-3">
        <Tag className="h-4 w-4 text-primary" />
        <p className="font-bold text-foreground">Frais Jolene distincts</p>
      </div>

      <p className="text-sm text-muted-foreground mb-3">
        Taux appliqué : <span className="font-semibold text-foreground">{tauxActuel}% HT</span>
        <span className="text-xs"> ({(tauxActuel * 1.2).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}% TTC)</span>
        {tauxActuel !== 15 && <span className="text-xs"> (taux négocié)</span>}
      </p>

      {etat.statut === 'chargement' && (
        <p role="status" className="text-sm text-muted-foreground">{libelleCalculEnCours(contratPreference)}</p>
      )}
      {etat.statut === 'erreur' && (
        <p role="alert" className="text-sm text-destructive">Le coût avec majorations ne peut pas être calculé.</p>
      )}
      {etat.statut === 'pret' && (
        <div className="space-y-1.5 text-sm">
          <div className="flex justify-between gap-3">
            <span className="text-muted-foreground">{LIBELLE_BRUT_ESTIME[contratPreference]}</span>
            <span className="font-medium shrink-0">~{eurosDepuisCentimes(etat.estimation.brutCents)} €</span>
          </div>
          {etat.estimation.regime === 'SALARIE' && (<>
            <div className="flex justify-between">
              <span className="text-muted-foreground">IFM (10%)</span>
              <span className="font-medium">~{eurosDepuisCentimes(etat.estimation.ifmCents)} €</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">ICP (10%)</span>
              <span className="font-medium">~{eurosDepuisCentimes(etat.estimation.icpCents)} €</span>
            </div>
          </>)}
          <div className="flex justify-between">
            <span className="text-muted-foreground">Frais Jolene HT ({tauxActuel}%)</span>
            <span className="font-medium">~{eurosDepuisCentimes(etat.estimation.fraisHtCents)} €</span>
          </div>
          {etat.estimation.regime === 'SALARIE' && (
            <p className="text-xs text-muted-foreground">
              Calcul : {tauxActuel}% HT × {eurosDepuisCentimes(etat.estimation.baseCents)} € brut total (base + IFM + ICP)
            </p>
          )}
          <div className="flex justify-between">
            <span className="text-muted-foreground">TVA (20%)</span>
            <span className="font-medium">~{eurosDepuisCentimes(etat.estimation.tvaCents)} €</span>
          </div>
          <div className="border-t border-border pt-1.5 flex justify-between">
            <span className="text-muted-foreground font-medium">
              Frais Jolene TTC{contratPreference === 'TOUS' && ' selon le régime finalement retenu'}
            </span>
            <span className="font-bold text-primary">
              ~{eurosDepuisCentimes(etat.estimation.fraisHtCents + etat.estimation.tvaCents)} €
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Encart du formulaire de mission : même calcul que le récapitulatif
 * (`useEstimationFraisMission`), avec une attente pendant la saisie.
 */
export function EncartFraisMission({ etablissementId, sansEtablissement, tauxHoraire, tauxActuel, contratPreference, creneaux, palierNom }: {
  etablissementId: string | null;
  /** Brouillon d'inscription : pas encore d'établissement, majorations par défaut du serveur. */
  sansEtablissement: boolean;
  tauxHoraire: number;
  tauxActuel: number;
  contratPreference: PreferenceContrat;
  creneaux: ReadonlyArray<{ debut: string; fin: string }>;
  palierNom?: string;
}) {
  const etat = useEstimationFraisMission({
    actif: true, etablissementId, sansEtablissement, tauxHoraire, tauxCommission: tauxActuel,
    contratPreference, creneaux, delaiMs: 400,
  });
  return <EncartCommissionDegressif etat={etat} tauxActuel={tauxActuel} contratPreference={contratPreference} palierNom={palierNom} />;
}

/**
 * Fournit le cache du brut par créneau à l'encart et au récapitulatif pour la
 * durée du montage : un nouveau montage (retour au formulaire après le profil,
 * autre session, autre établissement) repart d'un cache vide.
 */
export function FournisseurCacheEstimationFrais({ children }: { children: ReactNode }) {
  const [cache] = useState<CacheBrutsCreneaux>(() => new Map());
  return <CacheBrutsCreneauxContext.Provider value={cache}>{children}</CacheBrutsCreneauxContext.Provider>;
}
