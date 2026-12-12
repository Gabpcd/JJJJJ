-- ═══════════════════════════════════════════════════════════════════════════
-- Réouverture et réattribution d'une mission (migrations du 12/12/2026) :
--   20261212120000_regime_mission_rouverte : missions.type_contrat_applique revient
--     à NULL quand le titulaire est libéré ;
--   20261212121000_contrats_mission_statuts_rupture : RUPTURE_SOIGNANT et
--     RUPTURE_ETAB admis par contrats_mission_statut_check, et terminaux ;
--   20261212122000_pool_urgence_validation_attribution : la validation d'une
--     acceptation du pool d'urgence attribue par fn_finaliser_attribution_mission ;
--   20261212123000_annulation_candidature_contrat_du_soignant : l'annulation d'une candidature
--     acceptée rompt le contrat du soignant qui annule, pas celui d'un ancien titulaire ;
--   20261212131000_rupture_contrat_signe_enregistree : l'annulation ou la rupture écrite par le
--     serveur tient sur un contrat signé des deux côtés (C2bis, O3 ; suite dédiée :
--     tests/security/rupture-contrat-signe.test.sql).
--
-- ⚠️  JAMAIS EN PROD. Staging CI : job « sql-transaction » de validate-pr.yml,
--     après les migrations candidates, sous SAVEPOINT puis ROLLBACK global ;
--     PostgreSQL 17 éphémère et PGlite : tests/postgres/regime-mission-rouverte.pg17.mjs.
--     Vraies routines et vrais déclencheurs ; profils fictifs ; zéro persistance.
--
-- Ce qu'il prouve (missions « au choix », type_contrat_recherche = 'TOUS', sauf N) :
--   A. catalogue : fonctions de déclencheur non SECURITY DEFINER, search_path
--      public, sans EXECUTE pour anon ni authenticated ; déclencheurs actifs ;
--      contrainte des statuts de contrat élargie ; fn_etab_valider_acceptation_urgence
--      SECURITY DEFINER, mêmes droits, inventaire à jour ;
--   B. libération par fn_annuler_mission_soignant : régime NULL, montants identiques
--      à ceux d'une mission jumelle jamais attribuée ;
--   C. annulation d'une candidature acceptée avec contrat (fn_annuler_candidature_soignant),
--      contrat en attente de signatures puis contrat salarié signé : candidature ANNULEE,
--      mission OUVERTE au régime NULL ; contrat non signé RUPTURE_SOIGNANT ; contrat signé
--      RUPTURE_SOIGNANT aussi (C2bis, migration 20261212131000) ; DPAE_ANNULATION enfilée
--      une fois pour le contrat salarié signé, jamais pour le contrat non signé ;
--   D. libération posée par dec_penalite_annulation_tardive : régime NULL ;
--   E. titulaire retiré seul, statut remis à OUVERTE par trg_coherence_statut_soignant :
--      régime NULL ;
--   F. mission attribuée non rouverte : régime inchangé ; régime vidé à la main sur une
--      mission qui garde son titulaire : rétabli ;
--   G. réattribution après réouverture : le régime du nouveau titulaire ;
--   H. mission annulée par l'établissement : régime conservé ;
--   I. pool d'urgence sur une mission rouverte : validation acceptée, régime et paiement
--      du NOUVEAU titulaire (libéral), contrat créé, notification et audit ;
--   J. pool d'urgence sur une mission jamais attribuée : validation acceptée, l'autre
--      acceptation refusée ;
--   K. pool d'urgence, attribution refusée par fn_finaliser_attribution_mission (profil
--      libéral plus vérifié) : success = false avec le message, rien d'écrit (candidatures,
--      mission, contrat, notification, audit), puis l'autre acceptation se valide ;
--   L. pool d'urgence, mission « au choix » sans choix enregistré sur la candidature :
--      success = false, code CHOIX_CONTRAT_ABSENT, rien d'écrit ;
--   M. contrat RUPTURE_SOIGNANT terminal : signature refusée, annulation ultérieure
--      ramenée à la rupture ;
--   N. pool d'urgence sur une mission salariée, candidature sans choix : validation
--      acceptée au régime SALARIE (imposé par la mission) ;
--   O. deux contrats sur la même mission (migration 20261212123000_annulation_candidature_contrat_du_soignant) :
--      le nouveau titulaire annule sa candidature ; seul SON contrat est visé (libéral en attente : RUPTURE_SOIGNANT),
--      le contrat de l'ancien titulaire (salarié signé, ou ANNULE) n'est pas modifié, et la DPAE_ANNULATION n'est
--      enfilée que selon le contrat du nouveau titulaire (salarié signé : une fois, sur ce contrat).
--   Q. candidature acceptée périmée (laissée ACCEPTEE par fn_annuler_mission_soignant) : l'ancien titulaire qui l'annule
--      est refusé (STATUT_INVALIDE), mission réattribuée ou restée OUVERTE ; titulaire actuel, contrats, candidature
--      inchangés ; aucune pénalité, action externalisée, audit ni notification ;
--   P. constat d'une limite documentée : libération annulée par dec_proteger_mission_soignant, régime rétabli mais
--      confirmation TVA remise à zéro (statut_validation_tva NON_REQUISE) ;
--   R. réattribution au même soignant après rupture (revue de la PR web #1237) : nouveau contrat en attente de
--      signatures, signable ; l'ancien reste RUPTURE_SOIGNANT et sa signature est refusée.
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

-- Session d'un compte (claims seulement ; le rôle se pose hors des blocs par SET LOCAL ROLE).
CREATE FUNCTION pg_temp.rr_sous(p_compte text) RETURNS void LANGUAGE sql AS $rr_sous$
  SELECT set_config('request.jwt.claim.role', CASE WHEN p_compte = '' THEN 'service_role' ELSE 'authenticated' END, true),
         set_config('request.jwt.claim.sub', p_compte, true),
         set_config('request.jwt.claims', CASE WHEN p_compte = '' THEN '{"role":"service_role"}'
           ELSE '{"sub":"' || p_compte || '","role":"authenticated"}' END, true);
$rr_sous$;
CREATE FUNCTION pg_temp.rr_id(p_n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $rr_id$
  SELECT ('7e9a0000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid;
$rr_id$;

-- ── A. Catalogue candidat ──────────────────────────────────────────────────
DO $rr_catalogue$
DECLARE
  v_fonction regprocedure := to_regprocedure('public.dec_reinitialiser_regime_mission_rouverte()');
  v_rupture regprocedure := to_regprocedure('public.dec_contrat_rupture_terminale()');
  v_pool regprocedure := to_regprocedure('public.fn_etab_valider_acceptation_urgence(uuid,text,text)');
BEGIN
  IF session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE : maintenance isolée requise (postgres)';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id::text LIKE '7e9a0000-%')
     OR EXISTS (SELECT 1 FROM public.missions WHERE id::text LIKE '7e9a0000-%')
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE : identifiants de fixture déjà présents'; END IF;

  IF v_fonction IS NULL OR v_rupture IS NULL OR v_pool IS NULL THEN RAISE EXCEPTION 'REGIME_ROUVERTE A1 : fonction absente'; END IF;
  IF (SELECT bool_or(p.prosecdef) FROM pg_proc p WHERE p.oid IN (v_fonction, v_rupture))
     OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid IN (v_fonction, v_rupture)
                  AND p.proconfig IS DISTINCT FROM ARRAY['search_path=public'])
     OR has_function_privilege('anon', v_fonction, 'EXECUTE')
     OR has_function_privilege('authenticated', v_fonction, 'EXECUTE')
     OR has_function_privilege('anon', v_rupture, 'EXECUTE')
     OR has_function_privilege('authenticated', v_rupture, 'EXECUTE')
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE A2 : SECURITY DEFINER, search_path ou droits inattendus'; END IF;

  IF (SELECT count(*) FROM pg_trigger t
       WHERE t.tgrelid = 'public.missions'::regclass AND NOT t.tgisinternal AND t.tgfoid = v_fonction
         AND t.tgenabled = 'O' AND (t.tgtype & 2) <> 0 AND (t.tgtype & 16) <> 0 AND t.tgattr = ''::int2vector
         AND t.tgname IN ('dec_0_regime_mission_rouverte', 'zzzz_0_regime_mission_rouverte')) <> 2
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t
       WHERE t.tgrelid = 'public.contrats_mission'::regclass AND NOT t.tgisinternal AND t.tgfoid = v_rupture
         AND t.tgenabled = 'O' AND t.tgname = 'dec_contrat_rupture_terminale')
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE A3 : déclencheurs absents ou inactifs'; END IF;

  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
       WHERE c.conrelid = 'public.contrats_mission'::regclass AND c.conname = 'contrats_mission_statut_check')
     NOT LIKE '%''RUPTURE_SOIGNANT''::text, ''RUPTURE_ETAB''::text%'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE A4 : contrainte des statuts de contrat non élargie'; END IF;

  IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_pool)
     OR NOT has_function_privilege('authenticated', v_pool, 'EXECUTE')
     OR has_function_privilege('anon', v_pool, 'EXECUTE')
     OR NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i, pg_proc p
                     WHERE i.signature = 'fn_etab_valider_acceptation_urgence(uuid,text,text)' AND p.oid = v_pool
                       AND i.definition_md5 = md5(p.prosrc) AND i.categorie = 'MIXTE_TENANT_ADMIN')
     OR (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_pool) !~ 'fn_finaliser_attribution_mission\('
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE A5 : fn_etab_valider_acceptation_urgence inattendue'; END IF;

  IF NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i, pg_proc p
                  WHERE i.signature = 'fn_annuler_candidature_soignant(uuid,text,text,text)'
                    AND p.oid = 'public.fn_annuler_candidature_soignant(uuid,text,text,text)'::regprocedure
                    AND p.prosecdef AND i.definition_md5 = md5(p.prosrc)
                    AND p.prosrc ~ 'AND soignant_id = v_candidature\.soignant_id'
                    AND p.prosrc ~ 'AND soignant_assigne_id = v_candidature\.soignant_id')
     OR has_function_privilege('anon', 'public.fn_annuler_candidature_soignant(uuid,text,text,text)'::regprocedure, 'EXECUTE')
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE A6 : fn_annuler_candidature_soignant inattendue'; END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_proc p
                  WHERE p.oid = 'public.fn_finaliser_attribution_mission(uuid,uuid,text)'::regprocedure AND p.prosecdef
                    AND p.prosrc ~ 'AND statut NOT IN \(''ANNULE'', ''RUPTURE_SOIGNANT'', ''RUPTURE_ETAB''\)')
     OR has_function_privilege('authenticated', 'public.fn_finaliser_attribution_mission(uuid,uuid,text)'::regprocedure, 'EXECUTE')
     OR (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_rupture) ~ 'soignant_assigne_id'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE A7 : contrat rompu encore réutilisable ou signable'; END IF;
END
$rr_catalogue$;

-- ── Fixtures (service) ─────────────────────────────────────────────────────
-- 01 établissement (mandat SEPA posé : garde d'assignation), 03 soignant salarié, 04 soignant libéral ;
-- deux sages-femmes, profession ouverte aux deux régimes.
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

-- Missions 9 h-17 h à 30 €/h, un jour distinct chacune en juin-juillet 2035 (jamais d'annulation tardive, aucun
-- chevauchement pour un même soignant) : 10 jumelle jamais attribuée (même jour de la semaine que 11), 11 B, 12 C,
-- 13 D, 14 E, 15 F, 16 H (titulaire gardé), 17 H (titulaire retiré), 18 I, 19 C (contrat signé), 20 J, 21 K, 22 L,
-- 23 N (mission salariée), 24 et 25 O (deux contrats sur la même mission). Urgentes : 18, 20 à 23.
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures,
  taux_horaire_base, statut, type_contrat_recherche, est_urgente)
SELECT pg_temp.rr_id(n), '7e9a0000-0000-4000-8000-000000000001',
       'Banc régime ' || n, 'SAGE_FEMME', (jour || ' 09:00+02')::timestamptz, (jour || ' 17:00+02')::timestamptz,
       8, 30, 'OUVERTE', CASE WHEN n = 23 THEN 'SALARIE' ELSE 'TOUS' END, n = 18 OR n >= 20
  FROM (VALUES (10, '2035-06-05'), (11, '2035-06-12'), (12, '2035-06-13'), (13, '2035-06-14'), (14, '2035-06-15'),
               (15, '2035-06-19'), (16, '2035-06-20'), (17, '2035-06-21'), (18, '2035-06-22'), (19, '2035-06-26'),
               (20, '2035-06-27'), (21, '2035-06-28'), (22, '2035-06-29'), (23, '2035-07-03'), (24, '2035-07-05'),
               (25, '2035-07-06')) AS t(n, jour);

-- Attributions par le seul écrivain du régime (fn_finaliser_attribution_mission) : LIBERAL au libéral, SALARIE au salarié.
DO $rr_attributions$
DECLARE
  v_cas record;
  v_r jsonb;
BEGIN
  FOR v_cas IN SELECT * FROM (VALUES
      (11, 4, 'LIBERAL'), (13, 4, 'LIBERAL'), (14, 4, 'LIBERAL'), (15, 4, 'LIBERAL'),
      (16, 3, 'SALARIE'), (17, 4, 'LIBERAL'), (18, 3, 'SALARIE'), (12, 3, 'SALARIE'), (19, 3, 'SALARIE')
    ) AS t(n, s, choix)
  LOOP
    v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(v_cas.n), pg_temp.rr_id(v_cas.s), v_cas.choix);
    IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'REGIME_ROUVERTE 00 : attribution % refusée : %', v_cas.n, v_r;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.missions
       WHERE id::text LIKE '7e9a0000-%' AND statut = 'ASSIGNEE'
         AND type_contrat_applique::text = choix_contrat_soignant) <> 9
     OR (SELECT count(*) FROM public.contrats_mission
          WHERE mission_id IN (pg_temp.rr_id(12), pg_temp.rr_id(19)) AND statut = 'EN_ATTENTE_SIGNATURES') <> 2
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE 00 : régime ou contrat non posé à l''attribution'; END IF;
END
$rr_attributions$;

-- C : contrat de la mission 19 signé des deux côtés (CDD salarié) ; candidatures acceptées des missions 12 et 19.
UPDATE public.contrats_mission
   SET statut = 'SIGNE_COMPLET', signature_soignant = true, signature_soignant_le = now(),
       signature_etablissement = true, signature_etablissement_le = now(), modifie_le = now()
 WHERE mission_id = pg_temp.rr_id(19);
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, acceptee_a, type_contrat_choisi)
VALUES (pg_temp.rr_id(112), pg_temp.rr_id(12), pg_temp.rr_id(3), 'ACCEPTEE', now() - interval '2 days', 'SALARIE'),
       (pg_temp.rr_id(119), pg_temp.rr_id(19), pg_temp.rr_id(3), 'ACCEPTEE', now() - interval '2 days', 'SALARIE');
SELECT set_config('jolene.admin_seed_override_reason', '', true);

-- ── B et C. Libérations par les RPC du soignant ────────────────────────────
SET LOCAL ROLE authenticated;
DO $rr_rpc_soignant$
DECLARE
  v_r jsonb;
  v_n int;
BEGIN
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000004');
  v_r := public.fn_annuler_mission_soignant(pg_temp.rr_id(11), 'Suite régime : annulation');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE B0 : fn_annuler_mission_soignant refusée : %', v_r;
  END IF;

  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000003');
  FOREACH v_n IN ARRAY ARRAY[112, 119] LOOP
    v_r := public.fn_annuler_candidature_soignant(pg_temp.rr_id(v_n), 'AUTRE', 'Suite régime : candidature retirée', NULL);
    IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'REGIME_ROUVERTE C0 : fn_annuler_candidature_soignant (%) refusée : %', v_n, v_r;
    END IF;
  END LOOP;
  PERFORM pg_temp.rr_sous('');
END
$rr_rpc_soignant$;
RESET ROLE;

-- ── D, E, F, H. Écritures directes en contexte système (auth.uid() NULL) ───
UPDATE public.missions SET statut = 'ANNULEE_PAR_SOIGNANT', modifie_le = now() WHERE id = pg_temp.rr_id(13);
UPDATE public.missions SET soignant_assigne_id = NULL, modifie_le = now() WHERE id = pg_temp.rr_id(14);
UPDATE public.missions SET description = 'Suite régime : mise à jour sans rapport', modifie_le = now() WHERE id = pg_temp.rr_id(15);
UPDATE public.missions SET statut = 'ANNULEE_PAR_ETABLISSEMENT', modifie_le = now() WHERE id = pg_temp.rr_id(16);
UPDATE public.missions SET statut = 'ANNULEE_PAR_ETABLISSEMENT', soignant_assigne_id = NULL, modifie_le = now()
 WHERE id = pg_temp.rr_id(17);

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
      ('C', 19, 'OUVERTE', false, NULL),
      ('D', 13, 'OUVERTE', false, NULL),
      ('E', 14, 'OUVERTE', false, NULL),
      ('F', 15, 'ASSIGNEE', true, 'LIBERAL'),
      ('H', 16, 'ANNULEE_PAR_ETABLISSEMENT', true, 'SALARIE'),
      ('H', 17, 'ANNULEE_PAR_ETABLISSEMENT', false, 'LIBERAL')
    ) AS t(chemin, n, statut, titulaire, regime)
  LOOP
    SELECT statut::text AS statut, soignant_assigne_id, type_contrat_applique::text AS regime INTO v_m
      FROM public.missions WHERE id = pg_temp.rr_id(v_cas.n);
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
    INTO v_jumelle FROM public.missions WHERE id = pg_temp.rr_id(10);
  SELECT jsonb_build_object('brut', total_brut, 'net', net_a_payer, 'net_estime', net_estime, 'ifm', montant_ifm,
           'icp', montant_icp, 'commission_ht', montant_commission_ht, 'taux_plafonne', taux_rist_plafonne)
    INTO v_rouverte FROM public.missions WHERE id = pg_temp.rr_id(11);
  IF v_jumelle->>'net' IS NULL OR v_rouverte IS DISTINCT FROM v_jumelle THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE B2 : montants de la mission rouverte % différents de la jumelle jamais attribuée %',
      v_rouverte, v_jumelle;
  END IF;

  -- C : candidatures annulées.
  IF (SELECT count(*) FROM public.candidatures
       WHERE id IN (pg_temp.rr_id(112), pg_temp.rr_id(119)) AND statut = 'ANNULEE') <> 2
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE C1 : candidatures non annulées'; END IF;
  -- Contrat en attente de signatures : rompu par le soignant (refusé par la contrainte avant la migration 121000).
  IF (SELECT statut FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(12)) IS DISTINCT FROM 'RUPTURE_SOIGNANT'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE C2 : contrat non signé non rompu : %',
    (SELECT statut FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(12)); END IF;
  -- Contrat salarié signé des deux côtés : rompu lui aussi. Avant la migration 20261212131000, dec_proteger_signature_contrat
  -- recalculait le statut depuis les deux signatures à chaque UPDATE et RUPTURE_SOIGNANT redevenait SIGNE_COMPLET, sans
  -- erreur ; le statut terminal écrit par le serveur est désormais conservé.
  IF (SELECT statut FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(19)) IS DISTINCT FROM 'RUPTURE_SOIGNANT'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE C2bis : contrat signé non rompu : %',
    (SELECT statut FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(19)); END IF;
  -- DPAE_ANNULATION : seulement dans le cas prévu par la fonction (contrat salarié SIGNE_COMPLET au moment de l'annulation,
  -- lu avant la libération de la mission depuis 20261212131000), donc pour 119, une fois.
  IF EXISTS (SELECT 1 FROM public.externalisation_actions
              WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rr_id(112))
     OR (SELECT count(*) FROM public.externalisation_actions
          WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rr_id(119)
            AND payload->>'motif' = 'ANNULATION_SOIGNANT') <> 1
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE C3 : DPAE_ANNULATION hors du cas prévu'; END IF;
END
$rr_etats$;

-- F (suite) : régime vidé à la main sur une mission qui garde son titulaire → rétabli.
UPDATE public.missions SET type_contrat_applique = NULL, modifie_le = now() WHERE id = pg_temp.rr_id(15);
DO $rr_retabli$
BEGIN
  IF (SELECT type_contrat_applique::text FROM public.missions WHERE id = pg_temp.rr_id(15)) IS DISTINCT FROM 'LIBERAL'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE F2 : régime d''une mission qui garde son titulaire non rétabli'; END IF;
END
$rr_retabli$;

-- ── M. Contrat rompu : terminal ────────────────────────────────────────────
DO $rr_rupture$
DECLARE
  v_etat text;
  v_message text;
BEGIN
  BEGIN
    UPDATE public.contrats_mission SET signature_soignant = true, signature_soignant_le = now(),
           statut = 'SIGNE_SOIGNANT' WHERE mission_id = pg_temp.rr_id(12);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
  END;
  IF v_etat IS DISTINCT FROM '23514' OR v_message <> 'Ce contrat ne peut plus être signé.' THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE M1 : signature d''un contrat rompu non refusée (% %)', v_etat, v_message;
  END IF;
  -- Annulation ultérieure de la mission rouverte (dec_annuler_contrat_si_mission_annulee) : rupture conservée.
  UPDATE public.missions SET statut = 'ANNULEE_PAR_ETABLISSEMENT', modifie_le = now() WHERE id = pg_temp.rr_id(12);
  IF (SELECT statut FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(12)) IS DISTINCT FROM 'RUPTURE_SOIGNANT'
     OR (SELECT signature_soignant FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(12))
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE M2 : contrat rompu modifié'; END IF;
END
$rr_rupture$;

-- ── G. Réattribution après réouverture ─────────────────────────────────────
DO $rr_reattribution$
DECLARE
  v_r jsonb;
  v_m record;
BEGIN
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(11), pg_temp.rr_id(3), 'SALARIE');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE G0 : réattribution refusée : %', v_r;
  END IF;
  SELECT statut::text AS statut, soignant_assigne_id, type_contrat_applique::text AS regime, type_paiement_soignant,
         mode_paiement_soignant
    INTO v_m FROM public.missions WHERE id = pg_temp.rr_id(11);
  IF v_m.statut <> 'ASSIGNEE' OR v_m.soignant_assigne_id <> pg_temp.rr_id(3)
     OR v_m.regime IS DISTINCT FROM 'SALARIE' OR v_m.type_paiement_soignant IS DISTINCT FROM 'BULLETIN_PAIE'
     OR v_m.mode_paiement_soignant IS DISTINCT FROM 'DIRECT'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE G1 : réattribution : statut %, régime %, paiement % / %',
    v_m.statut, v_m.regime, v_m.type_paiement_soignant, v_m.mode_paiement_soignant; END IF;
END
$rr_reattribution$;

-- ── I, J, K. Pool d'urgence : acceptations des soignants ───────────────────
-- I : 18 libérée par le salarié, acceptée par le libéral. J : 20 acceptée par les deux. K : 21 acceptée par les deux.
SET LOCAL ROLE authenticated;
DO $rr_pool_acceptations$
DECLARE
  v_r jsonb;
  v_cas record;
BEGIN
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000003');
  v_r := public.fn_annuler_mission_soignant(pg_temp.rr_id(18), 'Suite régime : urgence');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE I0 : libération refusée : %', v_r;
  END IF;
  FOR v_cas IN SELECT * FROM (VALUES (18, 4, 'LIBERAL'), (20, 3, 'SALARIE'), (20, 4, 'LIBERAL'),
                                     (21, 4, 'LIBERAL'), (21, 3, 'SALARIE')) AS t(n, s, choix)
  LOOP
    PERFORM pg_temp.rr_sous(pg_temp.rr_id(v_cas.s)::text);
    v_r := public.fn_accepter_mission_urgence(pg_temp.rr_id(v_cas.n));
    IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE OR v_r->>'choix_contrat' IS DISTINCT FROM v_cas.choix THEN
      RAISE EXCEPTION 'REGIME_ROUVERTE I1 : acceptation urgente % par % : %', v_cas.n, v_cas.s, v_r;
    END IF;
    PERFORM set_config('rr.cand_' || v_cas.n || '_' || v_cas.s, v_r->>'candidature_id', true);
  END LOOP;
  PERFORM pg_temp.rr_sous('');
END
$rr_pool_acceptations$;
RESET ROLE;

-- L : candidature « au choix » sans choix enregistré ; N : mission salariée, candidature sans choix (insérées en service,
-- comme une candidature antérieure au champ type_contrat_choisi).
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, message, type_contrat_choisi)
VALUES (pg_temp.rr_id(122), pg_temp.rr_id(22), pg_temp.rr_id(3), 'EN_ATTENTE_VALIDATION_ETAB', 'Suite régime : sans choix', NULL),
       (pg_temp.rr_id(123), pg_temp.rr_id(23), pg_temp.rr_id(3), 'EN_ATTENTE_VALIDATION_ETAB', 'Suite régime : sans choix', NULL);
-- Validations par l'établissement (résultats gardés pour les contrôles hors rôle) : I, J, L, N, puis K après que le
-- profil libéral a cessé d'être vérifié entre l'acceptation et la validation.
CREATE FUNCTION pg_temp.rr_valider(p_cas text, p_candidature uuid) RETURNS void LANGUAGE plpgsql AS $rr_valider$
BEGIN
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000001');
  PERFORM set_config('rr.resultat_' || p_cas,
    public.fn_etab_valider_acceptation_urgence(p_candidature, 'VALIDER', NULL)::text, true);
  PERFORM pg_temp.rr_sous('');
END
$rr_valider$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.rr_valider('I', current_setting('rr.cand_18_4')::uuid);
SELECT pg_temp.rr_valider('J', current_setting('rr.cand_20_3')::uuid);
SELECT pg_temp.rr_valider('L', pg_temp.rr_id(122));
SELECT pg_temp.rr_valider('N', pg_temp.rr_id(123));
RESET ROLE;
UPDATE public.soignants SET siret_liberal_verifie = false WHERE id = pg_temp.rr_id(4);
SET LOCAL ROLE authenticated;
SELECT pg_temp.rr_valider('K', current_setting('rr.cand_21_4')::uuid);
RESET ROLE;

DO $rr_pool_controles$
DECLARE
  v_cas record;
  v_r jsonb;
  v_m record;
BEGIN
  -- Validations acceptées : I (mission rouverte, régime du NOUVEAU titulaire), J (jamais attribuée), N (salariée).
  FOR v_cas IN SELECT * FROM (VALUES
      ('I', 18, 4, 'LIBERAL', 'NOTE_HONORAIRES', current_setting('rr.cand_18_4')::uuid),
      ('J', 20, 3, 'SALARIE', 'BULLETIN_PAIE', current_setting('rr.cand_20_3')::uuid),
      ('N', 23, 3, 'SALARIE', 'BULLETIN_PAIE', pg_temp.rr_id(123))
    ) AS t(cas, n, s, regime, paiement, candidature)
  LOOP
    v_r := current_setting('rr.resultat_' || v_cas.cas)::jsonb;
    IF v_r IS DISTINCT FROM jsonb_build_object('success', true, 'action', 'VALIDER', 'mission_id', pg_temp.rr_id(v_cas.n)) THEN
      RAISE EXCEPTION 'REGIME_ROUVERTE %1 : validation refusée ou retour modifié : %', v_cas.cas, v_r;
    END IF;
    SELECT statut::text AS statut, soignant_assigne_id, type_contrat_applique::text AS regime, type_paiement_soignant
      INTO v_m FROM public.missions WHERE id = pg_temp.rr_id(v_cas.n);
    IF v_m.statut <> 'ASSIGNEE' OR v_m.soignant_assigne_id IS DISTINCT FROM pg_temp.rr_id(v_cas.s)
       OR v_m.regime IS DISTINCT FROM v_cas.regime OR v_m.type_paiement_soignant IS DISTINCT FROM v_cas.paiement
    THEN RAISE EXCEPTION 'REGIME_ROUVERTE %2 : mission % : statut %, régime %, paiement %',
      v_cas.cas, v_cas.n, v_m.statut, v_m.regime, v_m.type_paiement_soignant; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.contrats_mission
                    WHERE mission_id = pg_temp.rr_id(v_cas.n) AND soignant_id = pg_temp.rr_id(v_cas.s)
                      AND statut = 'EN_ATTENTE_SIGNATURES')
       OR (SELECT statut FROM public.candidatures WHERE id = v_cas.candidature) <> 'ACCEPTEE'
       OR (SELECT count(*) FROM public.notifications
            WHERE destinataire_id = pg_temp.rr_id(v_cas.s) AND type = 'MISSION_ASSIGNEE'
              AND id_ressource = pg_temp.rr_id(v_cas.n)) <> 1
       OR (SELECT count(*) FROM public.journaux_audit
            WHERE action = 'POOL_URGENCE_VALIDATION_ETAB' AND id_ressource = v_cas.candidature) <> 1
    THEN RAISE EXCEPTION 'REGIME_ROUVERTE %3 : contrat, candidature, notification ou audit manquant', v_cas.cas; END IF;
  END LOOP;
  -- J : l'autre acceptation est refusée.
  IF (SELECT statut FROM public.candidatures WHERE id = current_setting('rr.cand_20_4')::uuid) <> 'REFUSEE'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE J4 : autre acceptation non refusée'; END IF;

  -- Validations refusées : K (attribution refusée par fn_finaliser_attribution_mission), L (choix absent). Rien d'écrit.
  v_r := current_setting('rr.resultat_K')::jsonb;
  IF v_r->>'success' IS DISTINCT FROM 'false'
     OR v_r->>'error' IS DISTINCT FROM 'Votre profil libéral doit être actif, avec SIRET et identité vérifiés.' THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE K1 : refus attendu : %', v_r;
  END IF;
  v_r := current_setting('rr.resultat_L')::jsonb;
  IF v_r IS DISTINCT FROM jsonb_build_object('success', false, 'code', 'CHOIX_CONTRAT_ABSENT', 'error',
       'Le régime choisi par le soignant (salarié ou libéral) n''est pas enregistré pour cette acceptation : elle ne peut pas être validée.') THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE L1 : refus attendu : %', v_r;
  END IF;
  FOR v_cas IN SELECT * FROM (VALUES ('K', 21), ('L', 22)) AS t(cas, n) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.missions WHERE id = pg_temp.rr_id(v_cas.n) AND statut = 'OUVERTE'
                      AND soignant_assigne_id IS NULL AND type_contrat_applique IS NULL)
       OR EXISTS (SELECT 1 FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(v_cas.n))
       OR EXISTS (SELECT 1 FROM public.candidatures
                   WHERE mission_id = pg_temp.rr_id(v_cas.n) AND statut <> 'EN_ATTENTE_VALIDATION_ETAB')
       OR EXISTS (SELECT 1 FROM public.notifications WHERE type = 'MISSION_ASSIGNEE' AND id_ressource = pg_temp.rr_id(v_cas.n))
       OR EXISTS (SELECT 1 FROM public.journaux_audit j JOIN public.candidatures c ON c.id = j.id_ressource
                   WHERE j.action = 'POOL_URGENCE_VALIDATION_ETAB' AND c.mission_id = pg_temp.rr_id(v_cas.n))
    THEN RAISE EXCEPTION 'REGIME_ROUVERTE %2 : état partiel après un refus de validation', v_cas.cas; END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.candidatures WHERE mission_id = pg_temp.rr_id(21)) <> 2 THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE K3 : acceptations de la mission 21 attendues : 2';
  END IF;
END
$rr_pool_controles$;

-- K (suite) : l'autre acceptation de la mission 21 se valide ensuite normalement.
SET LOCAL ROLE authenticated;
DO $rr_pool_reprise$
BEGIN
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000001');
  PERFORM set_config('rr.resultat_K_reprise',
    public.fn_etab_valider_acceptation_urgence(current_setting('rr.cand_21_3')::uuid, 'VALIDER', NULL)::text, true);
  PERFORM pg_temp.rr_sous('');
END
$rr_pool_reprise$;
RESET ROLE;
DO $rr_pool_reprise_controle$
BEGIN
  IF (current_setting('rr.resultat_K_reprise')::jsonb)->>'success' IS DISTINCT FROM 'true'
     OR NOT EXISTS (SELECT 1 FROM public.missions WHERE id = pg_temp.rr_id(21) AND statut = 'ASSIGNEE'
                       AND soignant_assigne_id = pg_temp.rr_id(3) AND type_contrat_applique::text = 'SALARIE')
     OR (SELECT statut FROM public.candidatures WHERE id = current_setting('rr.cand_21_4')::uuid) <> 'REFUSEE'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE K4 : reprise après refus : %', current_setting('rr.resultat_K_reprise'); END IF;
END
$rr_pool_reprise_controle$;

-- ── O. Deux contrats sur la même mission : le nouveau titulaire annule sa candidature ──────────────────────────────
-- 24 : ancien titulaire salarié (contrat CDD signé, ANNULE à sa libération depuis 20261212131000), nouveau titulaire libéral
--      (contrat en attente). 25 : ancien titulaire libéral (contrat ANNULE à sa libération), nouveau titulaire salarié
--      (contrat signé). Le nouveau titulaire annule : seul SON contrat est visé, la DPAE_ANNULATION suit SON contrat.
UPDATE public.soignants SET siret_liberal_verifie = true WHERE id = pg_temp.rr_id(4); -- rétabli après le cas K
DO $rr_deux_contrats_attribution$
DECLARE
  v_r jsonb;
BEGIN
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(24), pg_temp.rr_id(3), 'SALARIE');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE O0 : %', v_r; END IF;
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(25), pg_temp.rr_id(4), 'LIBERAL');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE O0 : %', v_r; END IF;
END
$rr_deux_contrats_attribution$;
UPDATE public.contrats_mission
   SET statut = 'SIGNE_COMPLET', signature_soignant = true, signature_soignant_le = now(),
       signature_etablissement = true, signature_etablissement_le = now(), modifie_le = now()
 WHERE mission_id = pg_temp.rr_id(24);
SET LOCAL ROLE authenticated;
DO $rr_deux_contrats_liberation$
DECLARE
  v_r jsonb;
BEGIN
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000003');
  v_r := public.fn_annuler_mission_soignant(pg_temp.rr_id(24), 'Suite régime : deux contrats');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE O1 : %', v_r; END IF;
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000004');
  v_r := public.fn_annuler_mission_soignant(pg_temp.rr_id(25), 'Suite régime : deux contrats');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE O1 : %', v_r; END IF;
  PERFORM pg_temp.rr_sous('');
END
$rr_deux_contrats_liberation$;
RESET ROLE;
DO $rr_deux_contrats_reattribution$
DECLARE
  v_r jsonb;
BEGIN
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(24), pg_temp.rr_id(4), 'LIBERAL');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE O2 : %', v_r; END IF;
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(25), pg_temp.rr_id(3), 'SALARIE');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE O2 : %', v_r; END IF;
END
$rr_deux_contrats_reattribution$;
UPDATE public.contrats_mission
   SET statut = 'SIGNE_COMPLET', signature_soignant = true, signature_soignant_le = now(),
       signature_etablissement = true, signature_etablissement_le = now(), modifie_le = now()
 WHERE mission_id = pg_temp.rr_id(25) AND soignant_id = pg_temp.rr_id(3);
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, acceptee_a, type_contrat_choisi)
VALUES (pg_temp.rr_id(124), pg_temp.rr_id(24), pg_temp.rr_id(4), 'ACCEPTEE', now() - interval '2 days', 'LIBERAL'),
       (pg_temp.rr_id(125), pg_temp.rr_id(25), pg_temp.rr_id(3), 'ACCEPTEE', now() - interval '2 days', 'SALARIE');
CREATE TEMP TABLE rr_contrats_anciens AS
  SELECT c.id, c.mission_id, c.statut, c.modifie_le FROM public.contrats_mission c
   WHERE (c.mission_id, c.soignant_id) IN ((pg_temp.rr_id(24), pg_temp.rr_id(3)), (pg_temp.rr_id(25), pg_temp.rr_id(4)));
DO $rr_deux_contrats_etat$
BEGIN
  IF (SELECT count(*) FROM public.contrats_mission WHERE mission_id IN (pg_temp.rr_id(24), pg_temp.rr_id(25))) <> 4
     OR (SELECT string_agg(statut, ',' ORDER BY mission_id) FROM rr_contrats_anciens) <> 'ANNULE,ANNULE'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE O3 : contrats des anciens titulaires inattendus : %',
    (SELECT jsonb_agg(jsonb_build_object('m', right(mission_id::text, 2), 's', statut)) FROM rr_contrats_anciens); END IF;
END
$rr_deux_contrats_etat$;
SET LOCAL ROLE authenticated;
DO $rr_deux_contrats_annulation$
DECLARE
  v_r jsonb;
BEGIN
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000004');
  v_r := public.fn_annuler_candidature_soignant(pg_temp.rr_id(124), 'AUTRE', 'Suite régime : deux contrats', NULL);
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE O4 : %', v_r; END IF;
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000003');
  v_r := public.fn_annuler_candidature_soignant(pg_temp.rr_id(125), 'AUTRE', 'Suite régime : deux contrats', NULL);
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE O4 : %', v_r; END IF;
  PERFORM pg_temp.rr_sous('');
END
$rr_deux_contrats_annulation$;
RESET ROLE;
DO $rr_deux_contrats_controle$
DECLARE
  v_nouveau_25 uuid := (SELECT id FROM public.contrats_mission
                         WHERE mission_id = pg_temp.rr_id(25) AND soignant_id = pg_temp.rr_id(3));
BEGIN
  -- Contrats des anciens titulaires : inchangés (statut et date de modification).
  IF EXISTS (SELECT 1 FROM rr_contrats_anciens a JOIN public.contrats_mission c ON c.id = a.id
              WHERE c.statut IS DISTINCT FROM a.statut OR c.modifie_le IS DISTINCT FROM a.modifie_le)
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE O5 : contrat d''un ancien titulaire modifié'; END IF;
  -- 24 : contrat libéral en attente du nouveau titulaire rompu ; aucune DPAE_ANNULATION (contrat non salarié).
  IF (SELECT statut FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(24) AND soignant_id = pg_temp.rr_id(4))
     IS DISTINCT FROM 'RUPTURE_SOIGNANT'
     OR EXISTS (SELECT 1 FROM public.externalisation_actions
                 WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rr_id(124))
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE O6 : mission 24, contrat du nouveau titulaire non rompu ou DPAE enfilée'; END IF;
  -- 25 : contrat salarié signé du nouveau titulaire : DPAE_ANNULATION une fois, sur CE contrat (rompu :
  -- RUPTURE_SOIGNANT depuis 20261212131000).
  IF (SELECT count(*) FROM public.externalisation_actions
       WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rr_id(125)) <> 1
     OR (SELECT (payload->>'contrat_id')::uuid FROM public.externalisation_actions
          WHERE type_action = 'DPAE_ANNULATION' AND source_id = pg_temp.rr_id(125)) IS DISTINCT FROM v_nouveau_25
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE O7 : DPAE_ANNULATION de la mission 25 hors du contrat du nouveau titulaire'; END IF;
  IF (SELECT count(*) FROM public.candidatures WHERE id IN (pg_temp.rr_id(124), pg_temp.rr_id(125)) AND statut = 'ANNULEE') <> 2
     OR (SELECT count(*) FROM public.missions WHERE id IN (pg_temp.rr_id(24), pg_temp.rr_id(25)) AND statut = 'OUVERTE'
           AND soignant_assigne_id IS NULL AND type_contrat_applique IS NULL) <> 2
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE O8 : candidatures ou missions inattendues'; END IF;
END
$rr_deux_contrats_controle$;

-- ── Q. Candidature acceptée périmée : l'ancien titulaire ne peut plus l'annuler ────────────────────────────────────
-- Revue B8 de la PR #1236 (B1). fn_annuler_mission_soignant laisse la candidature ACCEPTEE (hors périmètre). 26 : le
-- salarié annule la mission, réattribuée au libéral, puis appelle l'annulation de sa candidature. 27 : même chose sans
-- réattribution (mission restée OUVERTE). Attendu : refus STATUT_INVALIDE, et rien d'écrit (candidature, mission,
-- contrats, pénalité, action externalisée, audit, notification).
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures,
  taux_horaire_base, statut, type_contrat_recherche, est_urgente)
SELECT pg_temp.rr_id(n), '7e9a0000-0000-4000-8000-000000000001',
       'Banc régime ' || n, 'SAGE_FEMME', (jour || ' 09:00+02')::timestamptz, (jour || ' 17:00+02')::timestamptz,
       8, 30, 'OUVERTE', 'TOUS', false
  FROM (VALUES (26, '2035-07-10'), (27, '2035-07-12'), (28, '2035-07-13')) AS t(n, jour);
DO $rr_perimee_attribution$
DECLARE
  v_r jsonb;
  v_n int;
BEGIN
  FOREACH v_n IN ARRAY ARRAY[26, 27] LOOP
    v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(v_n), pg_temp.rr_id(3), 'SALARIE');
    IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE Q0 : %', v_r; END IF;
  END LOOP;
END
$rr_perimee_attribution$;
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, acceptee_a, type_contrat_choisi)
VALUES (pg_temp.rr_id(126), pg_temp.rr_id(26), pg_temp.rr_id(3), 'ACCEPTEE', now() - interval '2 days', 'SALARIE'),
       (pg_temp.rr_id(127), pg_temp.rr_id(27), pg_temp.rr_id(3), 'ACCEPTEE', now() - interval '2 days', 'SALARIE');
SET LOCAL ROLE authenticated;
DO $rr_perimee_liberation$
DECLARE
  v_r jsonb;
  v_n int;
BEGIN
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000003');
  FOREACH v_n IN ARRAY ARRAY[26, 27] LOOP
    v_r := public.fn_annuler_mission_soignant(pg_temp.rr_id(v_n), 'Suite régime : candidature périmée');
    IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE Q1 : %', v_r; END IF;
  END LOOP;
  PERFORM pg_temp.rr_sous('');
END
$rr_perimee_liberation$;
RESET ROLE;
DO $rr_perimee_reattribution$
DECLARE
  v_r jsonb;
BEGIN
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(26), pg_temp.rr_id(4), 'LIBERAL');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE Q2 : %', v_r; END IF;
END
$rr_perimee_reattribution$;
CREATE TEMP TABLE rr_perimee_avant AS SELECT
  (SELECT jsonb_object_agg(id::text, jsonb_build_object('statut', statut, 'titulaire', soignant_assigne_id,
            'regime', type_contrat_applique::text)) FROM public.missions WHERE id IN (pg_temp.rr_id(26), pg_temp.rr_id(27))) AS missions,
  (SELECT jsonb_object_agg(id::text, jsonb_build_object('statut', statut, 'soignant', soignant_id, 'signe_s', signature_soignant,
            'signe_e', signature_etablissement)) FROM public.contrats_mission
     WHERE mission_id IN (pg_temp.rr_id(26), pg_temp.rr_id(27))) AS contrats,
  (SELECT count(*) FROM public.evenements_score_soignant WHERE soignant_id = pg_temp.rr_id(3)) AS score,
  (SELECT count(*) FROM public.externalisation_actions) AS actions,
  (SELECT count(*) FROM public.journaux_audit) AS audit,
  (SELECT count(*) FROM public.notifications) AS notifications;
SET LOCAL ROLE authenticated;
DO $rr_perimee_annulation$
BEGIN
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000003');
  PERFORM set_config('rr.resultat_Q_26', public.fn_annuler_candidature_soignant(pg_temp.rr_id(126), 'AUTRE',
    'Suite régime : candidature périmée', NULL)::text, true);
  PERFORM set_config('rr.resultat_Q_27', public.fn_annuler_candidature_soignant(pg_temp.rr_id(127), 'AUTRE',
    'Suite régime : candidature périmée', NULL)::text, true);
  PERFORM pg_temp.rr_sous('');
END
$rr_perimee_annulation$;
RESET ROLE;
DO $rr_perimee_controle$
DECLARE
  v_attendu jsonb := jsonb_build_object('success', false, 'error_code', 'STATUT_INVALIDE',
    'error', 'Cette mission ne vous est plus attribuée : la candidature ne peut plus être annulée.');
  v_avant record;
BEGIN
  SELECT * INTO v_avant FROM rr_perimee_avant;
  IF current_setting('rr.resultat_Q_26')::jsonb IS DISTINCT FROM v_attendu
     OR current_setting('rr.resultat_Q_27')::jsonb IS DISTINCT FROM v_attendu
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE Q3 : refus attendu : % / %',
    current_setting('rr.resultat_Q_26'), current_setting('rr.resultat_Q_27'); END IF;
  -- 26 : le libéral reste titulaire au régime libéral ; 27 : mission restée OUVERTE sans titulaire.
  IF NOT EXISTS (SELECT 1 FROM public.missions WHERE id = pg_temp.rr_id(26) AND statut = 'ASSIGNEE'
                   AND soignant_assigne_id = pg_temp.rr_id(4) AND type_contrat_applique::text = 'LIBERAL')
     OR NOT EXISTS (SELECT 1 FROM public.missions WHERE id = pg_temp.rr_id(27) AND statut = 'OUVERTE'
                      AND soignant_assigne_id IS NULL AND type_contrat_applique IS NULL)
     OR (SELECT jsonb_object_agg(id::text, jsonb_build_object('statut', statut, 'titulaire', soignant_assigne_id,
            'regime', type_contrat_applique::text)) FROM public.missions
          WHERE id IN (pg_temp.rr_id(26), pg_temp.rr_id(27))) IS DISTINCT FROM v_avant.missions
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE Q4 : mission modifiée par une candidature périmée'; END IF;
  -- Contrats : celui du libéral (26) en attente, ceux de l'ancien titulaire ANNULE, tous inchangés.
  IF (SELECT jsonb_object_agg(id::text, jsonb_build_object('statut', statut, 'soignant', soignant_id, 'signe_s', signature_soignant,
            'signe_e', signature_etablissement)) FROM public.contrats_mission
       WHERE mission_id IN (pg_temp.rr_id(26), pg_temp.rr_id(27))) IS DISTINCT FROM v_avant.contrats
     OR (SELECT statut FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(26) AND soignant_id = pg_temp.rr_id(4))
        IS DISTINCT FROM 'EN_ATTENTE_SIGNATURES'
     OR (SELECT count(*) FROM public.contrats_mission WHERE mission_id IN (pg_temp.rr_id(26), pg_temp.rr_id(27))
           AND soignant_id = pg_temp.rr_id(3) AND statut = 'ANNULE') <> 2
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE Q5 : contrat modifié par une candidature périmée'; END IF;
  IF (SELECT count(*) FROM public.candidatures WHERE id IN (pg_temp.rr_id(126), pg_temp.rr_id(127)) AND statut = 'ACCEPTEE') <> 2
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE Q6 : candidature périmée modifiée'; END IF;
  IF (SELECT count(*) FROM public.evenements_score_soignant WHERE soignant_id = pg_temp.rr_id(3)) <> v_avant.score
     OR (SELECT count(*) FROM public.externalisation_actions) <> v_avant.actions
     OR (SELECT count(*) FROM public.journaux_audit) <> v_avant.audit
     OR (SELECT count(*) FROM public.notifications) <> v_avant.notifications
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE Q7 : pénalité, action, audit ou notification écrits par un refus'; END IF;
END
$rr_perimee_controle$;

-- ── P. Limite connue (revue B8 de #1236, remarque 1) : libération annulée par dec_proteger_mission_soignant ──────────
-- Constat, pas un comportement voulu : le premier point d'accroche vide le régime, dec_proteger_mission_soignant
-- rétablit le titulaire (ici en contexte jolene.sync_in_progress), trg_05_proteger_validation_tva_mission voit un régime
-- changé avec titulaire présent et remet la confirmation TVA à zéro ; le second point d'accroche rétablit le régime,
-- pas l'état TVA. Documenté dans l'en-tête de 20261212120000. Si ce constat change, mettre à jour P et l'en-tête.
DO $rr_tva_attribution$
DECLARE
  v_r jsonb;
BEGIN
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(28), pg_temp.rr_id(4), 'LIBERAL');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE P0 : %', v_r; END IF;
END
$rr_tva_attribution$;
SELECT set_config('jolene.tva_mission_managed', 'true', true);
UPDATE public.missions
   SET nature_tva_prestation = 'SOIN_THERAPEUTIQUE_EXONERE', nature_tva_declaree_par = pg_temp.rr_id(1),
       nature_tva_declaree_le = now(), nature_tva_confirmee_soignant = 'SOIN_THERAPEUTIQUE_EXONERE',
       nature_tva_confirmee_par = pg_temp.rr_id(4), nature_tva_confirmee_le = now(), statut_validation_tva = 'CONFIRMEE'
 WHERE id = pg_temp.rr_id(28);
SELECT set_config('jolene.tva_mission_managed', 'false', true);
SELECT set_config('jolene.sync_in_progress', 'true', true);
UPDATE public.missions SET statut = 'OUVERTE', soignant_assigne_id = NULL, modifie_le = now() WHERE id = pg_temp.rr_id(28);
SELECT set_config('jolene.sync_in_progress', '', true);
DO $rr_tva_constat$
DECLARE
  v_m record;
BEGIN
  SELECT statut::text AS statut, soignant_assigne_id, type_contrat_applique::text AS regime, nature_tva_prestation,
         nature_tva_confirmee_soignant, nature_tva_confirmee_par, statut_validation_tva
    INTO v_m FROM public.missions WHERE id = pg_temp.rr_id(28);
  IF v_m.statut <> 'ASSIGNEE' OR v_m.soignant_assigne_id IS DISTINCT FROM pg_temp.rr_id(4) OR v_m.regime IS DISTINCT FROM 'LIBERAL'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE P1 : libération non annulée ou régime non rétabli : %', to_jsonb(v_m); END IF;
  IF v_m.nature_tva_prestation IS DISTINCT FROM 'SOIN_THERAPEUTIQUE_EXONERE'
     OR v_m.nature_tva_confirmee_soignant IS NOT NULL OR v_m.nature_tva_confirmee_par IS NOT NULL
     OR v_m.statut_validation_tva IS DISTINCT FROM 'NON_REQUISE'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE P2 : état TVA différent du constat documenté (mettre à jour P et l''en-tête de 20261212120000) : %',
    to_jsonb(v_m); END IF;
END
$rr_tva_constat$;

-- ── R. Réattribution au même soignant après rupture : nouveau contrat, l'ancien reste rompu ─────────────────────────
-- Revue de la PR web #1237. 29 : le salarié annule sa candidature acceptée (contrat RUPTURE_SOIGNANT, mission OUVERTE),
-- puis le support lui réattribue la mission (fn_assigner_mission_admin → fn_finaliser_attribution_mission).
INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, duree_heures,
  taux_horaire_base, statut, type_contrat_recherche, est_urgente)
VALUES (pg_temp.rr_id(29), '7e9a0000-0000-4000-8000-000000000001', 'Banc régime 29', 'SAGE_FEMME',
        '2035-07-15 09:00+02', '2035-07-15 17:00+02', 8, 30, 'OUVERTE', 'TOUS', false);
DO $rr_rupture_attribution$
DECLARE
  v_r jsonb;
BEGIN
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(29), pg_temp.rr_id(3), 'SALARIE');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE R0 : %', v_r; END IF;
END
$rr_rupture_attribution$;
INSERT INTO public.candidatures (id, mission_id, soignant_id, statut, acceptee_a, type_contrat_choisi)
VALUES (pg_temp.rr_id(129), pg_temp.rr_id(29), pg_temp.rr_id(3), 'ACCEPTEE', now() - interval '2 days', 'SALARIE');
SET LOCAL ROLE authenticated;
DO $rr_rupture_annulation$
DECLARE
  v_r jsonb;
BEGIN
  PERFORM pg_temp.rr_sous('7e9a0000-0000-4000-8000-000000000003');
  v_r := public.fn_annuler_candidature_soignant(pg_temp.rr_id(129), 'AUTRE', 'Suite régime : réattribution', NULL);
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE R1 : %', v_r; END IF;
  PERFORM pg_temp.rr_sous('');
END
$rr_rupture_annulation$;
RESET ROLE;
DO $rr_rupture_reattribution$
DECLARE
  v_ancien uuid := (SELECT id FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(29));
  v_r jsonb;
  v_nouveau uuid;
  v_etat text;
  v_message text;
BEGIN
  IF (SELECT statut FROM public.contrats_mission WHERE id = v_ancien) IS DISTINCT FROM 'RUPTURE_SOIGNANT'
     OR (SELECT statut::text FROM public.missions WHERE id = pg_temp.rr_id(29)) <> 'OUVERTE'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE R2 : rupture non posée'; END IF;
  v_r := public.fn_finaliser_attribution_mission(pg_temp.rr_id(29), pg_temp.rr_id(3), 'SALARIE');
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'REGIME_ROUVERTE R3 : %', v_r; END IF;
  v_nouveau := (v_r->>'contrat_id')::uuid;
  IF v_nouveau IS NULL OR v_nouveau = v_ancien
     OR (SELECT count(*) FROM public.contrats_mission WHERE mission_id = pg_temp.rr_id(29) AND soignant_id = pg_temp.rr_id(3)) <> 2
     OR (SELECT statut FROM public.contrats_mission WHERE id = v_nouveau) IS DISTINCT FROM 'EN_ATTENTE_SIGNATURES'
     OR (SELECT numero_contrat FROM public.contrats_mission WHERE id = v_nouveau) IS DISTINCT FROM v_r->>'contrat_numero'
     OR (SELECT statut FROM public.contrats_mission WHERE id = v_ancien) IS DISTINCT FROM 'RUPTURE_SOIGNANT'
     OR NOT EXISTS (SELECT 1 FROM public.missions WHERE id = pg_temp.rr_id(29) AND statut = 'ASSIGNEE'
                      AND soignant_assigne_id = pg_temp.rr_id(3))
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE R4 : contrat rompu réutilisé ou nouveau contrat absent : % (ancien %)', v_r, v_ancien; END IF;
  -- L'ancien contrat reste non signable, même titulaire revenu.
  BEGIN
    UPDATE public.contrats_mission SET signature_soignant = true, signature_soignant_le = now(), statut = 'SIGNE_SOIGNANT'
     WHERE id = v_ancien;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_etat = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
  END;
  IF v_etat IS DISTINCT FROM '23514' OR v_message <> 'Ce contrat ne peut plus être signé.' THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE R5 : signature du contrat rompu non refusée (% %)', v_etat, v_message;
  END IF;
  -- Le nouveau contrat se signe.
  UPDATE public.contrats_mission SET signature_soignant = true, signature_soignant_le = now(), statut = 'SIGNE_SOIGNANT'
   WHERE id = v_nouveau;
  IF (SELECT statut FROM public.contrats_mission WHERE id = v_nouveau) IS DISTINCT FROM 'SIGNE_SOIGNANT'
     OR (SELECT signature_soignant FROM public.contrats_mission WHERE id = v_ancien)
     OR (SELECT statut FROM public.contrats_mission WHERE id = v_ancien) IS DISTINCT FROM 'RUPTURE_SOIGNANT'
  THEN RAISE EXCEPTION 'REGIME_ROUVERTE R6 : nouveau contrat non signable ou ancien modifié'; END IF;
END
$rr_rupture_reattribution$;

ROLLBACK;
