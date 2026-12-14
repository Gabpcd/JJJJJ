CREATE OR REPLACE FUNCTION public.fn_rappel_pointage_arrivee()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_mission RECORD; v_count int := 0;
BEGIN
  FOR v_mission IN
    SELECT m.id, m.intitule, m.soignant_assigne_id FROM public.missions m
    WHERE m.statut IN ('ASSIGNEE','EN_COURS')
      AND m.debut_le > NOW() - INTERVAL '2 hours'
      AND m.debut_le < NOW() - INTERVAL '30 minutes'
      AND m.soignant_assigne_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.presences p WHERE p.mission_id = m.id AND p.soignant_id = m.soignant_assigne_id)
  LOOP
    BEGIN
      PERFORM net.http_post(
        url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-push',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)),
        body := jsonb_build_object('destinataire_id', v_mission.soignant_assigne_id,
          'type_evenement', 'POINTAGE_MANQUANT',
          'titre', 'Pointez votre arrivée 📍',
          'corps', 'Mission ' || COALESCE(v_mission.intitule, '') ||
                   ' : pensez à pointer votre arrivée dans l''application.',
          'data', jsonb_build_object('mission_id', v_mission.id,
            'lien', 'https://jolene.app/soignant/missions/' || v_mission.id::text))
      );
    EXCEPTION WHEN OTHERS THEN NULL; END;
    v_count := v_count + 1;
  END LOOP;
  RETURN jsonb_build_object('success', true, 'count', v_count);
END; $function$
