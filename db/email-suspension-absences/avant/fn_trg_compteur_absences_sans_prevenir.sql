CREATE OR REPLACE FUNCTION public.fn_trg_compteur_absences_sans_prevenir()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
$function$;
