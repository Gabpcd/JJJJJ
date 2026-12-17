-- Définitions relues en production le 17/12/2026, avant la migration 20261220090000.
-- Retour arrière : exécuter ce fichier tel quel (droits, politique ctm_insert, contrainte du contexte de transition,
-- corps des deux fonctions et leurs empreintes d'inventaire, fn_creer_mission_multi_jours_v3, tâche planifiée).
GRANT UPDATE ON TABLE public.missions TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ecrire_audit(uuid, text, text, text, uuid, text, jsonb, inet, text) TO authenticated;

ALTER POLICY ctm_insert ON public.contrats_travail_missions
  WITH CHECK (
    (SELECT public.est_admin() AS est_admin)
    OR (
      etablissement_id = (SELECT public.mon_etablissement_id() AS mon_etablissement_id)
      AND (SELECT public.fn_a_permission_etablissement('contrats'::text, contrats_travail_missions.etablissement_id)
             AS fn_a_permission_etablissement)
    )
  );

DELETE FROM private.candidature_transition_context WHERE allowed_status = 'PROPOSEE';
ALTER TABLE private.candidature_transition_context
  DROP CONSTRAINT candidature_transition_context_status_check;
ALTER TABLE private.candidature_transition_context
  ADD CONSTRAINT candidature_transition_context_status_check
  CHECK (allowed_status IN ('ACCEPTEE', 'REFUSEE', 'EXPIREE'));

CREATE OR REPLACE FUNCTION public.fn_protect_candidature_statut()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL OR public.est_admin() THEN RETURN NEW; END IF;

  IF EXISTS (
    SELECT 1
      FROM private.candidature_transition_context ctx
     WHERE ctx.backend_pid = pg_backend_pid()
       AND ctx.transaction_id = txid_current()
       AND ctx.candidature_id = OLD.id
       AND ctx.mission_id = OLD.mission_id
       AND ctx.allowed_status = NEW.statut
  ) THEN
    IF NEW.mission_id IS DISTINCT FROM OLD.mission_id
       OR NEW.soignant_id IS DISTINCT FROM OLD.soignant_id THEN
      RAISE EXCEPTION 'Modification interdite';
    END IF;
    IF OLD.statut = 'PROPOSEE'
       AND NEW.statut IN ('ACCEPTEE', 'REFUSEE', 'EXPIREE') THEN
      NEW.message := OLD.message;
      RETURN NEW;
    END IF;
    IF OLD.statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB', 'PROPOSEE')
       AND NEW.statut = 'REFUSEE' THEN
      NEW.message := OLD.message;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Transition de statut candidature non autorisée: % → %', OLD.statut, NEW.statut;
  END IF;

  IF auth.uid() = OLD.soignant_id THEN
    IF NEW.mission_id IS DISTINCT FROM OLD.mission_id
       OR NEW.soignant_id IS DISTINCT FROM OLD.soignant_id THEN
      RAISE EXCEPTION 'Modification interdite';
    END IF;
    IF NEW.statut IS DISTINCT FROM OLD.statut THEN
      IF OLD.statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB')
         AND NEW.statut = 'ANNULEE' THEN
        RETURN NEW;
      ELSIF OLD.statut = 'ACCEPTEE'
            AND NEW.statut = 'ANNULEE'
            AND COALESCE(current_setting('jolene.annulation_soignant_ctx', true), '') = 'true' THEN
        RETURN NEW;
      ELSE
        RAISE EXCEPTION 'Vous ne pouvez pas modifier le statut de votre candidature (% → %)',
          OLD.statut, NEW.statut;
      END IF;
    END IF;
    IF NEW.message IS DISTINCT FROM OLD.message AND OLD.statut <> 'EN_ATTENTE' THEN
      RAISE EXCEPTION 'Vous ne pouvez plus modifier votre message';
    END IF;
    NEW.motif_refus := OLD.motif_refus;
    NEW.traite_le := OLD.traite_le;
    RETURN NEW;
  END IF;

  IF public.mon_etablissement_id() IS NOT NULL THEN
    IF NEW.mission_id IS DISTINCT FROM OLD.mission_id
       OR NEW.soignant_id IS DISTINCT FROM OLD.soignant_id THEN
      RAISE EXCEPTION 'Modification interdite';
    END IF;
    IF NEW.statut IS DISTINCT FROM OLD.statut
       AND NOT (
         (OLD.statut = 'EN_ATTENTE' AND NEW.statut IN ('ACCEPTEE', 'REFUSEE'))
         OR (OLD.statut = 'EN_ATTENTE_VALIDATION_ETAB' AND NEW.statut IN ('ACCEPTEE', 'REFUSEE'))
         OR (OLD.statut = 'PROPOSEE' AND NEW.statut IN ('ACCEPTEE', 'REFUSEE', 'EXPIREE'))
       ) THEN
      RAISE EXCEPTION 'Transition de statut candidature non autorisée: % → %', OLD.statut, NEW.statut;
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Accès refusé à cette candidature';
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_proposer_mission_soignant(p_mission_id uuid, p_soignant_id uuid, p_choix_contrat text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_mission record;
  v_soignant record;
  v_resolution jsonb;
  v_choix text;
  v_candidature_id uuid;
  v_candidature_statut text;
BEGIN
  SELECT * INTO v_mission FROM public.missions WHERE id = p_mission_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Mission introuvable'); END IF;
  IF NOT public.est_admin()
     AND v_mission.etablissement_id IS DISTINCT FROM public.mon_etablissement_id() THEN
    RETURN jsonb_build_object('error', 'Accès refusé');
  END IF;
  IF v_mission.statut <> 'OUVERTE' THEN
    RETURN jsonb_build_object('error', 'La mission n’est plus ouverte');
  END IF;

  SELECT * INTO v_soignant
    FROM public.soignants
   WHERE id = p_soignant_id AND supprime_le IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Soignant introuvable'); END IF;
  IF NOT private.fn_compatibilite_profil_mission(
    p_soignant_id, v_mission.profession_requise, v_mission.specialite_medicale_requise,
    COALESCE(v_mission.accepte_non_specialises, true), v_mission.accepte_internes, v_mission.fin_le
  ) THEN
    RETURN jsonb_build_object(
      'error', 'Ce soignant n’est pas compatible avec la profession requise par la mission (' ||
        v_mission.profession_requise::text || ').'
    );
  END IF;
  IF public.fn_est_exclu(p_soignant_id, v_mission.etablissement_id) THEN
    RETURN jsonb_build_object('error', 'Ce soignant est dans votre liste d’exclusions.');
  END IF;

  v_resolution := public.fn_resoudre_contrat_mission(
    p_mission_id, p_soignant_id, p_choix_contrat
  );
  IF COALESCE((v_resolution->>'ok')::boolean, false) IS NOT TRUE THEN
    RETURN v_resolution - 'ok';
  END IF;
  v_choix := v_resolution->>'contrat';
  IF NOT public.fn_documents_ok_pour_mission(p_soignant_id, v_choix) THEN
    RETURN jsonb_build_object(
      'error', 'Ce soignant n’a pas encore les documents validés pour une mission ' || lower(v_choix) || '.',
      'documents_requis_pour', v_choix
    );
  END IF;

  UPDATE public.candidatures
     SET statut = 'EXPIREE', traite_le = now()
   WHERE mission_id = p_mission_id
     AND soignant_id = p_soignant_id
     AND statut = 'PROPOSEE'
     AND cree_le < now() - interval '2 hours';

  SELECT id, statut
    INTO v_candidature_id, v_candidature_statut
    FROM public.candidatures
   WHERE mission_id = p_mission_id
     AND soignant_id = p_soignant_id
   FOR UPDATE;

  IF FOUND AND v_candidature_statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB', 'PROPOSEE', 'ACCEPTEE') THEN
    RETURN jsonb_build_object('error', 'Cette mission a déjà été proposée à ce soignant.');
  END IF;

  IF v_candidature_id IS NULL THEN
    INSERT INTO public.candidatures(
      mission_id, soignant_id, statut, type_contrat_choisi
    ) VALUES (
      p_mission_id, p_soignant_id, 'PROPOSEE', v_choix
    ) RETURNING id INTO v_candidature_id;
  ELSE
    PERFORM set_config(
      'jolene.candidature_reactivation_ctx',
      p_mission_id::text || ':' || p_soignant_id::text,
      true
    );
    UPDATE public.candidatures
       SET statut = 'PROPOSEE',
           type_contrat_choisi = v_choix,
           traite_le = NULL,
           motif_refus = NULL,
           cree_le = now()
     WHERE id = v_candidature_id;
    PERFORM set_config('jolene.candidature_reactivation_ctx', '', true);
  END IF;

  PERFORM public.fn_ecrire_audit_safe(
    p_acteur_id := auth.uid(),
    p_type_acteur := CASE WHEN public.est_admin() THEN 'ADMIN' ELSE 'ADMIN_ETABLISSEMENT' END,
    p_action := 'MISSION_PROPOSEE_SOIGNANT',
    p_type_ressource := 'candidature',
    p_id_ressource := v_candidature_id,
    p_details := jsonb_build_object(
      'mission_id', p_mission_id,
      'soignant_id', p_soignant_id,
      'profession_requise', v_mission.profession_requise::text,
      'type_contrat_choisi', v_choix,
      'reactivation', v_candidature_statut IS NOT NULL
    )
  );

  INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
  VALUES (
    p_soignant_id, 'CANDIDATURE_PROPOSEE', 'Mission proposée',
    'Un établissement vous propose la mission « ' || public.fn_html_escape(v_mission.intitule) ||
      ' » en ' || lower(v_choix) || '.',
    '/soignant/missions/' || p_mission_id, 'SOIGNANT'
  );

  RETURN jsonb_build_object(
    'success', true,
    'candidature_id', v_candidature_id,
    'choix_persiste', v_choix,
    'profession_requise', v_mission.profession_requise::text,
    'reactivation', v_candidature_statut IS NOT NULL
  );
END;
$function$;

UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE (i.signature, p.oid) IN (
         ('fn_proposer_mission_soignant(uuid,uuid,text)', pg_catalog.to_regprocedure('public.fn_proposer_mission_soignant(uuid,uuid,text)')::oid),
         ('fn_protect_candidature_statut()', pg_catalog.to_regprocedure('public.fn_protect_candidature_statut()')::oid))
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);

-- fn_creer_mission_multi_jours_v3 : définition relue en production le 17/12/2026 (SECURITY INVOKER, hors inventaire).
CREATE OR REPLACE FUNCTION public.fn_creer_mission_multi_jours_v3(p_intitule text, p_description text, p_profession_requise type_profession, p_service text, p_taux_horaire_base numeric, p_est_urgente boolean, p_niveau_urgence integer, p_mode_attribution text, p_specialite_medicale_requise text, p_accepte_non_specialises boolean, p_creneaux jsonb, p_type_contrat_recherche text, p_mode_remuneration text, p_retrocession_pct numeric, p_nature_tva_prestation text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  v_resultat jsonb;
  v_mission_id uuid;
  v_nature_effective text;
  v_statut_tva_effectif text;
BEGIN
  IF p_type_contrat_recherche IN ('LIBERAL', 'TOUS')
     AND (
       p_nature_tva_prestation IS NULL
       OR p_nature_tva_prestation NOT IN (
       'SOIN_THERAPEUTIQUE_EXONERE',
       'PRESTATION_TAXABLE'
       )
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false,
      'error', 'Indiquez la nature TVA prévue de la prestation libérale.'
    );
  END IF;

  v_resultat := public.fn_creer_mission_multi_jours_v2(
    p_intitule,
    p_description,
    p_profession_requise,
    p_service,
    p_taux_horaire_base,
    p_est_urgente,
    p_niveau_urgence,
    p_mode_attribution,
    p_specialite_medicale_requise,
    p_accepte_non_specialises,
    p_creneaux,
    p_type_contrat_recherche,
    p_mode_remuneration,
    p_retrocession_pct
  );
  IF COALESCE((v_resultat->>'success')::boolean, false) IS NOT TRUE THEN
    RETURN v_resultat;
  END IF;

  v_mission_id := (v_resultat->>'mission_id')::uuid;
  PERFORM pg_catalog.set_config('jolene.tva_mission_managed', 'true', true);
  UPDATE public.missions
  SET
    nature_tva_prestation = CASE
      WHEN type_contrat_recherche::text = 'SALARIE' THEN NULL
      ELSE p_nature_tva_prestation
    END,
    nature_tva_declaree_par = CASE
      WHEN type_contrat_recherche::text = 'SALARIE' THEN NULL
      ELSE (SELECT auth.uid())
    END,
    nature_tva_declaree_le = CASE
      WHEN type_contrat_recherche::text = 'SALARIE' THEN NULL
      ELSE pg_catalog.now()
    END,
    statut_validation_tva = CASE
      WHEN type_contrat_recherche::text = 'SALARIE' THEN 'NON_REQUISE'
      ELSE 'A_CONFIRMER'
    END
  WHERE id = v_mission_id
  RETURNING nature_tva_prestation, statut_validation_tva
  INTO v_nature_effective, v_statut_tva_effectif;

  RETURN v_resultat || pg_catalog.jsonb_build_object(
    'nature_tva_prestation', v_nature_effective,
    'statut_validation_tva', v_statut_tva_effectif
  );
END;
$function$;
DELETE FROM private.security_definer_inventory WHERE signature = 'fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)';

-- Tâche planifiée nettoyage-rate-limits : définition relue en production le 17/12/2026.
DO $nettoyage_rate_limits_retour$
DECLARE
  v_job record;
  v_jobid bigint;
  v_actif boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_cron') THEN
    RETURN;
  END IF;
  SELECT pg_catalog.bool_or(j.active) INTO v_actif FROM cron.job j WHERE j.jobname = 'nettoyage-rate-limits';
  FOR v_job IN SELECT j.jobid FROM cron.job j WHERE j.jobname = 'nettoyage-rate-limits' LOOP
    PERFORM cron.unschedule(v_job.jobid);
  END LOOP;
  v_jobid := cron.schedule('nettoyage-rate-limits', '15 * * * *',
    $job$DELETE FROM rate_limits WHERE premiere_tentative < NOW() - INTERVAL '2 hours'$job$);
  PERFORM cron.alter_job(job_id := v_jobid, active := COALESCE(v_actif, true));
END
$nettoyage_rate_limits_retour$;
