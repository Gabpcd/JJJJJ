-- E-mail COMPTE_SUSPENDU de la suspension automatique (catégorie B9 : SECURITY DEFINER).
--
-- fn_trg_compteur_absences_sans_prevenir() (déclencheur trg_compteur_absences_sans_prevenir sur
-- missions) suspend le soignant à la troisième absence sans prévenir sur six mois, pose la
-- notification dans l'application, écrit l'audit, puis doit envoyer l'e-mail COMPTE_SUSPENDU.
-- Cet e-mail ne partait jamais : la fonction appelait fn_lire_secret_cron('supabase_url') et
-- fn_lire_secret_cron('service_role_key'), alors que la seule signature existante est
-- fn_lire_secret_cron() sans argument ; l'erreur (fonction inexistante) était avalée par
-- EXCEPTION WHEN OTHERS THEN NULL.
--
-- Correction, à partir de la définition LIVE (relevé de production du 15/12/2026,
-- supabase/schema/public.sql, corps de la migration 20261214090000) :
--   * URL et clé lues comme fn_envoyer_rappels_notation_j1() : secret Vault 'supabase_url'
--     (NULLIF(btrim(…), '')) et fn_lire_secret_cron() (secret Vault 'service_role_key') ;
--     en-têtes inchangés : 'apikey' et 'Authorization: Bearer' avec la même clé (lot C) ;
--   * l'échec d'envoi reste sans effet sur la suspension, la notification, l'audit et la
--     mission, mais n'est plus muet : RAISE WARNING, sans donnée personnelle (ni identifiant,
--     ni adresse, ni message d'erreur : SQLSTATE seul).
-- Rien d'autre ne change : seuil, comptage, suspension, texte de la notification, audit, charge
-- de l'e-mail, signature, SECURITY DEFINER, search_path, propriétaire, droits (aucun GRANT ni
-- REVOKE). Le corps garde son nombre de lignes : la re-baseline du relevé ne décale aucune
-- citation.
--
-- Au passage : la ligne de private.security_definer_inventory de
-- dec_email_invitation_equipe_etab() ne suivait plus le corps en production (empreinte posée le
-- 04/08/2026 sur pg_get_functiondef, corps redéfini depuis, dernier en date : 20261214090000).
-- Elle est réalignée sur md5(prosrc) du corps relu ; catégorie et justification inchangées, la
-- fonction n'est pas touchée.
--
-- Définition d'avant (retour arrière) : db/email-suspension-absences/avant/.
-- Preuves : tests/node/email-suspension-absences.node.mjs,
-- tests/postgres/email-suspension-absences.pg17.mjs.

-- ── 1. Préflight : corps LIVE relu, ou corps de cette migration (rejeu) ──────
DO $email_suspension_preflight$
DECLARE
  p record;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_PREFLIGHT : inventaire SECURITY DEFINER absent';
  END IF;
  IF pg_catalog.to_regprocedure('public.fn_lire_secret_cron()') IS NULL THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_PREFLIGHT : public.fn_lire_secret_cron() absente';
  END IF;
  IF pg_catalog.to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_PREFLIGHT : vault.decrypted_secrets absente';
  END IF;

  SELECT * INTO p FROM pg_catalog.pg_proc
   WHERE oid = pg_catalog.to_regprocedure('public.fn_trg_compteur_absences_sans_prevenir()');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_PREFLIGHT : fn_trg_compteur_absences_sans_prevenir() absente';
  END IF;
  IF pg_catalog.md5(p.prosrc) NOT IN ('d40ef473e3a16e00ee4d446f0dc3dc9d', 'fba1dc0d4525f53bc6615b34b8ad82b6') THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_PREFLIGHT : fn_trg_compteur_absences_sans_prevenir() différente de la définition LIVE relue (md5 %)', pg_catalog.md5(p.prosrc);
  END IF;
  IF NOT p.prosecdef OR p.provolatile <> 'v'
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, extensions']::text[]
     OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
     OR pg_catalog.format_type(p.prorettype, NULL) <> 'trigger' THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_PREFLIGHT : fn_trg_compteur_absences_sans_prevenir() : attributs inattendus';
  END IF;
  IF pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_PREFLIGHT : fn_trg_compteur_absences_sans_prevenir() : droits inattendus';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_trigger t
        WHERE t.tgrelid = 'public.missions'::regclass AND t.tgname = 'trg_compteur_absences_sans_prevenir'
          AND t.tgfoid = p.oid AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_PREFLIGHT : déclencheur trg_compteur_absences_sans_prevenir absent de missions';
  END IF;

  -- Ligne d'inventaire réalignée : seulement sur le corps relu (lot C, 20261214090000).
  SELECT * INTO p FROM pg_catalog.pg_proc
   WHERE oid = pg_catalog.to_regprocedure('public.dec_email_invitation_equipe_etab()');
  IF NOT FOUND OR pg_catalog.md5(p.prosrc) <> 'd79e4637db7aa6d0f80b8e3ed38b0691' THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_PREFLIGHT : dec_email_invitation_equipe_etab() absente ou différente du corps relu';
  END IF;
  IF EXISTS (SELECT 1 FROM private.security_definer_inventory i
              WHERE i.signature = 'dec_email_invitation_equipe_etab()' AND i.categorie <> 'SERVICE_ONLY_REVOQUE') THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_PREFLIGHT : dec_email_invitation_equipe_etab() : catégorie d''inventaire inattendue';
  END IF;
END;
$email_suspension_preflight$;

-- ── 2. Fonction : définition LIVE, lecture de l'URL et de la clé corrigée ─────
CREATE OR REPLACE FUNCTION public.fn_trg_compteur_absences_sans_prevenir()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $email_suspension_fn$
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
        SELECT NULLIF(btrim(ds.decrypted_secret), '') INTO v_url FROM vault.decrypted_secrets ds WHERE ds.name = 'supabase_url' LIMIT 1;
        v_token := public.fn_lire_secret_cron();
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
        ELSE RAISE WARNING 'fn_trg_compteur_absences_sans_prevenir : e-mail COMPTE_SUSPENDU non envoyé (URL ou clé absente du Vault)'; END IF;
      EXCEPTION WHEN OTHERS THEN RAISE WARNING 'fn_trg_compteur_absences_sans_prevenir : e-mail COMPTE_SUSPENDU non envoyé (SQLSTATE %)', SQLSTATE;
      END;
    END IF;
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$email_suspension_fn$;

-- ── 3. Inventaire SECURITY DEFINER ───────────────────────────────────────────
-- dec_email_invitation_equipe_etab() : empreinte réalignée sur le corps relu (catégorie et
-- justification inchangées). fn_trg_compteur_absences_sans_prevenir() : sa ligne, si elle
-- existe et suivait le corps d'avant, suit le nouveau.
UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE i.signature = 'dec_email_invitation_equipe_etab()'
   AND p.oid = pg_catalog.to_regprocedure('public.dec_email_invitation_equipe_etab()')
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);

UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE i.signature = 'fn_trg_compteur_absences_sans_prevenir()'
   AND p.oid = pg_catalog.to_regprocedure('public.fn_trg_compteur_absences_sans_prevenir()')
   AND i.definition_md5 = 'd40ef473e3a16e00ee4d446f0dc3dc9d';

-- ── 4. Postcondition ─────────────────────────────────────────────────────────
DO $email_suspension_postcondition$
DECLARE
  p record;
BEGIN
  SELECT * INTO p FROM pg_catalog.pg_proc
   WHERE oid = pg_catalog.to_regprocedure('public.fn_trg_compteur_absences_sans_prevenir()');
  IF pg_catalog.md5(p.prosrc) IS DISTINCT FROM 'fba1dc0d4525f53bc6615b34b8ad82b6' THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_POSTCONDITION : corps inattendu (md5 %)', pg_catalog.md5(p.prosrc);
  END IF;
  IF pg_catalog.strpos(p.prosrc, 'fn_lire_secret_cron(''') > 0
     OR (pg_catalog.length(p.prosrc) - pg_catalog.length(pg_catalog.replace(p.prosrc, 'net.http_post(', ''))) / pg_catalog.length('net.http_post(') <> 1
     OR (pg_catalog.length(p.prosrc) - pg_catalog.length(pg_catalog.replace(p.prosrc, '''apikey''', ''))) / pg_catalog.length('''apikey''') <> 1
     OR (pg_catalog.length(p.prosrc) - pg_catalog.length(pg_catalog.replace(p.prosrc, '''Authorization''', ''))) / pg_catalog.length('''Authorization''') <> 1 THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_POSTCONDITION : lecture du secret ou en-têtes apikey et Authorization inattendus';
  END IF;
  IF NOT p.prosecdef OR p.provolatile <> 'v'
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, extensions']::text[]
     OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
     OR pg_catalog.format_type(p.prorettype, NULL) <> 'trigger'
     OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_POSTCONDITION : SECURITY DEFINER, volatilité, search_path, propriétaire, type de retour ou droits inattendus';
  END IF;
  IF EXISTS (
       SELECT 1 FROM private.security_definer_inventory i
         JOIN pg_catalog.pg_proc q ON q.oid = pg_catalog.to_regprocedure('public.' || i.signature)
        WHERE i.signature IN ('dec_email_invitation_equipe_etab()', 'fn_trg_compteur_absences_sans_prevenir()')
          AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(q.prosrc)
          AND (i.signature = 'dec_email_invitation_equipe_etab()' OR i.definition_md5 = 'd40ef473e3a16e00ee4d446f0dc3dc9d')) THEN
    RAISE EXCEPTION 'EMAIL_SUSPENSION_POSTCONDITION : inventaire SECURITY DEFINER non à jour';
  END IF;
END;
$email_suspension_postcondition$;
