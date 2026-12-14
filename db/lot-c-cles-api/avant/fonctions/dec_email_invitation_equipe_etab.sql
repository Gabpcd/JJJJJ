CREATE OR REPLACE FUNCTION public.dec_email_invitation_equipe_etab()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_etab_nom text;
  v_invite_par_email text;
  v_invite_par_nom text;
  v_request_id bigint;
  v_erreur text;
BEGIN
  IF NEW.statut <> 'EN_ATTENTE' THEN
    RETURN NEW;
  END IF;

  SELECT e.nom
    INTO v_etab_nom
    FROM public.etablissements e
   WHERE e.id = NEW.etablissement_id;
  IF v_etab_nom IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT u.email INTO v_invite_par_email
    FROM auth.users u WHERE u.id = NEW.invite_par;
  v_invite_par_nom := COALESCE(v_invite_par_email, 'Un administrateur');

  BEGIN
    SELECT net.http_post(
      url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-email',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (
          SELECT decrypted_secret FROM vault.decrypted_secrets
           WHERE name = 'service_role_key' LIMIT 1
        )
      ),
      body := jsonb_build_object(
        'type', 'INVITATION_EQUIPE_ETAB',
        'destinataire_email', NEW.email_invite,
        'idempotency_key', 'invitation-equipe-etab:' || NEW.id::text,
        'data', jsonb_build_object(
          'token', NEW.token,
          'nom_etablissement', v_etab_nom,
          'role', NEW.role_propose,
          'invite_par_nom', v_invite_par_nom,
          'expire_le', to_char(
            NEW.expire_le AT TIME ZONE 'Europe/Paris',
            'DD/MM/YYYY à HH24:MI'
          )
        )
      )
    ) INTO v_request_id;
  EXCEPTION WHEN OTHERS THEN
    v_erreur := SQLERRM;
  END;

  INSERT INTO public.journaux_audit (
    acteur_id, type_acteur, action, type_ressource, id_ressource, details
  ) VALUES (
    NEW.invite_par, 'SYSTEME', 'SYSTEM', 'invitation_etab', NEW.id,
    jsonb_build_object(
      'evenement', CASE
        WHEN v_request_id IS NOT NULL THEN 'EMAIL_INVITATION_EQUIPE_MIS_EN_FILE'
        ELSE 'EMAIL_INVITATION_EQUIPE_ECHEC_ENFILEMENT'
      END,
      'request_id', v_request_id,
      'erreur', v_erreur,
      'destinataire_email', NEW.email_invite,
      'etablissement_id', NEW.etablissement_id,
      'role_propose', NEW.role_propose
    )
  );

  RETURN NEW;
END;
$function$
