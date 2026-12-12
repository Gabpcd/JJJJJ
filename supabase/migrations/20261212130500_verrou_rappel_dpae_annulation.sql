-- Rappel DPAE_ANNULATION aux établissements : verrouillé tant qu'il n'est pas validé (statu quo d'envoi).
--
-- Constat : aucune action DPAE_ANNULATION n'a jamais été envoyée. L'Edge process-externalisation-actions
-- (dispatchDpaeAnnulation, supabase/functions/process-externalisation-actions/index.ts, l. 756 et suivantes) exige un
-- contrat CDD, CDDU ou VACATION au statut RUPTURE_ETAB ; ce statut ne s'enregistrait jamais sur un contrat signé
-- (dec_proteger_signature_contrat, corrigée par 20261212131000). Une fois la rupture enregistrée, l'action enfilée par
-- fn_annuler_mission_etab pour un contrat salarié signé deviendrait traitable : l'établissement recevrait pour la
-- première fois l'e-mail DPAE_ANNULATION_RAPPEL (supabase/functions/send-email/index.ts, l. 1550-1564) et la
-- notification push « ⚠️ Annulation DPAE à effectuer » (process-externalisation-actions/index.ts : appel de l'e-mail
-- l. 822-848, envoi du push l. 850-869, titre et corps l. 857-858). L'Edge traite DPAE_ANNULATION_NOTIF exactement comme
-- DPAE_ANNULATION (l. 192-194), type admis par externalisation_actions_type_action_check.
-- Ce texte cite une démarche et un délai (« sous 48h », « Délai : 48 heures ») sans source primaire dans le dépôt : il
-- relève du HARD STOP n°4 et ne part pas avant la validation de la fondatrice. La rupture, elle, doit s'enregistrer.
--
-- Verrou inconditionnel (principe « un gap connu reste verrouillé ») :
--   déclencheur BEFORE INSERT dec_verrou_rappel_dpae_annulation sur externalisation_actions, limité aux types
--   DPAE_ANNULATION et DPAE_ANNULATION_NOTIF : toute action de ces types insérée avec un autre statut que CANCELLED ou
--   DONE (PENDING par défaut, mais aussi ERROR, PENDING_AIFE ou PROCESSING, que le worker ou l'administration pourraient
--   reprendre) est insérée CANCELLED, traite_le posé, next_retry_at, cron_lock_at et cron_lock_par vidés, avec le motif
--   DPAE_ANNULATION_RAPPEL_VERROUILLE dans derniere_erreur et resultat (document : docs/WORKER_EXTERNALISATION.md).
--   Aucune exception : la transaction d'annulation n'est jamais interrompue. Aucun paramètre ni interrupteur
--   d'administration : la fonction ne lit aucune table. Lever le verrou demande une migration, dans une PR soumise à la
--   validation de la fondatrice (HARD STOP n°4) ; la documentation liste ce qu'elle doit valider et régler avant.
--   Limite : le verrou agit à l'insertion. Il ne touche pas une action déjà présente ni une mise à jour ultérieure de
--   statut (relance administrateur : fn_admin_externalisation_retry n'accepte que ERROR et PENDING_AIFE).
-- Pourquoi ici et pas dans l'Edge : CANCELLED est déjà un état terminal admis (externalisation_actions_statut_check),
-- ignoré par le worker (fn_externalisations_a_traiter ne prend que PENDING, PENDING_AIFE échu et PROCESSING expiré),
-- jamais relancé (fn_admin_externalisation_retry n'accepte que ERROR et PENDING_AIFE), accepté par
-- fn_externalisation_succes / fn_externalisation_echec (retour « cancelled ») et affiché « Annulée » par la page
-- d'administration (src/lib/adminExternalisations.ts). Aucun des quatre écrivains (fn_annuler_mission_etab,
-- fn_annuler_candidature_soignant, fn_declarer_empechement_imperieux, fn_annuler_mission_complete) ne relit le statut
-- inséré. Le verrou couvre ainsi toute action DPAE_ANNULATION ou DPAE_ANNULATION_NOTIF créée tant qu'il est actif,
-- quels que soient l'écrivain et le statut inséré, sans redéploiement d'Edge.
-- Effet visible : seulement en administration ; les actions DPAE_ANNULATION que l'Edge refusait (statut ERROR après
-- tentatives) apparaissent désormais « Annulée » avec le motif du verrou, dès leur création.
-- Lever le verrou : par migration seulement (voir la documentation) ; seules les actions créées ensuite seraient traitées
-- (aucune reprise des actions verrouillées), et l'Edge n'accepte que celles dont le contrat est RUPTURE_ETAB.
-- Fonction de déclencheur non SECURITY DEFINER, search_path public, sans EXECUTE pour PUBLIC, anon ni authenticated.
-- Aucune donnée existante modifiée (production au 12/12/2026 : aucune ligne DPAE_ANNULATION).

DO $verrou_dpae_preflight$
BEGIN
  IF pg_catalog.to_regclass('public.externalisation_actions') IS NULL THEN
    RAISE EXCEPTION 'VERROU_DPAE_PREFLIGHT : table absente';
  END IF;
  IF COALESCE((SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint c
                WHERE c.conrelid = 'public.externalisation_actions'::regclass
                  AND c.conname = 'externalisation_actions_statut_check'), '') NOT LIKE '%''CANCELLED''%'
     OR COALESCE((SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint c
                   WHERE c.conrelid = 'public.externalisation_actions'::regclass
                     AND c.conname = 'externalisation_actions_type_action_check'), '') NOT LIKE '%''DPAE_ANNULATION''%'
     OR COALESCE((SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint c
                   WHERE c.conrelid = 'public.externalisation_actions'::regclass
                     AND c.conname = 'externalisation_actions_type_action_check'), '') NOT LIKE '%''DPAE_ANNULATION_NOTIF''%' THEN
    RAISE EXCEPTION 'VERROU_DPAE_PREFLIGHT : contraintes de externalisation_actions inattendues';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
              WHERE t.tgrelid = 'public.externalisation_actions'::regclass AND NOT t.tgisinternal
                AND t.tgname <> 'dec_verrou_rappel_dpae_annulation') THEN
    RAISE EXCEPTION 'VERROU_DPAE_PREFLIGHT : déclencheur inattendu sur externalisation_actions';
  END IF;
END;
$verrou_dpae_preflight$;

CREATE OR REPLACE FUNCTION public.dec_verrou_rappel_dpae_annulation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $dec_verrou_rappel_dpae$
BEGIN
  -- Inconditionnel : aucune table lue, aucun paramètre.
  IF NEW.type_action IN ('DPAE_ANNULATION', 'DPAE_ANNULATION_NOTIF')
     AND COALESCE(NEW.statut, 'PENDING') NOT IN ('CANCELLED', 'DONE') THEN
    NEW.statut := 'CANCELLED';
    NEW.traite_le := now();
    NEW.next_retry_at := NULL;
    NEW.cron_lock_at := NULL;
    NEW.cron_lock_par := NULL;
    NEW.derniere_erreur := 'DPAE_ANNULATION_RAPPEL_VERROUILLE : rappel non activé, voir docs/WORKER_EXTERNALISATION.md';
    NEW.resultat := COALESCE(NEW.resultat, '{}'::jsonb) || jsonb_build_object(
      'verrou', 'DPAE_ANNULATION_RAPPEL_VERROUILLE',
      'document', 'docs/WORKER_EXTERNALISATION.md');
  END IF;
  RETURN NEW;
END;
$dec_verrou_rappel_dpae$;

REVOKE ALL ON FUNCTION public.dec_verrou_rappel_dpae_annulation() FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.dec_verrou_rappel_dpae_annulation() TO service_role;

CREATE OR REPLACE TRIGGER dec_verrou_rappel_dpae_annulation
BEFORE INSERT ON public.externalisation_actions
FOR EACH ROW
WHEN (NEW.type_action IN ('DPAE_ANNULATION', 'DPAE_ANNULATION_NOTIF'))
EXECUTE FUNCTION public.dec_verrou_rappel_dpae_annulation();

DO $verrou_dpae_postcondition$
DECLARE
  v_fonction oid := 'public.dec_verrou_rappel_dpae_annulation()'::regprocedure;
BEGIN
  IF (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_fonction)
     OR (SELECT p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid = v_fonction) IS DISTINCT FROM ARRAY['search_path=public']
     OR pg_catalog.has_function_privilege('anon', v_fonction, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_fonction, 'EXECUTE') THEN
    RAISE EXCEPTION 'VERROU_DPAE_POSTCONDITION : fonction de déclencheur inattendue';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.externalisation_actions'::regclass AND NOT t.tgisinternal
                    AND t.tgname = 'dec_verrou_rappel_dpae_annulation' AND t.tgfoid = v_fonction AND t.tgenabled = 'O'
                    AND (t.tgtype & 2) <> 0 AND (t.tgtype & 4) <> 0 AND (t.tgtype & 1) <> 0
                    AND pg_catalog.pg_get_triggerdef(t.oid) LIKE '%''DPAE_ANNULATION''%'
                    AND pg_catalog.pg_get_triggerdef(t.oid) LIKE '%''DPAE_ANNULATION_NOTIF''%') THEN
    RAISE EXCEPTION 'VERROU_DPAE_POSTCONDITION : déclencheur absent ou inattendu';
  END IF;
  IF (SELECT p.prosrc FROM pg_catalog.pg_proc p WHERE p.oid = v_fonction) ILIKE '%parametres_systeme%' THEN
    RAISE EXCEPTION 'VERROU_DPAE_POSTCONDITION : le verrou ne doit lire aucun paramètre';
  END IF;
END;
$verrou_dpae_postcondition$;
