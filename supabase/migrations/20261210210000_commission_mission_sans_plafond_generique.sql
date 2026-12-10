-- Commission d'une mission non terminée : plus de plafond générique, même calcul que la facture.
--
-- Décision rétablie : 20260714000629_unifier_calcul_financier_mission.sql (14/07/2026) a supprimé
-- fn_calculer_financier_mission et son plafond générique (25 €/h dès que etablissements.rist_plafond_actif,
-- vrai par défaut, donc pour presque tous les établissements privés) ; le plafond ne s'applique plus que par
-- dec_appliquer_plafond_rist (secteur public, régime salarié, profession présente dans rist_plafonds).
-- 20260903203000_resoudre_litiges_paie_salariee.sql (03/09/2026) a recréé la fonction à partir de son ancienne
-- version, plafond générique compris, sous le déclencheur zzzz_calculer_financier : régression, aucune nouvelle
-- règle n'est décidée ici.
--
-- Effets constatés en production le 10/12/2026 (lecture seule) : la commission stockée d'une mission ouverte à plus
-- de 25 €/h était calculée sur 25 €/h (ratio 0,73) alors que la facture, au passage en TERMINEE, l'est sur le taux
-- publié ; le débit escrow du paiement rapide figeait cette valeur ; la rectification d'un litige salarié
-- recalculait brut, net et commission sur 25 €/h.
--
-- Trois redéfinitions, toutes parties des définitions LIVE relues le 10/12/2026 (garde-fous 9.0 n°2) :
--   1. fn_calculer_financier_mission (zzzz_calculer_financier, md5(prosrc) LIVE 0c3fc9261f2a8dfe16c8f62fe3dfa635) :
--      taux = COALESCE(taux_rist_plafonne, taux_horaire_base), valeur posée plus tôt dans la même chaîne par
--      dec_appliquer_plafond_rist ; la fonction ne lit plus rist_plafond_actif ni rist_taux_base_horaire et n'écrit
--      plus rist_plafond_applique ni taux_rist_plafonne. Le reste est inchangé : ce déclencheur reste le seul à
--      recalculer les montants quand les protections (sync_in_progress, appelant non administrateur) ont remis les
--      montants de dec_calculer_finance_mission à leur valeur précédente (créneaux, pointage, création), et le seul
--      à appliquer les heures arbitrées d'un litige (jolene.heures_litige_override).
--   2. dec_calculer_commission (dec_mission_zz_commission, md5 LIVE 2767aab47df4d531744cd751a4faed95) : branche
--      TERMINEE / EN_COURS libéral inchangée ; une mission OUVERTE, ASSIGNEE ou EN_COURS reçoit en plus la
--      commission estimée sur le net que dec_calculer_finance_mission vient de calculer, avec la formule de
--      fn_calculer_financier_mission et le taux figé, ou à défaut celui que fn_geler_mission_a_assignation figera
--      (établissement, groupe, 15) : à l'assignation, la commission stockée est celle de l'escrow et de la
--      facture, bien que ce déclencheur s'exécute avant trg_zz_geler_mission. Sans cela, une mise à jour qui change le net sans toucher les colonnes
--      surveillées par zzzz (passage en ASSIGNEE d'un libéral : plus d'IFM ni d'ICP ; plafond public salarié posé à
--      l'assignation) laissait une commission calculée sur un net périmé.
--   3. fn_trg_escrow_creer_a_confirmation (md5 LIVE 88a4ecdb05a9cde241be2725e48fe9db) : commission_cents est
--      calculée sur le net de la mission avec le taux figé à l'assignation, comme dec_calculer_commission la
--      facturera, et non plus recopiée depuis montant_commission_ttc, qui pouvait dater d'un état antérieur.
--
-- Puis les missions OUVERTE, ASSIGNEE ou EN_COURS non facturées dont la commission stockée ne correspond pas au
-- calcul (ou qui portent encore un taux plafonné par l'ancien déclencheur) sont recalculées par une mise à jour
-- neutre, ligne par ligne, tolérante : un refus d'un déclencheur est compté et signalé par NOTICE, jamais bloquant.
-- Les missions non terminées déjà facturées qui portent encore ce taux plafonné reçoivent le taux seul, sans aucun
-- montant modifié (ligne annulée sinon). Comptes dans la NOTICE COMMISSION_PLAFOND_LIGNES.
-- Aucune mission TERMINEE, EXPIREE ou annulée n'est touchée ; aucun escrow existant n'est modifié (compté seulement).
--
-- Catégorie B9 (paiements, escrow). Pas de BEGIN/COMMIT : la transaction appartient à l'outil de migration.

-- ── 0. Préflight : corps LIVE attendus (ou déjà ceux de cette migration en cas de rejeu) ─────────────────
DO $commission_plafond_avant$
DECLARE
  v_attendu record;
  v_proc record;
BEGIN
  FOR v_attendu IN
    SELECT * FROM (VALUES
      ('public.fn_calculer_financier_mission()', '0c3fc9261f2a8dfe16c8f62fe3dfa635', 'e5f331d1f986b88e27e87334d3727d35'),
      ('public.dec_calculer_commission()', '2767aab47df4d531744cd751a4faed95', 'edc8b93134164873f5296f0ad87be617'),
      ('public.fn_trg_escrow_creer_a_confirmation()', '88a4ecdb05a9cde241be2725e48fe9db', '101f4f7316e2708291777ef8ee3349ab')
    ) AS t(signature, avant, apres)
  LOOP
    SELECT p.prosrc, p.prosecdef, p.proconfig, pg_catalog.pg_get_userbyid(p.proowner) AS proprietaire
      INTO v_proc
      FROM pg_catalog.pg_proc p
     WHERE p.oid = pg_catalog.to_regprocedure(v_attendu.signature);
    IF NOT FOUND
      OR pg_catalog.md5(v_proc.prosrc) NOT IN (v_attendu.avant, v_attendu.apres)
      OR v_proc.prosecdef IS NOT TRUE
      OR v_proc.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
    THEN
      RAISE EXCEPTION 'COMMISSION_PLAFOND_SOURCE_DIVERGENTE : % en base (md5 %) ne correspond plus au corps LIVE relu le 10/12/2026 (md5 %). Migration refusée : repartir de la définition LIVE (CLAUDE.md, garde-fous 9.0 n°2).',
        v_attendu.signature, COALESCE(pg_catalog.md5(v_proc.prosrc), 'fonction absente'), v_attendu.avant;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
     WHERE t.tgrelid = 'public.missions'::regclass AND t.tgname = 'zzzz_calculer_financier' AND NOT t.tgisinternal
       AND t.tgfoid = 'public.fn_calculer_financier_mission()'::regprocedure
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
     WHERE t.tgrelid = 'public.missions'::regclass AND t.tgname = 'dec_mission_plafond_rist' AND NOT t.tgisinternal
       AND t.tgfoid = 'public.dec_appliquer_plafond_rist()'::regprocedure
  ) THEN
    RAISE EXCEPTION 'COMMISSION_PLAFOND_DECLENCHEURS_ABSENTS : zzzz_calculer_financier ou dec_mission_plafond_rist introuvable sur public.missions.';
  END IF;
END;
$commission_plafond_avant$;

-- ── 1. fn_calculer_financier_mission : sans plafond générique ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_calculer_financier_mission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $fn_calculer_financier$
DECLARE
  v_duree numeric;
  v_taux_effectif numeric;
  v_brut_base numeric;
  v_total_majorations numeric;
  v_total_brut numeric;
  v_etab record;
  v_commission_taux numeric;
  v_commission_ht numeric;
  v_commission_tva numeric;
  v_commission_ttc numeric;
  v_has_creneaux boolean;
  v_est_liberal boolean;
  v_taux_ifm numeric;
  v_taux_icp numeric;
  v_override_mission text := current_setting('jolene.heures_litige_mission_id', true);
  v_override_heures text := current_setting('jolene.heures_litige_override', true);
BEGIN
  v_est_liberal := COALESCE(NEW.type_contrat_applique::text, '') = 'LIBERAL'
                OR COALESCE(NEW.type_paiement_soignant::text, '') = 'NOTE_HONORAIRES'
                OR COALESCE(NEW.choix_contrat_soignant, '') = 'LIBERAL';

  IF v_override_mission = NEW.id::text AND NULLIF(v_override_heures, '') IS NOT NULL THEN
    BEGIN
      v_duree := v_override_heures::numeric;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Heures de résolution de litige invalides';
    END;
    IF v_duree::text IN ('NaN', 'Infinity', '-Infinity')
       OR v_duree <= 0 OR v_duree > 168 THEN
      RAISE EXCEPTION 'Heures de résolution de litige hors limites';
    END IF;
  ELSE
    SELECT GREATEST(
      COALESCE(SUM(EXTRACT(EPOCH FROM (fin - debut)) / 3600.0)
        FILTER (WHERE type_creneau = 'PREVISIONNEL' AND NOT est_pause), 0),
      COALESCE(SUM(EXTRACT(EPOCH FROM (fin - debut)) / 3600.0)
        FILTER (WHERE type_creneau = 'EFFECTIF' AND fin IS NOT NULL AND NOT est_pause), 0)
    )
    INTO v_duree
    FROM public.mission_creneaux WHERE mission_id = NEW.id;

    SELECT EXISTS (
      SELECT 1 FROM public.mission_creneaux WHERE mission_id = NEW.id
    ) INTO v_has_creneaux;

    IF NOT v_has_creneaux THEN
      v_duree := COALESCE(
        NEW.duree_heures,
        EXTRACT(EPOCH FROM (NEW.fin_le - NEW.debut_le)) / 3600.0
      );
    END IF;
  END IF;

  NEW.duree_heures := v_duree;

  SELECT taux_majoration_nuit_pourcent, taux_majoration_dimanche_pourcent,
         taux_majoration_ferie_pourcent, taux_commission_negocie
  INTO v_etab
  FROM public.etablissements WHERE id = NEW.etablissement_id;

  -- Taux posé plus tôt dans la même chaîne par dec_appliquer_plafond_rist (seul plafond : secteur public, régime
  -- salarié, profession de rist_plafonds ; décision du 14/07/2026, 20260714000629). Aucun plafond générique ici.
  v_taux_effectif := COALESCE(NEW.taux_rist_plafonne, NEW.taux_horaire_base);

  v_brut_base := v_taux_effectif * v_duree;
  NEW.montant_majoration_nuit := ROUND(
    COALESCE(NEW.heures_nuit, 0) * v_taux_effectif
      * COALESCE(v_etab.taux_majoration_nuit_pourcent, 25) / 100.0,
    2
  );
  NEW.montant_majoration_dimanche := ROUND(
    COALESCE(NEW.heures_dimanche, 0) * v_taux_effectif
      * COALESCE(v_etab.taux_majoration_dimanche_pourcent, 50) / 100.0,
    2
  );
  NEW.montant_majoration_ferie := ROUND(
    COALESCE(NEW.heures_ferie, 0) * v_taux_effectif
      * COALESCE(v_etab.taux_majoration_ferie_pourcent, 100) / 100.0,
    2
  );

  v_total_majorations := COALESCE(NEW.montant_majoration_nuit, 0)
    + COALESCE(NEW.montant_majoration_dimanche, 0)
    + COALESCE(NEW.montant_majoration_ferie, 0);
  v_total_brut := ROUND(v_brut_base + v_total_majorations, 2);
  NEW.total_brut := v_total_brut;

  v_taux_ifm := CASE WHEN v_est_liberal THEN 0 ELSE COALESCE(NEW.taux_ifm, 0.10) END;
  v_taux_icp := CASE WHEN v_est_liberal THEN 0 ELSE COALESCE(NEW.taux_icp, 0.10) END;
  NEW.taux_ifm := v_taux_ifm;
  NEW.taux_icp := v_taux_icp;
  NEW.montant_ifm := ROUND(v_total_brut * v_taux_ifm, 2);
  -- Les congés payés d'un CDD incluent l'IFM dans leur assiette. Conserver
  -- cette assiette canonique évite de sous-estimer à la fois le dû soignant
  -- et la commission calculée ensuite sur ce dû.
  NEW.montant_icp := ROUND((v_total_brut + NEW.montant_ifm) * v_taux_icp, 2);
  NEW.net_a_payer := ROUND(v_total_brut + NEW.montant_ifm + NEW.montant_icp, 2);
  NEW.net_estime := ROUND(NEW.net_a_payer * 0.78, 2);

  v_commission_taux := COALESCE(
    NEW.taux_commission_fige,
    NEW.taux_commission,
    v_etab.taux_commission_negocie,
    public.fn_param_num('commission_defaut_pct', 15)
  );
  NEW.taux_commission := v_commission_taux;
  v_commission_ht := ROUND(NEW.net_a_payer * v_commission_taux / 100.0, 2);
  v_commission_tva := ROUND(v_commission_ht * 0.20, 2);
  v_commission_ttc := ROUND(v_commission_ht + v_commission_tva, 2);
  NEW.montant_commission_ht := v_commission_ht;
  NEW.montant_commission_tva := v_commission_tva;
  NEW.montant_commission_ttc := v_commission_ttc;

  RETURN NEW;
END;
$fn_calculer_financier$;

-- ── 2. dec_calculer_commission : estimation des missions non terminées ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.dec_calculer_commission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $dec_calculer_commission$
DECLARE
    v_taux NUMERIC;
BEGIN
    -- Après dec_mission_z_finance, les colonnes mission décrivent le même
    -- planning. Un delta de facture ne peut modifier uniquement sa commission.
    -- Les pièces comptables restent calculées et payées indépendamment.
    IF (NEW.statut = 'TERMINEE'
        OR (NEW.statut = 'EN_COURS' AND NEW.type_contrat_applique = 'LIBERAL'))
       AND NEW.net_a_payer IS NOT NULL THEN
        v_taux := COALESCE(
            NEW.taux_commission_fige,
            CASE WHEN NEW.statut = 'EN_COURS' THEN NEW.taux_commission ELSE NULL END,
            (SELECT e.taux_commission_negocie FROM etablissements e WHERE e.id = NEW.etablissement_id),
            public.fn_param_num('commission_defaut_pct', 15)
        );

        NEW.taux_commission := v_taux;
        NEW.montant_commission_ht := ROUND(NEW.net_a_payer * (v_taux / 100.0), 2);
        NEW.montant_commission_tva := ROUND(NEW.montant_commission_ht * 0.20, 2);
        NEW.montant_commission_ttc := NEW.montant_commission_ht + NEW.montant_commission_tva;
    ELSIF NEW.statut IN ('OUVERTE', 'ASSIGNEE', 'EN_COURS')
       AND NEW.net_a_payer IS NOT NULL THEN
        -- Mission non terminée : la commission stockée suit le net que
        -- dec_calculer_finance_mission vient de calculer (même formule que
        -- fn_calculer_financier_mission). Taux : le taux figé s'il existe,
        -- sinon le taux que fn_geler_mission_a_assignation figera (établissement,
        -- puis groupe, puis 15). Ce déclencheur s'exécute avant trg_zz_geler_mission :
        -- à l'assignation, il prend donc déjà le taux qui sera figé, celui de
        -- l'escrow et de la facture. Les protections qui remettent les montants
        -- à leur valeur précédente s'exécutent après ce déclencheur.
        v_taux := COALESCE(
            NEW.taux_commission_fige,
            (SELECT COALESCE(e.taux_commission_negocie, g.taux_commission_negocie, 15)
               FROM etablissements e
               LEFT JOIN groupes_sante g ON g.id = e.groupe_sante_id
              WHERE e.id = NEW.etablissement_id),
            15
        );

        NEW.taux_commission := v_taux;
        NEW.montant_commission_ht := ROUND(NEW.net_a_payer * (v_taux / 100.0), 2);
        NEW.montant_commission_tva := ROUND(NEW.montant_commission_ht * 0.20, 2);
        NEW.montant_commission_ttc := NEW.montant_commission_ht + NEW.montant_commission_tva;
    END IF;
    RETURN NEW;
END;
$dec_calculer_commission$;

-- ── 3. fn_trg_escrow_creer_a_confirmation : commission calculée comme la facture ─────────────────────────
CREATE OR REPLACE FUNCTION public.fn_trg_escrow_creer_a_confirmation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $fn_trg_escrow_confirmation$
DECLARE
  v_etab           etablissements%ROWTYPE;
  v_soignant_id    uuid;
  v_commission_c   integer;
  v_honoraires_c   integer;
  v_total_c        integer;
  v_premiere       boolean;
  v_marge_jours    integer;
  v_methode        text;
  v_debit_prevu    timestamptz;
  v_taux_commission numeric;
  v_commission_ht  numeric;
  v_commission_ttc numeric;
BEGIN
  -- Garde flag : escrow éteint → no-op total (tout le trafic actuel).
  IF public.fn_param_num('feature_paiement_rapide_actif', 0) <> 1 THEN
    RETURN NEW;
  END IF;

  -- Escrow réservé au LIBERAL (le régime SALARIE ne passe jamais par Stripe).
  IF NEW.type_contrat_applique <> 'LIBERAL' THEN
    RETURN NEW;
  END IF;

  v_soignant_id := NEW.soignant_assigne_id;
  IF v_soignant_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Déjà un escrow pour cette mission (re-confirmation, idempotence).
  IF EXISTS (SELECT 1 FROM paiements_escrow WHERE mission_id = NEW.id) THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_etab FROM etablissements WHERE id = NEW.etablissement_id;

  -- Mandat SEPA obligatoire : sans lui, pas d'escrow → régime standard (A4).
  IF v_etab.mode_paiement_commission <> 'SEPA_DEBIT'
     OR v_etab.stripe_sepa_payment_method_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Commission figée = celle que dec_calculer_commission facturera sur ce même
  -- net (taux figé à l'assignation, même formule) ; jamais la valeur stockée
  -- montant_commission_ttc, qui peut dater d'un état antérieur de la mission
  -- (régime, plafond, taux).
  v_taux_commission := COALESCE(
    NEW.taux_commission_fige,
    v_etab.taux_commission_negocie,
    public.fn_param_num('commission_defaut_pct', 15)
  );
  v_commission_ht := ROUND(COALESCE(NEW.net_a_payer, 0) * (v_taux_commission / 100.0), 2);
  v_commission_ttc := v_commission_ht + ROUND(v_commission_ht * 0.20, 2);
  v_commission_c := ROUND(v_commission_ttc * 100)::integer;
  v_honoraires_c := ROUND(COALESCE(NEW.net_a_payer, 0) * 100)::integer;
  v_total_c := v_commission_c + v_honoraires_c;

  IF v_honoraires_c <= 0 THEN
    RETURN NEW;
  END IF;

  -- Plafond A2 : l'exposition courante + ce montant doit rester sous le plafond,
  -- et l'établissement ne doit pas être gelé. Sinon → régime standard.
  IF NOT public.fn_escrow_etab_eligible(NEW.etablissement_id, v_honoraires_c) THEN
    RETURN NEW;
  END IF;

  -- 1re mission escrow de cet établissement (A2) → débit immédiat.
  v_premiere := NOT EXISTS (
    SELECT 1 FROM paiements_escrow WHERE etablissement_id = NEW.etablissement_id
  );

  v_marge_jours := public.fn_param_num('escrow_sepa_marge_jours', 8)::integer;

  -- A4 + A2 : méthode et timing du débit.
  IF v_premiere THEN
    -- 1re mission : débit immédiat, Jolene fronte sous plafond.
    v_methode := 'VIREMENT_INSTANTANE';
    v_debit_prevu := now();
  ELSIF NEW.debut_le - now() >= make_interval(days => v_marge_jours) THEN
    -- Marge suffisante : SEPA différé, débit initié à J-7 du début.
    v_methode := 'SEPA';
    v_debit_prevu := GREATEST(now(), NEW.debut_le - interval '7 days');
  ELSE
    -- Marge courte : débit immédiat.
    v_methode := 'VIREMENT_INSTANTANE';
    v_debit_prevu := now();
  END IF;

  INSERT INTO paiements_escrow (
    mission_id, etablissement_id, soignant_id,
    montant_total_cents, commission_cents, honoraires_cents,
    methode_debit, statut, debit_prevu_le, premiere_mission_etab
  ) VALUES (
    NEW.id, NEW.etablissement_id, v_soignant_id,
    v_total_c, v_commission_c, v_honoraires_c,
    v_methode, 'INITIE', v_debit_prevu, v_premiere
  );

  PERFORM public.fn_ecrire_audit_safe(
    '00000000-0000-0000-0000-000000000000'::uuid, 'SYSTEME',
    'ESCROW_INITIE', 'mission', NEW.id, NULL,
    jsonb_build_object(
      'etablissement_id', NEW.etablissement_id, 'soignant_id', v_soignant_id,
      'total_cents', v_total_c, 'honoraires_cents', v_honoraires_c,
      'commission_cents', v_commission_c, 'methode', v_methode,
      'premiere_mission_etab', v_premiere, 'debit_prevu_le', v_debit_prevu
    ), NULL, 'fn_trg_escrow_creer_a_confirmation'
  );

  RETURN NEW;
END;
$fn_trg_escrow_confirmation$;

-- ── 4. Droits (identiques à la production : postgres et service_role ; ni PUBLIC, ni anon, ni authenticated) ──
REVOKE ALL ON FUNCTION public.fn_calculer_financier_mission() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dec_calculer_commission() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_trg_escrow_creer_a_confirmation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_calculer_financier_mission() TO service_role;
GRANT EXECUTE ON FUNCTION public.dec_calculer_commission() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_trg_escrow_creer_a_confirmation() TO service_role;

COMMENT ON FUNCTION public.fn_calculer_financier_mission() IS
  'Déclencheur zzzz_calculer_financier : recalcule les montants après les protections et applique les heures arbitrées d''un litige ; taux = taux_rist_plafonne posé par dec_appliquer_plafond_rist, aucun plafond générique (20261210210000).';

-- ── 5. Inventaire SECURITY DEFINER ──────────────────────────────────────────────────────────────────────
INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT v.signature, v.categorie, pg_catalog.md5(p.prosrc), v.justification, pg_catalog.now()
  FROM (VALUES
    ('fn_calculer_financier_mission()', 'SERVICE_ONLY_REVOQUE',
     'Déclencheur zzzz_calculer_financier sur missions : recalcul des montants après les protections et heures arbitrées d''un litige ; taux posé par dec_appliquer_plafond_rist, aucun plafond générique. EXECUTE retiré à PUBLIC, anon et authenticated. Source : 20261210210000_commission_mission_sans_plafond_generique.sql'),
    ('dec_calculer_commission()', 'SERVICE_ONLY_REVOQUE',
     'Fonction trigger : commission de la mission (facturée en TERMINEE, estimée avant) ; EXECUTE révoqué pour PUBLIC, anon et authenticated. Source : 20261210210000_commission_mission_sans_plafond_generique.sql'),
    ('fn_trg_escrow_creer_a_confirmation()', 'SERVICE_ONLY_REVOQUE',
     'Déclencheur AFTER UPDATE sur missions (passage en ASSIGNEE, libéral, mandat SEPA) : crée l''escrow, commission calculée sur le net avec le taux figé comme la facture. EXECUTE retiré à PUBLIC, anon et authenticated. Source : 20261210210000_commission_mission_sans_plafond_generique.sql')
  ) AS v(signature, categorie, justification)
  JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure('public.' || v.signature)
ON CONFLICT (signature) DO UPDATE
SET categorie = EXCLUDED.categorie,
    definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification,
    recense_le = EXCLUDED.recense_le;

-- ── 6. Lignes déjà stockées : missions non terminées, tolérant, jamais bloquant ─────────────────────────
-- 6a. Missions non facturées dont la commission ne suit pas le net, ou qui portent encore le taux plafonné écrit par
-- l'ancien zzzz. Mise à jour neutre (taux_horaire_base inchangé) : dec_appliquer_plafond_rist repose le taux, puis
-- zzzz_calculer_financier, dernier de la chaîne, recalcule le net ET la commission (le net peut donc bouger de
-- quelques euros : méthode de majoration de zzzz, cf. description de la PR). Aucune notification : les déclencheurs
-- de notification et de courriel ne réagissent qu'à un changement de statut, et aucune colonne d'un déclencheur
-- « UPDATE OF » autre que zzzz n'est dans la liste SET.
-- 6b. Missions non terminées hors de 6a (déjà facturées) ou refusées par 6a, qui portent un taux plafonné différent
-- de celui que dec_appliquer_plafond_rist pose : on ne repose QUE le taux (SET taux_rist_plafonne, colonne absente
-- de la liste « UPDATE OF » de zzzz, qui ne se déclenche donc pas). En contexte migration (auth.uid() NULL,
-- est_admin_etablissement() NULL), aucune protection ne remet les montants : dec_calculer_finance_mission et
-- dec_calculer_commission recalculent sur le taux reposé. Chaque ligne est donc contrôlée : si brut, net, net estimé,
-- durée, commission, drapeau facturé ou facture bougent, la ligne est annulée (taux laissé en l'état) et comptée.
-- Comptes seulement dans les NOTICE (dépôt public : aucun identifiant).
DO $commission_plafond_lignes$
DECLARE
  v_ligne record;
  v_apres record;
  v_retenues integer := 0;
  v_corrigees integer := 0;
  v_inchangees integer := 0;
  v_refusees integer := 0;
  v_ht_avant numeric := 0;
  v_ht_apres numeric := 0;
  v_taux_retenues integer := 0;
  v_taux_corrigees integer := 0;
  v_taux_inchangees integer := 0;
  v_taux_annulees integer := 0;
  v_taux_refusees integer := 0;
  v_escrow_ecart integer := 0;
BEGIN
  FOR v_ligne IN
    SELECT m.id, m.montant_commission_ht
      FROM public.missions m
      LEFT JOIN public.etablissements e ON e.id = m.etablissement_id
      LEFT JOIN public.groupes_sante g ON g.id = e.groupe_sante_id
     WHERE m.statut IN ('OUVERTE', 'ASSIGNEE', 'EN_COURS')
       AND m.facture_id IS NULL
       AND COALESCE(m.commission_facturee, false) = false
       AND (
         m.rist_plafond_applique IS TRUE
         OR m.taux_rist_plafonne IS NULL
         OR m.montant_commission_ht IS DISTINCT FROM ROUND(m.net_a_payer * COALESCE(
              m.taux_commission_fige, e.taux_commission_negocie, g.taux_commission_negocie, 15) / 100.0, 2)
       )
     ORDER BY m.id
  LOOP
    v_retenues := v_retenues + 1;
    BEGIN
      UPDATE public.missions SET taux_horaire_base = taux_horaire_base WHERE id = v_ligne.id;
      SELECT m.montant_commission_ht AS ht INTO v_apres FROM public.missions m WHERE m.id = v_ligne.id;
      IF v_apres.ht IS DISTINCT FROM v_ligne.montant_commission_ht THEN
        v_corrigees := v_corrigees + 1;
        v_ht_avant := v_ht_avant + COALESCE(v_ligne.montant_commission_ht, 0);
        v_ht_apres := v_ht_apres + COALESCE(v_apres.ht, 0);
      ELSE
        v_inchangees := v_inchangees + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_refusees := v_refusees + 1;
      RAISE NOTICE 'COMMISSION_PLAFOND_LIGNE_REFUSEE : une mission non terminée laissée en l''état (SQLSTATE %).', SQLSTATE;
    END;
  END LOOP;

  FOR v_ligne IN
    SELECT m.id, m.taux_rist_plafonne, m.total_brut, m.net_a_payer, m.net_estime, m.montant_commission_ht,
           m.montant_commission_ttc, m.commission_facturee, m.facture_id, m.duree_heures
      FROM public.missions m
     WHERE m.statut IN ('OUVERTE', 'ASSIGNEE', 'EN_COURS')
       AND (m.rist_plafond_applique IS TRUE OR m.taux_rist_plafonne IS DISTINCT FROM m.taux_horaire_base)
     ORDER BY m.id
  LOOP
    v_taux_retenues := v_taux_retenues + 1;
    BEGIN
      UPDATE public.missions SET taux_rist_plafonne = taux_rist_plafonne WHERE id = v_ligne.id;
      SELECT m.taux_rist_plafonne, m.total_brut, m.net_a_payer, m.net_estime, m.montant_commission_ht,
             m.montant_commission_ttc, m.commission_facturee, m.facture_id, m.duree_heures
        INTO v_apres FROM public.missions m WHERE m.id = v_ligne.id;
      IF (v_apres.total_brut, v_apres.net_a_payer, v_apres.net_estime, v_apres.montant_commission_ht,
          v_apres.montant_commission_ttc, v_apres.commission_facturee, v_apres.facture_id, v_apres.duree_heures)
         IS DISTINCT FROM
         (v_ligne.total_brut, v_ligne.net_a_payer, v_ligne.net_estime, v_ligne.montant_commission_ht,
          v_ligne.montant_commission_ttc, v_ligne.commission_facturee, v_ligne.facture_id, v_ligne.duree_heures) THEN
        RAISE EXCEPTION 'montant modifié' USING ERRCODE = 'P0C01';
      END IF;
      IF v_apres.taux_rist_plafonne IS DISTINCT FROM v_ligne.taux_rist_plafonne THEN
        v_taux_corrigees := v_taux_corrigees + 1;
      ELSE
        v_taux_inchangees := v_taux_inchangees + 1;
      END IF;
    EXCEPTION
      WHEN SQLSTATE 'P0C01' THEN
        v_taux_annulees := v_taux_annulees + 1;
      WHEN OTHERS THEN
        v_taux_refusees := v_taux_refusees + 1;
        RAISE NOTICE 'COMMISSION_PLAFOND_TAUX_REFUSE : un taux plafonné laissé en l''état (SQLSTATE %).', SQLSTATE;
    END;
  END LOOP;

  SELECT count(*)::integer INTO v_escrow_ecart
    FROM public.paiements_escrow pe
    JOIN public.missions m ON m.id = pe.mission_id
    LEFT JOIN public.etablissements e ON e.id = m.etablissement_id
   WHERE pe.statut = 'INITIE'
     AND pe.commission_cents IS DISTINCT FROM ROUND((
           ROUND(pe.honoraires_cents / 100.0 * COALESCE(m.taux_commission_fige, e.taux_commission_negocie,
             public.fn_param_num('commission_defaut_pct', 15)) / 100.0, 2)
           + ROUND(ROUND(pe.honoraires_cents / 100.0 * COALESCE(m.taux_commission_fige, e.taux_commission_negocie,
             public.fn_param_num('commission_defaut_pct', 15)) / 100.0, 2) * 0.20, 2)) * 100);

  RAISE NOTICE 'COMMISSION_PLAFOND_LIGNES : % retenue(s), % corrigée(s) (commission HT % → %), % inchangée(s), % refusée(s) ; taux plafonné : % retenu(s), % reposé(s) sans montant modifié, % déjà juste(s), % annulé(s) car un montant bougeait, % refusé(s) ; escrow INITIE dont la commission diffère du calcul : % (non modifié).',
    v_retenues, v_corrigees, v_ht_avant, v_ht_apres, v_inchangees, v_refusees,
    v_taux_retenues, v_taux_corrigees, v_taux_inchangees, v_taux_annulees, v_taux_refusees, v_escrow_ecart;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'COMMISSION_PLAFOND_LIGNES_INTERROMPU : recalcul des lignes abandonné (SQLSTATE %), aucune ligne de cette étape conservée ; les définitions restent installées.', SQLSTATE;
END;
$commission_plafond_lignes$;

-- ── 7. Post-condition ──────────────────────────────────────────────────────────────────────────────────
DO $commission_plafond_apres$
DECLARE
  v_attendu record;
  v_proc record;
BEGIN
  FOR v_attendu IN
    SELECT * FROM (VALUES
      ('public.fn_calculer_financier_mission()', 'fn_calculer_financier_mission()', 'e5f331d1f986b88e27e87334d3727d35'),
      ('public.dec_calculer_commission()', 'dec_calculer_commission()', 'edc8b93134164873f5296f0ad87be617'),
      ('public.fn_trg_escrow_creer_a_confirmation()', 'fn_trg_escrow_creer_a_confirmation()', '101f4f7316e2708291777ef8ee3349ab')
    ) AS t(regproc, signature, apres)
  LOOP
    SELECT p.oid, p.prosrc, p.prosecdef, p.proconfig INTO v_proc
      FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure(v_attendu.regproc);
    IF NOT FOUND OR pg_catalog.md5(v_proc.prosrc) IS DISTINCT FROM v_attendu.apres
       OR v_proc.prosecdef IS NOT TRUE
       OR v_proc.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[] THEN
      RAISE EXCEPTION 'COMMISSION_PLAFOND_POST : % non installée telle que relue (md5 %, attendu %).',
        v_attendu.regproc, COALESCE(pg_catalog.md5(v_proc.prosrc), 'absente'), v_attendu.apres;
    END IF;
    IF pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE')
       OR EXISTS (
         SELECT 1 FROM pg_catalog.aclexplode(COALESCE(
           (SELECT p.proacl FROM pg_catalog.pg_proc p WHERE p.oid = v_proc.oid),
           pg_catalog.acldefault('f', (SELECT p.proowner FROM pg_catalog.pg_proc p WHERE p.oid = v_proc.oid)))) a
         WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'COMMISSION_PLAFOND_POST : droits EXECUTE de % différents de la production (service_role seul).', v_attendu.regproc;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM private.security_definer_inventory i
       WHERE i.signature = v_attendu.signature AND i.definition_md5 = pg_catalog.md5(v_proc.prosrc)
    ) THEN
      RAISE EXCEPTION 'COMMISSION_PLAFOND_POST : inventaire SECURITY DEFINER non à jour pour %.', v_attendu.signature;
    END IF;
  END LOOP;

  -- Le plafond générique ne doit pas revenir (régression du 03/09/2026).
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
     WHERE p.oid = 'public.fn_calculer_financier_mission()'::regprocedure
       AND (p.prosrc ~ 'rist_plafond_actif' OR p.prosrc ~ 'rist_taux_base_horaire'
            OR p.prosrc ~ 'NEW\.rist_plafond_applique\s*:=' OR p.prosrc ~ 'NEW\.taux_rist_plafonne\s*:=')
  ) THEN
    RAISE EXCEPTION 'COMMISSION_PLAFOND_POST : fn_calculer_financier_mission lit encore le plafond générique ou écrit le taux plafonné.';
  END IF;

  -- Déclencheurs inchangés : zzzz reste le dernier BEFORE, sur les mêmes colonnes.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
     WHERE t.tgrelid = 'public.missions'::regclass AND t.tgname = 'zzzz_calculer_financier' AND NOT t.tgisinternal
       AND pg_catalog.pg_get_triggerdef(t.oid) = 'CREATE TRIGGER zzzz_calculer_financier BEFORE INSERT OR UPDATE OF taux_horaire_base, duree_heures, debut_le, fin_le, heures_nuit, heures_dimanche, heures_ferie, taux_ifm, taux_icp ON public.missions FOR EACH ROW EXECUTE FUNCTION fn_calculer_financier_mission()'
  ) THEN
    RAISE EXCEPTION 'COMMISSION_PLAFOND_POST : déclencheur zzzz_calculer_financier absent ou modifié.';
  END IF;
END;
$commission_plafond_apres$;
