-- ═══════════════════════════════════════════════════════════════════════════
-- Régime d'une mission rouverte : missions.type_contrat_applique revient à NULL
-- quand le titulaire est libéré (migration 20261212120000_regime_mission_rouverte).
--
-- ⚠️  JAMAIS EN PROD. Staging CI : job « sql-transaction » de validate-pr.yml,
--     après les migrations candidates, sous SAVEPOINT puis ROLLBACK global ;
--     PostgreSQL 17 éphémère et PGlite : tests/postgres/regime-mission-rouverte.pg17.mjs.
--     Vraies routines et vrais déclencheurs ; profils fictifs ; zéro persistance.
--
-- Ce qu'il prouve (une mission « au choix », type_contrat_recherche = 'TOUS') :
--   A. catalogue : fonction de déclencheur non SECURITY DEFINER, search_path
--      public, sans EXECUTE pour anon ni authenticated ; deux déclencheurs
--      BEFORE UPDATE actifs, aux deux bouts de la fenêtre des lecteurs ;
--   B. libération par la RPC du soignant (fn_annuler_mission_soignant) : régime
--      NULL, et montants recalculés identiques à ceux d'une mission jumelle jamais
--      attribuée (aucun état nouveau) ;
--   C. libération par la RPC d'annulation de candidature acceptée
--      (fn_annuler_candidature_soignant) : régime NULL ;
--   D. libération posée par le déclencheur dec_penalite_annulation_tardive
--      (ASSIGNEE → ANNULEE_PAR_SOIGNANT, contexte système sans auth.uid()) :
--      régime NULL ;
--   E. titulaire retiré seul, statut remis à OUVERTE par trg_coherence_statut_soignant
--      (contexte système) : régime NULL ;
--   F. mission attribuée non rouverte (mise à jour sans rapport) : régime inchangé ;
--      régime vidé à la main sur une mission qui garde son titulaire : rétabli ;
--   G. réattribution après réouverture : le régime du nouveau titulaire, et le
--      paiement qui va avec ;
--   H. mission annulée par l'établissement (titulaire gardé ou retiré) : régime
--      conservé (historique du contrat de l'ancien titulaire) ;
--   I. validation d'une acceptation du pool urgence sur une mission rouverte
--      (fn_etab_valider_acceptation_urgence n'écrit pas le régime) : refusée avec
--      le message de dec_verifier_docs_jusqua_fin, comme sur une mission jamais
--      attribuée, au lieu d'appliquer le régime de l'ancien titulaire.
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

-- ── A. Catalogue candidat ──────────────────────────────────────────────────
DO $rr_catalogue$
DECLARE
  v_fonction regprocedure := to_regprocedure('public.dec_reinitialiser_regime_mission_rouverte()');
BEGIN
  IF session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE : maintenance isolée requise (postgres)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id::text LIKE '7e9a0000-%')
     OR EXISTS (SELECT 1 FROM public.missions WHERE id::text LIKE '7e9a0000-%')
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE : identifiants de fixture déjà présents'; END IF;

  IF v_fonction IS NULL THEN RAISE EXCEPTION 'REGIME_ROUVERTE A1 : fonction absente'; END IF;
  IF (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_fonction)
     OR (SELECT p.proconfig FROM pg_proc p WHERE p.oid = v_fonction) IS DISTINCT FROM ARRAY['search_path=public']
     OR has_function_privilege('anon', v_fonction, 'EXECUTE')
     OR has_function_privilege('authenticated', v_fonction, 'EXECUTE')
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE A2 : SECURITY DEFINER, search_path ou droits inattendus'; END IF;

  IF (SELECT count(*) FROM pg_trigger t
       WHERE t.tgrelid = 'public.missions'::regclass AND NOT t.tgisinternal AND t.tgfoid = v_fonction
         AND t.tgenabled = 'O' AND (t.tgtype & 2) <> 0 AND (t.tgtype & 16) <> 0 AND t.tgattr = ''::int2vector
         AND t.tgname IN ('dec_0_regime_mission_rouverte', 'zzzz_0_regime_mission_rouverte')) <> 2
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE A3 : les deux déclencheurs BEFORE UPDATE ne sont pas actifs'; END IF;
END
$rr_catalogue$;

-- ── Fixtures (service) ─────────────────────────────────────────────────────
-- 01 établissement (mandat SEPA posé : garde d'assignation), 03 soignant salarié, 04 soignant libéral,
-- 05 administrateur ; deux sages-femmes, profession ouverte aux deux régimes.
SELECT set_config('jolene.admin_seed_override_reason', 'Suite régime mission rouverte : fixtures annulées', true);
INSERT INTO public.regles_exercice_profession (profession, types_exercice_autorises)
SELECT 'SAGE_FEMME', ARRAY['SALARIE','LIBERAL']
 WHERE NOT EXISTS (SELECT 1 FROM public.regles_exercice_profession WHERE profession = 'SAGE_FEMME');
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at) VALUES
 ('7e9a0000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000000','banc-rr-etab@example.invalid','authenticated','authenticated','{"role":"ADMIN_ETABLISSEMENT","is_test_playwright":true}',now()),
 ('7e9a0000-0000-4000-8000-000000000003','00000000-0000-0000-0000-000000000000','banc-rr-sal@example.invalid','authenticated','authenticated','{"role":"SOIGNANT","is_test_playwright":true}',now()),
 ('7e9a0000-0000-4000-8000-000000000004','00000000-0000-0000-0000-000000000000','banc-rr-lib@example.invalid','authenticated','authenticated','{"role":"SOIGNANT","is_test_playwright":true}',now());
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test)
VALUES ('7e9a0000-0000-4000-8000-000000000001','Banc régime rouverte','99293120000101','CLINIQUE_PRIVEE','1 rue du Banc','Paris','75001','banc-rr-etab@example.invalid',true);
UPDATE public.etablissements SET mode_paiement_commission = 'SEPA_DEBIT', stripe_sepa_payment_method_id = 'pm_banc_rr',
  stripe_customer_id = 'cus_banc_rr' WHERE id = '7e9a0000-0000-4000-8000-000000000001';
INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test) VALUES
 ('7e9a0000-0000-4000-8000-000000000003','banc-rr-sal@example.invalid','RRBanc','Sal','SAGE_FEMME','SALARIE',true),
 ('7e9a0000-0000-4000-8000-000000000004','banc-rr-lib@example.invalid','RRBanc','Lib','SAGE_FEMME','LIBERAL',true);
UPDATE public.soignants SET rpps_verifie = true WHERE id::text LIKE '7e9a0000-%';
UPDATE public.soignants SET statut_liberal = 'ACTIF', siret_liberal = '99293120000199', siret_liberal_verifie = true,
  siret_liberal_verifie_le = now(), siret_liberal_coherence_identite = true, mandat_facturation_signe = true
 WHERE id = '7e9a0000-0000-4000-8000-000000000004';
DO $rr_documents$
DECLARE t text; s uuid;
BEGIN
  FOREACH s IN ARRAY ARRAY['7e9a0000-0000-4000-8000-000000000003', '7e9a0000-0000-4000-8000-000000000004']::uuid[] LOOP
    FOR t IN SELECT unnest(enum_range(NULL::public.type_document))::text LOOP
      BEGIN
        INSERT INTO public.documents_soignants (soignant_id, type_document, libelle, s3_cle, nom_fichier, type_mime,
          statut_verification, verifie_le, valide_depuis, valide_jusqua)
        VALUES (s, t::public.type_document, 'banc', 'banc-rr/' || s || '/' || t || '.pdf', t || '.pdf', 'application/pdf',
          'VERIFIE', now(), current_date - 30, current_date + 3650);
      EXCEPTION WHEN OTHERS THEN NULL; -- type refusé par un garde de stockage : sans objet ici
      END;
    END LOOP;
  END LOOP;
END
$rr_documents$;
SELECT set_config('jolene.admin_seed_override_reason', '', true);

-- Missions « au choix », 9 h-17 h à 30 €/h, un jour distinct chacune en juin 2035 (jamais d'annulation tardive,
-- aucun chevauchement pour un même soignant) : 10 jumelle jamais attribuée (même jour de la semaine que 11),
-- 11 B, 12 C, 13 D, 14 E, 15 F, 16 H (titulaire gardé), 17 H (titulaire retiré), 18 I.
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures,
  taux_horaire_base, statut, type_contrat_recherche, est_urgente)
SELECT ('7e9a0000-0000-4000-8000-0000000000' || n)::uuid, '7e9a0000-0000-4000-8000-000000000001',
       'Banc régime ' || n, 'SAGE_FEMME', (jour || ' 09:00+02')::timestamptz, (jour || ' 17:00+02')::timestamptz,
       8, 30, 'OUVERTE', 'TOUS', n = 18
  FROM (VALUES (10, '2035-06-05'), (11, '2035-06-12'), (12, '2035-06-13'), (13, '2035-06-14'), (14, '2035-06-15'),
               (15, '2035-06-19'), (16, '2035-06-20'), (17, '2035-06-21'), (18, '2035-06-22')) AS t(n, jour);

-- Attributions par le seul écrivain du régime (fn_finaliser_attribution_mission) : LIBERAL au libéral, SALARIE au salarié.
DO $rr_attributions$
DECLARE
  v_cas record;
  v_r jsonb;
BEGIN
  FOR v_cas IN SELECT * FROM (VALUES
      (11, '04', 'LIBERAL'), (13, '04', 'LIBERAL'), (14, '04', 'LIBERAL'), (15, '04', 'LIBERAL'),
      (16, '03', 'SALARIE'), (17, '04', 'LIBERAL'), (18, '03', 'SALARIE'),
      -- 12 en dernier : son contrat retiré plus bas est le dernier numéroté, la numérotation (compte + 1) ne se
      -- recoupe pas à la réattribution de G.
      (12, '03', 'SALARIE')
    ) AS t(n, s, choix)
  LOOP
    v_r := public.fn_finaliser_attribution_mission(('7e9a0000-0000-4000-8000-0000000000' || v_cas.n)::uuid,
      ('7e9a0000-0000-4000-8000-0000000000' || v_cas.s)::uuid, v_cas.choix);
    IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'REGIME_ROUVERTE 00 : attribution % refusée : %', v_cas.n, v_r;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.missions
       WHERE id::text LIKE '7e9a0000-%' AND statut = 'ASSIGNEE'
         AND type_contrat_applique::text = choix_contrat_soignant) <> 8
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE 00 : régime non figé à l''attribution'; END IF;
END
$rr_attributions$;

-- Candidature acceptée de la mission 12 (chemin C). Le contrat créé à l'attribution est retiré : avec un contrat,
-- fn_annuler_candidature_soignant échoue aujourd'hui sur contrats_mission_statut_check (statut RUPTURE_SOIGNANT
-- absent de la contrainte), défaut distinct de celui-ci ; sans contrat, la RPC exécute la même libération.
DELETE FROM public.contrats_mission WHERE mission_id = '7e9a0000-0000-4000-8000-000000000012';
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, acceptee_a, type_contrat_choisi)
VALUES ('7e9a0000-0000-4000-8000-000000000112', '7e9a0000-0000-4000-8000-000000000012',
        '7e9a0000-0000-4000-8000-000000000003', 'ACCEPTEE', now() - interval '2 days', 'SALARIE');

-- ── B et C. Libérations par les RPC du soignant ────────────────────────────
SET LOCAL ROLE authenticated;
DO $rr_rpc_soignant$
DECLARE
  v_r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', '7e9a0000-0000-4000-8000-000000000004', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"7e9a0000-0000-4000-8000-000000000004","role":"authenticated"}', true);
  v_r := public.fn_annuler_mission_soignant('7e9a0000-0000-4000-8000-000000000011', 'Suite régime : annulation');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE B0 : fn_annuler_mission_soignant refusée : %', v_r;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '7e9a0000-0000-4000-8000-000000000003', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"7e9a0000-0000-4000-8000-000000000003","role":"authenticated"}', true);
  v_r := public.fn_annuler_candidature_soignant('7e9a0000-0000-4000-8000-000000000112', 'AUTRE',
    'Suite régime : candidature retirée', NULL);
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE C0 : fn_annuler_candidature_soignant refusée : %', v_r;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
END
$rr_rpc_soignant$;
RESET ROLE;

-- ── D, E, F, H. Écritures directes en contexte système (auth.uid() NULL) ───
UPDATE public.missions SET statut = 'ANNULEE_PAR_SOIGNANT', modifie_le = now()
 WHERE id = '7e9a0000-0000-4000-8000-000000000013';
UPDATE public.missions SET soignant_assigne_id = NULL, modifie_le = now()
 WHERE id = '7e9a0000-0000-4000-8000-000000000014';
UPDATE public.missions SET description = 'Suite régime : mise à jour sans rapport', modifie_le = now()
 WHERE id = '7e9a0000-0000-4000-8000-000000000015';
UPDATE public.missions SET statut = 'ANNULEE_PAR_ETABLISSEMENT', modifie_le = now()
 WHERE id = '7e9a0000-0000-4000-8000-000000000016';
UPDATE public.missions SET statut = 'ANNULEE_PAR_ETABLISSEMENT', soignant_assigne_id = NULL, modifie_le = now()
 WHERE id = '7e9a0000-0000-4000-8000-000000000017';

DO $rr_etats$
DECLARE
  v_cas record;
  v_m record;
  v_jumelle jsonb;
  v_rouverte jsonb;
BEGIN
  FOR v_cas IN SELECT * FROM (VALUES
      ('B', 11, 'OUVERTE', false, NULL::text),
      ('C', 12, 'OUVERTE', false, NULL),
      ('D', 13, 'OUVERTE', false, NULL),
      ('E', 14, 'OUVERTE', false, NULL),
      ('F', 15, 'ASSIGNEE', true, 'LIBERAL'),
      ('H', 16, 'ANNULEE_PAR_ETABLISSEMENT', true, 'SALARIE'),
      ('H', 17, 'ANNULEE_PAR_ETABLISSEMENT', false, 'LIBERAL')
    ) AS t(chemin, n, statut, titulaire, regime)
  LOOP
    SELECT statut::text AS statut, soignant_assigne_id, type_contrat_applique::text AS regime INTO v_m
      FROM public.missions WHERE id = ('7e9a0000-0000-4000-8000-0000000000' || v_cas.n)::uuid;
    IF v_m.statut IS DISTINCT FROM v_cas.statut
       OR (v_m.soignant_assigne_id IS NOT NULL) IS DISTINCT FROM v_cas.titulaire
       OR v_m.regime IS DISTINCT FROM v_cas.regime
    THEN RAISE EXCEPTION 'REGIME_ROUVERTE %1 : mission % : statut %, titulaire %, régime % (attendu %, %, %)',
      v_cas.chemin, v_cas.n, v_m.statut, v_m.soignant_assigne_id IS NOT NULL, v_m.regime,
      v_cas.statut, v_cas.titulaire, v_cas.regime; END IF;
  END LOOP;

  -- B : aucun état nouveau, les montants recalculés par le même UPDATE sont ceux de la jumelle jamais attribuée.
  SELECT jsonb_build_object('brut', total_brut, 'net', net_a_payer, 'net_estime', net_estime, 'ifm', montant_ifm,
           'icp', montant_icp, 'commission_ht', montant_commission_ht, 'taux_plafonne', taux_rist_plafonne)
    INTO v_jumelle FROM public.missions WHERE id = '7e9a0000-0000-4000-8000-000000000010';
  SELECT jsonb_build_object('brut', total_brut, 'net', net_a_payer, 'net_estime', net_estime, 'ifm', montant_ifm,
           'icp', montant_icp, 'commission_ht', montant_commission_ht, 'taux_plafonne', taux_rist_plafonne)
    INTO v_rouverte FROM public.missions WHERE id = '7e9a0000-0000-4000-8000-000000000011';
  IF v_jumelle->>'net' IS NULL OR v_rouverte IS DISTINCT FROM v_jumelle THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE B2 : montants de la mission rouverte % différents de la jumelle jamais attribuée %',
      v_rouverte, v_jumelle;
  END IF;
END
$rr_etats$;

-- F (suite) : régime vidé à la main sur une mission qui garde son titulaire → rétabli.
UPDATE public.missions SET type_contrat_applique = NULL, modifie_le = now()
 WHERE id = '7e9a0000-0000-4000-8000-000000000015';
DO $rr_retabli$
BEGIN
  IF (SELECT type_contrat_applique::text FROM public.missions WHERE id = '7e9a0000-0000-4000-8000-000000000015')
     IS DISTINCT FROM 'LIBERAL'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE F2 : régime d''une mission qui garde son titulaire non rétabli'; END IF;
END
$rr_retabli$;

-- ── G. Réattribution après réouverture ─────────────────────────────────────
DO $rr_reattribution$
DECLARE
  v_r jsonb;
  v_m record;
BEGIN
  v_r := public.fn_finaliser_attribution_mission('7e9a0000-0000-4000-8000-000000000011',
    '7e9a0000-0000-4000-8000-000000000003', 'SALARIE');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE G0 : réattribution refusée : %', v_r;
  END IF;
  SELECT statut::text AS statut, soignant_assigne_id, type_contrat_applique::text AS regime, type_paiement_soignant,
         mode_paiement_soignant
    INTO v_m FROM public.missions WHERE id = '7e9a0000-0000-4000-8000-000000000011';
  IF v_m.statut <> 'ASSIGNEE' OR v_m.soignant_assigne_id <> '7e9a0000-0000-4000-8000-000000000003'
     OR v_m.regime IS DISTINCT FROM 'SALARIE' OR v_m.type_paiement_soignant IS DISTINCT FROM 'BULLETIN_PAIE'
     OR v_m.mode_paiement_soignant IS DISTINCT FROM 'DIRECT'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE G1 : réattribution : statut %, régime %, paiement % / %',
    v_m.statut, v_m.regime, v_m.type_paiement_soignant, v_m.mode_paiement_soignant; END IF;
END
$rr_reattribution$;

-- ── I. Pool urgence sur une mission rouverte ───────────────────────────────
SET LOCAL ROLE authenticated;
DO $rr_pool_urgence$
DECLARE
  v_r jsonb;
  v_message text;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', '7e9a0000-0000-4000-8000-000000000003', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"7e9a0000-0000-4000-8000-000000000003","role":"authenticated"}', true);
  v_r := public.fn_annuler_mission_soignant('7e9a0000-0000-4000-8000-000000000018', 'Suite régime : urgence');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE I0 : libération refusée : %', v_r;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '7e9a0000-0000-4000-8000-000000000004', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"7e9a0000-0000-4000-8000-000000000004","role":"authenticated"}', true);
  v_r := public.fn_accepter_mission_urgence('7e9a0000-0000-4000-8000-000000000018');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE OR v_r->>'choix_contrat' IS DISTINCT FROM 'LIBERAL' THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE I1 : acceptation urgente : %', v_r;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '7e9a0000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"7e9a0000-0000-4000-8000-000000000001","role":"authenticated"}', true);
  BEGIN
    v_r := public.fn_etab_valider_acceptation_urgence((v_r->>'candidature_id')::uuid, 'VALIDER', NULL);
    RAISE EXCEPTION 'REGIME_ROUVERTE I2 : validation acceptée avec le régime de l''ancien titulaire : %', v_r;
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT;
    IF v_message <> 'Le contrat appliqué doit être déterminé avant l''affectation.' THEN
      RAISE EXCEPTION 'REGIME_ROUVERTE I3 : refus inattendu : %', v_message;
    END IF;
  END;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
END
$rr_pool_urgence$;
RESET ROLE;

DO $rr_pool_urgence_etat$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.missions
                  WHERE id = '7e9a0000-0000-4000-8000-000000000018' AND statut = 'OUVERTE'
                    AND soignant_assigne_id IS NULL AND type_contrat_applique IS NULL)
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE I4 : mission du pool urgence modifiée par le refus'; END IF;
END
$rr_pool_urgence_etat$;

ROLLBACK;
