-- Missions, contrats de travail et nouvelle proposition : écritures portées par le serveur
-- (catégorie B9 : droits de table, politique RLS, fonctions SECURITY DEFINER).
--
-- Règles :
-- 1. missions : un compte connecté ne modifie pas une mission par une requête directe. Statut, attribution,
--    planning, finances et indicateurs d'une mission ne changent que par les fonctions serveur qui en portent
--    les contrôles (création, publication, attribution, annulation, pointage, clôture, paiement), par
--    service_role ou par les tâches planifiées : la liste des transitions et des colonnes qu'un établissement
--    pose lui-même par requête directe est vide. Droit UPDATE retiré à authenticated ; lecture, création et
--    suppression inchangées ; la politique pol_mission_update reste en place, sans effet faute de droit.
--    Création d'une mission : fn_creer_mission_multi_jours_v4, ou fn_creer_mission_multi_jours_v3 pour les
--    versions mobiles qui l'appellent. Les deux s'exécutent avec les droits du serveur (SECURITY DEFINER), avec
--    les mêmes contrôles (compte actif, établissement courant, permission missions, blocage de publication) et
--    la même réponse ; la v3 garde sa signature et ses droits d'exécution.
-- 2. contrats_travail_missions : une ligne créée directement par un compte désigne une mission de cet
--    établissement et son soignant attribué ; les colonnes de résultat de la vérification (ia_resultat,
--    ia_coherent, ia_verifie_le) sont posées par le serveur seulement. Le dépôt passe par
--    fn_uploader_contrat_travail_mission (inchangée).
-- 3. candidatures : proposer une mission à un soignant (fn_proposer_mission_soignant) exige la même habilitation
--    que fn_traiter_candidature : fn_a_permission_etablissement('candidatures', établissement de la mission),
--    administration comprise ; sinon réponse « Non autorisé », avant toute écriture. Une proposition refusée ou
--    expirée peut être proposée à nouveau par cette fonction. Elle pose le contexte de transition canonique
--    (private.candidature_transition_context, statut PROPOSEE) pour cette ligne et cette transaction ;
--    fn_protect_candidature_statut admet REFUSEE/EXPIREE → PROPOSEE dans ce contexte seulement. La date de la
--    proposition est celle du serveur (cree_le = now()).
-- 4. fn_ecrire_audit (SECURITY INVOKER) est appelée par les fonctions serveur seulement : droit d'exécution retiré à
--    authenticated (aucun client ni aucune fonction SECURITY INVOKER ne l'appelle, vérifié au préflight).
-- 5. rate_limits : la tâche planifiée nettoyage-rate-limits (pg_cron, '15 * * * *') supprime les tentatives plus
--    anciennes que la conservation. Conservation = plus longue fenêtre demandée à fn_verifier_rate_limit + 1 h,
--    soit 25 h (fenêtre la plus longue : 86 400 s). Garde statique : une fenêtre plus longue que 24 h, dans une
--    fonction Edge ou une fonction SQL, fait échouer tests/node/missions-contrats-ecritures-serveur.node.mjs.
--    Les limites demandées sur 24 h s'appliquent sur toute leur durée.
-- 6. Fonctions de déclencheur : une fonction de déclencheur SECURITY INVOKER s'exécute avec les droits de l'auteur
--    de l'écriture, sans contrôle du droit EXECUTE. Aucune ne modifie ni ne verrouille une mission (vérifié au
--    préflight).
--
-- Définitions relues en production le 17/12/2026 (catalogue, lecture seule) : les deux corps de fonction et
-- la politique partent de là, le préflight vérifie qu'ils n'ont pas changé.
-- Retour arrière : db/missions-contrats-ecritures-serveur/avant/. Preuves :
-- tests/node/missions-contrats-ecritures-serveur.node.mjs, tests/postgres/missions-contrats-ecritures-serveur.pg17.mjs.

-- ── 1. Préflight : état relu, ou état de cette migration (rejeu) ─────────────
DO $missions_contrats_preflight$
DECLARE
  r record;
  v_droits text;
  v_md5 text;
  v_v3_definer boolean;
  v_check text;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL
     OR pg_catalog.to_regclass('private.candidature_transition_context') IS NULL THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : inventaire ou contexte de transition absent';
  END IF;
  IF pg_catalog.to_regprocedure('public.fn_a_permission_etablissement(text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : fn_a_permission_etablissement absente';
  END IF;

  -- missions : droits de authenticated avant (UPDATE compris) ou après cette migration.
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.missions'::regclass) THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : RLS inactive sur missions';
  END IF;
  SELECT string_agg(d, '+' ORDER BY o) INTO v_droits
    FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS t(d, o)
   WHERE pg_catalog.has_table_privilege('authenticated', 'public.missions', d);
  IF v_droits IS NULL OR NOT (v_droits = ANY (ARRAY['SELECT+INSERT+UPDATE+DELETE', 'SELECT+INSERT+DELETE'])) THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : droits inattendus de authenticated sur missions (%)', v_droits;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
              WHERE a.attrelid IN ('public.missions'::regclass, 'public.contrats_travail_missions'::regclass)
                AND a.attnum > 0 AND a.attacl IS NOT NULL) THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : droits par colonne sur missions ou contrats_travail_missions';
  END IF;
  IF pg_catalog.has_any_column_privilege('anon', 'public.missions', 'UPDATE')
     OR pg_catalog.has_any_column_privilege('anon', 'public.contrats_travail_missions', 'INSERT') THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : anon peut écrire dans missions ou contrats_travail_missions';
  END IF;

  -- Toute fonction qui modifie une mission écrit sans dépendre du droit retiré (SECURITY DEFINER d'un
  -- propriétaire BYPASSRLS) ou n'est exécutable par aucun compte. fn_creer_mission_multi_jours_v3, exécutable
  -- par les comptes, est vérifiée à part et passe SECURITY DEFINER dans cette migration.
  FOR r IN
    SELECT n.nspname || '.' || p.proname AS nom, p.oid, p.prosecdef, a.rolbypassrls, a.rolsuper
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_catalog.pg_roles a ON a.oid = p.proowner
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
       AND p.prosrc ~* 'update\s+(only\s+)?(public\.)?"?missions"?\M'
       AND NOT (p.prosecdef AND (a.rolbypassrls OR a.rolsuper))
  LOOP
    IF r.nom = 'public.fn_creer_mission_multi_jours_v3' THEN
      CONTINUE;
    END IF;
    IF pg_catalog.has_function_privilege('authenticated', r.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : % modifie une mission sans SECURITY DEFINER et reste exécutable par un compte', r.nom;
    END IF;
  END LOOP;

  -- Un verrou de ligne (FOR UPDATE / FOR SHARE) demande le droit UPDATE : aucune fonction SECURITY INVOKER
  -- exécutable par un compte ne doit en poser sur missions.
  FOR r IN
    SELECT n.nspname || '.' || p.proname AS nom
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
       AND NOT p.prosecdef
       AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND p.prosrc ~* '\mmissions\M'
       AND p.prosrc ~* 'for\s+(no\s+key\s+)?(update|share)'
  LOOP
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : % verrouille une mission sans SECURITY DEFINER', r.nom;
  END LOOP;

  -- Fonctions de déclencheur : exécutées avec les droits de l'auteur de l'écriture (SECURITY INVOKER), sans
  -- contrôle du droit EXECUTE. Aucune ne modifie, ne verrouille ni n'insère avec mise à jour une mission, et
  -- aucune n'exécute de requête dynamique qui nomme missions.
  FOR r IN
    SELECT DISTINCT n.nspname || '.' || p.proname AS nom
      FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE NOT t.tgisinternal AND NOT p.prosecdef
       AND (p.prosrc ~* 'update\s+(only\s+)?(public\.)?"?missions"?\M'
            OR (p.prosrc ~* '\mmissions\M' AND p.prosrc ~* 'for\s+(no\s+key\s+)?(update|share)|on\s+conflict[\s\S]*do\s+update|\mexecute\s')
            OR (p.prosrc ~* 'insert\s+into\s+(public\.)?"?missions"?\M' AND p.prosrc ~* 'on\s+conflict'))
  LOOP
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : la fonction de déclencheur % écrit ou verrouille une mission sans SECURITY DEFINER', r.nom;
  END LOOP;

  -- fn_creer_mission_multi_jours_v3 : corps relu (SECURITY INVOKER) ou corps de cette migration (SECURITY DEFINER,
  -- inventoriée) ; propriétaire postgres, search_path vide, exécutable par authenticated et service_role, pas par
  -- anon. fn_creer_mission_multi_jours_v4 (SECURITY DEFINER) l'appelle, corps inchangé.
  SELECT pg_catalog.md5(p.prosrc), p.prosecdef INTO v_md5, v_v3_definer FROM pg_catalog.pg_proc p
   WHERE p.oid = pg_catalog.to_regprocedure('public.fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)')
     AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig = ARRAY['search_path=""'];
  IF v_md5 IS NULL OR NOT ((v_md5 = 'e3fff2cbe1c8f8041d99a87f86da9774' AND NOT v_v3_definer) OR (v_md5 = '94b841958fd029f4b3f0092f1e03c312' AND v_v3_definer))
     OR NOT pg_catalog.has_function_privilege('authenticated', 'public.fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)', 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', 'public.fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : fn_creer_mission_multi_jours_v3 absente, différente du corps relu ou droits inattendus (%)', v_md5;
  END IF;
  IF EXISTS (SELECT 1 FROM private.security_definer_inventory i
              WHERE i.signature = 'fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)'
                AND (i.categorie <> 'RPC_UTILISATEUR_AUTH_INTERNE' OR i.definition_md5 <> '94b841958fd029f4b3f0092f1e03c312')) THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : inventaire inattendu pour fn_creer_mission_multi_jours_v3';
  END IF;
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p
       WHERE p.oid = pg_catalog.to_regprocedure('public.fn_creer_mission_multi_jours_v4(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text,boolean)') AND p.prosecdef
         AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres') IS DISTINCT FROM 'fef6946f9aa34fbe14c9ffd81b20c66a' THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : fn_creer_mission_multi_jours_v4 absente ou différente du corps relu';
  END IF;

  -- contrats_travail_missions : lecture et création seulement pour authenticated ; politique relue ou celle-ci
  -- (expression lue sans le préfixe de schéma, qui dépend du search_path de la session).
  SELECT string_agg(d, '+' ORDER BY o) INTO v_droits
    FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS t(d, o)
   WHERE pg_catalog.has_table_privilege('authenticated', 'public.contrats_travail_missions', d);
  IF v_droits IS DISTINCT FROM 'SELECT+INSERT' THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : droits inattendus de authenticated sur contrats_travail_missions (%)', v_droits;
  END IF;
  SELECT pg_catalog.md5(pg_catalog.replace(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), 'public.', '')) INTO v_md5
    FROM pg_catalog.pg_policy p
   WHERE p.polrelid = 'public.contrats_travail_missions'::regclass AND p.polname = 'ctm_insert'
     AND p.polcmd = 'a' AND p.polroles = ARRAY['authenticated'::regrole]::oid[] AND p.polpermissive;
  IF v_md5 IS NULL OR NOT (v_md5 = ANY (ARRAY['763ca1bd199ce00b34ee89346aafbc39', '04a93effc63f2acb2466bdf896228e81'])) THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : politique ctm_insert absente ou différente de celle relue (%)', v_md5;
  END IF;

  -- Fonctions redéfinies : corps relu, ou corps de cette migration ; ligne d'inventaire (présente en production)
  -- de même catégorie et alignée sur l'un des deux.
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_proposer_mission_soignant(uuid,uuid,text)', 'fn_proposer_mission_soignant(uuid,uuid,text)',
     '635d795122b1d1797248255613b4237a', 'cf006379de50dbdf0e6cb0c961106154', 'MIXTE_TENANT_ADMIN', true),
    ('public.fn_protect_candidature_statut()', 'fn_protect_candidature_statut()',
     '891fa1fdd9a8100f401c6dc09d33bd79', '461ff5413523858f081c745247c1e455', 'SERVICE_ONLY_REVOQUE', false)
  ) AS t(signature, inventaire, avant, apres, categorie, authenticated) LOOP
    SELECT pg_catalog.md5(p.prosrc) INTO v_md5 FROM pg_catalog.pg_proc p
     WHERE p.oid = pg_catalog.to_regprocedure(r.signature) AND p.prosecdef
       AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres';
    IF v_md5 IS NULL OR NOT (v_md5 = ANY (ARRAY[r.avant, r.apres])) THEN
      RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : % absente ou différente du corps relu (%)', r.signature, v_md5;
    END IF;
    IF pg_catalog.has_function_privilege('authenticated', r.signature, 'EXECUTE') IS DISTINCT FROM r.authenticated
       OR pg_catalog.has_function_privilege('anon', r.signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : droits d''exécution inattendus sur %', r.signature;
    END IF;
    IF EXISTS (SELECT 1 FROM private.security_definer_inventory i
                WHERE i.signature = r.inventaire
                  AND (i.categorie <> r.categorie OR NOT (i.definition_md5 = ANY (ARRAY[r.avant, r.apres])))) THEN
      RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : inventaire inattendu pour %', r.signature;
    END IF;
  END LOOP;

  -- fn_ecrire_audit (SECURITY INVOKER) : appelée seulement par des fonctions SECURITY DEFINER d'un propriétaire BYPASSRLS ;
  -- aucun client ne l'appelle. Droit d'exécution de authenticated : présent (premier passage) ou retiré (rejeu).
  IF pg_catalog.to_regprocedure('public.fn_ecrire_audit(uuid,text,text,text,uuid,text,jsonb,inet,text)') IS NULL
     OR (SELECT p.prosecdef FROM pg_catalog.pg_proc p
          WHERE p.oid = pg_catalog.to_regprocedure('public.fn_ecrire_audit(uuid,text,text,text,uuid,text,jsonb,inet,text)'))
     OR pg_catalog.has_function_privilege('anon', 'public.fn_ecrire_audit(uuid,text,text,text,uuid,text,jsonb,inet,text)', 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', 'public.fn_ecrire_audit(uuid,text,text,text,uuid,text,jsonb,inet,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : fn_ecrire_audit absente ou droits inattendus';
  END IF;
  FOR r IN
    SELECT n.nspname || '.' || p.proname AS nom
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_catalog.pg_roles a ON a.oid = p.proowner
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
       AND p.prosrc ~* '\mfn_ecrire_audit\s*\('
       AND p.proname <> 'fn_ecrire_audit'
       AND NOT (p.prosecdef AND (a.rolbypassrls OR a.rolsuper))
  LOOP
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : % appelle fn_ecrire_audit sans SECURITY DEFINER', r.nom;
  END LOOP;

  SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO v_check FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'private.candidature_transition_context'::regclass
     AND c.conname = 'candidature_transition_context_status_check';
  IF v_check IS NULL OR NOT (v_check = ANY (ARRAY[
       'CHECK ((allowed_status = ANY (ARRAY[''ACCEPTEE''::text, ''REFUSEE''::text, ''EXPIREE''::text])))',
       'CHECK ((allowed_status = ANY (ARRAY[''ACCEPTEE''::text, ''REFUSEE''::text, ''EXPIREE''::text, ''PROPOSEE''::text])))'])) THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_PREFLIGHT : contrainte du contexte de transition inattendue (%)', v_check;
  END IF;
END
$missions_contrats_preflight$;

-- ── 2. missions : modification réservée aux fonctions serveur ───────────────
REVOKE UPDATE ON TABLE public.missions FROM authenticated;

-- ── 3. fn_ecrire_audit : appelée par les fonctions serveur seulement ─────────
REVOKE EXECUTE ON FUNCTION public.fn_ecrire_audit(uuid, text, text, text, uuid, text, jsonb, inet, text) FROM authenticated;

-- ── 4. contrats_travail_missions : création bornée à la mission, résultat posé par le serveur ──
ALTER POLICY ctm_insert ON public.contrats_travail_missions
  WITH CHECK (
    ia_resultat IS NULL AND ia_coherent IS NULL AND ia_verifie_le IS NULL
    AND EXISTS (
      SELECT 1 FROM public.missions m
       WHERE m.id = contrats_travail_missions.mission_id
         AND m.etablissement_id = contrats_travail_missions.etablissement_id
         AND m.soignant_assigne_id = contrats_travail_missions.soignant_id
    )
    AND (
      (SELECT public.est_admin() AS est_admin)
      OR (
        etablissement_id = (SELECT public.mon_etablissement_id() AS mon_etablissement_id)
        AND (SELECT public.fn_a_permission_etablissement('contrats'::text, contrats_travail_missions.etablissement_id)
               AS fn_a_permission_etablissement)
      )
    )
  );

-- ── 5. Nouvelle proposition après un refus ou une expiration ────────────────
ALTER TABLE private.candidature_transition_context
  DROP CONSTRAINT candidature_transition_context_status_check;
ALTER TABLE private.candidature_transition_context
  ADD CONSTRAINT candidature_transition_context_status_check
  CHECK (allowed_status IN ('ACCEPTEE', 'REFUSEE', 'EXPIREE', 'PROPOSEE'));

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
         OR (OLD.statut = 'PROPOSEE' AND NEW.statut IN ('ACCEPTEE', 'REFUSEE', 'EXPIREE'))
       ) THEN
      RAISE EXCEPTION 'Transition de statut candidature non autorisée: % → %', OLD.statut, NEW.statut;
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Accès refusé à cette candidature';
END;
$function$;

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

  UPDATE public.candidatures
     SET statut = 'EXPIREE', traite_le = now()
   WHERE mission_id = p_mission_id
     AND soignant_id = p_soignant_id
     AND statut = 'PROPOSEE'
     AND cree_le < now() - interval '2 hours';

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

-- Inventaire SECURITY DEFINER : empreinte alignée sur les corps redéfinis (catégories inchangées).
UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE (i.signature, p.oid) IN (
         ('fn_proposer_mission_soignant(uuid,uuid,text)', pg_catalog.to_regprocedure('public.fn_proposer_mission_soignant(uuid,uuid,text)')::oid),
         ('fn_protect_candidature_statut()', pg_catalog.to_regprocedure('public.fn_protect_candidature_statut()')::oid))
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);

-- ── 6. Création de mission par fn_creer_mission_multi_jours_v3 : droits du serveur ─────────
-- Corps relu en production, précédé du contrôle de compte actif de la v4 ; signature, droits d'exécution et
-- réponse inchangés. Contrôles de la création (fn_creer_mission_multi_jours) : établissement courant, blocage de
-- publication ; déclencheurs de missions : permission missions de l'établissement, règles de publication.
CREATE OR REPLACE FUNCTION public.fn_creer_mission_multi_jours_v3(p_intitule text, p_description text, p_profession_requise type_profession, p_service text, p_taux_horaire_base numeric, p_est_urgente boolean, p_niveau_urgence integer, p_mode_attribution text, p_specialite_medicale_requise text, p_accepte_non_specialises boolean, p_creneaux jsonb, p_type_contrat_recherche text, p_mode_remuneration text, p_retrocession_pct numeric, p_nature_tva_prestation text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_resultat jsonb;
  v_mission_id uuid;
  v_nature_effective text;
  v_statut_tva_effectif text;
BEGIN
  IF auth.uid() IS NULL OR public.fn_compte_auth_actif() IS NOT TRUE THEN
    RAISE EXCEPTION 'Non authentifié' USING ERRCODE='28000';
  END IF;
  IF p_type_contrat_recherche IN ('LIBERAL', 'TOUS')
     AND (
       p_nature_tva_prestation IS NULL
       OR p_nature_tva_prestation NOT IN (
       'SOIN_THERAPEUTIQUE_EXONERE',
       'PRESTATION_TAXABLE'
       )
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false,
      'error', 'Indiquez la nature TVA prévue de la prestation libérale.'
    );
  END IF;

  v_resultat := public.fn_creer_mission_multi_jours_v2(
    p_intitule,
    p_description,
    p_profession_requise,
    p_service,
    p_taux_horaire_base,
    p_est_urgente,
    p_niveau_urgence,
    p_mode_attribution,
    p_specialite_medicale_requise,
    p_accepte_non_specialises,
    p_creneaux,
    p_type_contrat_recherche,
    p_mode_remuneration,
    p_retrocession_pct
  );
  IF COALESCE((v_resultat->>'success')::boolean, false) IS NOT TRUE THEN
    RETURN v_resultat;
  END IF;

  v_mission_id := (v_resultat->>'mission_id')::uuid;
  PERFORM pg_catalog.set_config('jolene.tva_mission_managed', 'true', true);
  UPDATE public.missions
  SET
    nature_tva_prestation = CASE
      WHEN type_contrat_recherche::text = 'SALARIE' THEN NULL
      ELSE p_nature_tva_prestation
    END,
    nature_tva_declaree_par = CASE
      WHEN type_contrat_recherche::text = 'SALARIE' THEN NULL
      ELSE (SELECT auth.uid())
    END,
    nature_tva_declaree_le = CASE
      WHEN type_contrat_recherche::text = 'SALARIE' THEN NULL
      ELSE pg_catalog.now()
    END,
    statut_validation_tva = CASE
      WHEN type_contrat_recherche::text = 'SALARIE' THEN 'NON_REQUISE'
      ELSE 'A_CONFIRMER'
    END
  WHERE id = v_mission_id
  RETURNING nature_tva_prestation, statut_validation_tva
  INTO v_nature_effective, v_statut_tva_effectif;

  RETURN v_resultat || pg_catalog.jsonb_build_object(
    'nature_tva_prestation', v_nature_effective,
    'statut_validation_tva', v_statut_tva_effectif
  );
END;
$function$;

INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT 'fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)', 'RPC_UTILISATEUR_AUTH_INTERNE', pg_catalog.md5(p.prosrc),
       'RPC authenticated des versions mobiles : compte actif, puis création contrôlant le tenant (établissement courant, permission missions, blocage de publication), même réponse que la v4 sans choix des internes. Source : 20261220090000_missions_contrats_ecritures_serveur.sql',
       pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE p.oid = pg_catalog.to_regprocedure('public.fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)')
ON CONFLICT (signature) DO UPDATE
SET categorie = EXCLUDED.categorie,
    definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification,
    recense_le = EXCLUDED.recense_le;

-- ── 7. Post-condition ────────────────────────────────────────────────────────
DO $missions_contrats_postcondition$
DECLARE
  v_md5 text;
BEGIN
  IF pg_catalog.has_any_column_privilege('authenticated', 'public.missions', 'UPDATE')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.missions', 'SELECT')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.missions', 'INSERT')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.missions', 'DELETE')
     OR NOT pg_catalog.has_table_privilege('service_role', 'public.missions', 'UPDATE') THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_POSTCONDITION : droits inattendus sur missions';
  END IF;
  IF pg_catalog.has_function_privilege('authenticated', 'public.fn_ecrire_audit(uuid,text,text,text,uuid,text,jsonb,inet,text)', 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', 'public.fn_ecrire_audit(uuid,text,text,text,uuid,text,jsonb,inet,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_POSTCONDITION : droits inattendus sur fn_ecrire_audit';
  END IF;
  SELECT pg_catalog.md5(pg_catalog.replace(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), 'public.', '')) INTO v_md5
    FROM pg_catalog.pg_policy p
   WHERE p.polrelid = 'public.contrats_travail_missions'::regclass AND p.polname = 'ctm_insert';
  IF v_md5 IS DISTINCT FROM '04a93effc63f2acb2466bdf896228e81' THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_POSTCONDITION : politique ctm_insert inattendue (%)', v_md5;
  END IF;
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p
       WHERE p.oid = pg_catalog.to_regprocedure('public.fn_proposer_mission_soignant(uuid,uuid,text)')) IS DISTINCT FROM 'cf006379de50dbdf0e6cb0c961106154'
     OR (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p
          WHERE p.oid = pg_catalog.to_regprocedure('public.fn_protect_candidature_statut()')) IS DISTINCT FROM '461ff5413523858f081c745247c1e455'
     OR NOT pg_catalog.has_function_privilege('authenticated', 'public.fn_proposer_mission_soignant(uuid,uuid,text)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.fn_protect_candidature_statut()', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM private.security_definer_inventory i
                 WHERE (i.signature = 'fn_proposer_mission_soignant(uuid,uuid,text)' AND i.definition_md5 <> 'cf006379de50dbdf0e6cb0c961106154')
                    OR (i.signature = 'fn_protect_candidature_statut()' AND i.definition_md5 <> '461ff5413523858f081c745247c1e455')) THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_POSTCONDITION : fonctions redéfinies, droits ou inventaire inattendus';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.candidatures'::regclass AND t.tgname = 'trg_protect_candidature_statut'
                    AND t.tgfoid = 'public.fn_protect_candidature_statut()'::regprocedure AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_POSTCONDITION : déclencheur trg_protect_candidature_statut absent ou inactif';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                  WHERE p.oid = pg_catalog.to_regprocedure('public.fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)')
                    AND pg_catalog.md5(p.prosrc) = '94b841958fd029f4b3f0092f1e03c312' AND p.prosecdef
                    AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres')
     OR NOT pg_catalog.has_function_privilege('authenticated', 'public.fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)', 'EXECUTE')
     OR NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i
                     WHERE i.signature = 'fn_creer_mission_multi_jours_v3(text,text,type_profession,text,numeric,boolean,integer,text,text,boolean,jsonb,text,text,numeric,text)' AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE'
                       AND i.definition_md5 = '94b841958fd029f4b3f0092f1e03c312') THEN
    RAISE EXCEPTION 'MISSIONS_CONTRATS_POSTCONDITION : fn_creer_mission_multi_jours_v3 inattendue (corps, droits ou inventaire)';
  END IF;
END
$missions_contrats_postcondition$;

-- ── Tâche planifiée de nettoyage de rate_limits (garde pg_cron pour les branches) ──
-- Conservation = plus longue fenêtre de fn_verifier_rate_limit (86 400 s) + 1 h = 25 h. Même nom et même
-- horaire ; l'état actif d'une tâche déjà présente est conservé, sinon il suit la posture de l'environnement
-- (actif quand d'autres tâches le sont).
DO $nettoyage_rate_limits_cron$
DECLARE
  v_job record;
  v_jobid bigint;
  v_actif boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_cron') THEN
    RETURN;
  END IF;
  SELECT pg_catalog.bool_or(j.active) INTO v_actif FROM cron.job j WHERE j.jobname = 'nettoyage-rate-limits';
  IF v_actif IS NULL THEN
    v_actif := EXISTS (SELECT 1 FROM cron.job j WHERE j.active AND j.jobname <> 'nettoyage-rate-limits');
  END IF;
  FOR v_job IN SELECT j.jobid FROM cron.job j WHERE j.jobname = 'nettoyage-rate-limits' LOOP
    PERFORM cron.unschedule(v_job.jobid);
  END LOOP;
  v_jobid := cron.schedule('nettoyage-rate-limits', '15 * * * *',
    $job$DELETE FROM public.rate_limits WHERE premiere_tentative < now() - interval '25 hours'$job$);
  PERFORM cron.alter_job(job_id := v_jobid, active := v_actif);
  IF (SELECT pg_catalog.count(*) FROM cron.job j WHERE j.jobname = 'nettoyage-rate-limits') <> 1
     OR NOT EXISTS (SELECT 1 FROM cron.job j
                     WHERE j.jobname = 'nettoyage-rate-limits' AND j.schedule = '15 * * * *'
                       AND j.command = $job$DELETE FROM public.rate_limits WHERE premiere_tentative < now() - interval '25 hours'$job$
                       AND j.active = v_actif) THEN
    RAISE EXCEPTION 'NETTOYAGE_RATE_LIMITS_POSTCONDITION : tâche planifiée absente ou inattendue';
  END IF;
END
$nettoyage_rate_limits_cron$;
