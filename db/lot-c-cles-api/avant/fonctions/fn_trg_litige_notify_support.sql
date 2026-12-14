CREATE OR REPLACE FUNCTION public.fn_trg_litige_notify_support()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_url text;
  v_token text;
BEGIN
  BEGIN
    SELECT NULLIF(btrim(ds.decrypted_secret), '')
      INTO v_url
      FROM vault.decrypted_secrets ds
     WHERE ds.name = 'supabase_url'
     LIMIT 1;
    v_token := public.fn_lire_secret_cron();

    IF v_token IS NOT NULL AND v_url IS NOT NULL THEN
      PERFORM net.http_post(
        url := v_url || '/functions/v1/notify-support',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || v_token
        ),
        body := jsonb_build_object(
          'sujet',
            'Nouveau litige ouvert ('
              || COALESCE(NEW.type_litige::text, '')
              || ')',
          'corps', COALESCE(NEW.motif, '(sans motif)'),
          'source', 'Litige',
          'lien', '/admin/litiges',
          'mission_id', NEW.mission_id
        )
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$function$
