CREATE OR REPLACE FUNCTION public.fn_escalade_remplacement_non_pourvu()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_m record;
  v_s uuid;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
  v_corps text;
  v_escalades integer := 0;
  v_notifies integer := 0;
  v_notifies_mission integer;
BEGIN
  BEGIN
    v_token := (
      SELECT decrypted_secret FROM vault.decrypted_secrets
       WHERE name = 'service_role_key' LIMIT 1
    );
  EXCEPTION WHEN OTHERS THEN v_token := NULL;
  END;

  FOR v_m IN
    SELECT m.*, e.adresse_lat AS etab_lat, e.adresse_lng AS etab_lng,
           e.adresse_ville AS etab_ville
      FROM public.missions m
      JOIN public.etablissements e ON e.id = m.etablissement_id
     WHERE m.remplacement_de_mission_id IS NOT NULL
       AND m.est_urgente = true
       AND m.statut = 'OUVERTE'
       AND m.cree_le < now() - interval '20 minutes'
       AND m.cree_le > now() - interval '4 hours'
       AND m.debut_le > now() - interval '15 minutes'
       AND NOT EXISTS (
         SELECT 1 FROM public.candidatures c WHERE c.mission_id = m.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
          WHERE n.type_destinataire = 'ADMIN' AND n.type = 'SYSTEM'
            AND n.titre LIKE 'Remplacement non pourvu%'
            AND n.id_ressource = m.id
            AND n.cree_le > now() - interval '4 hours'
       )
  LOOP
    v_escalades := v_escalades + 1;
    v_notifies_mission := 0;
    v_corps := public.fn_html_escape(v_m.intitule) || ' — ' ||
      COALESCE(v_m.etab_ville, '') || ', URGENT à ' ||
      COALESCE(v_m.taux_horaire_base::text, '?') ||
      ' €/h. Toujours disponible, acceptez en 1 clic !';

    FOR v_s IN
      SELECT s.id
        FROM public.soignants s
       WHERE public.fn_soignant_eligible_mission(s.id, v_m.id, true)
         AND COALESCE(s.statut_compte::text, 'ACTIF') = 'ACTIF'
         AND NOT public.fn_est_exclu(s.id, v_m.etablissement_id)
         AND (
           s.adresse_lat IS NULL OR v_m.etab_lat IS NULL
           OR public.fn_haversine_distance_m(
             s.adresse_lat, s.adresse_lng, v_m.etab_lat, v_m.etab_lng
           ) <= 80000
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.notifications n2
            WHERE n2.destinataire_id = s.id
              AND n2.type_ressource = 'mission' AND n2.id_ressource = v_m.id
         )
       LIMIT 300
    LOOP
      INSERT INTO public.notifications(
        destinataire_id, type, titre, corps, lien, type_destinataire,
        type_ressource, id_ressource
      ) VALUES (
        v_s, 'POOL_URGENCE', '🚨 Remplacement urgent — toujours à pourvoir',
        v_corps, '/soignant/missions/' || v_m.id,
        'SOIGNANT', 'mission', v_m.id
      );
      v_notifies_mission := v_notifies_mission + 1;
      IF v_token IS NOT NULL THEN
        BEGIN
          PERFORM net.http_post(
            url := v_url || '/functions/v1/send-push',
            headers := jsonb_build_object(
              'Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_token
            ),
            body := jsonb_build_object(
              'destinataire_id', v_s, 'type_evenement', 'MISSION_URGENTE',
              'titre', '🚨 Remplacement urgent à pourvoir', 'corps', v_corps,
              'data', jsonb_build_object(
                'mission_id', v_m.id, 'lien', '/soignant/pool-urgence'
              )
            )
          );
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END IF;
    END LOOP;
    v_notifies := v_notifies + v_notifies_mission;

    BEGIN
      INSERT INTO public.notifications(
        destinataire_id, type_destinataire, type, titre, corps, lien,
        type_ressource, id_ressource
      )
      SELECT uid, 'ADMIN', 'SYSTEM',
        'Remplacement non pourvu — action requise 🚨',
        'La mission de remplacement « ' || public.fn_html_escape(v_m.intitule) ||
        ' » (' || COALESCE(v_m.etab_ville, '') ||
        ') reste sans candidat 20 min après diffusion. Rayon élargi à 80 km ; une intervention manuelle est conseillée.',
        '/admin/missions', 'mission', v_m.id
      FROM public.fn_list_admin_user_ids() AS admins(uid);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    PERFORM public.fn_ecrire_audit_safe(
      p_acteur_id := v_m.etablissement_id,
      p_type_acteur := 'SYSTEME',
      p_action := 'REMPLACEMENT_ESCALADE',
      p_type_ressource := 'mission',
      p_id_ressource := v_m.id,
      p_details := jsonb_build_object(
        'notifies_elargis', v_notifies_mission,
        'rayon_km', 80,
        'filtre', 'fn_soignant_eligible_mission'
      )
    );
  END LOOP;
  RETURN jsonb_build_object(
    'success', true, 'escalades', v_escalades, 'notifies', v_notifies
  );
END;
$function$
