-- Lot C de docs/MIGRATION_CLES_API_SUPABASE.md — appels Base -> Edge Functions.
--
-- Chaque appel net.http_post d'une fonction SQL ou d'un job pg_cron vers une Edge
-- Function présente désormais la clé secrète dans l'en-tête apikey, EN PLUS de
-- Authorization: Bearer (forme de transition de _shared/appel-service.ts, lot B).
-- Même clé, lue au même endroit qu'avant : l'expression qui suivait 'Bearer ' est
-- reprise telle quelle (variable déjà lue, ou même sous-requête sur le Vault, alors
-- évaluée une seconde fois). Aucun helper, aucune nouvelle variable, aucune valeur de
-- secret dans ce fichier.
--
-- Seul changement par objet : la paire 'apikey', <clé> ajoutée devant
-- 'Authorization', 'Bearer ' || <clé>. Rien d'autre : ni logique, ni search_path,
-- ni propriétaire, ni signature, ni droits (aucun GRANT ni REVOKE).
--
-- 24 fonctions de public (définition LIVE relue le 14/12/2026 par
-- pg_get_functiondef) et 8 jobs pg_cron dont la commande appelle net.http_post.
-- Exclues, traitées à part : fn_envoyer_otp_signature (circuit SMS du staging) et
-- fn_pointer_arrivee (corps épinglé par les bancs de #1236 et #1239).
-- Hors lot : les appels par private.fn_appeler_edge_critique (x-jolene-cron-secret).
--
-- Définitions d'avant et inventaire : db/lot-c-cles-api/ (retour arrière).
-- Preuves : tests/node/cles-api-lot-c.node.mjs, tests/postgres/cles-api-lot-c.pg17.mjs.

-- ── 1. Préflight : corps LIVE relu, ou corps de cette migration (rejeu) ──────
DO $lot_c_preflight$
DECLARE
  r record;
  p record;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL THEN
    RAISE EXCEPTION 'LOT_C_PREFLIGHT : inventaire SECURITY DEFINER absent';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('dec_email_contrat_a_signer()', 'b8fa47fa053ba25fdb81c8940b681bfe', '214136e11a10f6b84407e4a0dd835257', 'search_path=""', 'trigger', false, NULL),
    ('dec_email_contrat_signe_complet()', 'e82e92b81735c406e35bb5340f28c6a5', '696d9f335f681c731f070192f9e8a5ee', 'search_path=""', 'trigger', false, NULL),
    ('dec_email_invitation_equipe_etab()', '5b7341a22bbdd8f31bbae6da0775139f', 'd79e4637db7aa6d0f80b8e3ed38b0691', 'search_path=""', 'trigger', false, NULL),
    ('dec_notif_signature_soignant_recue()', '1c07fc484466358ba0975d2ba2b8a4b9', '31c270fe4711b4a43dba75774057a876', 'search_path=""', 'trigger', false, NULL),
    ('dec_push_contrat_a_signer()', '3d2227081bec9d55d34d2a232a703b43', '8d64587b1bdf246402f24f2421060432', 'search_path=""', 'trigger', false, NULL),
    ('dec_push_contrat_signe_complet()', '5900565c77313d0ca019c5b933c1b9d0', '3197b30f0e3796738594f01ce13892d3', 'search_path=""', 'trigger', false, NULL),
    ('fn_admin_lever_suspension(uuid,text)', '67b884c7a6458a82481bb584066ae3f5', 'a79c8aa015d5115149c929df4c634c02', 'search_path=public, extensions', 'jsonb', true, 'ADMIN_EST_ADMIN_VALIDE'),
    ('fn_demander_confirmations_presence()', 'bb6a0a999b08c8277b085eff7165d987', 'aefbd374467266fb6d014a9de25f2ae0', 'search_path=public', 'jsonb', false, NULL),
    ('fn_detecter_noshow_et_remplacer()', '57264c4830f4baedd673ce18be368da1', 'f21390cdc6016b0f53de8a1b6a29e0dc', 'search_path=public', 'jsonb', false, NULL),
    ('fn_enregistrer_numero_dpae(uuid,text)', '0d6fb5c6692759e3972746d8dbc196f9', '247c0d077bfe6baa6359ee8117efac71', 'search_path=public', 'jsonb', true, 'MIXTE_TENANT_ADMIN'),
    ('fn_envoyer_message_contact(text,text,text)', '56c11d293f6efd76ef40c0c9f9768193', 'cdb0cc05b4cdb5d4076e469c9ba6fc56', 'search_path=""', 'jsonb', true, 'MIXTE_TENANT_ADMIN'),
    ('fn_envoyer_rappels_notation_j1()', 'e137e0dbd0ecc43278a4cdcd2680bf7b', 'a85d0571382c95cf0987bb3b3afdd620', 'search_path=public, extensions', 'jsonb', false, NULL),
    ('fn_escalade_remplacement_non_pourvu()', 'fdf0ea8de87c157c005fe8d9e5c2b460', '42c19511d733c818de7835e1548701d9', 'search_path=public', 'jsonb', false, NULL),
    ('fn_matching_inverse_dispos()', '2a570cb7a14f016dbe9887e4eaf82430', '87d07251a2df39cf16ebe6eebd86bd3a', 'search_path=public', 'jsonb', false, NULL),
    ('fn_rappel_dpae_quotidien()', '9416fc56d1f28cd3438e4f7bcfc6ed2b', '4499bde18c3665816e2211ec1c9b90f9', 'search_path=public', 'jsonb', false, NULL),
    ('fn_rappel_pointage_arrivee()', '80ccabf19ec521a231219f8c506e8ccd', '607a17aeafe87f42ba20fc97fc4b0591', 'search_path=public', 'jsonb', false, NULL),
    ('fn_sourcing_lancer_import(text)', 'f7f64592b048ede63364b9b48fadd4e4', 'd5d91711c77fd1881cf382f571f75662', 'search_path=pg_catalog, public, auth, vault, extensions', 'jsonb', true, 'MIXTE_TENANT_ADMIN'),
    ('fn_trg_auto_notify_mission_urgente()', '9496cc749e6d84434dc3f37af4330515', '2ef9a8415104258e54bf66f125317dda', 'search_path=public, extensions', 'trigger', false, NULL),
    ('fn_trg_compteur_absences_sans_prevenir()', 'e77de6c3cb7002a000d315793a33a845', 'd40ef473e3a16e00ee4d446f0dc3dc9d', 'search_path=public, extensions', 'trigger', false, NULL),
    ('fn_trg_favori_nouvelle_mission()', '276ed8cd8318a26f95902669c71f509e', '4083aec7d45624b9305e45b0711675c7', 'search_path=public, extensions', 'trigger', false, NULL),
    ('fn_trg_litige_notify_support()', '2501cc11a1489027084fdbdaed6c8532', '16a6d8cf800c510818a235e3d5add3c3', 'search_path=public, extensions', 'trigger', false, NULL),
    ('fn_trigger_regen_pdf_immediate(uuid)', '474439c3db1d6ecc4df6cbaf5d952329', '7bd855e385dcfb580c91d3d2e919d780', 'search_path=public', 'bigint', false, NULL),
    ('fn_tripwire_alerte(text,text)', 'fb5518d1b26e0ceeeac0fe4183092663', 'ae94fcda63d7ec3fb1e1650c529e5745', 'search_path=public', 'void', false, NULL),
    ('fn_vagues_notification_urgentes()', '5bd6c42b146dcc229448a7af289e4514', 'f130d69e54811bcdac065fc364071204', 'search_path=public', 'jsonb', false, NULL)
  ) AS v(signature, md5_avant, md5_apres, config, retour, execute_authenticated, categorie) LOOP
    SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.' || r.signature);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'LOT_C_PREFLIGHT : % absente', r.signature;
    END IF;
    IF pg_catalog.md5(p.prosrc) NOT IN (r.md5_avant, r.md5_apres) THEN
      RAISE EXCEPTION 'LOT_C_PREFLIGHT : % différente de la définition LIVE relue (md5 %)', r.signature, pg_catalog.md5(p.prosrc);
    END IF;
    IF NOT p.prosecdef OR p.provolatile <> 'v'
       OR p.proconfig IS DISTINCT FROM ARRAY[r.config]::text[]
       OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
       OR pg_catalog.format_type(p.prorettype, NULL) <> r.retour THEN
      RAISE EXCEPTION 'LOT_C_PREFLIGHT : % : attributs inattendus', r.signature;
    END IF;
    IF pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') IS DISTINCT FROM r.execute_authenticated
       OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'LOT_C_PREFLIGHT : % : droits inattendus', r.signature;
    END IF;
    -- Lignes d'inventaire tenues à jour par cette migration : alignées sur le corps LIVE (ou déjà sur le nouveau).
    IF r.categorie IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM private.security_definer_inventory i
          WHERE i.signature = r.signature AND i.categorie = r.categorie
            AND i.definition_md5 IN (r.md5_avant, r.md5_apres)) THEN
      RAISE EXCEPTION 'LOT_C_PREFLIGHT : % : inventaire SECURITY DEFINER inattendu', r.signature;
    END IF;
  END LOOP;
END;
$lot_c_preflight$;

-- ── 2. Fonctions : définition LIVE, en-tête apikey ajouté ────────────────────
CREATE OR REPLACE FUNCTION public.dec_email_contrat_a_signer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $lot_c_dec_email_contrat_a_signer$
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
        'apikey', (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        ),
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
$lot_c_dec_email_contrat_a_signer$;

CREATE OR REPLACE FUNCTION public.dec_email_contrat_signe_complet()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $lot_c_dec_email_contrat_signe_complet$
DECLARE
  v_lien text;
BEGIN
  IF private.fn_contrat_lie_compte_test(
       NEW.mission_id, NEW.soignant_id, NEW.etablissement_id
     ) IS NOT FALSE THEN
    RETURN NEW;
  END IF;

  -- Ne tirer que sur transition vers SIGNE_COMPLET
  IF OLD.statut = 'SIGNE_COMPLET' OR NEW.statut != 'SIGNE_COMPLET' THEN
    RETURN NEW;
  END IF;

  v_lien := 'https://jolene.app/contrat/' || NEW.id::text;

  -- Email soignant
  BEGIN
    PERFORM net.http_post(
      url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-email',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        ),
        'Authorization', 'Bearer ' || (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        )
      ),
      body := jsonb_build_object(
        'type', 'CONTRAT_SIGNE',
        'destinataire_id', NEW.soignant_id,
        'data', jsonb_build_object(
          'numero_contrat', NEW.numero_contrat,
          'lien', v_lien
        )
      )
    );
  EXCEPTION WHEN OTHERS THEN NULL; END;

  -- Email étab
  BEGIN
    PERFORM net.http_post(
      url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-email',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        ),
        'Authorization', 'Bearer ' || (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        )
      ),
      body := jsonb_build_object(
        'type', 'CONTRAT_SIGNE',
        'destinataire_id', NEW.etablissement_id,
        'data', jsonb_build_object(
          'numero_contrat', NEW.numero_contrat,
          'lien', v_lien
        )
      )
    );
  EXCEPTION WHEN OTHERS THEN NULL; END;

  -- Audit
  INSERT INTO public.journaux_audit (
    acteur_id, type_acteur, action, type_ressource, id_ressource, details
  ) VALUES (
    '00000000-0000-0000-0000-000000000000', 'SYSTEME',
    'CONTRAT_SIGNE', 'contrat_mission', NEW.id,
    jsonb_build_object(
      'evenement', 'CONTRAT_SIGNE_COMPLET_AUTO',
      'numero_contrat', NEW.numero_contrat,
      'type_contrat', NEW.type_contrat,
      'mode_signature', NEW.mode_signature,
      'dpae_requise', public.fn_type_contrat_salarie(NEW.type_contrat)
    )
  );

  RETURN NEW;
END;
$lot_c_dec_email_contrat_signe_complet$;

CREATE OR REPLACE FUNCTION public.dec_email_invitation_equipe_etab()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $lot_c_dec_email_invitation_equipe_etab$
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
        'apikey', (
          SELECT decrypted_secret FROM vault.decrypted_secrets
           WHERE name = 'service_role_key' LIMIT 1
        ),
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
$lot_c_dec_email_invitation_equipe_etab$;

CREATE OR REPLACE FUNCTION public.dec_notif_signature_soignant_recue()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $lot_c_dec_notif_signature_soignant_recue$
DECLARE
  v_lien text;
BEGIN
  IF private.fn_contrat_lie_compte_test(
       NEW.mission_id, NEW.soignant_id, NEW.etablissement_id
     ) IS NOT FALSE THEN
    RETURN NEW;
  END IF;

  IF NEW.signature_soignant IS NOT TRUE THEN RETURN NEW; END IF;
  IF OLD.signature_soignant = TRUE THEN RETURN NEW; END IF;
  IF NEW.signature_etablissement IS TRUE THEN RETURN NEW; END IF;
  IF NEW.statut IN ('SIGNE_COMPLET','ANNULE','EXPIRE','REFUSE') THEN RETURN NEW; END IF;
  v_lien := 'https://jolene.app/contrat/' || NEW.id::text;
  BEGIN
    PERFORM net.http_post(
      url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-email',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        ),
        'Authorization', 'Bearer ' || (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        )
      ),
      body := jsonb_build_object(
        'type', 'CONTRAT_A_SIGNER',
        'destinataire_id', NEW.etablissement_id,
        'data', jsonb_build_object(
          'numero_contrat', NEW.numero_contrat,
          'type_contrat', NEW.type_contrat,
          'lien', v_lien,
          'signataire_precedent', 'soignant'
        )
      )
    );
  EXCEPTION WHEN OTHERS THEN NULL; END;
  BEGIN
    PERFORM net.http_post(
      url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-push',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        ),
        'Authorization', 'Bearer ' || (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        )
      ),
      body := jsonb_build_object(
        'destinataire_id', NEW.etablissement_id,
        'type_evenement', 'CONTRAT_A_SIGNER',
        'titre', 'Le soignant a signé — à votre tour',
        'corps', 'Le contrat ' || COALESCE(NEW.numero_contrat, '') || ' attend votre signature.',
        'data', jsonb_build_object('contrat_id', NEW.id, 'lien', v_lien)
      )
    );
  EXCEPTION WHEN OTHERS THEN NULL; END;
  RETURN NEW;
END;
$lot_c_dec_notif_signature_soignant_recue$;

CREATE OR REPLACE FUNCTION public.dec_push_contrat_a_signer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $lot_c_dec_push_contrat_a_signer$
BEGIN
  IF private.fn_contrat_lie_compte_test(
       NEW.mission_id, NEW.soignant_id, NEW.etablissement_id
     ) IS NOT FALSE THEN
    RETURN NEW;
  END IF;

  IF NEW.statut NOT IN ('EN_ATTENTE_SIGNATURES', 'EN_ATTENTE_SIGNATURE') THEN
    RETURN NEW;
  END IF;
  BEGIN
    PERFORM net.http_post(
      url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-push',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        ),
        'Authorization', 'Bearer ' || (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        )
      ),
      body := jsonb_build_object(
        'destinataire_id', NEW.soignant_id,
        'type_evenement', 'CONTRAT_A_SIGNER',
        'titre', 'Contrat à signer',
        'corps', 'Vous avez un nouveau contrat ' || COALESCE(NEW.numero_contrat, '') || ' à signer.',
        'data', jsonb_build_object(
          'contrat_id', NEW.id,
          'lien', 'https://jolene.app/contrat/' || NEW.id::text
        )
      )
    );
  EXCEPTION WHEN OTHERS THEN NULL; END;
  RETURN NEW;
END;
$lot_c_dec_push_contrat_a_signer$;

CREATE OR REPLACE FUNCTION public.dec_push_contrat_signe_complet()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $lot_c_dec_push_contrat_signe_complet$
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
        'apikey', (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        ),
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
        'apikey', (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'service_role_key'
          LIMIT 1
        ),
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
$lot_c_dec_push_contrat_signe_complet$;

CREATE OR REPLACE FUNCTION public.fn_admin_lever_suspension(p_soignant_id uuid, p_raison text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $lot_c_fn_admin_lever_suspension$
DECLARE v_uid UUID := auth.uid(); v_soignant RECORD; v_url TEXT; v_token TEXT;
BEGIN
  IF NOT est_admin() THEN RETURN jsonb_build_object('success', false, 'error', 'Accès admin uniquement'); END IF;
  IF p_raison IS NULL OR LENGTH(TRIM(p_raison)) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Raison requise');
  END IF;

  SELECT id, prenom, statut_compte INTO v_soignant FROM soignants WHERE id = p_soignant_id;
  IF v_soignant IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Soignant introuvable'); END IF;
  IF v_soignant.statut_compte = 'ACTIF' THEN RETURN jsonb_build_object('success', false, 'error', 'Compte déjà actif'); END IF;

  UPDATE soignants SET
    statut_compte = 'ACTIF', suspension_raison = NULL, suspension_le = NULL,
    nb_absences_sans_prevenir_6_mois = 0, modifie_le = NOW()
  WHERE id = p_soignant_id;

  INSERT INTO notifications (destinataire_id, type_destinataire, type, titre, corps, lien)
  VALUES (
    p_soignant_id, 'SOIGNANT', 'SYSTEM',
    '✅ Compte réactivé',
    'Votre compte est réactivé. Vous pouvez à nouveau candidater aux missions. Raison : ' || p_raison,
    '/soignant/tableau-de-bord'
  );

  PERFORM public.fn_ecrire_audit_safe(
    p_acteur_id := v_uid, p_type_acteur := 'ADMIN_PLATEFORME',
    p_action := 'COMPTE_LEVEE_SUSPENSION', p_type_ressource := 'soignant', p_id_ressource := p_soignant_id,
    p_details := jsonb_build_object('raison', p_raison)
  );

  BEGIN
    v_url := 'https://flripxtsyegjshnhzjkz.supabase.co';
    v_token := public.fn_lire_secret_cron();
    IF v_url IS NOT NULL AND v_token IS NOT NULL THEN
      PERFORM net.http_post(
        url := v_url || '/functions/v1/send-email',
        headers := jsonb_build_object('Content-Type','application/json','apikey',v_token,'Authorization','Bearer '||v_token),
        body := jsonb_build_object(
          'type', 'COMPTE_REACTIVE', 'destinataire_id', p_soignant_id,
          'data', jsonb_build_object('prenom', v_soignant.prenom, 'raison', p_raison)
        )
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN NULL; END;

  RETURN jsonb_build_object('success', true);
END;
$lot_c_fn_admin_lever_suspension$;

CREATE OR REPLACE FUNCTION public.fn_demander_confirmations_presence()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $lot_c_fn_demander_confirmations_presence$
DECLARE
  v_m RECORD;
  v_nb int := 0;
  v_relances int := 0;
  v_alertes_etab int := 0;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
  v_corps text;
  -- Lot 17 : fenêtres en configuration (défauts = anciennes valeurs en dur).
  v_j1_min int := GREATEST(1, fn_param_num('confirmation_j1_min_h', 12)::int);
  v_j1_max int := GREATEST(2, fn_param_num('confirmation_j1_max_h', 36)::int);
  v_relance_max int := GREATEST(3, fn_param_num('relance_presence_max_h', 12)::int);
  v_alerte_etab int := GREATEST(2, fn_param_num('alerte_etab_presence_h', 6)::int);
BEGIN
  BEGIN
    v_token := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1);
  EXCEPTION WHEN OTHERS THEN v_token := NULL; END;

  -- ① Demande J-1 (existant) — désormais avec PUSH NATIF (A4).
  FOR v_m IN
    SELECT m.id, m.intitule, m.debut_le, m.soignant_assigne_id
    FROM missions m
    WHERE m.statut = 'ASSIGNEE'
      AND m.soignant_assigne_id IS NOT NULL
      AND m.presence_confirmee_le IS NULL
      AND m.debut_le BETWEEN NOW() + make_interval(hours => v_j1_min) AND NOW() + make_interval(hours => v_j1_max)
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.destinataire_id = m.soignant_assigne_id AND n.type = 'RAPPEL_MISSION'
          AND n.lien = '/soignant/missions/' || m.id
          AND n.cree_le > NOW() - INTERVAL '20 hours')
  LOOP
    v_corps := '"' || fn_html_escape(v_m.intitule) || '" démarre le ' ||
      TO_CHAR(v_m.debut_le AT TIME ZONE 'Europe/Paris', 'DD/MM à HH24:MI') ||
      '. Confirme ta présence en 1 clic — l''établissement compte sur toi.';

    INSERT INTO notifications (destinataire_id, type, titre, corps, lien, type_destinataire)
    VALUES (v_m.soignant_assigne_id, 'RAPPEL_MISSION', 'Ta mission demain — Je serai là ✓',
      v_corps, '/soignant/missions/' || v_m.id, 'SOIGNANT');

    IF v_token IS NOT NULL THEN
      BEGIN
        PERFORM net.http_post(
          url := v_url || '/functions/v1/send-push',
          headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_token, 'Authorization', 'Bearer ' || v_token),
          body := jsonb_build_object(
            'destinataire_id', v_m.soignant_assigne_id, 'type_evenement', 'RAPPEL_MISSION',
            'titre', 'Ta mission demain — Je serai là ✓', 'corps', v_corps,
            'data', jsonb_build_object('mission_id', v_m.id, 'lien', '/soignant/missions/' || v_m.id)
          )
        );
      EXCEPTION WHEN OTHERS THEN NULL; END;
    END IF;

    v_nb := v_nb + 1;
  END LOOP;

  -- ② Relance H-12 → H-2 si toujours pas confirmée (A4).
  FOR v_m IN
    SELECT m.id, m.intitule, m.debut_le, m.soignant_assigne_id
    FROM missions m
    WHERE m.statut = 'ASSIGNEE'
      AND m.soignant_assigne_id IS NOT NULL
      AND m.presence_confirmee_le IS NULL
      AND m.debut_le BETWEEN NOW() + INTERVAL '2 hours' AND NOW() + make_interval(hours => v_relance_max)
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.destinataire_id = m.soignant_assigne_id AND n.type = 'RAPPEL_MISSION'
          AND n.lien = '/soignant/missions/' || m.id || '?relance=1'
          AND n.cree_le > NOW() - INTERVAL '10 hours')
  LOOP
    v_corps := 'Toujours partante pour "' || fn_html_escape(v_m.intitule) || '" (' ||
      TO_CHAR(v_m.debut_le AT TIME ZONE 'Europe/Paris', 'HH24:MI') ||
      ') ? Confirme en 1 clic — sans nouvelle de ta part, l''établissement sera prévenu.';

    INSERT INTO notifications (destinataire_id, type, titre, corps, lien, type_destinataire)
    VALUES (v_m.soignant_assigne_id, 'RAPPEL_MISSION', '⏰ Dernière ligne droite — confirme ta mission',
      v_corps, '/soignant/missions/' || v_m.id || '?relance=1', 'SOIGNANT');

    IF v_token IS NOT NULL THEN
      BEGIN
        PERFORM net.http_post(
          url := v_url || '/functions/v1/send-push',
          headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_token, 'Authorization', 'Bearer ' || v_token),
          body := jsonb_build_object(
            'destinataire_id', v_m.soignant_assigne_id, 'type_evenement', 'RAPPEL_MISSION',
            'titre', '⏰ Dernière ligne droite — confirme ta mission', 'corps', v_corps,
            'data', jsonb_build_object('mission_id', v_m.id, 'lien', '/soignant/missions/' || v_m.id)
          )
        );
      EXCEPTION WHEN OTHERS THEN NULL; END;
    END IF;

    v_relances := v_relances + 1;
  END LOOP;

  -- ③ Alerte préventive ÉTABLISSEMENT à H-6 si toujours rien (A4).
  FOR v_m IN
    SELECT m.id, m.intitule, m.debut_le, m.etablissement_id
    FROM missions m
    WHERE m.statut = 'ASSIGNEE'
      AND m.soignant_assigne_id IS NOT NULL
      AND m.presence_confirmee_le IS NULL
      AND m.debut_le BETWEEN NOW() + INTERVAL '2 hours' AND NOW() + make_interval(hours => v_alerte_etab)
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.destinataire_id = m.etablissement_id AND n.type = 'SYSTEM'
          AND n.lien = '/etablissement/missions/' || m.id
          AND n.titre LIKE 'Présence non confirmée%'
          AND n.cree_le > NOW() - INTERVAL '10 hours')
  LOOP
    INSERT INTO notifications (destinataire_id, type, titre, corps, lien, type_destinataire)
    VALUES (v_m.etablissement_id, 'SYSTEM', 'Présence non confirmée ⚠️',
      'Le soignant de "' || fn_html_escape(v_m.intitule) || '" (' ||
      TO_CHAR(v_m.debut_le AT TIME ZONE 'Europe/Paris', 'DD/MM HH24:MI') ||
      ') n''a pas confirmé sa présence malgré nos relances. En cas d''absence, un remplacement sera proposé en priorité aux candidats de la mission.',
      '/etablissement/missions/' || v_m.id, 'ETABLISSEMENT');
    v_alertes_etab := v_alertes_etab + 1;
  END LOOP;

  RETURN jsonb_build_object('success', TRUE, 'demandes', v_nb, 'relances', v_relances, 'alertes_etab', v_alertes_etab);
END;
$lot_c_fn_demander_confirmations_presence$;

CREATE OR REPLACE FUNCTION public.fn_detecter_noshow_et_remplacer()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $lot_c_fn_detecter_noshow_et_remplacer$
DECLARE
  v_m record;
  v_escrow public.paiements_escrow%ROWTYPE;
  v_remplacement_id uuid;
  v_traites integer := 0;
  v_remplacements integer := 0;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
  v_s uuid;
  v_corps text;
  v_rows integer;
  v_constraint text;
  v_admin uuid;
  v_blocage_publication jsonb;
  v_refund_result jsonb;
  v_finance_en_revue boolean;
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
     WHERE m.statut IN ('ASSIGNEE', 'EN_COURS')
       AND m.soignant_assigne_id IS NOT NULL
       AND COALESCE(m.est_arret_maladie, false) = false
       AND m.debut_le < now() - interval '30 minutes'
       AND m.debut_le > now() - interval '4 hours'
       AND m.fin_le > now() + interval '1 hour'
       AND NOT EXISTS (
         SELECT 1 FROM public.presences p
          WHERE p.mission_id = m.id AND p.soignant_id = m.soignant_assigne_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.missions r WHERE r.remplacement_de_mission_id = m.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
          WHERE n.destinataire_id = m.etablissement_id AND n.type = 'SYSTEM'
            AND n.lien = '/etablissement/missions/' || m.id
            AND n.titre LIKE 'Aucun pointage%'
            AND n.cree_le > now() - interval '6 hours'
       )
     ORDER BY m.id
     FOR UPDATE OF m SKIP LOCKED
  LOOP
    v_remplacement_id := NULL;
    v_escrow := NULL;
    v_blocage_publication := NULL;
    v_refund_result := NULL;
    v_finance_en_revue := false;

    -- Ces contrôles utilisent un nouveau snapshot après l'acquisition du
    -- verrou et couvrent les écritures concurrentes de présence/EPI/remplacement.
    IF COALESCE(v_m.est_arret_maladie, false)
       OR v_m.statut NOT IN ('ASSIGNEE', 'EN_COURS')
       OR EXISTS (
         SELECT 1 FROM public.presences p
          WHERE p.mission_id = v_m.id
            AND p.soignant_id = v_m.soignant_assigne_id
       )
       OR EXISTS (
         SELECT 1 FROM public.missions r
          WHERE r.remplacement_de_mission_id = v_m.id
       ) THEN
      CONTINUE;
    END IF;

    IF COALESCE(v_m.garantie_remplacement, false) THEN
      BEGIN
      -- Le verrou mission est déjà détenu. Verrouiller ensuite l'escrow dans
      -- le même ordre que les RPC de débit empêche un nouveau claim concurrent.
      -- Un débit certain est remboursé avec reverse_transfer ; un appel Stripe
      -- déjà ambigu reste gelé pour rapprochement humain, jamais silencieux.
      SELECT pe.*
        INTO v_escrow
        FROM public.paiements_escrow pe
       WHERE pe.mission_id = v_m.id
       ORDER BY pe.cree_le DESC
       LIMIT 1
       FOR UPDATE;

      IF FOUND THEN
        IF v_escrow.statut = 'INITIE'
           AND v_escrow.stripe_payment_intent_id IS NULL
           AND v_escrow.stripe_charge_id IS NULL
           AND v_escrow.stripe_payout_id IS NULL
           AND COALESCE(v_escrow.tentatives_debit, 0) = 0 THEN
          UPDATE public.paiements_escrow
             SET statut = 'REMBOURSE',
                 erreur = 'No-show avant débit Stripe',
                 modifie_le = now()
           WHERE id = v_escrow.id
             AND statut = 'INITIE'
             AND stripe_payment_intent_id IS NULL
             AND stripe_charge_id IS NULL
             AND stripe_payout_id IS NULL
             AND COALESCE(tentatives_debit, 0) = 0;
          GET DIAGNOSTICS v_rows = ROW_COUNT;
          IF v_rows <> 1 THEN
            RAISE EXCEPTION 'Neutralisation escrow no-show concurrente refusée.'
              USING ERRCODE = 'P0001';
          END IF;
          UPDATE public.escrow_exposition_releases
             SET statut = 'REGLE'
           WHERE paiement_escrow_id = v_escrow.id AND statut = 'ACTIF';
          UPDATE public.escrow_release_queue
             SET statut = 'ECHEC',
                 erreur = 'Mission classée no-show avant débit',
                 traite_le = now()
           WHERE paiement_escrow_id = v_escrow.id
             AND statut IN ('EN_ATTENTE', 'EN_COURS');
          INSERT INTO public.journaux_audit (
            acteur_id, type_acteur, action, type_ressource, id_ressource,
            details, navigateur_acteur
          ) VALUES (
            '00000000-0000-0000-0000-000000000000'::uuid,
            'SYSTEME', 'ADMIN_ACTION', 'paiement_escrow', v_escrow.id,
            jsonb_build_object(
              'evenement', 'ESCROW_ANNULE_NO_SHOW_AVANT_DEBIT',
              'mission_id', v_m.id
            ),
            'fn_detecter_noshow_et_remplacer'
          );
        ELSIF v_escrow.statut IN ('DEBITE', 'DISPONIBLE') THEN
          v_refund_result := public.fn_escrow_rembourser(
            v_escrow.id,
            v_escrow.honoraires_cents,
            true,
            'No-show constaté avant remplacement garanti'
          );
          IF COALESCE((v_refund_result->>'success')::boolean, false) IS NOT TRUE THEN
            RAISE EXCEPTION 'Remboursement escrow no-show impossible: %',
              v_refund_result USING ERRCODE = 'P0001';
          END IF;
        ELSIF v_escrow.statut NOT IN (
          'REMBOURSE_EN_COURS', 'REMBOURSE', 'ECHOUE'
        ) THEN
          v_finance_en_revue := true;
        END IF;
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.stripe_transfers st
        WHERE st.mission_id = v_m.id
          AND st.statut NOT IN ('ECHOUE', 'ANNULEE', 'REMBOURSE')
      ) OR EXISTS (
        SELECT 1 FROM public.paiements_soignant ps
        WHERE ps.mission_id = v_m.id
      ) OR EXISTS (
        SELECT 1 FROM public.factures_honoraires fh
        WHERE fh.mission_id = v_m.id
          AND fh.statut NOT IN ('ANNULEE', 'REMPLACEE', 'ERREUR_GENERATION')
      ) THEN
        v_finance_en_revue := true;
      END IF;

      IF v_finance_en_revue THEN
        INSERT INTO public.journaux_audit (
          acteur_id, type_acteur, action, type_ressource, id_ressource,
          details, navigateur_acteur
        ) VALUES (
          '00000000-0000-0000-0000-000000000000'::uuid,
          'SYSTEME', 'ADMIN_ACTION', 'mission', v_m.id,
          jsonb_build_object(
            'evenement', 'NO_SHOW_RAPPROCHEMENT_FINANCIER_REQUIS',
            'paiement_escrow_id', v_escrow.id,
            'escrow_statut', v_escrow.statut
          ),
          'fn_detecter_noshow_et_remplacer'
        );
      END IF;

      -- Le cron est exécuté avec service_role, que le trigger onboarding laisse
      -- volontairement passer. La vérification explicite est donc obligatoire.
      v_blocage_publication := public.fn_blocage_publication_etab(
        v_m.etablissement_id
      );

      IF v_blocage_publication IS NOT NULL OR v_finance_en_revue THEN
        UPDATE public.missions m
           SET statut = 'ABSENCE',
               absence_sans_prevenir = true,
               modifie_le = now()
         WHERE m.id = v_m.id
           AND m.statut = v_m.statut
           AND m.soignant_assigne_id = v_m.soignant_assigne_id
           AND COALESCE(m.est_arret_maladie, false) = false
           AND m.debut_le < now() - interval '30 minutes'
           AND m.debut_le > now() - interval '4 hours'
           AND m.fin_le > now() + interval '1 hour'
           AND NOT EXISTS (
             SELECT 1 FROM public.presences p
              WHERE p.mission_id = m.id
                AND p.soignant_id = m.soignant_assigne_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM public.missions r
              WHERE r.remplacement_de_mission_id = m.id
           );
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        IF v_rows <> 1 THEN
          RAISE EXCEPTION 'Classification no-show concurrente refusée.'
            USING ERRCODE = 'P0004';
        END IF;

        v_traites := v_traites + 1;
        IF v_blocage_publication IS NOT NULL THEN
          FOR v_admin IN
            SELECT ea.user_id FROM public.equipe_admin ea
            WHERE ea.actif AND ea.user_id IS NOT NULL
          LOOP
            INSERT INTO public.notifications (
              destinataire_id, type_destinataire, type, titre, corps, lien,
              type_ressource, id_ressource
            ) VALUES (
              v_admin, 'ADMIN', 'SYSTEM',
              'No-show — remplacement à traiter manuellement ⚠️',
              'Le no-show est enregistré mais la publication automatique est bloquée : '
                || COALESCE(
                  v_blocage_publication->>'message',
                  v_blocage_publication->>'error', 'gate établissement'
                ) || '.',
              '/admin/missions', 'mission', v_m.id
            );
          END LOOP;
        END IF;
        IF v_finance_en_revue THEN
          FOR v_admin IN
            SELECT ea.user_id FROM public.equipe_admin ea
            WHERE ea.actif AND ea.user_id IS NOT NULL
          LOOP
            INSERT INTO public.notifications (
              destinataire_id, type_destinataire, type, titre, corps, lien,
              type_ressource, id_ressource
            ) VALUES (
              v_admin, 'ADMIN', 'SYSTEM',
              'No-show — rapprochement financier requis ⚠️',
              'Le no-show est enregistré, mais le rail financier de la mission originale doit être rapproché avant tout remplacement. Escrow : '
                || COALESCE(v_escrow.statut, 'artefact financier externe') || '.',
              '/admin/finances', 'mission', v_m.id
            );
          END LOOP;
        END IF;
        INSERT INTO public.notifications (
          destinataire_id, type, titre, corps, lien, type_destinataire
        ) VALUES (
          v_m.etablissement_id, 'SYSTEM',
          'Aucun pointage — remplacement en revue ⚠️',
          'Aucun pointage détecté 30 min après le début de « '
            || public.fn_html_escape(v_m.intitule)
            || ' ». Le no-show est enregistré ; la publication automatique du remplacement est suspendue '
            || CASE
                 WHEN v_blocage_publication IS NOT NULL AND v_finance_en_revue
                   THEN 'par un contrôle de conformité et un rapprochement financier.'
                 WHEN v_blocage_publication IS NOT NULL
                   THEN 'par un contrôle de conformité.'
                 ELSE 'dans l’attente du rapprochement financier.'
               END
            || ' L’équipe admin est alertée.',
          '/etablissement/missions/' || v_m.id, 'ETABLISSEMENT'
        );
      ELSE
      -- Le sous-bloc est un sous-transaction : si l'index unique arbitre une
      -- course, le passage temporaire à ABSENCE est lui aussi annulé.
      BEGIN
        UPDATE public.missions m
           SET statut = 'ABSENCE',
               absence_sans_prevenir = true,
               modifie_le = now()
         WHERE m.id = v_m.id
           AND m.statut = v_m.statut
           AND m.soignant_assigne_id = v_m.soignant_assigne_id
           AND COALESCE(m.est_arret_maladie, false) = false
           AND m.debut_le < now() - interval '30 minutes'
           AND m.debut_le > now() - interval '4 hours'
           AND m.fin_le > now() + interval '1 hour'
           AND NOT EXISTS (
             SELECT 1 FROM public.presences p
              WHERE p.mission_id = m.id
                AND p.soignant_id = m.soignant_assigne_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM public.missions r
              WHERE r.remplacement_de_mission_id = m.id
           );
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        IF v_rows <> 1 THEN
          RAISE EXCEPTION 'Classification no-show concurrente refusée.'
            USING ERRCODE = 'P0004';
        END IF;

        INSERT INTO public.missions(
          etablissement_id, intitule, description, service,
          profession_requise, specialite_medicale_requise, accepte_non_specialises,
          debut_le, fin_le, duree_heures, taux_horaire_base,
          type_contrat_recherche, mode_remuneration, retrocession_pct,
          mission_source, statut, mode_attribution,
          est_urgente, niveau_urgence, garantie_remplacement,
          remplacement_de_mission_id
        ) VALUES (
          v_m.etablissement_id,
          'REMPLACEMENT URGENT — ' || v_m.intitule,
          COALESCE(v_m.description, '') || E'\n\n[Mission de remplacement générée automatiquement — garantie Jolene]',
          v_m.service,
          v_m.profession_requise, v_m.specialite_medicale_requise,
          v_m.accepte_non_specialises,
          greatest(v_m.debut_le, now() + interval '15 minutes'), v_m.fin_le,
          round(extract(epoch FROM (
            v_m.fin_le - greatest(v_m.debut_le, now() + interval '15 minutes')
          )) / 3600.0, 2),
          v_m.taux_horaire_base, v_m.type_contrat_recherche,
          v_m.mode_remuneration, v_m.retrocession_pct,
          'REMPLACEMENT', 'OUVERTE', 'PREMIER_ARRIVE',
          true, 3, true, v_m.id
        ) RETURNING id INTO v_remplacement_id;
      EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
        IF v_constraint = 'uniq_missions_remplacement_direct'
           AND EXISTS (
             SELECT 1 FROM public.missions r
              WHERE r.remplacement_de_mission_id = v_m.id
           ) THEN
          RAISE EXCEPTION 'Remplacement no-show concurrent déjà publié.'
            USING ERRCODE = 'P0004';
        END IF;
        RAISE;
      END;

      v_traites := v_traites + 1;
      v_remplacements := v_remplacements + 1;
      v_corps := public.fn_html_escape(v_m.intitule) || ' — ' ||
        COALESCE(v_m.etab_ville, '') || ', MAINTENANT à ' ||
        COALESCE(v_m.taux_horaire_base::text, '?') || ' €/h. Acceptez en 1 clic.';

      -- Les anciens candidats restent prioritaires, mais sont revalidés sur
      -- la profession et le contrat de la nouvelle mission.
      FOR v_s IN
        SELECT c.soignant_id
          FROM public.candidatures c
         WHERE c.mission_id = v_m.id
           AND c.soignant_id IS NOT NULL
           AND c.soignant_id <> v_m.soignant_assigne_id
           AND c.statut::text NOT IN ('ACCEPTEE', 'RETIREE', 'ANNULEE')
           AND public.fn_soignant_eligible_mission(c.soignant_id, v_remplacement_id, true)
           AND NOT public.fn_est_exclu(c.soignant_id, v_m.etablissement_id)
      LOOP
        INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
        VALUES (
          v_s, 'POOL_URGENCE',
          '🎯 Une mission où tu avais postulé se libère — priorité à toi',
          v_corps, '/soignant/missions/' || v_remplacement_id, 'SOIGNANT'
        );
        IF v_token IS NOT NULL THEN
          BEGIN
            PERFORM net.http_post(
              url := v_url || '/functions/v1/send-push',
              headers := jsonb_build_object(
                'Content-Type', 'application/json', 'apikey', v_token, 'Authorization', 'Bearer ' || v_token
              ),
              body := jsonb_build_object(
                'destinataire_id', v_s, 'type_evenement', 'MISSION_URGENTE',
                'titre', '🎯 Une mission où tu avais postulé se libère',
                'corps', v_corps,
                'data', jsonb_build_object(
                  'mission_id', v_remplacement_id,
                  'lien', '/soignant/missions/' || v_remplacement_id
                )
              )
            );
          EXCEPTION WHEN OTHERS THEN NULL;
          END;
        END IF;
      END LOOP;

      -- Élargissement aux profils hors pool : la compatibilité hiérarchique et
      -- les documents sont ceux de la mission de remplacement.
      FOR v_s IN
        SELECT s.id
          FROM public.soignants s
         WHERE public.fn_soignant_eligible_mission(s.id, v_remplacement_id, true)
           AND COALESCE(s.statut_compte::text, 'ACTIF') = 'ACTIF'
           AND COALESCE(s.disponible_urgence, false) = false
           AND NOT public.fn_est_exclu(s.id, v_m.etablissement_id)
           AND s.id <> v_m.soignant_assigne_id
           AND NOT EXISTS (
             SELECT 1 FROM public.candidatures cb
              WHERE cb.mission_id = v_m.id AND cb.soignant_id = s.id
                AND cb.statut::text NOT IN ('ACCEPTEE', 'RETIREE', 'ANNULEE')
           )
           AND (
             s.adresse_lat IS NULL OR v_m.etab_lat IS NULL
             OR public.fn_haversine_distance_m(
               s.adresse_lat, s.adresse_lng, v_m.etab_lat, v_m.etab_lng
             ) <= COALESCE(s.rayon_deplacement_km, 50) * 1000
           )
         LIMIT 200
      LOOP
        INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
        VALUES (
          v_s, 'POOL_URGENCE',
          '🚨 Remplacement immédiat — premier arrivé, premier servi',
          v_corps, '/soignant/missions/' || v_remplacement_id, 'SOIGNANT'
        );
        IF v_token IS NOT NULL THEN
          BEGIN
            PERFORM net.http_post(
              url := v_url || '/functions/v1/send-push',
              headers := jsonb_build_object(
                'Content-Type', 'application/json', 'apikey', v_token, 'Authorization', 'Bearer ' || v_token
              ),
              body := jsonb_build_object(
                'destinataire_id', v_s, 'type_evenement', 'MISSION_URGENTE',
                'titre', '🚨 Remplacement immédiat près de chez vous',
                'corps', v_corps,
                'data', jsonb_build_object(
                  'mission_id', v_remplacement_id, 'lien', '/soignant/pool-urgence'
                )
              )
            );
          EXCEPTION WHEN OTHERS THEN NULL;
          END;
        END IF;
      END LOOP;

      INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
      VALUES (
        v_m.etablissement_id, 'SYSTEM', 'Aucun pointage — remplacement lancé 🚨',
        'Aucun pointage détecté 30 min après le début de « ' ||
          public.fn_html_escape(v_m.intitule) ||
          ' ». Garantie remplacement activée : une mission urgente vient d’être diffusée.',
        '/etablissement/missions/' || v_m.id, 'ETABLISSEMENT'
      );
      END IF;
      EXCEPTION WHEN SQLSTATE 'P0004' THEN
        -- Le sous-bloc annule aussi toute neutralisation/refund préparé avant
        -- que le CAS ne découvre une présence ou une mutation concurrente.
        CONTINUE;
      END;
    ELSE
      v_traites := v_traites + 1;
      INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
      VALUES (
        v_m.etablissement_id, 'SYSTEM', 'Aucun pointage détecté ⚠️',
        'Aucun pointage 30 min après le début de « ' ||
          public.fn_html_escape(v_m.intitule) ||
          ' ». Contactez le soignant ou alertez le pool d’urgence depuis la mission.',
        '/etablissement/missions/' || v_m.id, 'ETABLISSEMENT'
      );
    END IF;

    INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
    VALUES (
      v_m.soignant_assigne_id, 'SYSTEM', 'Aucun pointage détecté sur votre mission',
      'Votre mission « ' || public.fn_html_escape(v_m.intitule) ||
        ' » a démarré il y a 30 min sans pointage. Pointez immédiatement ou contactez l’établissement.',
      '/soignant/presences', 'SOIGNANT'
    );
  END LOOP;

  RETURN jsonb_build_object(
    'success', true, 'detectes', v_traites, 'remplacements', v_remplacements
  );
END;
$lot_c_fn_detecter_noshow_et_remplacer$;

CREATE OR REPLACE FUNCTION public.fn_enregistrer_numero_dpae(p_contrat_id uuid, p_dpae_numero text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $lot_c_fn_enregistrer_numero_dpae$
DECLARE
  v_uid uuid := auth.uid();
  v_etab_id uuid;
  v_numero_trim text;
  v_soignant_id uuid;
  v_mission_id uuid;
  v_soignant_prenom text;
  v_etab_nom text;
  v_mission_intitule text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non authentifié');
  END IF;

  IF p_dpae_numero IS NULL OR length(trim(p_dpae_numero)) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Numéro DPAE requis');
  END IF;

  v_numero_trim := trim(p_dpae_numero);

  IF v_numero_trim !~ '^[A-Za-z0-9]{8,30}$' THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Format invalide : 8 à 30 caractères alphanumériques (lettres et chiffres) requis. Aucun espace ni ponctuation.'
    );
  END IF;

  IF v_numero_trim !~ '[0-9]' THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Format invalide : le numéro DPAE doit contenir au moins un chiffre.'
    );
  END IF;

  SELECT cm.etablissement_id, cm.soignant_id, cm.mission_id
    INTO v_etab_id, v_soignant_id, v_mission_id
  FROM public.contrats_mission cm
  WHERE cm.id = p_contrat_id;

  IF v_etab_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Contrat introuvable');
  END IF;

  IF NOT (est_admin() OR COALESCE(v_etab_id = mon_etablissement_id(), false)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non autorisé');
  END IF;

  UPDATE public.contrats_mission
  SET dpae_numero = v_numero_trim,
      dpae_effectuee = true,
      dpae_effectuee_le = COALESCE(dpae_effectuee_le, NOW()),
      modifie_le = NOW()
  WHERE id = p_contrat_id;

  INSERT INTO public.journaux_audit (
    acteur_id, type_acteur, action, type_ressource, id_ressource, details
  ) VALUES (
    v_uid, 'ADMIN_ETABLISSEMENT', 'SYSTEM', 'contrat_mission', p_contrat_id,
    jsonb_build_object(
      'evenement', 'DPAE_NUMERO_ENREGISTRE',
      'dpae_numero', v_numero_trim,
      'enregistre_le', NOW()::text
    )
  );

  IF v_soignant_id IS NOT NULL AND v_mission_id IS NOT NULL THEN
    SELECT prenom INTO v_soignant_prenom FROM public.soignants WHERE id = v_soignant_id;
    SELECT nom INTO v_etab_nom FROM public.etablissements WHERE id = v_etab_id;
    SELECT intitule INTO v_mission_intitule FROM public.missions WHERE id = v_mission_id;

    BEGIN
      PERFORM net.http_post(
        url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-email',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
        ),
        body := jsonb_build_object(
          'type', 'DPAE_DECLAREE_SOIGNANT',
          'destinataire_id', v_soignant_id,
          'data', jsonb_build_object(
            'prenom', COALESCE(v_soignant_prenom, ''),
            'etablissement_nom', COALESCE(v_etab_nom, 'L''établissement'),
            'mission_intitule', COALESCE(v_mission_intitule, 'votre mission'),
            'dpae_numero', v_numero_trim,
            'contrat_id', p_contrat_id::text
          )
        )
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  RETURN jsonb_build_object('success', true, 'dpae_numero', v_numero_trim);
END;
$lot_c_fn_enregistrer_numero_dpae$;

CREATE OR REPLACE FUNCTION public.fn_envoyer_message_contact(p_sujet text, p_corps text, p_source text DEFAULT 'aide'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $lot_c_fn_envoyer_message_contact$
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
          'apikey', v_token,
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
$lot_c_fn_envoyer_message_contact$;

CREATE OR REPLACE FUNCTION public.fn_envoyer_rappels_notation_j1()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $lot_c_fn_envoyer_rappels_notation_j1$
DECLARE
  v_url text;
  v_token text;
  v_dispatch record;
  v_request_id bigint;
  v_nouvelles integer := 0;
  v_enfilees integer := 0;
  v_echecs_enfilement integer := 0;
  v_controle jsonb;
BEGIN
  IF NOT (
    est_admin()
    OR COALESCE(
      current_setting('request.jwt.claim.role', true),
      ''
    ) = 'service_role'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Accès refusé');
  END IF;

  v_controle := private.fn_controler_rappels_notation_j1();

  INSERT INTO private.notation_email_dispatch (
    mission_id,
    sens,
    destinataire_id,
    idempotency_key
  )
  SELECT
    m.id,
    cible.sens::public.sens_notation,
    cible.destinataire_id,
    CASE cible.sens
      WHEN 'ETAB_VERS_SOIGNANT'
        THEN 'notation-j1:etab-vers-soignant:' || m.id::text
      ELSE 'notation-j1:soignant-vers-etab:' || m.id::text
    END
  FROM public.missions m
  JOIN public.etablissements e ON e.id = m.etablissement_id
  JOIN public.soignants s ON s.id = m.soignant_assigne_id
  CROSS JOIN LATERAL (
    VALUES
      ('ETAB_VERS_SOIGNANT', m.etablissement_id),
      ('SOIGNANT_VERS_ETAB', m.soignant_assigne_id)
  ) AS cible(sens, destinataire_id)
  WHERE m.statut = 'TERMINEE'
    AND m.fin_le >= now() - interval '48 hours'
    AND m.fin_le < now() - interval '24 hours'
    AND e.est_compte_test IS FALSE
    AND s.est_compte_test IS FALSE
    AND NOT EXISTS (
      SELECT 1
      FROM public.notations_missions n
      WHERE n.mission_id = m.id
        AND n.sens = cible.sens::public.sens_notation
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.notifications_notation_j1 j
      WHERE j.mission_id = m.id
        AND j.sens = cible.sens::public.sens_notation
    )
    AND public.fn_doit_notifier(
      cible.destinataire_id,
      'NOTATION_RAPPEL'::public.type_evenement_notification,
      'EMAIL'::public.canal_notification
    )
  ON CONFLICT (mission_id, sens) DO NOTHING;
  GET DIAGNOSTICS v_nouvelles = ROW_COUNT;

  -- Une notation déposée entre la réservation et l'envoi annule le rappel.
  UPDATE private.notation_email_dispatch q
  SET statut = 'ANNULE',
      modifie_le = now()
  WHERE q.statut IN ('A_ENVOYER', 'REESSAI')
    AND (
      EXISTS (
        SELECT 1
        FROM public.notations_missions n
        WHERE n.mission_id = q.mission_id
          AND n.sens = q.sens
      )
      OR NOT EXISTS (
        SELECT 1
        FROM public.missions m
        JOIN public.etablissements e ON e.id = m.etablissement_id
        JOIN public.soignants s ON s.id = m.soignant_assigne_id
        WHERE m.id = q.mission_id
          AND e.est_compte_test IS FALSE
          AND s.est_compte_test IS FALSE
      )
    );

  BEGIN
    SELECT NULLIF(btrim(ds.decrypted_secret), '')
    INTO v_url
    FROM vault.decrypted_secrets ds
    WHERE ds.name = 'supabase_url'
    LIMIT 1;
    v_token := public.fn_lire_secret_cron();
  EXCEPTION WHEN OTHERS THEN
    v_url := NULL;
    v_token := NULL;
  END;

  IF v_url IS NULL OR v_token IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Configuration email cron indisponible',
      'nouvelles', v_nouvelles,
      'controle', v_controle
    );
  END IF;

  FOR v_dispatch IN
    SELECT
      q.mission_id,
      q.sens,
      q.destinataire_id,
      q.idempotency_key,
      q.tentatives,
      m.intitule,
      m.fin_le
    FROM private.notation_email_dispatch q
    JOIN public.missions m ON m.id = q.mission_id
    JOIN public.etablissements e ON e.id = m.etablissement_id
    JOIN public.soignants s ON s.id = m.soignant_assigne_id
    WHERE q.statut IN ('A_ENVOYER', 'REESSAI')
      AND q.prochaine_tentative_le <= now()
      AND q.tentatives < 5
      AND e.est_compte_test IS FALSE
      AND s.est_compte_test IS FALSE
    ORDER BY q.prochaine_tentative_le, q.cree_le
    LIMIT 200
    FOR UPDATE OF q SKIP LOCKED
  LOOP
    BEGIN
      SELECT net.http_post(
        url := v_url || '/functions/v1/send-email',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', v_token,
          'Authorization', 'Bearer ' || v_token
        ),
        body := jsonb_build_object(
          'type', CASE v_dispatch.sens
            WHEN 'ETAB_VERS_SOIGNANT'
              THEN 'RAPPEL_NOTATION_ETAB'
            ELSE 'RAPPEL_NOTATION_SOIGNANT'
          END,
          'destinataire_id', v_dispatch.destinataire_id,
          'idempotency_key', v_dispatch.idempotency_key,
          'data', jsonb_build_object(
            'mission_id', v_dispatch.mission_id,
            'mission_intitule', v_dispatch.intitule,
            'fin_le', v_dispatch.fin_le
          )
        ),
        timeout_milliseconds := 55000
      ) INTO v_request_id;

      UPDATE private.notation_email_dispatch
      SET statut = 'EN_ATTENTE',
          tentatives = tentatives + 1,
          request_id = v_request_id,
          demande_le = now(),
          statut_http = NULL,
          erreur_transport = NULL,
          modifie_le = now()
      WHERE mission_id = v_dispatch.mission_id
        AND sens = v_dispatch.sens;
      v_enfilees := v_enfilees + 1;
    EXCEPTION WHEN OTHERS THEN
      IF v_dispatch.tentatives >= 4 THEN
        UPDATE private.notation_email_dispatch
        SET statut = 'ECHEC',
            tentatives = 5,
            erreur_transport = left(SQLERRM, 500),
            modifie_le = now()
        WHERE mission_id = v_dispatch.mission_id
          AND sens = v_dispatch.sens;
        v_echecs_enfilement := v_echecs_enfilement + 1;

        BEGIN
          PERFORM public.fn_emettre_alerte_monitoring(
            'RAPPEL_NOTATION_ENQUEUE_FAILED',
            'CRITICAL',
            v_dispatch.mission_id::text || ':' || v_dispatch.sens::text,
            'Impossible de remettre le rappel notation dans pg_net après 5 tentatives',
            jsonb_build_object(
              'mission_id', v_dispatch.mission_id,
              'sens', v_dispatch.sens,
              'erreur', left(SQLERRM, 500)
            )
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      ELSE
        UPDATE private.notation_email_dispatch
        SET statut = 'REESSAI',
            tentatives = tentatives + 1,
            erreur_transport = left(SQLERRM, 500),
            prochaine_tentative_le = now() + interval '5 minutes',
            modifie_le = now()
        WHERE mission_id = v_dispatch.mission_id
          AND sens = v_dispatch.sens;
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'count_etab', COALESCE((v_controle->>'count_etab')::integer, 0),
    'count_soignant',
      COALESCE((v_controle->>'count_soignant')::integer, 0),
    'nouvelles', v_nouvelles,
    'enfilees', v_enfilees,
    'reessais_planifies',
      COALESCE((v_controle->>'reessais')::integer, 0),
    'echecs',
      COALESCE((v_controle->>'echecs')::integer, 0)
      + v_echecs_enfilement
  );
END;
$lot_c_fn_envoyer_rappels_notation_j1$;

CREATE OR REPLACE FUNCTION public.fn_escalade_remplacement_non_pourvu()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $lot_c_fn_escalade_remplacement_non_pourvu$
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
              'Content-Type', 'application/json', 'apikey', v_token, 'Authorization', 'Bearer ' || v_token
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
$lot_c_fn_escalade_remplacement_non_pourvu$;

CREATE OR REPLACE FUNCTION public.fn_matching_inverse_dispos()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $lot_c_fn_matching_inverse_dispos$
DECLARE
  v_soignant record;
  v_count integer;
  v_notifies integer := 0;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
  v_corps text;
  v_cap_h integer := GREATEST(1, public.fn_param_num('alerte_filtre_cap_h', 20)::integer);
BEGIN
  BEGIN
    v_token := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1);
  EXCEPTION WHEN OTHERS THEN v_token := NULL;
  END;

  FOR v_soignant IN
    SELECT DISTINCT s.id, s.adresse_lat, s.adresse_lng, s.rayon_deplacement_km
    FROM public.soignants s
    JOIN public.disponibilites_soignant d ON d.soignant_id = s.id
    WHERE d.jour BETWEEN current_date AND current_date + 14
      AND s.supprime_le IS NULL
      AND COALESCE(s.statut_compte::text, 'ACTIF') = 'ACTIF'
      AND NOT EXISTS (
        SELECT 1 FROM public.notifications n
        WHERE n.destinataire_id = s.id AND n.type = 'MISSION_A_POURVOIR'
          AND n.cree_le > now() - make_interval(hours => v_cap_h)
      )
  LOOP
    SELECT count(*) INTO v_count
    FROM public.missions m
    JOIN public.etablissements e ON e.id = m.etablissement_id
    WHERE m.statut = 'OUVERTE'
      AND m.debut_le > now()
      AND m.intitule NOT LIKE '[%'
      AND public.fn_soignant_eligible_mission(v_soignant.id, m.id, true)
      AND NOT public.fn_est_exclu(v_soignant.id, m.etablissement_id)
      AND NOT EXISTS (
        SELECT 1 FROM public.swipes sw
        WHERE sw.mission_id = m.id AND sw.soignant_id = v_soignant.id
      )
      AND (
        v_soignant.adresse_lat IS NULL OR e.adresse_lat IS NULL
        OR public.fn_haversine_distance_m(
          v_soignant.adresse_lat, v_soignant.adresse_lng,
          e.adresse_lat, e.adresse_lng
        ) <= COALESCE(v_soignant.rayon_deplacement_km, 50) * 1000
      )
      AND EXISTS (
        SELECT 1 FROM public.disponibilites_soignant d
        WHERE d.soignant_id = v_soignant.id
          AND d.jour = (m.debut_le AT TIME ZONE 'Europe/Paris')::date
          AND (
            d.creneau = 'JOURNEE'
            OR (d.creneau = 'NUIT' AND (
              extract(hour FROM m.debut_le AT TIME ZONE 'Europe/Paris') >= 20
              OR extract(hour FROM m.debut_le AT TIME ZONE 'Europe/Paris') < 7
            ))
            OR (d.creneau IN ('MATIN', 'APRES_MIDI')
                AND extract(hour FROM m.debut_le AT TIME ZONE 'Europe/Paris') BETWEEN 7 AND 19)
          )
      );

    IF v_count > 0 THEN
      v_corps := v_count || ' mission' || CASE WHEN v_count > 1 THEN 's correspondent' ELSE ' correspond' END ||
        ' à vos disponibilités des deux prochaines semaines.';
      INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
      VALUES (
        v_soignant.id, 'MISSION_A_POURVOIR', '📅 Des missions correspondent à votre planning',
        v_corps, '/soignant/recherche-missions?vue=swipe', 'SOIGNANT'
      );
      IF v_token IS NOT NULL THEN
        BEGIN
          PERFORM net.http_post(
            url := v_url || '/functions/v1/send-push',
            headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_token, 'Authorization', 'Bearer ' || v_token),
            body := jsonb_build_object(
              'destinataire_id', v_soignant.id,
              'type_evenement', 'MISSION_A_POURVOIR',
              'titre', '📅 Des missions correspondent à votre planning',
              'corps', v_corps,
              'data', jsonb_build_object('lien', '/soignant/recherche-missions?vue=swipe')
            )
          );
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END IF;
      v_notifies := v_notifies + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('success', true, 'notifies', v_notifies);
END;
$lot_c_fn_matching_inverse_dispos$;

CREATE OR REPLACE FUNCTION public.fn_rappel_dpae_quotidien()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $lot_c_fn_rappel_dpae_quotidien$
DECLARE v_contrat RECORD; v_count int := 0;
BEGIN
  FOR v_contrat IN
    SELECT cm.id, cm.numero_contrat, cm.etablissement_id
    FROM public.contrats_mission cm
    WHERE cm.statut = 'SIGNE_COMPLET' AND public.fn_type_contrat_salarie(cm.type_contrat)
      AND COALESCE(cm.dpae_effectuee, false) = false
      AND cm.signature_soignant_le > NOW() - INTERVAL '7 days'
      AND cm.signature_soignant_le < NOW() - INTERVAL '1 day'
  LOOP
    BEGIN
      PERFORM net.http_post(
        url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-push',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)),
        body := jsonb_build_object('destinataire_id', v_contrat.etablissement_id,
          'type_evenement', 'DPAE_RAPPEL', 'titre', 'Rappel DPAE',
          'corps', 'Contrat ' || COALESCE(v_contrat.numero_contrat, '') ||
                   ' : la DPAE URSSAF doit être déclarée avant la prise de poste.',
          'data', jsonb_build_object('contrat_id', v_contrat.id,
            'lien', 'https://jolene.app/contrat/' || v_contrat.id::text))
      );
    EXCEPTION WHEN OTHERS THEN NULL; END;
    v_count := v_count + 1;
  END LOOP;
  IF v_count > 0 THEN
    INSERT INTO public.journaux_audit (acteur_id, type_acteur, action, type_ressource, id_ressource, details)
    VALUES ('00000000-0000-0000-0000-000000000000', 'SYSTEME', 'SYSTEM', 'cron', NULL,
      jsonb_build_object('evenement', 'DPAE_RAPPEL_QUOTIDIEN', 'count', v_count, 'exec_le', NOW()));
  END IF;
  RETURN jsonb_build_object('success', true, 'count', v_count);
END; $lot_c_fn_rappel_dpae_quotidien$;

CREATE OR REPLACE FUNCTION public.fn_rappel_pointage_arrivee()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $lot_c_fn_rappel_pointage_arrivee$
DECLARE v_mission RECORD; v_count int := 0;
BEGIN
  FOR v_mission IN
    SELECT m.id, m.intitule, m.soignant_assigne_id FROM public.missions m
    WHERE m.statut IN ('ASSIGNEE','EN_COURS')
      AND m.debut_le > NOW() - INTERVAL '2 hours'
      AND m.debut_le < NOW() - INTERVAL '30 minutes'
      AND m.soignant_assigne_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.presences p WHERE p.mission_id = m.id AND p.soignant_id = m.soignant_assigne_id)
  LOOP
    BEGIN
      PERFORM net.http_post(
        url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/send-push',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)),
        body := jsonb_build_object('destinataire_id', v_mission.soignant_assigne_id,
          'type_evenement', 'POINTAGE_MANQUANT',
          'titre', 'Pointez votre arrivée 📍',
          'corps', 'Mission ' || COALESCE(v_mission.intitule, '') ||
                   ' : pensez à pointer votre arrivée dans l''application.',
          'data', jsonb_build_object('mission_id', v_mission.id,
            'lien', 'https://jolene.app/soignant/missions/' || v_mission.id::text))
      );
    EXCEPTION WHEN OTHERS THEN NULL; END;
    v_count := v_count + 1;
  END LOOP;
  RETURN jsonb_build_object('success', true, 'count', v_count);
END; $lot_c_fn_rappel_pointage_arrivee$;

CREATE OR REPLACE FUNCTION public.fn_sourcing_lancer_import(p_cible text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth', 'vault', 'extensions'
AS $lot_c_fn_sourcing_lancer_import$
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
      'apikey', v_token,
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
$lot_c_fn_sourcing_lancer_import$;

CREATE OR REPLACE FUNCTION public.fn_trg_auto_notify_mission_urgente()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $lot_c_fn_trg_auto_notify_mission_urgente$
DECLARE
  v_etab record;
  v_count integer := 0;
  v_soignant record;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
  v_should_fire boolean := false;
  v_corps text;
  v_notification_id uuid;
BEGIN
  IF TG_OP = 'INSERT'
     AND COALESCE(NEW.est_urgente, false)
     AND NEW.statut = 'OUVERTE' THEN
    v_should_fire := true;
  ELSIF TG_OP = 'UPDATE'
        AND COALESCE(NEW.est_urgente, false)
        AND NEW.statut = 'OUVERTE'
        AND (
          COALESCE(OLD.est_urgente, false)
            IS DISTINCT FROM COALESCE(NEW.est_urgente, false)
          OR (OLD.statut = 'ASSIGNEE' AND NEW.statut = 'OUVERTE')
        ) THEN
    v_should_fire := true;
  END IF;
  IF NOT v_should_fire THEN
    RETURN NEW;
  END IF;

  SELECT
    e.id,
    e.nom,
    e.adresse_lat,
    e.adresse_lng,
    e.adresse_ville,
    e.est_compte_test
    INTO v_etab
    FROM public.etablissements e
   WHERE e.id = NEW.etablissement_id;

  -- La garde précède même la notification in-app. Une mission de recette ne
  -- contacte jamais un soignant réel et n'altère aucune statistique d'envoi.
  IF v_etab.id IS NULL
     OR v_etab.est_compte_test IS DISTINCT FROM false THEN
    RETURN NEW;
  END IF;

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

  FOR v_soignant IN
    SELECT
      s.id,
      s.email,
      s.prenom,
      s.telephone,
      COALESCE(s.pool_urgence_sms_opt_in, false) AS sms_opt_in,
      CASE
        WHEN v_etab.adresse_lat IS NOT NULL
         AND s.adresse_lat IS NOT NULL THEN
          6371 * 2 * asin(sqrt(
            power(
              sin(radians(s.adresse_lat - v_etab.adresse_lat) / 2),
              2
            )
            + cos(radians(v_etab.adresse_lat))
              * cos(radians(s.adresse_lat))
              * power(
                sin(radians(s.adresse_lng - v_etab.adresse_lng) / 2),
                2
              )
          ))
        ELSE NULL
      END AS distance_km
    FROM public.soignants s
    WHERE s.est_compte_test IS FALSE
      AND COALESCE(s.disponible_urgence, false)
      AND public.fn_soignant_eligible_mission(s.id, NEW.id, true)
      AND NOT public.fn_est_exclu(s.id, NEW.etablissement_id)
      AND NOT EXISTS (
        SELECT 1
          FROM public.candidatures c
         WHERE c.mission_id = NEW.id
           AND c.soignant_id = s.id
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.missions m2
         WHERE m2.soignant_assigne_id = s.id
           AND m2.id <> NEW.id
           AND m2.statut IN ('ASSIGNEE', 'EN_COURS')
           AND m2.debut_le < NEW.fin_le
           AND m2.fin_le > NEW.debut_le
      )
      AND (
        v_etab.adresse_lat IS NULL
        OR s.adresse_lat IS NULL
        OR 6371 * 2 * asin(sqrt(
          power(
            sin(radians(s.adresse_lat - v_etab.adresse_lat) / 2),
            2
          )
          + cos(radians(v_etab.adresse_lat))
            * cos(radians(s.adresse_lat))
            * power(
              sin(radians(s.adresse_lng - v_etab.adresse_lng) / 2),
              2
            )
        )) <= COALESCE(s.urgence_rayon_km, 30)
      )
    ORDER BY
      distance_km ASC NULLS LAST,
      COALESCE(s.score_fiabilite, 0) DESC
  LOOP
    v_corps :=
      'Mission '
      || COALESCE(NEW.intitule, NEW.profession_requise::text)
      || ' à '
      || COALESCE(v_etab.adresse_ville, 'votre zone')
      || CASE
        WHEN v_soignant.distance_km IS NOT NULL THEN
          ' (' || round(v_soignant.distance_km::numeric, 1) || ' km)'
        ELSE ''
      END
      || ' · '
      || COALESCE(NEW.taux_horaire_base::text, '?')
      || '€/h. Acceptez en 1 clic.';

    INSERT INTO public.notifications (
      destinataire_id,
      type_destinataire,
      type,
      titre,
      corps,
      lien,
      type_ressource,
      id_ressource
    ) VALUES (
      v_soignant.id,
      'SOIGNANT',
      'MISSION_URGENTE',
      '🚨 Mission urgente près de chez vous',
      v_corps,
      '/soignant/pool-urgence',
      'mission',
      NEW.id
    )
    RETURNING id INTO v_notification_id;

    IF v_token IS NOT NULL THEN
      BEGIN
        PERFORM net.http_post(
          url := v_url || '/functions/v1/send-push',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'apikey', v_token,
            'Authorization', 'Bearer ' || v_token
          ),
          body := jsonb_build_object(
            'destinataire_id', v_soignant.id,
            'type_evenement', 'MISSION_URGENTE',
            'titre', '🚨 Mission urgente près de chez vous',
            'corps', v_corps,
            'idempotency_key',
              'mission-urgente.push.' || v_notification_id::text,
            'data', jsonb_build_object(
              'mission_id', NEW.id,
              'notification_id', v_notification_id,
              'lien', '/soignant/pool-urgence'
            )
          )
        );
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;

      BEGIN
        PERFORM net.http_post(
          url := v_url || '/functions/v1/send-email',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'apikey', v_token,
            'Authorization', 'Bearer ' || v_token
          ),
          body := jsonb_build_object(
            'type', 'MISSION_URGENTE_POOL',
            'destinataire_id', v_soignant.id,
            'idempotency_key',
              'mission-urgente.email.' || v_notification_id::text,
            'data', jsonb_build_object(
              'prenom', v_soignant.prenom,
              'mission_id', NEW.id,
              'notification_id', v_notification_id,
              'mission_intitule', NEW.intitule,
              'profession', NEW.profession_requise::text,
              'ville', v_etab.adresse_ville,
              'distance_km', v_soignant.distance_km,
              'taux_horaire', NEW.taux_horaire_base,
              'debut_le', NEW.debut_le
            )
          )
        );
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;

      IF v_soignant.sms_opt_in
         AND COALESCE(v_soignant.telephone, '') <> '' THEN
        BEGIN
          PERFORM net.http_post(
            url := v_url || '/functions/v1/send-sms',
            headers := jsonb_build_object(
              'Content-Type', 'application/json',
              'apikey', v_token,
              'Authorization', 'Bearer ' || v_token
            ),
            body := jsonb_build_object(
              'destinataire_id', v_soignant.id,
              'telephone', v_soignant.telephone,
              'type', 'MISSION_URGENTE',
              'prefix_type', 'MISSION_URGENTE',
              'idempotency_key',
                'mission-urgente.sms.' || v_notification_id::text,
              'data', jsonb_build_object(
                'mission_id', NEW.id,
                'notification_id', v_notification_id
              ),
              'message',
                'URGENT - Mission '
                || COALESCE(NEW.profession_requise::text, '')
                || ' '
                || COALESCE(v_etab.adresse_ville, '')
                || ' '
                || to_char(
                  NEW.debut_le AT TIME ZONE 'Europe/Paris',
                  'DD/MM HH24h'
                )
                || ' - '
                || COALESCE(NEW.taux_horaire_base::text, '?')
                || '€/h - Acceptez sur jolene.app/pool-urgence'
            )
          );
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
      END IF;
    END IF;

    v_count := v_count + 1;
  END LOOP;

  IF v_count > 0 THEN
    PERFORM public.fn_ecrire_audit_safe(
      p_acteur_id := NEW.etablissement_id,
      p_type_acteur := 'SYSTEME',
      p_action := 'POOL_URGENCE_NOTIFICATIONS_ENVOYEES',
      p_type_ressource := 'mission',
      p_id_ressource := NEW.id,
      p_details := jsonb_build_object(
        'count', v_count,
        'mission_intitule', NEW.intitule,
        'event', TG_OP,
        'filtre', 'fn_soignant_eligible_mission',
        'canaux',
          jsonb_build_array('in_app', 'push', 'email', 'sms_opt_in')
      )
    );
  END IF;
  RETURN NEW;
END;
$lot_c_fn_trg_auto_notify_mission_urgente$;

CREATE OR REPLACE FUNCTION public.fn_trg_compteur_absences_sans_prevenir()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $lot_c_fn_trg_compteur_absences_sans_prevenir$
DECLARE
  v_nb_total INT;
  v_soignant_email TEXT;
  v_soignant_prenom TEXT;
  v_url TEXT;
  v_token TEXT;
BEGIN
  IF NEW.statut <> 'ABSENCE' THEN RETURN NEW; END IF;
  IF COALESCE(NEW.absence_sans_prevenir, false) = false THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND COALESCE(OLD.absence_sans_prevenir, false) = COALESCE(NEW.absence_sans_prevenir, false)
     AND OLD.statut = NEW.statut THEN RETURN NEW; END IF;

  IF NEW.soignant_assigne_id IS NULL THEN RETURN NEW; END IF;

  SELECT COUNT(*) INTO v_nb_total
  FROM missions
  WHERE soignant_assigne_id = NEW.soignant_assigne_id
    AND statut = 'ABSENCE' AND absence_sans_prevenir = true
    AND COALESCE(fin_le, debut_le) >= NOW() - INTERVAL '6 months';

  UPDATE soignants
  SET nb_absences_sans_prevenir_6_mois = v_nb_total, modifie_le = NOW()
  WHERE id = NEW.soignant_assigne_id;

  IF v_nb_total >= 3 THEN
    SELECT email, prenom INTO v_soignant_email, v_soignant_prenom
    FROM soignants WHERE id = NEW.soignant_assigne_id;

    UPDATE soignants
    SET statut_compte = 'SUSPENDU',
        suspension_raison = 'Suspension auto : 3 absences sans prévenir sur 6 mois',
        suspension_le = NOW(), modifie_le = NOW()
    WHERE id = NEW.soignant_assigne_id AND statut_compte = 'ACTIF';

    IF FOUND THEN
      INSERT INTO notifications (destinataire_id, type_destinataire, type, titre, corps, lien)
      VALUES (
        NEW.soignant_assigne_id, 'SOIGNANT', 'SYSTEM',
        '🚫 Compte suspendu',
        'Votre compte est suspendu suite à 3 absences sans prévenir sur 6 mois. Pour faire un recours, écrivez à bonjour@jolene.app.',
        '/soignant/profil'
      );

      PERFORM public.fn_ecrire_audit_safe(
        p_acteur_id := NEW.soignant_assigne_id, p_type_acteur := 'SYSTEME',
        p_action := 'COMPTE_SUSPENDU', p_type_ressource := 'soignant', p_id_ressource := NEW.soignant_assigne_id,
        p_details := jsonb_build_object('raison', 'auto_3_absences_sans_prevenir_6m', 'mission_declencheur', NEW.id, 'nb_absences', v_nb_total)
      );

      BEGIN
        v_url := public.fn_lire_secret_cron('supabase_url');
        v_token := public.fn_lire_secret_cron('service_role_key');
        IF v_url IS NOT NULL AND v_token IS NOT NULL THEN
          PERFORM net.http_post(
            url := v_url || '/functions/v1/send-email',
            headers := jsonb_build_object('Content-Type','application/json','apikey',v_token,'Authorization','Bearer '||v_token),
            body := jsonb_build_object(
              'type', 'COMPTE_SUSPENDU',
              'destinataire_id', NEW.soignant_assigne_id,
              'data', jsonb_build_object('prenom', v_soignant_prenom, 'raison', 'absences_sans_prevenir', 'nb_absences', v_nb_total)
            )
          );
        END IF;
      EXCEPTION WHEN OTHERS THEN NULL;
      END;
    END IF;
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$lot_c_fn_trg_compteur_absences_sans_prevenir$;

CREATE OR REPLACE FUNCTION public.fn_trg_favori_nouvelle_mission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $lot_c_fn_trg_favori_nouvelle_mission$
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
            'apikey', v_token,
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
$lot_c_fn_trg_favori_nouvelle_mission$;

CREATE OR REPLACE FUNCTION public.fn_trg_litige_notify_support()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $lot_c_fn_trg_litige_notify_support$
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
          'apikey', v_token,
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
$lot_c_fn_trg_litige_notify_support$;

CREATE OR REPLACE FUNCTION public.fn_trigger_regen_pdf_immediate(p_facture_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $lot_c_fn_trigger_regen_pdf_immediate$
DECLARE
  v_url TEXT;
  v_key TEXT;
  v_request_id BIGINT;
BEGIN
  IF p_facture_id IS NULL THEN RETURN NULL; END IF;

  SELECT valeur INTO v_url
    FROM public.parametres_litiges WHERE cle = 'generate_invoice_url';
  IF v_url IS NULL OR length(v_url) = 0 THEN
    RETURN NULL;
  END IF;

  BEGIN
    SELECT decrypted_secret INTO v_key
      FROM vault.decrypted_secrets
     WHERE name = 'service_role_key'
     LIMIT 1;
  EXCEPTION WHEN OTHERS THEN
    v_key := NULL;
  END;
  IF v_key IS NULL OR length(v_key) = 0 THEN
    RETURN NULL;
  END IF;

  SELECT net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', v_key,
      'Authorization', 'Bearer ' || v_key
    ),
    body := jsonb_build_object(
      'facture_id', p_facture_id,
      'service_role_reason', 'admin_resoudre_litige_immediate'
    )
  ) INTO v_request_id;

  RETURN v_request_id;
END;
$lot_c_fn_trigger_regen_pdf_immediate$;

CREATE OR REPLACE FUNCTION public.fn_tripwire_alerte(p_sujet text, p_corps text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $lot_c_fn_tripwire_alerte$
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
          'apikey', v_token,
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
$lot_c_fn_tripwire_alerte$;

CREATE OR REPLACE FUNCTION public.fn_vagues_notification_urgentes()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $lot_c_fn_vagues_notification_urgentes$
DECLARE
  v_m record;
  v_s record;
  v_taille integer;
  v_envoyes integer := 0;
  v_missions integer := 0;
  v_nu_missions integer := 0;
  v_nu_envoyes integer := 0;
  v_url text := 'https://flripxtsyegjshnhzjkz.supabase.co';
  v_token text;
  v_corps text;
  v_t1 integer := GREATEST(1, public.fn_param_num('vague_taille_1', 10)::integer);
  v_t2 integer := GREATEST(1, public.fn_param_num('vague_taille_2', 30)::integer);
  v_t3 integer := GREATEST(1, public.fn_param_num('vague_taille_3', 60)::integer);
  v_d2 integer := GREATEST(1, public.fn_param_num('vague_delai_2_min', 15)::integer);
  v_d3 integer := GREATEST(1, public.fn_param_num('vague_delai_3_min', 30)::integer);
  v_cap integer := GREATEST(1, public.fn_param_num('vague_cap_push_24h', 3)::integer);
  v_fenetre_h integer := GREATEST(1, public.fn_param_num('vague_fenetre_urgente_h', 48)::integer);
  v_nu_delai_h integer := GREATEST(1, public.fn_param_num('vague_non_urgente_delai_h', 4)::integer);
  v_nu_taille integer := GREATEST(1, public.fn_param_num('vague_non_urgente_taille', 20)::integer);
  v_nu_cap integer := GREATEST(1, public.fn_param_num('vague_non_urgente_cap_24h', 2)::integer);
BEGIN
  BEGIN
    v_token := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1);
  EXCEPTION WHEN OTHERS THEN v_token := NULL;
  END;

  FOR v_m IN
    SELECT m.id, m.intitule, m.taux_horaire_base, m.debut_le, m.cree_le,
           m.etablissement_id, e.adresse_ville AS etab_ville,
           e.adresse_lat AS etab_lat, e.adresse_lng AS etab_lng
    FROM public.missions m
    JOIN public.etablissements e ON e.id = m.etablissement_id
    WHERE m.statut = 'OUVERTE'
      AND m.est_urgente
      AND m.remplacement_de_mission_id IS NULL
      AND m.debut_le BETWEEN now() AND now() + make_interval(hours => v_fenetre_h)
      AND m.intitule NOT LIKE '[%'
      AND NOT EXISTS (SELECT 1 FROM public.candidatures c WHERE c.mission_id = m.id)
  LOOP
    v_missions := v_missions + 1;
    v_taille := CASE
      WHEN v_m.cree_le > now() - make_interval(mins => v_d2) THEN v_t1
      WHEN v_m.cree_le > now() - make_interval(mins => v_d3) THEN v_t2
      ELSE v_t3
    END;
    v_corps := public.fn_html_escape(v_m.intitule) || ' — ' || COALESCE(v_m.etab_ville, '') ||
      ', débute le ' || to_char(v_m.debut_le AT TIME ZONE 'Europe/Paris', 'DD/MM à HH24:MI') ||
      ' à ' || COALESCE(v_m.taux_horaire_base::text, '?') || ' €/h.';

    FOR v_s IN
      SELECT s.id AS soignant_id
      FROM public.soignants s
      LEFT JOIN public.matching_scores ms ON ms.soignant_id = s.id AND ms.mission_id = v_m.id
      WHERE public.fn_soignant_eligible_mission(s.id, v_m.id, true)
        AND NOT public.fn_est_exclu(s.id, v_m.etablissement_id)
        AND NOT EXISTS (SELECT 1 FROM public.swipes sw WHERE sw.mission_id = v_m.id AND sw.soignant_id = s.id)
        AND (s.adresse_lat IS NULL OR v_m.etab_lat IS NULL
             OR public.fn_haversine_distance_m(s.adresse_lat, s.adresse_lng, v_m.etab_lat, v_m.etab_lng)
                <= COALESCE(s.rayon_deplacement_km, 50) * 1000)
        AND NOT EXISTS (
          SELECT 1 FROM public.notifications n
          WHERE n.destinataire_id = s.id AND n.type = 'MISSION_URGENTE'
            AND n.lien = '/soignant/missions/' || v_m.id
        )
        AND (
          SELECT count(*) FROM public.notifications n2
          WHERE n2.destinataire_id = s.id AND n2.type = 'MISSION_URGENTE'
            AND n2.cree_le > now() - interval '24 hours'
        ) < v_cap
      ORDER BY COALESCE(ms.score_global, 0) DESC,
        public.fn_haversine_distance_m(
          COALESCE(s.adresse_lat, 0), COALESCE(s.adresse_lng, 0),
          COALESCE(v_m.etab_lat, 0), COALESCE(v_m.etab_lng, 0)
        ) ASC
      LIMIT v_taille
    LOOP
      INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
      VALUES (
        v_s.soignant_id, 'MISSION_URGENTE', '⚡ Mission urgente sélectionnée pour vous',
        v_corps, '/soignant/missions/' || v_m.id, 'SOIGNANT'
      );
      IF v_token IS NOT NULL THEN
        BEGIN
          PERFORM net.http_post(
            url := v_url || '/functions/v1/send-push',
            headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_token, 'Authorization', 'Bearer ' || v_token),
            body := jsonb_build_object(
              'destinataire_id', v_s.soignant_id,
              'type_evenement', 'MISSION_URGENTE',
              'titre', '⚡ Mission urgente sélectionnée pour vous',
              'corps', v_corps,
              'data', jsonb_build_object('mission_id', v_m.id, 'lien', '/soignant/missions/' || v_m.id)
            )
          );
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END IF;
      v_envoyes := v_envoyes + 1;
    END LOOP;
  END LOOP;

  FOR v_m IN
    SELECT m.id, m.intitule, m.taux_horaire_base, m.debut_le, m.etablissement_id,
           e.adresse_ville AS etab_ville, e.adresse_lat AS etab_lat, e.adresse_lng AS etab_lng
    FROM public.missions m
    JOIN public.etablissements e ON e.id = m.etablissement_id
    WHERE m.statut = 'OUVERTE'
      AND NOT m.est_urgente
      AND m.remplacement_de_mission_id IS NULL
      AND m.cree_le < now() - make_interval(hours => v_nu_delai_h)
      AND m.debut_le > now()
      AND m.intitule NOT LIKE '[%'
      AND NOT EXISTS (SELECT 1 FROM public.candidatures c WHERE c.mission_id = m.id)
      AND NOT EXISTS (
        SELECT 1 FROM public.notifications n
        WHERE n.type = 'MISSION_A_POURVOIR' AND n.lien = '/soignant/missions/' || m.id
      )
  LOOP
    v_nu_missions := v_nu_missions + 1;
    v_corps := public.fn_html_escape(v_m.intitule) || ' — ' || COALESCE(v_m.etab_ville, '') ||
      ', débute le ' || to_char(v_m.debut_le AT TIME ZONE 'Europe/Paris', 'DD/MM à HH24:MI') ||
      ' à ' || COALESCE(v_m.taux_horaire_base::text, '?') || ' €/h. Personne n''a encore postulé.';

    FOR v_s IN
      SELECT s.id AS soignant_id
      FROM public.soignants s
      LEFT JOIN public.matching_scores ms ON ms.soignant_id = s.id AND ms.mission_id = v_m.id
      WHERE public.fn_soignant_eligible_mission(s.id, v_m.id, true)
        AND NOT public.fn_est_exclu(s.id, v_m.etablissement_id)
        AND NOT EXISTS (SELECT 1 FROM public.swipes sw WHERE sw.mission_id = v_m.id AND sw.soignant_id = s.id)
        AND (s.adresse_lat IS NULL OR v_m.etab_lat IS NULL
             OR public.fn_haversine_distance_m(s.adresse_lat, s.adresse_lng, v_m.etab_lat, v_m.etab_lng)
                <= COALESCE(s.rayon_deplacement_km, 50) * 1000)
        AND (
          SELECT count(*) FROM public.notifications n2
          WHERE n2.destinataire_id = s.id AND n2.type = 'MISSION_A_POURVOIR'
            AND n2.cree_le > now() - interval '24 hours'
        ) < v_nu_cap
      ORDER BY COALESCE(ms.score_global, 0) DESC
      LIMIT v_nu_taille
    LOOP
      INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
      VALUES (
        v_s.soignant_id, 'MISSION_A_POURVOIR', '✨ Une mission sélectionnée pour vous',
        v_corps, '/soignant/missions/' || v_m.id, 'SOIGNANT'
      );
      IF v_token IS NOT NULL THEN
        BEGIN
          PERFORM net.http_post(
            url := v_url || '/functions/v1/send-push',
            headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_token, 'Authorization', 'Bearer ' || v_token),
            body := jsonb_build_object(
              'destinataire_id', v_s.soignant_id,
              'type_evenement', 'MISSION_A_POURVOIR',
              'titre', '✨ Une mission sélectionnée pour vous',
              'corps', v_corps,
              'data', jsonb_build_object('mission_id', v_m.id, 'lien', '/soignant/missions/' || v_m.id)
            )
          );
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END IF;
      v_nu_envoyes := v_nu_envoyes + 1;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'missions', v_missions,
    'notifications', v_envoyes,
    'missions_non_urgentes', v_nu_missions,
    'notifications_non_urgentes', v_nu_envoyes
  );
END;
$lot_c_fn_vagues_notification_urgentes$;

-- ── 3. Inventaire SECURITY DEFINER : empreinte des 4 fonctions recensées et à jour ──
-- Catégorie et justification inchangées (corps identique, en-tête apikey ajouté).
-- dec_email_invitation_equipe_etab() : sa ligne ne suivait déjà plus le corps LIVE
-- avant ce lot ; elle n'est pas modifiée ici.
UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE i.signature IN ('fn_admin_lever_suspension(uuid,text)', 'fn_enregistrer_numero_dpae(uuid,text)', 'fn_envoyer_message_contact(text,text,text)', 'fn_sourcing_lancer_import(text)')
   AND p.oid = pg_catalog.to_regprocedure('public.' || i.signature)
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);

-- ── 4. Jobs pg_cron : même nom, même planification, même état actif ou inactif ─
-- cron.alter_job ne modifie que les champs fournis : seule la commande change
-- (planification, état, utilisateur et base relus après coup). Garde pg_cron pour
-- les branches de préversion ; un job absent (branche, staging) est laissé absent ;
-- une commande déjà à jour est laissée (rejeu) ; une commande inconnue arrête la
-- migration. Les deux jobs d'acquisition, inactifs, le restent.
DO $lot_c_jobs$
DECLARE
  r record;
  j record;
  v_apres record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'LOT_C_JOBS : pg_cron absent, jobs ignorés';
    RETURN;
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('avis-parrainage-post-mission', 'ad81fb9a0f3d13c43c506c93fd7188ae', 'e1348d38445bd7e37814aea3b1c497d1',
     $lot_c_commande_1$
  SELECT net.http_post(
    url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/avis-parrainage',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000)
$lot_c_commande_1$),
    ('digest-hebdo-soignants', 'd68a7cb756765f13218be6e537a343c4', '79bf9d116fefc5d823111be67dcd0d56',
     $lot_c_commande_2$
  SELECT net.http_post(
    url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/digest-hebdo',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000)
$lot_c_commande_2$),
    ('jolene_acquisition_bmo_mensuel', 'adc3f6f694cdba4347a356d98b2ff240', '4d955407a4a440cac109952807f458f0',
     $lot_c_commande_3$
      SELECT net.http_post(
        url := rtrim((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1), '/') || '/functions/v1/import-bmo-acquisition',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
        ),
        body := '{"silencieux":true}'::jsonb,
        timeout_milliseconds := 120000
      );
    $lot_c_commande_3$),
    ('jolene_acquisition_boamp_quotidien', '3df22cd1f20d950049fe4e618e9e6a36', '37f382d7d27a26120e09e8f1b0b0df91',
     $lot_c_commande_4$
      SELECT net.http_post(
        url := rtrim((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1), '/') || '/functions/v1/import-boamp-acquisition',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
        ),
        body := '{"silencieux":true}'::jsonb,
        timeout_milliseconds := 120000
      );
    $lot_c_commande_4$),
    ('relance-soignants-inactifs', '4d334098f99317286d7c6ad9825b62c1', '93c3453f5fb9e2aeef43a382beefe33a',
     $lot_c_commande_5$
  SELECT net.http_post(
    url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/relance-inactifs',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000)
$lot_c_commande_5$),
    ('sepa-auto-charge-daily', '6bef9654ed693385530332903be69601', 'e8af8ebf3c40da970e4ae38f9ac3b54b',
     $lot_c_commande_6$
  SELECT net.http_post(
    url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/sepa-auto-charge',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$lot_c_commande_6$),
    ('sync-chorus-status-hourly', '767ccc7921bc60cd46196a8b6b713e5c', 'f953d7e8a94f8af539c9c287c6062e51',
     $lot_c_commande_7$
  SELECT net.http_post(
    url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/sync-chorus-status',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $lot_c_commande_7$),
    ('weekly-invoicing', '9d78dfbdd439a034ce20ccd6e4f87bc4', 'd4aab81cb71bea0eeaeeb94b28ff4326',
     $lot_c_commande_8$
SELECT net.http_post(
  url := 'https://flripxtsyegjshnhzjkz.supabase.co/functions/v1/weekly-invoicing-cron',
  headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
    'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
  ),
  body := '{}'::jsonb,
  timeout_milliseconds := 120000
);
$lot_c_commande_8$)
  ) AS v(jobname, md5_avant, md5_apres, commande) LOOP
    IF pg_catalog.md5(r.commande) <> r.md5_apres THEN
      RAISE EXCEPTION 'LOT_C_JOBS : % : commande de la migration altérée', r.jobname;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM cron.job c WHERE c.jobname = r.jobname) THEN
      RAISE NOTICE 'LOT_C_JOBS : % absent, ignoré', r.jobname;
      CONTINUE;
    END IF;
    FOR j IN SELECT c.jobid, c.schedule, c.command, c.active, c.username, c.database FROM cron.job c WHERE c.jobname = r.jobname LOOP
      IF pg_catalog.md5(j.command) = r.md5_apres THEN
        CONTINUE; -- rejeu
      END IF;
      IF pg_catalog.md5(j.command) <> r.md5_avant THEN
        RAISE EXCEPTION 'LOT_C_JOBS : % : commande différente de celle relue en production (md5 %)', r.jobname, pg_catalog.md5(j.command);
      END IF;
      PERFORM cron.alter_job(job_id := j.jobid, command := r.commande);
      SELECT c.schedule, c.command, c.active, c.username, c.database INTO v_apres FROM cron.job c WHERE c.jobid = j.jobid;
      IF pg_catalog.md5(v_apres.command) <> r.md5_apres
         OR v_apres.schedule IS DISTINCT FROM j.schedule
         OR v_apres.active IS DISTINCT FROM j.active
         OR v_apres.username IS DISTINCT FROM j.username
         OR v_apres.database IS DISTINCT FROM j.database THEN
        RAISE EXCEPTION 'LOT_C_JOBS : % : commande, planification, état, utilisateur ou base inattendus après modification', r.jobname;
      END IF;
    END LOOP;
  END LOOP;
END;
$lot_c_jobs$;

-- ── 5. Postcondition ────────────────────────────────────────────────────────
DO $lot_c_postcondition$
DECLARE
  r record;
  p record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('dec_email_contrat_a_signer()', '214136e11a10f6b84407e4a0dd835257', 'search_path=""', 'trigger', false, NULL, 1),
    ('dec_email_contrat_signe_complet()', '696d9f335f681c731f070192f9e8a5ee', 'search_path=""', 'trigger', false, NULL, 2),
    ('dec_email_invitation_equipe_etab()', 'd79e4637db7aa6d0f80b8e3ed38b0691', 'search_path=""', 'trigger', false, NULL, 1),
    ('dec_notif_signature_soignant_recue()', '31c270fe4711b4a43dba75774057a876', 'search_path=""', 'trigger', false, NULL, 2),
    ('dec_push_contrat_a_signer()', '8d64587b1bdf246402f24f2421060432', 'search_path=""', 'trigger', false, NULL, 1),
    ('dec_push_contrat_signe_complet()', '3197b30f0e3796738594f01ce13892d3', 'search_path=""', 'trigger', false, NULL, 2),
    ('fn_admin_lever_suspension(uuid,text)', 'a79c8aa015d5115149c929df4c634c02', 'search_path=public, extensions', 'jsonb', true, 'ADMIN_EST_ADMIN_VALIDE', 1),
    ('fn_demander_confirmations_presence()', 'aefbd374467266fb6d014a9de25f2ae0', 'search_path=public', 'jsonb', false, NULL, 2),
    ('fn_detecter_noshow_et_remplacer()', 'f21390cdc6016b0f53de8a1b6a29e0dc', 'search_path=public', 'jsonb', false, NULL, 2),
    ('fn_enregistrer_numero_dpae(uuid,text)', '247c0d077bfe6baa6359ee8117efac71', 'search_path=public', 'jsonb', true, 'MIXTE_TENANT_ADMIN', 1),
    ('fn_envoyer_message_contact(text,text,text)', 'cdb0cc05b4cdb5d4076e469c9ba6fc56', 'search_path=""', 'jsonb', true, 'MIXTE_TENANT_ADMIN', 1),
    ('fn_envoyer_rappels_notation_j1()', 'a85d0571382c95cf0987bb3b3afdd620', 'search_path=public, extensions', 'jsonb', false, NULL, 1),
    ('fn_escalade_remplacement_non_pourvu()', '42c19511d733c818de7835e1548701d9', 'search_path=public', 'jsonb', false, NULL, 1),
    ('fn_matching_inverse_dispos()', '87d07251a2df39cf16ebe6eebd86bd3a', 'search_path=public', 'jsonb', false, NULL, 1),
    ('fn_rappel_dpae_quotidien()', '4499bde18c3665816e2211ec1c9b90f9', 'search_path=public', 'jsonb', false, NULL, 1),
    ('fn_rappel_pointage_arrivee()', '607a17aeafe87f42ba20fc97fc4b0591', 'search_path=public', 'jsonb', false, NULL, 1),
    ('fn_sourcing_lancer_import(text)', 'd5d91711c77fd1881cf382f571f75662', 'search_path=pg_catalog, public, auth, vault, extensions', 'jsonb', true, 'MIXTE_TENANT_ADMIN', 1),
    ('fn_trg_auto_notify_mission_urgente()', '2ef9a8415104258e54bf66f125317dda', 'search_path=public, extensions', 'trigger', false, NULL, 3),
    ('fn_trg_compteur_absences_sans_prevenir()', 'd40ef473e3a16e00ee4d446f0dc3dc9d', 'search_path=public, extensions', 'trigger', false, NULL, 1),
    ('fn_trg_favori_nouvelle_mission()', '4083aec7d45624b9305e45b0711675c7', 'search_path=public, extensions', 'trigger', false, NULL, 1),
    ('fn_trg_litige_notify_support()', '16a6d8cf800c510818a235e3d5add3c3', 'search_path=public, extensions', 'trigger', false, NULL, 1),
    ('fn_trigger_regen_pdf_immediate(uuid)', '7bd855e385dcfb580c91d3d2e919d780', 'search_path=public', 'bigint', false, NULL, 1),
    ('fn_tripwire_alerte(text,text)', 'ae94fcda63d7ec3fb1e1650c529e5745', 'search_path=public', 'void', false, NULL, 1),
    ('fn_vagues_notification_urgentes()', 'f130d69e54811bcdac065fc364071204', 'search_path=public', 'jsonb', false, NULL, 2)
  ) AS v(signature, md5_apres, config, retour, execute_authenticated, categorie, appels) LOOP
    SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.' || r.signature);
    IF pg_catalog.md5(p.prosrc) IS DISTINCT FROM r.md5_apres THEN
      RAISE EXCEPTION 'LOT_C_POSTCONDITION : % : corps inattendu', r.signature;
    END IF;
    -- Autant d'en-têtes apikey que d'appels et que d'en-têtes Authorization.
    IF (pg_catalog.length(p.prosrc) - pg_catalog.length(pg_catalog.replace(p.prosrc, '''apikey''', ''))) / pg_catalog.length('''apikey''') <> r.appels
       OR (pg_catalog.length(p.prosrc) - pg_catalog.length(pg_catalog.replace(p.prosrc, '''Authorization''', ''))) / pg_catalog.length('''Authorization''') <> r.appels
       OR (pg_catalog.length(p.prosrc) - pg_catalog.length(pg_catalog.replace(p.prosrc, 'net.http_post(', ''))) / pg_catalog.length('net.http_post(') <> r.appels THEN
      RAISE EXCEPTION 'LOT_C_POSTCONDITION : % : en-têtes apikey et Authorization non appariés', r.signature;
    END IF;
    IF NOT p.prosecdef OR p.provolatile <> 'v'
       OR p.proconfig IS DISTINCT FROM ARRAY[r.config]::text[]
       OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
       OR pg_catalog.format_type(p.prorettype, NULL) <> r.retour
       OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') IS DISTINCT FROM r.execute_authenticated
       OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'LOT_C_POSTCONDITION : % : SECURITY DEFINER, volatilité, search_path, propriétaire, type de retour ou droits inattendus', r.signature;
    END IF;
    IF r.categorie IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM private.security_definer_inventory i
          WHERE i.signature = r.signature AND i.categorie = r.categorie
            AND i.definition_md5 = pg_catalog.md5(p.prosrc)) THEN
      RAISE EXCEPTION 'LOT_C_POSTCONDITION : % : inventaire SECURITY DEFINER non à jour', r.signature;
    END IF;
  END LOOP;
END;
$lot_c_postcondition$;
