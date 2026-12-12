-- Validation d'une acceptation du pool d'urgence : l'attribution passe par fn_finaliser_attribution_mission.
--
-- Constat (dump re-baseliné du 10/12/2026, corps identique à la production relu le 12/12/2026, md5
-- e6612d5b3bb4f8e838d2fe7b6d5926e9) : la branche VALIDER de public.fn_etab_valider_acceptation_urgence fait un
-- UPDATE missions SET statut = 'ASSIGNEE', soignant_assigne_id = … direct, sans poser le régime
-- (type_contrat_applique), sans contrat ni paiement. dec_verifier_docs_jusqua_fin lève alors « Le contrat appliqué doit
-- être déterminé avant l'affectation. » (check_violation) : la validation échoue sur toute mission jamais attribuée.
-- Sur une mission rouverte elle passait avec le régime de l'ancien titulaire (défaut corrigé par 20261212120000, qui
-- rend ce cas identique au premier). Dernière validation au journal : 02/05/2026 ; aucune acceptation en attente le
-- 12/12/2026.
--
-- Correction (seule la branche VALIDER change ; contrôles d'accès, messages, notifications, audit et forme du retour
-- inchangés ; REFUSER inchangée) :
--   - le régime vient de la candidature : candidatures.type_contrat_choisi, posé par fn_accepter_mission_urgence avec le
--     contrat résolu par fn_resoudre_contrat_mission au moment de l'acceptation ;
--   - mission « au choix » (type_contrat_recherche = 'TOUS') sans choix enregistré (candidature antérieure à ce champ) :
--     refus explicite en success = false, code CHOIX_CONTRAT_ABSENT, rien n'est écrit. Aucune règle de régime n'est
--     déduite ici ;
--   - l'attribution passe par public.fn_finaliser_attribution_mission(mission, soignant, choix), seul écrivain du
--     régime : régime revérifié (profil, mode d'exercice), documents, plafond de 48 h, contrat, paiement. Son refus est
--     renvoyé tel quel en success = false ; un refus levé par un déclencheur de missions (check_violation ou
--     raise_exception) est renvoyé en success = false avec son message. Dans les deux cas rien n'est écrit : la
--     candidature reste EN_ATTENTE_VALIDATION_ETAB, les autres candidatures ne sont pas refusées, aucune notification
--     ni audit de validation ;
--   - ensuite seulement : candidature ACCEPTEE, autres candidatures REFUSEE, notification, audit, comme avant.
-- CREATE OR REPLACE : signature, propriétaire et droits conservés (EXECUTE authenticated et service_role) ; aucun GRANT.
-- Inventaire SECURITY DEFINER : empreinte mise à jour, catégorie MIXTE_TENANT_ADMIN conservée.

DO $pool_urgence_preflight$
DECLARE
  v_md5 text;
BEGIN
  SELECT pg_catalog.md5(p.prosrc) INTO v_md5
    FROM pg_catalog.pg_proc p
   WHERE p.oid = pg_catalog.to_regprocedure('public.fn_etab_valider_acceptation_urgence(uuid,text,text)');
  IF v_md5 IS NULL THEN
    RAISE EXCEPTION 'POOL_URGENCE_PREFLIGHT : fn_etab_valider_acceptation_urgence(uuid,text,text) absente';
  END IF;
  -- Corps LIVE d'avant, ou celui de cette migration (rejeu).
  IF v_md5 NOT IN ('e6612d5b3bb4f8e838d2fe7b6d5926e9', '09110a0bc8eb8c8ed39b93d359049a83') THEN
    RAISE EXCEPTION 'POOL_URGENCE_PREFLIGHT : corps différent de la définition LIVE relue (md5 %)', v_md5;
  END IF;
  IF pg_catalog.to_regprocedure('public.fn_finaliser_attribution_mission(uuid,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'POOL_URGENCE_PREFLIGHT : fn_finaliser_attribution_mission(uuid,uuid,text) absente';
  END IF;
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL THEN
    RAISE EXCEPTION 'POOL_URGENCE_PREFLIGHT : private.security_definer_inventory absente';
  END IF;
END;
$pool_urgence_preflight$;

CREATE OR REPLACE FUNCTION public.fn_etab_valider_acceptation_urgence(p_candidature_id uuid, p_action text, p_motif_refus text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $fn_valider_urgence$
DECLARE
  v_uid UUID := auth.uid();
  v_etab_id UUID;
  v_cand RECORD;
  v_attribution jsonb;
  v_message text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non authentifié');
  END IF;

  IF p_action NOT IN ('VALIDER', 'REFUSER') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Action invalide (VALIDER ou REFUSER)');
  END IF;

  IF NOT est_admin() THEN
    v_etab_id := mon_etablissement_id();
    IF v_etab_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Accès refusé');
    END IF;
  END IF;

  SELECT c.*, m.etablissement_id, m.statut AS mission_statut, m.intitule AS mission_intitule,
         m.type_contrat_recherche::text AS mission_type_contrat_recherche
  INTO v_cand
  FROM candidatures c
  JOIN missions m ON m.id = c.mission_id
  WHERE c.id = p_candidature_id;

  IF v_cand IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Candidature introuvable');
  END IF;

  IF NOT est_admin() AND v_cand.etablissement_id <> v_etab_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cette candidature n''appartient pas à votre étab');
  END IF;

  IF v_cand.statut <> 'EN_ATTENTE_VALIDATION_ETAB' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Candidature déjà traitée (statut: ' || v_cand.statut || ')');
  END IF;

  IF p_action = 'VALIDER' THEN
    IF v_cand.mission_statut <> 'OUVERTE' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Mission n''est plus disponible');
    END IF;

    -- Régime choisi par le soignant à l'acceptation ; mission « au choix » sans choix enregistré : refus, rien n'est écrit.
    IF v_cand.type_contrat_choisi IS NULL AND upper(COALESCE(v_cand.mission_type_contrat_recherche, '')) = 'TOUS' THEN
      RETURN jsonb_build_object('success', false, 'code', 'CHOIX_CONTRAT_ABSENT',
        'error', 'Le régime choisi par le soignant (salarié ou libéral) n''est pas enregistré pour cette acceptation : elle ne peut pas être validée.');
    END IF;

    -- Attribution par le seul écrivain du régime ; un refus n'écrit rien.
    BEGIN
      v_attribution := public.fn_finaliser_attribution_mission(
        v_cand.mission_id, v_cand.soignant_id, v_cand.type_contrat_choisi
      );
    EXCEPTION WHEN check_violation OR raise_exception THEN
      GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT;
      RETURN jsonb_build_object('success', false, 'error', v_message);
    END;
    IF COALESCE((v_attribution->>'success')::boolean, false) IS NOT TRUE THEN
      RETURN jsonb_build_object('success', false)
        || (COALESCE(v_attribution, '{}'::jsonb) - 'success')
        || jsonb_build_object('error', COALESCE(v_attribution->>'error', 'Attribution impossible'));
    END IF;

    UPDATE candidatures
    SET statut = 'ACCEPTEE', traite_le = NOW()
    WHERE id = p_candidature_id;

    UPDATE candidatures
    SET statut = 'REFUSEE', traite_le = NOW(),
        motif_refus = COALESCE(motif_refus, 'Mission attribuée à un autre soignant')
    WHERE mission_id = v_cand.mission_id
      AND id <> p_candidature_id
      AND statut IN ('EN_ATTENTE','EN_ATTENTE_VALIDATION_ETAB','PROPOSEE');

    INSERT INTO notifications (destinataire_id, type_destinataire, type, titre, corps, lien, type_ressource, id_ressource)
    VALUES (
      v_cand.soignant_id, 'SOIGNANT', 'MISSION_ASSIGNEE',
      '✅ Mission urgente confirmée',
      'L''établissement a validé votre acceptation. Mission "' || v_cand.mission_intitule || '" assignée.',
      '/soignant/missions/' || v_cand.mission_id::text,
      'mission', v_cand.mission_id
    );

    PERFORM public.fn_ecrire_audit_safe(
      p_acteur_id := v_uid,
      p_type_acteur := 'ADMIN_ETABLISSEMENT',
      p_action := 'POOL_URGENCE_VALIDATION_ETAB',
      p_type_ressource := 'candidature',
      p_id_ressource := p_candidature_id,
      p_details := jsonb_build_object('mission_id', v_cand.mission_id, 'soignant_id', v_cand.soignant_id)
    );

    RETURN jsonb_build_object('success', true, 'action', 'VALIDER', 'mission_id', v_cand.mission_id);
  ELSE
    UPDATE candidatures
    SET statut = 'REFUSEE', traite_le = NOW(),
        motif_refus = COALESCE(p_motif_refus, 'Candidature refusée par l''établissement')
    WHERE id = p_candidature_id;

    INSERT INTO notifications (destinataire_id, type_destinataire, type, titre, corps, lien, type_ressource, id_ressource)
    VALUES (
      v_cand.soignant_id, 'SOIGNANT', 'CANDIDATURE_REFUSEE',
      'Acceptation pool urgence refusée',
      'L''établissement a refusé votre acceptation. Motif : '
        || COALESCE(p_motif_refus, 'non précisé') || '.',
      '/soignant/pool-urgence',
      'candidature', p_candidature_id
    );

    PERFORM public.fn_ecrire_audit_safe(
      p_acteur_id := v_uid,
      p_type_acteur := 'ADMIN_ETABLISSEMENT',
      p_action := 'POOL_URGENCE_REFUS_ETAB',
      p_type_ressource := 'candidature',
      p_id_ressource := p_candidature_id,
      p_details := jsonb_build_object('mission_id', v_cand.mission_id, 'motif', p_motif_refus)
    );

    RETURN jsonb_build_object('success', true, 'action', 'REFUSER');
  END IF;
END;
$fn_valider_urgence$;

INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT 'fn_etab_valider_acceptation_urgence(uuid,text,text)', 'MIXTE_TENANT_ADMIN', pg_catalog.md5(p.prosrc),
       'RPC mixte: branche tenant (auth.uid) et élévation admin (est_admin() explicitement conservées. VALIDER attribue par fn_finaliser_attribution_mission avec le choix de contrat de la candidature. Source : 20261212122000_pool_urgence_validation_attribution.sql',
       pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE p.oid = 'public.fn_etab_valider_acceptation_urgence(uuid,text,text)'::regprocedure
ON CONFLICT (signature) DO UPDATE
SET categorie = EXCLUDED.categorie,
    definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification,
    recense_le = EXCLUDED.recense_le;

DO $pool_urgence_postcondition$
DECLARE
  v_proc oid := 'public.fn_etab_valider_acceptation_urgence(uuid,text,text)'::regprocedure;
BEGIN
  IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_proc)
     OR (SELECT pg_catalog.pg_get_userbyid(p.proowner) FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) <> 'postgres'
     OR (SELECT p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) IS DISTINCT FROM ARRAY['search_path=public, extensions']
     OR NOT pg_catalog.has_function_privilege('authenticated', v_proc, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_proc, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_proc, 'EXECUTE') THEN
    RAISE EXCEPTION 'POOL_URGENCE_POSTCONDITION : propriétés ou droits de fn_etab_valider_acceptation_urgence modifiés';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = v_proc
                    AND p.prosrc ~ 'fn_finaliser_attribution_mission\('
                    AND p.prosrc !~ 'UPDATE missions') THEN
    RAISE EXCEPTION 'POOL_URGENCE_POSTCONDITION : la validation écrit encore missions directement';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i, pg_catalog.pg_proc p
                  WHERE i.signature = 'fn_etab_valider_acceptation_urgence(uuid,text,text)' AND p.oid = v_proc
                    AND i.definition_md5 = pg_catalog.md5(p.prosrc) AND i.categorie = 'MIXTE_TENANT_ADMIN') THEN
    RAISE EXCEPTION 'POOL_URGENCE_POSTCONDITION : inventaire SECURITY DEFINER non à jour';
  END IF;
END;
$pool_urgence_postcondition$;
