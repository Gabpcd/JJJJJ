CREATE OR REPLACE FUNCTION public.dec_email_contrat_a_signer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_lien text;
BEGIN
  IF private.fn_contrat_lie_compte_test(
       NEW.mission_id, NEW.soignant_id, NEW.etablissement_id
     ) IS NOT FALSE THEN
    RETURN NEW;
  END IF;

  -- Ne tirer l'email que pour les contrats en attente de signature
  IF NEW.statut NOT IN ('EN_ATTENTE_SIGNATURES', 'EN_ATTENTE_SIGNATURE') THEN
    RETURN NEW;
  END IF;

  v_lien := 'https://jolene.app/contrat/' || NEW.id::text;

  -- Email soignant (best-effort, via net.http_post)
  BEGIN
    PERFORM net.http_post(
      url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-email',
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
        'type', 'CONTRAT_A_SIGNER',
        'destinataire_id', NEW.soignant_id,
        'data', jsonb_build_object(
          'numero_contrat', NEW.numero_contrat,
          'type_contrat', NEW.type_contrat,
          'lien', v_lien
        )
      )
    );
  EXCEPTION WHEN OTHERS THEN
    NULL; -- net pas dispo ou erreur réseau : silencieux
  END;

  RETURN NEW;
END;
$function$
