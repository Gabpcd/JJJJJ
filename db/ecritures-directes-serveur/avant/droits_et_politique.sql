-- Droits et politique relus en production le 17/12/2026, avant la migration 20261217230000.
-- Retour arrière : exécuter ce fichier tel quel (rend le droit INSERT retiré et la politique d'insertion des
-- candidatures d'avant, texte de pg_policies.with_check).
GRANT INSERT ON TABLE public.presences, public.pauses_presence, public.scans_pointage,
  public.notations_missions, public.parrainages_etablissements, public.reclamations,
  public.reclamations_scoring TO authenticated;

ALTER POLICY "pol_cand_insert" ON "public"."candidatures" WITH CHECK (((("soignant_id" = ( SELECT "auth"."uid"() AS "uid")) AND (EXISTS ( SELECT 1
   FROM "public"."missions" "m"
  WHERE (("m"."id" = "candidatures"."mission_id") AND "private"."fn_comptes_meme_cohorte_test"(( SELECT "auth"."uid"() AS "uid"), "m"."etablissement_id"))))) OR ( SELECT "public"."est_admin"() AS "est_admin") OR (EXISTS ( SELECT 1
   FROM "public"."missions" "m"
  WHERE (("m"."id" = "candidatures"."mission_id") AND ("m"."etablissement_id" = ( SELECT "public"."mon_etablissement_id"() AS "mon_etablissement_id")) AND "private"."fn_comptes_meme_cohorte_test"("candidatures"."soignant_id", "m"."etablissement_id") AND ( SELECT "public"."fn_a_permission_etablissement"('candidatures'::"text", "m"."etablissement_id") AS "fn_a_permission_etablissement"))))));
