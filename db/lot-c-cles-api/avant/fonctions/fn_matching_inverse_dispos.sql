CREATE OR REPLACE FUNCTION public.fn_matching_inverse_dispos()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_soignant record;
  v_count integer;
  v_notifies integer := 0;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
  v_corps text;
  v_cap_h integer := GREATEST(1, public.fn_param_num('alerte_filtre_cap_h', 20)::integer);
BEGIN
  BEGIN
    v_token := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1);
  EXCEPTION WHEN OTHERS THEN v_token := NULL;
  END;

  FOR v_soignant IN
    SELECT DISTINCT s.id, s.adresse_lat, s.adresse_lng, s.rayon_deplacement_km
    FROM public.soignants s
    JOIN public.disponibilites_soignant d ON d.soignant_id = s.id
    WHERE d.jour BETWEEN current_date AND current_date + 14
      AND s.supprime_le IS NULL
      AND COALESCE(s.statut_compte::text, 'ACTIF') = 'ACTIF'
      AND NOT EXISTS (
        SELECT 1 FROM public.notifications n
        WHERE n.destinataire_id = s.id AND n.type = 'MISSION_A_POURVOIR'
          AND n.cree_le > now() - make_interval(hours => v_cap_h)
      )
  LOOP
    SELECT count(*) INTO v_count
    FROM public.missions m
    JOIN public.etablissements e ON e.id = m.etablissement_id
    WHERE m.statut = 'OUVERTE'
      AND m.debut_le > now()
      AND m.intitule NOT LIKE '[%'
      AND public.fn_soignant_eligible_mission(v_soignant.id, m.id, true)
      AND NOT public.fn_est_exclu(v_soignant.id, m.etablissement_id)
      AND NOT EXISTS (
        SELECT 1 FROM public.swipes sw
        WHERE sw.mission_id = m.id AND sw.soignant_id = v_soignant.id
      )
      AND (
        v_soignant.adresse_lat IS NULL OR e.adresse_lat IS NULL
        OR public.fn_haversine_distance_m(
          v_soignant.adresse_lat, v_soignant.adresse_lng,
          e.adresse_lat, e.adresse_lng
        ) <= COALESCE(v_soignant.rayon_deplacement_km, 50) * 1000
      )
      AND EXISTS (
        SELECT 1 FROM public.disponibilites_soignant d
        WHERE d.soignant_id = v_soignant.id
          AND d.jour = (m.debut_le AT TIME ZONE 'Europe/Paris')::date
          AND (
            d.creneau = 'JOURNEE'
            OR (d.creneau = 'NUIT' AND (
              extract(hour FROM m.debut_le AT TIME ZONE 'Europe/Paris') >= 20
              OR extract(hour FROM m.debut_le AT TIME ZONE 'Europe/Paris') < 7
            ))
            OR (d.creneau IN ('MATIN', 'APRES_MIDI')
                AND extract(hour FROM m.debut_le AT TIME ZONE 'Europe/Paris') BETWEEN 7 AND 19)
          )
      );

    IF v_count > 0 THEN
      v_corps := v_count || ' mission' || CASE WHEN v_count > 1 THEN 's correspondent' ELSE ' correspond' END ||
        ' à vos disponibilités des deux prochaines semaines.';
      INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
      VALUES (
        v_soignant.id, 'MISSION_A_POURVOIR', '📅 Des missions correspondent à votre planning',
        v_corps, '/soignant/recherche-missions?vue=swipe', 'SOIGNANT'
      );
      IF v_token IS NOT NULL THEN
        BEGIN
          PERFORM net.http_post(
            url := v_url || '/functions/v1/send-push',
            headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_token),
            body := jsonb_build_object(
              'destinataire_id', v_soignant.id,
              'type_evenement', 'MISSION_A_POURVOIR',
              'titre', '📅 Des missions correspondent à votre planning',
              'corps', v_corps,
              'data', jsonb_build_object('lien', '/soignant/recherche-missions?vue=swipe')
            )
          );
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END IF;
      v_notifies := v_notifies + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('success', true, 'notifies', v_notifies);
END;
$function$
