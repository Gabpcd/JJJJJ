-- B9 : dernières écritures directes des clients dans public.notifications.
--
-- Constats (production relue en lecture seule le 10/12/2026, définitions LIVE) :
--
-- 1. authenticated n'a aucun droit INSERT sur public.notifications, ni sur la table ni
--    sur une colonne (relacl : authenticated=rwd ; has_column_privilege INSERT faux pour
--    les seize colonnes). La politique pol_notif_insert existe mais ne s'évalue jamais.
--    Depuis #1206 (20261128150000), fn_creer_notification n'est plus exécutable par un
--    compte. Deux parcours du web écrivaient encore la ligne eux-mêmes, donc en vain :
--
--    a. BlocContratTravailMission.tsx, premier dépôt du contrat de travail par
--       l'établissement : insertion directe (42501), erreur non lue, et le type envoyé
--       (CONTRAT_GENERE) est absent de notifications_type_check. Le soignant ne recevait
--       aucune notification dans l'application ; l'écran annonçait « Le soignant a été
--       notifié ». Aucun déclencheur ne prenait le relais (contrats_travail_missions ne
--       porte que trg_p0_rbac_contrats_travail).
--       Correctif : déclencheur AFTER INSERT sur contrats_travail_missions. Le dépôt et sa
--       notification sont une seule transaction, quel que soit le client (web, natif,
--       ancienne version) ; fn_uploader_contrat_travail_mission (md5 vérifié au préflight)
--       insère au premier dépôt et met à jour au remplacement : un remplacement ne notifie
--       pas, comme l'écran. Le destinataire est lu sur la mission, jamais sur la ligne
--       insérée : la politique ctm_insert laisse un établissement insérer une ligne à son
--       nom avec un soignant ou une mission quelconques ; une ligne qui ne correspond pas
--       à la mission (établissement ou soignant assigné différents) ne notifie personne.
--       Texte et lien repris mot pour mot de l'écran (aucun nouveau texte).
--       Type : CONTRAT_TRAVAIL_DEPOSE, ajouté à notifications_type_check. C'est le nom de
--       l'événement dans l'enum type_evenement_notification (préférences), dans la table
--       d'icônes du web et dans le gabarit d'email ; les clients lisent le type comme un
--       texte libre (web : icône par défaut ; iOS : String).
--
--    b. AdminImpayees.tsx, relance d'une facture impayée : après l'email, insertion directe
--       de la notification MESSAGE_ADMIN qui sert aussi de journal des relances (42501) ;
--       l'écran annonçait un envoi partiel et le compteur de relances restait à zéro.
--       Correctif : public.fn_admin_notifier_relance_facture(uuid). est_admin() ; facture
--       de commission relançable selon les règles de l'écran (FACTURE, EMISE ou EN_RETARD,
--       échéance passée au jour civil de Paris, ou EN_RETARD sans échéance, net à payer
--       positif, aucun rapprochement de paiement requis) ; destinataire : l'établissement
--       de la facture, non supprimé ; titre, corps (numéro, net dû, jours de retard) et
--       lien calculés ici. email_envoye n'est pas posé : le serveur n'atteste pas un envoi
--       qu'il n'a pas fait (preuve de l'envoi : emails_envoyes) et aucune fonction ne lit
--       ce champ sur notifications.
--
-- 2. Écritures directes qui restent, bornées par le serveur et hors de cette migration :
--    le destinataire marque sa notification lue (UPDATE ; pol_notif_update, et les
--    déclencheurs fn_protect_notification_update et dec_proteger_contenu_notification
--    refusent tout autre champ que lue et lue_le ; contrat partagé avec l'app iOS) ;
--    « Supprimer les lues » de PageNotifications.tsx (DELETE ; pol_notif_delete ne laisse
--    passer que est_admin(), les autres comptes ne suppriment aucune ligne : écart connu,
--    docs/mobile-swift/PARITE_SOIGNANT.md, suivi à part). Aucune ne crée de notification.
--
-- fn_creer_notification : corps LIVE inchangé (md5 vérifié), aucun droit rendu à un compte.
-- Contrôles : tests/security/notifications-ecritures-serveur-b9.test.sql (staging, ROLLBACK ;
-- même suite sur PostgreSQL 17 et PGlite par tests/postgres/notifications-ecritures-serveur-b9.pg17.mjs,
-- qui reproduit d'abord les deux refus sur le schéma d'avant), garde statique
-- tests/node/notifications-ecritures-serveur-b9.node.mjs.
-- B9 (GRANT + SECURITY DEFINER) : go écrit de Gabrielle du 24/11/2026.
-- Aucun BEGIN/COMMIT : la CLI ou le banc appelant possède la transaction.
SET LOCAL lock_timeout = '5s';

-- ── 0. Préflight fail-closed ────────────────────────────────────────────────
DO $b9_ecritures_avant$
DECLARE
  v_attendu record;
  v_proc record;
  v_types_attendus CONSTANT text[] := ARRAY[
    'CANDIDATURE_ACCEPTEE', 'CANDIDATURE_REFUSEE', 'CANDIDATURE_PROPOSEE', 'CANDIDATURE_RECUE',
    'MISSION_ACCEPTEE', 'MISSION_ANNULEE', 'MISSION_TERMINEE', 'MISSION_URGENTE', 'MISSION_NON_POURVUE',
    'MISSION_ASSIGNEE', 'MISSION_A_POURVOIR', 'CONTRAT_A_SIGNER', 'CONTRAT_SIGNE', 'FACTURE_EMISE',
    'FACTURE_PAYEE', 'DOCUMENT_EXPIRANT', 'RAPPEL_DOCUMENTS', 'DOCUMENT_VERIFIE', 'DOCUMENT_REJETE',
    'MESSAGE_RECU', 'MESSAGE_ADMIN', 'POINTAGE_ARRIVEE', 'POINTAGE_DEPART', 'EVALUATION_RECUE',
    'PARRAINAGE', 'CREDIT_PARRAINAGE', 'PARRAINAGE_PRIME_VERSEE', 'RAPPEL_MISSION', 'RAPPEL_CANDIDATURES',
    'POOL_URGENCE', 'POOL_URGENCE_ACCEPTATION', 'SYSTEM', 'LITIGE_OUVERT', 'LITIGE_REPONSE', 'LITIGE_RESOLU',
    'LITIGE_MEDIATION', 'LITIGE_RESOLU_AJUSTE', 'LITIGE_ESCALADE_ADMIN', 'LITIGE_MEDIATION_PRIORITAIRE',
    'LITIGE_RAPPEL_J1', 'LITIGE_RAPPEL_J3', 'LITIGE_RAPPEL_J5', 'CHORUS_DEPOSEE', 'CHORUS_MISE_A_DISPOSITION',
    'CHORUS_PAIEMENT_EN_COURS', 'CHORUS_PAIEMENT_COMPTABILISE', 'CHORUS_REJETEE', 'FAVORI_NOUVELLE_MISSION',
    'AVOIR_EMIS', 'COMMISSION_AJUSTEE', 'REMBOURSEMENT_MANUEL_A_FAIRE', 'REMBOURSEMENT_CONFIRME',
    'MATCHING_SUPER_LIKE', 'FAVORI_MISSION_EXPIRE', 'RAPPEL_VALIDATION_PRESENCE', 'CONTESTATION_PRESENCE',
    'PRESENCE_VALIDEE'];
  v_types_live text[];
BEGIN
  FOR v_attendu IN
    SELECT * FROM (VALUES
      ('public.fn_creer_notification(uuid,text,text,text,text,text,text,uuid)', 'bc337810f500768fed6748fac74265e8'),
      ('public.fn_uploader_contrat_travail_mission(uuid,text,text,bigint)', '635242c48d4ce5ec9da8a9288671dfb1')
    ) AS t(signature, empreinte)
  LOOP
    SELECT p.prosrc, p.prosecdef, p.proconfig, pg_catalog.pg_get_userbyid(p.proowner) AS proprietaire
      INTO v_proc
      FROM pg_catalog.pg_proc p
     WHERE p.oid = pg_catalog.to_regprocedure(v_attendu.signature);
    IF NOT FOUND
      OR pg_catalog.md5(v_proc.prosrc) IS DISTINCT FROM v_attendu.empreinte
      OR v_proc.prosecdef IS NOT TRUE
      OR v_proc.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
      OR v_proc.proprietaire IS DISTINCT FROM 'postgres'
    THEN
      RAISE EXCEPTION 'B9_ECRITURES_SOURCE_DIVERGENTE : % en base (md5 %) ne correspond plus au corps LIVE relu le 10/12/2026 (md5 %). Migration refusée : repartir de la définition LIVE (CLAUDE.md, garde-fous 9.0 n°2).',
        v_attendu.signature, COALESCE(pg_catalog.md5(v_proc.prosrc), 'fonction absente'), v_attendu.empreinte;
    END IF;
  END LOOP;

  -- La primitive reste fermée aux comptes (#1206) ; les deux écritures serveur ne la rouvrent pas.
  IF pg_catalog.has_function_privilege('authenticated', 'public.fn_creer_notification(uuid,text,text,text,text,text,text,uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.fn_creer_notification(uuid,text,text,text,text,text,text,uuid)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'B9_ECRITURES_PRIMITIVE_OUVERTE : fn_creer_notification est exécutable par un compte ; appliquer 20261128150000 d''abord.';
  END IF;

  IF pg_catalog.to_regprocedure('public.est_admin()') IS NULL
     OR pg_catalog.to_regclass('public.contrats_travail_missions') IS NULL
     OR pg_catalog.to_regclass('public.factures') IS NULL
     OR pg_catalog.to_regclass('private.security_definer_inventory') IS NULL
     OR pg_catalog.to_regprocedure('public.dec_notifier_depot_contrat_travail()') IS NOT NULL
     OR pg_catalog.to_regprocedure('public.fn_admin_notifier_relance_facture(uuid)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                 WHERE t.tgrelid = 'public.contrats_travail_missions'::pg_catalog.regclass
                   AND NOT t.tgisinternal
                   AND t.tgname <> 'trg_p0_rbac_contrats_travail')
  THEN
    RAISE EXCEPTION 'B9_ECRITURES_CATALOGUE_DIVERGENT : helpers absents, objets de remplacement déjà présents, ou autre déclencheur sur contrats_travail_missions.';
  END IF;

  -- Types autorisés : ceux relus en production, ni plus ni moins. Un type ajouté entre-temps
  -- par une autre migration ne doit pas disparaître en silence.
  SELECT pg_catalog.array_agg(m.capture[1] ORDER BY m.rang)
    INTO v_types_live
    FROM pg_catalog.pg_constraint c
    CROSS JOIN LATERAL pg_catalog.regexp_matches(pg_catalog.pg_get_constraintdef(c.oid), '''([A-Z0-9_]+)''::text', 'g')
      WITH ORDINALITY AS m(capture, rang)
   WHERE c.conrelid = 'public.notifications'::pg_catalog.regclass
     AND c.conname = 'notifications_type_check'
     AND c.contype = 'c'
     AND c.convalidated;
  IF v_types_live IS DISTINCT FROM v_types_attendus THEN
    RAISE EXCEPTION 'B9_ECRITURES_TYPES_DIVERGENTS : notifications_type_check ne porte plus la liste relue le 10/12/2026 (% types en base, % attendus).',
      COALESCE(pg_catalog.array_length(v_types_live, 1), 0), pg_catalog.array_length(v_types_attendus, 1);
  END IF;
END
$b9_ecritures_avant$;

-- ── 1. Type CONTRAT_TRAVAIL_DEPOSE ──────────────────────────────────────────
-- Liste LIVE (pg_get_constraintdef relu le 10/12/2026) et un type ajouté en dernier.
ALTER TABLE public.notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (type = ANY (ARRAY[
    'CANDIDATURE_ACCEPTEE'::text, 'CANDIDATURE_REFUSEE'::text, 'CANDIDATURE_PROPOSEE'::text, 'CANDIDATURE_RECUE'::text,
    'MISSION_ACCEPTEE'::text, 'MISSION_ANNULEE'::text, 'MISSION_TERMINEE'::text, 'MISSION_URGENTE'::text, 'MISSION_NON_POURVUE'::text,
    'MISSION_ASSIGNEE'::text, 'MISSION_A_POURVOIR'::text, 'CONTRAT_A_SIGNER'::text, 'CONTRAT_SIGNE'::text, 'FACTURE_EMISE'::text,
    'FACTURE_PAYEE'::text, 'DOCUMENT_EXPIRANT'::text, 'RAPPEL_DOCUMENTS'::text, 'DOCUMENT_VERIFIE'::text, 'DOCUMENT_REJETE'::text,
    'MESSAGE_RECU'::text, 'MESSAGE_ADMIN'::text, 'POINTAGE_ARRIVEE'::text, 'POINTAGE_DEPART'::text, 'EVALUATION_RECUE'::text,
    'PARRAINAGE'::text, 'CREDIT_PARRAINAGE'::text, 'PARRAINAGE_PRIME_VERSEE'::text, 'RAPPEL_MISSION'::text, 'RAPPEL_CANDIDATURES'::text,
    'POOL_URGENCE'::text, 'POOL_URGENCE_ACCEPTATION'::text, 'SYSTEM'::text, 'LITIGE_OUVERT'::text, 'LITIGE_REPONSE'::text, 'LITIGE_RESOLU'::text,
    'LITIGE_MEDIATION'::text, 'LITIGE_RESOLU_AJUSTE'::text, 'LITIGE_ESCALADE_ADMIN'::text, 'LITIGE_MEDIATION_PRIORITAIRE'::text,
    'LITIGE_RAPPEL_J1'::text, 'LITIGE_RAPPEL_J3'::text, 'LITIGE_RAPPEL_J5'::text, 'CHORUS_DEPOSEE'::text, 'CHORUS_MISE_A_DISPOSITION'::text,
    'CHORUS_PAIEMENT_EN_COURS'::text, 'CHORUS_PAIEMENT_COMPTABILISE'::text, 'CHORUS_REJETEE'::text, 'FAVORI_NOUVELLE_MISSION'::text,
    'AVOIR_EMIS'::text, 'COMMISSION_AJUSTEE'::text, 'REMBOURSEMENT_MANUEL_A_FAIRE'::text, 'REMBOURSEMENT_CONFIRME'::text,
    'MATCHING_SUPER_LIKE'::text, 'FAVORI_MISSION_EXPIRE'::text, 'RAPPEL_VALIDATION_PRESENCE'::text, 'CONTESTATION_PRESENCE'::text,
    'PRESENCE_VALIDEE'::text, 'CONTRAT_TRAVAIL_DEPOSE'::text]));

-- ── 2. Dépôt du contrat de travail : notification du soignant, côté serveur ──
-- Remplace l'insertion directe de BlocContratTravailMission.tsx. Fonction de déclencheur
-- (aucun compte ne l'appelle) : SECURITY DEFINER du propriétaire postgres, qui seul exécute
-- fn_creer_notification. Aucune exception avalée : un dépôt sans notification n'existe pas.
CREATE FUNCTION public.dec_notifier_depot_contrat_travail()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $dec_notifier_depot_contrat_travail$
DECLARE
  v_mission record;
BEGIN
  -- Destinataire lu sur la mission : la ligne insérée peut venir d'un client (ctm_insert).
  SELECT m.soignant_assigne_id, m.etablissement_id
    INTO v_mission
    FROM public.missions m
   WHERE m.id = NEW.mission_id;
  IF NOT FOUND
     OR v_mission.soignant_assigne_id IS NULL
     OR v_mission.etablissement_id IS DISTINCT FROM NEW.etablissement_id
     OR v_mission.soignant_assigne_id IS DISTINCT FROM NEW.soignant_id
  THEN
    RETURN NEW;
  END IF;

  PERFORM public.fn_creer_notification(
    v_mission.soignant_assigne_id, 'SOIGNANT', 'CONTRAT_TRAVAIL_DEPOSE',
    'Contrat de travail déposé',
    'Votre établissement a déposé votre contrat de travail pour cette mission.',
    '/soignant/missions/' || NEW.mission_id::text, 'mission', NEW.mission_id
  );
  RETURN NEW;
END;
$dec_notifier_depot_contrat_travail$;

REVOKE ALL ON FUNCTION public.dec_notifier_depot_contrat_travail() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dec_notifier_depot_contrat_travail() FROM anon;
REVOKE ALL ON FUNCTION public.dec_notifier_depot_contrat_travail() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.dec_notifier_depot_contrat_travail() TO service_role;

CREATE TRIGGER trg_notifier_depot_contrat_travail
  AFTER INSERT ON public.contrats_travail_missions
  FOR EACH ROW EXECUTE FUNCTION public.dec_notifier_depot_contrat_travail();

-- ── 3. Relance d'une facture impayée : notification de l'établissement ──────
-- Remplace l'insertion directe d'AdminImpayees.tsx. Même autorisation que
-- fn_admin_marquer_facture_en_retard (est_admin()) ; règles de relance de l'écran
-- (src/lib/adminInvoiceAccounting.ts, estFactureRelancable) relues ici, fermées sur NULL ;
-- titre, corps et lien repris de l'écran, montant et retard calculés par le serveur
-- (montant au format de l'écran : espace fine insécable des milliers, virgule, espace
-- insécable avant le symbole).
CREATE FUNCTION public.fn_admin_notifier_relance_facture(p_facture_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn_admin_notifier_relance_facture$
DECLARE
  v_facture record;
  v_aujourdhui date := (pg_catalog.now() AT TIME ZONE 'Europe/Paris')::date;
  v_relancable boolean;
  v_montant text;
  v_jours integer;
BEGIN
  IF NOT public.est_admin() THEN
    RAISE EXCEPTION 'Accès réservé aux administrateurs' USING ERRCODE = '42501';
  END IF;

  SELECT f.numero_facture, f.etablissement_id, f.type_document, f.statut, f.date_echeance,
         f.montant_a_payer, f.rapprochement_paiement_requis
    INTO v_facture
    FROM public.factures f
    JOIN public.etablissements e ON e.id = f.etablissement_id AND e.supprime_le IS NULL
   WHERE f.id = p_facture_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Facture introuvable' USING ERRCODE = 'P0002';
  END IF;

  v_relancable := COALESCE(
        v_facture.type_document = 'FACTURE'
    AND v_facture.statut IN ('EMISE', 'EN_RETARD')
    AND v_facture.rapprochement_paiement_requis IS FALSE
    AND v_facture.montant_a_payer > 0
    AND NULLIF(pg_catalog.btrim(v_facture.numero_facture), '') IS NOT NULL
    AND (v_facture.date_echeance < v_aujourdhui
         OR (v_facture.date_echeance IS NULL AND v_facture.statut = 'EN_RETARD')),
    false);
  IF NOT v_relancable THEN
    RAISE EXCEPTION 'Facture non relançable : échéance non dépassée, document soldé, annulé ou en attente de rapprochement' USING ERRCODE = '22023';
  END IF;

  v_montant := pg_catalog.translate(pg_catalog.to_char(v_facture.montant_a_payer, 'FM999,999,990.00'),
                                    ',.', pg_catalog.chr(8239) || ',')
               || pg_catalog.chr(160) || '€';
  v_jours := COALESCE(GREATEST(v_aujourdhui - v_facture.date_echeance, 0), 0);

  RETURN public.fn_creer_notification(
    v_facture.etablissement_id, 'ETABLISSEMENT', 'MESSAGE_ADMIN',
    'Relance facture ' || v_facture.numero_facture,
    'Rappel : facture ' || v_facture.numero_facture || ', net dû ' || v_montant
      || ', en retard de ' || v_jours::text || ' jour(s).',
    '/etablissement/facturation', 'facture', p_facture_id
  );
END;
$fn_admin_notifier_relance_facture$;

REVOKE ALL ON FUNCTION public.fn_admin_notifier_relance_facture(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_admin_notifier_relance_facture(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.fn_admin_notifier_relance_facture(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_admin_notifier_relance_facture(uuid) TO service_role;

-- ── 4. Inventaire SECURITY DEFINER ─────────────────────────────────────────
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT v.signature, v.categorie, pg_catalog.md5(p.prosrc), v.justification, pg_catalog.now()
  FROM (VALUES
    ('dec_notifier_depot_contrat_travail()', 'SERVICE_ONLY_REVOQUE',
     'Déclencheur interne : au premier dépôt du contrat de travail d''une mission, notifie le soignant assigné (lu sur la mission, ligne cohérente seulement), texte et lien posés par le serveur. EXECUTE retiré à PUBLIC, anon et authenticated. Source : 20261210110000_notifications_depot_contrat_et_relance_facture.sql'),
    ('fn_admin_notifier_relance_facture(uuid)', 'ADMIN_EST_ADMIN_VALIDE',
     'Relance d''une facture impayée : est_admin(), facture de commission relançable (échéance passée, net à payer positif, sans rapprochement requis), établissement de la facture non supprimé, texte, montant et lien posés par le serveur. Source : 20261210110000_notifications_depot_contrat_et_relance_facture.sql')
  ) AS v(signature, categorie, justification)
  JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure('public.' || v.signature)
ON CONFLICT (signature) DO UPDATE
SET categorie = EXCLUDED.categorie,
    definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification,
    recense_le = EXCLUDED.recense_le;

-- ── 5. Post-condition ──────────────────────────────────────────────────────
DO $b9_ecritures_apres$
DECLARE
  v_attendu record;
  v_proc record;
  v_colonne text;
BEGIN
  FOR v_attendu IN
    SELECT * FROM (VALUES
      ('public.fn_creer_notification(uuid,text,text,text,text,text,text,uuid)', 'bc337810f500768fed6748fac74265e8', false, false),
      ('public.dec_notifier_depot_contrat_travail()', 'ff5aee79957753561100450e239a8892', false, true),
      ('public.fn_admin_notifier_relance_facture(uuid)', '2126446d802a9f33527ed5883643aec3', true, true)
    ) AS t(signature, empreinte, authenticated, recensee_ici)
  LOOP
    SELECT p.oid, p.prosrc, p.prosecdef, p.proconfig, pg_catalog.pg_get_userbyid(p.proowner) AS proprietaire
      INTO v_proc
      FROM pg_catalog.pg_proc p
     WHERE p.oid = pg_catalog.to_regprocedure(v_attendu.signature);
    IF NOT FOUND
      OR pg_catalog.md5(v_proc.prosrc) IS DISTINCT FROM v_attendu.empreinte
      OR v_proc.prosecdef IS NOT TRUE
      OR v_proc.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
      OR v_proc.proprietaire IS DISTINCT FROM 'postgres'
    THEN
      RAISE EXCEPTION 'B9_ECRITURES_POSTCONDITION : corps ou attributs inattendus pour %.', v_attendu.signature;
    END IF;
    IF pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE') IS DISTINCT FROM v_attendu.authenticated
       OR NOT pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(
                    (SELECT p2.proacl FROM pg_catalog.pg_proc p2 WHERE p2.oid = v_proc.oid),
                    pg_catalog.acldefault('f', (SELECT p3.proowner FROM pg_catalog.pg_proc p3 WHERE p3.oid = v_proc.oid)))) a
                   WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
    THEN
      RAISE EXCEPTION 'B9_ECRITURES_POSTCONDITION : droits EXECUTE inattendus pour %.', v_attendu.signature;
    END IF;
    -- fn_creer_notification : recensée par 20261128150000, non modifiée ici.
    IF v_attendu.recensee_ici
       AND NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i
                        WHERE 'public.' || i.signature = v_attendu.signature
                          AND i.definition_md5 = v_attendu.empreinte) THEN
      RAISE EXCEPTION 'B9_ECRITURES_POSTCONDITION : inventaire SECURITY DEFINER désaligné pour %.', v_attendu.signature;
    END IF;
  END LOOP;

  -- Déclencheur : ligne par ligne, après insertion seulement (tgtype 5 = ROW + INSERT), actif.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.contrats_travail_missions'::pg_catalog.regclass
                    AND t.tgname = 'trg_notifier_depot_contrat_travail'
                    AND t.tgfoid = 'public.dec_notifier_depot_contrat_travail()'::pg_catalog.regprocedure
                    AND t.tgtype = 5
                    AND t.tgenabled = 'O')
  THEN
    RAISE EXCEPTION 'B9_ECRITURES_POSTCONDITION : déclencheur trg_notifier_depot_contrat_travail absent ou inattendu.';
  END IF;

  -- Type ajouté, contrainte validée, aucun type perdu (57 relus + 1).
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
                  WHERE c.conrelid = 'public.notifications'::pg_catalog.regclass
                    AND c.conname = 'notifications_type_check'
                    AND c.contype = 'c'
                    AND c.convalidated
                    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%''PRESENCE_VALIDEE''::text, ''CONTRAT_TRAVAIL_DEPOSE''::text]%'
                    AND (SELECT pg_catalog.count(*)
                           FROM pg_catalog.regexp_matches(pg_catalog.pg_get_constraintdef(c.oid), '''[A-Z0-9_]+''::text', 'g')) = 58)
  THEN
    RAISE EXCEPTION 'B9_ECRITURES_POSTCONDITION : notifications_type_check inattendue.';
  END IF;

  -- Aucun compte n'écrit la ligne lui-même : ni la table, ni une colonne.
  IF pg_catalog.has_table_privilege('authenticated', 'public.notifications', 'INSERT')
     OR pg_catalog.has_table_privilege('anon', 'public.notifications', 'INSERT')
  THEN
    RAISE EXCEPTION 'B9_ECRITURES_POSTCONDITION : INSERT sur notifications accordé à un compte.';
  END IF;
  FOR v_colonne IN
    SELECT a.attname FROM pg_catalog.pg_attribute a
     WHERE a.attrelid = 'public.notifications'::pg_catalog.regclass AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    IF pg_catalog.has_column_privilege('authenticated', 'public.notifications', v_colonne, 'INSERT')
       OR pg_catalog.has_column_privilege('anon', 'public.notifications', v_colonne, 'INSERT') THEN
      RAISE EXCEPTION 'B9_ECRITURES_POSTCONDITION : INSERT sur notifications.% accordé à un compte.', v_colonne;
    END IF;
  END LOOP;
END
$b9_ecritures_apres$;
