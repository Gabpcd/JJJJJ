-- Suppression de son compte par un soignant : le message de ses candidatures est effacé quel que soit leur statut
-- (catégorie B9 : déclencheur de protection).
--
-- Règles :
-- 1. fn_protect_candidature_statut admet, pour le soignant appelant, l'effacement du message (valeur NULL) d'une
--    candidature qui n'est plus en attente, dans la seule transaction qui anonymise son profil
--    (soignants.supprime_le égal à l'heure de la transaction et adresse anonymisée), c'est-à-dire pendant
--    fn_supprimer_mon_compte. Toute autre modification du message d'une candidature qui n'est plus en attente reste
--    refusée ; statut, mission, soignant, motif et date de traitement suivent les règles inchangées.
-- 2. fn_supprimer_mon_compte n'est pas modifiée : le préflight vérifie que son corps est celui sur lequel la règle
--    repose (anonymisation du profil avant l'effacement des messages, dans la même transaction).
-- Aucune fonction créée, aucun droit modifié.
--
-- Définition de départ : migration 20261220103000. Retour arrière : db/suppression-compte-message-candidature/avant/.
-- Preuves : tests/node/suppression-compte-message-candidature.node.mjs,
-- tests/postgres/suppression-compte-message-candidature.pg17.mjs.

-- ── 1. Préflight : état de départ, ou état de cette migration (rejeu) ───────
DO $suppression_message_preflight$
DECLARE
  v_md5 text;
  v_definer boolean;
  v_proprietaire text;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL THEN
    RAISE EXCEPTION 'SUPPRESSION_MESSAGE_PREFLIGHT : inventaire absent';
  END IF;
  SELECT pg_catalog.md5(p.prosrc), p.prosecdef, pg_catalog.pg_get_userbyid(p.proowner)
    INTO v_md5, v_definer, v_proprietaire
    FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure('public.fn_protect_candidature_statut()');
  IF v_md5 IS NULL OR NOT (v_md5 = ANY (ARRAY['64546018e75e1b6ae64c65454a5b1b11', '323eb797c159db5d0d5e80f09ff1da77'])) THEN
    RAISE EXCEPTION 'SUPPRESSION_MESSAGE_PREFLIGHT : fn_protect_candidature_statut absente ou différente du corps de départ (%)', v_md5;
  END IF;
  IF v_definer IS NOT TRUE OR v_proprietaire IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'SUPPRESSION_MESSAGE_PREFLIGHT : fn_protect_candidature_statut : SECURITY DEFINER et propriétaire postgres attendus';
  END IF;
  IF pg_catalog.has_function_privilege('authenticated', 'public.fn_protect_candidature_statut()', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.fn_protect_candidature_statut()', 'EXECUTE') THEN
    RAISE EXCEPTION 'SUPPRESSION_MESSAGE_PREFLIGHT : droits d''exécution inattendus sur fn_protect_candidature_statut';
  END IF;
  IF EXISTS (SELECT 1 FROM private.security_definer_inventory i
              WHERE i.signature = 'fn_protect_candidature_statut()'
                AND (i.categorie <> 'SERVICE_ONLY_REVOQUE' OR NOT (i.definition_md5 = ANY (ARRAY['64546018e75e1b6ae64c65454a5b1b11', '323eb797c159db5d0d5e80f09ff1da77'])))) THEN
    RAISE EXCEPTION 'SUPPRESSION_MESSAGE_PREFLIGHT : inventaire inattendu pour fn_protect_candidature_statut';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.candidatures'::regclass AND t.tgname = 'trg_protect_candidature_statut'
                    AND t.tgfoid = 'public.fn_protect_candidature_statut()'::regprocedure AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'SUPPRESSION_MESSAGE_PREFLIGHT : déclencheur trg_protect_candidature_statut absent ou inactif';
  END IF;
  -- Corps de la suppression de compte sur lequel la règle repose (lecture seule).
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p
       WHERE p.oid = pg_catalog.to_regprocedure('public.fn_supprimer_mon_compte()')) IS DISTINCT FROM 'bd8df04463ed3b683de237d78b6ecea3' THEN
    RAISE EXCEPTION 'SUPPRESSION_MESSAGE_PREFLIGHT : fn_supprimer_mon_compte absente ou différente du corps attendu';
  END IF;
END
$suppression_message_preflight$;

-- ── 2. Déclencheur : effacement du message pendant la suppression du compte ──
CREATE OR REPLACE FUNCTION public.fn_protect_candidature_statut()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL OR public.est_admin() THEN RETURN NEW; END IF;

  IF EXISTS (
    SELECT 1
      FROM private.candidature_transition_context ctx
     WHERE ctx.backend_pid = pg_backend_pid()
       AND ctx.transaction_id = txid_current()
       AND ctx.candidature_id = OLD.id
       AND ctx.mission_id = OLD.mission_id
       AND ctx.allowed_status = NEW.statut
  ) THEN
    IF NEW.mission_id IS DISTINCT FROM OLD.mission_id
       OR NEW.soignant_id IS DISTINCT FROM OLD.soignant_id THEN
      RAISE EXCEPTION 'Modification interdite';
    END IF;
    IF OLD.statut = 'PROPOSEE'
       AND NEW.statut IN ('ACCEPTEE', 'REFUSEE', 'EXPIREE') THEN
      NEW.message := OLD.message;
      RETURN NEW;
    END IF;
    IF OLD.statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB', 'PROPOSEE')
       AND NEW.statut = 'REFUSEE' THEN
      NEW.message := OLD.message;
      RETURN NEW;
    END IF;
    IF OLD.statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB')
       AND NEW.statut = 'ACCEPTEE' THEN
      NEW.message := OLD.message;
      RETURN NEW;
    END IF;
    IF OLD.statut IN ('REFUSEE', 'EXPIREE')
       AND NEW.statut = 'PROPOSEE' THEN
      NEW.message := OLD.message;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Transition de statut candidature non autorisée: % → %', OLD.statut, NEW.statut;
  END IF;

  IF auth.uid() = OLD.soignant_id THEN
    IF NEW.mission_id IS DISTINCT FROM OLD.mission_id
       OR NEW.soignant_id IS DISTINCT FROM OLD.soignant_id THEN
      RAISE EXCEPTION 'Modification interdite';
    END IF;
    IF NEW.statut IS DISTINCT FROM OLD.statut THEN
      IF OLD.statut IN ('EN_ATTENTE', 'EN_ATTENTE_VALIDATION_ETAB')
         AND NEW.statut = 'ANNULEE' THEN
        RETURN NEW;
      ELSIF OLD.statut = 'ACCEPTEE'
            AND NEW.statut = 'ANNULEE'
            AND COALESCE(current_setting('jolene.annulation_soignant_ctx', true), '') = 'true' THEN
        RETURN NEW;
      ELSE
        RAISE EXCEPTION 'Vous ne pouvez pas modifier le statut de votre candidature (% → %)',
          OLD.statut, NEW.statut;
      END IF;
    END IF;
    IF NEW.message IS DISTINCT FROM OLD.message AND OLD.statut <> 'EN_ATTENTE'
       AND NOT (
         -- Suppression du compte (fn_supprimer_mon_compte) : effacement du message seulement, dans la transaction qui
         -- anonymise le profil du soignant appelant.
         NEW.message IS NULL
         AND EXISTS (SELECT 1
                       FROM public.soignants s
                      WHERE s.id = auth.uid()
                        AND s.supprime_le = now()
                        AND s.email ~ '^[a-f0-9]{64}@supprime[.]jolene[.]app$')
       ) THEN
      RAISE EXCEPTION 'Vous ne pouvez plus modifier votre message';
    END IF;
    NEW.motif_refus := OLD.motif_refus;
    NEW.traite_le := OLD.traite_le;
    RETURN NEW;
  END IF;

  IF public.mon_etablissement_id() IS NOT NULL THEN
    RAISE EXCEPTION 'Une candidature est modifiée par les fonctions serveur seulement (décision, proposition)';
  END IF;
  RAISE EXCEPTION 'Accès refusé à cette candidature';
END;
$function$;

-- Inventaire SECURITY DEFINER : empreinte alignée sur le corps redéfini (catégorie inchangée).
UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE i.signature = 'fn_protect_candidature_statut()'
   AND p.oid = pg_catalog.to_regprocedure('public.fn_protect_candidature_statut()')::oid
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);

-- ── 3. Post-condition ────────────────────────────────────────────────────────
DO $suppression_message_postcondition$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p
       WHERE p.oid = pg_catalog.to_regprocedure('public.fn_protect_candidature_statut()')) IS DISTINCT FROM '323eb797c159db5d0d5e80f09ff1da77'
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                     WHERE p.oid = pg_catalog.to_regprocedure('public.fn_protect_candidature_statut()')
                       AND p.prosecdef AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres')
     OR pg_catalog.has_function_privilege('authenticated', 'public.fn_protect_candidature_statut()', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.fn_protect_candidature_statut()', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM private.security_definer_inventory i
                 WHERE i.signature = 'fn_protect_candidature_statut()' AND i.definition_md5 IS DISTINCT FROM '323eb797c159db5d0d5e80f09ff1da77')
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                     WHERE t.tgrelid = 'public.candidatures'::regclass AND t.tgname = 'trg_protect_candidature_statut'
                       AND t.tgfoid = 'public.fn_protect_candidature_statut()'::regprocedure AND t.tgenabled = 'O')
     OR (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p
          WHERE p.oid = pg_catalog.to_regprocedure('public.fn_supprimer_mon_compte()')) IS DISTINCT FROM 'bd8df04463ed3b683de237d78b6ecea3' THEN
    RAISE EXCEPTION 'SUPPRESSION_MESSAGE_POSTCONDITION : corps, droits, inventaire ou déclencheur inattendus';
  END IF;
END
$suppression_message_postcondition$;
