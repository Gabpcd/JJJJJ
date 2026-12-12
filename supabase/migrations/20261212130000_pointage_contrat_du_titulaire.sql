-- Pointage : le contrat signé exigé est celui du titulaire actuel de la mission.
--
-- Constat (dump re-baseliné du 10/12/2026 ; lectures relues en production par la fondatrice le 12/12/2026) :
--   - public.fn_pointer_arrivee lit le contrat par
--       SELECT * INTO v_contrat FROM contrats_mission WHERE mission_id = p_mission_id AND statut = 'SIGNE_COMPLET';
--     (supabase/schema/public.sql, l. 48216) ;
--   - public.fn_scanner_code_pointage, au scan d'OUVERTURE, exige
--       EXISTS (SELECT 1 FROM contrats_mission WHERE mission_id = v_mission.id AND statut = 'SIGNE_COMPLET')
--     (l. 56509-56516).
--   Ni l'une ni l'autre ne regarde le soignant du contrat : après une réattribution, le contrat signé d'un ancien
--   titulaire (resté SIGNE_COMPLET : voir 20261212131000) satisfait le contrôle du nouveau titulaire, qui n'a rien
--   signé. fn_contrat_signe_pour_pointage (l. 26626) filtre déjà le titulaire (c.soignant_id =
--   v_mission.soignant_assigne_id) et sert de modèle.
--   Atténuation existante, relevée au banc : le déclencheur trg_01_exiger_conformite_premier_pointage (BEFORE INSERT
--   sur presences) appelle fn_exiger_conformite_demarrage_mission (l. 36659), qui exige le contrat SIGNE_COMPLET du
--   soignant qui pointe. Le pointage finissait donc refusé, mais par une exception (« Le contrat signé par les deux
--   parties est requis avant le pointage. », 23514), qui annule toute la transaction (dont l'avertissement
--   DPAE_NON_REGULARISEE que fn_pointer_arrivee préparait juste avant à partir du contrat de l'ancien titulaire), au
--   lieu du refus prévu par la fonction elle-même (retour {"error": …} ou exception 23514 au message de la fonction).
--
-- Correction : redéfinition des deux fonctions depuis leur corps LIVE (empreintes ci-dessous, préflight), deux écarts
-- chacune et aucun autre :
--   1. le contrat exigé est celui du titulaire actuel : « AND soignant_id = v_mission.soignant_assigne_id » ;
--      fn_pointer_arrivee prend en plus le plus récent (ORDER BY cree_le DESC, id DESC LIMIT 1), puisque v_contrat
--      sert ensuite à l'avertissement DPAE ;
--   2. réécriture de la garde d'identité, imposée par le contrôle tests/node/gardes-null-security-definer.node.mjs
--      (aucune garde de refus NULL-dangereuse dans une nouvelle migration) :
--        fn_pointer_arrivee : « v_mission.soignant_assigne_id != auth.uid() » devient
--          « auth.uid() IS NOT NULL AND v_mission.soignant_assigne_id IS DISTINCT FROM auth.uid() » ;
--        fn_scanner_code_pointage : « auth.uid() != v_mission.soignant_assigne_id » devient
--          « auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM v_mission.soignant_assigne_id ».
--      Le contexte système (auth.uid() NULL : tests SQL, service_role) passe toujours, comme avant. Seul écart possible :
--      un compte connecté sur une mission ASSIGNEE ou EN_COURS sans titulaire, état que trg_coherence_statut_soignant
--      ramène à OUVERTE ; il recevait un autre refus (« Mission non active » ou « Le contrat doit être signé avant le
--      pointage. ») et reçoit désormais « Accès refusé » / « Vous n'êtes pas assigné(e) à cette mission. ».
-- Messages d'erreur, codes SQLSTATE, forme des retours, écritures, avertissements, signature, propriétaire,
-- SECURITY DEFINER, search_path et droits inchangés (CREATE OR REPLACE conserve les ACL ; aucun GRANT ni REVOKE).
-- Inventaire SECURITY DEFINER : empreintes mises à jour, catégorie RPC_UTILISATEUR_AUTH_INTERNE conservée.
-- Aucune donnée modifiée.
--
-- Empreintes (md5 de prosrc) :
--   fn_pointer_arrivee        LIVE 1b7f48c277e8ec53a353fb13702f6f90 → 0c9abee2f3913b5bbd4b6035af786852
--   fn_scanner_code_pointage  LIVE 4568c8a01be5be24587cffa9bdd9c1c3 → e7d16e35daa54ba46de82598558067f8

DO $pointage_titulaire_preflight$
DECLARE
  v_cas record;
  p record;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL THEN
    RAISE EXCEPTION 'POINTAGE_TITULAIRE_PREFLIGHT : inventaire SECURITY DEFINER absent';
  END IF;
  FOR v_cas IN SELECT * FROM (VALUES
      ('fn_pointer_arrivee(uuid,numeric,numeric,numeric,text,text,text)', '1b7f48c277e8ec53a353fb13702f6f90', '0c9abee2f3913b5bbd4b6035af786852',
       'p_mission_id uuid, p_lat numeric DEFAULT NULL::numeric, p_lng numeric DEFAULT NULL::numeric, p_precision numeric DEFAULT NULL::numeric, p_terminal_id text DEFAULT NULL::text, p_modele text DEFAULT NULL::text, p_code_arrivee text DEFAULT NULL::text'),
      ('fn_scanner_code_pointage(text,jsonb)', '4568c8a01be5be24587cffa9bdd9c1c3', 'e7d16e35daa54ba46de82598558067f8',
       'p_code text, p_metadata jsonb DEFAULT NULL::jsonb')
    ) AS t(signature, md5_live, md5_lot, arguments)
  LOOP
    SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.' || v_cas.signature);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'POINTAGE_TITULAIRE_PREFLIGHT : % absente', v_cas.signature;
    END IF;
    -- Corps LIVE d'avant, ou celui de cette migration (rejeu).
    IF pg_catalog.md5(p.prosrc) NOT IN (v_cas.md5_live, v_cas.md5_lot) THEN
      RAISE EXCEPTION 'POINTAGE_TITULAIRE_PREFLIGHT : % différente de la définition LIVE relue (md5 %)',
        v_cas.signature, pg_catalog.md5(p.prosrc);
    END IF;
    IF NOT p.prosecdef OR p.provolatile <> 'v'
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
       OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
       OR pg_catalog.pg_get_function_arguments(p.oid) <> v_cas.arguments THEN
      RAISE EXCEPTION 'POINTAGE_TITULAIRE_PREFLIGHT : % : attributs inattendus', v_cas.signature;
    END IF;
    IF NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'POINTAGE_TITULAIRE_PREFLIGHT : % : droits inattendus', v_cas.signature;
    END IF;
    IF EXISTS (SELECT 1 FROM private.security_definer_inventory i
                WHERE i.signature = v_cas.signature AND i.categorie <> 'RPC_UTILISATEUR_AUTH_INTERNE') THEN
      RAISE EXCEPTION 'POINTAGE_TITULAIRE_PREFLIGHT : % : catégorie d''inventaire inattendue', v_cas.signature;
    END IF;
  END LOOP;
END;
$pointage_titulaire_preflight$;

CREATE OR REPLACE FUNCTION public.fn_pointer_arrivee(p_mission_id uuid, p_lat numeric DEFAULT NULL::numeric, p_lng numeric DEFAULT NULL::numeric, p_precision numeric DEFAULT NULL::numeric, p_terminal_id text DEFAULT NULL::text, p_modele text DEFAULT NULL::text, p_code_arrivee text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn_pointer_arrivee_titulaire$
DECLARE
  v_mission RECORD;
  v_contrat RECORD;
  v_etab RECORD;
  v_distance_m numeric;
  v_perimetre_ok boolean;
  v_methode text;
  v_warnings jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_mission FROM missions WHERE id = p_mission_id;
  IF v_mission IS NULL THEN RETURN '{"error":"Mission introuvable"}'::JSONB; END IF;
  IF auth.uid() IS NOT NULL AND v_mission.soignant_assigne_id IS DISTINCT FROM auth.uid() THEN RETURN '{"error":"Accès refusé"}'::JSONB; END IF;
  IF v_mission.statut NOT IN ('ASSIGNEE', 'EN_COURS') THEN RETURN '{"error":"Mission non active"}'::JSONB; END IF;

  -- Contrat signé du titulaire actuel (le plus récent), jamais celui d'un ancien titulaire de la mission.
  SELECT * INTO v_contrat FROM contrats_mission
   WHERE mission_id = p_mission_id
     AND soignant_id = v_mission.soignant_assigne_id
     AND statut = 'SIGNE_COMPLET'
   ORDER BY cree_le DESC, id DESC
   LIMIT 1;
  IF v_contrat IS NULL THEN RETURN '{"error":"Le contrat doit être signé avant le pointage."}'::JSONB; END IF;

  IF EXISTS (SELECT 1 FROM presences WHERE mission_id = p_mission_id AND soignant_id = auth.uid()) THEN
    RETURN '{"error":"Vous avez déjà pointé votre arrivée."}'::JSONB;
  END IF;

  SELECT adresse_lat, adresse_lng, COALESCE(tolerance_pointage_m, 500) AS tolerance_m
    INTO v_etab FROM etablissements WHERE id = v_mission.etablissement_id;

  IF p_code_arrivee IS NOT NULL THEN
    IF p_code_arrivee != v_mission.code_arrivee THEN
      RETURN jsonb_build_object('success', false, 'error_code', 'CODE_INCORRECT', 'error', 'Code de pointage incorrect.');
    END IF;
    v_methode := 'CODE';
    v_perimetre_ok := true;
    v_distance_m := NULL;
  ELSE
    IF p_lat IS NULL OR p_lng IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error_code', 'GPS_MANQUANT',
        'error', 'Coordonnées GPS requises (ou utilisez le code de secours).');
    END IF;
    IF v_etab.adresse_lat IS NULL OR v_etab.adresse_lng IS NULL THEN
      v_distance_m := NULL;
      v_perimetre_ok := false;
    ELSE
      v_distance_m := public.fn_haversine_distance_m(p_lat, p_lng, v_etab.adresse_lat::numeric, v_etab.adresse_lng::numeric);
      v_perimetre_ok := v_distance_m <= v_etab.tolerance_m;
      IF NOT v_perimetre_ok THEN
        RETURN jsonb_build_object('success', false, 'error_code', 'HORS_PERIMETRE',
          'error', 'Vous êtes à ' || v_distance_m::int || 'm de l''établissement (tolérance ' || v_etab.tolerance_m || 'm). Utilisez le code fourni par l''établissement.',
          'distance_m', v_distance_m, 'tolerance_m', v_etab.tolerance_m);
      END IF;
    END IF;
    v_methode := 'GPS';
  END IF;

  IF public.fn_type_contrat_salarie(v_contrat.type_contrat)
     AND COALESCE(v_contrat.dpae_numero, '') = '' THEN
    v_warnings := v_warnings || jsonb_build_object(
      'code', 'DPAE_NON_REGULARISEE',
      'message', 'Votre DPAE URSSAF n''est pas encore enregistrée dans Jolene. L''établissement doit régulariser la déclaration auprès de l''URSSAF et saisir le numéro dans la plateforme.',
      'severite', 'warning'
    );

    BEGIN
      PERFORM net.http_post(
        url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-push',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
        ),
        body := jsonb_build_object(
          'destinataire_id', v_mission.etablissement_id,
          'type_evenement', 'DPAE_NON_REGULARISEE_POINTAGE',
          'titre', '⚠️ DPAE à régulariser',
          'corps', 'Le soignant vient de pointer sur le contrat ' || COALESCE(v_contrat.numero_contrat, '') || ' mais le numéro URSSAF n''est pas saisi. À régulariser sous 24h.',
          'data', jsonb_build_object('contrat_id', v_contrat.id::text, 'mission_id', p_mission_id::text)
        )
      );
    EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;

  INSERT INTO presences (
    mission_id, soignant_id, pointage_arrivee_le,
    arrivee_lat, arrivee_lng, arrivee_precision_gps_m,
    arrivee_id_terminal, arrivee_modele_terminal,
    methode_pointage_arrivee, distance_etablissement_m, perimetre_gps_valide
  ) VALUES (
    p_mission_id, auth.uid(), NOW(), p_lat, p_lng, p_precision,
    p_terminal_id, p_modele, v_methode, v_distance_m, v_perimetre_ok
  );

  UPDATE missions SET statut = 'EN_COURS', modifie_le = NOW()
   WHERE id = p_mission_id AND statut = 'ASSIGNEE';

  RETURN jsonb_build_object(
    'success', true,
    'methode', v_methode,
    'distance_m', v_distance_m,
    'perimetre_valide', v_perimetre_ok,
    'warnings', v_warnings
  );
END;
$fn_pointer_arrivee_titulaire$;

CREATE OR REPLACE FUNCTION public.fn_scanner_code_pointage(p_code text, p_metadata jsonb DEFAULT NULL::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn_scanner_code_titulaire$
DECLARE
  v_mission RECORD;
  v_now timestamptz := now();
  v_arrondi_audit timestamptz;
  v_dernier_scan timestamptz;
  v_premier_prevu timestamptz;
  v_dernier_prevu timestamptz;
  v_est_en_avance boolean := false;
  v_validation_requise boolean := false;
  v_creneau_id uuid;
  v_creneau_debut timestamptz;
  v_new_code text;
  v_new_hmac text;
  v_scan_numero smallint;
BEGIN
  SELECT id, soignant_assigne_id, code_pointage_actif, prochain_type_scan, nb_scans, statut
  INTO v_mission
  FROM missions
  WHERE code_pointage_actif = p_code
    AND statut IN ('ASSIGNEE', 'EN_COURS')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Code de pointage invalide ou expiré.' USING ERRCODE = 'no_data_found';
  END IF;
  IF auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM v_mission.soignant_assigne_id THEN
    RAISE EXCEPTION 'Vous n''êtes pas assigné(e) à cette mission.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT scanne_le INTO v_dernier_scan
  FROM scans_pointage
  WHERE mission_id = v_mission.id
  ORDER BY numero_scan DESC
  LIMIT 1;

  IF v_dernier_scan IS NOT NULL AND v_now - v_dernier_scan < INTERVAL '2 minutes' THEN
    RAISE EXCEPTION 'Scan déjà pris en compte. Prochain scan possible dans % secondes.',
      CEIL(EXTRACT(EPOCH FROM (v_dernier_scan + INTERVAL '2 minutes' - v_now)))
      USING ERRCODE = 'check_violation';
  END IF;

  v_scan_numero := COALESCE(v_mission.nb_scans, 0) + 1;
  v_arrondi_audit := fn_arrondir_quart_heure(v_now);

  IF v_mission.prochain_type_scan = 'OUVERTURE' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM contrats_mission
      WHERE mission_id = v_mission.id
        AND soignant_id = v_mission.soignant_assigne_id
        AND statut = 'SIGNE_COMPLET'
    ) THEN
      RAISE EXCEPTION 'Le contrat doit être signé avant le pointage.' USING ERRCODE = 'check_violation';
    END IF;

    SELECT MIN(debut) INTO v_premier_prevu
    FROM mission_creneaux
    WHERE mission_id = v_mission.id
      AND type_creneau = 'PREVISIONNEL';

    IF v_premier_prevu IS NOT NULL AND v_now < v_premier_prevu - INTERVAL '15 minutes' THEN
      RAISE EXCEPTION 'Pointage trop tôt. Mission commence à %. Possible à partir de %.',
        TO_CHAR(v_premier_prevu AT TIME ZONE 'Europe/Paris', 'HH24:MI'),
        TO_CHAR((v_premier_prevu - INTERVAL '15 minutes') AT TIME ZONE 'Europe/Paris', 'HH24:MI')
        USING ERRCODE = 'check_violation';
    END IF;

    v_est_en_avance := v_premier_prevu IS NOT NULL AND v_now < v_premier_prevu;

    SELECT MAX(fin) INTO v_dernier_prevu
    FROM mission_creneaux
    WHERE mission_id = v_mission.id
      AND type_creneau = 'PREVISIONNEL';

    v_validation_requise := v_est_en_avance
      OR (v_dernier_prevu IS NOT NULL AND v_now > v_dernier_prevu + INTERVAL '24 hours');

    INSERT INTO mission_creneaux (
      mission_id, debut, fin, est_pause, ordre, type_creneau
    ) VALUES (
      v_mission.id,
      v_now,
      NULL,
      false,
      COALESCE((
        SELECT MAX(ordre) + 1
        FROM mission_creneaux
        WHERE mission_id = v_mission.id
      ), 1),
      'EFFECTIF'
    )
    RETURNING id INTO v_creneau_id;

    INSERT INTO scans_pointage (
      mission_id, soignant_id, code_saisi, numero_scan, type_scan,
      scanne_le, horodatage_arrondi, creneau_effectif_id,
      est_en_avance, validation_etab_requise,
      latitude, longitude, precision_gps_m, id_terminal, ip_address
    ) VALUES (
      v_mission.id, auth.uid(), p_code, v_scan_numero, 'OUVERTURE',
      v_now, v_arrondi_audit, v_creneau_id,
      v_est_en_avance, v_validation_requise,
      (p_metadata->>'latitude')::numeric,
      (p_metadata->>'longitude')::numeric,
      (p_metadata->>'precision_gps_m')::numeric,
      p_metadata->>'id_terminal',
      (p_metadata->>'ip_address')::inet
    );

    IF NOT EXISTS (
      SELECT 1
      FROM presences
      WHERE mission_id = v_mission.id
        AND soignant_id = auth.uid()
    ) THEN
      INSERT INTO presences (
        mission_id, soignant_id, pointage_arrivee_le,
        arrivee_lat, arrivee_lng, arrivee_precision_gps_m,
        arrivee_id_terminal, methode_pointage_arrivee
      ) VALUES (
        v_mission.id, auth.uid(), v_now,
        (p_metadata->>'latitude')::numeric,
        (p_metadata->>'longitude')::numeric,
        (p_metadata->>'precision_gps_m')::numeric,
        p_metadata->>'id_terminal',
        'CODE'
      );

      UPDATE missions
      SET statut = 'EN_COURS', modifie_le = now()
      WHERE id = v_mission.id
        AND statut = 'ASSIGNEE';
    ELSE
      UPDATE presences
      SET pointage_depart_le = NULL,
          modifie_le = now()
      WHERE mission_id = v_mission.id
        AND soignant_id = auth.uid();
    END IF;

  ELSE
    SELECT id, debut INTO v_creneau_id, v_creneau_debut
    FROM mission_creneaux
    WHERE mission_id = v_mission.id
      AND type_creneau = 'EFFECTIF'
      AND fin IS NULL
    ORDER BY debut DESC
    LIMIT 1;

    IF v_creneau_id IS NULL THEN
      RAISE EXCEPTION 'Aucun créneau effectif ouvert à fermer.' USING ERRCODE = 'no_data_found';
    END IF;
    IF v_now <= v_creneau_debut THEN
      RAISE EXCEPTION 'La fin réelle doit être postérieure au début réel du créneau.' USING ERRCODE = 'check_violation';
    END IF;

    UPDATE mission_creneaux
    SET fin = v_now
    WHERE id = v_creneau_id;

    SELECT MAX(fin) INTO v_dernier_prevu
    FROM mission_creneaux
    WHERE mission_id = v_mission.id
      AND type_creneau = 'PREVISIONNEL';

    v_validation_requise := v_dernier_prevu IS NOT NULL
      AND v_now > v_dernier_prevu + INTERVAL '24 hours';

    INSERT INTO scans_pointage (
      mission_id, soignant_id, code_saisi, numero_scan, type_scan,
      scanne_le, horodatage_arrondi, creneau_effectif_id,
      est_en_avance, validation_etab_requise,
      latitude, longitude, precision_gps_m, id_terminal, ip_address
    ) VALUES (
      v_mission.id, auth.uid(), p_code, v_scan_numero, 'FERMETURE',
      v_now, v_arrondi_audit, v_creneau_id,
      false, v_validation_requise,
      (p_metadata->>'latitude')::numeric,
      (p_metadata->>'longitude')::numeric,
      (p_metadata->>'precision_gps_m')::numeric,
      p_metadata->>'id_terminal',
      (p_metadata->>'ip_address')::inet
    );

    UPDATE presences
    SET pointage_depart_le = v_now,
        depart_lat = (p_metadata->>'latitude')::numeric,
        depart_lng = (p_metadata->>'longitude')::numeric,
        methode_pointage_depart = 'CODE',
        heures_reelles = (
          SELECT COALESCE(
            ROUND(SUM(EXTRACT(EPOCH FROM (fin - debut)) / 3600.0)::numeric, 2),
            0
          )
          FROM mission_creneaux
          WHERE mission_id = v_mission.id
            AND type_creneau = 'EFFECTIF'
            AND fin IS NOT NULL
            AND NOT est_pause
        ),
        modifie_le = now()
    WHERE mission_id = v_mission.id
      AND soignant_id = auth.uid();
  END IF;

  v_new_code := lpad(floor(random() * 1000000)::text, 6, '0');
  WHILE v_new_code = v_mission.code_pointage_actif
    OR EXISTS (
      SELECT 1
      FROM scans_pointage sp
      WHERE sp.mission_id = v_mission.id
        AND sp.code_saisi = v_new_code
    )
    OR EXISTS (
      SELECT 1
      FROM missions
      WHERE code_pointage_actif = v_new_code
        AND id != v_mission.id
        AND statut IN ('ASSIGNEE', 'EN_COURS')
    ) LOOP
    v_new_code := lpad(floor(random() * 1000000)::text, 6, '0');
  END LOOP;

  v_new_hmac := CASE
    WHEN current_setting('app.settings.hmac_secret', true) IS NOT NULL THEN
      encode(
        extensions.hmac(
          v_mission.id::text || ':' || v_new_code,
          current_setting('app.settings.hmac_secret', true),
          'sha256'
        ),
        'hex'
      )
    ELSE NULL
  END;

  UPDATE missions
  SET code_pointage_actif = v_new_code,
      code_pointage_hmac = v_new_hmac,
      prochain_type_scan = CASE
        WHEN v_mission.prochain_type_scan = 'OUVERTURE' THEN 'FERMETURE'
        ELSE 'OUVERTURE'
      END,
      nb_scans = v_scan_numero
  WHERE id = v_mission.id;

  RETURN jsonb_build_object(
    'type_scan_effectue', v_mission.prochain_type_scan,
    'prochain_type_scan', CASE
      WHEN v_mission.prochain_type_scan = 'OUVERTURE' THEN 'FERMETURE'
      ELSE 'OUVERTURE'
    END,
    'creneau_effectif_id', v_creneau_id,
    'horodatage_effectif', v_now,
    'horodatage_arrondi', v_arrondi_audit,
    'numero_scan', v_scan_numero,
    'validation_etab_requise', v_validation_requise
  );
END;
$fn_scanner_code_titulaire$;

INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT v.signature, 'RPC_UTILISATEUR_AUTH_INTERNE', pg_catalog.md5(p.prosrc), v.justification, pg_catalog.now()
  FROM (VALUES
    ('fn_pointer_arrivee(uuid,numeric,numeric,numeric,text,text,text)',
     'RPC authenticated: identité interne observée (auth.uid = titulaire). Contrat exigé : celui du titulaire actuel. Source : 20261212130000_pointage_contrat_du_titulaire.sql'),
    ('fn_scanner_code_pointage(text,jsonb)',
     'RPC authenticated: identité interne observée (auth.uid = titulaire). Contrat exigé au scan d''ouverture : celui du titulaire actuel. Source : 20261212130000_pointage_contrat_du_titulaire.sql')
  ) AS v(signature, justification)
  JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure('public.' || v.signature)
ON CONFLICT (signature) DO UPDATE
SET definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification,
    recense_le = EXCLUDED.recense_le;

DO $pointage_titulaire_postcondition$
DECLARE
  v_cas record;
  p record;
BEGIN
  FOR v_cas IN SELECT * FROM (VALUES
      ('fn_pointer_arrivee(uuid,numeric,numeric,numeric,text,text,text)', '0c9abee2f3913b5bbd4b6035af786852'),
      ('fn_scanner_code_pointage(text,jsonb)', 'e7d16e35daa54ba46de82598558067f8')
    ) AS t(signature, md5_lot)
  LOOP
    SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.' || v_cas.signature);
    IF pg_catalog.md5(p.prosrc) IS DISTINCT FROM v_cas.md5_lot THEN
      RAISE EXCEPTION 'POINTAGE_TITULAIRE_POSTCONDITION : % : corps inattendu', v_cas.signature;
    END IF;
    IF NOT p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
       OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
       OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'POINTAGE_TITULAIRE_POSTCONDITION : % : SECURITY DEFINER, propriétaire, search_path ou droits inattendus',
        v_cas.signature;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i
                    WHERE i.signature = v_cas.signature AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE'
                      AND i.definition_md5 = pg_catalog.md5(p.prosrc)) THEN
      RAISE EXCEPTION 'POINTAGE_TITULAIRE_POSTCONDITION : % : inventaire SECURITY DEFINER non à jour', v_cas.signature;
    END IF;
  END LOOP;
END;
$pointage_titulaire_postcondition$;
