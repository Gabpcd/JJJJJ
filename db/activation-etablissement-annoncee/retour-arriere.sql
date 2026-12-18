-- Retour arrière de 20261221090000_activation_etablissement_annoncee.sql (à exécuter en une transaction).
-- Les deux déclencheurs, leurs fonctions, le prédicat de publication et les lignes d'inventaire
-- disparaissent. Les notifications déjà posées restent (journal de ce qui a été annoncé). Aucune autre
-- fonction n'a été redéfinie : rien d'autre à remettre.
DROP TRIGGER IF EXISTS trg_zz_annoncer_decision_etablissement ON public.etablissements;
DROP TRIGGER IF EXISTS trg_zz_signaler_dossier_etablissement_complet ON public.etablissements;
DROP FUNCTION IF EXISTS private.fn_trg_annoncer_decision_etablissement();
DROP FUNCTION IF EXISTS private.fn_trg_signaler_dossier_etablissement_complet();
DROP FUNCTION IF EXISTS private.fn_etablissement_peut_publier(uuid);
DELETE FROM private.security_definer_inventory
 WHERE signature IN ('private.fn_trg_annoncer_decision_etablissement()',
                     'private.fn_trg_signaler_dossier_etablissement_complet()');
