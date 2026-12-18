-- Activation de l'établissement annoncée (catégorie B9 : SECURITY DEFINER, déclencheurs, droits).
--
-- Deux annonces, à partir des définitions LIVE relues en production le 18/12/2026 (lecture seule).
-- Aucune fonction existante n'est redéfinie.
--
-- 1. Décision sur le dossier annoncée à l'établissement. Quand etablissements.statut_verification
--    passe à VERIFIE ou à REJETE, une notification dans l'application et une demande de push (file
--    externalisation_actions, type PUSH_NOTIF, canal déjà utilisé par les autres annonces) partent vers le
--    compte de l'établissement et ses membres actifs PROPRIETAIRE et ADMIN_GROUPE. Le déclencheur ne part
--    qu'une fois par changement d'état (WHEN OLD IS DISTINCT FROM NEW) : il couvre les quatre écrivains de
--    ces statuts (fn_admin_finaliser_verification_etablissement, fn_admin_valider_etablissement,
--    fn_admin_rejeter_dossier_etablissement, fn_admin_rejeter_etablissement) sans en redéfinir aucun.
--    L'annonce nomme l'établissement (un membre de plusieurs établissements sait duquel il s'agit) ; elle
--    ne part qu'à ses propres membres. Le motif n'est ni dans la notification ni dans le push : la page
--    d'activation l'affiche.
--    « Vous pouvez publier vos missions. » et le lien vers la création ne sont écrits que si la
--    publication est réellement possible à cet instant : private.fn_etablissement_peut_publier, mêmes
--    contrôles que fn_blocage_publication_etab (sans son exemption des administrateurs, toujours vraie dans
--    le contexte d'une décision d'administrateur) plus le refus des officines (déclencheur
--    dec_verifier_profession_etablissement sur missions). Sinon : texte neutre, lien vers le tableau de bord.
--    Types déjà admis par notifications_type_check : DOCUMENT_VERIFIE et DOCUMENT_REJETE (aucun
--    changement de la contrainte). Aucun e-mail.
--    Le push garde la règle des sources de test de send-push : etablissement_id est transmis, un
--    établissement marqué compte de test ne reçoit donc pas de push (la notification reste).
--
-- 2. Dossier prêt à vérifier signalé aux administrateurs. Avant ce lot, la file existait seulement « en
--    tirage » (page /admin/verification-etablissements, compteur du tableau de bord) : rien n'alertait
--    l'équipe. Une notification SYSTEM (type_destinataire ADMIN), sans nom ni donnée de l'établissement,
--    part chaque fois que le dossier ENTRE dans l'état « complet et en attente de vérification » :
--      - complet côté établissement : SIRET et FINESS saisis, contrat de service signé, pièce d'identité du
--        représentant déposée, et justificatif de fonction déposé sauf rattachement déjà vérifié ;
--      - en attente : statut EN_ATTENTE ou EN_COURS, établissement non supprimé — exactement le filtre de
--        fn_admin_lister_etablissements_a_verifier, donc un dossier signalé est toujours dans la file.
--    Une alerte par cycle : première fin de dossier, retour dans la file après un refus (une pièce changée
--    repasse REJETE à EN_COURS, fn_invalider_verifications_etablissement), retour après l'invalidation d'un
--    dossier vérifié, contrat signé de nouveau après révocation. Un dossier qui reste complet et en attente
--    n'est pas signalé deux fois.
--    La file liste aussi des dossiers incomplets (tout EN_ATTENTE ou EN_COURS) : l'alerte attend que
--    l'établissement ait fini sa part, sinon chaque inscription alerterait.
--    Destinataires : administrateurs de fn_list_admin_user_ids() dont le registre equipe_admin donne le
--    groupe « Utilisateurs », exigé par la route de la file (ADMIN_ACCESS.UTILISATEURS). Aujourd'hui ces
--    deux ensembles sont égaux (fn_list_admin_user_ids exige les huit groupes, comme est_admin_valide, que
--    demande la RPC de la file) ; le filtre explicite tient si la liste s'élargit.
--    Les comptes de test ne sont pas exclus : avant le lancement, tous les établissements le sont
--    (private.fn_forcer_compte_test_prelaunch). Aucun rattrapage des dossiers déjà en attente.
--
-- Retour arrière : db/activation-etablissement-annoncee/retour-arriere.sql.
-- Preuves : tests/node/activation-etablissement-annoncee.node.mjs,
-- tests/postgres/activation-etablissement-annoncee.pg17.mjs.

-- ── 1. Préflight ─────────────────────────────────────────────────────────────
DO $activation_preflight$
DECLARE
  v_def text;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL
     OR pg_catalog.to_regclass('public.etablissements') IS NULL
     OR pg_catalog.to_regclass('public.notifications') IS NULL
     OR pg_catalog.to_regclass('public.externalisation_actions') IS NULL
     OR pg_catalog.to_regclass('public.membres_etablissement') IS NULL
     OR pg_catalog.to_regclass('public.equipe_admin') IS NULL
     OR pg_catalog.to_regclass('public.factures') IS NULL THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : table ou inventaire absent';
  END IF;

  -- Règles recopiées ou appelées : corps LIVE relus le 18/12/2026. Un changement de l'une d'elles doit
  -- d'abord être reporté ici (même prédicat de publication, mêmes administrateurs).
  IF pg_catalog.md5((SELECT p.prosrc FROM pg_catalog.pg_proc p
                      WHERE p.oid = pg_catalog.to_regprocedure('public.fn_blocage_publication_etab(uuid)')))
       IS DISTINCT FROM 'e191bce36ffa5f78f5e964a89dcffaef' THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : fn_blocage_publication_etab(uuid) absente ou différente de la définition LIVE relue';
  END IF;
  IF pg_catalog.md5((SELECT p.prosrc FROM pg_catalog.pg_proc p
                      WHERE p.oid = pg_catalog.to_regprocedure('public.dec_verifier_profession_etablissement()')))
       IS DISTINCT FROM 'bb3dcb4aa1b985bd2ff8adbadac934d0' THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : dec_verifier_profession_etablissement() absente ou différente de la définition LIVE relue';
  END IF;
  IF pg_catalog.md5((SELECT p.prosrc FROM pg_catalog.pg_proc p
                      WHERE p.oid = pg_catalog.to_regprocedure('public.fn_list_admin_user_ids()')))
       IS DISTINCT FROM 'e906ed6475c6d01f125d125e734988bf' THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : fn_list_admin_user_ids() absente ou différente de la définition LIVE relue';
  END IF;

  -- Colonnes lues par les déclencheurs et le prédicat de publication.
  IF (SELECT count(*) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.etablissements'::regclass AND NOT a.attisdropped
         AND a.attname IN ('nom', 'type', 'statut_verification', 'supprime_le', 'siret', 'finess',
                           'contrat_service_signe', 'representant_piece_s3_key',
                           'justificatif_fonction_s3_key', 'rattachement_verifie', 'peut_publier_missions',
                           'siret_verifie', 'finess_verifie', 'representant_identite_verifiee',
                           'bloque_auto_le')) <> 15 THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : colonnes de etablissements inattendues';
  END IF;

  -- Types et file déjà admis : aucune contrainte n'est modifiée.
  SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO v_def FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'public.notifications'::regclass AND c.conname = 'notifications_type_check';
  IF v_def IS NULL OR strpos(v_def, '''DOCUMENT_VERIFIE''::text') = 0
     OR strpos(v_def, '''DOCUMENT_REJETE''::text') = 0 OR strpos(v_def, '''SYSTEM''::text') = 0 THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : notifications_type_check n''admet pas DOCUMENT_VERIFIE, DOCUMENT_REJETE et SYSTEM';
  END IF;
  SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO v_def FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'public.notifications'::regclass AND c.conname = 'notifications_type_destinataire_check';
  IF v_def IS NULL OR strpos(v_def, '''ETABLISSEMENT''::text') = 0 OR strpos(v_def, '''ADMIN''::text') = 0 THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : notifications_type_destinataire_check inattendue';
  END IF;
  SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO v_def FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'public.externalisation_actions'::regclass AND c.conname = 'externalisation_actions_type_action_check';
  IF v_def IS NULL OR strpos(v_def, '''PUSH_NOTIF''::text') = 0 THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : PUSH_NOTIF absent de externalisation_actions_type_action_check';
  END IF;
  SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO v_def FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'public.externalisation_actions'::regclass AND c.conname = 'externalisation_actions_source_check';
  IF v_def IS NULL OR strpos(v_def, '''AUTRE''::text') = 0 THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : source AUTRE absente de externalisation_actions_source_check';
  END IF;

  -- Noms neufs : libres, ou déjà posés par cette migration (rejeu).
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
              WHERE t.tgrelid = 'public.etablissements'::regclass AND NOT t.tgisinternal
                AND t.tgname IN ('trg_zz_annoncer_decision_etablissement', 'trg_zz_signaler_dossier_etablissement_complet')
                AND t.tgfoid NOT IN (
                  COALESCE(pg_catalog.to_regprocedure('private.fn_trg_annoncer_decision_etablissement()'), 0::oid),
                  COALESCE(pg_catalog.to_regprocedure('private.fn_trg_signaler_dossier_etablissement_complet()'), 0::oid))) THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : un déclencheur du même nom existe déjà avec une autre fonction';
  END IF;
END;
$activation_preflight$;

-- ── 2. Publication réellement possible ───────────────────────────────────────
-- Mêmes contrôles que fn_blocage_publication_etab (relevé du 18/12/2026), dans le même ordre, sans
-- l'exemption est_admin() ; plus le refus des officines (dec_verifier_profession_etablissement).
-- Fonction d'appelant (pas SECURITY DEFINER) : seuls postgres et service_role peuvent l'exécuter.
CREATE OR REPLACE FUNCTION private.fn_etablissement_peut_publier(p_etab_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE((
    SELECT e.peut_publier_missions IS TRUE
       AND e.statut_verification = 'VERIFIE'
       AND e.siret_verifie IS TRUE AND e.finess_verifie IS TRUE
       AND e.representant_identite_verifiee IS TRUE AND e.rattachement_verifie IS TRUE
       AND e.contrat_service_signe IS TRUE
       AND e.bloque_auto_le IS NULL
       AND e.type IS DISTINCT FROM 'PHARMACIE_OFFICINE'::public.type_etablissement
       AND NOT EXISTS (
         SELECT 1 FROM public.factures f
          WHERE f.etablissement_id = e.id
            AND f.statut IN ('EMISE', 'EN_RETARD')
            AND f.type_document IN ('FACTURE', 'FACTURE_COMPLEMENTAIRE')
            AND f.montant_a_payer > 0 AND NOT f.rapprochement_paiement_requis
            AND f.date_echeance < CURRENT_DATE)
      FROM public.etablissements e
     WHERE e.id = p_etab_id AND e.supprime_le IS NULL
  ), false);
$function$;

REVOKE ALL ON FUNCTION private.fn_etablissement_peut_publier(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.fn_etablissement_peut_publier(uuid) TO service_role;

-- ── 3. Décision annoncée à l'établissement ───────────────────────────────────
CREATE OR REPLACE FUNCTION private.fn_trg_annoncer_decision_etablissement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_verifie boolean := NEW.statut_verification = 'VERIFIE';
  v_nom text;
  v_type text;
  v_titre text;
  v_corps text;
  v_lien text;
  v_dest uuid;
BEGIN
  -- Annonce seulement : une erreur ici ne doit jamais défaire la décision de l'administrateur.
  IF NEW.supprime_le IS NOT NULL
     OR NEW.statut_verification IS NOT DISTINCT FROM OLD.statut_verification
     OR NEW.statut_verification NOT IN ('VERIFIE', 'REJETE') THEN
    RETURN NULL;
  END IF;

  BEGIN
    v_nom := COALESCE(NULLIF(pg_catalog.btrim(NEW.nom), ''), 'votre établissement');
    IF v_verifie THEN
      v_type := 'DOCUMENT_VERIFIE';
      v_titre := 'Votre établissement est vérifié';
      IF private.fn_etablissement_peut_publier(NEW.id) THEN
        v_corps := 'L’équipe Jolene a validé le dossier de ' || v_nom || '. Vous pouvez publier vos missions.';
        v_lien := '/etablissement/missions/creer';
      ELSE
        v_corps := 'L’équipe Jolene a validé le dossier de ' || v_nom || '.';
        v_lien := '/etablissement/tableau-de-bord';
      END IF;
    ELSE
      v_type := 'DOCUMENT_REJETE';
      v_titre := 'Votre dossier doit être complété';
      v_corps := 'L’équipe Jolene n’a pas pu valider le dossier de ' || v_nom
        || '. Le motif et la marche à suivre sont indiqués sur la page d’activation.';
      v_lien := '/etablissement/activer';
    END IF;

    FOR v_dest IN
      SELECT NEW.id
      UNION
      SELECT me.user_id FROM public.membres_etablissement me
       WHERE me.etablissement_id = NEW.id AND me.actif IS TRUE
         AND me.role IN ('PROPRIETAIRE', 'ADMIN_GROUPE') AND me.user_id IS NOT NULL
    LOOP
      INSERT INTO public.notifications (
        destinataire_id, type_destinataire, type, titre, corps, lien, type_ressource, id_ressource
      ) VALUES (
        v_dest, 'ETABLISSEMENT', v_type, v_titre, v_corps, v_lien, 'etablissement', NEW.id
      );
      INSERT INTO public.externalisation_actions (type_action, source, source_id, payload)
      VALUES ('PUSH_NOTIF', 'AUTRE', NEW.id, pg_catalog.jsonb_build_object(
        'destinataire_id', v_dest,
        'type_evenement', CASE WHEN v_verifie THEN 'ETABLISSEMENT_VERIFIE' ELSE 'ETABLISSEMENT_REJETE' END,
        'titre', v_titre,
        'corps', v_corps,
        'lien', v_lien,
        'data', pg_catalog.jsonb_build_object('lien', v_lien, 'etablissement_id', NEW.id)
      ));
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    -- Pas de donnée personnelle dans l'avertissement : SQLSTATE seul.
    RAISE WARNING 'ACTIVATION_ANNONCE_ECHEC : %', SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.fn_trg_annoncer_decision_etablissement() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.fn_trg_annoncer_decision_etablissement() TO service_role;

DROP TRIGGER IF EXISTS trg_zz_annoncer_decision_etablissement ON public.etablissements;
CREATE TRIGGER trg_zz_annoncer_decision_etablissement
  AFTER UPDATE OF statut_verification ON public.etablissements
  FOR EACH ROW
  WHEN (OLD.statut_verification IS DISTINCT FROM NEW.statut_verification
        AND NEW.statut_verification IN ('VERIFIE', 'REJETE'))
  EXECUTE FUNCTION private.fn_trg_annoncer_decision_etablissement();

-- ── 4. Dossier prêt à vérifier signalé aux administrateurs ──────────────────
CREATE OR REPLACE FUNCTION private.fn_trg_signaler_dossier_etablissement_complet()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  BEGIN
    INSERT INTO public.notifications (
      destinataire_id, type_destinataire, type, titre, corps, lien, type_ressource, id_ressource
    )
    SELECT DISTINCT admins.admin_user_id, 'ADMIN', 'SYSTEM',
           'Dossier établissement prêt à vérifier',
           'Un dossier d’établissement complet (contrat signé, pièces déposées) attend la vérification de l’équipe.',
           '/admin/verification-etablissements', 'dossier_etablissement_complet', NEW.id
      FROM public.fn_list_admin_user_ids() AS admins(admin_user_id)
      JOIN public.equipe_admin ea ON ea.user_id = admins.admin_user_id
     WHERE ea.actif IS TRUE
       AND 'Utilisateurs' = ANY (ea.acces_groupes);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ACTIVATION_DOSSIER_COMPLET_ECHEC : %', SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.fn_trg_signaler_dossier_etablissement_complet() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.fn_trg_signaler_dossier_etablissement_complet() TO service_role;

-- Entrée dans l'état « complet et en attente » : vrai pour NEW, faux pour OLD.
DROP TRIGGER IF EXISTS trg_zz_signaler_dossier_etablissement_complet ON public.etablissements;
CREATE TRIGGER trg_zz_signaler_dossier_etablissement_complet
  AFTER UPDATE ON public.etablissements
  FOR EACH ROW
  WHEN (
    NEW.supprime_le IS NULL
    AND COALESCE(NEW.statut_verification, 'EN_ATTENTE') IN ('EN_ATTENTE', 'EN_COURS')
    AND NEW.siret IS NOT NULL AND NEW.finess IS NOT NULL
    AND NEW.contrat_service_signe IS TRUE
    AND NEW.representant_piece_s3_key IS NOT NULL
    AND (NEW.rattachement_verifie IS TRUE OR NEW.justificatif_fonction_s3_key IS NOT NULL)
    AND NOT (
      OLD.supprime_le IS NULL
      AND COALESCE(OLD.statut_verification, 'EN_ATTENTE') IN ('EN_ATTENTE', 'EN_COURS')
      AND OLD.siret IS NOT NULL AND OLD.finess IS NOT NULL
      AND OLD.contrat_service_signe IS TRUE
      AND OLD.representant_piece_s3_key IS NOT NULL
      AND (OLD.rattachement_verifie IS TRUE OR OLD.justificatif_fonction_s3_key IS NOT NULL)
    )
  )
  EXECUTE FUNCTION private.fn_trg_signaler_dossier_etablissement_complet();

-- ── 5. Inventaire SECURITY DEFINER ───────────────────────────────────────────
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT 'private.fn_trg_annoncer_decision_etablissement()', 'SERVICE_ONLY_REVOQUE', pg_catalog.md5(p.prosrc),
       'Fonction de déclencheur AFTER UPDATE OF statut_verification sur public.etablissements : à VERIFIE ou REJETE, notification nommant l''établissement et demande de push (PUSH_NOTIF) au compte et aux membres PROPRIETAIRE/ADMIN_GROUPE ; « vous pouvez publier » seulement si private.fn_etablissement_peut_publier ; aucune donnée lue du client ; erreur avalée avec avertissement. REVOKE PUBLIC, anon et authenticated. Source : 20261221090000_activation_etablissement_annoncee.sql',
       pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE p.oid = 'private.fn_trg_annoncer_decision_etablissement()'::pg_catalog.regprocedure
ON CONFLICT (signature) DO UPDATE
SET categorie = EXCLUDED.categorie, definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification, recense_le = EXCLUDED.recense_le;

INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT 'private.fn_trg_signaler_dossier_etablissement_complet()', 'SERVICE_ONLY_REVOQUE', pg_catalog.md5(p.prosrc),
       'Fonction de déclencheur AFTER UPDATE sur public.etablissements : dossier entré dans l''état complet et en attente de vérification, une notification SYSTEM par administrateur ayant le groupe Utilisateurs, sans donnée de l''établissement ; erreur avalée avec avertissement. REVOKE PUBLIC, anon et authenticated. Source : 20261221090000_activation_etablissement_annoncee.sql',
       pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE p.oid = 'private.fn_trg_signaler_dossier_etablissement_complet()'::pg_catalog.regprocedure
ON CONFLICT (signature) DO UPDATE
SET categorie = EXCLUDED.categorie, definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification, recense_le = EXCLUDED.recense_le;

-- ── 6. Postconditions ────────────────────────────────────────────────────────
DO $activation_postcondition$
DECLARE
  r record;
  p record;
BEGIN
  SELECT * INTO p FROM pg_catalog.pg_proc
   WHERE oid = pg_catalog.to_regprocedure('private.fn_etablissement_peut_publier(uuid)');
  IF NOT FOUND OR p.prosecdef OR p.provolatile <> 's'
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
     OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'ACTIVATION_POSTCONDITION : private.fn_etablissement_peut_publier(uuid) : attributs ou droits inattendus';
  END IF;

  FOR r IN SELECT * FROM (VALUES
    ('private.fn_trg_annoncer_decision_etablissement()', 'trg_zz_annoncer_decision_etablissement'),
    ('private.fn_trg_signaler_dossier_etablissement_complet()', 'trg_zz_signaler_dossier_etablissement_complet')
  ) AS v(signature, declencheur)
  LOOP
    SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure(r.signature);
    IF NOT FOUND OR NOT p.prosecdef
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
       OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
       OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'ACTIVATION_POSTCONDITION : % : attributs ou droits inattendus', r.signature;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                    WHERE t.tgrelid = 'public.etablissements'::regclass AND t.tgname = r.declencheur
                      AND t.tgfoid = p.oid AND NOT t.tgisinternal AND t.tgenabled = 'O') THEN
      RAISE EXCEPTION 'ACTIVATION_POSTCONDITION : déclencheur % absent ou désactivé', r.declencheur;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i
                    WHERE i.signature = r.signature AND i.categorie = 'SERVICE_ONLY_REVOQUE'
                      AND i.definition_md5 = pg_catalog.md5(p.prosrc)) THEN
      RAISE EXCEPTION 'ACTIVATION_POSTCONDITION : % : inventaire SECURITY DEFINER non à jour', r.signature;
    END IF;
  END LOOP;
END;
$activation_postcondition$;
