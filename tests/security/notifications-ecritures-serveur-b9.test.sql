-- ═══════════════════════════════════════════════════════════════════════════
-- B9 : dernières écritures directes des clients dans public.notifications
-- (migration 20261210110000_notifications_depot_contrat_et_relance_facture).
--
-- ⚠️  JAMAIS EN PROD. Staging CI : job « sql-transaction » de validate-pr.yml,
--     après les migrations candidates, sous SAVEPOINT puis ROLLBACK global ;
--     PostgreSQL 17 éphémère et PGlite : tests/postgres/notifications-ecritures-serveur-b9.pg17.mjs.
--     Vraies routines et vrais déclencheurs ; profils fictifs ; zéro persistance.
--
-- Ce qu'il prouve :
--   A. aucun compte n'insère dans notifications (42501 pour un soignant, un
--      établissement, un administrateur et anon), y compris avec les deux
--      charges utiles qu'envoyait le web ;
--   B. dépôt du contrat de travail (fn_uploader_contrat_travail_mission) :
--      refusé au tiers, sans notification ; l'établissement de la mission crée
--      une seule notification CONTRAT_TRAVAIL_DEPOSE pour le soignant assigné,
--      texte et lien posés par le serveur ; un remplacement n'en crée pas ; une
--      ligne qui ne correspond pas à la mission (autre établissement, autre
--      soignant) est refusée à un compte (42501) et, posée par le serveur, ne
--      notifie personne ; une ligne conforme insérée directement est notifiée ;
--   C. relance d'une facture impayée (fn_admin_notifier_relance_facture) :
--      42501 hors administrateur (soignant, établissement de la facture, autre
--      établissement, sans session, anon), P0002 pour une facture inconnue ou
--      d'un établissement supprimé, 22023 pour une facture non relançable ;
--      sinon une notification MESSAGE_ADMIN à l'établissement de la facture,
--      titre, montant, retard et lien calculés par le serveur, une ligne par
--      relance (journal lu par l'écran) ;
--   D. écritures directes qui restent : le destinataire marque sa notification
--      lue et ne change rien d'autre, un tiers ne la touche pas, un compte non
--      administrateur n'en supprime aucune.
-- ═══════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';
-- Les politiques s'appliquent comme pour un client : le banc PGlite charge le dump dans la
-- même session, et pg_dump y pose row_security = off (toute requête d'un compte sur une
-- table à politiques échouerait alors en 42501 pour cette seule raison).
SET LOCAL row_security = on;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- ── 1. Catalogue candidat ──────────────────────────────────────────────────
DO $b9_catalogue$
DECLARE
  v_attendu record;
  v_def text;
  v_colonne text;
BEGIN
  IF session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'B9_ECRITURES : maintenance isolée requise (postgres)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id::text LIKE 'b9e20000-%')
     OR EXISTS (SELECT 1 FROM public.factures WHERE id::text LIKE 'b9e20000-%')
  THEN RAISE EXCEPTION 'B9_ECRITURES : identifiants de fixture déjà présents'; END IF;

  FOR v_attendu IN
    SELECT * FROM (VALUES
      -- Recensée par 20261128150000 (suite notifications-classement-b9) : corps et droits seulement ici.
      ('public.fn_creer_notification(uuid,text,text,text,text,text,text,uuid)', 'bc337810f500768fed6748fac74265e8', false, NULL),
      ('public.dec_notifier_depot_contrat_travail()', 'ff5aee79957753561100450e239a8892', false, 'SERVICE_ONLY_REVOQUE'),
      ('public.fn_admin_notifier_relance_facture(uuid)', '2126446d802a9f33527ed5883643aec3', true, 'ADMIN_EST_ADMIN_VALIDE')
    ) AS t(signature, empreinte, authenticated, categorie)
  LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(v_attendu.signature)) IS DISTINCT FROM v_attendu.empreinte
       OR (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure(v_attendu.signature)) IS NOT TRUE
       OR (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = to_regprocedure(v_attendu.signature)) IS DISTINCT FROM 'postgres'
       OR has_function_privilege('anon', v_attendu.signature, 'EXECUTE')
       OR has_function_privilege('authenticated', v_attendu.signature, 'EXECUTE') IS DISTINCT FROM v_attendu.authenticated
       OR NOT has_function_privilege('service_role', v_attendu.signature, 'EXECUTE')
       OR (v_attendu.categorie IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i
                            WHERE 'public.' || i.signature = v_attendu.signature
                              AND i.definition_md5 = v_attendu.empreinte
                              AND i.categorie = v_attendu.categorie))
    THEN RAISE EXCEPTION 'B9_ECRITURES 00 : corps, droits ou inventaire inattendus pour %', v_attendu.signature; END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.contrats_travail_missions'::regclass
                    AND t.tgname = 'trg_notifier_depot_contrat_travail'
                    AND t.tgfoid = 'public.dec_notifier_depot_contrat_travail()'::regprocedure
                    AND t.tgtype = 5 AND t.tgenabled = 'O')
  THEN RAISE EXCEPTION 'B9_ECRITURES 00 : déclencheur du dépôt de contrat absent ou inattendu'; END IF;

  SELECT pg_get_constraintdef(c.oid) INTO v_def
    FROM pg_constraint c
   WHERE c.conrelid = 'public.notifications'::regclass AND c.conname = 'notifications_type_check' AND c.convalidated;
  IF v_def IS NULL
     OR strpos(v_def, '''CONTRAT_TRAVAIL_DEPOSE''::text') = 0
     OR strpos(v_def, '''MESSAGE_ADMIN''::text') = 0
     OR strpos(v_def, '''CONTRAT_GENERE''::text') > 0
  THEN RAISE EXCEPTION 'B9_ECRITURES 00 : notifications_type_check inattendue'; END IF;

  IF has_table_privilege('authenticated', 'public.notifications', 'INSERT')
     OR has_table_privilege('anon', 'public.notifications', 'INSERT')
  THEN RAISE EXCEPTION 'B9_ECRITURES 00 : INSERT sur notifications accordé à un compte'; END IF;
  FOR v_colonne IN
    SELECT a.attname FROM pg_attribute a
     WHERE a.attrelid = 'public.notifications'::regclass AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    IF has_column_privilege('authenticated', 'public.notifications', v_colonne, 'INSERT')
       OR has_column_privilege('anon', 'public.notifications', v_colonne, 'INSERT')
    THEN RAISE EXCEPTION 'B9_ECRITURES 00 : INSERT sur notifications.% accordé à un compte', v_colonne; END IF;
  END LOOP;
END
$b9_catalogue$;

-- ── 2. Fixtures (contexte service, SQL Auth direct) ────────────────────────
-- 01 soignant assigné, 02 soignant tiers, 10 administrateur, 20 établissement des
-- missions et des factures, 21 établissement tiers, 22 établissement supprimé.
-- Missions 30 à 33 : établissement 20, soignant 01 assigné.
-- Factures : 40 relançable (échue depuis 12 jours, 1 234,50 €), 41 non échue,
-- 42 échue aujourd'hui, 43 payée, 44 rapprochement requis, 45 EN_RETARD sans
-- échéance (relançable, 0 jour), 46 EMISE sans échéance, 47 avoir, 48 facture
-- complémentaire, 49 relançable mais d'un établissement supprimé.
SELECT set_config('jolene.admin_seed_override_reason', 'Suite B9 écritures notifications : fixtures annulées', true);
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at)
SELECT ('b9e20000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       '00000000-0000-0000-0000-000000000000'::uuid,
       'b9-ecritures-' || n || '@example.invalid', 'authenticated', 'authenticated',
       jsonb_build_object('role', CASE WHEN n <= 2 THEN 'SOIGNANT' WHEN n = 10 THEN 'ADMIN_PLATEFORME'
                                       ELSE 'ADMIN_ETABLISSEMENT' END,
                          'is_test_playwright', true), now()
  FROM unnest(ARRAY[1, 2, 10, 20, 21, 22]) n;

INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test)
VALUES ('b9e20000-0000-4000-8000-000000000001', 'b9-ecritures-1@example.invalid', 'B9Assigne', 'Fixture', 'IDE', 'SALARIE', true),
       ('b9e20000-0000-4000-8000-000000000002', 'b9-ecritures-2@example.invalid', 'B9Tiers', 'Fixture', 'IDE', 'SALARIE', true);

INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test)
SELECT ('b9e20000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       'Fixture B9 écritures ' || n, '9929200000' || lpad(n::text, 4, '0'), 'CLINIQUE_PRIVEE',
       '1 rue du Test', 'Paris', '75001', 'b9-ecritures-' || n || '@example.invalid', true
  FROM unnest(ARRAY[20, 21, 22]) n;

INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('b9e20000-0000-4000-8000-000000000010', 'Fixture', 'Admin', 'b9-ecritures-10@example.invalid', true,
        ARRAY['Dashboard', 'Utilisateurs', 'Missions', 'Litiges & contrats', 'Finances', 'Messagerie',
              'Conformité & Technique', 'Fondateur']::text[]);

INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures,
  taux_horaire_base, statut, soignant_assigne_id, type_contrat_recherche, type_contrat_applique, type_paiement_soignant)
SELECT ('b9e20000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'b9e20000-0000-4000-8000-000000000020',
       'Fixture B9 écritures ' || n, 'IDE', '2035-06-18 09:00:00+02', '2035-06-18 17:00:00+02', 8,
       20, 'TERMINEE', 'b9e20000-0000-4000-8000-000000000001', 'SALARIE', 'SALARIE', 'BULLETIN_PAIE'
  FROM generate_series(30, 33) n;

INSERT INTO public.factures (id, etablissement_id, numero_facture, montant_ht, montant_tva, montant_ttc,
  statut, type_document, date_emission, date_echeance, date_paiement)
SELECT ('b9e20000-0000-4000-8000-' || lpad(f.n::text, 12, '0'))::uuid,
       ('b9e20000-0000-4000-8000-' || lpad(f.etab::text, 12, '0'))::uuid,
       'JOL-' || to_char(now(), 'YYYY') || '-H-B9E20000' || f.n,
       f.ht, f.ttc - f.ht, f.ttc, f.statut, f.type_document, now() - interval '60 days',
       (now() AT TIME ZONE 'Europe/Paris')::date + f.echeance_j,
       CASE WHEN f.statut = 'PAYEE' THEN now() END
  FROM (VALUES
    (40, 20, 1028.75, 1234.50, 'EMISE', 'FACTURE', -12),
    (41, 20, 10.00, 12.00, 'EMISE', 'FACTURE', 5),
    (42, 20, 10.00, 12.00, 'EMISE', 'FACTURE', 0),
    (43, 20, 10.00, 12.00, 'PAYEE', 'FACTURE', -12),
    (44, 20, 10.00, 12.00, 'EMISE', 'FACTURE', -12),
    (45, 20, 10.00, 12.00, 'EN_RETARD', 'FACTURE', NULL),
    (46, 20, 10.00, 12.00, 'EMISE', 'FACTURE', NULL),
    (47, 20, 10.00, 12.00, 'EMISE', 'AVOIR', -12),
    (48, 20, 10.00, 12.00, 'EMISE', 'FACTURE_COMPLEMENTAIRE', -12),
    (49, 22, 10.00, 12.00, 'EMISE', 'FACTURE', -12)
  ) AS f(n, etab, ht, ttc, statut, type_document, echeance_j);
-- Le rapprochement requis ne se pose pas à la création (private.fn_garder_facture_imputation) :
-- signalement serveur, comme le fait le fournisseur de paiement.
UPDATE public.factures SET rapprochement_paiement_requis = true
 WHERE id = 'b9e20000-0000-4000-8000-000000000044';

SELECT set_config('jolene.system_update', 'true', true);
UPDATE public.etablissements SET supprime_le = now() - interval '1 day'
 WHERE id = 'b9e20000-0000-4000-8000-000000000022';
SELECT set_config('jolene.system_update', '', true);
SELECT set_config('jolene.admin_seed_override_reason', '', true);
-- Les créations ci-dessus peuvent avoir notifié les fixtures : état de départ vide.
DELETE FROM public.notifications WHERE destinataire_id::text LIKE 'b9e20000-%';
SELECT set_config('request.jwt.claim.role', '', true);
SELECT set_config('request.jwt.claims', '', true);

DO $b9_fixtures$
BEGIN
  IF (SELECT count(*) FROM public.missions
       WHERE id::text LIKE 'b9e20000-%' AND etablissement_id = 'b9e20000-0000-4000-8000-000000000020'
         AND soignant_assigne_id = 'b9e20000-0000-4000-8000-000000000001') <> 4
     OR (SELECT count(*) FROM public.factures WHERE id::text LIKE 'b9e20000-%') <> 10
     OR (SELECT montant_a_payer FROM public.factures WHERE id = 'b9e20000-0000-4000-8000-000000000040') IS DISTINCT FROM 1234.50
     OR (SELECT rapprochement_paiement_requis FROM public.factures WHERE id = 'b9e20000-0000-4000-8000-000000000044') IS NOT TRUE
     OR (SELECT supprime_le FROM public.etablissements WHERE id = 'b9e20000-0000-4000-8000-000000000022') IS NULL
     OR EXISTS (SELECT 1 FROM public.contrats_travail_missions WHERE mission_id::text LIKE 'b9e20000-%')
     OR EXISTS (SELECT 1 FROM public.notifications WHERE destinataire_id::text LIKE 'b9e20000-%')
  THEN RAISE EXCEPTION 'B9_ECRITURES : fixtures inattendues'; END IF;
END
$b9_fixtures$;

-- ── A. Insertion directe : refusée à tout compte ───────────────────────────
SET LOCAL ROLE authenticated;
DO $b9_a_comptes$
DECLARE
  v_acteur uuid;
  v_etat text;
BEGIN
  FOREACH v_acteur IN ARRAY ARRAY['b9e20000-0000-4000-8000-000000000001', 'b9e20000-0000-4000-8000-000000000020',
                                  'b9e20000-0000-4000-8000-000000000010']::uuid[] LOOP
    PERFORM set_config('request.jwt.claim.sub', v_acteur::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_acteur, 'role', 'authenticated')::text, true);

    -- Notification à soi-même (seul cas que pol_notif_insert laisserait passer avec le droit).
    v_etat := NULL;
    BEGIN
      INSERT INTO public.notifications (destinataire_id, type_destinataire, type, titre, corps)
      VALUES (v_acteur, 'SOIGNANT', 'SYSTEM', 'B9 direct', 'Corps arbitraire');
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE;
    END;
    IF v_etat IS DISTINCT FROM '42501' THEN
      RAISE EXCEPTION 'B9_ECRITURES A1 : insertion directe de % (SQLSTATE %)', v_acteur, COALESCE(v_etat, 'aucun refus');
    END IF;

    -- Charge utile de l'ancien écran de dépôt du contrat de travail.
    v_etat := NULL;
    BEGIN
      INSERT INTO public.notifications (destinataire_id, type_destinataire, type, titre, corps, type_ressource, id_ressource, lien)
      VALUES ('b9e20000-0000-4000-8000-000000000001', 'SOIGNANT', 'CONTRAT_GENERE', 'Contrat de travail déposé',
              'Votre établissement a déposé votre contrat de travail pour cette mission.', 'mission',
              'b9e20000-0000-4000-8000-000000000030', '/soignant/missions/b9e20000-0000-4000-8000-000000000030');
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE;
    END;
    IF v_etat IS DISTINCT FROM '42501' THEN
      RAISE EXCEPTION 'B9_ECRITURES A2 : ancienne écriture du dépôt acceptée pour % (SQLSTATE %)', v_acteur, COALESCE(v_etat, 'aucun refus');
    END IF;

    -- Charge utile de l'ancien écran des relances.
    v_etat := NULL;
    BEGIN
      INSERT INTO public.notifications (destinataire_id, type, type_destinataire, titre, corps, lien, type_ressource,
        id_ressource, email_envoye, email_envoye_le)
      VALUES ('b9e20000-0000-4000-8000-000000000020', 'MESSAGE_ADMIN', 'ETABLISSEMENT', 'Relance facture X',
              'Rappel arbitraire', '/etablissement/facturation', 'facture',
              'b9e20000-0000-4000-8000-000000000040', true, now());
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE;
    END;
    IF v_etat IS DISTINCT FROM '42501' THEN
      RAISE EXCEPTION 'B9_ECRITURES A3 : ancienne écriture de la relance acceptée pour % (SQLSTATE %)', v_acteur, COALESCE(v_etat, 'aucun refus');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$b9_a_comptes$;
RESET ROLE;

SET LOCAL ROLE anon;
DO $b9_a_anon$
DECLARE v_etat text;
BEGIN
  BEGIN
    INSERT INTO public.notifications (destinataire_id, type_destinataire, type, titre, corps)
    VALUES ('b9e20000-0000-4000-8000-000000000001', 'SOIGNANT', 'SYSTEM', 'B9 direct', 'Corps arbitraire');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE;
  END;
  IF v_etat IS DISTINCT FROM '42501' THEN
    RAISE EXCEPTION 'B9_ECRITURES A4 : anon insère une notification (SQLSTATE %)', COALESCE(v_etat, 'aucun refus');
  END IF;
  v_etat := NULL;
  BEGIN
    PERFORM public.fn_admin_notifier_relance_facture('b9e20000-0000-4000-8000-000000000040');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE;
  END;
  IF v_etat IS DISTINCT FROM '42501' THEN
    RAISE EXCEPTION 'B9_ECRITURES C0 : anon relance une facture (SQLSTATE %)', COALESCE(v_etat, 'aucun refus');
  END IF;
END
$b9_a_anon$;
RESET ROLE;

DO $b9_a_effets$
BEGIN
  IF EXISTS (SELECT 1 FROM public.notifications WHERE destinataire_id::text LIKE 'b9e20000-%')
  THEN RAISE EXCEPTION 'B9_ECRITURES A5 : une insertion directe a écrit une notification'; END IF;
END
$b9_a_effets$;

-- ── B. Dépôt du contrat de travail ─────────────────────────────────────────
SET LOCAL ROLE authenticated;
DO $b9_b_depot$
DECLARE
  v_acteur uuid;
  v_resultat jsonb;
  v_etat text;
BEGIN
  -- B1. Tiers : autre établissement, soignant assigné, soignant tiers, appel sans session.
  FOREACH v_acteur IN ARRAY ARRAY['b9e20000-0000-4000-8000-000000000021', 'b9e20000-0000-4000-8000-000000000001',
                                  'b9e20000-0000-4000-8000-000000000002', NULL]::uuid[] LOOP
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_acteur::text, ''), true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_acteur, 'role', 'authenticated')::text, true);
    v_resultat := public.fn_uploader_contrat_travail_mission('b9e20000-0000-4000-8000-000000000030',
      'contrats-travail/b9/tiers.pdf', 'tiers.pdf', 1024);
    IF v_resultat->>'error' IS DISTINCT FROM 'Accès refusé' THEN
      RAISE EXCEPTION 'B9_ECRITURES B1 : dépôt non refusé pour % : %', COALESCE(v_acteur::text, 'sans session'), v_resultat;
    END IF;
  END LOOP;

  -- B2. Établissement de la mission : premier dépôt.
  PERFORM set_config('request.jwt.claim.sub', 'b9e20000-0000-4000-8000-000000000020', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"b9e20000-0000-4000-8000-000000000020","role":"authenticated"}', true);
  v_resultat := public.fn_uploader_contrat_travail_mission('b9e20000-0000-4000-8000-000000000030',
    'contrats-travail/b9/contrat.pdf', 'contrat.pdf', 2048);
  IF v_resultat->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'B9_ECRITURES B2 : dépôt légitime refusé : %', v_resultat;
  END IF;

  -- B3. Remplacement : même mission, autre fichier.
  v_resultat := public.fn_uploader_contrat_travail_mission('b9e20000-0000-4000-8000-000000000030',
    'contrats-travail/b9/contrat-v2.pdf', 'contrat-v2.pdf', 4096);
  IF v_resultat->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'B9_ECRITURES B3 : remplacement refusé : %', v_resultat;
  END IF;

  -- B4. Insertions directes (ctm_insert) : une ligne désigne une mission de l'établissement et son soignant
  -- attribué. 31 : ligne au nom de l'établissement 21 sur une mission de l'établissement 20 ; 32 : établissement
  -- 20, autre soignant ; toutes deux refusées (42501). 33 : ligne conforme, notifiée comme un dépôt par la RPC.
  PERFORM set_config('request.jwt.claim.sub', 'b9e20000-0000-4000-8000-000000000021', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"b9e20000-0000-4000-8000-000000000021","role":"authenticated"}', true);
  v_etat := NULL;
  BEGIN
    INSERT INTO public.contrats_travail_missions (mission_id, etablissement_id, soignant_id, pdf_s3_key, nom_fichier, taille_octets, uploaded_by)
    VALUES ('b9e20000-0000-4000-8000-000000000031', 'b9e20000-0000-4000-8000-000000000021',
            'b9e20000-0000-4000-8000-000000000001', 'contrats-travail/b9/intrus.pdf', 'intrus.pdf', 1, 'b9e20000-0000-4000-8000-000000000021');
  EXCEPTION WHEN insufficient_privilege THEN v_etat := '42501';
  END;
  IF v_etat IS DISTINCT FROM '42501' THEN
    RAISE EXCEPTION 'B9_ECRITURES B4 : ligne d''un autre établissement acceptée';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', 'b9e20000-0000-4000-8000-000000000020', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"b9e20000-0000-4000-8000-000000000020","role":"authenticated"}', true);
  v_etat := NULL;
  BEGIN
    INSERT INTO public.contrats_travail_missions (mission_id, etablissement_id, soignant_id, pdf_s3_key, nom_fichier, taille_octets, uploaded_by)
    VALUES ('b9e20000-0000-4000-8000-000000000032', 'b9e20000-0000-4000-8000-000000000020',
            'b9e20000-0000-4000-8000-000000000002', 'contrats-travail/b9/autre-soignant.pdf', 'autre-soignant.pdf', 1, 'b9e20000-0000-4000-8000-000000000020');
  EXCEPTION WHEN insufficient_privilege THEN v_etat := '42501';
  END;
  IF v_etat IS DISTINCT FROM '42501' THEN
    RAISE EXCEPTION 'B9_ECRITURES B4 : ligne d''un autre soignant acceptée';
  END IF;
  INSERT INTO public.contrats_travail_missions (mission_id, etablissement_id, soignant_id, pdf_s3_key, nom_fichier, taille_octets, uploaded_by)
  VALUES ('b9e20000-0000-4000-8000-000000000033', 'b9e20000-0000-4000-8000-000000000020',
          'b9e20000-0000-4000-8000-000000000001', 'contrats-travail/b9/conforme.pdf', 'conforme.pdf', 1, 'b9e20000-0000-4000-8000-000000000020');
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$b9_b_depot$;
RESET ROLE;

-- B4 bis. Les mêmes lignes non conformes, posées par le serveur (service_role) : aucune notification.
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
INSERT INTO public.contrats_travail_missions (mission_id, etablissement_id, soignant_id, pdf_s3_key, nom_fichier, taille_octets, uploaded_by)
VALUES ('b9e20000-0000-4000-8000-000000000031', 'b9e20000-0000-4000-8000-000000000021',
        'b9e20000-0000-4000-8000-000000000001', 'contrats-travail/b9/intrus.pdf', 'intrus.pdf', 1, 'b9e20000-0000-4000-8000-000000000021'),
       ('b9e20000-0000-4000-8000-000000000032', 'b9e20000-0000-4000-8000-000000000020',
        'b9e20000-0000-4000-8000-000000000002', 'contrats-travail/b9/autre-soignant.pdf', 'autre-soignant.pdf', 1, 'b9e20000-0000-4000-8000-000000000020');
SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', '', true),
  set_config('request.jwt.claims', '', true);

DO $b9_b_effets$
DECLARE
  v_notification record;
BEGIN
  IF (SELECT count(*) FROM public.contrats_travail_missions WHERE mission_id::text LIKE 'b9e20000-%') <> 4
     OR (SELECT pdf_s3_key FROM public.contrats_travail_missions WHERE mission_id = 'b9e20000-0000-4000-8000-000000000030')
        IS DISTINCT FROM 'contrats-travail/b9/contrat-v2.pdf'
  THEN RAISE EXCEPTION 'B9_ECRITURES B5 : lignes de contrat inattendues'; END IF;

  -- Une notification par dépôt conforme (missions 30 et 33), aucune pour le remplacement,
  -- aucune pour les lignes 31 et 32, personne d'autre que le soignant assigné.
  IF (SELECT count(*) FROM public.notifications WHERE destinataire_id::text LIKE 'b9e20000-%') <> 2
     OR (SELECT count(*) FROM public.notifications
          WHERE destinataire_id = 'b9e20000-0000-4000-8000-000000000001' AND type = 'CONTRAT_TRAVAIL_DEPOSE'
            AND id_ressource IN ('b9e20000-0000-4000-8000-000000000030', 'b9e20000-0000-4000-8000-000000000033')) <> 2
  THEN
    RAISE EXCEPTION 'B9_ECRITURES B6 : notifications du dépôt inattendues (%)',
      (SELECT string_agg(destinataire_id::text || ' ' || type || ' ' || COALESCE(id_ressource::text, '-'), ' ; ')
         FROM public.notifications WHERE destinataire_id::text LIKE 'b9e20000-%');
  END IF;

  SELECT * INTO v_notification FROM public.notifications
   WHERE destinataire_id = 'b9e20000-0000-4000-8000-000000000001' AND id_ressource = 'b9e20000-0000-4000-8000-000000000030';
  IF v_notification.type_destinataire IS DISTINCT FROM 'SOIGNANT'
     OR v_notification.type IS DISTINCT FROM 'CONTRAT_TRAVAIL_DEPOSE'
     OR v_notification.titre IS DISTINCT FROM 'Contrat de travail déposé'
     OR v_notification.corps IS DISTINCT FROM 'Votre établissement a déposé votre contrat de travail pour cette mission.'
     OR v_notification.lien IS DISTINCT FROM '/soignant/missions/b9e20000-0000-4000-8000-000000000030'
     OR v_notification.type_ressource IS DISTINCT FROM 'mission'
     OR v_notification.lue IS NOT FALSE
  THEN RAISE EXCEPTION 'B9_ECRITURES B7 : contenu de la notification du dépôt inattendu : %', to_jsonb(v_notification); END IF;
END
$b9_b_effets$;

-- ── C. Relance d'une facture impayée ───────────────────────────────────────
SET LOCAL ROLE authenticated;
DO $b9_c_relance$
DECLARE
  v_acteur uuid;
  v_facture uuid;
  v_etat text;
  v_id uuid;
BEGIN
  -- C1. Hors administrateur : soignant, établissement de la facture, autre établissement, sans session.
  FOREACH v_acteur IN ARRAY ARRAY['b9e20000-0000-4000-8000-000000000001', 'b9e20000-0000-4000-8000-000000000020',
                                  'b9e20000-0000-4000-8000-000000000021', NULL]::uuid[] LOOP
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_acteur::text, ''), true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_acteur, 'role', 'authenticated')::text, true);
    v_etat := NULL;
    BEGIN
      PERFORM public.fn_admin_notifier_relance_facture('b9e20000-0000-4000-8000-000000000040');
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE;
    END;
    IF v_etat IS DISTINCT FROM '42501' THEN
      RAISE EXCEPTION 'B9_ECRITURES C1 : relance par % (SQLSTATE %)', COALESCE(v_acteur::text, 'sans session'), COALESCE(v_etat, 'aucun refus');
    END IF;
  END LOOP;

  -- Administrateur.
  PERFORM set_config('request.jwt.claim.sub', 'b9e20000-0000-4000-8000-000000000010', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"b9e20000-0000-4000-8000-000000000010","role":"authenticated"}', true);

  -- C2. Facture inconnue, identifiant NULL, établissement supprimé : introuvable.
  FOREACH v_facture IN ARRAY ARRAY['b9e20000-0000-4000-8000-000000000099', NULL,
                                   'b9e20000-0000-4000-8000-000000000049']::uuid[] LOOP
    v_etat := NULL;
    BEGIN
      PERFORM public.fn_admin_notifier_relance_facture(v_facture);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE;
    END;
    IF v_etat IS DISTINCT FROM 'P0002' THEN
      RAISE EXCEPTION 'B9_ECRITURES C2 : facture % (SQLSTATE %)', COALESCE(v_facture::text, 'NULL'), COALESCE(v_etat, 'aucun refus');
    END IF;
  END LOOP;

  -- C3. Non relançable : non échue, échue aujourd'hui, payée, rapprochement requis,
  -- EMISE sans échéance, avoir, facture complémentaire.
  FOREACH v_facture IN ARRAY ARRAY['b9e20000-0000-4000-8000-000000000041', 'b9e20000-0000-4000-8000-000000000042',
                                   'b9e20000-0000-4000-8000-000000000043', 'b9e20000-0000-4000-8000-000000000044',
                                   'b9e20000-0000-4000-8000-000000000046', 'b9e20000-0000-4000-8000-000000000047',
                                   'b9e20000-0000-4000-8000-000000000048']::uuid[] LOOP
    v_etat := NULL;
    BEGIN
      PERFORM public.fn_admin_notifier_relance_facture(v_facture);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE;
    END;
    IF v_etat IS DISTINCT FROM '22023' THEN
      RAISE EXCEPTION 'B9_ECRITURES C3 : facture non relançable % (SQLSTATE %)', v_facture, COALESCE(v_etat, 'aucun refus');
    END IF;
  END LOOP;

  -- C4. Relançable : deux relances de la facture 40, une de la facture 45.
  v_id := public.fn_admin_notifier_relance_facture('b9e20000-0000-4000-8000-000000000040');
  IF v_id IS NULL OR public.fn_admin_notifier_relance_facture('b9e20000-0000-4000-8000-000000000040') IS NOT DISTINCT FROM v_id
     OR public.fn_admin_notifier_relance_facture('b9e20000-0000-4000-8000-000000000045') IS NULL
  THEN RAISE EXCEPTION 'B9_ECRITURES C4 : relance légitime sans notification'; END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$b9_c_relance$;
RESET ROLE;

DO $b9_c_effets$
DECLARE
  v_notification record;
BEGIN
  -- Destinataire : l'établissement de la facture, lui seul. Deux lignes pour la facture 40
  -- (journal des relances), une pour la 45, aucune pour les factures refusées.
  IF (SELECT count(*) FROM public.notifications
       WHERE destinataire_id::text LIKE 'b9e20000-%' AND type = 'MESSAGE_ADMIN') <> 3
     OR (SELECT count(*) FROM public.notifications
          WHERE destinataire_id = 'b9e20000-0000-4000-8000-000000000020' AND type = 'MESSAGE_ADMIN'
            AND type_ressource = 'facture' AND id_ressource = 'b9e20000-0000-4000-8000-000000000040') <> 2
     OR (SELECT count(*) FROM public.notifications WHERE destinataire_id::text LIKE 'b9e20000-%') <> 5
  THEN RAISE EXCEPTION 'B9_ECRITURES C5 : notifications de relance inattendues'; END IF;

  FOR v_notification IN
    SELECT n.*, f.numero_facture FROM public.notifications n JOIN public.factures f ON f.id = n.id_ressource
     WHERE n.type = 'MESSAGE_ADMIN' AND n.destinataire_id = 'b9e20000-0000-4000-8000-000000000020'
  LOOP
    IF v_notification.type_destinataire IS DISTINCT FROM 'ETABLISSEMENT'
       OR v_notification.titre IS DISTINCT FROM 'Relance facture ' || v_notification.numero_facture
       OR v_notification.lien IS DISTINCT FROM '/etablissement/facturation'
       OR v_notification.type_ressource IS DISTINCT FROM 'facture'
       OR v_notification.email_envoye IS NOT FALSE
       OR v_notification.lue IS NOT FALSE
       -- Montant au format de l'écran (Intl fr-FR) : U+202F entre les milliers, U+00A0 avant le symbole.
       OR v_notification.corps IS DISTINCT FROM 'Rappel : facture ' || v_notification.numero_facture || ', net dû '
            -- CASE entre parenthèses : PL/pgSQL arrête la condition d'un IF au premier THEN de niveau 0.
            || (CASE v_notification.id_ressource
                  WHEN 'b9e20000-0000-4000-8000-000000000040' THEN '1' || chr(8239) || '234,50' || chr(160) || '€, en retard de 12 jour(s).'
                  ELSE '12,00' || chr(160) || '€, en retard de 0 jour(s).' END)
    THEN RAISE EXCEPTION 'B9_ECRITURES C6 : contenu de la relance inattendu : %', to_jsonb(v_notification); END IF;
  END LOOP;
END
$b9_c_effets$;

-- ── D. Écritures directes qui restent : bornées ────────────────────────────
SET LOCAL ROLE authenticated;
DO $b9_d_bornes$
DECLARE
  v_id uuid;
  v_lignes integer;
  v_etat text;
BEGIN
  -- Tiers : ni lecture ni marquage de la notification d'un autre.
  PERFORM set_config('request.jwt.claim.sub', 'b9e20000-0000-4000-8000-000000000002', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"b9e20000-0000-4000-8000-000000000002","role":"authenticated"}', true);
  UPDATE public.notifications SET lue = true, lue_le = now()
   WHERE destinataire_id = 'b9e20000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS v_lignes = ROW_COUNT;
  IF v_lignes <> 0 THEN RAISE EXCEPTION 'B9_ECRITURES D1 : un tiers marque % notification(s) d''un autre', v_lignes; END IF;

  -- Destinataire : marque lue, ne réécrit pas le contenu, ne supprime pas.
  PERFORM set_config('request.jwt.claim.sub', 'b9e20000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"b9e20000-0000-4000-8000-000000000001","role":"authenticated"}', true);
  SELECT id INTO v_id FROM public.notifications
   WHERE destinataire_id = 'b9e20000-0000-4000-8000-000000000001' AND id_ressource = 'b9e20000-0000-4000-8000-000000000030';
  UPDATE public.notifications SET lue = true, lue_le = now() WHERE id = v_id;
  GET DIAGNOSTICS v_lignes = ROW_COUNT;
  IF v_lignes <> 1 THEN RAISE EXCEPTION 'B9_ECRITURES D2 : le destinataire ne marque pas sa notification lue (% ligne)', v_lignes; END IF;

  BEGIN
    UPDATE public.notifications SET titre = 'Titre réécrit', lien = 'https://exemple.invalid/' WHERE id = v_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE;
  END;
  IF v_etat IS NULL THEN RAISE EXCEPTION 'B9_ECRITURES D3 : le destinataire réécrit le contenu de sa notification'; END IF;

  DELETE FROM public.notifications WHERE destinataire_id = 'b9e20000-0000-4000-8000-000000000001';
  GET DIAGNOSTICS v_lignes = ROW_COUNT;
  IF v_lignes <> 0 THEN RAISE EXCEPTION 'B9_ECRITURES D4 : un compte non administrateur supprime % notification(s)', v_lignes; END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$b9_d_bornes$;
RESET ROLE;

DO $b9_d_effets$
BEGIN
  IF (SELECT count(*) FROM public.notifications
       WHERE destinataire_id = 'b9e20000-0000-4000-8000-000000000001' AND lue AND lue_le IS NOT NULL
         AND titre = 'Contrat de travail déposé' AND lien = '/soignant/missions/b9e20000-0000-4000-8000-000000000030') <> 1
     OR (SELECT count(*) FROM public.notifications
          WHERE destinataire_id = 'b9e20000-0000-4000-8000-000000000001' AND NOT lue) <> 1
  THEN RAISE EXCEPTION 'B9_ECRITURES D5 : état final des notifications du soignant inattendu'; END IF;
END
$b9_d_effets$;

ROLLBACK;
