-- Activation de l'établissement annoncée (catégorie B9 : SECURITY DEFINER, déclencheurs, droits).
--
-- Trois changements, à partir des définitions LIVE relues en production le 17/12/2026 (lecture seule) :
--
-- 1. Décision sur le dossier annoncée à l'établissement. Quand etablissements.statut_verification
--    passe à VERIFIE ou à REJETE, une notification dans l'application et une demande de push (file
--    externalisation_actions, type PUSH_NOTIF, canal déjà utilisé par les autres annonces) partent vers le
--    compte de l'établissement et ses membres actifs PROPRIETAIRE et ADMIN_GROUPE. Le déclencheur ne part
--    qu'une fois par changement d'état (WHEN OLD IS DISTINCT FROM NEW) : il couvre les quatre écrivains de
--    ces statuts (fn_admin_finaliser_verification_etablissement, fn_admin_valider_etablissement,
--    fn_admin_rejeter_dossier_etablissement, fn_admin_rejeter_etablissement) sans en redéfinir aucun.
--    Types déjà admis par notifications_type_check : DOCUMENT_VERIFIE et DOCUMENT_REJETE (aucun
--    changement de la contrainte). Liens : /etablissement/missions/creer (vérifié),
--    /etablissement/activer (refusé, la page affiche le motif). Le motif n'est ni dans la notification
--    ni dans le push. Aucun e-mail.
--    Le push garde la règle des sources de test de send-push : etablissement_id est transmis, un
--    établissement marqué compte de test ne reçoit donc pas de push (la notification reste).
--
-- 2. Dossier complet signalé aux administrateurs. Avant ce lot, la file existait seulement « en
--    tirage » (page /admin/verification-etablissements, compteur du tableau de bord, file de revue
--    manuelle des échecs de vérification automatique) : rien n'alertait l'équipe quand un établissement
--    finissait son dossier. Quand un dossier devient complet côté établissement — SIRET et FINESS saisis,
--    contrat de service signé, pièce d'identité du représentant déposée, et justificatif de fonction
--    déposé sauf rattachement déjà vérifié — chaque administrateur de fn_list_admin_user_ids() reçoit une
--    notification SYSTEM (type_destinataire ADMIN), une seule fois par dossier (index unique partiel sur
--    destinataire et établissement), sans nom ni donnée de l'établissement : le lien mène à la file.
--    Les comptes de test ne sont pas exclus : avant le lancement, tous les établissements le sont
--    (private.fn_forcer_compte_test_prelaunch). Aucun rattrapage des dossiers déjà complets.
--
-- 3. Nature TVA gardée dans le brouillon de mission. fn_enregistrer_parcours_inscription accepte la clé
--    missionFormulaire.natureTvaPrestation avec la validation du formulaire : chaîne
--    SOIN_THERAPEUTIQUE_EXONERE ou PRESTATION_TAXABLE, absente pour une mission salariée (le formulaire
--    l'efface dans ce cas). Clé facultative : un brouillon partiel reste enregistrable, les anciens
--    brouillons restent lisibles. Le refus passe par l'exception existante « Brouillon de mission
--    invalide. » (aucun nouveau message, six RAISE comme avant). Signature, SECURITY DEFINER,
--    search_path, propriétaire et droits inchangés.
--
-- Définition d'avant et retour arrière : db/activation-etablissement-annoncee/.
-- Preuves : tests/node/activation-etablissement-annoncee.node.mjs,
-- tests/postgres/activation-etablissement-annoncee.pg17.mjs.

-- ── 1. Préflight ─────────────────────────────────────────────────────────────
DO $activation_preflight$
DECLARE
  p record;
  v_def text;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL
     OR pg_catalog.to_regclass('public.etablissements') IS NULL
     OR pg_catalog.to_regclass('public.notifications') IS NULL
     OR pg_catalog.to_regclass('public.externalisation_actions') IS NULL
     OR pg_catalog.to_regclass('public.membres_etablissement') IS NULL
     OR pg_catalog.to_regclass('public.parcours_inscription') IS NULL THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : table ou inventaire absent';
  END IF;
  IF pg_catalog.to_regprocedure('public.fn_list_admin_user_ids()') IS NULL
     OR pg_catalog.to_regprocedure('public.fn_compte_auth_actif()') IS NULL THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : fn_list_admin_user_ids() ou fn_compte_auth_actif() absente';
  END IF;

  -- Colonnes lues par les déclencheurs.
  IF (SELECT count(*) FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.etablissements'::regclass AND NOT a.attisdropped
         AND a.attname IN ('statut_verification', 'supprime_le', 'est_compte_test', 'siret', 'finess',
                           'contrat_service_signe', 'representant_piece_s3_key',
                           'justificatif_fonction_s3_key', 'rattachement_verifie')) <> 9 THEN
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

  -- Fonction redéfinie : corps LIVE relu le 17/12/2026, ou corps de cette migration (rejeu).
  SELECT * INTO p FROM pg_catalog.pg_proc
   WHERE oid = pg_catalog.to_regprocedure('public.fn_enregistrer_parcours_inscription(jsonb)');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : fn_enregistrer_parcours_inscription(jsonb) absente';
  END IF;
  IF pg_catalog.md5(p.prosrc) NOT IN ('264710000d64df17a90ac5ac280ab6e5', '7b0fe478cf5173e369fa31dbb1f41ca1') THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : fn_enregistrer_parcours_inscription différente de la définition LIVE relue (md5 %)', pg_catalog.md5(p.prosrc);
  END IF;
  IF NOT p.prosecdef OR p.provolatile <> 'v'
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public, auth']::text[]
     OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
     OR pg_catalog.format_type(p.prorettype, NULL) <> 'jsonb' THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : fn_enregistrer_parcours_inscription : attributs inattendus';
  END IF;
  IF pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : fn_enregistrer_parcours_inscription : droits inattendus';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM private.security_definer_inventory i
        WHERE i.signature = 'fn_enregistrer_parcours_inscription(jsonb)'
          AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE'
          AND i.definition_md5 IN ('264710000d64df17a90ac5ac280ab6e5', '7b0fe478cf5173e369fa31dbb1f41ca1')) THEN
    RAISE EXCEPTION 'ACTIVATION_PREFLIGHT : inventaire SECURITY DEFINER de fn_enregistrer_parcours_inscription inattendu';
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

-- ── 2. Décision annoncée à l'établissement ───────────────────────────────────
CREATE OR REPLACE FUNCTION private.fn_trg_annoncer_decision_etablissement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_verifie boolean := NEW.statut_verification = 'VERIFIE';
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

  IF v_verifie THEN
    v_type := 'DOCUMENT_VERIFIE';
    v_titre := 'Votre établissement est vérifié';
    v_corps := 'L’équipe Jolene a validé votre dossier. Vous pouvez publier vos missions.';
    v_lien := '/etablissement/missions/creer';
  ELSE
    v_type := 'DOCUMENT_REJETE';
    v_titre := 'Votre dossier doit être complété';
    v_corps := 'L’équipe Jolene n’a pas pu valider votre dossier. Le motif et les éléments à reprendre sont indiqués sur la page d’activation.';
    v_lien := '/etablissement/activer';
  END IF;

  BEGIN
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

-- ── 3. Dossier complet signalé aux administrateurs ───────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS uniq_notif_dossier_etablissement_complet
  ON public.notifications (destinataire_id, id_ressource)
  WHERE type_ressource = 'dossier_etablissement_complet';

CREATE OR REPLACE FUNCTION private.fn_trg_signaler_dossier_etablissement_complet()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.supprime_le IS NOT NULL
     OR COALESCE(NEW.statut_verification, 'EN_ATTENTE') NOT IN ('EN_ATTENTE', 'EN_COURS') THEN
    RETURN NULL;
  END IF;
  BEGIN
    INSERT INTO public.notifications (
      destinataire_id, type_destinataire, type, titre, corps, lien, type_ressource, id_ressource
    )
    SELECT admins.admin_user_id, 'ADMIN', 'SYSTEM',
           'Dossier établissement prêt à vérifier',
           'Un établissement a terminé son dossier (contrat signé, pièces déposées). Il attend la vérification de l’équipe.',
           '/admin/verification-etablissements', 'dossier_etablissement_complet', NEW.id
      FROM public.fn_list_admin_user_ids() AS admins(admin_user_id)
    ON CONFLICT (destinataire_id, id_ressource) WHERE type_ressource = 'dossier_etablissement_complet'
    DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ACTIVATION_DOSSIER_COMPLET_ECHEC : %', SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.fn_trg_signaler_dossier_etablissement_complet() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.fn_trg_signaler_dossier_etablissement_complet() TO service_role;

DROP TRIGGER IF EXISTS trg_zz_signaler_dossier_etablissement_complet ON public.etablissements;
CREATE TRIGGER trg_zz_signaler_dossier_etablissement_complet
  AFTER UPDATE ON public.etablissements
  FOR EACH ROW
  WHEN (
    NEW.supprime_le IS NULL
    AND NEW.siret IS NOT NULL AND NEW.finess IS NOT NULL
    AND NEW.contrat_service_signe IS TRUE
    AND NEW.representant_piece_s3_key IS NOT NULL
    AND (NEW.rattachement_verifie IS TRUE OR NEW.justificatif_fonction_s3_key IS NOT NULL)
    AND NOT (
      OLD.siret IS NOT NULL AND OLD.finess IS NOT NULL
      AND OLD.contrat_service_signe IS TRUE
      AND OLD.representant_piece_s3_key IS NOT NULL
      AND (OLD.rattachement_verifie IS TRUE OR OLD.justificatif_fonction_s3_key IS NOT NULL)
    )
  )
  EXECUTE FUNCTION private.fn_trg_signaler_dossier_etablissement_complet();

-- ── 4. Brouillon : nature TVA gardée ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_enregistrer_parcours_inscription(p_donnees jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE v_parcours public.parcours_inscription;
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_compte_auth_actif() THEN
    RAISE EXCEPTION 'Session invalide.' USING ERRCODE = '42501';
  END IF;
  IF p_donnees IS NULL OR jsonb_typeof(p_donnees) <> 'object' OR octet_length(p_donnees::text) > 32768 THEN
    RAISE EXCEPTION 'Brouillon invalide.' USING ERRCODE = '22023';
  END IF;
  -- Aucun mot de passe, jeton, pièce ni état de vérification dans le brouillon.
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_donnees) k WHERE k NOT IN (
    'profession','prenom','nom','telephone','dateNaissance','typesContrat','rpps','rayon',
    'estSalarieEtablissement','estEtudiant','scolariteFormation','scolariteAnnee',
    'siret','finess','type','rue','ville','codePostal','departement','emailContact',
    'telephoneContact','numeroLicence','missionProfession','missionVille','missionDate',
    'missionDebut','missionFin','missionChoisie','brouillonMission','missionFormulaire'
  )) THEN RAISE EXCEPTION 'Champ non autorisé dans le brouillon.' USING ERRCODE = '22023'; END IF;
  IF p_donnees ? 'missionFormulaire' AND (
    jsonb_typeof(p_donnees->'missionFormulaire') <> 'object'
    OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_donnees->'missionFormulaire') k
      WHERE k NOT IN ('intitule','description','profession','specialite','service',
        'tauxHoraire','estUrgente','niveauUrgence','modeAttribution','contratPreference','creneaux','accepteInternes',
        'natureTvaPrestation'))
    -- Nature TVA : mêmes valeurs que le formulaire, jamais pour une mission salariée.
    OR ((p_donnees->'missionFormulaire') ? 'natureTvaPrestation' AND (
      jsonb_typeof(p_donnees#>'{missionFormulaire,natureTvaPrestation}') IS DISTINCT FROM 'string'
      OR p_donnees#>>'{missionFormulaire,natureTvaPrestation}' NOT IN ('SOIN_THERAPEUTIQUE_EXONERE','PRESTATION_TAXABLE')
      OR p_donnees#>>'{missionFormulaire,contratPreference}' IS NOT DISTINCT FROM 'SALARIE'))
  ) THEN RAISE EXCEPTION 'Brouillon de mission invalide.' USING ERRCODE='22023'; END IF;
  IF (p_donnees->'missionFormulaire') ? 'accepteInternes' AND (
    jsonb_typeof(p_donnees#>'{missionFormulaire,accepteInternes}') IS DISTINCT FROM 'boolean'
    OR (p_donnees#>'{missionFormulaire,accepteInternes}' = 'true'::jsonb
      AND p_donnees#>>'{missionFormulaire,profession}' IS DISTINCT FROM 'MEDECIN')
  ) THEN RAISE EXCEPTION 'Choix des internes invalide dans le brouillon.' USING ERRCODE='22023'; END IF;
  UPDATE public.parcours_inscription SET donnees = donnees || p_donnees, modifie_le = now()
    WHERE user_id = auth.uid() RETURNING * INTO v_parcours;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inscription introuvable.' USING ERRCODE = 'P0002'; END IF;
  RETURN to_jsonb(v_parcours);
END;
$function$;

-- ── 5. Inventaire SECURITY DEFINER ───────────────────────────────────────────
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT 'private.fn_trg_annoncer_decision_etablissement()', 'SERVICE_ONLY_REVOQUE', pg_catalog.md5(p.prosrc),
       'Fonction de déclencheur AFTER UPDATE OF statut_verification sur public.etablissements : à VERIFIE ou REJETE, notification et demande de push (PUSH_NOTIF) au compte et aux membres PROPRIETAIRE/ADMIN_GROUPE ; aucune donnée lue du client ; erreur avalée avec avertissement. REVOKE PUBLIC, anon et authenticated. Source : 20261221090000_activation_etablissement_annoncee.sql',
       pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE p.oid = 'private.fn_trg_annoncer_decision_etablissement()'::pg_catalog.regprocedure
ON CONFLICT (signature) DO UPDATE
SET categorie = EXCLUDED.categorie, definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification, recense_le = EXCLUDED.recense_le;

INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT 'private.fn_trg_signaler_dossier_etablissement_complet()', 'SERVICE_ONLY_REVOQUE', pg_catalog.md5(p.prosrc),
       'Fonction de déclencheur AFTER UPDATE sur public.etablissements : dossier devenu complet, une notification SYSTEM par administrateur et par établissement (index unique partiel), sans donnée de l''établissement. REVOKE PUBLIC, anon et authenticated. Source : 20261221090000_activation_etablissement_annoncee.sql',
       pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE p.oid = 'private.fn_trg_signaler_dossier_etablissement_complet()'::pg_catalog.regprocedure
ON CONFLICT (signature) DO UPDATE
SET categorie = EXCLUDED.categorie, definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification, recense_le = EXCLUDED.recense_le;

-- Catégorie et justification inchangées pour la fonction redéfinie.
UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE i.signature = 'fn_enregistrer_parcours_inscription(jsonb)'
   AND p.oid = 'public.fn_enregistrer_parcours_inscription(jsonb)'::pg_catalog.regprocedure
   AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc);

-- ── 6. Postconditions ────────────────────────────────────────────────────────
DO $activation_postcondition$
DECLARE
  r record;
  p record;
BEGIN
  SELECT * INTO p FROM pg_catalog.pg_proc
   WHERE oid = 'public.fn_enregistrer_parcours_inscription(jsonb)'::pg_catalog.regprocedure;
  IF pg_catalog.md5(p.prosrc) <> '7b0fe478cf5173e369fa31dbb1f41ca1'
     OR NOT p.prosecdef
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public, auth']::text[]
     OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'ACTIVATION_POSTCONDITION : fn_enregistrer_parcours_inscription : corps, attributs ou droits inattendus';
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

  IF NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i
                  WHERE i.signature = 'fn_enregistrer_parcours_inscription(jsonb)'
                    AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE'
                    AND i.definition_md5 = '7b0fe478cf5173e369fa31dbb1f41ca1') THEN
    RAISE EXCEPTION 'ACTIVATION_POSTCONDITION : inventaire de fn_enregistrer_parcours_inscription non à jour';
  END IF;
  IF pg_catalog.to_regclass('public.uniq_notif_dossier_etablissement_complet') IS NULL THEN
    RAISE EXCEPTION 'ACTIVATION_POSTCONDITION : index unique du signalement absent';
  END IF;
END;
$activation_postcondition$;
