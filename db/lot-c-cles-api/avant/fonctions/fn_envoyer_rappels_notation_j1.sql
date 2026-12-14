CREATE OR REPLACE FUNCTION public.fn_envoyer_rappels_notation_j1()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_url text;
  v_token text;
  v_dispatch record;
  v_request_id bigint;
  v_nouvelles integer := 0;
  v_enfilees integer := 0;
  v_echecs_enfilement integer := 0;
  v_controle jsonb;
BEGIN
  IF NOT (
    est_admin()
    OR COALESCE(
      current_setting('request.jwt.claim.role', true),
      ''
    ) = 'service_role'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Accès refusé');
  END IF;

  v_controle := private.fn_controler_rappels_notation_j1();

  INSERT INTO private.notation_email_dispatch (
    mission_id,
    sens,
    destinataire_id,
    idempotency_key
  )
  SELECT
    m.id,
    cible.sens::public.sens_notation,
    cible.destinataire_id,
    CASE cible.sens
      WHEN 'ETAB_VERS_SOIGNANT'
        THEN 'notation-j1:etab-vers-soignant:' || m.id::text
      ELSE 'notation-j1:soignant-vers-etab:' || m.id::text
    END
  FROM public.missions m
  JOIN public.etablissements e ON e.id = m.etablissement_id
  JOIN public.soignants s ON s.id = m.soignant_assigne_id
  CROSS JOIN LATERAL (
    VALUES
      ('ETAB_VERS_SOIGNANT', m.etablissement_id),
      ('SOIGNANT_VERS_ETAB', m.soignant_assigne_id)
  ) AS cible(sens, destinataire_id)
  WHERE m.statut = 'TERMINEE'
    AND m.fin_le >= now() - interval '48 hours'
    AND m.fin_le < now() - interval '24 hours'
    AND e.est_compte_test IS FALSE
    AND s.est_compte_test IS FALSE
    AND NOT EXISTS (
      SELECT 1
      FROM public.notations_missions n
      WHERE n.mission_id = m.id
        AND n.sens = cible.sens::public.sens_notation
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.notifications_notation_j1 j
      WHERE j.mission_id = m.id
        AND j.sens = cible.sens::public.sens_notation
    )
    AND public.fn_doit_notifier(
      cible.destinataire_id,
      'NOTATION_RAPPEL'::public.type_evenement_notification,
      'EMAIL'::public.canal_notification
    )
  ON CONFLICT (mission_id, sens) DO NOTHING;
  GET DIAGNOSTICS v_nouvelles = ROW_COUNT;

  -- Une notation déposée entre la réservation et l'envoi annule le rappel.
  UPDATE private.notation_email_dispatch q
  SET statut = 'ANNULE',
      modifie_le = now()
  WHERE q.statut IN ('A_ENVOYER', 'REESSAI')
    AND (
      EXISTS (
        SELECT 1
        FROM public.notations_missions n
        WHERE n.mission_id = q.mission_id
          AND n.sens = q.sens
      )
      OR NOT EXISTS (
        SELECT 1
        FROM public.missions m
        JOIN public.etablissements e ON e.id = m.etablissement_id
        JOIN public.soignants s ON s.id = m.soignant_assigne_id
        WHERE m.id = q.mission_id
          AND e.est_compte_test IS FALSE
          AND s.est_compte_test IS FALSE
      )
    );

  BEGIN
    SELECT NULLIF(btrim(ds.decrypted_secret), '')
    INTO v_url
    FROM vault.decrypted_secrets ds
    WHERE ds.name = 'supabase_url'
    LIMIT 1;
    v_token := public.fn_lire_secret_cron();
  EXCEPTION WHEN OTHERS THEN
    v_url := NULL;
    v_token := NULL;
  END;

  IF v_url IS NULL OR v_token IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Configuration email cron indisponible',
      'nouvelles', v_nouvelles,
      'controle', v_controle
    );
  END IF;

  FOR v_dispatch IN
    SELECT
      q.mission_id,
      q.sens,
      q.destinataire_id,
      q.idempotency_key,
      q.tentatives,
      m.intitule,
      m.fin_le
    FROM private.notation_email_dispatch q
    JOIN public.missions m ON m.id = q.mission_id
    JOIN public.etablissements e ON e.id = m.etablissement_id
    JOIN public.soignants s ON s.id = m.soignant_assigne_id
    WHERE q.statut IN ('A_ENVOYER', 'REESSAI')
      AND q.prochaine_tentative_le <= now()
      AND q.tentatives < 5
      AND e.est_compte_test IS FALSE
      AND s.est_compte_test IS FALSE
    ORDER BY q.prochaine_tentative_le, q.cree_le
    LIMIT 200
    FOR UPDATE OF q SKIP LOCKED
  LOOP
    BEGIN
      SELECT net.http_post(
        url := v_url || '/functions/v1/send-email',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || v_token
        ),
        body := jsonb_build_object(
          'type', CASE v_dispatch.sens
            WHEN 'ETAB_VERS_SOIGNANT'
              THEN 'RAPPEL_NOTATION_ETAB'
            ELSE 'RAPPEL_NOTATION_SOIGNANT'
          END,
          'destinataire_id', v_dispatch.destinataire_id,
          'idempotency_key', v_dispatch.idempotency_key,
          'data', jsonb_build_object(
            'mission_id', v_dispatch.mission_id,
            'mission_intitule', v_dispatch.intitule,
            'fin_le', v_dispatch.fin_le
          )
        ),
        timeout_milliseconds := 55000
      ) INTO v_request_id;

      UPDATE private.notation_email_dispatch
      SET statut = 'EN_ATTENTE',
          tentatives = tentatives + 1,
          request_id = v_request_id,
          demande_le = now(),
          statut_http = NULL,
          erreur_transport = NULL,
          modifie_le = now()
      WHERE mission_id = v_dispatch.mission_id
        AND sens = v_dispatch.sens;
      v_enfilees := v_enfilees + 1;
    EXCEPTION WHEN OTHERS THEN
      IF v_dispatch.tentatives >= 4 THEN
        UPDATE private.notation_email_dispatch
        SET statut = 'ECHEC',
            tentatives = 5,
            erreur_transport = left(SQLERRM, 500),
            modifie_le = now()
        WHERE mission_id = v_dispatch.mission_id
          AND sens = v_dispatch.sens;
        v_echecs_enfilement := v_echecs_enfilement + 1;

        BEGIN
          PERFORM public.fn_emettre_alerte_monitoring(
            'RAPPEL_NOTATION_ENQUEUE_FAILED',
            'CRITICAL',
            v_dispatch.mission_id::text || ':' || v_dispatch.sens::text,
            'Impossible de remettre le rappel notation dans pg_net après 5 tentatives',
            jsonb_build_object(
              'mission_id', v_dispatch.mission_id,
              'sens', v_dispatch.sens,
              'erreur', left(SQLERRM, 500)
            )
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      ELSE
        UPDATE private.notation_email_dispatch
        SET statut = 'REESSAI',
            tentatives = tentatives + 1,
            erreur_transport = left(SQLERRM, 500),
            prochaine_tentative_le = now() + interval '5 minutes',
            modifie_le = now()
        WHERE mission_id = v_dispatch.mission_id
          AND sens = v_dispatch.sens;
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'count_etab', COALESCE((v_controle->>'count_etab')::integer, 0),
    'count_soignant',
      COALESCE((v_controle->>'count_soignant')::integer, 0),
    'nouvelles', v_nouvelles,
    'enfilees', v_enfilees,
    'reessais_planifies',
      COALESCE((v_controle->>'reessais')::integer, 0),
    'echecs',
      COALESCE((v_controle->>'echecs')::integer, 0)
      + v_echecs_enfilement
  );
END;
$function$
