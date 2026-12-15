-- Exclusions posées côté établissement : l'auteur est l'établissement (catégorie B9 : SECURITY DEFINER, RLS,
-- suppression d'une politique).
--
-- Défaut corrigé : fn_exclure_utilisateur enregistrait exclu_par = auth.uid(), alors que fn_est_exclu (et tous ses
-- appelants : matching, candidature, proposition, rebooking, visibilité des missions) compare exclu_par à
-- l'identifiant de l'ÉTABLISSEMENT. Une exclusion posée par un membre de l'équipe qui n'est pas le compte propriétaire
-- historique (identifiant de compte = identifiant de l'établissement) restait sans effet ; et tout membre actif, même
-- « pointage seul » ou « lecture seule », pouvait en poser une.
--
-- 1. fn_exclure_utilisateur(uuid,text,text) : côté établissement, exclu_par = mon_etablissement_id() et il faut la
--    permission d'établissement « candidatures » (propriétaire, administrateur de groupe, RH) ; sinon
--    {success:false, error:'Accès refusé'}, le refus de fn_terminer_mission pour un défaut de permission d'établissement.
--    Pour le compte propriétaire historique, rien ne change (son identifiant est celui de l'établissement). L'audit garde
--    l'identité du compte appelant. Côté soignant, rien ne change.
-- 2. fn_retirer_exclusion(uuid) : retire l'exclusion dont l'appelant est l'auteur, ou, à défaut, celle posée par son
--    établissement s'il a la permission « candidatures » (sinon 'Accès refusé', que l'exclusion existe ou non).
-- 3. Politique pol_exclusion_select : un membre qui a la permission « lecture_candidatures » lit les exclusions posées
--    par son établissement. Les trois branches existantes sont inchangées.
-- 4. Politique pol_exclusion_insert supprimée : sans effet depuis 20261215130000 (droit INSERT retiré), elle rouvrirait
--    l'écriture directe en silence au premier GRANT. Aucun droit de table n'est rendu.
-- 5. Lignes existantes de type ETABLISSEMENT dont l'auteur est un membre : normalisées vers l'établissement quand le
--    membre est membre actif d'un seul établissement non supprimé et que cela ne crée pas de doublon ; le reste est
--    laissé tel quel et compté dans un NOTICE (jamais d'échec). Table vide en production le 15/12/2026.
--
-- Inchangés : signature, type de retour, volatilité, search_path, propriétaire, droits d'exécution des deux fonctions ;
-- fn_est_exclu, fn_est_exclu_par_etablissement, fn_mes_exclusions_recues (qui joignent déjà exclu_par aux
-- établissements) ; pol_exclusion_delete. Chaque corps garde son nombre de lignes.
-- Corps de départ : fn_exclure_utilisateur = corps de 20261215130000 ; fn_retirer_exclusion = corps LIVE relu le
-- 15/12/2026 (md5 99f8949ca6d96f73c99c5fc8e55cbf41, identique au relevé du schéma).
-- Preuves : tests/node/exclusions-auteur-etablissement.node.mjs, tests/postgres/exclusions-auteur-etablissement.pg17.mjs.

-- ── 1. Préflight : corps attendus (ou ceux de cette migration : rejeu), inventaire, politiques, droits ──────
DO $exclusions_preflight$
DECLARE
  r record;
  p record;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL OR pg_catalog.to_regclass('public.exclusions') IS NULL THEN
    RAISE EXCEPTION 'EXCLUSIONS_PREFLIGHT : inventaire SECURITY DEFINER ou table exclusions absent';
  END IF;
  IF pg_catalog.to_regprocedure('public.est_admin()') IS NULL
     OR pg_catalog.to_regprocedure('public.mon_etablissement_id()') IS NULL
     OR pg_catalog.to_regprocedure('public.fn_a_permission_etablissement(text,uuid)') IS NULL
     OR pg_catalog.to_regclass('public.membres_etablissement') IS NULL THEN
    RAISE EXCEPTION 'EXCLUSIONS_PREFLIGHT : fonction de rôle ou table des membres absente';
  END IF;
  -- 20261215130000 appliquée : plus d'écriture directe, lecture et retrait directs conservés.
  IF pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'UPDATE')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'SELECT')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'DELETE')
     OR pg_catalog.has_table_privilege('anon', 'public.exclusions', 'SELECT') THEN
    RAISE EXCEPTION 'EXCLUSIONS_PREFLIGHT : droits inattendus sur la table exclusions (20261215130000 attendue)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = 'public.exclusions'::regclass AND polname = 'pol_exclusion_select'
                   AND polcmd = 'r' AND polpermissive AND polroles = ARRAY['authenticated'::regrole]::oid[]) THEN
    RAISE EXCEPTION 'EXCLUSIONS_PREFLIGHT : politique pol_exclusion_select inattendue';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('fn_exclure_utilisateur(uuid,text,text)', '55fc2afa50e9fd86977552a94a374d6a', '0a71e636df2de93b012a830babaa4a3c'),
    ('fn_retirer_exclusion(uuid)', '99f8949ca6d96f73c99c5fc8e55cbf41', '8604e8e522dba7bb878b041d36dc9d0e')
  ) AS v(signature, md5_avant, md5_apres) LOOP
    SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.' || r.signature);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'EXCLUSIONS_PREFLIGHT : % absente', r.signature;
    END IF;
    IF pg_catalog.md5(p.prosrc) NOT IN (r.md5_avant, r.md5_apres) THEN
      RAISE EXCEPTION 'EXCLUSIONS_PREFLIGHT : % différente du corps attendu (md5 %)', r.signature, pg_catalog.md5(p.prosrc);
    END IF;
    IF NOT p.prosecdef OR p.provolatile <> 'v'
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
       OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
       OR pg_catalog.format_type(p.prorettype, NULL) <> 'jsonb'
       OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'EXCLUSIONS_PREFLIGHT : % : attributs ou droits inattendus', r.signature;
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM private.security_definer_inventory i
          WHERE i.signature = r.signature AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE'
            AND i.definition_md5 IN (r.md5_avant, r.md5_apres)) THEN
      RAISE EXCEPTION 'EXCLUSIONS_PREFLIGHT : % : inventaire SECURITY DEFINER inattendu', r.signature;
    END IF;
  END LOOP;
END;
$exclusions_preflight$;

-- ── 2. Fonctions ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_exclure_utilisateur(p_exclu_id uuid, p_type text, p_motif text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $exclusions_exclure$
DECLARE
  v_caller_id uuid := auth.uid();
  v_type_acteur text; v_auteur uuid := CASE p_type WHEN 'ETABLISSEMENT' THEN public.mon_etablissement_id() ELSE auth.uid() END;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non authentifié');
  END IF;
  -- p_type est le type de l'AUTEUR : il doit être le rôle réel de l'appelant (profil soignant non supprimé, ou membre d'un établissement). Côté établissement, l'auteur (v_auteur) est l'établissement, et il faut la permission candidatures.
  IF NOT COALESCE(CASE p_type WHEN 'SOIGNANT' THEN EXISTS (SELECT 1 FROM public.soignants s WHERE s.id = v_caller_id AND s.supprime_le IS NULL) WHEN 'ETABLISSEMENT' THEN public.mon_etablissement_id() IS NOT NULL END, false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Type invalide');
  END IF;
  IF p_type = 'ETABLISSEMENT' AND public.fn_a_permission_etablissement('candidatures', v_auteur) IS NOT TRUE THEN RETURN jsonb_build_object('success', false, 'error', 'Accès refusé'); END IF;
  -- Prevent self-exclusion
  IF p_exclu_id IN (v_caller_id, v_auteur) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Impossible de s''exclure soi-même');
  END IF;

  -- Check duplicate
  IF EXISTS (SELECT 1 FROM exclusions WHERE exclu_par = v_auteur AND exclu_id = p_exclu_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Exclusion déjà existante');
  END IF;

  INSERT INTO exclusions (exclu_id, exclu_par, type_exclu_par, motif)
  VALUES (p_exclu_id, v_auteur, p_type, p_motif);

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
$exclusions_exclure$;

CREATE OR REPLACE FUNCTION public.fn_retirer_exclusion(p_exclu_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $exclusions_retirer$
DECLARE
  v_caller_id uuid := auth.uid();
  v_exclusion_id uuid; v_auteur uuid;
  v_type text; v_etab uuid := public.mon_etablissement_id();
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non authentifié');
  END IF;
  -- Auteur : l'appelant lui-même ; à défaut, son établissement (exclusion posée côté établissement), avec la permission candidatures.
  SELECT id, type_exclu_par, exclu_par INTO v_exclusion_id, v_type, v_auteur
  FROM exclusions
  WHERE exclu_id = p_exclu_id AND (exclu_par = v_caller_id OR (exclu_par = v_etab AND type_exclu_par = 'ETABLISSEMENT'))
  ORDER BY (exclu_par = v_caller_id) DESC LIMIT 1;
  IF v_auteur IS DISTINCT FROM v_caller_id AND v_etab IS NOT NULL AND public.fn_a_permission_etablissement('candidatures', v_etab) IS NOT TRUE THEN RETURN jsonb_build_object('success', false, 'error', 'Accès refusé'); END IF;
  IF v_exclusion_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Exclusion introuvable');
  END IF;

  DELETE FROM exclusions WHERE id = v_exclusion_id;

  PERFORM fn_ecrire_audit_safe(
    v_caller_id,
    CASE WHEN v_type = 'ETABLISSEMENT' THEN 'ADMIN_ETABLISSEMENT' ELSE 'SOIGNANT' END,
    'EXCLUSION_SUPPRIMEE',
    'exclusion', p_exclu_id, NULL,
    jsonb_build_object('exclusion_id', v_exclusion_id),
    NULL, 'rpc'
  );

  RETURN jsonb_build_object('success', true);
END;
$exclusions_retirer$;

-- ── 3. Inventaire SECURITY DEFINER : empreinte des deux fonctions ────────────
-- Catégorie et justification inchangées.
UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE i.signature IN ('fn_exclure_utilisateur(uuid,text,text)', 'fn_retirer_exclusion(uuid)')
   AND p.oid = pg_catalog.to_regprocedure('public.' || i.signature)
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);

-- ── 4. Politiques de la table exclusions ─────────────────────────────────────
-- Lecture : les trois branches d'avant, plus les exclusions posées par l'établissement du membre qui a la permission
-- lecture_candidatures. mon_etablissement_id() NULL ou permission fausse : la branche ne rend aucune ligne.
ALTER POLICY pol_exclusion_select ON public.exclusions
  USING ((exclu_id = (SELECT auth.uid())) OR (exclu_par = (SELECT auth.uid())) OR (SELECT public.est_admin())
    OR (type_exclu_par = 'ETABLISSEMENT' AND exclu_par = (SELECT public.mon_etablissement_id())
        AND (SELECT public.fn_a_permission_etablissement('lecture_candidatures', (SELECT public.mon_etablissement_id()))) IS TRUE));
-- Écriture directe : plus de politique d'insertion (aucun droit INSERT depuis 20261215130000).
DROP POLICY IF EXISTS pol_exclusion_insert ON public.exclusions;

-- ── 5. Lignes existantes posées par un membre : normalisées vers l'établissement quand c'est sans ambiguïté ─
DO $exclusions_normalisation$
DECLARE
  v_normalisees integer;
  v_restantes integer;
BEGIN
  WITH candidates AS (
    SELECT e.id, e.exclu_id, e.cree_le, m.etablissements[1] AS etab
      FROM public.exclusions e
      JOIN LATERAL (
        SELECT pg_catalog.array_agg(DISTINCT mb.etablissement_id) AS etablissements
          FROM public.membres_etablissement mb
          JOIN public.etablissements et ON et.id = mb.etablissement_id AND et.supprime_le IS NULL
         WHERE mb.user_id = e.exclu_par AND mb.actif = true) m ON pg_catalog.cardinality(m.etablissements) = 1
     WHERE e.type_exclu_par = 'ETABLISSEMENT'
       AND NOT EXISTS (SELECT 1 FROM public.etablissements x WHERE x.id = e.exclu_par)
       AND m.etablissements[1] <> e.exclu_id
       AND NOT EXISTS (SELECT 1 FROM public.exclusions d WHERE d.exclu_par = m.etablissements[1] AND d.exclu_id = e.exclu_id)
  ), uniques AS (
    SELECT DISTINCT ON (c.etab, c.exclu_id) c.id, c.etab FROM candidates c ORDER BY c.etab, c.exclu_id, c.cree_le, c.id
  )
  UPDATE public.exclusions e SET exclu_par = u.etab FROM uniques u WHERE e.id = u.id;
  GET DIAGNOSTICS v_normalisees = ROW_COUNT;
  SELECT count(*) INTO v_restantes FROM public.exclusions e
   WHERE e.type_exclu_par = 'ETABLISSEMENT' AND NOT EXISTS (SELECT 1 FROM public.etablissements x WHERE x.id = e.exclu_par);
  RAISE NOTICE 'EXCLUSIONS_NORMALISATION : % ligne(s) normalisée(s) vers l''établissement, % ligne(s) d''un membre laissée(s) telle(s) quelle(s)',
    v_normalisees, v_restantes;
END;
$exclusions_normalisation$;

-- ── 6. Post-condition ────────────────────────────────────────────────────────
DO $exclusions_postcondition$
DECLARE
  r record;
  p record;
  v_lecture text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('fn_exclure_utilisateur(uuid,text,text)', '55fc2afa50e9fd86977552a94a374d6a', '0a71e636df2de93b012a830babaa4a3c'),
    ('fn_retirer_exclusion(uuid)', '99f8949ca6d96f73c99c5fc8e55cbf41', '8604e8e522dba7bb878b041d36dc9d0e')
  ) AS v(signature, md5_avant, md5_apres) LOOP
    SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.' || r.signature);
    IF NOT FOUND OR pg_catalog.md5(p.prosrc) <> r.md5_apres THEN
      RAISE EXCEPTION 'EXCLUSIONS_POSTCONDITION : % : corps inattendu', r.signature;
    END IF;
    IF NOT p.prosecdef OR p.provolatile <> 'v'
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
       OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
       OR pg_catalog.format_type(p.prorettype, NULL) <> 'jsonb'
       OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'EXCLUSIONS_POSTCONDITION : % : SECURITY DEFINER, volatilité, search_path, propriétaire, type de retour ou droits inattendus', r.signature;
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM private.security_definer_inventory i
          WHERE i.signature = r.signature AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE'
            AND i.definition_md5 = pg_catalog.md5(p.prosrc)) THEN
      RAISE EXCEPTION 'EXCLUSIONS_POSTCONDITION : % : inventaire SECURITY DEFINER non à jour', r.signature;
    END IF;
  END LOOP;
  SELECT pg_catalog.pg_get_expr(polqual, polrelid) INTO v_lecture FROM pg_catalog.pg_policy
   WHERE polrelid = 'public.exclusions'::regclass AND polname = 'pol_exclusion_select';
  IF v_lecture IS NULL OR pg_catalog.strpos(v_lecture, 'mon_etablissement_id()') = 0
     OR pg_catalog.strpos(v_lecture, 'lecture_candidatures') = 0 OR pg_catalog.strpos(v_lecture, 'est_admin()') = 0 THEN
    RAISE EXCEPTION 'EXCLUSIONS_POSTCONDITION : politique pol_exclusion_select inattendue';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = 'public.exclusions'::regclass AND polcmd IN ('a', '*') AND polpermissive) THEN
    RAISE EXCEPTION 'EXCLUSIONS_POSTCONDITION : une politique permissive d''insertion subsiste sur exclusions';
  END IF;
  IF pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'INSERT')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'SELECT')
     OR NOT pg_catalog.has_table_privilege('authenticated', 'public.exclusions', 'DELETE') THEN
    RAISE EXCEPTION 'EXCLUSIONS_POSTCONDITION : droits inattendus sur la table exclusions';
  END IF;
END;
$exclusions_postcondition$;
