CREATE OR REPLACE FUNCTION public.fn_rappel_dpae_quotidien()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_contrat RECORD; v_count int := 0;
BEGIN
  FOR v_contrat IN
    SELECT cm.id, cm.numero_contrat, cm.etablissement_id
    FROM public.contrats_mission cm
    WHERE cm.statut = 'SIGNE_COMPLET' AND public.fn_type_contrat_salarie(cm.type_contrat)
      AND COALESCE(cm.dpae_effectuee, false) = false
      AND cm.signature_soignant_le > NOW() - INTERVAL '7 days'
      AND cm.signature_soignant_le < NOW() - INTERVAL '1 day'
  LOOP
    BEGIN
      PERFORM net.http_post(
        url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-push',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)),
        body := jsonb_build_object('destinataire_id', v_contrat.etablissement_id,
          'type_evenement', 'DPAE_RAPPEL', 'titre', 'Rappel DPAE',
          'corps', 'Contrat ' || COALESCE(v_contrat.numero_contrat, '') ||
                   ' : la DPAE URSSAF doit être déclarée avant la prise de poste.',
          'data', jsonb_build_object('contrat_id', v_contrat.id,
            'lien', 'https://jolene.app/contrat/' || v_contrat.id::text))
      );
    EXCEPTION WHEN OTHERS THEN NULL; END;
    v_count := v_count + 1;
  END LOOP;
  IF v_count > 0 THEN
    INSERT INTO public.journaux_audit (acteur_id, type_acteur, action, type_ressource, id_ressource, details)
    VALUES ('00000000-0000-0000-0000-000000000000', 'SYSTEME', 'SYSTEM', 'cron', NULL,
      jsonb_build_object('evenement', 'DPAE_RAPPEL_QUOTIDIEN', 'count', v_count, 'exec_le', NOW()));
  END IF;
  RETURN jsonb_build_object('success', true, 'count', v_count);
END; $function$
