-- ═══════════════════════════════════════════════════════════════════════════
-- Contrat signé des deux côtés : annulation et rupture enregistrées, pointage sur le contrat du
-- titulaire (migrations du 12/12/2026) :
--   20261212130000_pointage_contrat_du_titulaire : fn_pointer_arrivee et fn_scanner_code_pointage
--     exigent le contrat SIGNE_COMPLET du titulaire actuel, avec leurs messages d'erreur d'origine ;
--   20261212130500_verrou_rappel_dpae_annulation : toute action DPAE_ANNULATION ou DPAE_ANNULATION_NOTIF
--     insérée avec un autre statut que CANCELLED ou DONE est créée CANCELLED, sans condition (aucun
--     paramètre : lever le verrou demande une migration) ;
--   20261212131000_rupture_contrat_signe_enregistree : dec_proteger_signature_contrat ne recalcule
--     plus le statut quand le serveur écrit ANNULE, RUPTURE_SOIGNANT ou RUPTURE_ETAB ;
--     fn_annuler_candidature_soignant lit le contrat avant de libérer la mission ;
--   20261212131500_mes_dpae_contrat_signe_rompu : fn_mes_dpae liste toujours un contrat signé des
--     deux côtés puis annulé ou rompu, sauf s'il existe un contrat plus récent de la même mission et du
--     même soignant qu'elle liste elle-même ; dans ce cas, seulement si une DPAE y a été déclarée.
-- Prérequis : migrations 20261212121000 et 20261212123000 (PR #1236).
--
-- ⚠️  JAMAIS EN PROD. Staging CI : job « sql-transaction » de validate-pr.yml,
--     après les migrations candidates, sous SAVEPOINT puis ROLLBACK global ;
--     PostgreSQL 17 éphémère et PGlite : tests/postgres/rupture-contrat-signe.pg17.mjs.
--     Vraies routines et vrais déclencheurs ; profils fictifs ; zéro persistance.
--
-- Ce qu'il prouve (contrats CDD salariés signés des deux côtés, sauf mention) :
--   A. catalogue : dec_proteger_signature_contrat non SECURITY DEFINER, sans EXECUTE client,
--      branche terminale présente ; fn_pointer_arrivee et fn_scanner_code_pointage filtrent le
--      titulaire, SECURITY DEFINER, EXECUTE authenticated seulement, inventaire à jour ;
--      fn_annuler_candidature_soignant lit le contrat avant la libération ; seule politique UPDATE
--      permissive de contrats_mission : administrateur plateforme ;
--   E. l'établissement annule une mission au contrat signé : RUPTURE_ETAB enregistré, tenu après un
--      UPDATE ultérieur du contrat et de la mission ; DPAE_ANNULATION créée CANCELLED
--      avec le motif du verrou, rien à traiter pour le worker (statu quo d'envoi) ;
--   W. insertions directes (écrivain futur) : DPAE_ANNULATION_NOTIF PENDING ou
--      PROCESSING, DPAE_ANNULATION ERROR ou PENDING_AIFE créées CANCELLED avec le motif ; DONE et
--      CANCELLED laissés tels quels ; un autre type d'action n'est pas touché ;
--   V. verrou inconditionnel : même avec une ligne parametres_systeme dpae_annulation_rappel_actif = 1
--      (ancien interrupteur, retiré), la même annulation, sur un contrat CDD RUPTURE_ETAB de la mission
--      (conditions de l'Edge dispatchDpaeAnnulation réunies), crée la DPAE_ANNULATION CANCELLED avec le
--      motif ; une DPAE_ANNULATION_NOTIF PENDING ou une DPAE_ANNULATION ERROR insérée aussi : une
--      réintroduction d'un interrupteur casse ce cas ;
--   D. « Mes DPAE » du soignant (contrat terminal portant les deux signatures) :
--      (a) rompu avec DPAE déclarée, sans remplaçant : listé, numéro visible ;
--      (b) annulé sans DPAE, sans remplaçant : listé, à confirmer ; de même (D2) après un pointage ;
--      (c) rupture puis réattribution au même soignant, nouveau contrat signé : une seule ligne pour
--          la mission, celle du contrat vivant ;
--      (c bis) même situation, DPAE déclarée sur l'ancien : deux lignes, l'ancienne avec son numéro ;
--      (e) double rupture sans DPAE : une seule ligne, celle du contrat le plus récent ;
--      (d, D2) contrat terminal portant une seule signature, DPAE déclarée : absent ;
--   S. le soignant annule sa candidature acceptée (contrat signé) : RUPTURE_SOIGNANT, DPAE_ANNULATION
--      enfilée une fois ; le soignant annule une mission (fn_annuler_mission_soignant) : ANNULE ;
--   R. réattribution au même soignant après la rupture : nouveau contrat en attente de signatures,
--      l'ancien reste RUPTURE_SOIGNANT ;
--   P. nouveau titulaire sans contrat signé, contrat de l'ancien titulaire resté SIGNE_COMPLET (état
--      antérieur à la correction, reconstitué en contexte système) : pointage refusé par les deux
--      fonctions avec leur message d'origine, rien d'écrit ; même refus en contexte système ;
--   T. titulaire au contrat signé : pointage accepté par fn_pointer_arrivee (code) et par
--      fn_scanner_code_pointage (non-régression : passe aussi avant les migrations) ;
--   C. écriture directe d'un client (soignant, établissement) : aucune ligne atteinte, statut
--      inchangé, ni ajout ni retrait d'un statut terminal (non-régression : RLS, avant comme après) ;
--   Y. contexte système (auth.uid() NULL) : ANNULE écrit tient après un UPDATE ultérieur ; un retour
--      explicite à SIGNE_COMPLET reste possible (inchangé).
-- Les cas E, S, R, P, W, V et Y échouent sans les migrations (banc : constat avant). D est une
-- non-régression : avant, les contrats restaient SIGNE_COMPLET, donc listés ; après 20261212131000, le
-- filtre d'origine de fn_mes_dpae (SIGNE_COMPLET, SIGNE_PARTIEL) les écartait, d'où 20261212131500.
-- ═══════════════════════════════════════════════════════════════════════════
BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';
-- Politiques appliquées comme pour un client (le banc PGlite charge le dump dans la même session,
-- et pg_dump y pose row_security = off).
SET LOCAL row_security = on;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

CREATE FUNCTION pg_temp.rc_sous(p_compte text) RETURNS void LANGUAGE sql AS $rc_sous$
  SELECT set_config('request.jwt.claim.role', CASE WHEN p_compte = '' THEN 'service_role' ELSE 'authenticated' END, true),
         set_config('request.jwt.claim.sub', p_compte, true),
         set_config('request.jwt.claims', CASE WHEN p_compte = '' THEN '{"role":"service_role"}'
           ELSE '{"sub":"' || p_compte || '","role":"authenticated"}' END, true);
$rc_sous$;
CREATE FUNCTION pg_temp.rc_id(p_n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $rc_id$
  SELECT ('7e9c0000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid;
$rc_id$;
CREATE FUNCTION pg_temp.rc_contrat(p_mission int, p_soignant int) RETURNS uuid LANGUAGE sql STABLE AS $rc_contrat$
  SELECT id FROM public.contrats_mission
   WHERE mission_id = pg_temp.rc_id(p_mission) AND soignant_id = pg_temp.rc_id(p_soignant)
   ORDER BY cree_le, id LIMIT 1;
$rc_contrat$;

-- ── A. Catalogue candidat ──────────────────────────────────────────────────
DO $rc_catalogue$
DECLARE
  v_proteger regprocedure := to_regprocedure('public.dec_proteger_signature_contrat()');
  v_pointer regprocedure := to_regprocedure('public.fn_pointer_arrivee(uuid,numeric,numeric,numeric,text,text,text)');
  v_scanner regprocedure := to_regprocedure('public.fn_scanner_code_pointage(text,jsonb)');
  v_annuler regprocedure := to_regprocedure('public.fn_annuler_candidature_soignant(uuid,text,text,text)');
  v_corps text;
  f regprocedure;
BEGIN
  IF session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'RUPTURE_SIGNE : maintenance isolée requise (postgres)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id::text LIKE '7e9c0000-%')
     OR EXISTS (SELECT 1 FROM public.missions WHERE id::text LIKE '7e9c0000-%')
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE : identifiants de fixture déjà présents'; END IF;
  IF v_proteger IS NULL OR v_pointer IS NULL OR v_scanner IS NULL OR v_annuler IS NULL
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE A1 : fonction absente'; END IF;

  SELECT prosrc INTO v_corps FROM pg_proc WHERE oid = v_proteger;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = v_proteger)
     OR (SELECT proconfig FROM pg_proc WHERE oid = v_proteger) IS DISTINCT FROM ARRAY['search_path=public']
     OR has_function_privilege('anon', v_proteger, 'EXECUTE')
     OR has_function_privilege('authenticated', v_proteger, 'EXECUTE')
     OR strpos(v_corps, 'IF NEW.statut IN (''ANNULE'', ''RUPTURE_SOIGNANT'', ''RUPTURE_ETAB'') THEN') = 0
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t
                     WHERE t.tgrelid = 'public.contrats_mission'::regclass AND NOT t.tgisinternal
                       AND t.tgfoid = v_proteger AND t.tgenabled = 'O' AND t.tgname = 'dec_proteger_signature_contrat')
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE A2 : dec_proteger_signature_contrat inattendue'; END IF;

  FOREACH f IN ARRAY ARRAY[v_pointer, v_scanner, v_annuler] LOOP
    IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = f)
       OR NOT has_function_privilege('authenticated', f, 'EXECUTE')
       OR has_function_privilege('anon', f, 'EXECUTE')
       OR NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i, pg_proc p
                       WHERE p.oid = f AND i.signature = regexp_replace(f::text, '^public\.', '')
                         AND i.definition_md5 = md5(p.prosrc) AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE')
    THEN RAISE EXCEPTION 'RUPTURE_SIGNE A3 : % : SECURITY DEFINER, droits ou inventaire inattendus', f; END IF;
  END LOOP;
  IF (SELECT prosrc FROM pg_proc WHERE oid = v_pointer) !~ 'AND soignant_id = v_mission\.soignant_assigne_id\s+AND statut = ''SIGNE_COMPLET'''
     OR (SELECT prosrc FROM pg_proc WHERE oid = v_scanner) !~ 'AND soignant_id = v_mission\.soignant_assigne_id\s+AND statut = ''SIGNE_COMPLET'''
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE A4 : contrat du titulaire non exigé au pointage'; END IF;
  SELECT prosrc INTO v_corps FROM pg_proc WHERE oid = v_annuler;
  IF strpos(v_corps, 'SELECT * INTO v_contrat FROM public.contrats_mission') = 0
     OR strpos(v_corps, 'SELECT * INTO v_contrat FROM public.contrats_mission') > strpos(v_corps, 'soignant_assigne_id = NULL')
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE A5 : contrat lu après la libération de la mission'; END IF;

  IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.contrats_mission'::regclass)
     OR (SELECT string_agg(polname || '=' || pg_get_expr(polqual, polrelid), ',') FROM pg_policy
          WHERE polrelid = 'public.contrats_mission'::regclass AND polpermissive AND polcmd IN ('w', '*'))
        IS DISTINCT FROM 'pol_contrat_update=est_admin()'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE A6 : écriture client de contrats_mission ouverte'; END IF;

  IF to_regprocedure('public.dec_verrou_rappel_dpae_annulation()') IS NULL
     OR (SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure('public.dec_verrou_rappel_dpae_annulation()'))
     OR has_function_privilege('authenticated', to_regprocedure('public.dec_verrou_rappel_dpae_annulation()'), 'EXECUTE')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t
                     WHERE t.tgrelid = 'public.externalisation_actions'::regclass AND NOT t.tgisinternal
                       AND t.tgname = 'dec_verrou_rappel_dpae_annulation' AND t.tgenabled = 'O')
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.dec_verrou_rappel_dpae_annulation()'))
        IS DISTINCT FROM '84eaf07cad2888fe174907c7b123d73e'
     OR pg_get_triggerdef((SELECT t.oid FROM pg_trigger t WHERE t.tgrelid = 'public.externalisation_actions'::regclass
                             AND t.tgname = 'dec_verrou_rappel_dpae_annulation')) NOT LIKE '%DPAE_ANNULATION_NOTIF%'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE A7 : verrou du rappel DPAE_ANNULATION absent'; END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_mes_dpae()'::regprocedure) IS DISTINCT FROM '46073f37173b2d017e40a28f5ed1d154'
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_mes_dpae()'::regprocedure)
     OR NOT has_function_privilege('authenticated', 'public.fn_mes_dpae()'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_mes_dpae()'::regprocedure, 'EXECUTE')
     OR NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i
                     WHERE i.signature = 'fn_mes_dpae()' AND i.definition_md5 = '46073f37173b2d017e40a28f5ed1d154')
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE A8 : fn_mes_dpae inattendue'; END IF;
END
$rc_catalogue$;

-- ── Fixtures (service) ─────────────────────────────────────────────────────
-- 01 établissement ; 03, 05, 06 et 07 sages-femmes salariées (07 : ancien titulaire de 34).
SELECT set_config('jolene.admin_seed_override_reason', 'Suite rupture contrat signé : fixtures annulées', true);
INSERT INTO public.regles_exercice_profession (profession, types_exercice_autorises)
SELECT 'SAGE_FEMME', ARRAY['SALARIE','LIBERAL']
 WHERE NOT EXISTS (SELECT 1 FROM public.regles_exercice_profession WHERE profession = 'SAGE_FEMME');
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at) VALUES
 ('7e9c0000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000000','banc-rc-etab@example.invalid','authenticated','authenticated','{"role":"ADMIN_ETABLISSEMENT","is_test_playwright":true}',now()),
 ('7e9c0000-0000-4000-8000-000000000003','00000000-0000-0000-0000-000000000000','banc-rc-sal@example.invalid','authenticated','authenticated','{"role":"SOIGNANT","is_test_playwright":true}',now()),
 ('7e9c0000-0000-4000-8000-000000000005','00000000-0000-0000-0000-000000000000','banc-rc-sal2@example.invalid','authenticated','authenticated','{"role":"SOIGNANT","is_test_playwright":true}',now()),
 ('7e9c0000-0000-4000-8000-000000000006','00000000-0000-0000-0000-000000000000','banc-rc-sal3@example.invalid','authenticated','authenticated','{"role":"SOIGNANT","is_test_playwright":true}',now()),
 ('7e9c0000-0000-4000-8000-000000000007','00000000-0000-0000-0000-000000000000','banc-rc-sal4@example.invalid','authenticated','authenticated','{"role":"SOIGNANT","is_test_playwright":true}',now());
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test)
VALUES ('7e9c0000-0000-4000-8000-000000000001','Banc rupture contrat signé','99293120000301','CLINIQUE_PRIVEE','1 rue du Banc','Paris','75001','banc-rc-etab@example.invalid',true);
UPDATE public.etablissements SET mode_paiement_commission = 'SEPA_DEBIT', stripe_sepa_payment_method_id = 'pm_banc_rc',
  stripe_customer_id = 'cus_banc_rc' WHERE id = '7e9c0000-0000-4000-8000-000000000001';
INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test) VALUES
 ('7e9c0000-0000-4000-8000-000000000003','banc-rc-sal@example.invalid','RCBanc','Sal','SAGE_FEMME','SALARIE',true),
 ('7e9c0000-0000-4000-8000-000000000005','banc-rc-sal2@example.invalid','RCBanc','Deux','SAGE_FEMME','SALARIE',true),
 ('7e9c0000-0000-4000-8000-000000000006','banc-rc-sal3@example.invalid','RCBanc','Trois','SAGE_FEMME','SALARIE',true),
 ('7e9c0000-0000-4000-8000-000000000007','banc-rc-sal4@example.invalid','RCBanc','Quatre','SAGE_FEMME','SALARIE',true);
UPDATE public.soignants SET rpps_verifie = true WHERE id::text LIKE '7e9c0000-%';
DO $rc_documents$
DECLARE t text; s uuid;
BEGIN
  FOREACH s IN ARRAY ARRAY['7e9c0000-0000-4000-8000-000000000003', '7e9c0000-0000-4000-8000-000000000005',
                           '7e9c0000-0000-4000-8000-000000000006', '7e9c0000-0000-4000-8000-000000000007']::uuid[] LOOP
    FOR t IN SELECT unnest(enum_range(NULL::public.type_document))::text LOOP
      BEGIN
        INSERT INTO public.documents_soignants (soignant_id, type_document, libelle, s3_cle, nom_fichier, type_mime,
          statut_verification, verifie_le, valide_depuis, valide_jusqua)
        VALUES (s, t::public.type_document, 'banc', 'banc-rc/' || s || '/' || t || '.pdf', t || '.pdf', 'application/pdf',
          'VERIFIE', now(), current_date - 30, current_date + 3650);
      EXCEPTION WHEN OTHERS THEN NULL; -- type refusé par un garde de stockage : sans objet ici
      END;
    END LOOP;
  END LOOP;
END
$rc_documents$;

-- Missions salariées 9 h-17 h à 30 €/h : 30 E, 31 S et R, 32 S (fn_annuler_mission_soignant), 33 Y, 37 V, en août 2035 ;
-- 34 P, 35 T (fn_pointer_arrivee), 36 T (scanner), qui commencent dans cinq minutes (fenêtres de pointage).
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures,
  taux_horaire_base, statut, type_contrat_recherche, est_urgente)
SELECT pg_temp.rc_id(n), '7e9c0000-0000-4000-8000-000000000001', 'Banc rupture ' || n, 'SAGE_FEMME', debut, debut + interval '8 hours',
       8, 30, 'OUVERTE', 'SALARIE', false
  FROM (VALUES (30, '2035-08-01 09:00+02'::timestamptz), (31, '2035-08-02 09:00+02'), (32, '2035-08-03 09:00+02'),
               (33, '2035-08-06 09:00+02'), (37, '2035-08-07 09:00+02'), (34, date_trunc('minute', now()) + interval '5 minutes'),
               (35, date_trunc('minute', now()) + interval '5 minutes'),
               (36, date_trunc('minute', now()) + interval '5 minutes')) AS t(n, debut);
-- Code rotatif unique parmi les missions actives (le scanner retrouve la mission par son code).
DO $rc_codes$
DECLARE n int;
BEGIN
  FOREACH n IN ARRAY ARRAY[34, 36] LOOP
    WHILE EXISTS (SELECT 1 FROM public.missions m, public.missions x
                   WHERE m.id = pg_temp.rc_id(n) AND x.id <> m.id AND x.code_pointage_actif = m.code_pointage_actif) LOOP
      UPDATE public.missions SET code_pointage_actif = lpad(floor(random() * 1000000)::text, 6, '0') WHERE id = pg_temp.rc_id(n);
    END LOOP;
  END LOOP;
END
$rc_codes$;

DO $rc_attributions$
DECLARE
  v_cas record;
  v_r jsonb;
BEGIN
  FOR v_cas IN SELECT * FROM (VALUES (30, 3), (31, 3), (32, 3), (33, 3), (37, 3), (34, 7), (35, 3), (36, 6)) AS t(n, s) LOOP
    v_r := public.fn_finaliser_attribution_mission(pg_temp.rc_id(v_cas.n), pg_temp.rc_id(v_cas.s), 'SALARIE');
    IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'RUPTURE_SIGNE 00 : attribution % : %', v_cas.n, v_r;
    END IF;
  END LOOP;
END
$rc_attributions$;
-- Contrats signés des deux côtés (écriture de service, comme le font les suites de signature).
UPDATE public.contrats_mission
   SET statut = 'SIGNE_COMPLET', signature_soignant = true, signature_soignant_le = now(),
       signature_etablissement = true, signature_etablissement_le = now(), modifie_le = now()
 WHERE mission_id IN (SELECT pg_temp.rc_id(n) FROM unnest(ARRAY[30, 31, 32, 33, 34, 35, 36, 37]) AS n);
-- DPAE déclarée et numéro saisi sur le contrat de 30 (D : le soignant garde la vue du numéro après la rupture).
UPDATE public.contrats_mission
   SET dpae_effectuee = true, dpae_numero = 'BANCRC0001', dpae_effectuee_le = now(), modifie_le = now()
 WHERE id = pg_temp.rc_contrat(30, 3);
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, acceptee_a, type_contrat_choisi)
VALUES (pg_temp.rc_id(131), pg_temp.rc_id(31), pg_temp.rc_id(3), 'ACCEPTEE', now() - interval '2 days', 'SALARIE');
DO $rc_signes$
BEGIN
  IF (SELECT count(*) FROM public.contrats_mission
       WHERE mission_id::text LIKE '7e9c0000-%' AND statut = 'SIGNE_COMPLET' AND type_contrat = 'CDD') <> 8
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE 01 : contrats signés attendus : %',
    (SELECT jsonb_agg(jsonb_build_object('m', right(mission_id::text, 2), 's', statut, 't', type_contrat))
       FROM public.contrats_mission WHERE mission_id::text LIKE '7e9c0000-%'); END IF;
END
$rc_signes$;

-- P (mise en place) : 34 passe de 07 à 05. Le contrat signé de 07, annulé à sa libération, est remis à SIGNE_COMPLET
-- en contexte système : état d'un contrat d'ancien titulaire avant la correction (ou après un empêchement impérieux).
UPDATE public.missions SET statut = 'OUVERTE', soignant_assigne_id = NULL, modifie_le = now() WHERE id = pg_temp.rc_id(34);
UPDATE public.contrats_mission SET statut = 'SIGNE_COMPLET', modifie_le = now() WHERE id = pg_temp.rc_contrat(34, 7);
DO $rc_reattribution_34$
DECLARE
  v_r jsonb;
BEGIN
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rc_id(34), pg_temp.rc_id(5), 'SALARIE');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'RUPTURE_SIGNE P0 : %', v_r; END IF;
  IF (SELECT statut FROM public.contrats_mission WHERE id = pg_temp.rc_contrat(34, 7)) IS DISTINCT FROM 'SIGNE_COMPLET'
     OR (SELECT statut FROM public.contrats_mission WHERE id = pg_temp.rc_contrat(34, 5)) IS DISTINCT FROM 'EN_ATTENTE_SIGNATURES'
     OR NOT EXISTS (SELECT 1 FROM public.missions WHERE id = pg_temp.rc_id(34) AND statut = 'ASSIGNEE'
                      AND soignant_assigne_id = pg_temp.rc_id(5))
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE P0 : mise en place inattendue'; END IF;
END
$rc_reattribution_34$;
SELECT set_config('jolene.admin_seed_override_reason', '', true);

-- ── C. Écritures directes des clients : aucune ligne atteinte ──────────────
CREATE TEMP TABLE rc_clients (compte int, statut text, lignes int, etat text);
GRANT ALL ON rc_clients TO authenticated;
SET LOCAL ROLE authenticated;
DO $rc_clients$
DECLARE
  v_cas record;
  v_lignes int;
  v_etat text;
BEGIN
  FOR v_cas IN SELECT * FROM (VALUES
      (3, 'RUPTURE_SOIGNANT'), (3, 'ANNULE'), (1, 'RUPTURE_ETAB'), (1, 'ANNULE')
    ) AS t(compte, statut)
  LOOP
    PERFORM pg_temp.rc_sous(pg_temp.rc_id(v_cas.compte)::text);
    v_lignes := 0;
    v_etat := NULL;
    BEGIN
      UPDATE public.contrats_mission SET statut = v_cas.statut, modifie_le = now()
       WHERE mission_id = pg_temp.rc_id(35) AND soignant_id = pg_temp.rc_id(3);
      GET DIAGNOSTICS v_lignes = ROW_COUNT;
    EXCEPTION WHEN OTHERS THEN
      v_etat := SQLSTATE;
    END;
    INSERT INTO rc_clients VALUES (v_cas.compte, v_cas.statut, v_lignes, v_etat);
  END LOOP;
  PERFORM pg_temp.rc_sous('');
END
$rc_clients$;
RESET ROLE;
DO $rc_clients_controle$
BEGIN
  IF (SELECT count(*) FROM rc_clients) <> 4 OR EXISTS (SELECT 1 FROM rc_clients WHERE lignes <> 0)
     OR (SELECT statut FROM public.contrats_mission WHERE id = pg_temp.rc_contrat(35, 3)) IS DISTINCT FROM 'SIGNE_COMPLET'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE C1 : écriture directe d''un client : %, contrat %',
    (SELECT jsonb_agg(to_jsonb(c)) FROM rc_clients c),
    (SELECT statut FROM public.contrats_mission WHERE id = pg_temp.rc_contrat(35, 3)); END IF;
END
$rc_clients_controle$;

-- ── E. L'établissement annule la mission au contrat signé ──────────────────
SET LOCAL ROLE authenticated;
DO $rc_etab$
DECLARE
  v_r jsonb;
BEGIN
  PERFORM pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000001');
  v_r := public.fn_annuler_mission_etab(pg_temp.rc_id(30), 'BESOIN_DISPARU', 'Suite rupture : besoin disparu au planning');
  PERFORM pg_temp.rc_sous('');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'RUPTURE_SIGNE E1 : %', v_r; END IF;
END
$rc_etab$;
RESET ROLE;
DO $rc_etab_controle$
DECLARE
  v_contrat uuid := pg_temp.rc_contrat(30, 3);
BEGIN
  IF (SELECT statut FROM public.contrats_mission WHERE id = v_contrat) IS DISTINCT FROM 'RUPTURE_ETAB'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE E2 : rupture de l''établissement non enregistrée : %',
    (SELECT statut FROM public.contrats_mission WHERE id = v_contrat); END IF;
  -- Statu quo d'envoi : l'action est créée, verrouillée (CANCELLED, motif), et le worker n'a rien à prendre.
  IF (SELECT statut FROM public.missions WHERE id = pg_temp.rc_id(30)) IS DISTINCT FROM 'ANNULEE_PAR_ETABLISSEMENT'
     OR (SELECT count(*) FROM public.externalisation_actions
          WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rc_id(30)
            AND (payload->>'contrat_id')::uuid = v_contrat AND payload->>'motif' = 'ANNULATION_ETAB'
            AND statut = 'CANCELLED' AND traite_le IS NOT NULL
            AND resultat->>'verrou' = 'DPAE_ANNULATION_RAPPEL_VERROUILLE'
            AND derniere_erreur LIKE 'DPAE_ANNULATION_RAPPEL_VERROUILLE : %') <> 1
     OR EXISTS (SELECT 1 FROM public.externalisation_actions
                 WHERE type_action = 'DPAE_ANNULATION' AND statut <> 'CANCELLED'
                   AND (source_id::text LIKE '7e9c0000-%' OR payload->>'mission_id' LIKE '7e9c0000-%'))
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE E3 : mission ou DPAE_ANNULATION inattendue : %',
    (SELECT jsonb_agg(jsonb_build_object('statut', statut, 'resultat', resultat)) FROM public.externalisation_actions
      WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rc_id(30)); END IF;
  -- UPDATE ultérieurs, sans changement de statut : la rupture tient.
  UPDATE public.contrats_mission SET modifie_le = now() WHERE id = v_contrat;
  UPDATE public.missions SET modifie_le = now() WHERE id = pg_temp.rc_id(30);
  IF (SELECT statut FROM public.contrats_mission WHERE id = v_contrat) IS DISTINCT FROM 'RUPTURE_ETAB'
     OR NOT (SELECT signature_soignant AND signature_etablissement FROM public.contrats_mission WHERE id = v_contrat)
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE E4 : rupture perdue après un UPDATE ultérieur : %',
    (SELECT statut FROM public.contrats_mission WHERE id = v_contrat); END IF;
END
$rc_etab_controle$;

-- ── S. Le soignant annule ──────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
DO $rc_soignant$
DECLARE
  v_r jsonb;
BEGIN
  PERFORM pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000003');
  v_r := public.fn_annuler_candidature_soignant(pg_temp.rc_id(131), 'AUTRE', 'Suite rupture : candidature retirée', NULL);
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'RUPTURE_SIGNE S1 : %', v_r; END IF;
  v_r := public.fn_annuler_mission_soignant(pg_temp.rc_id(32), 'Suite rupture : annulation');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'RUPTURE_SIGNE S1 : %', v_r; END IF;
  PERFORM pg_temp.rc_sous('');
END
$rc_soignant$;
RESET ROLE;
DO $rc_soignant_controle$
BEGIN
  IF (SELECT statut FROM public.contrats_mission WHERE id = pg_temp.rc_contrat(31, 3)) IS DISTINCT FROM 'RUPTURE_SOIGNANT'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE S2 : rupture du soignant non enregistrée : %',
    (SELECT statut FROM public.contrats_mission WHERE id = pg_temp.rc_contrat(31, 3)); END IF;
  -- DPAE_ANNULATION : contrat salarié signé au moment de l'annulation, une fois, sur ce contrat.
  IF (SELECT count(*) FROM public.externalisation_actions
       WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rc_id(131)
         AND (payload->>'contrat_id')::uuid = pg_temp.rc_contrat(31, 3) AND payload->>'motif' = 'ANNULATION_SOIGNANT'
         AND statut = 'CANCELLED') <> 1
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE S3 : DPAE_ANNULATION de l''annulation de candidature absente'; END IF;
  IF (SELECT statut FROM public.contrats_mission WHERE id = pg_temp.rc_contrat(32, 3)) IS DISTINCT FROM 'ANNULE'
     OR EXISTS (SELECT 1 FROM public.externalisation_actions
                 WHERE type_action = 'DPAE_ANNULATION' AND payload->>'mission_id' = pg_temp.rc_id(32)::text)
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE S4 : mission annulée par le soignant : contrat %',
    (SELECT statut FROM public.contrats_mission WHERE id = pg_temp.rc_contrat(32, 3)); END IF;
  UPDATE public.contrats_mission SET modifie_le = now() WHERE id IN (pg_temp.rc_contrat(31, 3), pg_temp.rc_contrat(32, 3));
  IF (SELECT string_agg(statut, ',' ORDER BY mission_id) FROM public.contrats_mission
       WHERE id IN (pg_temp.rc_contrat(31, 3), pg_temp.rc_contrat(32, 3))) IS DISTINCT FROM 'RUPTURE_SOIGNANT,ANNULE'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE S5 : statut terminal perdu après un UPDATE ultérieur'; END IF;
END
$rc_soignant_controle$;

-- ── R. Réattribution au même soignant après la rupture ─────────────────────
DO $rc_reattribution$
DECLARE
  v_r jsonb;
  v_ancien uuid := pg_temp.rc_contrat(31, 3);
BEGIN
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rc_id(31), pg_temp.rc_id(3), 'SALARIE');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'RUPTURE_SIGNE R1 : %', v_r; END IF;
  IF (SELECT count(*) FROM public.contrats_mission WHERE mission_id = pg_temp.rc_id(31)) <> 2
     OR (SELECT statut FROM public.contrats_mission WHERE id = v_ancien) IS DISTINCT FROM 'RUPTURE_SOIGNANT'
     OR NOT EXISTS (SELECT 1 FROM public.contrats_mission
                     WHERE mission_id = pg_temp.rc_id(31) AND soignant_id = pg_temp.rc_id(3) AND id <> v_ancien
                       AND statut = 'EN_ATTENTE_SIGNATURES' AND signature_soignant IS NOT TRUE)
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE R2 : contrat signé rompu réutilisé : %',
    (SELECT jsonb_agg(jsonb_build_object('id', id = v_ancien, 's', statut)) FROM public.contrats_mission
      WHERE mission_id = pg_temp.rc_id(31)); END IF;
END
$rc_reattribution$;

-- ── D. « Mes DPAE » du soignant ────────────────────────────────────────────
-- Le nouveau contrat de 31 (R) est signé des deux côtés (écriture de service, comme les fixtures) : contrat vivant,
-- DPAE non déclarée, à côté de l'ancien contrat RUPTURE_SOIGNANT sans DPAE. Les deux contrats sont créés dans la même
-- transaction (même cree_le) : le nouveau est daté d'une minute plus tard, comme il le serait en production.
UPDATE public.contrats_mission
   SET signature_soignant = true, signature_soignant_le = now(),
       signature_etablissement = true, signature_etablissement_le = now(),
       cree_le = now() + interval '1 minute', modifie_le = now()
 WHERE mission_id = pg_temp.rc_id(31) AND soignant_id = pg_temp.rc_id(3) AND statut = 'EN_ATTENTE_SIGNATURES';
CREATE TEMP TABLE rc_mes_dpae (cle text, resultat jsonb);
GRANT ALL ON rc_mes_dpae TO authenticated;
-- Lignes de « Mes DPAE » d'une capture pour une mission : contrat, statut, DPAE déclarée, numéro.
CREATE FUNCTION pg_temp.rc_dpae(p_cle text, p_mission int) RETURNS jsonb LANGUAGE sql STABLE AS $rc_dpae$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('c', x->>'contrat_id', 's', x->>'statut_contrat',
           'e', (x->>'dpae_effectuee')::boolean, 'n', x->>'dpae_numero') ORDER BY x->>'statut_contrat', x->>'contrat_id'), '[]')
    FROM rc_mes_dpae r, jsonb_array_elements(r.resultat->'dpae') x
   WHERE r.cle = p_cle AND x->>'mission_id' = pg_temp.rc_id(p_mission)::text;
$rc_dpae$;
-- Le contrat de 31 autre que le premier (le nouveau, celui de la réattribution).
CREATE FUNCTION pg_temp.rc_contrat_31_nouveau() RETURNS uuid LANGUAGE sql STABLE AS $rc_contrat_31_nouveau$
  SELECT id FROM public.contrats_mission
   WHERE mission_id = pg_temp.rc_id(31) AND soignant_id = pg_temp.rc_id(3) AND id <> pg_temp.rc_contrat(31, 3);
$rc_contrat_31_nouveau$;

-- (a), (b), (c) : état après la réattribution.
SET LOCAL ROLE authenticated;
SELECT pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000003');
INSERT INTO rc_mes_dpae SELECT 'c', public.fn_mes_dpae();
SELECT pg_temp.rc_sous('');
RESET ROLE;
-- (c bis) : DPAE déclarée sur l'ancien contrat de 31.
UPDATE public.contrats_mission
   SET dpae_effectuee = true, dpae_numero = 'BANCRC0031', dpae_effectuee_le = now(), modifie_le = now()
 WHERE id = pg_temp.rc_contrat(31, 3);
SET LOCAL ROLE authenticated;
SELECT pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000003');
INSERT INTO rc_mes_dpae SELECT 'cbis', public.fn_mes_dpae();
SELECT pg_temp.rc_sous('');
RESET ROLE;
-- (e) : pas de DPAE sur l'ancien, et le nouveau contrat de 31 est rompu à son tour (écriture de service).
UPDATE public.contrats_mission
   SET dpae_effectuee = false, dpae_numero = NULL, dpae_effectuee_le = NULL, modifie_le = now()
 WHERE id = pg_temp.rc_contrat(31, 3);
UPDATE public.contrats_mission SET statut = 'RUPTURE_SOIGNANT', modifie_le = now() WHERE id = pg_temp.rc_contrat_31_nouveau();
SET LOCAL ROLE authenticated;
SELECT pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000003');
INSERT INTO rc_mes_dpae SELECT 'e', public.fn_mes_dpae();
SELECT pg_temp.rc_sous('');
RESET ROLE;
DO $rc_mes_dpae_controle$
DECLARE
  v_ancien text := pg_temp.rc_contrat(31, 3)::text;
  v_nouveau text := pg_temp.rc_contrat_31_nouveau()::text;
BEGIN
  IF EXISTS (SELECT 1 FROM rc_mes_dpae WHERE COALESCE((resultat->>'success')::boolean, false) IS NOT TRUE)
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE D0 : fn_mes_dpae en échec : %', (SELECT jsonb_agg(resultat) FROM rc_mes_dpae); END IF;
  -- (a) rompu avec DPAE déclarée, sans remplaçant : listé, numéro visible.
  IF pg_temp.rc_dpae('c', 30) IS DISTINCT FROM jsonb_build_array(jsonb_build_object(
       'c', pg_temp.rc_contrat(30, 3)::text, 's', 'RUPTURE_ETAB', 'e', true, 'n', 'BANCRC0001'))
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE D1 (a) : %', pg_temp.rc_dpae('c', 30); END IF;
  -- (b) annulé sans DPAE, sans remplaçant : listé, à confirmer.
  IF pg_temp.rc_dpae('c', 32) IS DISTINCT FROM jsonb_build_array(jsonb_build_object(
       'c', pg_temp.rc_contrat(32, 3)::text, 's', 'ANNULE', 'e', false, 'n', NULL))
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE D2 (b) : %', pg_temp.rc_dpae('c', 32); END IF;
  -- (c) rupture puis réattribution, nouveau contrat signé : une seule ligne, celle du contrat vivant.
  IF pg_temp.rc_dpae('c', 31) IS DISTINCT FROM jsonb_build_array(jsonb_build_object(
       'c', v_nouveau, 's', 'SIGNE_COMPLET', 'e', false, 'n', NULL))
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE D3 (c) : %', pg_temp.rc_dpae('c', 31); END IF;
  -- (c bis) DPAE déclarée sur l'ancien : deux lignes, l'ancienne avec son numéro.
  IF pg_temp.rc_dpae('cbis', 31) IS DISTINCT FROM jsonb_build_array(
       jsonb_build_object('c', v_ancien, 's', 'RUPTURE_SOIGNANT', 'e', true, 'n', 'BANCRC0031'),
       jsonb_build_object('c', v_nouveau, 's', 'SIGNE_COMPLET', 'e', false, 'n', NULL))
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE D4 (c bis) : %', pg_temp.rc_dpae('cbis', 31); END IF;
  -- (e) double rupture sans DPAE : une seule ligne, celle du contrat le plus récent.
  IF pg_temp.rc_dpae('e', 31) IS DISTINCT FROM jsonb_build_array(jsonb_build_object(
       'c', v_nouveau, 's', 'RUPTURE_SOIGNANT', 'e', false, 'n', NULL))
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE D5 (e) : %', pg_temp.rc_dpae('e', 31); END IF;
  -- La mission 31 a exactement deux contrats : l'ancien et celui de la réattribution.
  IF (SELECT count(*) FROM public.contrats_mission WHERE mission_id = pg_temp.rc_id(31)) <> 2
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE D6 : contrats de 31 inattendus'; END IF;
END
$rc_mes_dpae_controle$;

-- ── W. Verrou : écrivain futur (autre type, autre statut inséré) ────────────
DO $rc_verrou_types$
DECLARE
  v_cas record;
  v_id uuid;
  v_ligne public.externalisation_actions%ROWTYPE;
BEGIN
  FOR v_cas IN SELECT * FROM (VALUES
      ('DPAE_ANNULATION_NOTIF', 'PENDING', 'CANCELLED', true),
      ('DPAE_ANNULATION', 'ERROR', 'CANCELLED', true),
      ('DPAE_ANNULATION', 'PENDING_AIFE', 'CANCELLED', true),
      ('DPAE_ANNULATION_NOTIF', 'PROCESSING', 'CANCELLED', true),
      ('DPAE_ANNULATION', 'DONE', 'DONE', false),
      ('DPAE_ANNULATION_NOTIF', 'CANCELLED', 'CANCELLED', false),
      ('AVOIR_PDF_GENERATION', 'PENDING', 'PENDING', false)
    ) AS t(type_action, statut_insere, statut_attendu, verrouille)
  LOOP
    INSERT INTO public.externalisation_actions (type_action, payload, source, source_id, statut, next_retry_at, cron_lock_at, cron_lock_par)
    VALUES (v_cas.type_action, jsonb_build_object('mission_id', pg_temp.rc_id(37), 'banc', 'rupture-contrat-signe'),
            'AUTRE', pg_temp.rc_id(37), v_cas.statut_insere,
            CASE WHEN v_cas.statut_insere IN ('ERROR', 'PENDING_AIFE') THEN now() - interval '1 minute' END,
            CASE WHEN v_cas.statut_insere = 'PROCESSING' THEN now() - interval '1 hour' END,
            CASE WHEN v_cas.statut_insere = 'PROCESSING' THEN 'banc' END)
    RETURNING id INTO v_id;
    SELECT * INTO v_ligne FROM public.externalisation_actions WHERE id = v_id;
    IF v_ligne.statut IS DISTINCT FROM v_cas.statut_attendu
       OR (v_cas.verrouille AND (v_ligne.resultat->>'verrou' IS DISTINCT FROM 'DPAE_ANNULATION_RAPPEL_VERROUILLE'
                                 OR v_ligne.traite_le IS NULL OR v_ligne.next_retry_at IS NOT NULL
                                 OR v_ligne.cron_lock_at IS NOT NULL OR v_ligne.cron_lock_par IS NOT NULL))
       OR (NOT v_cas.verrouille AND COALESCE(v_ligne.resultat ? 'verrou', false))
    THEN RAISE EXCEPTION 'RUPTURE_SIGNE W1 : % inséré % : %', v_cas.type_action, v_cas.statut_insere, to_jsonb(v_ligne); END IF;
  END LOOP;
  DELETE FROM public.externalisation_actions WHERE payload->>'banc' = 'rupture-contrat-signe';
END
$rc_verrou_types$;

-- ── P. Nouveau titulaire sans contrat signé : pointage refusé ──────────────
CREATE TEMP TABLE rc_pointage (cle text, resultat jsonb);
CREATE TEMP TABLE rc_codes AS
  SELECT code_arrivee, code_pointage_actif FROM public.missions WHERE id = pg_temp.rc_id(34);
GRANT ALL ON rc_pointage, rc_codes TO authenticated;
CREATE FUNCTION pg_temp.rc_pointer_34(p_cle text) RETURNS void LANGUAGE plpgsql AS $rc_pointer_34$
BEGIN
  BEGIN
    INSERT INTO rc_pointage VALUES ('pointer_' || p_cle,
      public.fn_pointer_arrivee(pg_temp.rc_id(34), NULL, NULL, NULL, NULL, NULL, (SELECT code_arrivee FROM rc_codes)));
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO rc_pointage VALUES ('pointer_' || p_cle, jsonb_build_object('exception', SQLERRM, 'code', SQLSTATE));
  END;
  BEGIN
    INSERT INTO rc_pointage VALUES ('scanner_' || p_cle,
      jsonb_build_object('resultat', public.fn_scanner_code_pointage((SELECT code_pointage_actif FROM rc_codes), NULL)));
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO rc_pointage VALUES ('scanner_' || p_cle, jsonb_build_object('exception', SQLERRM, 'code', SQLSTATE));
  END;
END
$rc_pointer_34$;
-- Titulaire 05, sous le rôle authenticated.
SET LOCAL ROLE authenticated;
SELECT pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000005');
SELECT pg_temp.rc_pointer_34('titulaire');
SELECT pg_temp.rc_sous('');
RESET ROLE;
-- Contexte système : auth.uid() NULL, rôle de maintenance.
SELECT pg_temp.rc_pointer_34('systeme');
DO $rc_pointage_refuse_controle$
DECLARE
  v_cle text;
BEGIN
  FOREACH v_cle IN ARRAY ARRAY['pointer_titulaire', 'pointer_systeme'] LOOP
    IF (SELECT resultat FROM rc_pointage WHERE cle = v_cle)
       IS DISTINCT FROM '{"error":"Le contrat doit être signé avant le pointage."}'::jsonb
    THEN RAISE EXCEPTION 'RUPTURE_SIGNE P1 : fn_pointer_arrivee (%) : %', v_cle,
      (SELECT resultat FROM rc_pointage WHERE cle = v_cle); END IF;
  END LOOP;
  FOREACH v_cle IN ARRAY ARRAY['scanner_titulaire', 'scanner_systeme'] LOOP
    IF (SELECT resultat FROM rc_pointage WHERE cle = v_cle)
       IS DISTINCT FROM '{"exception":"Le contrat doit être signé avant le pointage.","code":"23514"}'::jsonb
    THEN RAISE EXCEPTION 'RUPTURE_SIGNE P2 : fn_scanner_code_pointage (%) : %', v_cle,
      (SELECT resultat FROM rc_pointage WHERE cle = v_cle); END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.presences WHERE mission_id = pg_temp.rc_id(34))
     OR EXISTS (SELECT 1 FROM public.scans_pointage WHERE mission_id = pg_temp.rc_id(34))
     OR EXISTS (SELECT 1 FROM public.mission_creneaux WHERE mission_id = pg_temp.rc_id(34) AND type_creneau = 'EFFECTIF')
     OR NOT EXISTS (SELECT 1 FROM public.missions WHERE id = pg_temp.rc_id(34) AND statut = 'ASSIGNEE' AND COALESCE(nb_scans, 0) = 0)
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE P3 : écriture malgré le refus du pointage'; END IF;
END
$rc_pointage_refuse_controle$;

-- ── T. Titulaire au contrat signé : pointage accepté ───────────────────────
SET LOCAL ROLE authenticated;
DO $rc_pointage_accepte$
DECLARE
  v_r jsonb;
BEGIN
  PERFORM pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000003');
  v_r := public.fn_pointer_arrivee(pg_temp.rc_id(35), NULL, NULL, NULL, NULL, NULL,
    (SELECT code_arrivee FROM public.missions WHERE id = pg_temp.rc_id(35)));
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE OR v_r->>'methode' IS DISTINCT FROM 'CODE'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE T1 : fn_pointer_arrivee : %', v_r; END IF;
  PERFORM pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000006');
  v_r := public.fn_scanner_code_pointage((SELECT code_pointage_actif FROM public.missions WHERE id = pg_temp.rc_id(36)), NULL);
  IF v_r->>'type_scan_effectue' IS DISTINCT FROM 'OUVERTURE'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE T2 : fn_scanner_code_pointage : %', v_r; END IF;
  PERFORM pg_temp.rc_sous('');
END
$rc_pointage_accepte$;
RESET ROLE;
DO $rc_pointage_accepte_controle$
BEGIN
  IF (SELECT count(*) FROM public.presences
       WHERE (mission_id, soignant_id) IN ((pg_temp.rc_id(35), pg_temp.rc_id(3)), (pg_temp.rc_id(36), pg_temp.rc_id(6)))
         AND pointage_arrivee_le IS NOT NULL) <> 2
     OR (SELECT count(*) FROM public.missions WHERE id IN (pg_temp.rc_id(35), pg_temp.rc_id(36)) AND statut = 'EN_COURS') <> 2
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE T3 : présences ou missions inattendues après pointage'; END IF;
END
$rc_pointage_accepte_controle$;

-- ── D2. « Mes DPAE » : a pointé puis annulé ; une seule signature ──────────
-- (b) Le titulaire de 35 a pointé (T) ; son contrat, sans DPAE, est annulé (écriture de service) : listé, à confirmer.
UPDATE public.contrats_mission SET statut = 'ANNULE', modifie_le = now() WHERE id = pg_temp.rc_contrat(35, 3);
-- (d) Contrat de 36 rompu avec une DPAE déclarée mais une seule signature (celle du soignant) : absent.
UPDATE public.contrats_mission
   SET signature_etablissement = false, signature_etablissement_le = NULL, statut = 'RUPTURE_ETAB',
       dpae_effectuee = true, dpae_numero = 'BANCRC0036', dpae_effectuee_le = now(), modifie_le = now()
 WHERE id = pg_temp.rc_contrat(36, 6);
SET LOCAL ROLE authenticated;
SELECT pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000003');
INSERT INTO rc_mes_dpae SELECT 'pointe', public.fn_mes_dpae();
SELECT pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000006');
INSERT INTO rc_mes_dpae SELECT 'une_signature', public.fn_mes_dpae();
SELECT pg_temp.rc_sous('');
RESET ROLE;
DO $rc_mes_dpae_controle_2$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.presences WHERE mission_id = pg_temp.rc_id(35))
     OR pg_temp.rc_dpae('pointe', 35) IS DISTINCT FROM jsonb_build_array(jsonb_build_object(
          'c', pg_temp.rc_contrat(35, 3)::text, 's', 'ANNULE', 'e', false, 'n', NULL))
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE D7 (b, pointé) : %', pg_temp.rc_dpae('pointe', 35); END IF;
  IF (SELECT signature_soignant IS TRUE AND signature_etablissement IS NOT TRUE AND statut = 'RUPTURE_ETAB'
             AND dpae_effectuee IS TRUE
        FROM public.contrats_mission WHERE id = pg_temp.rc_contrat(36, 6)) IS NOT TRUE
     OR COALESCE((SELECT (resultat->>'success')::boolean FROM rc_mes_dpae WHERE cle = 'une_signature'), false) IS NOT TRUE
     OR pg_temp.rc_dpae('une_signature', 36) <> '[]'::jsonb
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE D8 (d) : %', pg_temp.rc_dpae('une_signature', 36); END IF;
END
$rc_mes_dpae_controle_2$;

-- ── V. Verrou inconditionnel : un ancien interrupteur à 1 n'y change rien ──
-- Ligne de paramètre de l'interrupteur retiré, posée à 1 (rétablie par le ROLLBACK) : si un interrupteur était
-- réintroduit sous ce nom, ce cas échouerait.
INSERT INTO public.parametres_systeme(cle, valeur, label, description, unite, val_min, val_max, categorie, avertissement, cablee)
VALUES ('dpae_annulation_rappel_actif', 1, 'Banc rupture', 'Banc rupture : interrupteur retiré', 'booléen', 0, 1,
        'OPERATIONS', 'Banc rupture', true)
ON CONFLICT (cle) DO UPDATE SET valeur = 1;
SET LOCAL ROLE authenticated;
DO $rc_rappel_parametre$
DECLARE
  v_r jsonb;
BEGIN
  PERFORM pg_temp.rc_sous('7e9c0000-0000-4000-8000-000000000001');
  v_r := public.fn_annuler_mission_etab(pg_temp.rc_id(37), 'BESOIN_DISPARU', 'Suite rupture : interrupteur retiré, besoin disparu');
  PERFORM pg_temp.rc_sous('');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'RUPTURE_SIGNE V1 : %', v_r; END IF;
END
$rc_rappel_parametre$;
RESET ROLE;
DO $rc_rappel_parametre_controle$
DECLARE
  v_contrat uuid := pg_temp.rc_contrat(37, 3);
  v_statuts text;
BEGIN
  -- Conditions de dispatchDpaeAnnulation réunies (source ANNULATION_MISSION, source_id = mission, contrat de la
  -- mission, CDD/CDDU/VACATION au statut RUPTURE_ETAB) : seul le verrou empêche l'envoi.
  IF (SELECT count(*) FROM public.externalisation_actions a JOIN public.contrats_mission c
        ON c.id = (a.payload->>'contrat_id')::uuid
       WHERE a.type_action = 'DPAE_ANNULATION' AND a.source = 'ANNULATION_MISSION' AND a.source_id = pg_temp.rc_id(37)
         AND a.statut = 'CANCELLED' AND a.resultat->>'verrou' = 'DPAE_ANNULATION_RAPPEL_VERROUILLE'
         AND a.traite_le IS NOT NULL AND a.next_retry_at IS NULL
         AND c.id = v_contrat AND c.mission_id = pg_temp.rc_id(37) AND c.statut = 'RUPTURE_ETAB'
         AND c.type_contrat IN ('CDD', 'CDDU', 'VACATION')) <> 1
     OR EXISTS (SELECT 1 FROM public.externalisation_actions
                 WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rc_id(37) AND statut <> 'CANCELLED')
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE V2 : interrupteur à 1, action DPAE_ANNULATION non verrouillée : %',
    (SELECT jsonb_agg(jsonb_build_object('statut', statut, 'erreur', derniere_erreur)) FROM public.externalisation_actions
      WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rc_id(37)); END IF;

  INSERT INTO public.externalisation_actions (type_action, payload, source, source_id, statut)
  VALUES ('DPAE_ANNULATION_NOTIF', jsonb_build_object('banc', 'rupture-contrat-signe'), 'AUTRE', pg_temp.rc_id(37), 'PENDING'),
         ('DPAE_ANNULATION', jsonb_build_object('banc', 'rupture-contrat-signe'), 'AUTRE', pg_temp.rc_id(37), 'ERROR');
  SELECT string_agg(type_action || ':' || statut || ':' || COALESCE(resultat->>'verrou', '-'), ',' ORDER BY type_action DESC)
    INTO v_statuts FROM public.externalisation_actions WHERE payload->>'banc' = 'rupture-contrat-signe';
  IF v_statuts IS DISTINCT FROM
       'DPAE_ANNULATION_NOTIF:CANCELLED:DPAE_ANNULATION_RAPPEL_VERROUILLE,DPAE_ANNULATION:CANCELLED:DPAE_ANNULATION_RAPPEL_VERROUILLE'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE V3 : interrupteur à 1, statut inséré conservé : %', v_statuts; END IF;
  DELETE FROM public.externalisation_actions WHERE payload->>'banc' = 'rupture-contrat-signe';
END
$rc_rappel_parametre_controle$;

-- ── Y. Contexte système ────────────────────────────────────────────────────
DO $rc_systeme$
DECLARE
  v_contrat uuid := pg_temp.rc_contrat(33, 3);
BEGIN
  UPDATE public.contrats_mission SET statut = 'ANNULE', modifie_le = now() WHERE id = v_contrat;
  UPDATE public.contrats_mission SET modifie_le = now() WHERE id = v_contrat;
  IF (SELECT statut FROM public.contrats_mission WHERE id = v_contrat) IS DISTINCT FROM 'ANNULE'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE Y1 : ANNULE système non tenu : %',
    (SELECT statut FROM public.contrats_mission WHERE id = v_contrat); END IF;
  -- Retour explicite à un statut signé : inchangé (recalculé depuis les signatures).
  UPDATE public.contrats_mission SET statut = 'SIGNE_COMPLET', modifie_le = now() WHERE id = v_contrat;
  IF (SELECT statut FROM public.contrats_mission WHERE id = v_contrat) IS DISTINCT FROM 'SIGNE_COMPLET'
  THEN RAISE EXCEPTION 'RUPTURE_SIGNE Y2 : retour explicite à SIGNE_COMPLET refusé'; END IF;
END
$rc_systeme$;

ROLLBACK;
