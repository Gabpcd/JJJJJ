-- Retour arrière de 20261225090000_prospection_fiches_appel_categorie.sql (à passer par une migration).
--
-- Définition LIVE d'avant de private.fn_growth_cibles_prospection() : corps de
-- 20261124170000_prospection_adresses_annuaire_personnes_agees.sql
-- (md5(prosrc) 5b8d02f0eb7311f4619965dff5c5db3a, égal à la production selon le relevé du 18/12/2026). Le fichier s'exécute tel quel :
-- SECURITY INVOKER, search_path vide, aucun droit pour anon ni authenticated. La fonction n'est pas SECURITY
-- DEFINER : aucune ligne d'inventaire à réaligner. Aucune donnée n'est touchée par ce fichier ; l'ordre du retour
-- arrière et le sort des fiches expirées sont dans ../LISEZMOI.md.
CREATE OR REPLACE FUNCTION private.fn_growth_cibles_prospection()
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO ''
AS $body$
  SELECT jsonb_build_object(
    'departements', to_jsonb(private.fn_growth_config_liste('agents_departements_cibles', '75,92,56')),
    'etablissements_cibles', count(*),
    'adresses_fermees', count(*) FILTER (WHERE c.email_ferme),
    'adresses_utilisables', count(*) FILTER (WHERE c.email_utilisable),
    -- Dont celles qui viennent d'un annuaire public ouvert (provenance valide).
    'adresses_annuaire_public', count(*) FILTER (
      WHERE c.email_utilisable
        AND COALESCE(private.fn_growth_email_source(c.finess, c.email)->>'source_code', 'SAISIE_MANUELLE') <> 'SAISIE_MANUELLE'),
    'adresses_restantes', count(*) FILTER (WHERE c.email_utilisable AND c.disponible),
    'telephones_utilisables', count(*) FILTER (WHERE c.telephone_utilisable),
    'telephones_restants', count(*) FILTER (WHERE c.telephone_utilisable AND c.disponible))
  FROM private.fn_growth_prospects_cibles() c;
$body$;

REVOKE ALL ON FUNCTION private.fn_growth_cibles_prospection() FROM PUBLIC, anon, authenticated;
