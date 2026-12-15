-- Définition LIVE relue en production le 15/12/2026 (pg_get_functiondef), avant la migration 20261215130000.
-- Retour arrière : exécuter ce fichier tel quel, puis réaligner la ligne de private.security_definer_inventory.
CREATE OR REPLACE FUNCTION public.fn_soignant_score_breakdown(p_soignant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_b public.scoring_breakdown;
BEGIN
  SELECT * INTO v_b FROM public.scoring_breakdown
   WHERE soignant_id = p_soignant_id
   ORDER BY cree_le DESC LIMIT 1;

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
$function$;
