-- Retour arrière de 20261222090000_emails_activation_etablissement.sql (à passer par une migration).
--
-- Retire les deux déclencheurs, les trois fonctions et leurs lignes d'inventaire, puis remet la liste de types d'avant
-- (SERIE_ETAB_J0 compris, sans les deux types de décision). La contrainte est remise NOT VALID : les lignes déjà
-- journalisées avec ETABLISSEMENT_VERIFIE ou ETABLISSEMENT_DOSSIER_A_COMPLETER restent (aucune suppression).
-- send-email doit être redéployée sans ces deux types en même temps (sinon ses journaux échouent).
--
-- Le déclencheur de l'e-mail du refus n'est pas créé par cette migration ; s'il a été posé depuis, le retirer seul,
-- sans rien retirer d'autre :
--   DROP TRIGGER IF EXISTS trg_zzz_email_dossier_etablissement_a_completer ON public.etablissements;

DROP TRIGGER IF EXISTS trg_zzz_email_etablissement_verifie ON public.etablissements;
DROP TRIGGER IF EXISTS trg_zzz_email_dossier_etablissement_a_completer ON public.etablissements;
DROP FUNCTION IF EXISTS private.fn_trg_email_etablissement_verifie();
DROP FUNCTION IF EXISTS private.fn_trg_email_dossier_etablissement_a_completer();
DROP FUNCTION IF EXISTS private.fn_envoyer_email_activation_etablissement(text, uuid);
DELETE FROM private.security_definer_inventory
 WHERE signature IN ('private.fn_envoyer_email_activation_etablissement(text,uuid)',
                     'private.fn_trg_email_etablissement_verifie()',
                     'private.fn_trg_email_dossier_etablissement_a_completer()');

ALTER TABLE public.emails_envoyes DROP CONSTRAINT IF EXISTS emails_envoyes_type_check;
ALTER TABLE public.emails_envoyes
  ADD CONSTRAINT emails_envoyes_type_check CHECK (type = ANY (ARRAY[
    'BIENVENUE_SOIGNANT', 'BIENVENUE_ETABLISSEMENT', 'MISSION_ACCEPTEE', 'MISSION_ANNULEE', 'MISSION_TERMINEE',
    'MISSION_RAPPEL', 'FACTURE_MENSUELLE', 'FACTURE_PAYEE', 'DOCUMENT_EXPIRANT', 'RECAP_HEBDO_SOIGNANT',
    'RECAP_HEBDO_ETABLISSEMENT', 'CONVERSION_LIBERAL', 'RESET_MOT_DE_PASSE', 'GENERAL',
    'MISSION_ACCEPTEE_SOIGNANT', 'MISSION_ACCEPTEE_ETABLISSEMENT', 'RAPPEL_MISSION', 'CONTRAT_A_SIGNER',
    'CONTRAT_SIGNE', 'FACTURE_EMISE', 'RAPPEL_FACTURE', 'ELIGIBLE_LIBERAL', 'RECAP_HEBDO', 'RAPPEL_DOCUMENTS',
    'MISSION_URGENTE', 'MISSION_PROPOSEE', 'EVALUATION_RECUE', 'PAIEMENT_CONFIRME', 'PARRAINAGE_PRIME_VERSEE',
    'ADMIN_BROADCAST', 'MISSION_NON_POURVUE', 'PAIEMENT_RAPIDE_RECU', 'LITIGE_OUVERTURE', 'LITIGE_NOUVEAU_MESSAGE',
    'LITIGE_ESCALADE_ADMIN', 'LITIGE_RESOLU_AJUSTE', 'AVOIR_EMIS', 'REMBOURSEMENT_CONFIRME', 'LITIGE_RAPPEL_J1',
    'LITIGE_RAPPEL_J3', 'LITIGE_RAPPEL_J5', 'REGULARISATION_SOCIALE_REQUISE', 'LITIGE_MEDIATION_PRIORITAIRE',
    'COMMISSION_AJUSTEE', 'CHARGE_FAILED_ETAB', 'DISPUTE_OUVERTE_ADMIN', 'DISPUTE_CLOSE_ADMIN',
    'PAYOUT_FAILED_ADMIN', 'PAYOUT_FAILED_SOIGNANT', 'PAYOUT_CANCELED_ADMIN', 'REFUND_ECHEC_ADMIN',
    'PAIEMENT_SOIGNANT_DECLARE', 'RAPPEL_PAIEMENT_J7', 'PAIEMENT_RETARD_J21', 'PUBLICATION_SUSPENDUE',
    'PUBLICATION_REACTIVEE', 'CONTRAT_TRAVAIL_DEPOSE', 'CONTRAT_TRAVAIL_RAPPEL_ETAB',
    'CONTRAT_TRAVAIL_MANQUANT_SOIGNANT', 'SERIE_SOIGNANT_J0', 'SERIE_SOIGNANT_J1', 'SERIE_SOIGNANT_J3',
    'SERIE_SOIGNANT_J7', 'SERIE_ETAB_J0', 'SERIE_ETAB_J1', 'SERIE_ETAB_J3', 'SERIE_ETAB_J7',
    'NOUVELLES_MISSIONS_FILTRE', 'NOUVEAUX_SOIGNANTS_FILTRE', 'MISSION_URGENTE_POOL', 'FAVORI_NOUVELLE_MISSION',
    'COMPTE_SUSPENDU', 'COMPTE_REACTIVE', 'RAPPEL_NOTATION_ETAB', 'RAPPEL_NOTATION_SOIGNANT',
    'INVITATION_EQUIPE_ETAB', 'DPAE_DECLAREE_SOIGNANT', 'DPAE_ANNULATION_RAPPEL', 'NOTIFICATION_PUSH_FALLBACK',
    'CONFIRMATION_EMAIL_PRO_ETAB'
  ]::text[])) NOT VALID;
