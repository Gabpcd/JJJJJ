-- Retour arrière de la migration 20261220103000_candidatures_decisions_serveur.sql : corps de départ des trois
-- fonctions (fn_protect_candidature_statut et fn_etab_valider_acceptation_urgence de la migration 20261220100000,
-- fn_traiter_candidature relue en production le 18/12/2026) et empreintes de l'inventaire.
-- À exécuter d'un bloc, après relecture, par le chemin de déploiement habituel.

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
    IF OLD.statut IN ('REFUSEE', 'EXPIREE')
       AND NEW.statut = 'PROPOSEE' THEN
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
       ) THEN
      RAISE EXCEPTION 'Transition de statut candidature non autorisée: % → %', OLD.statut, NEW.statut;
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Accès refusé à cette candidature';
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_traiter_candidature(p_candidature_id uuid, p_decision text, p_motif text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_candidature public.candidatures%ROWTYPE;
  v_mission public.missions%ROWTYPE;
  v_mission_id uuid;
  v_result jsonb;
  v_notification jsonb;
BEGIN
  IF p_decision IS NULL
     OR p_decision NOT IN ('ACCEPTEE', 'REFUSEE') THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Décision invalide');
  END IF;

  -- Ordre global de verrouillage : mission avant candidature. Deux candidats
  -- traités simultanément pour la même mission ne peuvent ainsi pas former le
  -- cycle candidature A -> mission -> candidature B.
  SELECT c.mission_id INTO v_mission_id
  FROM public.candidatures c
  WHERE c.id = p_candidature_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Candidature introuvable');
  END IF;

  SELECT mi.* INTO v_mission
  FROM public.missions mi
  WHERE mi.id = v_mission_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Mission introuvable');
  END IF;

  SELECT c.* INTO v_candidature
  FROM public.candidatures c
  WHERE c.id = p_candidature_id
    AND c.mission_id = v_mission_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Candidature introuvable');
  END IF;
  IF public.fn_a_permission_etablissement(
       'candidatures',
       v_mission.etablissement_id
     ) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Non autorisé');
  END IF;
  IF v_candidature.statut::text NOT IN (
    'EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB'
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'error', 'Cette candidature a déjà été traitée.'
    );
  END IF;

  IF p_decision = 'REFUSEE' THEN
    UPDATE public.candidatures
    SET statut = 'REFUSEE', motif_refus = p_motif,
        traite_le = pg_catalog.now()
    WHERE id = p_candidature_id;

    INSERT INTO public.notifications (
      destinataire_id, type, titre, corps, lien, type_destinataire
    ) VALUES (
      v_candidature.soignant_id,
      'CANDIDATURE_REFUSEE',
      'Candidature non retenue',
      'Votre candidature pour « ' || v_mission.intitule ||
        ' » n''a pas été retenue.' ||
        CASE WHEN p_motif IS NOT NULL
          THEN ' Motif : ' || p_motif
          ELSE ''
        END,
      '/soignant/missions',
      'SOIGNANT'
    );
    RETURN pg_catalog.jsonb_build_object('success', true);
  END IF;

  v_result := public.fn_finaliser_attribution_mission(
    v_candidature.mission_id,
    v_candidature.soignant_id,
    v_candidature.type_contrat_choisi
  );
  IF COALESCE((v_result->>'success')::boolean, false) IS NOT TRUE THEN
    IF v_result->>'documents_requis_pour' IS NOT NULL THEN
      INSERT INTO public.notifications (
        destinataire_id, type, titre, corps, lien, type_destinataire
      )
      SELECT
        v_candidature.soignant_id,
        'RAPPEL_DOCUMENTS',
        'Un établissement veut accepter votre candidature',
        'Complétez les documents requis pour la mission ' ||
          pg_catalog.lower(v_result->>'documents_requis_pour') ||
          ' afin de finaliser votre contrat.',
        '/soignant/mes-documents',
        'SOIGNANT'
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.notifications n
        WHERE n.destinataire_id = v_candidature.soignant_id
          AND n.type = 'RAPPEL_DOCUMENTS'
          AND n.cree_le > pg_catalog.now() - interval '6 hours'
      );
    END IF;
    RETURN v_result;
  END IF;

  UPDATE public.candidatures
  SET statut = 'ACCEPTEE', traite_le = pg_catalog.now()
  WHERE id = p_candidature_id;
  UPDATE public.candidatures
  SET statut = 'REFUSEE',
      motif_refus = 'Un autre candidat a été sélectionné',
      traite_le = pg_catalog.now()
  WHERE mission_id = v_candidature.mission_id
    AND id <> p_candidature_id
    AND statut::text IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB');

  v_notification := public.fn_notifier_candidature_acceptee(
    v_candidature.mission_id,
    v_candidature.soignant_id,
    'Candidature acceptée',
    'Votre candidature pour « ' || v_mission.intitule ||
      ' » a été acceptée. Signez votre contrat.'
  );
  IF COALESCE((v_notification->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Notification d''acceptation impossible : %',
      COALESCE(v_notification->>'error', 'erreur inconnue');
  END IF;

  IF v_result->>'choix_applique' = 'LIBERAL'
     AND NOT COALESCE((
       SELECT s.mandat_facturation_signe
       FROM public.soignants s
       WHERE s.id = v_candidature.soignant_id
     ), false) THEN
    INSERT INTO public.notifications (
      destinataire_id, type, titre, corps, lien, type_destinataire
    ) VALUES (
      v_candidature.soignant_id,
      'CONTRAT_A_SIGNER',
      '✍️ Signez votre mandat de facturation',
      'Votre mission « ' || v_mission.intitule ||
        ' » est confirmée en libéral. Signez le mandat avant son démarrage.',
      '/soignant/mandat-facturation',
      'SOIGNANT'
    );
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_etab_valider_acceptation_urgence(p_candidature_id uuid, p_action text, p_motif_refus text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_etab_id UUID;
  v_cand RECORD;
  v_attribution jsonb;
  v_message text;
  v_operation uuid;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non authentifié');
  END IF;

  IF p_action NOT IN ('VALIDER', 'REFUSER') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Action invalide (VALIDER ou REFUSER)');
  END IF;

  IF NOT est_admin() THEN
    v_etab_id := mon_etablissement_id();
    IF v_etab_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Accès refusé');
    END IF;
  END IF;

  SELECT c.*, m.etablissement_id, m.statut AS mission_statut, m.intitule AS mission_intitule,
         m.type_contrat_recherche::text AS mission_type_contrat_recherche
  INTO v_cand
  FROM candidatures c
  JOIN missions m ON m.id = c.mission_id
  WHERE c.id = p_candidature_id;

  IF v_cand IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Candidature introuvable');
  END IF;

  IF NOT est_admin() AND v_cand.etablissement_id <> v_etab_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cette candidature n''appartient pas à votre étab');
  END IF;

  IF v_cand.statut <> 'EN_ATTENTE_VALIDATION_ETAB' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Candidature déjà traitée (statut: ' || v_cand.statut || ')');
  END IF;

  IF p_action = 'VALIDER' THEN
    IF v_cand.mission_statut <> 'OUVERTE' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Mission n''est plus disponible');
    END IF;

    -- Régime choisi par le soignant à l'acceptation ; mission « au choix » sans choix enregistré : refus, rien n'est écrit.
    IF v_cand.type_contrat_choisi IS NULL AND upper(COALESCE(v_cand.mission_type_contrat_recherche, '')) = 'TOUS' THEN
      RETURN jsonb_build_object('success', false, 'code', 'CHOIX_CONTRAT_ABSENT',
        'error', 'Le régime choisi par le soignant (salarié ou libéral) n''est pas enregistré pour cette acceptation : elle ne peut pas être validée.');
    END IF;

    -- Attribution par le seul écrivain du régime ; un refus n'écrit rien.
    BEGIN
      v_attribution := public.fn_finaliser_attribution_mission(
        v_cand.mission_id, v_cand.soignant_id, v_cand.type_contrat_choisi
      );
    EXCEPTION WHEN check_violation OR raise_exception THEN
      GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT;
      RETURN jsonb_build_object('success', false, 'error', v_message);
    END;
    IF COALESCE((v_attribution->>'success')::boolean, false) IS NOT TRUE THEN
      RETURN jsonb_build_object('success', false)
        || (COALESCE(v_attribution, '{}'::jsonb) - 'success')
        || jsonb_build_object('error', COALESCE(v_attribution->>'error', 'Attribution impossible'));
    END IF;

    UPDATE candidatures
    SET statut = 'ACCEPTEE', traite_le = NOW()
    WHERE id = p_candidature_id;

    -- Autres candidatures et propositions de la mission refusées par le contexte de transition canonique,
    -- limité à ces lignes et à cette transaction.
    v_operation := gen_random_uuid();
    INSERT INTO private.candidature_transition_context
      (operation_id, backend_pid, transaction_id, candidature_id, mission_id, allowed_status)
    SELECT v_operation, pg_backend_pid(), txid_current(), c.id, c.mission_id, 'REFUSEE'
      FROM candidatures c
     WHERE c.mission_id = v_cand.mission_id
       AND c.id <> p_candidature_id
       AND c.statut IN ('EN_ATTENTE','EN_ATTENTE_VALIDATION_ETAB','PROPOSEE');
    UPDATE candidatures
    SET statut = 'REFUSEE', traite_le = NOW(),
        motif_refus = COALESCE(motif_refus, 'Mission attribuée à un autre soignant')
    WHERE mission_id = v_cand.mission_id
      AND id <> p_candidature_id
      AND statut IN ('EN_ATTENTE','EN_ATTENTE_VALIDATION_ETAB','PROPOSEE');
    DELETE FROM private.candidature_transition_context WHERE operation_id = v_operation;

    INSERT INTO notifications (destinataire_id, type_destinataire, type, titre, corps, lien, type_ressource, id_ressource)
    VALUES (
      v_cand.soignant_id, 'SOIGNANT', 'MISSION_ASSIGNEE',
      '✅ Mission urgente confirmée',
      'L''établissement a validé votre acceptation. Mission "' || v_cand.mission_intitule || '" assignée.',
      '/soignant/missions/' || v_cand.mission_id::text,
      'mission', v_cand.mission_id
    );

    PERFORM public.fn_ecrire_audit_safe(
      p_acteur_id := v_uid,
      p_type_acteur := 'ADMIN_ETABLISSEMENT',
      p_action := 'POOL_URGENCE_VALIDATION_ETAB',
      p_type_ressource := 'candidature',
      p_id_ressource := p_candidature_id,
      p_details := jsonb_build_object('mission_id', v_cand.mission_id, 'soignant_id', v_cand.soignant_id)
    );

    RETURN jsonb_build_object('success', true, 'action', 'VALIDER', 'mission_id', v_cand.mission_id);
  ELSE
    UPDATE candidatures
    SET statut = 'REFUSEE', traite_le = NOW(),
        motif_refus = COALESCE(p_motif_refus, 'Candidature refusée par l''établissement')
    WHERE id = p_candidature_id;

    INSERT INTO notifications (destinataire_id, type_destinataire, type, titre, corps, lien, type_ressource, id_ressource)
    VALUES (
      v_cand.soignant_id, 'SOIGNANT', 'CANDIDATURE_REFUSEE',
      'Acceptation pool urgence refusée',
      'L''établissement a refusé votre acceptation. Motif : '
        || COALESCE(p_motif_refus, 'non précisé') || '.',
      '/soignant/pool-urgence',
      'candidature', p_candidature_id
    );

    PERFORM public.fn_ecrire_audit_safe(
      p_acteur_id := v_uid,
      p_type_acteur := 'ADMIN_ETABLISSEMENT',
      p_action := 'POOL_URGENCE_REFUS_ETAB',
      p_type_ressource := 'candidature',
      p_id_ressource := p_candidature_id,
      p_details := jsonb_build_object('mission_id', v_cand.mission_id, 'motif', p_motif_refus)
    );

    RETURN jsonb_build_object('success', true, 'action', 'REFUSER');
  END IF;
END;
$function$;

UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE (i.signature, p.oid) IN (
         ('fn_protect_candidature_statut()', pg_catalog.to_regprocedure('public.fn_protect_candidature_statut()')::oid),
         ('fn_etab_valider_acceptation_urgence(uuid,text,text)', pg_catalog.to_regprocedure('public.fn_etab_valider_acceptation_urgence(uuid,text,text)')::oid),
         ('fn_traiter_candidature(uuid,text,text)', pg_catalog.to_regprocedure('public.fn_traiter_candidature(uuid,text,text)')::oid))
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);
