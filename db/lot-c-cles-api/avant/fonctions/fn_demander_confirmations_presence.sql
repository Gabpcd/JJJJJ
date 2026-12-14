CREATE OR REPLACE FUNCTION public.fn_demander_confirmations_presence()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_m RECORD;
  v_nb int := 0;
  v_relances int := 0;
  v_alertes_etab int := 0;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
  v_corps text;
  -- Lot 17 : fenêtres en configuration (défauts = anciennes valeurs en dur).
  v_j1_min int := GREATEST(1, fn_param_num('confirmation_j1_min_h', 12)::int);
  v_j1_max int := GREATEST(2, fn_param_num('confirmation_j1_max_h', 36)::int);
  v_relance_max int := GREATEST(3, fn_param_num('relance_presence_max_h', 12)::int);
  v_alerte_etab int := GREATEST(2, fn_param_num('alerte_etab_presence_h', 6)::int);
BEGIN
  BEGIN
    v_token := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1);
  EXCEPTION WHEN OTHERS THEN v_token := NULL; END;

  -- ① Demande J-1 (existant) — désormais avec PUSH NATIF (A4).
  FOR v_m IN
    SELECT m.id, m.intitule, m.debut_le, m.soignant_assigne_id
    FROM missions m
    WHERE m.statut = 'ASSIGNEE'
      AND m.soignant_assigne_id IS NOT NULL
      AND m.presence_confirmee_le IS NULL
      AND m.debut_le BETWEEN NOW() + make_interval(hours => v_j1_min) AND NOW() + make_interval(hours => v_j1_max)
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.destinataire_id = m.soignant_assigne_id AND n.type = 'RAPPEL_MISSION'
          AND n.lien = '/soignant/missions/' || m.id
          AND n.cree_le > NOW() - INTERVAL '20 hours')
  LOOP
    v_corps := '"' || fn_html_escape(v_m.intitule) || '" démarre le ' ||
      TO_CHAR(v_m.debut_le AT TIME ZONE 'Europe/Paris', 'DD/MM à HH24:MI') ||
      '. Confirme ta présence en 1 clic — l''établissement compte sur toi.';

    INSERT INTO notifications (destinataire_id, type, titre, corps, lien, type_destinataire)
    VALUES (v_m.soignant_assigne_id, 'RAPPEL_MISSION', 'Ta mission demain — Je serai là ✓',
      v_corps, '/soignant/missions/' || v_m.id, 'SOIGNANT');

    IF v_token IS NOT NULL THEN
      BEGIN
        PERFORM net.http_post(
          url := v_url || '/functions/v1/send-push',
          headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_token),
          body := jsonb_build_object(
            'destinataire_id', v_m.soignant_assigne_id, 'type_evenement', 'RAPPEL_MISSION',
            'titre', 'Ta mission demain — Je serai là ✓', 'corps', v_corps,
            'data', jsonb_build_object('mission_id', v_m.id, 'lien', '/soignant/missions/' || v_m.id)
          )
        );
      EXCEPTION WHEN OTHERS THEN NULL; END;
    END IF;

    v_nb := v_nb + 1;
  END LOOP;

  -- ② Relance H-12 → H-2 si toujours pas confirmée (A4).
  FOR v_m IN
    SELECT m.id, m.intitule, m.debut_le, m.soignant_assigne_id
    FROM missions m
    WHERE m.statut = 'ASSIGNEE'
      AND m.soignant_assigne_id IS NOT NULL
      AND m.presence_confirmee_le IS NULL
      AND m.debut_le BETWEEN NOW() + INTERVAL '2 hours' AND NOW() + make_interval(hours => v_relance_max)
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.destinataire_id = m.soignant_assigne_id AND n.type = 'RAPPEL_MISSION'
          AND n.lien = '/soignant/missions/' || m.id || '?relance=1'
          AND n.cree_le > NOW() - INTERVAL '10 hours')
  LOOP
    v_corps := 'Toujours partante pour "' || fn_html_escape(v_m.intitule) || '" (' ||
      TO_CHAR(v_m.debut_le AT TIME ZONE 'Europe/Paris', 'HH24:MI') ||
      ') ? Confirme en 1 clic — sans nouvelle de ta part, l''établissement sera prévenu.';

    INSERT INTO notifications (destinataire_id, type, titre, corps, lien, type_destinataire)
    VALUES (v_m.soignant_assigne_id, 'RAPPEL_MISSION', '⏰ Dernière ligne droite — confirme ta mission',
      v_corps, '/soignant/missions/' || v_m.id || '?relance=1', 'SOIGNANT');

    IF v_token IS NOT NULL THEN
      BEGIN
        PERFORM net.http_post(
          url := v_url || '/functions/v1/send-push',
          headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_token),
          body := jsonb_build_object(
            'destinataire_id', v_m.soignant_assigne_id, 'type_evenement', 'RAPPEL_MISSION',
            'titre', '⏰ Dernière ligne droite — confirme ta mission', 'corps', v_corps,
            'data', jsonb_build_object('mission_id', v_m.id, 'lien', '/soignant/missions/' || v_m.id)
          )
        );
      EXCEPTION WHEN OTHERS THEN NULL; END;
    END IF;

    v_relances := v_relances + 1;
  END LOOP;

  -- ③ Alerte préventive ÉTABLISSEMENT à H-6 si toujours rien (A4).
  FOR v_m IN
    SELECT m.id, m.intitule, m.debut_le, m.etablissement_id
    FROM missions m
    WHERE m.statut = 'ASSIGNEE'
      AND m.soignant_assigne_id IS NOT NULL
      AND m.presence_confirmee_le IS NULL
      AND m.debut_le BETWEEN NOW() + INTERVAL '2 hours' AND NOW() + make_interval(hours => v_alerte_etab)
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.destinataire_id = m.etablissement_id AND n.type = 'SYSTEM'
          AND n.lien = '/etablissement/missions/' || m.id
          AND n.titre LIKE 'Présence non confirmée%'
          AND n.cree_le > NOW() - INTERVAL '10 hours')
  LOOP
    INSERT INTO notifications (destinataire_id, type, titre, corps, lien, type_destinataire)
    VALUES (v_m.etablissement_id, 'SYSTEM', 'Présence non confirmée ⚠️',
      'Le soignant de "' || fn_html_escape(v_m.intitule) || '" (' ||
      TO_CHAR(v_m.debut_le AT TIME ZONE 'Europe/Paris', 'DD/MM HH24:MI') ||
      ') n''a pas confirmé sa présence malgré nos relances. En cas d''absence, un remplacement sera proposé en priorité aux candidats de la mission.',
      '/etablissement/missions/' || v_m.id, 'ETABLISSEMENT');
    v_alertes_etab := v_alertes_etab + 1;
  END LOOP;

  RETURN jsonb_build_object('success', TRUE, 'demandes', v_nb, 'relances', v_relances, 'alertes_etab', v_alertes_etab);
END;
$function$
