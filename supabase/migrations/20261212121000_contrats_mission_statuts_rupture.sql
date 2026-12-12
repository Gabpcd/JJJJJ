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
--          message des fonctions de signature), sans exception ;
--   3. une nouvelle attribution au même soignant crée un nouveau contrat (revue de la PR web #1237) : la définition LIVE
--      de public.fn_finaliser_attribution_mission (relue en production le 12/12/2026, md5 du corps eac4a3061cd95566b49de8f460fdb848,
--      identique au dump re-baseliné du 10/12/2026) réutilise le contrat le plus récent du couple mission/soignant dont
--      le statut n'est pas ANNULE, sans changer son statut. Après une rupture, la réattribution au même soignant
--      (fn_assigner_mission_admin, ou une nouvelle candidature acceptée) lui rendait le contrat rompu : affiché clos par
--      le web et iOS, sans zone de signature, il restait signable côté serveur (exception « même soignant » du
--      déclencheur, retirée au point 2). Redéfinition depuis le corps LIVE, un seul écart : la réutilisation
--      exclut aussi RUPTURE_SOIGNANT et RUPTURE_ETAB (« statut NOT IN ('ANNULE', 'RUPTURE_SOIGNANT', 'RUPTURE_ETAB') ») ;
--      le contrat est alors créé comme après un ANNULE, ce qui était le parcours avant ce lot (le contrat d'un soignant
--      libéré passait à ANNULE par fn_trg_annuler_contrat_orphelin). Rien d'autre ne change : numéro (déjà tiré avant la
--      recherche dans les deux branches), modèle, retour, signature, propriétaire, SECURITY DEFINER, search_path et
--      droits (CREATE OR REPLACE conserve les ACL ; aucun GRANT). Hors inventaire SECURITY DEFINER, comme en production
--      (aide interne sans EXECUTE pour authenticated).
--      Vérifié avant de choisir cette voie (catalogue de production, lecture seule, 12/12/2026) : aucune contrainte ni
--      index unique sur (mission_id, soignant_id) — seul numero_contrat est unique ; un second contrat déclenche les
--      mêmes envois qu'une première attribution (dec_email_contrat_a_signer, dec_push_contrat_a_signer à l'INSERT) ;
--      les lecteurs tiennent plusieurs contrats par couple (sélection du plus récent, ou d'un contrat SIGNE_COMPLET,
--      ou exclusion des statuts terminaux), dont fn_annuler_candidature_soignant redéfinie par 20261212123000.
-- Aucun droit, aucune policy modifiés ; une seule fonction existante redéfinie (point 3). Aucune donnée modifiée : un
-- contrat en production le 12/12/2026, statut SIGNE_ETABLISSEMENT.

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
  -- Corps LIVE d'avant de fn_finaliser_attribution_mission, ou celui de cette migration (rejeu).
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p
       WHERE p.oid = pg_catalog.to_regprocedure('public.fn_finaliser_attribution_mission(uuid,uuid,text)'))
     IS DISTINCT FROM 'eac4a3061cd95566b49de8f460fdb848'
     AND (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p
           WHERE p.oid = pg_catalog.to_regprocedure('public.fn_finaliser_attribution_mission(uuid,uuid,text)'))
     IS DISTINCT FROM '0fdc6af4eaa5c39a32aa2917651da864' THEN
    RAISE EXCEPTION 'STATUTS_CONTRAT_PREFLIGHT : fn_finaliser_attribution_mission absente ou différente de la définition LIVE relue';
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
    -- Terminal sans exception : une nouvelle attribution crée un nouveau contrat (fn_finaliser_attribution_mission).
    IF NEW.statut IS DISTINCT FROM OLD.statut
       OR NEW.signature_soignant IS DISTINCT FROM OLD.signature_soignant
       OR NEW.signature_etablissement IS DISTINCT FROM OLD.signature_etablissement THEN
      RAISE EXCEPTION 'Ce contrat ne peut plus être signé.' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$fn_rupture_terminale$;

COMMENT ON FUNCTION public.dec_contrat_rupture_terminale() IS
  'Déclencheur dec_contrat_rupture_terminale (BEFORE UPDATE sur contrats_mission) : un contrat RUPTURE_SOIGNANT ou RUPTURE_ETAB reste terminal (ni signature ni autre statut, ANNULE ultérieur ramené à la rupture), sans exception : une nouvelle attribution crée un nouveau contrat. Source : 20261212121000_contrats_mission_statuts_rupture.sql';

REVOKE ALL ON FUNCTION public.dec_contrat_rupture_terminale() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS dec_contrat_rupture_terminale ON public.contrats_mission;
CREATE TRIGGER dec_contrat_rupture_terminale
  BEFORE UPDATE ON public.contrats_mission
  FOR EACH ROW EXECUTE FUNCTION public.dec_contrat_rupture_terminale();

CREATE OR REPLACE FUNCTION public.fn_finaliser_attribution_mission(p_mission_id uuid, p_soignant_id uuid, p_choix_contrat text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn_finaliser_attribution$
DECLARE
  v_mission record;
  v_soignant record;
  v_etab record;
  v_resolution jsonb;
  v_choix text;
  v_semaine record;
  v_heures_existantes numeric;
  v_heures_externes numeric;
  v_heures_total numeric;
  v_nb_creneaux_valides integer;
  v_type_contrat text;
  v_type_paiement text;
  v_mode_paiement text;
  v_numero text;
  v_html text;
  v_contrat_id uuid;
  v_rows integer;
BEGIN
  SELECT * INTO v_mission FROM public.missions WHERE id = p_mission_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Mission introuvable'); END IF;
  IF v_mission.statut <> 'OUVERTE' THEN
    RETURN jsonb_build_object('error', 'Cette mission n''est plus disponible');
  END IF;

  SELECT * INTO v_soignant FROM public.soignants
   WHERE id = p_soignant_id AND supprime_le IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Profil soignant introuvable'); END IF;

  IF NOT private.fn_compatibilite_profil_mission(
    p_soignant_id, v_mission.profession_requise, v_mission.specialite_medicale_requise,
    COALESCE(v_mission.accepte_non_specialises, true), v_mission.accepte_internes, v_mission.fin_le
  ) THEN
    RETURN jsonb_build_object(
      'error', 'Ce soignant (' || v_soignant.profession::text ||
        ') n''est pas compatible avec la profession requise par la mission (' ||
        v_mission.profession_requise::text || ').'
    );
  END IF;

  IF public.fn_est_exclu(p_soignant_id, v_mission.etablissement_id) THEN
    RETURN jsonb_build_object('error', 'Accès refusé pour cette mission.');
  END IF;

  v_resolution := public.fn_resoudre_contrat_mission(p_mission_id, p_soignant_id, p_choix_contrat);
  IF COALESCE((v_resolution->>'ok')::boolean, false) IS NOT TRUE THEN
    RETURN v_resolution - 'ok';
  END IF;
  v_choix := v_resolution->>'contrat';

  IF NOT public.fn_documents_ok_pour_mission(p_soignant_id, v_choix) THEN
    RETURN jsonb_build_object(
      'error', 'Les documents requis pour une mission ' || lower(v_choix) ||
        ' ne sont pas encore validés.',
      'documents_requis_pour', v_choix,
      'lien_documents', '/soignant/mes-documents'
    );
  END IF;

  -- Sérialise toutes les attributions visant un même soignant dans la
  -- transaction courante. Deux missions acceptées en parallèle ne peuvent
  -- ainsi plus vérifier chacune un planning encore vide puis dépasser 48 h.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('jolene:attribution:' || p_soignant_id::text, 0)
  );

  IF v_choix = 'SALARIE' THEN
    IF COALESCE(v_mission.nb_creneaux, 0) > 1 THEN
      SELECT count(*)::integer INTO v_nb_creneaux_valides
        FROM public.mission_creneaux mc
       WHERE mc.mission_id = p_mission_id
         AND mc.fin IS NOT NULL
         AND mc.type_creneau = CASE
           WHEN EXISTS (
             SELECT 1 FROM public.mission_creneaux p
              WHERE p.mission_id = p_mission_id AND p.type_creneau = 'PREVISIONNEL'
                AND p.fin IS NOT NULL AND NOT p.est_pause
           ) THEN 'PREVISIONNEL'
           ELSE 'EFFECTIF'
         END;
      IF v_nb_creneaux_valides < v_mission.nb_creneaux THEN
        RETURN jsonb_build_object(
          'error', 'Planning hebdomadaire incomplet : impossible de vérifier le plafond de 48 h.',
          'code', 'PLANNING_HEBDOMADAIRE_INDISPONIBLE',
          'creneaux_valides', v_nb_creneaux_valides,
          'creneaux_attendus', v_mission.nb_creneaux
        );
      END IF;
    END IF;

    FOR v_semaine IN
      SELECT * FROM public.fn_semaines_mission(p_mission_id)
    LOOP
      v_heures_existantes := public.fn_heures_soignant_semaine(
        p_soignant_id, v_semaine.semaine_debut, p_mission_id
      );
      SELECT COALESCE(heures_salarie, 0)
        INTO v_heures_externes
        FROM public.attestations_heures_externes
       WHERE soignant_id = p_soignant_id
         AND semaine_du = v_semaine.semaine_debut;
      IF NOT FOUND THEN v_heures_externes := 0; END IF;
      v_heures_total := v_heures_existantes + v_heures_externes + v_semaine.heures;

      IF v_heures_total > 48 THEN
        RETURN jsonb_build_object(
          'error', 'Dépassement du plafond de 48 h pour la semaine du ' ||
            to_char(v_semaine.semaine_debut, 'DD/MM/YYYY') || ' (' ||
            round(v_heures_existantes, 1) || ' h déjà planifiées + ' ||
            round(v_semaine.heures, 1) || ' h pour cette mission + ' ||
            round(v_heures_externes, 1) || ' h ailleurs).',
          'code', 'PLAFOND_48H_HEBDO',
          'semaine_du', v_semaine.semaine_debut,
          'heures_existantes', round(v_heures_existantes, 2),
          'heures_mission', round(v_semaine.heures, 2),
          'heures_externes', round(v_heures_externes, 2),
          'total', round(v_heures_total, 2)
        );
      END IF;
    END LOOP;
  END IF;

  IF v_choix = 'LIBERAL' THEN
    v_type_contrat := 'REMPLACEMENT_LIBERAL';
    v_type_paiement := 'NOTE_HONORAIRES';
    v_mode_paiement := 'STRIPE_CONNECT';
  ELSE
    v_type_contrat := 'CDD';
    v_type_paiement := 'BULLETIN_PAIE';
    v_mode_paiement := 'DIRECT';
  END IF;

  PERFORM set_config('jolene.assignment_rpc_soignant_id', p_soignant_id::text, true);
  UPDATE public.missions
     SET soignant_assigne_id = p_soignant_id,
         statut = 'ASSIGNEE',
         type_contrat_applique = v_choix::public.type_contrat_applique_enum,
         choix_contrat_soignant = v_choix,
         type_paiement_soignant = v_type_paiement,
         mode_paiement_soignant = v_mode_paiement,
         modifie_le = now()
   WHERE id = p_mission_id AND statut = 'OUVERTE';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN jsonb_build_object('error', 'Cette mission vient d''être attribuée.');
  END IF;

  SELECT * INTO v_etab FROM public.etablissements WHERE id = v_mission.etablissement_id;
  v_numero := public.fn_generer_numero_contrat_safe(v_type_contrat);
  SELECT contenu_html INTO v_html
    FROM public.templates_contrat
   WHERE type_contrat = v_type_contrat AND est_actif = true
   LIMIT 1;

  IF v_html IS NOT NULL THEN
    v_html := replace(v_html, '{{etablissement_nom}}', public.fn_html_escape(COALESCE(v_etab.nom, '')));
    v_html := replace(v_html, '{{etablissement_siret}}', public.fn_html_escape(COALESCE(v_etab.siret, '')));
    v_html := replace(v_html, '{{etablissement_finess}}', public.fn_html_escape(COALESCE(v_etab.finess, 'N/A')));
    v_html := replace(v_html, '{{etablissement_adresse}}', public.fn_html_escape(COALESCE(v_etab.adresse_rue || ', ' || v_etab.adresse_code_postal || ' ' || v_etab.adresse_ville, '')));
    v_html := replace(v_html, '{{soignant_prenom}}', public.fn_html_escape(COALESCE(v_soignant.prenom, '')));
    v_html := replace(v_html, '{{soignant_nom}}', public.fn_html_escape(COALESCE(v_soignant.nom, '')));
    v_html := replace(v_html, '{{soignant_rpps}}', public.fn_html_escape(COALESCE(v_soignant.numero_rpps, '')));
    v_html := replace(v_html, '{{soignant_siret}}', public.fn_html_escape(COALESCE(v_soignant.siret_liberal, '')));
    v_html := replace(v_html, '{{profession}}', public.fn_html_escape(v_mission.profession_requise::text));
    v_html := replace(v_html, '{{service}}', public.fn_html_escape(COALESCE(v_mission.service, '')));
    v_html := replace(v_html, '{{debut_date}}', to_char(v_mission.debut_le AT TIME ZONE 'Europe/Paris', 'DD/MM/YYYY'));
    v_html := replace(v_html, '{{debut_heure}}', to_char(v_mission.debut_le AT TIME ZONE 'Europe/Paris', 'HH24:MI'));
    v_html := replace(v_html, '{{fin_date}}', to_char(v_mission.fin_le AT TIME ZONE 'Europe/Paris', 'DD/MM/YYYY'));
    v_html := replace(v_html, '{{fin_heure}}', to_char(v_mission.fin_le AT TIME ZONE 'Europe/Paris', 'HH24:MI'));
    v_html := replace(v_html, '{{duree_heures}}', COALESCE(v_mission.duree_heures::text, ''));
    v_html := replace(v_html, '{{taux_horaire}}', COALESCE(v_mission.taux_horaire_base::text, ''));
    v_html := replace(v_html, '{{retrocession_pct}}', COALESCE(v_mission.retrocession_pct::text, ''));
    v_html := replace(v_html, '{{numero_contrat}}', public.fn_html_escape(v_numero));
    v_html := replace(v_html, '{{date_signature}}', to_char(now() AT TIME ZONE 'Europe/Paris', 'DD/MM/YYYY'));
    v_html := replace(v_html, '{{lieu}}', public.fn_html_escape(COALESCE(v_etab.adresse_ville, '')));
  END IF;

  SELECT id INTO v_contrat_id
    FROM public.contrats_mission
   WHERE mission_id = p_mission_id
     AND soignant_id = p_soignant_id
     AND statut NOT IN ('ANNULE', 'RUPTURE_SOIGNANT', 'RUPTURE_ETAB')
   ORDER BY cree_le DESC
   LIMIT 1;

  IF v_contrat_id IS NULL THEN
    INSERT INTO public.contrats_mission(
      mission_id, etablissement_id, soignant_id,
      type_contrat, numero_contrat, contenu_html, statut
    ) VALUES (
      p_mission_id, v_mission.etablissement_id, p_soignant_id,
      v_type_contrat, v_numero, v_html, 'EN_ATTENTE_SIGNATURES'
    ) RETURNING id INTO v_contrat_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'contrat_id', v_contrat_id,
    'contrat_numero', v_numero,
    'choix_applique', v_choix,
    'profession_requise', v_mission.profession_requise::text,
    'type_paiement', v_type_paiement,
    'mode_paiement', v_mode_paiement
  );
END;
$fn_finaliser_attribution$;

DO $statuts_contrat_postcondition$
DECLARE
  v_def text;
  v_proc oid := 'public.fn_finaliser_attribution_mission(uuid,uuid,text)'::regprocedure;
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
  IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_proc)
     OR (SELECT pg_catalog.pg_get_userbyid(p.proowner) FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) <> 'postgres'
     OR (SELECT p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) IS DISTINCT FROM ARRAY['search_path=public']
     OR pg_catalog.has_function_privilege('authenticated', v_proc, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_proc, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_proc, 'EXECUTE') THEN
    RAISE EXCEPTION 'STATUTS_CONTRAT_POSTCONDITION : fn_finaliser_attribution_mission : SECURITY DEFINER, propriétaire, search_path ou droits inattendus';
  END IF;
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) IS DISTINCT FROM '0fdc6af4eaa5c39a32aa2917651da864' THEN
    RAISE EXCEPTION 'STATUTS_CONTRAT_POSTCONDITION : fn_finaliser_attribution_mission : corps inattendu (contrat rompu réutilisable)';
  END IF;
END;
$statuts_contrat_postcondition$;
