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
-- Verrou (principe « un gap connu reste verrouillé ») :
--   - paramètre parametres_systeme.dpae_annulation_rappel_actif, à 0 par défaut (ON CONFLICT DO NOTHING : un rejeu ne
--     modifie jamais une valeur posée par l'administrateur) ;
--   - déclencheur BEFORE INSERT dec_verrou_rappel_dpae_annulation sur externalisation_actions, limité aux types
--     DPAE_ANNULATION et DPAE_ANNULATION_NOTIF : tant que le paramètre ne vaut pas 1 (absent ou illisible compris), toute
--     action de ces types insérée avec un autre statut que CANCELLED ou DONE (PENDING par défaut, mais aussi ERROR,
--     PENDING_AIFE ou PROCESSING, que le worker ou l'administration pourraient reprendre) est insérée CANCELLED,
--     traite_le posé, next_retry_at, cron_lock_at et cron_lock_par vidés, avec le motif DPAE_ANNULATION_RAPPEL_VERROUILLE
--     dans derniere_erreur et resultat (document : docs/WORKER_EXTERNALISATION.md). Aucune exception : la transaction
--     d'annulation n'est jamais interrompue.
--   Limite : le verrou agit à l'insertion. Une action créée PENDING pendant que le paramètre vaut 1 n'est pas arrêtée
--   si le paramètre repasse à 0 (l'annuler depuis l'administration : fn_admin_externalisation_cancel).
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
-- Activation : passer le paramètre à 1 après validation ; seules les actions créées ensuite sont traitées (aucune reprise
-- des actions verrouillées), et l'Edge n'accepte que celles dont le contrat est RUPTURE_ETAB (voir la documentation).
-- Fonction de déclencheur non SECURITY DEFINER, search_path public, sans EXECUTE pour PUBLIC, anon ni authenticated.
-- Aucune donnée existante modifiée (production au 12/12/2026 : aucune ligne DPAE_ANNULATION).

DO $verrou_dpae_preflight$
BEGIN
  IF pg_catalog.to_regclass('public.parametres_systeme') IS NULL
     OR pg_catalog.to_regclass('public.externalisation_actions') IS NULL THEN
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

INSERT INTO public.parametres_systeme(cle, valeur, label, description, unite, val_min, val_max, categorie, avertissement, cablee)
VALUES ('dpae_annulation_rappel_actif', 0, 'Rappel DPAE_ANNULATION aux établissements actif',
 'À 0, toute action DPAE_ANNULATION ou DPAE_ANNULATION_NOTIF est créée annulée (CANCELLED) : aucun e-mail ni notification push de rappel ne part. À 1, les actions créées ensuite sont traitées par process-externalisation-actions. Voir docs/WORKER_EXTERNALISATION.md.',
 'booléen', 0, 1, 'OPERATIONS',
 'Ne passer à 1 qu''après validation par la fondatrice du texte du rappel et de son fondement (HARD STOP n°4).', true)
ON CONFLICT (cle) DO NOTHING;

CREATE OR REPLACE FUNCTION public.dec_verrou_rappel_dpae_annulation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $dec_verrou_rappel_dpae$
BEGIN
  -- Paramètre absent ou illisible : verrouillé.
  IF NEW.type_action IN ('DPAE_ANNULATION', 'DPAE_ANNULATION_NOTIF')
     AND COALESCE(NEW.statut, 'PENDING') NOT IN ('CANCELLED', 'DONE')
     AND COALESCE((SELECT p.valeur FROM public.parametres_systeme p WHERE p.cle = 'dpae_annulation_rappel_actif'), 0) <> 1 THEN
    NEW.statut := 'CANCELLED';
    NEW.traite_le := now();
    NEW.next_retry_at := NULL;
    NEW.cron_lock_at := NULL;
    NEW.cron_lock_par := NULL;
    NEW.derniere_erreur := 'DPAE_ANNULATION_RAPPEL_VERROUILLE : rappel non activé (parametres_systeme.dpae_annulation_rappel_actif), voir docs/WORKER_EXTERNALISATION.md';
    NEW.resultat := COALESCE(NEW.resultat, '{}'::jsonb) || jsonb_build_object(
      'verrou', 'DPAE_ANNULATION_RAPPEL_VERROUILLE',
      'parametre', 'dpae_annulation_rappel_actif',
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
  IF NOT EXISTS (SELECT 1 FROM public.parametres_systeme WHERE cle = 'dpae_annulation_rappel_actif') THEN
    RAISE EXCEPTION 'VERROU_DPAE_POSTCONDITION : paramètre absent';
  END IF;
END;
$verrou_dpae_postcondition$;
