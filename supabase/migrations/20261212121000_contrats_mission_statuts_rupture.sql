-- Statuts de rupture des contrats de mission : contrats_mission_statut_check alignée sur les écrivains du schéma.
--
-- Constat (dump re-baseliné du 10/12/2026, relu en production le 12/12/2026) : deux fonctions écrivent un statut que la
-- contrainte refuse, sans bloc d'exception :
--   - public.fn_annuler_candidature_soignant écrit 'RUPTURE_SOIGNANT' dès qu'un contrat existe pour la mission
--     (annulation d'une candidature acceptée : web ModaleAnnulationCandidature, iOS SupabaseCandidatureGateway) ; tant
--     que le contrat n'est pas signé des deux côtés, tout l'appel échoue en 23514 (banc : candidature restée ACCEPTEE) ;
--   - public.fn_annuler_mission_etab écrit 'RUPTURE_ETAB' quand le contrat est SIGNE_COMPLET (annulation par
--     l'établissement d'une mission au contrat signé : web ModaleAnnulationMissionEtab).
--   Sur un contrat signé des deux côtés, dec_proteger_signature_contrat recalcule le statut depuis les signatures à
--   chaque UPDATE : la valeur écrite redevient SIGNE_COMPLET avant la contrainte, sans erreur. Ce défaut-là (rupture
--   d'un contrat signé jamais enregistrée) est antérieur et n'est pas corrigé ici ; RUPTURE_ETAB est admis parce que le
--   code l'écrit.
-- Les deux statuts sont prévus (docs/ANNULATION_MISSION.md), déjà terminaux pour le web (src/lib/disponibilite-pointage.ts)
-- et pour iOS (DisponibilitePointage.statutsContratTerminaux) ; l'edge process-externalisation-actions attend
-- 'RUPTURE_ETAB' pour une DPAE_ANNULATION.
--
-- Écrivains de contrats_mission.statut recensés dans le dump (UPDATE et INSERT) :
--   fn_finaliser_attribution_mission (INSERT) → EN_ATTENTE_SIGNATURES ;
--   fn_signer_contrat_etablissement, fn_signer_contrat_soignant, fn_signer_contrat_otp → SIGNE_ETABLISSEMENT,
--     SIGNE_SOIGNANT, SIGNE_COMPLET ;
--   fn_relancer_signatures_contrats → EXPIRE ;
--   dec_annuler_contrat_si_mission_annulee, fn_annuler_mission, fn_trg_annuler_contrat_orphelin → ANNULE ;
--   fn_annuler_candidature_soignant → RUPTURE_SOIGNANT (absent de la contrainte) ;
--   fn_annuler_mission_etab → RUPTURE_ETAB (absent de la contrainte).
-- BROUILLON reste admis (valeur existante de la contrainte) ; REFUSE est seulement lu (fn_signer_contrat_*), aucune
-- fonction ne l'écrit : il n'est pas ajouté.
--
-- Correction :
--   1. la contrainte devient un sur-ensemble STRICT de l'actuelle (les sept valeurs + RUPTURE_SOIGNANT + RUPTURE_ETAB) :
--      aucune ligne existante ne peut devenir invalide (préflight : toutes les lignes sont dans les sept valeurs) ;
--   2. un statut de rupture reste terminal, par une source unique (déclencheur dec_contrat_rupture_terminale, BEFORE
--      UPDATE, non SECURITY DEFINER) : les fonctions de signature ne refusent que ANNULE, EXPIRE et REFUSE, et
--      fn_pointer_arrivee lit le contrat SIGNE_COMPLET de la mission sans regarder le titulaire ; sans ce verrou, un
--      contrat rompu pourrait être signé puis servir au pointage d'un autre titulaire. Sur un contrat RUPTURE_* :
--        - une annulation ultérieure (ANNULE, posé par dec_annuler_contrat_si_mission_annulee ou
--          fn_trg_annuler_contrat_orphelin) garde le statut de rupture, plus précis ;
--        - un autre changement de statut ou de signature est refusé (« Ce contrat ne peut plus être signé. », le
--          message des fonctions de signature), sauf si la mission est de nouveau attribuée au même soignant (réutilisation
--          du contrat par fn_finaliser_attribution_mission, qui ne l'exclut pas).
-- Aucun droit, aucune policy, aucune fonction existante modifiés. Aucune donnée modifiée : un contrat en production le
-- 12/12/2026, statut SIGNE_ETABLISSEMENT.

DO $statuts_contrat_preflight$
DECLARE
  v_def text;
  v_hors text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_def
    FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'public.contrats_mission'::regclass AND c.conname = 'contrats_mission_statut_check';
  IF v_def IS NULL THEN
    RAISE EXCEPTION 'STATUTS_CONTRAT_PREFLIGHT : contrats_mission_statut_check absente';
  END IF;
  -- Rejeu : la contrainte déjà élargie par cette migration est acceptée telle quelle.
  IF v_def NOT LIKE '%RUPTURE_SOIGNANT%' THEN
    IF v_def <> 'CHECK ((statut = ANY (ARRAY[''BROUILLON''::text, ''EN_ATTENTE_SIGNATURES''::text, ''SIGNE_ETABLISSEMENT''::text, ''SIGNE_SOIGNANT''::text, ''SIGNE_COMPLET''::text, ''ANNULE''::text, ''EXPIRE''::text])))' THEN
      RAISE EXCEPTION 'STATUTS_CONTRAT_PREFLIGHT : contrainte différente de la définition LIVE relue : %', v_def;
    END IF;
  END IF;
  SELECT string_agg(DISTINCT statut, ', ') INTO v_hors
    FROM public.contrats_mission
   WHERE statut IS NOT NULL AND statut NOT IN ('BROUILLON', 'EN_ATTENTE_SIGNATURES', 'SIGNE_ETABLISSEMENT',
     'SIGNE_SOIGNANT', 'SIGNE_COMPLET', 'ANNULE', 'EXPIRE', 'RUPTURE_SOIGNANT', 'RUPTURE_ETAB');
  IF v_hors IS NOT NULL THEN
    RAISE EXCEPTION 'STATUTS_CONTRAT_PREFLIGHT : statut(s) hors contrainte déjà présents : %', v_hors;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
              WHERE t.tgrelid = 'public.contrats_mission'::regclass AND NOT t.tgisinternal
                AND t.tgname = 'dec_contrat_rupture_terminale'
                AND t.tgfoid IS DISTINCT FROM to_regprocedure('public.dec_contrat_rupture_terminale()')) THEN
    RAISE EXCEPTION 'STATUTS_CONTRAT_PREFLIGHT : nom de déclencheur déjà pris par une autre fonction';
  END IF;
END;
$statuts_contrat_preflight$;

ALTER TABLE public.contrats_mission DROP CONSTRAINT IF EXISTS contrats_mission_statut_check;
ALTER TABLE public.contrats_mission ADD CONSTRAINT contrats_mission_statut_check CHECK (statut = ANY (ARRAY[
  'BROUILLON'::text, 'EN_ATTENTE_SIGNATURES'::text, 'SIGNE_ETABLISSEMENT'::text, 'SIGNE_SOIGNANT'::text,
  'SIGNE_COMPLET'::text, 'ANNULE'::text, 'EXPIRE'::text, 'RUPTURE_SOIGNANT'::text, 'RUPTURE_ETAB'::text]));

CREATE OR REPLACE FUNCTION public.dec_contrat_rupture_terminale()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $fn_rupture_terminale$
BEGIN
  IF OLD.statut IN ('RUPTURE_SOIGNANT', 'RUPTURE_ETAB') THEN
    IF NEW.statut = 'ANNULE' THEN
      -- Annulation ultérieure de la mission : la rupture, plus précise, est conservée.
      NEW.statut := OLD.statut;
    END IF;
    IF (NEW.statut IS DISTINCT FROM OLD.statut
        OR NEW.signature_soignant IS DISTINCT FROM OLD.signature_soignant
        OR NEW.signature_etablissement IS DISTINCT FROM OLD.signature_etablissement)
       AND NOT EXISTS (
         SELECT 1 FROM public.missions m
          WHERE m.id = NEW.mission_id
            AND m.soignant_assigne_id = NEW.soignant_id
            AND m.statut IN ('ASSIGNEE', 'EN_COURS')
       ) THEN
      RAISE EXCEPTION 'Ce contrat ne peut plus être signé.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$fn_rupture_terminale$;

COMMENT ON FUNCTION public.dec_contrat_rupture_terminale() IS
  'Déclencheur dec_contrat_rupture_terminale (BEFORE UPDATE sur contrats_mission) : un contrat RUPTURE_SOIGNANT ou RUPTURE_ETAB reste terminal (ni signature ni autre statut, ANNULE ultérieur ramené à la rupture), sauf mission de nouveau attribuée au même soignant. Source : 20261212121000_contrats_mission_statuts_rupture.sql';

REVOKE ALL ON FUNCTION public.dec_contrat_rupture_terminale() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS dec_contrat_rupture_terminale ON public.contrats_mission;
CREATE TRIGGER dec_contrat_rupture_terminale
  BEFORE UPDATE ON public.contrats_mission
  FOR EACH ROW EXECUTE FUNCTION public.dec_contrat_rupture_terminale();

DO $statuts_contrat_postcondition$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_def
    FROM pg_catalog.pg_constraint c
   WHERE c.conrelid = 'public.contrats_mission'::regclass AND c.conname = 'contrats_mission_statut_check'
     AND c.convalidated;
  IF v_def IS DISTINCT FROM 'CHECK ((statut = ANY (ARRAY[''BROUILLON''::text, ''EN_ATTENTE_SIGNATURES''::text, ''SIGNE_ETABLISSEMENT''::text, ''SIGNE_SOIGNANT''::text, ''SIGNE_COMPLET''::text, ''ANNULE''::text, ''EXPIRE''::text, ''RUPTURE_SOIGNANT''::text, ''RUPTURE_ETAB''::text])))' THEN
    RAISE EXCEPTION 'STATUTS_CONTRAT_POSTCONDITION : contrainte inattendue : %', v_def;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.contrats_mission'::regclass AND NOT t.tgisinternal
                    AND t.tgname = 'dec_contrat_rupture_terminale' AND t.tgenabled = 'O'
                    AND t.tgfoid = 'public.dec_contrat_rupture_terminale()'::regprocedure) THEN
    RAISE EXCEPTION 'STATUTS_CONTRAT_POSTCONDITION : déclencheur dec_contrat_rupture_terminale absent ou inactif';
  END IF;
END;
$statuts_contrat_postcondition$;
