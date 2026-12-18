-- Droits relus en production le 17/12/2026, avant la migration 20261219090000.
-- Retour arrière : exécuter ce fichier tel quel (rend les droits retirés et retire le déclencheur de date des
-- candidatures et sa fonction, créés par la migration).
GRANT UPDATE ON TABLE public.notations_missions, public.paiements_soignant, public.scans_pointage TO authenticated;
GRANT INSERT ON TABLE public.journaux_audit TO authenticated;
DROP TRIGGER IF EXISTS trg_00_candidature_date_serveur ON public.candidatures;
DROP FUNCTION IF EXISTS private.fn_trg_candidature_date_serveur();
