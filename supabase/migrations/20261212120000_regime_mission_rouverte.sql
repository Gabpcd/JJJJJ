-- Régime d'une mission rouverte : missions.type_contrat_applique revient à NULL quand le titulaire est libéré.
--
-- Constat (instantané du 10/12/2026, relu en production le 12/12/2026) : type_contrat_applique (SALARIE ou LIBERAL)
-- est écrit par un seul chemin, public.fn_finaliser_attribution_mission, à l'assignation. Les chemins qui libèrent le
-- titulaire et remettent la mission à OUVERTE (fn_annuler_candidature_soignant, fn_annuler_mission_soignant, et le
-- déclencheur dec_penalite_annulation_tardive) ne le remettent pas à NULL, et aucun déclencheur ne le fait. Une
-- mission « au choix » (type_contrat_recherche = 'TOUS') rouverte garde donc le régime de l'ancien titulaire :
-- l'Explorer et la carte de mission l'affichent, les déclencheurs financiers du même UPDATE (dec_mission_z_finance,
-- dec_mission_zz_commission, dec_net_estime) recalculent l'estimation avec ce régime, et la validation d'une
-- acceptation du pool urgence (fn_etab_valider_acceptation_urgence, qui n'écrit pas le régime) applique ce régime
-- périmé au nouveau titulaire. Le commentaire de la colonne pose déjà l'invariant : « NULL tant que
-- soignant_assigne_id est NULL ».
--
-- Correction, une source unique (principe « État dérivé ») : une fonction de déclencheur, deux points d'accroche sur
-- public.missions (BEFORE UPDATE, chaque ligne), même prédicat :
--   - libération effective (OLD.soignant_assigne_id non nul, NEW.soignant_assigne_id NULL, NEW.statut = 'OUVERTE') :
--     NEW.type_contrat_applique := NULL ;
--   - titulaire conservé (même soignant_assigne_id non nul avant et après) et régime vidé dans le même UPDATE : le
--     régime d'avant est rétabli. Ce cas couvre la libération annulée par un déclencheur de protection
--     (dec_proteger_mission_soignant remet soignant_assigne_id à OLD pour certains appelants) après que le premier
--     point d'accroche a vidé le régime ; aucune fonction du schéma n'écrit un régime NULL sur une mission qui garde
--     son titulaire.
-- Points d'accroche (ordre alphabétique des déclencheurs BEFORE) :
--   - dec_0_regime_mission_rouverte : avant tous les déclencheurs qui lisent la colonne dans le même UPDATE
--     (dec_docs_fin_mission, dec_eligibilite_liberal, dec_mission_plafond_rist, dec_mission_z_finance,
--     dec_mission_zz_commission, dec_net_estime, ...) ; couvre les RPC qui écrivent elles-mêmes la libération ;
--   - zzzz_0_regime_mission_rouverte : après les déclencheurs qui modifient soignant_assigne_id ou statut
--     (dec_penalite_annulation, dec_proteger_mission_soignant, trg_coherence_statut_soignant), avant
--     zzzz_calculer_financier ; couvre la libération posée par un déclencheur et rétablit le régime si la libération
--     a été annulée.
-- Limite connue (revue B8 de la PR #1236, remarque 1), non corrigée ici : quand dec_proteger_mission_soignant annule
-- une libération, le premier point d'accroche a déjà vidé le régime ; trg_05_proteger_validation_tva_mission (UPDATE OF
-- soignant_assigne_id, trié avant le second point d'accroche) voit alors un régime changé avec un titulaire présent et
-- remet nature_tva_confirmee_* à NULL et statut_validation_tva à NON_REQUISE, y compris sur une mission libérale. Le
-- second point d'accroche rétablit le régime, pas l'état TVA. Sans cette migration, l'UPDATE était sans effet.
-- Déplacer le premier point d'accroche après dec_proteger_mission_soignant laisserait cinq lecteurs du régime
-- (dec_docs_fin_mission, dec_eligibilite_liberal, dec_mission_plafond_rist, dec_mission_z_finance,
-- dec_mission_zz_commission, ordre relu dans pg_trigger en production le 12/12/2026) calculer avec le régime périmé
-- d'une mission libérée : écarté. Atteignable seulement par un UPDATE direct de libération que
-- dec_proteger_mission_soignant annule : contexte jolene.sync_in_progress, ou appelant que pol_mission_update laisse
-- passer sans que est_admin_etablissement() soit vrai (compte multi-établissements dont le rôle courant n'est pas
-- déterministe, relevé par la revue). Les RPC de libération ne passent pas par ce chemin. Le comportement
-- est consigné par la suite tests/security/regime-mission-rouverte.test.sql (cas P), qui échouera le jour où il change.
-- Statuts autres que OUVERTE (annulation, absence, ...) : régime conservé, c'est l'historique du contrat de l'ancien
-- titulaire (indemnité d'annulation, rupture, déclaration annulée).
--
-- Fonction NON SECURITY DEFINER : elle ne lit aucune table, ne modifie que NEW, et s'applique à tout appelant
-- (contexte système des crons compris). Aucun GRANT : une fonction de déclencheur s'exécute sans droit EXECUTE ;
-- REVOKE PUBLIC, anon et authenticated comme les autres fonctions de déclencheur du dump. Aucun droit existant,
-- aucune policy, aucune fonction existante n'est modifiée. Aucune réparation de données : 0 mission OUVERTE sans
-- titulaire avec un régime non nul en production le 12/12/2026.
--
-- Contrôles : préflight (noms libres ou déjà les nôtres) ; post-condition sur l'ordre des déclencheurs relu dans
-- pg_trigger (tout déclencheur BEFORE UPDATE dont la fonction lit type_contrat_applique passe entre les deux points
-- d'accroche, toute fonction qui libère le titulaire passe avant le second) ; la migration échoue sinon.

DO $preflight$
DECLARE
  v_autre text;
BEGIN
  SELECT string_agg(t.tgname || ' -> ' || t.tgfoid::regprocedure::text, ', ')
    INTO v_autre
    FROM pg_catalog.pg_trigger t
   WHERE t.tgrelid = 'public.missions'::regclass
     AND NOT t.tgisinternal
     AND t.tgname IN ('dec_0_regime_mission_rouverte', 'zzzz_0_regime_mission_rouverte')
     AND t.tgfoid IS DISTINCT FROM to_regprocedure('public.dec_reinitialiser_regime_mission_rouverte()');
  IF v_autre IS NOT NULL THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE_PREFLIGHT : nom de déclencheur déjà pris par une autre fonction : %', v_autre;
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.dec_reinitialiser_regime_mission_rouverte()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $fn_regime_rouverte$
BEGIN
  IF OLD.soignant_assigne_id IS NOT NULL
     AND NEW.soignant_assigne_id IS NULL
     AND NEW.statut = 'OUVERTE' THEN
    -- Mission remise sur le marché : le régime de l'ancien titulaire ne s'applique plus.
    NEW.type_contrat_applique := NULL;
  ELSIF OLD.soignant_assigne_id IS NOT NULL
        AND NEW.soignant_assigne_id IS NOT DISTINCT FROM OLD.soignant_assigne_id
        AND NEW.type_contrat_applique IS NULL
        AND OLD.type_contrat_applique IS NOT NULL THEN
    -- Titulaire conservé (libération annulée par un déclencheur de protection) : régime rétabli.
    NEW.type_contrat_applique := OLD.type_contrat_applique;
  END IF;
  RETURN NEW;
END;
$fn_regime_rouverte$;

COMMENT ON FUNCTION public.dec_reinitialiser_regime_mission_rouverte() IS
  'Déclencheurs dec_0_regime_mission_rouverte et zzzz_0_regime_mission_rouverte (BEFORE UPDATE sur missions) : type_contrat_applique revient à NULL quand le titulaire est libéré et la mission remise à OUVERTE ; rétabli si le titulaire est conservé. Source unique de la remise à NULL. Source : 20261212120000_regime_mission_rouverte.sql';

REVOKE ALL ON FUNCTION public.dec_reinitialiser_regime_mission_rouverte() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS dec_0_regime_mission_rouverte ON public.missions;
CREATE TRIGGER dec_0_regime_mission_rouverte
  BEFORE UPDATE ON public.missions
  FOR EACH ROW EXECUTE FUNCTION public.dec_reinitialiser_regime_mission_rouverte();

DROP TRIGGER IF EXISTS zzzz_0_regime_mission_rouverte ON public.missions;
CREATE TRIGGER zzzz_0_regime_mission_rouverte
  BEFORE UPDATE ON public.missions
  FOR EACH ROW EXECUTE FUNCTION public.dec_reinitialiser_regime_mission_rouverte();

DO $postcondition$
DECLARE
  v_fonction oid := 'public.dec_reinitialiser_regime_mission_rouverte()'::regprocedure;
  v_mal_places text;
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_trigger t
       WHERE t.tgrelid = 'public.missions'::regclass AND NOT t.tgisinternal AND t.tgfoid = v_fonction
         AND t.tgname IN ('dec_0_regime_mission_rouverte', 'zzzz_0_regime_mission_rouverte')
         AND t.tgenabled = 'O') <> 2 THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE_POSTCONDITION : les deux déclencheurs ne sont pas installés et actifs.';
  END IF;

  -- Déclencheurs BEFORE UPDATE (bit 1 : ROW, bit 2 : BEFORE, bit 16 : UPDATE) de missions, hors les nôtres.
  WITH avant AS (
    SELECT t.tgname, p.prosrc
      FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
     WHERE t.tgrelid = 'public.missions'::regclass
       AND NOT t.tgisinternal
       AND t.tgfoid <> v_fonction
       AND (t.tgtype & 2) <> 0
       AND (t.tgtype & 16) <> 0
  )
  SELECT string_agg(tgname, ', ' ORDER BY tgname COLLATE "C")
    INTO v_mal_places
    FROM avant
   WHERE (prosrc ~ 'NEW\.type_contrat_applique'
          AND NOT (tgname COLLATE "C" > 'dec_0_regime_mission_rouverte'
                   AND tgname COLLATE "C" < 'zzzz_0_regime_mission_rouverte'))
      OR (prosrc ~ 'NEW\.soignant_assigne_id\s*:=\s*NULL'
          AND NOT tgname COLLATE "C" < 'zzzz_0_regime_mission_rouverte');
  -- zzzz_calculer_financier (UPDATE OF colonnes financières) est trié après le second point d'accroche ('0' < 'c') :
  -- il lit toujours la valeur finale du régime, celle que le second point d'accroche a posée. Hors de la fenêtre, sans
  -- dommage.
  v_mal_places := NULLIF(array_to_string(array_remove(string_to_array(v_mal_places, ', '), 'zzzz_calculer_financier'), ', '), '');
  IF v_mal_places IS NOT NULL THEN
    RAISE EXCEPTION 'REGIME_ROUVERTE_POSTCONDITION : déclencheur(s) hors de la fenêtre des deux points d''accroche : %', v_mal_places;
  END IF;
END;
$postcondition$;
