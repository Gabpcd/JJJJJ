CREATE OR REPLACE FUNCTION public.fn_trg_favori_nouvelle_mission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_etab record;
  v_soignant_id uuid;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
BEGIN
  IF TG_OP <> 'INSERT'
     OR NEW.statut <> 'OUVERTE'
     OR NEW.remplacement_de_mission_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT id, nom, adresse_ville
  INTO v_etab
  FROM public.etablissements
  WHERE id = NEW.etablissement_id;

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

  FOR v_soignant_id IN
    SELECT f.soignant_id
    FROM public.favoris_soignant_etab f
    JOIN public.soignants s
      ON s.id = f.soignant_id
     AND s.supprime_le IS NULL
    WHERE f.etablissement_id = NEW.etablissement_id
      AND public.fn_soignant_eligible_mission(s.id, NEW.id, false)
  LOOP
    IF public.fn_doit_notifier(
      v_soignant_id,
      'FAVORI_NOUVELLE_MISSION'::type_evenement_notification,
      'IN_APP'::canal_notification
    ) THEN
      INSERT INTO public.notifications (
        destinataire_id, type_destinataire, type, titre, corps, lien,
        type_ressource, id_ressource
      ) VALUES (
        v_soignant_id,
        'SOIGNANT',
        'FAVORI_NOUVELLE_MISSION',
        '⭐ Nouvelle mission chez ' || v_etab.nom,
        v_etab.nom || ' a publié "'
          || COALESCE(NEW.intitule, NEW.profession_requise::text)
          || '" à ' || COALESCE(v_etab.adresse_ville, 'votre zone')
          || ' · ' || COALESCE(NEW.taux_horaire_base::text, '?') || '€/h.',
        '/soignant/missions/' || NEW.id::text,
        'mission',
        NEW.id
      );
    END IF;

    IF v_token IS NOT NULL
       AND public.fn_doit_notifier(
         v_soignant_id,
         'FAVORI_NOUVELLE_MISSION'::type_evenement_notification,
         'EMAIL'::canal_notification
       ) THEN
      BEGIN
        PERFORM net.http_post(
          url := v_url || '/functions/v1/send-email',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'Authorization', 'Bearer ' || v_token
          ),
          body := jsonb_build_object(
            'type', 'FAVORI_NOUVELLE_MISSION',
            'destinataire_id', v_soignant_id,
            'data', jsonb_build_object(
              'mission_id', NEW.id,
              'mission_intitule', NEW.intitule,
              'etab_nom', v_etab.nom,
              'etab_ville', v_etab.adresse_ville,
              'taux_horaire', NEW.taux_horaire_base,
              'debut_le', NEW.debut_le
            )
          )
        );
      EXCEPTION WHEN OTHERS THEN NULL;
      END;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$
