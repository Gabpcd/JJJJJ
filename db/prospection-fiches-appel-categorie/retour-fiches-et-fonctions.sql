-- Retour arrière de 20261225090000_prospection_fiches_appel_categorie.sql, seconde partie (à passer par une
-- migration, APRÈS les trois fichiers de avant/, qui rétablissent des corps sans appel aux fonctions de ce lot).
--
-- 1. Fiches d'appel expirées par le lot (motif private.fn_growth_motif_hors_categorie()) : remises en file,
--    BROUILLON, clé d'origine, motif effacé, quand elles peuvent encore l'être : non échues, clé d'origine libre,
--    aucune autre ligne vivante pour la cible, numéro non repris par une autre fiche vivante. Les autres restent
--    expirées. La date de mise à jour (maj_le) n'est pas rétablie : elle vaut l'heure du retour arrière.
-- 2. Les deux fonctions du lot sont supprimées.
-- Refus si un corps appelle encore une fonction du lot : l'ordre ci-dessus n'a pas été suivi.
-- Aucun BEGIN/COMMIT : la CLI ou le banc appelant possède la transaction.
SET LOCAL lock_timeout = '5s';

DO $prospection_fiches_retour$
BEGIN
  IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc f
      JOIN pg_catalog.pg_namespace n ON n.oid = f.pronamespace
      WHERE n.nspname IN ('public', 'private')
        AND f.proname NOT IN ('fn_growth_categorie_ciblee', 'fn_growth_motif_hors_categorie')
        AND (position('fn_growth_categorie_ciblee(' IN f.prosrc) > 0
          OR position('fn_growth_motif_hors_categorie(' IN f.prosrc) > 0))
  THEN
    RAISE EXCEPTION 'PROSPECTION_FICHES_RETOUR_ORDRE : un corps appelle encore une fonction de ce lot. Passer d''abord les trois fichiers de db/prospection-fiches-appel-categorie/avant/.';
  END IF;
END;
$prospection_fiches_retour$;

UPDATE public.growth_brouillons b
   SET statut = 'BROUILLON',
       maj_le = now(),
       motif_rejet = NULL,
       idempotence_key = split_part(b.idempotence_key, ':expire:', 1)
 WHERE b.agent = 'APPEL_ETABLISSEMENT'
   AND b.statut = 'EXPIRE'
   AND b.valide_le IS NULL
   AND b.motif_rejet IS NOT DISTINCT FROM private.fn_growth_motif_hors_categorie()
   AND (b.expire_le IS NULL OR b.expire_le > now())
   -- Clé d'origine encore libre.
   AND NOT EXISTS (
     SELECT 1 FROM public.growth_brouillons x
     WHERE x.idempotence_key = split_part(b.idempotence_key, ':expire:', 1))
   -- Aucune autre ligne vivante pour la cible (une ligne jamais validée puis expirée ne compte pas).
   AND NOT EXISTS (
     SELECT 1 FROM public.growth_brouillons x
     WHERE x.id <> b.id AND x.cible_type = 'PROSPECT_ETABLISSEMENT' AND x.cible_id = b.cible_id
       AND NOT (x.statut = 'EXPIRE' AND x.valide_le IS NULL))
   -- Numéro non repris depuis par une autre fiche vivante.
   AND NOT EXISTS (
     SELECT 1 FROM public.growth_brouillons x
     WHERE x.id <> b.id AND x.canal = 'TELEPHONE'
       AND private.fn_growth_telephone_national(x.contexte->>'telephone')
           = private.fn_growth_telephone_national(b.contexte->>'telephone')
       AND NOT (x.statut = 'EXPIRE' AND x.valide_le IS NULL));

DROP FUNCTION IF EXISTS private.fn_growth_categorie_ciblee(text, text);
DROP FUNCTION IF EXISTS private.fn_growth_motif_hors_categorie();
