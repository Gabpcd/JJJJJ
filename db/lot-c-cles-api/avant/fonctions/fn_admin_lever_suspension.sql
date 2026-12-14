CREATE OR REPLACE FUNCTION public.fn_admin_lever_suspension(p_soignant_id uuid, p_raison text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_uid UUID := auth.uid(); v_soignant RECORD; v_url TEXT; v_token TEXT;
BEGIN
  IF NOT est_admin() THEN RETURN jsonb_build_object('success', false, 'error', 'Accès admin uniquement'); END IF;
  IF p_raison IS NULL OR LENGTH(TRIM(p_raison)) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Raison requise');
  END IF;

  SELECT id, prenom, statut_compte INTO v_soignant FROM soignants WHERE id = p_soignant_id;
  IF v_soignant IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Soignant introuvable'); END IF;
  IF v_soignant.statut_compte = 'ACTIF' THEN RETURN jsonb_build_object('success', false, 'error', 'Compte déjà actif'); END IF;

  UPDATE soignants SET
    statut_compte = 'ACTIF', suspension_raison = NULL, suspension_le = NULL,
    nb_absences_sans_prevenir_6_mois = 0, modifie_le = NOW()
  WHERE id = p_soignant_id;

  INSERT INTO notifications (destinataire_id, type_destinataire, type, titre, corps, lien)
  VALUES (
    p_soignant_id, 'SOIGNANT', 'SYSTEM',
    '✅ Compte réactivé',
    'Votre compte est réactivé. Vous pouvez à nouveau candidater aux missions. Raison : ' || p_raison,
    '/soignant/tableau-de-bord'
  );

  PERFORM public.fn_ecrire_audit_safe(
    p_acteur_id := v_uid, p_type_acteur := 'ADMIN_PLATEFORME',
    p_action := 'COMPTE_LEVEE_SUSPENSION', p_type_ressource := 'soignant', p_id_ressource := p_soignant_id,
    p_details := jsonb_build_object('raison', p_raison)
  );

  BEGIN
    v_url := 'https://flripxtsyegjshnhzjkz.supabase.co';
    v_token := public.fn_lire_secret_cron();
    IF v_url IS NOT NULL AND v_token IS NOT NULL THEN
      PERFORM net.http_post(
        url := v_url || '/functions/v1/send-email',
        headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||v_token),
        body := jsonb_build_object(
          'type', 'COMPTE_REACTIVE', 'destinataire_id', p_soignant_id,
          'data', jsonb_build_object('prenom', v_soignant.prenom, 'raison', p_raison)
        )
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN NULL; END;

  RETURN jsonb_build_object('success', true);
END;
$function$
