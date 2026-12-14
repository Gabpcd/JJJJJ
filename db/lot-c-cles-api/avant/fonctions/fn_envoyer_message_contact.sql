CREATE OR REPLACE FUNCTION public.fn_envoyer_message_contact(p_sujet text, p_corps text, p_source text DEFAULT 'aide'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_nom text;
  v_email text;
  v_msg_id uuid;
  v_sujet text := pg_catalog.btrim(COALESCE(p_sujet, ''));
  v_corps text := pg_catalog.btrim(COALESCE(p_corps, ''));
  v_source text := COALESCE(
    NULLIF(pg_catalog.btrim(p_source), ''),
    'aide'
  );
  v_url text;
  v_token text;
BEGIN
  IF v_uid IS NULL OR public.fn_compte_auth_actif() IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Non authentifié');
  END IF;
  IF pg_catalog.length(v_sujet) < 1
     OR pg_catalog.length(v_sujet) > 150
     OR pg_catalog.length(v_corps) < 1
     OR pg_catalog.length(v_corps) > 4000 THEN
    RETURN pg_catalog.jsonb_build_object(
      'error', 'Sujet (150 max) et message (4000 max) obligatoires'
    );
  END IF;
  IF pg_catalog.length(v_source) > 120 THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Source invalide');
  END IF;
  IF (
    SELECT pg_catalog.count(*)
    FROM public.messages_contact mc
    WHERE mc.expediteur_id = v_uid
      AND mc.cree_le > pg_catalog.now() - interval '1 hour'
  ) >= 10 THEN
    RETURN pg_catalog.jsonb_build_object(
      'error', 'Trop de demandes. Réessayez dans une heure.'
    );
  END IF;

  IF public.est_admin() THEN
    SELECT
      COALESCE(ea.prenom || ' ' || ea.nom, u.email),
      u.email
    INTO v_nom, v_email
    FROM auth.users u
    LEFT JOIN public.equipe_admin ea
      ON ea.user_id = u.id AND ea.actif IS TRUE
    WHERE u.id = v_uid;
    v_role := 'ADMIN_PLATEFORME';
  ELSE
    SELECT s.prenom || ' ' || s.nom, s.email
    INTO v_nom, v_email
    FROM public.soignants s
    WHERE s.id = v_uid
      AND s.supprime_le IS NULL;
    IF FOUND THEN
      v_role := 'SOIGNANT';
    ELSE
      SELECT e.nom, e.email_contact
      INTO v_nom, v_email
      FROM public.membres_etablissement me
      JOIN public.etablissements e ON e.id = me.etablissement_id
      WHERE me.user_id = v_uid
        AND me.actif IS TRUE
        AND e.supprime_le IS NULL
      ORDER BY
        CASE me.role
          WHEN 'PROPRIETAIRE' THEN 0
          WHEN 'ADMIN_GROUPE' THEN 1
          WHEN 'RH' THEN 2
          ELSE 3
        END,
        me.accepte_le,
        me.id
      LIMIT 1;
      IF NOT FOUND THEN
        -- Compatibilité avec les comptes historiques id établissement = id Auth.
        SELECT e.nom, e.email_contact
        INTO v_nom, v_email
        FROM public.etablissements e
        WHERE e.id = v_uid
          AND e.supprime_le IS NULL;
      END IF;
      IF v_nom IS NOT NULL THEN
        v_role := 'ADMIN_ETABLISSEMENT';
      END IF;
    END IF;
  END IF;

  IF v_email IS NULL THEN
    SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_uid;
  END IF;
  INSERT INTO public.messages_contact (
    expediteur_id,
    expediteur_role,
    expediteur_nom,
    expediteur_email,
    sujet,
    corps,
    source
  ) VALUES (
    v_uid,
    COALESCE(v_role, 'INCONNU'),
    v_nom,
    v_email,
    v_sujet,
    v_corps,
    v_source
  )
  RETURNING id INTO v_msg_id;

  BEGIN
    INSERT INTO public.notifications (
      destinataire_id,
      type_destinataire,
      type,
      titre,
      corps,
      lien,
      type_ressource,
      id_ressource
    )
    SELECT
      admins.uid,
      'ADMIN',
      'MESSAGE_ADMIN',
      '✉️ Nouveau message — ' || COALESCE(v_nom, 'utilisateur'),
      pg_catalog.left(v_corps, 140),
      '/admin/messages-contact',
      'message_contact',
      v_msg_id
    FROM public.fn_list_admin_user_ids() AS admins(uid);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  BEGIN
    -- L'URL ne doit jamais pointer implicitement vers la production depuis
    -- une branche/staging. Le vault peut la surcharger ; sinon l'issuer du JWT
    -- Supabase vérifié fournit l'URL exacte de l'environnement courant.
    SELECT NULLIF(pg_catalog.btrim(ds.decrypted_secret), '')
    INTO v_url
    FROM vault.decrypted_secrets ds
    WHERE ds.name = 'supabase_url'
    LIMIT 1;
    v_url := COALESCE(
      v_url,
      NULLIF(
        pg_catalog.regexp_replace(
          COALESCE(auth.jwt()->>'iss', ''),
          '/auth/v1/?$',
          ''
        ),
        ''
      )
    );
    v_token := public.fn_lire_secret_cron();
    IF v_token IS NOT NULL AND v_url IS NOT NULL THEN
      PERFORM net.http_post(
        url := v_url || '/functions/v1/notify-support',
        headers := pg_catalog.jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || v_token
        ),
        body := pg_catalog.jsonb_build_object(
          'sujet', v_sujet,
          'corps', v_corps,
          'expediteur_nom', v_nom,
          'expediteur_email', v_email,
          'source', 'Contact ' || COALESCE(v_role, ''),
          'lien', '/admin/messages-contact'
        )
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'message_id', v_msg_id
  );
END;
$function$
