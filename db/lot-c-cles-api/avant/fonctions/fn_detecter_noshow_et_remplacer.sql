CREATE OR REPLACE FUNCTION public.fn_detecter_noshow_et_remplacer()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
                'Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_token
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
                'Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_token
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
$function$
