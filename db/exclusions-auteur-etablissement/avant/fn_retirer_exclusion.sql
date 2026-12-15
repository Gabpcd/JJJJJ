-- Définition LIVE relue en production le 15/12/2026 (md5 du corps 99f8949ca6d96f73c99c5fc8e55cbf41), avant la
-- migration 20261215150000. Retour arrière : exécuter ce fichier tel quel, puis réaligner la ligne de
-- private.security_definer_inventory.
CREATE OR REPLACE FUNCTION public.fn_retirer_exclusion(p_exclu_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id uuid := auth.uid();
  v_exclusion_id uuid;
  v_type text;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Non authentifié');
  END IF;

  SELECT id, type_exclu_par INTO v_exclusion_id, v_type
  FROM exclusions
  WHERE exclu_par = v_caller_id AND exclu_id = p_exclu_id
  LIMIT 1;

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
$function$;
