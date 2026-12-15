-- Contrôles d'accès de deux RPC appelées par les clients (catégorie B9 : SECURITY DEFINER).
--
-- 1. fn_soignant_score_breakdown(uuid) : le détail du score d'un soignant n'est rendu qu'au
--    soignant lui-même, à l'administration, et à l'établissement qui peut lire une de ses
--    candidatures (même prédicat que la politique pol_cand_select de candidatures : mission de
--    l'établissement de l'appelant et permission lecture_candidatures). Tout autre appelant
--    reçoit la réponse « aucun détail » ({success:false, composantes:[]}), celle d'un soignant
--    sans détail calculé, que PopoverScoreSoignant affiche déjà (score seul).
-- 2. fn_exclure_utilisateur(uuid,text,text) : p_type est le type de l'AUTEUR de l'exclusion ;
--    il doit être le rôle réel de l'appelant — 'SOIGNANT' : profil soignant non supprimé ;
--    'ETABLISSEMENT' : membre d'un établissement (mon_etablissement_id()). Sinon
--    {success:false, error:'Type invalide'} : même refus et même texte que pour un type inconnu,
--    donc aucun nouveau cas à traiter côté web, iOS et Android.
--
-- 3. Table exclusions : le droit INSERT direct est retiré à authenticated. Sans cela, la règle du
--    point 2 se contournerait par une écriture directe dans la table (la politique
--    pol_exclusion_insert ne contrôle que exclu_par = auth.uid()), sans trace d'audit. Aucun client
--    n'écrit directement dans cette table : web, iOS et Android la lisent et passent par
--    fn_exclure_utilisateur et fn_retirer_exclusion, qui s'exécutent avec les droits de leur
--    propriétaire. SELECT et DELETE restent à authenticated ; la politique d'insertion reste en
--    place, sans effet faute de droit (aucune suppression d'objet dans ce lot).
--
-- Définitions LIVE relues le 15/12/2026 par pg_get_functiondef. Inchangés pour les deux fonctions :
-- signature, type de retour, volatilité, search_path, propriétaire, droits d'exécution, textes de refus.
-- Chaque corps garde son nombre de lignes : le relevé du schéma ne décale aucune citation.
-- Preuves : tests/node/controles-acces-score-exclusion.node.mjs,
-- tests/postgres/controles-acces-score-exclusion.pg17.mjs.

-- ── 1. Préflight : corps LIVE relu, ou corps de cette migration (rejeu) ──────
DO $acces_preflight$
DECLARE
  r record;
  p record;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL THEN
    RAISE EXCEPTION 'ACCES_PREFLIGHT : inventaire SECURITY DEFINER absent';
  END IF;
  IF pg_catalog.to_regprocedure('public.est_admin()') IS NULL
     OR pg_catalog.to_regprocedure('public.mon_etablissement_id()') IS NULL
     OR pg_catalog.to_regprocedure('public.fn_a_permission_etablissement(text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'ACCES_PREFLIGHT : fonction de rôle absente (est_admin, mon_etablissement_id ou fn_a_permission_etablissement)';
  END IF;
  -- Table exclusions : lecture et retrait directs attendus, écriture directe présente (ou déjà retirée : rejeu).
  IF pg_catalog.to_regclass('public.exclusions') IS NULL THEN
    RAISE EXCEPTION 'ACCES_PREFLIGHT : table exclusions absente';
  END IF;
  IF NOT pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'SELECT')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'DELETE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'UPDATE')
     OR pg_catalog.has_table_privilege('anon', 'public.exclusions', 'INSERT')
     OR NOT pg_catalog.has_table_privilege('service_role', 'public.exclusions', 'INSERT') THEN
    RAISE EXCEPTION 'ACCES_PREFLIGHT : droits inattendus sur la table exclusions';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('fn_exclure_utilisateur(uuid,text,text)', '7db3f93f74ad3c182cf1473350b43557', '55fc2afa50e9fd86977552a94a374d6a', 'v'),
    ('fn_soignant_score_breakdown(uuid)', '35d5495ca0137a6ebbd29cb3b5ebb496', 'e84da7ed98879cdd1c390f8f04e2536c', 's')
  ) AS v(signature, md5_avant, md5_apres, volatilite) LOOP
    SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.' || r.signature);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ACCES_PREFLIGHT : % absente', r.signature;
    END IF;
    IF pg_catalog.md5(p.prosrc) NOT IN (r.md5_avant, r.md5_apres) THEN
      RAISE EXCEPTION 'ACCES_PREFLIGHT : % différente de la définition LIVE relue (md5 %)', r.signature, pg_catalog.md5(p.prosrc);
    END IF;
    IF NOT p.prosecdef OR p.provolatile::text <> r.volatilite
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
       OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
       OR pg_catalog.format_type(p.prorettype, NULL) <> 'jsonb' THEN
      RAISE EXCEPTION 'ACCES_PREFLIGHT : % : attributs inattendus', r.signature;
    END IF;
    IF pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'ACCES_PREFLIGHT : % : droits inattendus', r.signature;
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM private.security_definer_inventory i
          WHERE i.signature = r.signature AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE'
            AND i.definition_md5 IN (r.md5_avant, r.md5_apres)) THEN
      RAISE EXCEPTION 'ACCES_PREFLIGHT : % : inventaire SECURITY DEFINER inattendu', r.signature;
    END IF;
  END LOOP;
END;
$acces_preflight$;

-- ── 2. Fonctions : définition LIVE, contrôle de l'appelant ajouté ────────────
CREATE OR REPLACE FUNCTION public.fn_soignant_score_breakdown(p_soignant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $acces_score$
DECLARE
  v_b public.scoring_breakdown;
BEGIN
  -- Lecture : le soignant lui-même, l'administration, ou l'établissement qui peut lire une de ses candidatures (prédicat de pol_cand_select).
  SELECT b.* INTO v_b FROM public.scoring_breakdown b
   WHERE b.soignant_id = p_soignant_id AND (p_soignant_id = auth.uid() OR public.est_admin() OR EXISTS (SELECT 1 FROM public.candidatures c JOIN public.missions m ON m.id = c.mission_id WHERE c.soignant_id = p_soignant_id AND m.etablissement_id = public.mon_etablissement_id() AND public.fn_a_permission_etablissement('lecture_candidatures', m.etablissement_id)))
   ORDER BY b.cree_le DESC LIMIT 1;
  IF v_b.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'composantes', '[]'::jsonb);
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'score_total', v_b.score_total,
    'niveau', v_b.niveau,
    'composantes', jsonb_build_array(
      jsonb_build_object('cle','notation_etab','label','Notations reçues','poids',35,'valeur', v_b.notation_etab_soignant_pct),
      jsonb_build_object('cle','presentisme','label','Présentéisme','poids',20,'valeur', v_b.presentisme_pct),
      jsonb_build_object('cle','ponctualite','label','Ponctualité','poids',15,'valeur', v_b.ponctualite_pct),
      jsonb_build_object('cle','reactivite','label','Réactivité','poids',10,'valeur', v_b.reactivite_pct),
      jsonb_build_object('cle','anciennete','label','Ancienneté / volume','poids',10,'valeur', v_b.anciennete_volume_pct),
      jsonb_build_object('cle','notation_soignant_etab','label','Notes données aux établissements','poids',10,'valeur', v_b.notation_soignant_etab_pct)
    )
  );
END;
$acces_score$;

CREATE OR REPLACE FUNCTION public.fn_exclure_utilisateur(p_exclu_id uuid, p_type text, p_motif text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $acces_exclusion$
DECLARE
  v_caller_id uuid := auth.uid();
  v_type_acteur text;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non authentifié');
  END IF;
  -- p_type est le type de l'AUTEUR : il doit être le rôle réel de l'appelant (profil soignant non supprimé, ou membre d'un établissement).
  IF NOT COALESCE(CASE p_type WHEN 'SOIGNANT' THEN EXISTS (SELECT 1 FROM public.soignants s WHERE s.id = v_caller_id AND s.supprime_le IS NULL) WHEN 'ETABLISSEMENT' THEN public.mon_etablissement_id() IS NOT NULL END, false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Type invalide');
  END IF;

  -- Prevent self-exclusion
  IF v_caller_id = p_exclu_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Impossible de s''exclure soi-même');
  END IF;

  -- Check duplicate
  IF EXISTS (SELECT 1 FROM exclusions WHERE exclu_par = v_caller_id AND exclu_id = p_exclu_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Exclusion déjà existante');
  END IF;

  INSERT INTO exclusions (exclu_id, exclu_par, type_exclu_par, motif)
  VALUES (p_exclu_id, v_caller_id, p_type, p_motif);

  -- Determine actor type
  IF p_type = 'ETABLISSEMENT' THEN
    v_type_acteur := 'ADMIN_ETABLISSEMENT';
  ELSE
    v_type_acteur := 'SOIGNANT';
  END IF;

  -- Audit
  PERFORM fn_ecrire_audit_safe(
    v_caller_id, v_type_acteur, 'EXCLUSION_CREEE',
    'exclusion', p_exclu_id, NULL,
    jsonb_build_object('type_exclu_par', p_type, 'motif', COALESCE(p_motif, '')),
    NULL, 'rpc'
  );

  RETURN jsonb_build_object('success', true);
END;
$acces_exclusion$;

-- ── 3. Inventaire SECURITY DEFINER : empreinte des deux fonctions ────────────
-- Catégorie et justification inchangées.
UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE i.signature IN ('fn_exclure_utilisateur(uuid,text,text)', 'fn_soignant_score_breakdown(uuid)')
   AND p.oid = pg_catalog.to_regprocedure('public.' || i.signature)
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);

-- ── 4. Table exclusions : plus d'écriture directe par un compte connecté ─────
-- Les deux RPC écrivent avec les droits de leur propriétaire : elles ne dépendent pas de ce droit.
REVOKE INSERT ON TABLE public.exclusions FROM authenticated;

-- ── 5. Post-condition : corps de cette migration, attributs inchangés, table fermée en écriture directe ─
DO $acces_postcondition$
DECLARE
  r record;
  p record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('fn_exclure_utilisateur(uuid,text,text)', '7db3f93f74ad3c182cf1473350b43557', '55fc2afa50e9fd86977552a94a374d6a', 'v'),
    ('fn_soignant_score_breakdown(uuid)', '35d5495ca0137a6ebbd29cb3b5ebb496', 'e84da7ed98879cdd1c390f8f04e2536c', 's')
  ) AS v(signature, md5_avant, md5_apres, volatilite) LOOP
    SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.' || r.signature);
    IF NOT FOUND OR pg_catalog.md5(p.prosrc) <> r.md5_apres THEN
      RAISE EXCEPTION 'ACCES_POSTCONDITION : % : corps inattendu', r.signature;
    END IF;
    IF NOT p.prosecdef OR p.provolatile::text <> r.volatilite
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
       OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
       OR pg_catalog.format_type(p.prorettype, NULL) <> 'jsonb'
       OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'ACCES_POSTCONDITION : % : SECURITY DEFINER, volatilité, search_path, propriétaire, type de retour ou droits inattendus', r.signature;
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM private.security_definer_inventory i
          WHERE i.signature = r.signature AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE'
            AND i.definition_md5 = pg_catalog.md5(p.prosrc)) THEN
      RAISE EXCEPTION 'ACCES_POSTCONDITION : % : inventaire SECURITY DEFINER non à jour', r.signature;
    END IF;
  END LOOP;
  IF pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'INSERT')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'SELECT')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'DELETE')
     OR NOT pg_catalog.has_table_privilege('service_role', 'public.exclusions', 'INSERT') THEN
    RAISE EXCEPTION 'ACCES_POSTCONDITION : droits inattendus sur la table exclusions';
  END IF;
END;
$acces_postcondition$;
