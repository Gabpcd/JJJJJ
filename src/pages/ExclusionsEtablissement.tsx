import { usePageTitle } from '@/hooks/usePageTitle';
import React, { useState, useEffect } from 'react';
import { LayoutApp } from '@/components/LayoutApp';
import { ChargementPage } from '@/components/ChargementPage';
import { EmptyState, IllustrationBouclier } from '@/components/ui/EmptyState';
import { ModalConfirmation } from '@/components/ModalConfirmation';
import { useEtablissementScope } from '@/hooks/useEtablissementScope';
import { useEtabPermissions } from '@/hooks/useEtabPermissions';
import { EchecLecturePermissionsEtab } from '@/components/EchecLecturePermissionsEtab';
import { useReessaiDroitsEtab } from '@/hooks/useReessaiDroitsEtab';
import { useNotification } from '@/contexts/NotificationContext';
import { supabase } from '@/integrations/supabase/client';
import { extraireMessageErreur } from '@/lib/erreurs';
import { Ban, Trash2 } from 'lucide-react';
import { format } from 'date-fns';
import { fr } from 'date-fns/locale';

export default function ExclusionsEtablissement() {
  usePageTitle('Exclusions');
  return (
    <LayoutApp role="ADMIN_ETABLISSEMENT">
      <ExclusionsContent />
    </LayoutApp>
  );
}

export function ExclusionsContent() {
  // Une exclusion posée côté établissement a pour auteur l'établissement (migration 20261215150000), pas le compte du
  // membre : la liste se lit par l'identifiant de l'établissement courant (fn_get_my_role → mon_etablissement_id()).
  const { user, etablissementId, resolved } = useEtablissementScope();
  // Retirer une exclusion de l'établissement exige la permission candidatures (fn_retirer_exclusion, migration
  // 20261215150000) ; la liste se lit avec lecture_candidatures, plus large. Même établissement que le serveur
  // (fn_mes_permissions_etab sans identifiant → mon_etablissement_id()). Permission inconnue : pas de bouton. Lecture
  // des droits en échec (réseau, serveur) : un message et de quoi relire ; un simple défaut de permission n'affiche rien.
  const { loading: permissionsLoading, permissions, echecLecture, recharger } = useEtabPermissions();
  const peutRetirer = !permissionsLoading && permissions.candidatures === true;
  // Après « Réessayer », le message et son bouton restent montés pendant la relecture (focus gardé), puis le résultat
  // est annoncé ; lecture aboutie : le focus va au premier bouton de retrait revenu.
  const reessai = useReessaiDroitsEtab({ loading: permissionsLoading, echecLecture: echecLecture === true, recharger });
  const lectureDroitsEnEchec = reessai.relance || (!permissionsLoading && echecLecture === true);
  const { afficherNotification } = useNotification();
  const [exclusions, setExclusions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [suppressionExcluId, setSuppressionExcluId] = useState<string | null>(null);

  const charger = async () => {
    if (!user || !resolved) return;
    if (!etablissementId) {
      setExclusions([]);
      setLoading(false);
      return;
    }
    const [{ data }, { data: soignantsData }] = await Promise.all([
      supabase
        .from('exclusions')
        .select('id, exclu_id, exclu_par, motif, type_exclu_par, cree_le')
        .eq('exclu_par', etablissementId)
        .eq('type_exclu_par', 'ETABLISSEMENT')
        .order('cree_le', { ascending: false }),
      supabase.rpc('fn_mes_soignants_etablissement'),
    ]);

    let list = data || [];
    if (list.length > 0) {
      const soignantMap: Record<string, string> = {};
      if (Array.isArray(soignantsData)) {
        for (const s of soignantsData) {
          soignantMap[s.id] = `${s.prenom} ${s.nom}`;
        }
      }
      list = list.map((e: any) => ({ ...e, nom_exclu: soignantMap[e.exclu_id] || 'Soignant inconnu' }));
    }
    setExclusions(list);
    setLoading(false);
  };

  useEffect(() => { charger(); }, [user, resolved, etablissementId]);

  const supprimerExclusion = async () => {
    if (!suppressionExcluId) return;
    const { data, error } = await supabase.rpc('fn_retirer_exclusion' as any, {
      p_exclu_id: suppressionExcluId,
    });
    if (error) {
      afficherNotification({ type: 'erreur', message: extraireMessageErreur(error) });
    } else if (data && !(data as any).success) {
      afficherNotification({ type: 'erreur', message: (data as any).error });
    } else {
      afficherNotification({ type: 'succes', message: 'Exclusion supprimée.' });
      charger();
    }
    setSuppressionExcluId(null);
  };

  if (loading) return <ChargementPage />;

  return (
    <>
      <h2 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2">
        <Ban className="h-5 w-5 text-destructive" /> Exclusions
      </h2>

      {exclusions.length === 0 ? (
        <EmptyState illustration={<IllustrationBouclier />} titre="Aucune exclusion" description="Vous n'avez bloqué personne." />
      ) : (
        <div ref={reessai.refCible} className="space-y-3">
          {lectureDroitsEnEchec && (
            <EchecLecturePermissionsEtab
              message="Vos droits d’accès n’ont pas pu être vérifiés : le retrait d’une exclusion est indisponible pour le moment."
              onReessayer={reessai.reessayer}
              occupe={reessai.relance}
            />
          )}
          {exclusions.map((e: any) => (
            <div key={e.id} className="card-base flex items-center justify-between">
              <div>
                <p className="font-semibold text-foreground text-sm">{e.nom_exclu}</p>
                {e.motif && <p className="text-xs text-muted-foreground">{e.motif}</p>}
                <p className="text-[10px] text-muted-foreground/60">
                  Depuis le {format(new Date(e.cree_le), 'd MMM yyyy', { locale: fr })}
                </p>
              </div>
              {peutRetirer && (
                <button onClick={() => setSuppressionExcluId(e.exclu_id)} aria-label={`Retirer l’exclusion de ${e.nom_exclu}`} className="text-destructive hover:text-destructive/80 p-2">
                  <Trash2 aria-hidden="true" className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div ref={reessai.refStatut} role="status" tabIndex={-1} className="sr-only">{reessai.annonce}</div>

      <ModalConfirmation
        ouvert={!!suppressionExcluId}
        onFermer={() => setSuppressionExcluId(null)}
        onConfirmer={supprimerExclusion}
        titre="Supprimer cette exclusion ?"
        message="Ce soignant pourra à nouveau postuler à vos missions."
        labelConfirmer="Supprimer"
        variante="danger"
      />
    </>
  );
}
