CREATE OR REPLACE FUNCTION public.fn_trg_auto_notify_mission_urgente()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_etab record;
  v_count integer := 0;
  v_soignant record;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
  v_should_fire boolean := false;
  v_corps text;
  v_notification_id uuid;
BEGIN
  IF TG_OP = 'INSERT'
     AND COALESCE(NEW.est_urgente, false)
     AND NEW.statut = 'OUVERTE' THEN
    v_should_fire := true;
  ELSIF TG_OP = 'UPDATE'
        AND COALESCE(NEW.est_urgente, false)
        AND NEW.statut = 'OUVERTE'
        AND (
          COALESCE(OLD.est_urgente, false)
            IS DISTINCT FROM COALESCE(NEW.est_urgente, false)
          OR (OLD.statut = 'ASSIGNEE' AND NEW.statut = 'OUVERTE')
        ) THEN
    v_should_fire := true;
  END IF;
  IF NOT v_should_fire THEN
    RETURN NEW;
  END IF;

  SELECT
    e.id,
    e.nom,
    e.adresse_lat,
    e.adresse_lng,
    e.adresse_ville,
    e.est_compte_test
    INTO v_etab
    FROM public.etablissements e
   WHERE e.id = NEW.etablissement_id;

  -- La garde précède même la notification in-app. Une mission de recette ne
  -- contacte jamais un soignant réel et n'altère aucune statistique d'envoi.
  IF v_etab.id IS NULL
     OR v_etab.est_compte_test IS DISTINCT FROM false THEN
    RETURN NEW;
  END IF;

  BEGIN
    v_token := (
      SELECT decrypted_secret
        FROM vault.decrypted_secrets
       WHERE name = 'service_role_key'
       LIMIT 1
    );
  EXCEPTION WHEN OTHERS THEN
    v_token := NULL;
  END;
  IF COALESCE(current_setting('app.test_mode', true), '') = 'true' THEN
    v_token := NULL;
  END IF;

  FOR v_soignant IN
    SELECT
      s.id,
      s.email,
      s.prenom,
      s.telephone,
      COALESCE(s.pool_urgence_sms_opt_in, false) AS sms_opt_in,
      CASE
        WHEN v_etab.adresse_lat IS NOT NULL
         AND s.adresse_lat IS NOT NULL THEN
          6371 * 2 * asin(sqrt(
            power(
              sin(radians(s.adresse_lat - v_etab.adresse_lat) / 2),
              2
            )
            + cos(radians(v_etab.adresse_lat))
              * cos(radians(s.adresse_lat))
              * power(
                sin(radians(s.adresse_lng - v_etab.adresse_lng) / 2),
                2
              )
          ))
        ELSE NULL
      END AS distance_km
    FROM public.soignants s
    WHERE s.est_compte_test IS FALSE
      AND COALESCE(s.disponible_urgence, false)
      AND public.fn_soignant_eligible_mission(s.id, NEW.id, true)
      AND NOT public.fn_est_exclu(s.id, NEW.etablissement_id)
      AND NOT EXISTS (
        SELECT 1
          FROM public.candidatures c
         WHERE c.mission_id = NEW.id
           AND c.soignant_id = s.id
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.missions m2
         WHERE m2.soignant_assigne_id = s.id
           AND m2.id <> NEW.id
           AND m2.statut IN ('ASSIGNEE', 'EN_COURS')
           AND m2.debut_le < NEW.fin_le
           AND m2.fin_le > NEW.debut_le
      )
      AND (
        v_etab.adresse_lat IS NULL
        OR s.adresse_lat IS NULL
        OR 6371 * 2 * asin(sqrt(
          power(
            sin(radians(s.adresse_lat - v_etab.adresse_lat) / 2),
            2
          )
          + cos(radians(v_etab.adresse_lat))
            * cos(radians(s.adresse_lat))
            * power(
              sin(radians(s.adresse_lng - v_etab.adresse_lng) / 2),
              2
            )
        )) <= COALESCE(s.urgence_rayon_km, 30)
      )
    ORDER BY
      distance_km ASC NULLS LAST,
      COALESCE(s.score_fiabilite, 0) DESC
  LOOP
    v_corps :=
      'Mission '
      || COALESCE(NEW.intitule, NEW.profession_requise::text)
      || ' à '
      || COALESCE(v_etab.adresse_ville, 'votre zone')
      || CASE
        WHEN v_soignant.distance_km IS NOT NULL THEN
          ' (' || round(v_soignant.distance_km::numeric, 1) || ' km)'
        ELSE ''
      END
      || ' · '
      || COALESCE(NEW.taux_horaire_base::text, '?')
      || '€/h. Acceptez en 1 clic.';

    INSERT INTO public.notifications (
      destinataire_id,
      type_destinataire,
      type,
      titre,
      corps,
      lien,
      type_ressource,
      id_ressource
    ) VALUES (
      v_soignant.id,
      'SOIGNANT',
      'MISSION_URGENTE',
      '🚨 Mission urgente près de chez vous',
      v_corps,
      '/soignant/pool-urgence',
      'mission',
      NEW.id
    )
    RETURNING id INTO v_notification_id;

    IF v_token IS NOT NULL THEN
      BEGIN
        PERFORM net.http_post(
          url := v_url || '/functions/v1/send-push',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'Authorization', 'Bearer ' || v_token
          ),
          body := jsonb_build_object(
            'destinataire_id', v_soignant.id,
            'type_evenement', 'MISSION_URGENTE',
            'titre', '🚨 Mission urgente près de chez vous',
            'corps', v_corps,
            'idempotency_key',
              'mission-urgente.push.' || v_notification_id::text,
            'data', jsonb_build_object(
              'mission_id', NEW.id,
              'notification_id', v_notification_id,
              'lien', '/soignant/pool-urgence'
            )
          )
        );
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;

      BEGIN
        PERFORM net.http_post(
          url := v_url || '/functions/v1/send-email',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'Authorization', 'Bearer ' || v_token
          ),
          body := jsonb_build_object(
            'type', 'MISSION_URGENTE_POOL',
            'destinataire_id', v_soignant.id,
            'idempotency_key',
              'mission-urgente.email.' || v_notification_id::text,
            'data', jsonb_build_object(
              'prenom', v_soignant.prenom,
              'mission_id', NEW.id,
              'notification_id', v_notification_id,
              'mission_intitule', NEW.intitule,
              'profession', NEW.profession_requise::text,
              'ville', v_etab.adresse_ville,
              'distance_km', v_soignant.distance_km,
              'taux_horaire', NEW.taux_horaire_base,
              'debut_le', NEW.debut_le
            )
          )
        );
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;

      IF v_soignant.sms_opt_in
         AND COALESCE(v_soignant.telephone, '') <> '' THEN
        BEGIN
          PERFORM net.http_post(
            url := v_url || '/functions/v1/send-sms',
            headers := jsonb_build_object(
              'Content-Type', 'application/json',
              'Authorization', 'Bearer ' || v_token
            ),
            body := jsonb_build_object(
              'destinataire_id', v_soignant.id,
              'telephone', v_soignant.telephone,
              'type', 'MISSION_URGENTE',
              'prefix_type', 'MISSION_URGENTE',
              'idempotency_key',
                'mission-urgente.sms.' || v_notification_id::text,
              'data', jsonb_build_object(
                'mission_id', NEW.id,
                'notification_id', v_notification_id
              ),
              'message',
                'URGENT - Mission '
                || COALESCE(NEW.profession_requise::text, '')
                || ' '
                || COALESCE(v_etab.adresse_ville, '')
                || ' '
                || to_char(
                  NEW.debut_le AT TIME ZONE 'Europe/Paris',
                  'DD/MM HH24h'
                )
                || ' - '
                || COALESCE(NEW.taux_horaire_base::text, '?')
                || '€/h - Acceptez sur jolene.app/pool-urgence'
            )
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END IF;
    END IF;

    v_count := v_count + 1;
  END LOOP;

  IF v_count > 0 THEN
    PERFORM public.fn_ecrire_audit_safe(
      p_acteur_id := NEW.etablissement_id,
      p_type_acteur := 'SYSTEME',
      p_action := 'POOL_URGENCE_NOTIFICATIONS_ENVOYEES',
      p_type_ressource := 'mission',
      p_id_ressource := NEW.id,
      p_details := jsonb_build_object(
        'count', v_count,
        'mission_intitule', NEW.intitule,
        'event', TG_OP,
        'filtre', 'fn_soignant_eligible_mission',
        'canaux',
          jsonb_build_array('in_app', 'push', 'email', 'sms_opt_in')
      )
    );
  END IF;
  RETURN NEW;
END;
$function$
