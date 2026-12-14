CREATE OR REPLACE FUNCTION public.fn_vagues_notification_urgentes()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_m record;
  v_s record;
  v_taille integer;
  v_envoyes integer := 0;
  v_missions integer := 0;
  v_nu_missions integer := 0;
  v_nu_envoyes integer := 0;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
  v_corps text;
  v_t1 integer := GREATEST(1, public.fn_param_num('vague_taille_1', 10)::integer);
  v_t2 integer := GREATEST(1, public.fn_param_num('vague_taille_2', 30)::integer);
  v_t3 integer := GREATEST(1, public.fn_param_num('vague_taille_3', 60)::integer);
  v_d2 integer := GREATEST(1, public.fn_param_num('vague_delai_2_min', 15)::integer);
  v_d3 integer := GREATEST(1, public.fn_param_num('vague_delai_3_min', 30)::integer);
  v_cap integer := GREATEST(1, public.fn_param_num('vague_cap_push_24h', 3)::integer);
  v_fenetre_h integer := GREATEST(1, public.fn_param_num('vague_fenetre_urgente_h', 48)::integer);
  v_nu_delai_h integer := GREATEST(1, public.fn_param_num('vague_non_urgente_delai_h', 4)::integer);
  v_nu_taille integer := GREATEST(1, public.fn_param_num('vague_non_urgente_taille', 20)::integer);
  v_nu_cap integer := GREATEST(1, public.fn_param_num('vague_non_urgente_cap_24h', 2)::integer);
BEGIN
  BEGIN
    v_token := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1);
  EXCEPTION WHEN OTHERS THEN v_token := NULL;
  END;

  FOR v_m IN
    SELECT m.id, m.intitule, m.taux_horaire_base, m.debut_le, m.cree_le,
           m.etablissement_id, e.adresse_ville AS etab_ville,
           e.adresse_lat AS etab_lat, e.adresse_lng AS etab_lng
    FROM public.missions m
    JOIN public.etablissements e ON e.id = m.etablissement_id
    WHERE m.statut = 'OUVERTE'
      AND m.est_urgente
      AND m.remplacement_de_mission_id IS NULL
      AND m.debut_le BETWEEN now() AND now() + make_interval(hours => v_fenetre_h)
      AND m.intitule NOT LIKE '[%'
      AND NOT EXISTS (SELECT 1 FROM public.candidatures c WHERE c.mission_id = m.id)
  LOOP
    v_missions := v_missions + 1;
    v_taille := CASE
      WHEN v_m.cree_le > now() - make_interval(mins => v_d2) THEN v_t1
      WHEN v_m.cree_le > now() - make_interval(mins => v_d3) THEN v_t2
      ELSE v_t3
    END;
    v_corps := public.fn_html_escape(v_m.intitule) || ' — ' || COALESCE(v_m.etab_ville, '') ||
      ', débute le ' || to_char(v_m.debut_le AT TIME ZONE 'Europe/Paris', 'DD/MM à HH24:MI') ||
      ' à ' || COALESCE(v_m.taux_horaire_base::text, '?') || ' €/h.';

    FOR v_s IN
      SELECT s.id AS soignant_id
      FROM public.soignants s
      LEFT JOIN public.matching_scores ms ON ms.soignant_id = s.id AND ms.mission_id = v_m.id
      WHERE public.fn_soignant_eligible_mission(s.id, v_m.id, true)
        AND NOT public.fn_est_exclu(s.id, v_m.etablissement_id)
        AND NOT EXISTS (SELECT 1 FROM public.swipes sw WHERE sw.mission_id = v_m.id AND sw.soignant_id = s.id)
        AND (s.adresse_lat IS NULL OR v_m.etab_lat IS NULL
             OR public.fn_haversine_distance_m(s.adresse_lat, s.adresse_lng, v_m.etab_lat, v_m.etab_lng)
                <= COALESCE(s.rayon_deplacement_km, 50) * 1000)
        AND NOT EXISTS (
          SELECT 1 FROM public.notifications n
          WHERE n.destinataire_id = s.id AND n.type = 'MISSION_URGENTE'
            AND n.lien = '/soignant/missions/' || v_m.id
        )
        AND (
          SELECT count(*) FROM public.notifications n2
          WHERE n2.destinataire_id = s.id AND n2.type = 'MISSION_URGENTE'
            AND n2.cree_le > now() - interval '24 hours'
        ) < v_cap
      ORDER BY COALESCE(ms.score_global, 0) DESC,
        public.fn_haversine_distance_m(
          COALESCE(s.adresse_lat, 0), COALESCE(s.adresse_lng, 0),
          COALESCE(v_m.etab_lat, 0), COALESCE(v_m.etab_lng, 0)
        ) ASC
      LIMIT v_taille
    LOOP
      INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
      VALUES (
        v_s.soignant_id, 'MISSION_URGENTE', '⚡ Mission urgente sélectionnée pour vous',
        v_corps, '/soignant/missions/' || v_m.id, 'SOIGNANT'
      );
      IF v_token IS NOT NULL THEN
        BEGIN
          PERFORM net.http_post(
            url := v_url || '/functions/v1/send-push',
            headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_token),
            body := jsonb_build_object(
              'destinataire_id', v_s.soignant_id,
              'type_evenement', 'MISSION_URGENTE',
              'titre', '⚡ Mission urgente sélectionnée pour vous',
              'corps', v_corps,
              'data', jsonb_build_object('mission_id', v_m.id, 'lien', '/soignant/missions/' || v_m.id)
            )
          );
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END IF;
      v_envoyes := v_envoyes + 1;
    END LOOP;
  END LOOP;

  FOR v_m IN
    SELECT m.id, m.intitule, m.taux_horaire_base, m.debut_le, m.etablissement_id,
           e.adresse_ville AS etab_ville, e.adresse_lat AS etab_lat, e.adresse_lng AS etab_lng
    FROM public.missions m
    JOIN public.etablissements e ON e.id = m.etablissement_id
    WHERE m.statut = 'OUVERTE'
      AND NOT m.est_urgente
      AND m.remplacement_de_mission_id IS NULL
      AND m.cree_le < now() - make_interval(hours => v_nu_delai_h)
      AND m.debut_le > now()
      AND m.intitule NOT LIKE '[%'
      AND NOT EXISTS (SELECT 1 FROM public.candidatures c WHERE c.mission_id = m.id)
      AND NOT EXISTS (
        SELECT 1 FROM public.notifications n
        WHERE n.type = 'MISSION_A_POURVOIR' AND n.lien = '/soignant/missions/' || m.id
      )
  LOOP
    v_nu_missions := v_nu_missions + 1;
    v_corps := public.fn_html_escape(v_m.intitule) || ' — ' || COALESCE(v_m.etab_ville, '') ||
      ', débute le ' || to_char(v_m.debut_le AT TIME ZONE 'Europe/Paris', 'DD/MM à HH24:MI') ||
      ' à ' || COALESCE(v_m.taux_horaire_base::text, '?') || ' €/h. Personne n''a encore postulé.';

    FOR v_s IN
      SELECT s.id AS soignant_id
      FROM public.soignants s
      LEFT JOIN public.matching_scores ms ON ms.soignant_id = s.id AND ms.mission_id = v_m.id
      WHERE public.fn_soignant_eligible_mission(s.id, v_m.id, true)
        AND NOT public.fn_est_exclu(s.id, v_m.etablissement_id)
        AND NOT EXISTS (SELECT 1 FROM public.swipes sw WHERE sw.mission_id = v_m.id AND sw.soignant_id = s.id)
        AND (s.adresse_lat IS NULL OR v_m.etab_lat IS NULL
             OR public.fn_haversine_distance_m(s.adresse_lat, s.adresse_lng, v_m.etab_lat, v_m.etab_lng)
                <= COALESCE(s.rayon_deplacement_km, 50) * 1000)
        AND (
          SELECT count(*) FROM public.notifications n2
          WHERE n2.destinataire_id = s.id AND n2.type = 'MISSION_A_POURVOIR'
            AND n2.cree_le > now() - interval '24 hours'
        ) < v_nu_cap
      ORDER BY COALESCE(ms.score_global, 0) DESC
      LIMIT v_nu_taille
    LOOP
      INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
      VALUES (
        v_s.soignant_id, 'MISSION_A_POURVOIR', '✨ Une mission sélectionnée pour vous',
        v_corps, '/soignant/missions/' || v_m.id, 'SOIGNANT'
      );
      IF v_token IS NOT NULL THEN
        BEGIN
          PERFORM net.http_post(
            url := v_url || '/functions/v1/send-push',
            headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_token),
            body := jsonb_build_object(
              'destinataire_id', v_s.soignant_id,
              'type_evenement', 'MISSION_A_POURVOIR',
              'titre', '✨ Une mission sélectionnée pour vous',
              'corps', v_corps,
              'data', jsonb_build_object('mission_id', v_m.id, 'lien', '/soignant/missions/' || v_m.id)
            )
          );
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END IF;
      v_nu_envoyes := v_nu_envoyes + 1;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'missions', v_missions,
    'notifications', v_envoyes,
    'missions_non_urgentes', v_nu_missions,
    'notifications_non_urgentes', v_nu_envoyes
  );
END;
$function$
