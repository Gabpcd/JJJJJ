-- Droits de la table exclusions relus en production le 15/12/2026, avant la migration 20261215130000 :
-- authenticated avait SELECT, INSERT et DELETE. Retour arrière : rendre le droit retiré.
GRANT INSERT ON TABLE public.exclusions TO authenticated;
