-- E-mails des décisions sur le dossier d'activation d'un établissement (catégorie B9 : SECURITY DEFINER, contrainte).
--
-- Validé par la fondatrice le 18/12/2026 (propositions 1 et 3). Suite de 20261221090000 (annonces dans l'application).
--
-- 1. « Votre établissement est vérifié sur Jolene » (type ETABLISSEMENT_VERIFIE) : quand le statut passe à VERIFIE ET
--    que la publication est réellement possible (private.fn_etablissement_peut_publier, la condition de la phrase
--    « Vous pouvez publier vos missions » de l'annonce). Sinon, aucun e-mail : son texte dit « Vous pouvez maintenant
--    publier vos missions ». Cas sans e-mail : officine, publication suspendue, facture échue impayée.
-- 2. « Votre dossier Jolene doit être complété » (type ETABLISSEMENT_DOSSIER_A_COMPLETER) : quand le statut passe à
--    REJETE. DÉCLENCHEUR NON CRÉÉ : le texte n'est pas encore validé par la fondatrice. Cette migration pose la
--    fonction et le modèle, pas le déclencheur (un déclencheur seulement désactivé serait réactivé par
--    `ENABLE TRIGGER USER`, que fait scripts/purge-test-data.sql) ; la post-condition exige son absence. Aucun refus
--    n'envoie d'e-mail tant qu'une migration ultérieure, après son accord, ne pose pas le CREATE TRIGGER donné dans
--    db/emails-activation-etablissement/LISEZMOI.md. Rien d'autre n'en dépend : la validation garde son e-mail,
--    l'annonce du refus dans l'application reste.
--
-- Destinataires : ceux de l'annonce (compte de l'établissement, membres PROPRIETAIRE et ADMIN_GROUPE actifs). Un appel
-- à send-email par destinataire, une fois par changement de statut (WHEN du déclencheur), par le même chemin que
-- l'e-mail de la suspension automatique (20261217100000) : secret Vault 'supabase_url' et fn_lire_secret_cron(),
-- en-têtes apikey et Authorization: Bearer. La charge ne porte que l'identifiant de l'établissement : send-email relit
-- le nom et le statut, vérifie le destinataire et applique la préférence e-mail globale (canal_email) et l'exclusion
-- des comptes de test. Aucun request_id gardé (pas de jointure pg_net). net.http_post est transactionnel : une
-- décision annulée n'envoie rien.
-- Jamais bloquant : toute erreur est avalée avec un avertissement sans donnée personnelle (SQLSTATE seul).
--
-- 3. emails_envoyes_type_check : + ETABLISSEMENT_VERIFIE, ETABLISSEMENT_DOSSIER_A_COMPLETER ; − SERIE_ETAB_J0 (modèle
--    retiré de send-email, J0 plus planifié ; production relue le 18/12/2026 : aucune ligne SERIE_ETAB_J0 dans
--    emails_envoyes, aucun J0 établissement dans serie_email_envois). Si une ligne historique apparaît d'ici
--    l'application, le préflight refuse (rien n'est supprimé, garder alors la valeur).
--
-- Retour arrière : db/emails-activation-etablissement/retour-arriere.sql.
-- Preuves : tests/node/emails-activation-etablissement.node.mjs, tests/postgres/emails-activation-etablissement.pg17.mjs.

-- ── 1. Préflight ─────────────────────────────────────────────────────────────
DO $emails_activation_preflight$
DECLARE
  v_def text;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL
     OR pg_catalog.to_regclass('public.etablissements') IS NULL
     OR pg_catalog.to_regclass('public.membres_etablissement') IS NULL
     OR pg_catalog.to_regclass('public.emails_envoyes') IS NULL
     OR pg_catalog.to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_PREFLIGHT : table attendue absente';
  END IF;
  IF pg_catalog.to_regprocedure('private.fn_etablissement_peut_publier(uuid)') IS NULL THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_PREFLIGHT : private.fn_etablissement_peut_publier(uuid) absente (migration 20261221090000 d''abord)';
  END IF;
  IF pg_catalog.to_regprocedure('public.fn_lire_secret_cron()') IS NULL THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_PREFLIGHT : public.fn_lire_secret_cron() absente';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'net' AND p.proname = 'http_post') THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_PREFLIGHT : net.http_post absente';
  END IF;

  SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO v_def FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'public.emails_envoyes'::regclass AND c.conname = 'emails_envoyes_type_check';
  IF v_def IS NULL OR pg_catalog.md5(v_def) NOT IN ('051baffe821d2608aa3e399eb1a4af05', 'a0c640ed20e32ddbc5566b822e311f7f') THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_PREFLIGHT : emails_envoyes_type_check différente de la définition LIVE relue (md5 %)',
      pg_catalog.md5(coalesce(v_def, ''));
  END IF;
  IF EXISTS (SELECT 1 FROM public.emails_envoyes WHERE type = 'SERIE_ETAB_J0') THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_PREFLIGHT : des lignes SERIE_ETAB_J0 existent dans emails_envoyes ; garder la valeur dans la contrainte (docs : db/emails-activation-etablissement/LISEZMOI.md)';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
              WHERE t.tgrelid = 'public.etablissements'::regclass AND NOT t.tgisinternal
                AND t.tgname IN ('trg_zzz_email_etablissement_verifie', 'trg_zzz_email_dossier_etablissement_a_completer')
                AND t.tgfoid NOT IN (SELECT p.oid FROM pg_catalog.pg_proc p
                                      WHERE p.pronamespace = 'private'::regnamespace
                                        AND p.proname IN ('fn_trg_email_etablissement_verifie',
                                                          'fn_trg_email_dossier_etablissement_a_completer'))) THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_PREFLIGHT : un déclencheur du même nom existe déjà avec une autre fonction';
  END IF;
END;
$emails_activation_preflight$;

-- ── 2. Envoi : un appel à send-email par destinataire ───────────────────────
CREATE OR REPLACE FUNCTION private.fn_envoyer_email_activation_etablissement(p_type text, p_etablissement_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $emails_activation_envoi$
DECLARE
  v_url text;
  v_token text;
  v_dest uuid;
  v_nb integer := 0;
BEGIN
  IF p_type NOT IN ('ETABLISSEMENT_VERIFIE', 'ETABLISSEMENT_DOSSIER_A_COMPLETER') THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION : type % hors des décisions d''activation', p_type;
  END IF;
  SELECT NULLIF(pg_catalog.btrim(ds.decrypted_secret), '') INTO v_url
    FROM vault.decrypted_secrets ds WHERE ds.name = 'supabase_url' LIMIT 1;
  v_token := public.fn_lire_secret_cron();
  IF v_url IS NULL OR v_token IS NULL THEN
    RAISE WARNING 'EMAILS_ACTIVATION : e-mail % non envoyé (URL ou clé absente du Vault)', p_type;
    RETURN 0;
  END IF;

  FOR v_dest IN
    SELECT p_etablissement_id
    UNION
    SELECT me.user_id
      FROM public.membres_etablissement me
     WHERE me.etablissement_id = p_etablissement_id
       AND me.actif = true
       AND me.role IN ('PROPRIETAIRE', 'ADMIN_GROUPE') AND me.user_id IS NOT NULL
  LOOP
    PERFORM net.http_post(
      url := v_url || '/functions/v1/send-email',
      headers := pg_catalog.jsonb_build_object('Content-Type', 'application/json', 'apikey', v_token,
                                               'Authorization', 'Bearer ' || v_token),
      body := pg_catalog.jsonb_build_object(
        'type', p_type,
        'destinataire_id', v_dest,
        'data', pg_catalog.jsonb_build_object('etablissement_id', p_etablissement_id)
      )
    );
    v_nb := v_nb + 1;
  END LOOP;
  RETURN v_nb;
END;
$emails_activation_envoi$;

REVOKE ALL ON FUNCTION private.fn_envoyer_email_activation_etablissement(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.fn_envoyer_email_activation_etablissement(text, uuid) TO service_role;

-- ── 3. Validation : seulement si la publication est possible ─────────────────
CREATE OR REPLACE FUNCTION private.fn_trg_email_etablissement_verifie()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $emails_activation_verifie$
BEGIN
  BEGIN
    IF private.fn_etablissement_peut_publier(NEW.id) THEN
      PERFORM private.fn_envoyer_email_activation_etablissement('ETABLISSEMENT_VERIFIE', NEW.id);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'EMAIL_ETABLISSEMENT_VERIFIE_ECHEC : %', SQLSTATE;
  END;
  RETURN NULL;
END;
$emails_activation_verifie$;

REVOKE ALL ON FUNCTION private.fn_trg_email_etablissement_verifie() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.fn_trg_email_etablissement_verifie() TO service_role;

DROP TRIGGER IF EXISTS trg_zzz_email_etablissement_verifie ON public.etablissements;
CREATE TRIGGER trg_zzz_email_etablissement_verifie
  AFTER UPDATE OF statut_verification ON public.etablissements
  FOR EACH ROW
  WHEN (OLD.statut_verification IS DISTINCT FROM NEW.statut_verification
        AND NEW.statut_verification = 'VERIFIE')
  EXECUTE FUNCTION private.fn_trg_email_etablissement_verifie();

-- ── 4. Refus : déclencheur à part, désactivable seul ────────────────────────
CREATE OR REPLACE FUNCTION private.fn_trg_email_dossier_etablissement_a_completer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $emails_activation_refus$
BEGIN
  BEGIN
    PERFORM private.fn_envoyer_email_activation_etablissement('ETABLISSEMENT_DOSSIER_A_COMPLETER', NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'EMAIL_DOSSIER_A_COMPLETER_ECHEC : %', SQLSTATE;
  END;
  RETURN NULL;
END;
$emails_activation_refus$;

REVOKE ALL ON FUNCTION private.fn_trg_email_dossier_etablissement_a_completer() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.fn_trg_email_dossier_etablissement_a_completer() TO service_role;

-- Texte du refus non encore validé : AUCUN déclencheur ici. La migration d'activation posera, après l'accord de la
-- fondatrice, le CREATE TRIGGER trg_zzz_email_dossier_etablissement_a_completer du LISEZMOI.
DROP TRIGGER IF EXISTS trg_zzz_email_dossier_etablissement_a_completer ON public.etablissements;

-- ── 5. Types d'e-mail journalisés ───────────────────────────────────────────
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
    'SERIE_SOIGNANT_J7', 'SERIE_ETAB_J1', 'SERIE_ETAB_J3', 'SERIE_ETAB_J7', 'NOUVELLES_MISSIONS_FILTRE',
    'NOUVEAUX_SOIGNANTS_FILTRE', 'MISSION_URGENTE_POOL', 'FAVORI_NOUVELLE_MISSION', 'COMPTE_SUSPENDU',
    'COMPTE_REACTIVE', 'RAPPEL_NOTATION_ETAB', 'RAPPEL_NOTATION_SOIGNANT', 'INVITATION_EQUIPE_ETAB',
    'DPAE_DECLAREE_SOIGNANT', 'DPAE_ANNULATION_RAPPEL', 'NOTIFICATION_PUSH_FALLBACK',
    'CONFIRMATION_EMAIL_PRO_ETAB', 'ETABLISSEMENT_VERIFIE', 'ETABLISSEMENT_DOSSIER_A_COMPLETER'
  ]::text[]));

-- ── 6. Inventaire SECURITY DEFINER ───────────────────────────────────────────
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT s.signature, 'SERVICE_ONLY_REVOQUE', pg_catalog.md5(p.prosrc), s.justification, pg_catalog.now()
  FROM (VALUES
    ('private.fn_envoyer_email_activation_etablissement(text,uuid)',
     'E-mails des décisions d''activation : lit le Vault (URL, clé de service) et appelle send-email ; appelée par les deux déclencheurs seulement'),
    ('private.fn_trg_email_etablissement_verifie()',
     'Déclencheur de etablissements : e-mail « établissement vérifié » si la publication est possible'),
    ('private.fn_trg_email_dossier_etablissement_a_completer()',
     'Déclencheur de etablissements : e-mail « dossier à compléter » au refus')
  ) AS s(signature, justification)
  JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(s.signature)
ON CONFLICT (signature) DO UPDATE
   SET categorie = EXCLUDED.categorie, definition_md5 = EXCLUDED.definition_md5,
       justification = EXCLUDED.justification, recense_le = EXCLUDED.recense_le;

-- ── 7. Postconditions ────────────────────────────────────────────────────────
DO $emails_activation_postcondition$
DECLARE
  p record;
  v_def text;
BEGIN
  FOR p IN
    SELECT q.* FROM pg_catalog.pg_proc q
     WHERE q.oid IN (pg_catalog.to_regprocedure('private.fn_envoyer_email_activation_etablissement(text,uuid)'),
                     pg_catalog.to_regprocedure('private.fn_trg_email_etablissement_verifie()'),
                     pg_catalog.to_regprocedure('private.fn_trg_email_dossier_etablissement_a_completer()'))
  LOOP
    IF NOT p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
       OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
       OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'EMAILS_ACTIVATION_POSTCONDITION : % : SECURITY DEFINER, search_path, propriétaire ou droits inattendus', p.proname;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM private.security_definer_inventory i
        JOIN pg_catalog.pg_proc q ON q.oid = pg_catalog.to_regprocedure(i.signature)
       WHERE i.signature IN ('private.fn_envoyer_email_activation_etablissement(text,uuid)',
                             'private.fn_trg_email_etablissement_verifie()',
                             'private.fn_trg_email_dossier_etablissement_a_completer()')
         AND i.categorie = 'SERVICE_ONLY_REVOQUE' AND i.definition_md5 = pg_catalog.md5(q.prosrc)) <> 3 THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_POSTCONDITION : inventaire SECURITY DEFINER incomplet';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.etablissements'::regclass AND t.tgenabled = 'O'
                    AND t.tgname = 'trg_zzz_email_etablissement_verifie') THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_POSTCONDITION : déclencheur de l''e-mail « vérifié » absent ou désactivé';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
              WHERE t.tgrelid = 'public.etablissements'::regclass
                AND t.tgname = 'trg_zzz_email_dossier_etablissement_a_completer') THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_POSTCONDITION : déclencheur de l''e-mail du refus présent (texte non validé)';
  END IF;
  SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO v_def FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'public.emails_envoyes'::regclass AND c.conname = 'emails_envoyes_type_check';
  IF pg_catalog.md5(coalesce(v_def, '')) <> 'a0c640ed20e32ddbc5566b822e311f7f' THEN
    RAISE EXCEPTION 'EMAILS_ACTIVATION_POSTCONDITION : emails_envoyes_type_check inattendue (md5 %)', pg_catalog.md5(coalesce(v_def, ''));
  END IF;
END;
$emails_activation_postcondition$;
