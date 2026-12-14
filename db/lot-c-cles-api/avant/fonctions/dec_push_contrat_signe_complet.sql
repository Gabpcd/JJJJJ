CREATE OR REPLACE FUNCTION public.dec_push_contrat_signe_complet()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF private.fn_contrat_lie_compte_test(
       NEW.mission_id, NEW.soignant_id, NEW.etablissement_id
     ) IS NOT FALSE THEN
    RETURN NEW;
  END IF;

  IF OLD.statut = 'SIGNE_COMPLET' OR NEW.statut != 'SIGNE_COMPLET' THEN
    RETURN NEW;
  END IF;
  BEGIN
    PERFORM net.http_post(
      url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-push',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        )
      ),
      body := jsonb_build_object(
        'destinataire_id', NEW.soignant_id,
        'type_evenement', 'CONTRAT_SIGNE',
        'titre', 'Contrat signé ✅',
        'corps', 'Mission confirmée : contrat ' || COALESCE(NEW.numero_contrat, '') || ' signé par les 2 parties.',
        'data', jsonb_build_object(
          'contrat_id', NEW.id,
          'lien', 'https://jolene.app/contrat/' || NEW.id::text
        )
      )
    );
  EXCEPTION WHEN OTHERS THEN NULL; END;
  BEGIN
    PERFORM net.http_post(
      url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-push',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        )
      ),
      body := jsonb_build_object(
        'destinataire_id', NEW.etablissement_id,
        'type_evenement', 'CONTRAT_SIGNE',
        'titre', 'Contrat signé ✅',
        'corps', 'Mission confirmée : contrat ' || COALESCE(NEW.numero_contrat, '') || '.',
        'data', jsonb_build_object(
          'contrat_id', NEW.id,
          'lien', 'https://jolene.app/contrat/' || NEW.id::text
        )
      )
    );
  EXCEPTION WHEN OTHERS THEN NULL; END;
  RETURN NEW;
END;
$function$
