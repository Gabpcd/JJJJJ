CREATE OR REPLACE FUNCTION public.fn_sourcing_lancer_import(p_cible text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth', 'vault', 'extensions'
AS $function$
DECLARE
  v_cible text := upper(COALESCE(p_cible, ''));
  v_source text;
  v_fonction text;
  v_url text;
  v_token text;
  v_request_id bigint;
  v_run_id uuid;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.est_admin() THEN
    RAISE EXCEPTION 'Acces admin refuse' USING ERRCODE = '42501';
  END IF;

  IF v_cible = 'SOIGNANT' THEN
    v_source := 'ANNUAIRE_SANTE_RPPS';
    v_fonction := 'import-annuaire-rpps';
  ELSIF v_cible = 'ETABLISSEMENT' THEN
    v_source := 'FINESS_DATA_GOUV';
    v_fonction := 'import-finess';
  ELSE
    RAISE EXCEPTION 'Cible invalide';
  END IF;

  SELECT i.id INTO v_run_id
  FROM public.sourcing_imports i
  WHERE i.source_code = v_source
    AND i.statut = 'EN_COURS'
    AND i.demarre_le >= now() - interval '6 hours'
  ORDER BY i.demarre_le DESC LIMIT 1;

  IF v_run_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', true, 'already_running', true, 'run_id', v_run_id);
  END IF;

  SELECT NULLIF(btrim(ds.decrypted_secret), '') INTO v_url
  FROM vault.decrypted_secrets ds WHERE ds.name = 'supabase_url' LIMIT 1;
  v_token := public.fn_lire_secret_cron();
  IF v_url IS NULL OR v_token IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Secrets cron sourcing indisponibles');
  END IF;

  SELECT net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/' || v_fonction,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_token
    ),
    body := jsonb_build_object('offset', 0),
    timeout_milliseconds := 5000
  ) INTO v_request_id;

  RETURN jsonb_build_object(
    'success', true,
    'cible', v_cible,
    'source', v_source,
    'request_id', v_request_id,
    'silencieux', true
  );
END;
$function$
