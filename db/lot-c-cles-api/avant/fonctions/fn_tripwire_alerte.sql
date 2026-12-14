CREATE OR REPLACE FUNCTION public.fn_tripwire_alerte(p_sujet text, p_corps text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_url text;
  v_token text;
BEGIN
  IF public.fn_param_num('alertes_tripwire_actives', 1) <> 1 THEN
    RETURN;
  END IF;

  BEGIN
    INSERT INTO public.alertes_systeme (
      type_alerte,
      severite,
      source,
      message,
      details,
      occurrences,
      derniere_occurrence,
      email_envoye_le
    ) VALUES (
      'TRIPWIRE_PREMIER_EURO',
      'CRITICAL',
      p_sujet,
      p_sujet,
      jsonb_build_object('corps', p_corps),
      1,
      now(),
      now()
    )
    ON CONFLICT (source, type_alerte) WHERE resolu_le IS NULL
    DO UPDATE SET
      occurrences = alertes_systeme.occurrences + 1,
      derniere_occurrence = now(),
      email_envoye_le = now(),
      details = EXCLUDED.details;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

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
          'sujet', p_sujet,
          'corps', p_corps,
          'source', 'tripwire-paiement',
          'system_alert', true
        )
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
END;
$function$
