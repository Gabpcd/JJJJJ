import { tauxCommissionEtablissement } from '@/lib/tauxCommissionEtablissement';
import React, { useState, useMemo, useEffect, useRef, Suspense } from 'react';
import { lazyRetry as lazy } from '@/lib/lazyRetry';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePageTitle } from '@/hooks/usePageTitle';
import { handleErrorSilent } from '@/lib/handleError';
import { logger } from '@/lib/logger';
import { SkeletonDashboard } from '@/components/SkeletonCard';
import { useNavigate } from 'react-router-dom';
import { Briefcase, PlayCircle, CheckCircle, ClipboardList, FileText, Users, ClipboardCheck, ShieldAlert, CreditCard, BarChart3, ChevronDown, ChevronRight, AlertTriangle, Timer, Scale, MessageCircle, Clock, Star, type LucideIcon } from 'lucide-react';
import { LayoutApp } from '@/components/LayoutApp';
import { EtatAccesEtablissement, ErreurRubriqueEtablissement } from '@/components/AccesEtablissement';
import { CarteKPIY2K } from '@/components/y2k/CarteKPIY2K';
import { CarteMission } from '@/components/CarteMission';
import { ModalConfirmation } from '@/components/ModalConfirmation';
// Sprint 8 ter-G PR 2 — lazy load modale annulation (code splitting)
const ModaleAnnulationMissionEtab = lazy(() =>
  import('@/components/etablissement/ModaleAnnulationMissionEtab').then((m) => ({
    default: m.ModaleAnnulationMissionEtab,
  })),
);
import { BandeauBlocageAuto } from '@/components/BandeauBlocageAuto';

import { BadgePalier } from '@/components/BadgePalier';
import { BoutonY2K } from '@/components/y2k/BoutonY2K';
import { CardY2K } from '@/components/y2k/CardY2K';
import { Mascotte } from '@/components/mascotte/Mascotte';
import { useAuth } from '@/contexts/AuthContext';
import { useNotification } from '@/contexts/NotificationContext';
import { supabase } from '@/integrations/supabase/client';
import { extraireMessageErreur } from '@/lib/erreurs';
import { useEtablissementScope } from '@/hooks/useEtablissementScope';
import { useChargementProlonge } from '@/hooks/useChargementProlonge';
import { debutMoisParis } from '@/lib/date-heure-paris';
import { chargerCreneauxMissionsPagines } from '@/lib/mission-creneaux-pagines';

import { TopSoignants } from '@/components/dashboard/TopSoignants';
import {
  construireOccurrencesPlanning,
  finFenetrePlanningParis,
  SectionPlanning,
  type CreneauPlanning,
  type MissionPlanningSource,
} from '@/components/dashboard/SectionPlanning';
import { GraphiqueEvolutionMissions } from '@/components/dashboard/GraphiqueEvolutionMissions';
import { CarteBFAInfo } from '@/components/dashboard/CarteBFAInfo';
import { IndicateursAvancesEtab } from '@/components/dashboard/IndicateursAvancesEtab';
import { CardScoreQualiteEtab } from '@/components/dashboard/CardScoreQualiteEtab';


export default function DashboardEtablissement() {
  usePageTitle('Dashboard');
  const navigate = useNavigate();
  const scope = useEtablissementScope();
  const { user, parcours, etablissementId, loading: scopeLoading, resolved: scopeResolved, error: scopeError, retry: relancerScope } = scope;
  const queryClient = useQueryClient();
  const { afficherNotification } = useNotification();
  const lectureSuspenduePourDepart = useRef(false);

  useEffect(() => {
    const queryKey = ['dashboard-etablissement', user?.id, etablissementId];
    // Un départ du document ne démonte pas nécessairement React (bfcache).
    // Annuler la lecture exacte, puis la reprendre si ce document est restauré.
    const quitterDocument = () => {
      lectureSuspenduePourDepart.current = true;
      void queryClient.cancelQueries({ queryKey, exact: true });
    };
    const reprendreLecture = () => {
      if (!lectureSuspenduePourDepart.current || document.visibilityState === 'hidden') return;
      lectureSuspenduePourDepart.current = false;
      void queryClient.refetchQueries({ queryKey, exact: true, type: 'active' });
    };
    const restaurerDocument = (event: PageTransitionEvent) => {
      if (event.persisted) lectureSuspenduePourDepart.current = true;
      reprendreLecture();
    };
    window.addEventListener('pagehide', quitterDocument);
    window.addEventListener('pageshow', restaurerDocument);
    // Un départ refusé/interrompu peut conserver ce document sans pageshow.
    // Reprendre sur retour du focus ou interaction, jamais via une temporisation
    // qui lancerait une nouvelle lecture pendant une navigation encore en cours.
    window.addEventListener('focus', reprendreLecture);
    window.addEventListener('pointerdown', reprendreLecture);
    window.addEventListener('keydown', reprendreLecture);
    return () => {
      lectureSuspenduePourDepart.current = false;
      window.removeEventListener('pagehide', quitterDocument);
      window.removeEventListener('pageshow', restaurerDocument);
      window.removeEventListener('focus', reprendreLecture);
      window.removeEventListener('pointerdown', reprendreLecture);
      window.removeEventListener('keydown', reprendreLecture);
    };
  }, [queryClient, user?.id, etablissementId]);
  interface EtabInfo {
    nom: string;
    paliers_commission?: { nom: string } | null;
    taux_commission_negocie?: number | null;
    taux_commission_effectif?: number | null;
    groupes_sante?: { nom: string; taux_commission_negocie?: number | null } | null;
    groupe_sante_id?: string | null;
    peut_publier_missions?: boolean; contrat_service_signe?: boolean | null; statut_verification?: string | null;
    bloque_auto_le?: string | null;
    bloque_auto_raisons?: {
      paiements_retard_nb?: number;
      paiements_retard_montant?: number;
      factures_retard_nb?: number;
      factures_retard_montant?: number;
      seuil_jours?: number;
    } | null;
  }
  interface MissionSummary {
    id: string;
    intitule: string;
    statut: string;
    soignant_assigne_id?: string | null;
    soignants?: Record<string, unknown> | null;
    [key: string]: unknown;
  }
  interface DashboardStats {
    missions_ouvertes: number;
    missions_assignees: number;
    missions_en_cours: number;
    missions_terminees: number;
    candidatures_en_attente: number;
    candidatures_recentes: Array<{ candidature_id: string; mission_id: string; soignant_nom: string; mission_intitule: string }>;
    missions_assignees_detail: Array<{ mission_id: string; intitule: string; soignant_nom: string; debut_le?: string }>;
    pool_urgence_count: number;
    messages_non_lus: number;
    missions_a_payer: number;
    missions_terminees_ce_mois: number;
    soignants_ce_mois: number;
    commissions_impayees: number;
    nb_factures_impayees: number;
    litiges_ouverts: number;
  }
  interface PalierCommission {
    id: string;
    nom: string;
    missions_min: number;
    missions_max: number;
    ordre: number;
  }

  const [modalDupliquer, setModalDupliquer] = useState<MissionSummary | null>(null);
  const [modalAnnuler, setModalAnnuler] = useState<MissionSummary | null>(null);
  // Densité dashboard : les stats détaillées (analytics) sont repliées par
  // défaut pour garder la vue par défaut focalisée sur l'action.
  const [statsOuvertes, setStatsOuvertes] = useState(false);

  const { data: dashData, isPending: dashboardPending, isFetching: dashboardFetching } = useQuery({
    queryKey: ['dashboard-etablissement', user?.id, etablissementId],
    queryFn: async ({ signal }) => {
      // AbortSignal.throwIfAborted n'existe pas sur iOS 15.0–15.3.
      const verifierLectureActive = () => {
        if (signal.aborted) throw signal.reason ?? new DOMException('Chargement annulé', 'AbortError');
      };
      let partialError = false;
      const now = new Date();
      const debutMois = debutMoisParis(now).toISOString();
      const finFenetrePlanning = finFenetrePlanningParis(now, 31);

      let etabResult: EtabInfo | null = null;
      let missionsResult: MissionSummary[] = [];
      let aDejaPublieResult: boolean | null = null;
      let paliersResult: PalierCommission[] = [];
      let statsResult: DashboardStats = {
        missions_ouvertes: 0, missions_assignees: 0, missions_en_cours: 0, missions_terminees: 0,
        candidatures_en_attente: 0, candidatures_recentes: [], missions_assignees_detail: [],
        pool_urgence_count: 0, messages_non_lus: 0, missions_a_payer: 0,
        missions_terminees_ce_mois: 0, soignants_ce_mois: 0, commissions_impayees: 0,
        nb_factures_impayees: 0, litiges_ouverts: 0,
      };
      let topSoignantsResult: any[] = [];
      let prochainesResult: any[] = [];
      let missionsSansPlanningResult: MissionPlanningSource[] = [];
      let erreurPlanningResult: string | null = null;
      let erreurMissionsRecentesResult: string | null = null;
      // Lot 11 : évaluations en attente — converge dans « À faire maintenant »
      // (remplace le BandeauEvaluationsEnAttente, même logique de données :
      // missions TERMINEE − évaluations ETABLISSEMENT − notations ETAB_VERS_SOIGNANT).
      let evaluationsEnAttenteResult: { count: number; premiereMissionId: string | null } = { count: 0, premiereMissionId: null };

      try {
        // Primary data: RPC stats + etab + recent missions + paliers
        const [resEtab, resMissions, resPaliers, resDashStats, resSoignants] = await Promise.all([
          supabase.rpc('fn_mon_etablissement_complet' as any).abortSignal(signal),
          supabase.from('missions')
            .select('id, intitule, description, service, profession_requise, debut_le, fin_le, duree_heures, taux_horaire_base, taux_rist_plafonne, rist_plafond_applique, total_brut, net_a_payer, statut, est_urgente, niveau_urgence, soignant_assigne_id, cree_le')
            .eq('etablissement_id', etablissementId)
            .order('cree_le', { ascending: false })
            .limit(5).abortSignal(signal),
          supabase.from('paliers_commission').select('id, nom, missions_min, missions_max, ordre').eq('est_actif', true).order('ordre', { ascending: true }).abortSignal(signal),
          supabase.rpc('fn_stats_dashboard_etablissement' as any).abortSignal(signal),
          supabase.rpc('fn_mes_soignants_etablissement').abortSignal(signal),
        ]);
        verifierLectureActive();

        if (resEtab.error) { logger.error('[DashboardEtab] Erreur établissement', resEtab.error); partialError = true; }
        else if (resEtab.data) etabResult = resEtab.data;

        // Build soignant map
        const sgMap: Record<string, any> = {};
        if (Array.isArray(resSoignants.data)) {
          for (const s of resSoignants.data) sgMap[s.id] = s;
        }
        if (Object.keys(sgMap).length === 0 && resMissions.data) {
          const sgIds = [...new Set((resMissions.data as any[]).map((m: any) => m.soignant_assigne_id).filter(Boolean))];
          if (sgIds.length > 0) {
            const { data: sgDirect } = await supabase.from('soignants').select('id, prenom, nom, profession, score_fiabilite, numero_rpps').in('id', sgIds).abortSignal(signal);
            verifierLectureActive();
            if (sgDirect) for (const s of sgDirect) sgMap[s.id] = s;
          }
        }

        if (resMissions.error) {
          logger.error('[DashboardEtab] Erreur missions', resMissions.error);
          partialError = true;
          erreurMissionsRecentesResult = 'Les dernières missions n’ont pas pu être chargées.';
        }
        if (resMissions.data) {
          const idsMissionsRecentes = resMissions.data.map((mission: any) => mission.id);
          const creneauxRecentsParMission = new Map<string, CreneauPlanning[]>();
          let creneauxRecentsDisponibles = true;

          if (idsMissionsRecentes.length > 0) {
            try {
              const creneauxRecents = await chargerCreneauxMissionsPagines(
                idsMissionsRecentes,
                { typeCreneau: 'PREVISIONNEL', exclurePauses: true, signal },
              );
              verifierLectureActive();
              for (const creneau of creneauxRecents as CreneauPlanning[]) {
                const liste = creneauxRecentsParMission.get(creneau.mission_id) ?? [];
                liste.push(creneau);
                creneauxRecentsParMission.set(creneau.mission_id, liste);
              }
            } catch (erreurCreneauxRecents) {
              verifierLectureActive();
              logger.warn('[DashboardEtab] Erreur planning des dernières missions', erreurCreneauxRecents);
              partialError = true;
              creneauxRecentsDisponibles = false;
              erreurMissionsRecentesResult = 'Le planning des dernières missions n’a pas pu être chargé.';
            }
          }

          missionsResult = resMissions.data.map((m: any) => ({
            ...m,
            soignants: m.soignant_assigne_id ? sgMap[m.soignant_assigne_id] || null : null,
            ...(creneauxRecentsDisponibles
              ? { creneaux: creneauxRecentsParMission.get(m.id) ?? [] }
              : {}),
          }));
          aDejaPublieResult = resMissions.data.length > 0;
        }

        if (resPaliers.data) paliersResult = resPaliers.data;

        // Dashboard stats RPC — single source of truth for all KPIs
        if (resDashStats.data) {
          const d = resDashStats.data;
          statsResult = {
            missions_ouvertes: d.missions_ouvertes ?? 0,
            missions_assignees: d.missions_assignees ?? 0,
            missions_en_cours: d.missions_en_cours ?? 0,
            missions_terminees: d.missions_terminees ?? 0,
            candidatures_en_attente: d.candidatures_en_attente ?? 0,
            candidatures_recentes: d.candidatures_recentes ?? [],
            missions_assignees_detail: d.missions_assignees_detail ?? [],
            pool_urgence_count: d.pool_urgence_count ?? 0,
            messages_non_lus: d.messages_non_lus ?? 0,
            missions_a_payer: d.missions_a_payer ?? 0,
            missions_terminees_ce_mois: d.missions_terminees_ce_mois ?? 0,
            soignants_ce_mois: d.soignants_ce_mois ?? 0,
            commissions_impayees: d.commissions_impayees ?? 0,
            nb_factures_impayees: d.nb_factures_impayees ?? 0,
            litiges_ouverts: d.litiges_ouverts ?? 0,
          };
        } else if (resDashStats.error) {
          logger.error('[DashboardEtab] Erreur stats RPC', resDashStats.error);
          partialError = true;
        }

        // --- Minimal secondary queries (top soignants + prochains créneaux) ---
        try {
          // Un mois glissant inclut, par exemple, le créneau du 31 août vu le
          // 31 juillet. Les dates globales bornent uniquement les candidates ;
          // l'affichage est ensuite construit depuis mission_creneaux.
          const [resCout, resProchaines] = await Promise.all([
            supabase.from('missions').select('id, total_brut, duree_heures, soignant_assigne_id, fin_le')
              .eq('etablissement_id', etablissementId).eq('statut', 'TERMINEE').gte('fin_le', debutMois).abortSignal(signal),
            supabase.from('missions')
              .select('id, intitule, debut_le, fin_le, statut, duree_heures, profession_requise, nb_creneaux, soignant_assigne_id')
              .eq('etablissement_id', etablissementId)
              .gte('fin_le', now.toISOString())
              .lte('debut_le', finFenetrePlanning.toISOString())
              .in('statut', ['OUVERTE', 'ASSIGNEE', 'EN_COURS'])
              .order('debut_le', { ascending: true }).abortSignal(signal),
          ]);
          verifierLectureActive();

          if (resCout.error) {
            logger.warn('[DashboardEtab] Erreur coût/top soignants', resCout.error);
            partialError = true;
          }
          if (resProchaines.error) throw resProchaines.error;

          if (resCout.data) {
            const counts: Record<string, number> = {};
            const derniereMission: Record<string, { id: string; fin: string }> = {};
            for (const m of resCout.data as any[]) {
              if (m.soignant_assigne_id) {
                counts[m.soignant_assigne_id] = (counts[m.soignant_assigne_id] || 0) + 1;
                const cur = derniereMission[m.soignant_assigne_id];
                if (!cur || (m.fin_le && m.fin_le > cur.fin)) {
                  derniereMission[m.soignant_assigne_id] = { id: m.id, fin: m.fin_le || '' };
                }
              }
            }
            const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3);
            const missingIds = sorted.map(([id]) => id).filter(id => !sgMap[id]);
            if (missingIds.length > 0) {
              const { data: sgExtra } = await supabase.from('soignants').select('id, prenom, nom, profession, score_fiabilite').in('id', missingIds).abortSignal(signal);
              verifierLectureActive();
              if (sgExtra) for (const s of sgExtra) sgMap[s.id] = s;
            }
            topSoignantsResult = sorted.map(([id, count]) => {
              const sg = sgMap[id];
              return { id, prenom: sg?.prenom || 'Soignant', nom: sg?.nom || '', score_fiabilite: sg?.score_fiabilite ?? 0, count, derniere_mission_id: derniereMission[id]?.id || null };
            });
          }

          if (resProchaines.data) {
            const missionsPlanning = resProchaines.data.map((m: any) => ({
              ...m,
              soignant_nom: m.soignant_assigne_id && sgMap[m.soignant_assigne_id]
                ? `${sgMap[m.soignant_assigne_id].prenom} ${sgMap[m.soignant_assigne_id].nom}`
                : null,
            })) as MissionPlanningSource[];

            let creneauxPlanning: CreneauPlanning[] = [];
            if (missionsPlanning.length > 0) {
              creneauxPlanning = await chargerCreneauxMissionsPagines(
                missionsPlanning.map((mission) => mission.id),
                { typeCreneau: 'PREVISIONNEL', exclurePauses: true, signal },
              ) as CreneauPlanning[];
              verifierLectureActive();
            }

            const creneauxParMission = new Map<string, CreneauPlanning[]>();
            for (const creneau of creneauxPlanning) {
              const liste = creneauxParMission.get(creneau.mission_id) ?? [];
              liste.push(creneau);
              creneauxParMission.set(creneau.mission_id, liste);
            }
            missionsSansPlanningResult = missionsPlanning.filter(
              (mission) => {
                const attendus = Number(mission.nb_creneaux);
                const recus = creneauxParMission.get(mission.id) ?? [];
                return !Number.isInteger(attendus)
                  || attendus <= 0
                  || recus.length !== attendus
                  || recus.some((creneau) => !creneau.fin);
              },
            );

            prochainesResult = construireOccurrencesPlanning(
              missionsPlanning,
              creneauxPlanning,
              now,
              finFenetrePlanning,
            );
          }
        } catch (err) {
          verifierLectureActive();
          logger.warn('[DashboardEtab] Erreur chargement planning', err);
          partialError = true;
          erreurPlanningResult = 'Le planning n\'a pas pu être chargé. Réessayez dans un instant.';
        }

        // --- Évaluations en attente (ex-BandeauEvaluationsEnAttente) ---
        try {
          const { data: msTerminees } = await supabase
            .from('missions')
            .select('id')
            .eq('etablissement_id', etablissementId)
            .eq('statut', 'TERMINEE')
            .not('soignant_assigne_id', 'is', null)
            .limit(50).abortSignal(signal);
          verifierLectureActive();
          if (msTerminees && msTerminees.length > 0) {
            const idsTerminees = msTerminees.map((m: any) => m.id);
            // Deux sources d'évaluation à croiser : evaluations (modale post-mission)
            // ET notations_missions (notation 1-tap) — cf. BandeauEvaluationsEnAttente (F4 Lot 7b).
            const [resEvals, resNotes] = await Promise.all([
              supabase.from('evaluations').select('mission_id').eq('type_evaluateur', 'ETABLISSEMENT').in('mission_id', idsTerminees).abortSignal(signal),
              supabase.from('notations_missions' as any).select('mission_id').eq('sens', 'ETAB_VERS_SOIGNANT').in('mission_id', idsTerminees).abortSignal(signal),
            ]);
            verifierLectureActive();
            const evalSet = new Set([
              ...(resEvals.data || []).map((e: any) => e.mission_id),
              ...((resNotes.data || []) as any[]).map((n: any) => n.mission_id),
            ]);
            const nonEvaluees = idsTerminees.filter((mid: string) => !evalSet.has(mid));
            evaluationsEnAttenteResult = { count: nonEvaluees.length, premiereMissionId: nonEvaluees[0] ?? null };
          }
        } catch (err) {
          verifierLectureActive();
          logger.warn('[DashboardEtab] Erreur évaluations en attente', err);
        }

      } catch (err) {
        verifierLectureActive();
        handleErrorSilent(err, '[DashboardEtab] Erreur critique');
        partialError = true;
      }

      // Ne pas lancer d'audit ni publier un résultat partiel après annulation.
      verifierLectureActive();
      // L'audit déjà envoyé n'est pas annulé : c'est une écriture de consultation.
      try {
        await supabase.rpc('fn_ecrire_audit_safe', {
          p_acteur_id: user!.id, p_type_acteur: 'ADMIN_ETABLISSEMENT', p_action: 'DONNEES_PERSO_CONSULTATION',
          p_type_ressource: 'etablissement', p_id_ressource: user!.id, p_cle_s3: null,
          p_details: { page: 'dashboard_etablissement' }, p_ip: null, p_navigateur: navigator.userAgent,
        });
      } catch (err) {
        verifierLectureActive();
        logger.warn('[DashboardEtab] Erreur audit HDS', err);
      }
      verifierLectureActive();

      return {
        etab: etabResult,
        missions: missionsResult,
        aDejaPublie: aDejaPublieResult,
        paliers: paliersResult,
        stats: statsResult,
        topSoignants: topSoignantsResult,
        prochaines: prochainesResult,
        missionsSansPlanning: missionsSansPlanningResult,
        erreurPlanning: erreurPlanningResult,
        debutFenetrePlanning: now.toISOString(),
        finFenetrePlanning: finFenetrePlanning.toISOString(),
        erreurMissionsRecentes: erreurMissionsRecentesResult,
        evaluationsEnAttente: evaluationsEnAttenteResult,
        erreurPartielle: partialError,
      };
    },
    staleTime: 60_000,
    enabled: !!user && !!etablissementId,
  });

  useEffect(() => {
    if (!dashboardFetching) return;
    const quitterDocument = () => {
      lectureSuspenduePourDepart.current = true;
      void queryClient.cancelQueries({ queryKey: ['dashboard-etablissement', user?.id, etablissementId], exact: true });
    };
    // WebKit rejette les fetch avant pagehide : arrêter leurs consommateurs dès
    // beforeunload. Aucun prompt ni prévention du départ. Écoute limitée à la
    // lecture en cours pour préserver le cache de navigation des pages prêtes.
    window.addEventListener('beforeunload', quitterDocument);
    return () => window.removeEventListener('beforeunload', quitterDocument);
  }, [dashboardFetching, queryClient, user?.id, etablissementId]);

  const etab = useMemo(() => dashData?.etab ?? null, [dashData]);
  const tauxCommissionHt = tauxCommissionEtablissement(etab);
  const formatTaux = (valeur: number) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(valeur);
  const missions = useMemo(() => dashData?.missions ?? [], [dashData]);
  const aDejaPublie = useMemo(() => dashData?.aDejaPublie ?? null, [dashData]);
  const paliers = useMemo(() => dashData?.paliers ?? [], [dashData]);
  const stats = useMemo<DashboardStats>(() => dashData?.stats ?? {
    missions_ouvertes: 0, missions_assignees: 0, missions_en_cours: 0, missions_terminees: 0,
    candidatures_en_attente: 0, candidatures_recentes: [], missions_assignees_detail: [],
    pool_urgence_count: 0, messages_non_lus: 0, missions_a_payer: 0,
    missions_terminees_ce_mois: 0, soignants_ce_mois: 0, commissions_impayees: 0,
    nb_factures_impayees: 0, litiges_ouverts: 0,
  }, [dashData]);
  const topSoignants = useMemo(() => dashData?.topSoignants ?? [], [dashData]);
  const prochaines = useMemo(() => dashData?.prochaines ?? [], [dashData]);
  const missionsSansPlanning = useMemo(() => dashData?.missionsSansPlanning ?? [], [dashData]);
  const erreurPlanning = useMemo(() => dashData?.erreurPlanning ?? null, [dashData]);
  const debutFenetrePlanning = useMemo(() => dashData?.debutFenetrePlanning, [dashData]);
  const finFenetrePlanning = useMemo(() => dashData?.finFenetrePlanning, [dashData]);
  const erreurMissionsRecentes = useMemo(() => dashData?.erreurMissionsRecentes ?? null, [dashData]);
  const evaluationsEnAttente = useMemo(() => dashData?.evaluationsEnAttente ?? { count: 0, premiereMissionId: null }, [dashData]);
  const erreurPartielle = useMemo(() => dashData?.erreurPartielle ?? false, [dashData]);

  // Une lecture annulée sans données reste pending/idle : ne pas afficher de
  // faux zéros si le navigateur garde le document après un départ interrompu.
  const loading = scopeLoading || !scopeResolved || (!!user && !!etablissementId && dashboardPending);
  const { estProlonge: chargementProlonge, reinitialiser: reinitialiserChargement } = useChargementProlonge(loading);

  const relancerDashboard = () => {
    reinitialiserChargement();
    if (!scopeResolved || scopeError) {
      relancerScope();
      return;
    }
    void queryClient.resetQueries({
      queryKey: ['dashboard-etablissement', user?.id, etablissementId],
      exact: true,
    });
  };

  // handleAnnuler legacy supprimé : remplacé par ModaleAnnulationMissionEtab (Sprint 5.5 PR 3).

  if (scopeError) {
    return (
      <LayoutApp role="ADMIN_ETABLISSEMENT">
        <ErreurRubriqueEtablissement titre="Impossible de vérifier votre établissement" reessayer={relancerScope} />
      </LayoutApp>
    );
  }

  if (loading) {
    return (
      <LayoutApp role="ADMIN_ETABLISSEMENT">
        {chargementProlonge ? (
          <div className="mx-auto flex min-h-[55vh] max-w-xl items-center px-4">
            <div
              role="alert"
              className="w-full rounded-2xl border border-amber-300 bg-amber-50 p-6 text-center shadow-sm dark:border-amber-700 dark:bg-amber-950/30"
            >
              <AlertTriangle className="mx-auto h-8 w-8 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <h1 className="mt-3 text-xl font-semibold text-foreground">Le tableau de bord met plus de temps que prévu</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                Votre session est toujours active. Vérifiez votre connexion, puis relancez le chargement.
              </p>
              <BoutonY2K className="mt-5" onClick={relancerDashboard}>
                Réessayer
              </BoutonY2K>
            </div>
          </div>
        ) : (
          <SkeletonDashboard />
        )}
      </LayoutApp>
    );
  }

  // Un parcours minimal résolu n'a pas encore de dossier : la requête métier
  // reste désactivée et ses valeurs par défaut ne sont pas des statistiques.
  const compteEnPreparation = !etablissementId && parcours?.type_compte === 'ETABLISSEMENT';
  if (!etablissementId && !compteEnPreparation) {
    return <EtatAccesEtablissement scope={scope} titre="Tableau de bord" description="Retrouvez ici l’activité de votre établissement.">{null}</EtatAccesEtablissement>;
  }
  // Pour un établissement existant, null peut signaler une erreur de lecture :
  // seul false établit l'absence de mission, sans masquer une activité existante.
  const premiereMission = compteEnPreparation || aDejaPublie === false;

  // Blocage dur : compte bloqué automatiquement OU vérification requise.
  // Doit rester visible y compris en mode « première mission » (jamais masqué
  // derrière le hero).
  const blocageBanner = etab?.bloque_auto_le ? (
    <BandeauBlocageAuto
      raisons={etab.bloque_auto_raisons}
      bloque_le={etab.bloque_auto_le}
    />
  ) : etab && !etab.peut_publier_missions ? (
    <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-300 dark:border-amber-700 rounded-xl p-4 mb-4 flex items-start gap-3">
      <ShieldAlert className="h-5 w-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
      <div className="flex-1">
        <p className="text-sm font-medium text-amber-800 dark:text-amber-300"><Clock className="inline-block h-4 w-4 mr-1 align-text-bottom" aria-hidden="true" />Votre compte est en cours de vérification</p>
        <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">Vérifiez votre établissement (FINESS + rattachement du représentant) pour pouvoir publier des missions. À défaut, l'équipe Jolene valide votre dossier.</p>
        <BoutonY2K size="sm" variant="secondary" className="mt-3" onClick={() => navigate('/etablissement/activer')}>
          Vérifier mon établissement
        </BoutonY2K>
      </div>
    </div>
  ) : null;

  // F1 — Mode « première mission » : une seule section hero focalisée.
  if (premiereMission) {
    const etabVerifie = !!etab && etab.peut_publier_missions === true && !etab.bloque_auto_le;
    // Les deux étapes que l'établissement doit faire lui-même avant de publier
    // (même source que la page d'activation et que le verrou serveur).
    const contratSigne = etab?.contrat_service_signe === true;
    // Seul le refus est lisible ici (statut_verification) ; « pièces reçues » demande les clés des pièces, lues par la page d'activation.
    const dossierACorriger = etab?.statut_verification === 'REJETE';
    const etapesActivation = compteEnPreparation || etabVerifie || etab?.bloque_auto_le ? [] : [
      { cle: 'contrat', fait: contratSigne, titre: 'Contrat de service', detail: contratSigne ? 'Signé' : 'À signer', action: 'Signer le contrat' },
      dossierACorriger
        ? { cle: 'verification', fait: false, titre: 'Vérification de l’établissement', detail: 'Dossier à corriger : le motif est indiqué sur la page d’activation', action: 'Corriger mon dossier' }
        : { cle: 'verification', fait: false, titre: 'Vérification de l’établissement', detail: 'FINESS de l’établissement, identité et habilitation du représentant, puis validation par l’équipe Jolene', action: 'Voir mon dossier' },
    ];
    return (
      <LayoutApp role="ADMIN_ETABLISSEMENT">
        <span data-testid="dashboard-etablissement-ready" className="sr-only" aria-hidden="true" />
        {/* Blocage dur conservé EN PREMIER même en mode hero (jamais masqué) */}
        {blocageBanner}
        {erreurPartielle && (
          <div className="bg-warning/10 border border-warning/30 rounded-xl p-3 mb-4 text-sm text-warning">
            <AlertTriangle className="inline-block h-4 w-4 mr-1 align-text-bottom" aria-hidden="true" />Certaines données n'ont pas pu être chargées.
          </div>
        )}

        <div>
          <CardY2K variant="default" className="mb-6">
            <div className="flex flex-col items-center text-center gap-4 py-4">
              <Mascotte etat="thinking" taille="lg" decoratif />
              <div>
                <h1 className="text-2xl font-bold text-foreground">
                  {compteEnPreparation ? 'Préparez votre' : 'Publiez votre'} <span className="text-gradient-hero">première mission</span>
                </h1>
                <p className="text-sm text-muted-foreground mt-2 max-w-md mx-auto">
                  {compteEnPreparation
                    ? 'Décrivez votre besoin, puis complétez votre établissement avant de publier.'
                    : etabVerifie || etab?.bloque_auto_le
                      ? 'Décrivez votre besoin et publiez votre mission. Les soignants pourront ensuite candidater.'
                      : 'Terminez l’activation pour publier. Vous pouvez déjà préparer votre mission : elle reste en brouillon d’ici là.'}
                </p>
              </div>

              {/* Checklist d'activation */}
              <div className="w-full max-w-sm space-y-2 text-left mt-2">
                {etapesActivation.map(etape => (
                  <div key={etape.cle} className="flex items-center gap-3 rounded-xl border border-border bg-card/50 p-3" data-testid={`activation-${etape.cle}`}>
                    {etape.fait ? (
                      <CheckCircle className="h-5 w-5 text-success flex-shrink-0" aria-hidden="true" />
                    ) : (
                      <ShieldAlert className="h-5 w-5 text-amber-500 flex-shrink-0" aria-hidden="true" />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-foreground">{etape.titre}</p>
                      <p className="text-xs text-muted-foreground">{etape.detail}</p>
                    </div>
                    {!etape.fait && (
                      <BoutonY2K size="sm" variant="secondary" onClick={() => navigate('/etablissement/activer')}>
                        {etape.action}
                      </BoutonY2K>
                    )}
                  </div>
                ))}
                {etapesActivation.length === 0 && <div className="flex items-center gap-3 rounded-xl border border-border bg-card/50 p-3">
                  {etabVerifie ? (
                    <CheckCircle className="h-5 w-5 text-success flex-shrink-0" />
                  ) : (
                    <ShieldAlert className="h-5 w-5 text-amber-500 flex-shrink-0" />
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground">{compteEnPreparation ? 'Informations de l’établissement' : 'Établissement vérifié'}</p>
                    <p className="text-xs text-muted-foreground">
                      {compteEnPreparation ? 'À compléter avant publication' : etabVerifie ? 'Validé' : 'Vérification en cours'}
                    </p>
                  </div>
                </div>}
                <div className="flex items-center gap-3 rounded-xl border border-border bg-card/50 p-3">
                  <ClipboardList className="h-5 w-5 text-muted-foreground flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground">Première mission publiée</p>
                    <p className="text-xs text-muted-foreground">À faire</p>
                  </div>
                </div>
              </div>

              <BoutonY2K
                variant="primary"
                onClick={() => navigate('/etablissement/missions/creer')}
                iconeGauche={<FileText className="h-4 w-4" />}
                className="mt-2"
              >
                {compteEnPreparation ? 'Préparer une mission' : etabVerifie || etab?.bloque_auto_le ? 'Publier une mission' : 'Préparer ma mission'}
              </BoutonY2K>
              {compteEnPreparation && (
                <BoutonY2K variant="secondary" onClick={() => navigate('/inscription/completer')}>
                  Compléter mon établissement
                </BoutonY2K>
              )}
            </div>
          </CardY2K>
        </div>
      </LayoutApp>
    );
  }

  // F6 — « À faire maintenant » : on consolide les ~6 bannières concurrentes en
  // une seule carte qui ne surface QUE les 1-2 actions prioritaires.
  // Ordre de priorité : blocage compte/vérif > candidatures > litiges > évaluations > messages.
  interface ActionAFaire { cle: string; icone: LucideIcon; label: string; sousTexte?: string; urgent?: boolean; cta: string; onClick: () => void; }
  const actionsAFaire: ActionAFaire[] = [];
  if (stats.candidatures_en_attente > 0) {
    const n = stats.candidatures_en_attente;
    actionsAFaire.push({
      cle: 'candidatures',
      icone: Timer,
      // Loss-aversion : un soignant non répondu peut accepter une autre mission
      // → la mission ne se remplit pas. On pousse à répondre vite.
      label: `${n} soignant${n > 1 ? 's' : ''} attend${n > 1 ? 'ent' : ''} votre réponse`,
      sousTexte: 'Répondez vite — ils peuvent accepter ailleurs',
      urgent: true,
      cta: 'Répondre',
      onClick: () => navigate('/etablissement/missions?statut=OUVERTE'),
    });
  }
  if (stats.litiges_ouverts > 0) {
    actionsAFaire.push({
      cle: 'litiges',
      icone: Scale,
      label: `${stats.litiges_ouverts} litige${stats.litiges_ouverts > 1 ? 's' : ''} en cours`,
      cta: 'Gérer',
      onClick: () => navigate('/etablissement/litiges'),
    });
  }
  // Lot 11 : évaluations en attente — remplace le BandeauEvaluationsEnAttente
  // (doublon visuel) ; deep-link vers la mission à évaluer (la modale
  // EvaluationPostMission s'ouvre sur la fiche mission TERMINEE).
  if (evaluationsEnAttente.count > 0) {
    const n = evaluationsEnAttente.count;
    actionsAFaire.push({
      cle: 'evaluations',
      icone: Star,
      label: `${n} soignant${n > 1 ? 's' : ''} à évaluer`,
      cta: 'Évaluer',
      onClick: () =>
        navigate(
          evaluationsEnAttente.premiereMissionId
            ? `/etablissement/missions/${evaluationsEnAttente.premiereMissionId}`
            : '/etablissement/missions?statut=TERMINEE',
        ),
    });
  }
  if (stats.messages_non_lus > 0) {
    actionsAFaire.push({
      cle: 'messages',
      icone: MessageCircle,
      label: `${stats.messages_non_lus} message${stats.messages_non_lus > 1 ? 's' : ''} non lu${stats.messages_non_lus > 1 ? 's' : ''}`,
      cta: 'Ouvrir',
      onClick: () => navigate('/etablissement/messagerie'),
    });
  }
  // On n'affiche que les 2 actions les plus prioritaires.
  const actionsTop = actionsAFaire.slice(0, 2);

  return (
    <LayoutApp role="ADMIN_ETABLISSEMENT">
      <span data-testid="dashboard-etablissement-ready" className="sr-only" aria-hidden="true" />
      {/* Lot 11 : bannière évaluations retirée — les évaluations en attente
          convergent dans « À faire maintenant » (actionsTop). */}
      {etablissementId && <CardScoreQualiteEtab />}
      {erreurPartielle && (
        <div className="bg-warning/10 border border-warning/30 rounded-xl p-3 mb-4 text-sm text-warning">
          <AlertTriangle className="inline-block h-4 w-4 mr-1 align-text-bottom" aria-hidden="true" />Certaines données n'ont pas pu être chargées.
        </div>
      )}

      {/* Header Y2K avec l'identité visuelle Jolene */}
      {etab ? (
        <div className="mb-6 flex items-start gap-4">
          <Mascotte etat="happy" taille="md" className="shrink-0" decoratif />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-xl font-bold text-foreground">
                Bonjour, <span className="text-gradient-hero">{etab.nom}</span>
              </h1>
              {etab.paliers_commission && (
                <BadgePalier palierNom={etab.paliers_commission.nom || 'Standard'} taux={tauxCommissionEtablissement(etab)} />
              )}
            </div>
            {etab.groupes_sante && (
              <div className="flex items-center gap-2 mt-1">
                <span className="text-sm text-muted-foreground">Groupe</span>
                <span className="badge-base bg-primary/10 text-primary">{etab.groupes_sante.nom}</span>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="mb-6 flex items-center gap-4">
          <Mascotte etat="idle" taille="md" />
          <h1 className="text-xl font-bold text-foreground">Tableau de bord</h1>
        </div>
      )}

      {/* F6 — Blocage dur conservé en premier (jamais masqué) */}
      {blocageBanner}

      {/* F6 — « À faire maintenant » : carte unique consolidant les bannières concurrentes */}
      {actionsTop.length > 0 && (
        <div>
          <CardY2K className="mb-4">
            <p className="text-sm font-bold text-foreground mb-3">À faire maintenant</p>
            <div className="space-y-2">
              {actionsTop.map((a) => (
                <button
                  key={a.cle}
                  onClick={a.onClick}
                  className={`w-full flex items-center justify-between gap-3 p-2.5 rounded-xl transition-colors text-left ${
                    a.urgent
                      ? 'bg-primary/10 hover:bg-primary/15 border border-primary/30'
                      : 'bg-muted/40 hover:bg-muted/70'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span aria-hidden="true" className="shrink-0"><a.icone className="h-4 w-4" /></span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-foreground truncate">{a.label}</span>
                      {a.sousTexte && <span className="block text-[11px] text-muted-foreground truncate">{a.sousTexte}</span>}
                    </span>
                  </span>
                  <span className="text-xs font-semibold text-primary shrink-0">{a.cta} →</span>
                </button>
              ))}
            </div>
          </CardY2K>
        </div>
      )}

      {/* Action principale : publier une mission, toujours accessible en haut */}
      <div className="flex gap-3 mb-6 overflow-x-auto pb-1">
        <BoutonY2K variant="primary" size="sm" onClick={() => navigate('/etablissement/missions/creer')} className="whitespace-nowrap" iconeGauche={<FileText className="h-4 w-4" />}>
          Publier une mission
        </BoutonY2K>
        <BoutonY2K variant="secondary" size="sm" onClick={() => navigate('/etablissement/missions')} className="whitespace-nowrap" iconeGauche={<ClipboardList className="h-4 w-4" />}>
          Mes missions
        </BoutonY2K>
        {etab?.groupe_sante_id && (
          <BoutonY2K variant="secondary" size="sm" onClick={() => navigate('/etablissement/mon-groupe')} className="whitespace-nowrap" iconeGauche={<Users className="h-4 w-4" />}>
            Mon groupe
          </BoutonY2K>
        )}
      </div>

      {/* KPI row 1 — All from RPC */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mb-4">
        <div>
          <CarteKPIY2K
            className="h-full w-full min-w-0"
            icone={<Briefcase className="h-4 w-4" />}
            valeur={stats.missions_ouvertes}
            label="Missions ouvertes"
            variant="default"
            onClick={() => navigate('/etablissement/missions?statut=OUVERTE')}
          />
        </div>
        <div>
          <CarteKPIY2K
            className="h-full w-full min-w-0"
            icone={<ClipboardCheck className="h-4 w-4" />}
            valeur={stats.missions_assignees}
            label="Assignées"
            variant="default"
            onClick={() => navigate('/etablissement/missions?statut=ASSIGNEE')}
          />
        </div>
        <div>
          <CarteKPIY2K
            className="h-full w-full min-w-0"
            icone={<PlayCircle className="h-4 w-4" />}
            valeur={stats.missions_en_cours}
            label="En cours"
            variant="default"
            onClick={() => navigate('/etablissement/missions?statut=EN_COURS')}
          />
        </div>
        <div>
          <CarteKPIY2K
            className="h-full w-full min-w-0"
            icone={<CheckCircle className="h-4 w-4" />}
            valeur={stats.missions_terminees}
            label="Terminées"
            variant="default"
            onClick={() => navigate('/etablissement/missions?statut=TERMINEE')}
          />
        </div>
      </div>

      {/* KPI row 2 — Soignants ce mois + règlements à effectuer. « Candidatures en attente »
          retirée : doublon (même destination que « Missions ouvertes » et déjà
          surfacée dans la carte « À faire maintenant »). */}
      <div className="grid grid-cols-2 gap-3 mb-6">
        <div>
          <CarteKPIY2K
            className="h-full w-full min-w-0"
            icone={<Users className="h-4 w-4" />}
            valeur={stats.soignants_ce_mois}
            label="Soignants ce mois"
            contexte={`Pool urgence : ${stats.pool_urgence_count}`}
            variant="default"
            onClick={() => navigate('/etablissement/pool-urgence')}
          />
        </div>
        <div>
          {(() => {
            const totalARegler = stats.missions_a_payer + stats.nb_factures_impayees;
            const aDesReglements = totalARegler > 0;
            const sousLabelParts: string[] = [];
            if (stats.missions_a_payer > 0) sousLabelParts.push(`${stats.missions_a_payer} soignant(s) à payer`);
            if (stats.nb_factures_impayees > 0) sousLabelParts.push(`${stats.nb_factures_impayees} facture(s) à régler`);
            const IconeReglements = aDesReglements ? CreditCard : CheckCircle;
            return (
              <CarteKPIY2K
                className="h-full w-full min-w-0"
                icone={<IconeReglements className="h-4 w-4" />}
                valeur={aDesReglements ? totalARegler : 0}
                label={aDesReglements ? 'Règlements à effectuer' : 'Paiements à jour'}
                contexte={sousLabelParts.length > 0 ? sousLabelParts.join(' + ') : undefined}
                variant="default"
                onClick={() => navigate('/etablissement/facturation')}
              />
            );
          })()}
        </div>
      </div>

      {/* Planning missions à venir (30j) */}
      <div>
        <SectionPlanning
          missions={prochaines}
          missionsSansPlanning={missionsSansPlanning}
          erreur={erreurPlanning}
          debutFenetre={debutFenetrePlanning}
          finFenetre={finFenetrePlanning}
          onRetry={() => queryClient.invalidateQueries({ queryKey: ['dashboard-etablissement'] })}
        />
      </div>

      {/* Statistiques détaillées — repliées par défaut (densité). Le manager
          voit d'abord action + pipeline + planning ; il déplie les analytics
          (turnover, évolution 6 mois, top soignants) à la demande. */}
      <div className="mb-6">
        <button
          type="button"
          onClick={() => setStatsOuvertes((v) => !v)}
          aria-expanded={statsOuvertes}
          className="w-full flex items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-3 hover:border-jolene-rose-200 transition-colors"
        >
          <span className="inline-flex items-center gap-2 text-sm font-bold text-foreground">
            <BarChart3 className="h-4 w-4 text-primary" /> Statistiques détaillées
          </span>
          <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${statsOuvertes ? 'rotate-180' : ''}`} />
        </button>

        {statsOuvertes && (
          <div className="mt-4 space-y-6">
            {/* Indicateurs avancés (J5.B.2) — turnover, taux remplissage, coût moyen */}
            <IndicateursAvancesEtab soignantsCeMois={Number(stats.soignants_ce_mois) || 0} />

            {/* Évolution missions 6 mois */}
            <GraphiqueEvolutionMissions />

            {/* Top soignants */}
            <TopSoignants soignants={topSoignants} etablissementId={etablissementId!} onSelectSoignant={(soignantId) => navigate(`/etablissement/soignants/${soignantId}`)} />
          </div>
        )}
      </div>

      {/* Commission Jolene — carte compacte */}
      {etab && (
        <div className="card-base cursor-pointer hover:shadow-md mb-6" onClick={() => navigate('/etablissement/facturation?tab=commissions')}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-foreground">Commission Jolene</p>
              {/* Lot 12 : le modèle « paliers » est abandonné (taux unique, décision
                  12/06) — on affiche le taux réel, cliquable vers la facturation. */}
              <button
                type="button"
                aria-label="Voir le détail de la commission dans la facturation"
                onClick={(e) => { e.stopPropagation(); navigate('/etablissement/facturation'); }}
                className="inline-flex items-center gap-0.5 text-xs text-muted-foreground underline underline-offset-2 hover:text-primary transition-colors"
              >
                {tauxCommissionHt !== 15 ? 'Taux négocié' : 'Taux standard'} — détail
                <ChevronRight className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
            <div className="text-right">
              <p className="text-lg font-bold text-primary">{formatTaux(tauxCommissionHt)} % HT</p>
              <p className="text-xs text-muted-foreground">{formatTaux(tauxCommissionHt * 1.2)} % TTC</p>
            </div>
          </div>
        </div>
      )}

      {/* Bonus fidélité annuel (BFA) — s'auto-masque si l'étab n'est pas éligible.
          Levier de rétention : « publie plus → gagne un bonus ». */}
      {etablissementId && <CarteBFAInfo etablissementId={etablissementId} />}

      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-bold text-foreground">Dernières missions</h2>
          <button onClick={() => navigate('/etablissement/missions')} className="text-sm text-primary font-medium hover:underline">Voir tout →</button>
        </div>

        {erreurMissionsRecentes ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4" role="alert">
            <p className="flex items-center gap-2 text-sm font-medium text-destructive">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {erreurMissionsRecentes}
            </p>
            <button
              type="button"
              onClick={() => queryClient.invalidateQueries({ queryKey: ['dashboard-etablissement'] })}
              className="mt-3 text-xs font-semibold text-primary hover:underline"
            >
              Réessayer
            </button>
          </div>
        ) : missions.length > 0 ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {missions.map((m) => (
              <div key={m.id}>
                <CarteMission mission={m}
                  onDupliquer={(m) => setModalDupliquer(m)}
                  onAnnuler={(m) => setModalAnnuler(m)}
                  onRepublier={(m, dates) => {
                    // Session F (F3) — republier avec nouvelles dates optionnelles.
                    const params = new URLSearchParams({ dupliquer: m.id });
                    if (dates?.debut) params.set('debut', dates.debut);
                    if (dates?.fin) params.set('fin', dates.fin);
                    navigate(`/etablissement/missions/creer?${params.toString()}`);
                  }}
                />
              </div>
            ))}
          </div>
        ) : (
          /* Mode « première mission » géré en amont (hero) → ici on a déjà publié
             mais aucune mission récente dans les 5 dernières remontées. */
          <p className="text-sm text-muted-foreground text-center py-6">Aucune mission récente.</p>
        )}
      </div>


      <ModalConfirmation ouvert={!!modalDupliquer} onFermer={() => setModalDupliquer(null)}
        onConfirmer={() => navigate(`/etablissement/missions/creer?dupliquer=${modalDupliquer.id}`)}
        titre="Préremplir une nouvelle mission ?"
        message={`Le formulaire reprendra les informations de « ${modalDupliquer?.intitule} ». Vérifiez les dates avant de publier : aucune mission ne sera créée automatiquement.`}
        labelConfirmer="Ouvrir le formulaire" />
      {/* Sprint 5.5 PR 3 : modale annulation avec décomposition L1243-8 / 1231-5
          Sprint 8 ter-G : lazy mount (code splitting) */}
      {modalAnnuler && (
        <Suspense fallback={null}>
        <ModaleAnnulationMissionEtab
          ouvert={true}
          onFermer={() => setModalAnnuler(null)}
          onAnnulee={() => {
            setModalAnnuler(null);
            queryClient.invalidateQueries({ queryKey: ['dashboard-etablissement'] });
          }}
          mission={{
            id: (modalAnnuler as any).id,
            intitule: (modalAnnuler as any).intitule,
            statut: (modalAnnuler as any).statut,
            debut_le: (modalAnnuler as any).debut_le,
            fin_le: (modalAnnuler as any).fin_le,
            duree_heures: (modalAnnuler as any).duree_heures,
            taux_horaire_base: (modalAnnuler as any).taux_horaire_base,
            total_brut: (modalAnnuler as any).total_brut,
            type_contrat_applique: (modalAnnuler as any).type_contrat_applique,
            type_contrat_recherche: (modalAnnuler as any).type_contrat_recherche,
          }}
        />
        </Suspense>
      )}
    </LayoutApp>
  );
}
