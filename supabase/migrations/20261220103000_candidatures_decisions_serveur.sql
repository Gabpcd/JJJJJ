-- Candidatures : un compte d'établissement ne modifie une candidature que par les fonctions serveur
-- (catégorie B9 : déclencheur de protection et fonctions SECURITY DEFINER).
--
-- Règles :
-- 1. Un compte d'établissement ne modifie aucune colonne d'une candidature par une requête directe. Il décide d'une
--    candidature par fn_traiter_candidature (acceptation ou refus d'une candidature en attente) et
--    fn_etab_valider_acceptation_urgence (validation ou refus d'une acceptation urgente), propose une mission par
--    fn_proposer_mission_soignant ; l'invitation depuis ses favoris reste une création directe (politique
--    pol_cand_insert, inchangée). Soignant, administration et contexte système : inchangés.
-- 2. fn_traiter_candidature et fn_etab_valider_acceptation_urgence posent le contexte de transition canonique
--    (private.candidature_transition_context) pour les lignes qu'elles modifient, dans leur transaction ; à la
--    validation d'une acceptation urgente, le refus des autres candidatures ne modifie que les lignes de ce contexte ;
--    fn_protect_candidature_statut admet EN_ATTENTE / EN_ATTENTE_VALIDATION_ETAB → ACCEPTEE dans ce contexte.
-- 3. Valider ou refuser une acceptation urgente (fn_etab_valider_acceptation_urgence) exige la même habilitation que
--    fn_traiter_candidature : fn_a_permission_etablissement('candidatures', établissement de la mission), administration
--    comprise ; sinon réponse « Non autorisé », rien n'est écrit.
-- 4. Liste fermée des fonctions qui modifient les candidatures, vérifiée au préflight. Post-condition : celles qu'un
--    compte connecté exécute posent le contexte de transition, sauf l'annulation par le soignant et la suppression de
--    son compte, qui portent sur ses propres candidatures.
-- 5. Post-condition : toute fonction exécutable par un compte connecté qui pose le contexte de transition contrôle
--    elle-même l'habilitation de l'appelant avant de le poser : fn_a_permission_etablissement('candidatures', ...)
--    côté établissement. Liste fermée des autres : fn_repondre_proposition (le soignant répond à sa propre
--    proposition, soignant_id = auth.uid()) et private.fn_retirer_missions_revue_store (tâche système).
-- Aucune fonction créée, aucun droit modifié.
--
-- Définitions de départ : production relue le 18/12/2026 (catalogue, lecture seule) pour fn_traiter_candidature ;
-- migration 20261220100000 pour fn_protect_candidature_statut et fn_etab_valider_acceptation_urgence. Le préflight
-- vérifie qu'elles n'ont pas changé.
-- Retour arrière : db/candidatures-decisions-serveur/avant/. Preuves : tests/node/candidatures-decisions-serveur.node.mjs,
-- tests/postgres/candidatures-decisions-serveur.pg17.mjs.

-- ── 1. Préflight : état de départ, ou état de cette migration (rejeu) ───────
DO $candidatures_decisions_preflight$
DECLARE
  r record;
  v_md5 text;
  v_definer boolean;
  v_proprietaire text;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL
     OR pg_catalog.to_regclass('private.candidature_transition_context') IS NULL THEN
    RAISE EXCEPTION 'CANDIDATURES_DECISIONS_PREFLIGHT : inventaire ou contexte de transition absent';
  END IF;
  IF pg_catalog.to_regprocedure('public.fn_a_permission_etablissement(text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'CANDIDATURES_DECISIONS_PREFLIGHT : fn_a_permission_etablissement absente';
  END IF;
  IF pg_catalog.has_table_privilege('authenticated', 'private.candidature_transition_context', 'INSERT, UPDATE, DELETE')
     OR pg_catalog.has_table_privilege('anon', 'private.candidature_transition_context', 'INSERT, UPDATE, DELETE') THEN
    RAISE EXCEPTION 'CANDIDATURES_DECISIONS_PREFLIGHT : contexte de transition modifiable par un compte';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.candidatures'::regclass AND t.tgname = 'trg_protect_candidature_statut'
                    AND t.tgfoid = 'public.fn_protect_candidature_statut()'::regprocedure AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'CANDIDATURES_DECISIONS_PREFLIGHT : déclencheur trg_protect_candidature_statut absent ou inactif';
  END IF;

  -- Fonctions redéfinies : corps de départ, ou corps de cette migration ; SECURITY DEFINER, propriétaire postgres ;
  -- droits d'exécution ; ligne d'inventaire (catégorie, empreinte de l'un des deux corps).
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_protect_candidature_statut()', 'fn_protect_candidature_statut()',
     'd47217ee145d5fc132b3beb6532f7659', '64546018e75e1b6ae64c65454a5b1b11', 'SERVICE_ONLY_REVOQUE', false),
    ('public.fn_etab_valider_acceptation_urgence(uuid,text,text)', 'fn_etab_valider_acceptation_urgence(uuid,text,text)',
     '4be35cf65450a3eec4dc75276c226590', '08869826ff23f910d2da1ef0b599e5a6', 'MIXTE_TENANT_ADMIN', true),
    ('public.fn_traiter_candidature(uuid,text,text)', 'fn_traiter_candidature(uuid,text,text)',
     '0d03cbf0615cc9953013cff666b4b107', '967d62cc360f8a4288c8242b89f8fb1b', 'RPC_UTILISATEUR_AUTH_INTERNE', true)
  ) AS t(signature, inventaire, depart, apres, categorie, authenticated) LOOP
    SELECT pg_catalog.md5(p.prosrc), p.prosecdef, pg_catalog.pg_get_userbyid(p.proowner)
      INTO v_md5, v_definer, v_proprietaire
      FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(r.signature);
    IF v_md5 IS NULL OR NOT (v_md5 = ANY (ARRAY[r.depart, r.apres])) THEN
      RAISE EXCEPTION 'CANDIDATURES_DECISIONS_PREFLIGHT : % absente ou différente du corps de départ (%)', r.signature, v_md5;
    END IF;
    IF v_definer IS NOT TRUE OR v_proprietaire IS DISTINCT FROM 'postgres' THEN
      RAISE EXCEPTION 'CANDIDATURES_DECISIONS_PREFLIGHT : % : SECURITY DEFINER et propriétaire postgres attendus', r.signature;
    END IF;
    IF pg_catalog.has_function_privilege('authenticated', r.signature, 'EXECUTE') IS DISTINCT FROM r.authenticated
       OR pg_catalog.has_function_privilege('anon', r.signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'CANDIDATURES_DECISIONS_PREFLIGHT : droits d''exécution inattendus sur %', r.signature;
    END IF;
    IF EXISTS (SELECT 1 FROM private.security_definer_inventory i
                WHERE i.signature = r.inventaire
                  AND (i.categorie <> r.categorie OR NOT (i.definition_md5 = ANY (ARRAY[r.depart, r.apres])))) THEN
      RAISE EXCEPTION 'CANDIDATURES_DECISIONS_PREFLIGHT : inventaire inattendu pour %', r.signature;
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
      RAISE EXCEPTION 'CANDIDATURES_DECISIONS_PREFLIGHT : % modifie les candidatures hors de la liste vérifiée', r.nom;
    END IF;
    IF NOT r.definer THEN
      RAISE EXCEPTION 'CANDIDATURES_DECISIONS_PREFLIGHT : % modifie les candidatures sans SECURITY DEFINER', r.nom;
    END IF;
  END LOOP;
END
$candidatures_decisions_preflight$;

-- ── 2. Déclencheur : aucune modification directe d'une candidature par un établissement ──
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
    IF OLD.statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB')
       AND NEW.statut = 'ACCEPTEE' THEN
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
    RAISE EXCEPTION 'Une candidature est modifiée par les fonctions serveur seulement (décision, proposition)';
  END IF;
  RAISE EXCEPTION 'Accès refusé à cette candidature';
END;
$function$;

-- ── 3. Décision sur une candidature : contexte de transition ────────────────
CREATE OR REPLACE FUNCTION public.fn_traiter_candidature(p_candidature_id uuid, p_decision text, p_motif text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_candidature public.candidatures%ROWTYPE;
  v_mission public.missions%ROWTYPE;
  v_mission_id uuid;
  v_result jsonb;
  v_notification jsonb;
  v_operation uuid := pg_catalog.gen_random_uuid();
BEGIN
  IF p_decision IS NULL
     OR p_decision NOT IN ('ACCEPTEE', 'REFUSEE') THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Décision invalide');
  END IF;

  -- Ordre global de verrouillage : mission avant candidature. Deux candidats
  -- traités simultanément pour la même mission ne peuvent ainsi pas former le
  -- cycle candidature A -> mission -> candidature B.
  SELECT c.mission_id INTO v_mission_id
  FROM public.candidatures c
  WHERE c.id = p_candidature_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Candidature introuvable');
  END IF;

  SELECT mi.* INTO v_mission
  FROM public.missions mi
  WHERE mi.id = v_mission_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Mission introuvable');
  END IF;

  SELECT c.* INTO v_candidature
  FROM public.candidatures c
  WHERE c.id = p_candidature_id
    AND c.mission_id = v_mission_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Candidature introuvable');
  END IF;
  IF public.fn_a_permission_etablissement(
       'candidatures',
       v_mission.etablissement_id
     ) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('error', 'Non autorisé');
  END IF;
  IF v_candidature.statut::text NOT IN (
    'EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB'
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'error', 'Cette candidature a déjà été traitée.'
    );
  END IF;

  IF p_decision = 'REFUSEE' THEN
    -- Décision par le contexte de transition canonique, limité à cette ligne et à cette transaction.
    INSERT INTO private.candidature_transition_context
      (operation_id, backend_pid, transaction_id, candidature_id, mission_id, allowed_status)
    SELECT v_operation, pg_catalog.pg_backend_pid(), pg_catalog.txid_current(), c.id, c.mission_id, 'REFUSEE'
      FROM public.candidatures c
     WHERE c.id = p_candidature_id;
    UPDATE public.candidatures
    SET statut = 'REFUSEE', motif_refus = p_motif,
        traite_le = pg_catalog.now()
    WHERE id = p_candidature_id;
    DELETE FROM private.candidature_transition_context WHERE operation_id = v_operation;

    INSERT INTO public.notifications (
      destinataire_id, type, titre, corps, lien, type_destinataire
    ) VALUES (
      v_candidature.soignant_id,
      'CANDIDATURE_REFUSEE',
      'Candidature non retenue',
      'Votre candidature pour « ' || v_mission.intitule ||
        ' » n''a pas été retenue.' ||
        CASE WHEN p_motif IS NOT NULL
          THEN ' Motif : ' || p_motif
          ELSE ''
        END,
      '/soignant/missions',
      'SOIGNANT'
    );
    RETURN pg_catalog.jsonb_build_object('success', true);
  END IF;

  v_result := public.fn_finaliser_attribution_mission(
    v_candidature.mission_id,
    v_candidature.soignant_id,
    v_candidature.type_contrat_choisi
  );
  IF COALESCE((v_result->>'success')::boolean, false) IS NOT TRUE THEN
    IF v_result->>'documents_requis_pour' IS NOT NULL THEN
      INSERT INTO public.notifications (
        destinataire_id, type, titre, corps, lien, type_destinataire
      )
      SELECT
        v_candidature.soignant_id,
        'RAPPEL_DOCUMENTS',
        'Un établissement veut accepter votre candidature',
        'Complétez les documents requis pour la mission ' ||
          pg_catalog.lower(v_result->>'documents_requis_pour') ||
          ' afin de finaliser votre contrat.',
        '/soignant/mes-documents',
        'SOIGNANT'
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.notifications n
        WHERE n.destinataire_id = v_candidature.soignant_id
          AND n.type = 'RAPPEL_DOCUMENTS'
          AND n.cree_le > pg_catalog.now() - interval '6 hours'
      );
    END IF;
    RETURN v_result;
  END IF;

  -- Acceptation, puis refus des autres candidatures en attente, par le contexte de transition canonique.
  INSERT INTO private.candidature_transition_context
    (operation_id, backend_pid, transaction_id, candidature_id, mission_id, allowed_status)
  SELECT v_operation, pg_catalog.pg_backend_pid(), pg_catalog.txid_current(), c.id, c.mission_id, 'ACCEPTEE'
    FROM public.candidatures c
   WHERE c.id = p_candidature_id;
  INSERT INTO private.candidature_transition_context
    (operation_id, backend_pid, transaction_id, candidature_id, mission_id, allowed_status)
  SELECT v_operation, pg_catalog.pg_backend_pid(), pg_catalog.txid_current(), c.id, c.mission_id, 'REFUSEE'
    FROM public.candidatures c
   WHERE c.mission_id = v_candidature.mission_id
     AND c.id <> p_candidature_id
     AND c.statut::text IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB');
  UPDATE public.candidatures
  SET statut = 'ACCEPTEE', traite_le = pg_catalog.now()
  WHERE id = p_candidature_id;
  UPDATE public.candidatures
  SET statut = 'REFUSEE',
      motif_refus = 'Un autre candidat a été sélectionné',
      traite_le = pg_catalog.now()
  WHERE mission_id = v_candidature.mission_id
    AND id <> p_candidature_id
    AND statut::text IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB');
  DELETE FROM private.candidature_transition_context WHERE operation_id = v_operation;

  v_notification := public.fn_notifier_candidature_acceptee(
    v_candidature.mission_id,
    v_candidature.soignant_id,
    'Candidature acceptée',
    'Votre candidature pour « ' || v_mission.intitule ||
      ' » a été acceptée. Signez votre contrat.'
  );
  IF COALESCE((v_notification->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Notification d''acceptation impossible : %',
      COALESCE(v_notification->>'error', 'erreur inconnue');
  END IF;

  IF v_result->>'choix_applique' = 'LIBERAL'
     AND NOT COALESCE((
       SELECT s.mandat_facturation_signe
       FROM public.soignants s
       WHERE s.id = v_candidature.soignant_id
     ), false) THEN
    INSERT INTO public.notifications (
      destinataire_id, type, titre, corps, lien, type_destinataire
    ) VALUES (
      v_candidature.soignant_id,
      'CONTRAT_A_SIGNER',
      '✍️ Signez votre mandat de facturation',
      'Votre mission « ' || v_mission.intitule ||
        ' » est confirmée en libéral. Signez le mandat avant son démarrage.',
      '/soignant/mandat-facturation',
      'SOIGNANT'
    );
  END IF;

  RETURN v_result;
END;
$function$;

-- ── 4. Acceptation urgente : contexte de transition ─────────────────────────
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

  -- Même habilitation que fn_traiter_candidature : permission candidatures sur l'établissement de la mission
  -- (administration comprise).
  IF public.fn_a_permission_etablissement('candidatures', v_cand.etablissement_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non autorisé');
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

    v_operation := gen_random_uuid();
    INSERT INTO private.candidature_transition_context
      (operation_id, backend_pid, transaction_id, candidature_id, mission_id, allowed_status)
    VALUES (v_operation, pg_backend_pid(), txid_current(), p_candidature_id, v_cand.mission_id, 'ACCEPTEE');
    UPDATE candidatures
    SET statut = 'ACCEPTEE', traite_le = NOW()
    WHERE id = p_candidature_id;
    DELETE FROM private.candidature_transition_context WHERE operation_id = v_operation;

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
    WHERE id IN (SELECT ctx.candidature_id
                   FROM private.candidature_transition_context ctx
                  WHERE ctx.operation_id = v_operation)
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
    v_operation := gen_random_uuid();
    INSERT INTO private.candidature_transition_context
      (operation_id, backend_pid, transaction_id, candidature_id, mission_id, allowed_status)
    VALUES (v_operation, pg_backend_pid(), txid_current(), p_candidature_id, v_cand.mission_id, 'REFUSEE');
    UPDATE candidatures
    SET statut = 'REFUSEE', traite_le = NOW(),
        motif_refus = COALESCE(p_motif_refus, 'Candidature refusée par l''établissement')
    WHERE id = p_candidature_id;
    DELETE FROM private.candidature_transition_context WHERE operation_id = v_operation;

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
         ('fn_etab_valider_acceptation_urgence(uuid,text,text)', pg_catalog.to_regprocedure('public.fn_etab_valider_acceptation_urgence(uuid,text,text)')::oid),
         ('fn_traiter_candidature(uuid,text,text)', pg_catalog.to_regprocedure('public.fn_traiter_candidature(uuid,text,text)')::oid))
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);

-- ── 5. Post-condition ────────────────────────────────────────────────────────
DO $candidatures_decisions_postcondition$
DECLARE
  r record;
  v_md5 text;
  v_definer boolean;
  v_proprietaire text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_protect_candidature_statut()', 'fn_protect_candidature_statut()', '64546018e75e1b6ae64c65454a5b1b11', false),
    ('public.fn_etab_valider_acceptation_urgence(uuid,text,text)', 'fn_etab_valider_acceptation_urgence(uuid,text,text)', '08869826ff23f910d2da1ef0b599e5a6', true),
    ('public.fn_traiter_candidature(uuid,text,text)', 'fn_traiter_candidature(uuid,text,text)', '967d62cc360f8a4288c8242b89f8fb1b', true)
  ) AS t(signature, inventaire, apres, authenticated) LOOP
    SELECT pg_catalog.md5(p.prosrc), p.prosecdef, pg_catalog.pg_get_userbyid(p.proowner)
      INTO v_md5, v_definer, v_proprietaire
      FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(r.signature);
    IF v_md5 IS DISTINCT FROM r.apres OR v_definer IS NOT TRUE OR v_proprietaire IS DISTINCT FROM 'postgres'
       OR pg_catalog.has_function_privilege('authenticated', r.signature, 'EXECUTE') IS DISTINCT FROM r.authenticated
       OR pg_catalog.has_function_privilege('anon', r.signature, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM private.security_definer_inventory i
                   WHERE i.signature = r.inventaire AND i.definition_md5 IS DISTINCT FROM r.apres) THEN
      RAISE EXCEPTION 'CANDIDATURES_DECISIONS_POSTCONDITION : % : corps, droits ou inventaire inattendus', r.signature;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.candidatures'::regclass AND t.tgname = 'trg_protect_candidature_statut'
                    AND t.tgfoid = 'public.fn_protect_candidature_statut()'::regprocedure AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'CANDIDATURES_DECISIONS_POSTCONDITION : déclencheur trg_protect_candidature_statut absent ou inactif';
  END IF;
  -- Fonctions exécutables par un compte connecté qui modifient les candidatures : contexte de transition posé, sauf
  -- celles qui portent sur les candidatures du soignant appelant (annulation, suppression de son compte).
  FOR r IN
    SELECT n.nspname || '.' || p.proname AS nom
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
       AND p.prosrc ~* '\mupdate\s+(public\.)?"?candidatures"?\M'
       AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND p.prosrc !~ 'candidature_transition_context'
       AND n.nspname || '.' || p.proname NOT IN ('public.fn_annuler_candidature_soignant', 'public.fn_supprimer_mon_compte')
  LOOP
    RAISE EXCEPTION 'CANDIDATURES_DECISIONS_POSTCONDITION : % modifie les candidatures sans contexte de transition', r.nom;
  END LOOP;
  -- Fonctions exécutables par un compte connecté qui posent le contexte de transition : chacune contrôle elle-même,
  -- avant de le poser, l'habilitation de l'appelant. Côté établissement : fn_a_permission_etablissement('candidatures',
  -- ...). Liste fermée des autres, avec leur contrôle :
  --   public.fn_repondre_proposition : le soignant répond à sa propre proposition (soignant_id = auth.uid()) ;
  --   private.fn_retirer_missions_revue_store : tâche système (schéma private, non exposé aux comptes).
  FOR r IN
    SELECT n.nspname || '.' || p.proname AS nom, p.prosrc AS corps,
           pg_catalog.regexp_instr(p.prosrc, 'insert\s+into\s+private\.candidature_transition_context', 1, 1, 0, 'i') AS contexte
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
       AND p.prosrc ~* 'insert\s+into\s+private\.candidature_transition_context'
       AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND n.nspname || '.' || p.proname <> 'private.fn_retirer_missions_revue_store'
  LOOP
    IF r.nom = 'public.fn_repondre_proposition' THEN
      IF NOT (pg_catalog.regexp_instr(r.corps, 'soignant_id\s+IS\s+DISTINCT\s+FROM\s+auth\.uid\(\)') BETWEEN 1 AND r.contexte) THEN
        RAISE EXCEPTION 'CANDIDATURES_DECISIONS_POSTCONDITION : % pose le contexte de transition sans contrôler le soignant appelant', r.nom;
      END IF;
    ELSIF NOT (pg_catalog.regexp_instr(r.corps, 'fn_a_permission_etablissement\(\s*''candidatures''') BETWEEN 1 AND r.contexte) THEN
      RAISE EXCEPTION 'CANDIDATURES_DECISIONS_POSTCONDITION : % pose le contexte de transition sans contrôler l''habilitation candidatures', r.nom;
    END IF;
  END LOOP;
END
$candidatures_decisions_postcondition$;
