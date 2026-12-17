-- Retour arrière de 20261221090000_activation_etablissement_annoncee.sql (à exécuter en une transaction).
-- 1. Les deux déclencheurs et leurs fonctions disparaissent ; les notifications déjà posées restent
--    (journal de ce qui a été annoncé), l'index unique du signalement aussi tant qu'elles existent.
DROP TRIGGER IF EXISTS trg_zz_annoncer_decision_etablissement ON public.etablissements;
DROP TRIGGER IF EXISTS trg_zz_signaler_dossier_etablissement_complet ON public.etablissements;
DROP FUNCTION IF EXISTS private.fn_trg_annoncer_decision_etablissement();
DROP FUNCTION IF EXISTS private.fn_trg_signaler_dossier_etablissement_complet();
DELETE FROM private.security_definer_inventory
 WHERE signature IN ('private.fn_trg_annoncer_decision_etablissement()',
                     'private.fn_trg_signaler_dossier_etablissement_complet()');
-- Index : à retirer seulement si l'on accepte de perdre la garantie « une fois par dossier » en cas de
-- réinstallation ultérieure.
-- DROP INDEX IF EXISTS public.uniq_notif_dossier_etablissement_complet;

-- 2. Brouillon : exécuter avant/fn_enregistrer_parcours_inscription.sql, puis réaligner l'inventaire :
--    UPDATE private.security_definer_inventory i SET definition_md5 = md5(p.prosrc), recense_le = now()
--      FROM pg_proc p
--     WHERE i.signature = 'fn_enregistrer_parcours_inscription(jsonb)'
--       AND p.oid = 'public.fn_enregistrer_parcours_inscription(jsonb)'::regprocedure;
--    Les brouillons déjà enregistrés avec missionFormulaire.natureTvaPrestation restent lisibles : la
--    fonction d'avant refuserait seulement un nouvel envoi de cette clé. Le front de ce lot ne l'envoie
--    que si la fonction l'accepte ; revenir aussi sur le front (git revert) avant de remettre l'ancienne
--    fonction, sinon l'enregistrement du brouillon échouerait en « Brouillon de mission invalide. ».
