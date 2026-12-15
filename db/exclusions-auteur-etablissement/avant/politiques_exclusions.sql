-- Politiques de la table exclusions relues en production le 15/12/2026, avant la migration 20261215150000.
-- Retour arrière : rendre la lecture d'avant et recréer la politique d'insertion (sans effet tant que authenticated
-- n'a pas le droit INSERT, retiré par 20261215130000).
ALTER POLICY pol_exclusion_select ON public.exclusions
  USING ((exclu_id = (SELECT auth.uid())) OR (exclu_par = (SELECT auth.uid())) OR (SELECT public.est_admin()));
CREATE POLICY pol_exclusion_insert ON public.exclusions FOR INSERT TO authenticated
  WITH CHECK (exclu_par = (SELECT auth.uid()));
