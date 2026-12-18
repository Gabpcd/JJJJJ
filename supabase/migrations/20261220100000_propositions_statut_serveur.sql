-- Statut d'une proposition : changé par les fonctions serveur seulement
-- (catégorie B9 : déclencheur de protection et fonctions SECURITY DEFINER).
--
-- Règles :
-- 1. Une proposition (candidature PROPOSEE) ne change de statut que par une fonction serveur, chacune pour l'acteur à
--    qui la décision appartient :
--    - acceptation et refus : le soignant, par fn_repondre_proposition (appelée aussi par
--      fn_confirmer_action_planning_v1) ;
--    - expiration après 2 h : fn_repondre_proposition, fn_proposer_mission_soignant (nouvelle proposition au même
--      soignant) et les tâches planifiées ;
--    - refus quand la mission est attribuée à un autre soignant ou retirée : fn_repondre_proposition,
--      fn_etab_valider_acceptation_urgence, private.fn_retirer_missions_revue_store.
--    Aucun parcours ne retire une proposition côté établissement. Chaque fonction pose le contexte de transition
--    canonique (private.candidature_transition_context) pour les lignes qu'elle modifie, dans sa transaction.
-- 2. fn_protect_candidature_statut : un compte d'établissement ne change pas le statut d'une proposition par une
--    requête directe ; les transitions qu'il pose sur les autres statuts sont inchangées. Contexte système
--    (service_role, tâches planifiées sans compte) et administration : inchangés.
-- 3. Liste fermée des fonctions qui modifient les candidatures, vérifiée au préflight : toute autre fonction qui en
--    modifie une arrête la migration. Post-condition : celles qu'un compte connecté exécute posent le contexte de
--    transition, sauf l'annulation par le soignant, la suppression de son compte et la décision sur une candidature,
--    qui ne changent pas le statut d'une proposition ; les autres sont des tâches planifiées.
-- Aucune fonction créée, aucun droit modifié.
--
-- Définitions de départ : production relue le 18/12/2026 (catalogue, lecture seule) pour
-- fn_etab_valider_acceptation_urgence ; migration 20261220090000 pour fn_protect_candidature_statut et
-- fn_proposer_mission_soignant. Le préflight vérifie qu'elles n'ont pas changé.
-- Retour arrière : db/propositions-statut-serveur/avant/. Preuves : tests/node/propositions-statut-serveur.node.mjs,
-- tests/postgres/propositions-statut-serveur.pg17.mjs.

-- ── 1. Préflight : état de départ, ou état de cette migration (rejeu) ───────
DO $propositions_statut_preflight$
DECLARE
  r record;
  v_md5 text;
  v_definer boolean;
  v_proprietaire text;
  v_check text;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL
     OR pg_catalog.to_regclass('private.candidature_transition_context') IS NULL THEN
    RAISE EXCEPTION 'PROPOSITIONS_STATUT_PREFLIGHT : inventaire ou contexte de transition absent';
  END IF;
  SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO v_check FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'private.candidature_transition_context'::regclass
     AND c.conname = 'candidature_transition_context_status_check';
  IF v_check IS DISTINCT FROM 'CHECK ((allowed_status = ANY (ARRAY[''ACCEPTEE''::text, ''REFUSEE''::text, ''EXPIREE''::text, ''PROPOSEE''::text])))' THEN
    RAISE EXCEPTION 'PROPOSITIONS_STATUT_PREFLIGHT : contrainte du contexte de transition inattendue (%)', v_check;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.candidatures'::regclass AND t.tgname = 'trg_protect_candidature_statut'
                    AND t.tgfoid = 'public.fn_protect_candidature_statut()'::regprocedure AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'PROPOSITIONS_STATUT_PREFLIGHT : déclencheur trg_protect_candidature_statut absent ou inactif';
  END IF;

  -- Fonctions redéfinies : corps de départ, ou corps de cette migration ; SECURITY DEFINER, propriétaire postgres ;
  -- droits d'exécution ; ligne d'inventaire (catégorie, empreinte de l'un des deux corps).
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_protect_candidature_statut()', 'fn_protect_candidature_statut()',
     '461ff5413523858f081c745247c1e455', 'd47217ee145d5fc132b3beb6532f7659', 'SERVICE_ONLY_REVOQUE', false),
    ('public.fn_proposer_mission_soignant(uuid,uuid,text)', 'fn_proposer_mission_soignant(uuid,uuid,text)',
     'cf006379de50dbdf0e6cb0c961106154', '002e87200c9e0dc0c389b53a7c4509af', 'MIXTE_TENANT_ADMIN', true),
    ('public.fn_etab_valider_acceptation_urgence(uuid,text,text)', 'fn_etab_valider_acceptation_urgence(uuid,text,text)',
     '09110a0bc8eb8c8ed39b93d359049a83', '4be35cf65450a3eec4dc75276c226590', 'MIXTE_TENANT_ADMIN', true)
  ) AS t(signature, inventaire, depart, apres, categorie, authenticated) LOOP
    SELECT pg_catalog.md5(p.prosrc), p.prosecdef, pg_catalog.pg_get_userbyid(p.proowner)
      INTO v_md5, v_definer, v_proprietaire
      FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(r.signature);
    IF v_md5 IS NULL OR NOT (v_md5 = ANY (ARRAY[r.depart, r.apres])) THEN
      RAISE EXCEPTION 'PROPOSITIONS_STATUT_PREFLIGHT : % absente ou différente du corps de départ (%)', r.signature, v_md5;
    END IF;
    IF v_definer IS NOT TRUE OR v_proprietaire IS DISTINCT FROM 'postgres' THEN
      RAISE EXCEPTION 'PROPOSITIONS_STATUT_PREFLIGHT : % : SECURITY DEFINER et propriétaire postgres attendus', r.signature;
    END IF;
    IF pg_catalog.has_function_privilege('authenticated', r.signature, 'EXECUTE') IS DISTINCT FROM r.authenticated
       OR pg_catalog.has_function_privilege('anon', r.signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'PROPOSITIONS_STATUT_PREFLIGHT : droits d''exécution inattendus sur %', r.signature;
    END IF;
    IF EXISTS (SELECT 1 FROM private.security_definer_inventory i
                WHERE i.signature = r.inventaire
                  AND (i.categorie <> r.categorie OR NOT (i.definition_md5 = ANY (ARRAY[r.depart, r.apres])))) THEN
      RAISE EXCEPTION 'PROPOSITIONS_STATUT_PREFLIGHT : inventaire inattendu pour %', r.signature;
    END IF;
  END LOOP;

  -- Liste fermée des fonctions qui modifient les candidatures.
  FOR r IN
    SELECT n.nspname || '.' || p.proname AS nom, p.prosecdef AS definer
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
       AND p.prosrc ~* '\mupdate\s+(public\.)?"?candidatures"?\M'
  LOOP
    IF NOT (r.nom = ANY (ARRAY['private.fn_retirer_missions_revue_store', 'public.fn_annuler_candidature_soignant', 'public.fn_auto_transitions_missions', 'public.fn_etab_valider_acceptation_urgence', 'public.fn_expirer_candidatures_missions_demarrees', 'public.fn_proposer_mission_soignant', 'public.fn_repondre_proposition', 'public.fn_supprimer_mon_compte', 'public.fn_traiter_candidature'])) THEN
      RAISE EXCEPTION 'PROPOSITIONS_STATUT_PREFLIGHT : % modifie les candidatures hors de la liste vérifiée', r.nom;
    END IF;
    IF NOT r.definer THEN
      RAISE EXCEPTION 'PROPOSITIONS_STATUT_PREFLIGHT : % modifie les candidatures sans SECURITY DEFINER', r.nom;
    END IF;
  END LOOP;
END
$propositions_statut_preflight$;

-- ── 2. Déclencheur : aucune transition directe d'une proposition par un établissement ──
CREATE OR REPLACE FUNCTION public.fn_protect_candidature_statut()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL OR public.est_admin() THEN RETURN NEW; END IF;

  IF EXISTS (
    SELECT 1
      FROM private.candidature_transition_context ctx
     WHERE ctx.backend_pid = pg_backend_pid()
       AND ctx.transaction_id = txid_current()
       AND ctx.candidature_id = OLD.id
       AND ctx.mission_id = OLD.mission_id
       AND ctx.allowed_status = NEW.statut
  ) THEN
    IF NEW.mission_id IS DISTINCT FROM OLD.mission_id
       OR NEW.soignant_id IS DISTINCT FROM OLD.soignant_id THEN
      RAISE EXCEPTION 'Modification interdite';
    END IF;
    IF OLD.statut = 'PROPOSEE'
       AND NEW.statut IN ('ACCEPTEE', 'REFUSEE', 'EXPIREE') THEN
      NEW.message := OLD.message;
      RETURN NEW;
    END IF;
    IF OLD.statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB', 'PROPOSEE')
       AND NEW.statut = 'REFUSEE' THEN
      NEW.message := OLD.message;
      RETURN NEW;
    END IF;
    IF OLD.statut IN ('REFUSEE', 'EXPIREE')
       AND NEW.statut = 'PROPOSEE' THEN
      NEW.message := OLD.message;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Transition de statut candidature non autorisée: % → %', OLD.statut, NEW.statut;
  END IF;

  IF auth.uid() = OLD.soignant_id THEN
    IF NEW.mission_id IS DISTINCT FROM OLD.mission_id
       OR NEW.soignant_id IS DISTINCT FROM OLD.soignant_id THEN
      RAISE EXCEPTION 'Modification interdite';
    END IF;
    IF NEW.statut IS DISTINCT FROM OLD.statut THEN
      IF OLD.statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB')
         AND NEW.statut = 'ANNULEE' THEN
        RETURN NEW;
      ELSIF OLD.statut = 'ACCEPTEE'
            AND NEW.statut = 'ANNULEE'
            AND COALESCE(current_setting('jolene.annulation_soignant_ctx', true), '') = 'true' THEN
        RETURN NEW;
      ELSE
        RAISE EXCEPTION 'Vous ne pouvez pas modifier le statut de votre candidature (% → %)',
          OLD.statut, NEW.statut;
      END IF;
    END IF;
    IF NEW.message IS DISTINCT FROM OLD.message AND OLD.statut <> 'EN_ATTENTE' THEN
      RAISE EXCEPTION 'Vous ne pouvez plus modifier votre message';
    END IF;
    NEW.motif_refus := OLD.motif_refus;
    NEW.traite_le := OLD.traite_le;
    RETURN NEW;
  END IF;

  IF public.mon_etablissement_id() IS NOT NULL THEN
    IF NEW.mission_id IS DISTINCT FROM OLD.mission_id
       OR NEW.soignant_id IS DISTINCT FROM OLD.soignant_id THEN
      RAISE EXCEPTION 'Modification interdite';
    END IF;
    IF NEW.statut IS DISTINCT FROM OLD.statut
       AND NOT (
         (OLD.statut = 'EN_ATTENTE' AND NEW.statut IN ('ACCEPTEE', 'REFUSEE'))
         OR (OLD.statut = 'EN_ATTENTE_VALIDATION_ETAB' AND NEW.statut IN ('ACCEPTEE', 'REFUSEE'))
       ) THEN
      RAISE EXCEPTION 'Transition de statut candidature non autorisée: % → %', OLD.statut, NEW.statut;
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Accès refusé à cette candidature';
END;
$function$;

-- ── 3. Expiration par une nouvelle proposition : contexte de transition ─────
CREATE OR REPLACE FUNCTION public.fn_proposer_mission_soignant(p_mission_id uuid, p_soignant_id uuid, p_choix_contrat text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_mission record;
  v_soignant record;
  v_resolution jsonb;
  v_choix text;
  v_candidature_id uuid;
  v_candidature_statut text;
  v_operation_id uuid;
BEGIN
  SELECT * INTO v_mission FROM public.missions WHERE id = p_mission_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Mission introuvable'); END IF;
  -- Même habilitation que fn_traiter_candidature : permission candidatures sur l'établissement de la mission
  -- (administration comprise), avant toute écriture et avant le contexte de transition.
  IF public.fn_a_permission_etablissement('candidatures', v_mission.etablissement_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('error', 'Non autorisé');
  END IF;
  IF v_mission.statut <> 'OUVERTE' THEN
    RETURN jsonb_build_object('error', 'La mission n’est plus ouverte');
  END IF;

  SELECT * INTO v_soignant
    FROM public.soignants
   WHERE id = p_soignant_id AND supprime_le IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Soignant introuvable'); END IF;
  IF NOT private.fn_compatibilite_profil_mission(
    p_soignant_id, v_mission.profession_requise, v_mission.specialite_medicale_requise,
    COALESCE(v_mission.accepte_non_specialises, true), v_mission.accepte_internes, v_mission.fin_le
  ) THEN
    RETURN jsonb_build_object(
      'error', 'Ce soignant n’est pas compatible avec la profession requise par la mission (' ||
        v_mission.profession_requise::text || ').'
    );
  END IF;
  IF public.fn_est_exclu(p_soignant_id, v_mission.etablissement_id) THEN
    RETURN jsonb_build_object('error', 'Ce soignant est dans votre liste d’exclusions.');
  END IF;

  v_resolution := public.fn_resoudre_contrat_mission(
    p_mission_id, p_soignant_id, p_choix_contrat
  );
  IF COALESCE((v_resolution->>'ok')::boolean, false) IS NOT TRUE THEN
    RETURN v_resolution - 'ok';
  END IF;
  v_choix := v_resolution->>'contrat';
  IF NOT public.fn_documents_ok_pour_mission(p_soignant_id, v_choix) THEN
    RETURN jsonb_build_object(
      'error', 'Ce soignant n’a pas encore les documents validés pour une mission ' || lower(v_choix) || '.',
      'documents_requis_pour', v_choix
    );
  END IF;

  -- Proposition de plus de 2 h à ce soignant pour cette mission : expirée par le contexte de transition canonique,
  -- limité à ces lignes et à cette transaction.
  v_operation_id := gen_random_uuid();
  INSERT INTO private.candidature_transition_context (
    operation_id, backend_pid, transaction_id,
    candidature_id, mission_id, allowed_status
  )
  SELECT v_operation_id, pg_backend_pid(), txid_current(), c.id, c.mission_id, 'EXPIREE'
    FROM public.candidatures c
   WHERE c.mission_id = p_mission_id
     AND c.soignant_id = p_soignant_id
     AND c.statut = 'PROPOSEE'
     AND c.cree_le < now() - interval '2 hours';
  UPDATE public.candidatures
     SET statut = 'EXPIREE', traite_le = now()
   WHERE mission_id = p_mission_id
     AND soignant_id = p_soignant_id
     AND statut = 'PROPOSEE'
     AND cree_le < now() - interval '2 hours';
  DELETE FROM private.candidature_transition_context
   WHERE operation_id = v_operation_id;

  SELECT id, statut
    INTO v_candidature_id, v_candidature_statut
    FROM public.candidatures
   WHERE mission_id = p_mission_id
     AND soignant_id = p_soignant_id
   FOR UPDATE;

  IF FOUND AND v_candidature_statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB', 'PROPOSEE', 'ACCEPTEE') THEN
    RETURN jsonb_build_object('error', 'Cette mission a déjà été proposée à ce soignant.');
  END IF;

  IF v_candidature_id IS NULL THEN
    INSERT INTO public.candidatures(
      mission_id, soignant_id, statut, type_contrat_choisi
    ) VALUES (
      p_mission_id, p_soignant_id, 'PROPOSEE', v_choix
    ) RETURNING id INTO v_candidature_id;
  ELSE
    -- Nouvelle proposition après un refus ou une expiration : contexte de transition canonique,
    -- limité à cette ligne et à cette transaction.
    v_operation_id := gen_random_uuid();
    INSERT INTO private.candidature_transition_context (
      operation_id, backend_pid, transaction_id,
      candidature_id, mission_id, allowed_status
    ) VALUES (
      v_operation_id, pg_backend_pid(), txid_current(),
      v_candidature_id, p_mission_id, 'PROPOSEE'
    );
    UPDATE public.candidatures
       SET statut = 'PROPOSEE',
           type_contrat_choisi = v_choix,
           traite_le = NULL,
           motif_refus = NULL,
           cree_le = now()
     WHERE id = v_candidature_id;
    DELETE FROM private.candidature_transition_context
     WHERE operation_id = v_operation_id;
  END IF;

  PERFORM public.fn_ecrire_audit_safe(
    p_acteur_id := auth.uid(),
    p_type_acteur := CASE WHEN public.est_admin() THEN 'ADMIN' ELSE 'ADMIN_ETABLISSEMENT' END,
    p_action := 'MISSION_PROPOSEE_SOIGNANT',
    p_type_ressource := 'candidature',
    p_id_ressource := v_candidature_id,
    p_details := jsonb_build_object(
      'mission_id', p_mission_id,
      'soignant_id', p_soignant_id,
      'profession_requise', v_mission.profession_requise::text,
      'type_contrat_choisi', v_choix,
      'reactivation', v_candidature_statut IS NOT NULL
    )
  );

  INSERT INTO public.notifications(destinataire_id, type, titre, corps, lien, type_destinataire)
  VALUES (
    p_soignant_id, 'CANDIDATURE_PROPOSEE', 'Mission proposée',
    'Un établissement vous propose la mission « ' || public.fn_html_escape(v_mission.intitule) ||
      ' » en ' || lower(v_choix) || '.',
    '/soignant/missions/' || p_mission_id, 'SOIGNANT'
  );

  RETURN jsonb_build_object(
    'success', true,
    'candidature_id', v_candidature_id,
    'choix_persiste', v_choix,
    'profession_requise', v_mission.profession_requise::text,
    'reactivation', v_candidature_statut IS NOT NULL
  );
END;
$function$;

-- ── 4. Refus des autres candidatures à l'attribution d'une mission urgente : contexte de transition ──
CREATE OR REPLACE FUNCTION public.fn_etab_valider_acceptation_urgence(p_candidature_id uuid, p_action text, p_motif_refus text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_etab_id UUID;
  v_cand RECORD;
  v_attribution jsonb;
  v_message text;
  v_operation uuid;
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

    -- Autres candidatures et propositions de la mission refusées par le contexte de transition canonique,
    -- limité à ces lignes et à cette transaction.
    v_operation := gen_random_uuid();
    INSERT INTO private.candidature_transition_context
      (operation_id, backend_pid, transaction_id, candidature_id, mission_id, allowed_status)
    SELECT v_operation, pg_backend_pid(), txid_current(), c.id, c.mission_id, 'REFUSEE'
      FROM candidatures c
     WHERE c.mission_id = v_cand.mission_id
       AND c.id <> p_candidature_id
       AND c.statut IN ('EN_ATTENTE','EN_ATTENTE_VALIDATION_ETAB','PROPOSEE');
    UPDATE candidatures
    SET statut = 'REFUSEE', traite_le = NOW(),
        motif_refus = COALESCE(motif_refus, 'Mission attribuée à un autre soignant')
    WHERE mission_id = v_cand.mission_id
      AND id <> p_candidature_id
      AND statut IN ('EN_ATTENTE','EN_ATTENTE_VALIDATION_ETAB','PROPOSEE');
    DELETE FROM private.candidature_transition_context WHERE operation_id = v_operation;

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
$function$;

-- Inventaire SECURITY DEFINER : empreinte alignée sur les corps redéfinis (catégories inchangées).
UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE (i.signature, p.oid) IN (
         ('fn_protect_candidature_statut()', pg_catalog.to_regprocedure('public.fn_protect_candidature_statut()')::oid),
         ('fn_proposer_mission_soignant(uuid,uuid,text)', pg_catalog.to_regprocedure('public.fn_proposer_mission_soignant(uuid,uuid,text)')::oid),
         ('fn_etab_valider_acceptation_urgence(uuid,text,text)', pg_catalog.to_regprocedure('public.fn_etab_valider_acceptation_urgence(uuid,text,text)')::oid))
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);

-- ── 5. Post-condition ────────────────────────────────────────────────────────
DO $propositions_statut_postcondition$
DECLARE
  r record;
  v_md5 text;
  v_definer boolean;
  v_proprietaire text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_protect_candidature_statut()', 'fn_protect_candidature_statut()', 'd47217ee145d5fc132b3beb6532f7659', false),
    ('public.fn_proposer_mission_soignant(uuid,uuid,text)', 'fn_proposer_mission_soignant(uuid,uuid,text)', '002e87200c9e0dc0c389b53a7c4509af', true),
    ('public.fn_etab_valider_acceptation_urgence(uuid,text,text)', 'fn_etab_valider_acceptation_urgence(uuid,text,text)', '4be35cf65450a3eec4dc75276c226590', true)
  ) AS t(signature, inventaire, apres, authenticated) LOOP
    SELECT pg_catalog.md5(p.prosrc), p.prosecdef, pg_catalog.pg_get_userbyid(p.proowner)
      INTO v_md5, v_definer, v_proprietaire
      FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(r.signature);
    IF v_md5 IS DISTINCT FROM r.apres OR v_definer IS NOT TRUE OR v_proprietaire IS DISTINCT FROM 'postgres'
       OR pg_catalog.has_function_privilege('authenticated', r.signature, 'EXECUTE') IS DISTINCT FROM r.authenticated
       OR pg_catalog.has_function_privilege('anon', r.signature, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM private.security_definer_inventory i
                   WHERE i.signature = r.inventaire AND i.definition_md5 IS DISTINCT FROM r.apres) THEN
      RAISE EXCEPTION 'PROPOSITIONS_STATUT_POSTCONDITION : % : corps, droits ou inventaire inattendus', r.signature;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.candidatures'::regclass AND t.tgname = 'trg_protect_candidature_statut'
                    AND t.tgfoid = 'public.fn_protect_candidature_statut()'::regprocedure AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'PROPOSITIONS_STATUT_POSTCONDITION : déclencheur trg_protect_candidature_statut absent ou inactif';
  END IF;
  -- Fonctions exécutables par un compte connecté qui modifient les candidatures : contexte de transition posé, sauf
  -- les trois qui ne changent pas le statut d'une proposition (annulation par le soignant, suppression de son compte,
  -- décision sur une candidature).
  FOR r IN
    SELECT n.nspname || '.' || p.proname AS nom
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
       AND p.prosrc ~* '\mupdate\s+(public\.)?"?candidatures"?\M'
       AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND p.prosrc !~ 'candidature_transition_context'
       AND n.nspname || '.' || p.proname NOT IN ('public.fn_annuler_candidature_soignant', 'public.fn_supprimer_mon_compte',
                                                 'public.fn_traiter_candidature')
  LOOP
    RAISE EXCEPTION 'PROPOSITIONS_STATUT_POSTCONDITION : % modifie les candidatures sans contexte de transition', r.nom;
  END LOOP;
END
$propositions_statut_postcondition$;
