-- Contrats de mission : une annulation ou une rupture écrite par le serveur tient sur un contrat signé des deux côtés.
--
-- Constat (dump re-baseliné du 10/12/2026, supabase/schema/public.sql ; migrations 20261212121000 et 20261212123000
-- de la PR #1236 pour les objets qu'elles redéfinissent) :
--   1. public.dec_proteger_signature_contrat (l. 3460-3508 du dump ; BEFORE UPDATE, non SECURITY DEFINER) recalcule le
--      statut depuis les signatures à chaque UPDATE : « IF NEW.signature_soignant = TRUE AND
--      NEW.signature_etablissement = TRUE THEN NEW.statut := 'SIGNE_COMPLET' ». Sur un contrat signé des deux côtés,
--      ANNULE, RUPTURE_ETAB ou RUPTURE_SOIGNANT écrits par le serveur redeviennent SIGNE_COMPLET, sans erreur.
--      Conséquences : la rupture de fn_annuler_mission_etab (l. 18787) et celle de fn_annuler_candidature_soignant ne
--      s'enregistrent jamais sur un contrat signé ; l'ANNULE que fn_trg_annuler_contrat_orphelin (l. 63081) pose sur le
--      contrat d'un titulaire libéré non plus, si bien que le contrat d'un ancien titulaire reste SIGNE_COMPLET sur la
--      mission ; fn_finaliser_attribution_mission (version de 20261212121000) réutilise alors ce contrat à une
--      réattribution au même soignant ; l'action DPAE_ANNULATION de l'Edge process-externalisation-actions, qui exige
--      statut = 'RUPTURE_ETAB', est toujours refusée (DPAE_CONTRAT_SALARIE_IDENTITY_MISMATCH).
--      Le déclencheur dec_contrat_rupture_terminale (20261212121000) ne l'empêche pas : il s'exécute AVANT
--      dec_proteger_signature_contrat (ordre alphabétique des déclencheurs BEFORE UPDATE de contrats_mission :
--      dec_contrat_rupture_terminale, dec_proteger_signature_contrat, dec_xss_contrat, trg_p0_rbac_contrats_mission,
--      trg_protect_contrat_integrity), et un UPDATE ultérieur sans changement de statut passe son contrôle.
--   2. Écritures client sur contrats_mission (l. 79995-80003, 86906) : GRANT SELECT, INSERT, DELETE, UPDATE à
--      authenticated sur toute la table (aucun GRANT de colonne) ; politique pol_contrat_update FOR UPDATE USING
--      (est_admin()) seule politique UPDATE permissive (pol_compte_auth_actif_restrictive est restrictive). Un soignant
--      ou un établissement n'atteint donc aucune ligne par PostgREST direct : ni écriture ni retrait d'un statut, avant
--      comme après cette migration (vérifié en préflight). Les écritures client passent par des fonctions SECURITY
--      DEFINER ; aucune ne prend un statut en paramètre.
--   3. est_admin_etablissement() vaut NULL (et non false) pour un compte sans rôle d'établissement, donc pour un
--      soignant. fn_protect_contrat_integrity (trg_protect_contrat_integrity, l. 50491) protège le statut par
--      « OLD.soignant_id = auth.uid() AND NOT est_admin() AND NOT est_admin_etablissement() » : condition NULL pour un
--      soignant, branche jamais prise. Elle ne remet donc pas à OLD.statut le RUPTURE_SOIGNANT qu'écrit
--      fn_annuler_candidature_soignant sous l'identité du soignant. Si ce NULL est corrigé un jour (lot B9 dédié), cette
--      écriture serait annulée en silence par ce déclencheur : à traiter dans ce lot-là. Les branches
--      « est_soignant() AND NOT est_admin() » et « est_admin_etablissement() AND NOT est_admin() » de
--      dec_proteger_signature_contrat ne touchent pas le statut.
--   4. Écrivains de contrats_mission.statut (dump, Edge, #1236) :
--        dec_annuler_contrat_si_mission_annulee (l. 776) → ANNULE, sauf SIGNE_COMPLET et ANNULE : inchangé sur un
--          contrat signé ; un contrat RUPTURE_* garde sa rupture (dec_contrat_rupture_terminale) ;
--        fn_trg_annuler_contrat_orphelin (l. 63081) → ANNULE sur les contrats du titulaire libéré : désormais tenu sur
--          un contrat signé ;
--        fn_annuler_mission (l. 18455) → ANNULE sur tous les contrats (« statut != 'SIGNE' ») : désormais tenu sur un
--          contrat signé ; aucun appelant (EXECUTE à aucun rôle client, aucun appel dans le dump, src/, ios-native/,
--          supabase/functions/) ;
--        fn_annuler_mission_etab (l. 18644) → RUPTURE_ETAB sur le contrat SIGNE_COMPLET le plus récent : désormais
--          tenu ; statut lu AVANT l'écriture (indemnité, score, DPAE_ANNULATION, audit, retour inchangés) ;
--        fn_annuler_candidature_soignant (20261212123000) → RUPTURE_SOIGNANT : désormais tenu ; voir correction 2 ;
--        fn_relancer_signatures_contrats (l. 53778) → EXPIRE sur des contrats non signés des deux côtés : inchangé ;
--        fn_signer_contrat_etablissement, fn_signer_contrat_soignant, fn_signer_contrat_otp → SIGNE_* : refusent
--          ANNULE, EXPIRE, REFUSE ; RUPTURE_* refusé par dec_contrat_rupture_terminale : inchangés ;
--        fn_finaliser_attribution_mission (INSERT EN_ATTENTE_SIGNATURES) : inchangée ;
--        fn_enregistrer_numero_dpae, fn_supprimer_mon_compte, fn_supprimer_mon_compte_etablissement et l'Edge
--          generate-contrat-mission-pdf écrivent d'autres colonnes (statut inchangé, comparé en compare-and-set par
--          l'Edge) : inchangés.
--
-- Correction :
--   1. public.dec_proteger_signature_contrat, redéfinie depuis le corps LIVE (préflight par empreinte), un seul écart :
--      le recalcul automatique du statut n'a pas lieu quand NEW.statut est ANNULE, RUPTURE_SOIGNANT ou RUPTURE_ETAB.
--      Un statut terminal écrit par le serveur tient donc, et un UPDATE ultérieur qui ne touche pas le statut le garde.
--      Les remises à OLD des colonnes de signature, de contenu et d'identité (branches soignant et établissement) ne
--      changent pas. Aucune altération client ouverte : aucun client n'écrit contrats_mission directement (constat 2),
--      aucune fonction appelable par un client n'écrit un statut reçu en paramètre, et les fonctions de signature
--      refusent un contrat ANNULE ou rompu. Un retour d'un statut terminal vers un statut signé reste possible pour
--      un administrateur plateforme qui l'écrit explicitement (comme avant) ; il reste refusé pour une rupture
--      (dec_contrat_rupture_terminale). Fonction non SECURITY DEFINER, search_path public, sans EXECUTE client : inchangé.
--   2. public.fn_annuler_candidature_soignant, redéfinie depuis la version de 20261212123000, un seul écart : le contrat
--      du soignant qui annule est lu AVANT la libération de la mission. Avec la correction 1, l'ANNULE posé par
--      fn_trg_annuler_contrat_orphelin pendant la libération tiendrait, et la condition de DPAE_ANNULATION
--      (« v_contrat.statut = 'SIGNE_COMPLET' ») lue après ne serait plus jamais vraie : l'action, enfilée aujourd'hui
--      pour un contrat salarié signé, disparaîtrait sans décision. Lu avant, le statut est celui du contrat au moment de
--      l'annulation (même sélection : soignant de la candidature, le plus récent) ; « IF FOUND » devient
--      « IF v_contrat.id IS NOT NULL » (FOUND est remis par les UPDATE intermédiaires). Rupture, pénalités, score,
--      notifications, audit, messages et retour inchangés. Inventaire SECURITY DEFINER : empreinte mise à jour,
--      catégorie RPC_UTILISATEUR_AUTH_INTERNE conservée ; droits inchangés (CREATE OR REPLACE, aucun GRANT).
--
-- Rappel DPAE_ANNULATION : une fois la rupture enregistrée, l'action DPAE_ANNULATION enfilée par fn_annuler_mission_etab
-- pour un contrat salarié signé (CDD, CDDU, VACATION) deviendrait traitable par l'Edge process-externalisation-actions
-- (e-mail DPAE_ANNULATION_RAPPEL et notification push à l'établissement, jamais envoyés jusqu'ici). Le verrou de
-- 20261212130500_verrou_rappel_dpae_annulation (prérequis vérifié en préflight) garde le statu quo : l'action est créée
-- CANCELLED tant que parametres_systeme.dpae_annulation_rappel_actif ne vaut pas 1 (docs/WORKER_EXTERNALISATION.md).

-- Non traité ici (listé dans la PR) : statut d'un contrat signé après un empêchement impérieux (décision de la
-- fondatrice) ; EXPIRE n'est pas protégé (jamais écrit sur un contrat signé des deux côtés) ; lecteurs dont l'affichage
-- change parce que le statut est enfin enregistré (fn_mes_dpae, fn_rappel_dpae_quotidien, pages web et iOS).
-- Aucun droit, aucune politique, aucun déclencheur ajouté ou retiré. Aucune donnée modifiée (production au 12/12/2026 :
-- un contrat, SIGNE_ETABLISSEMENT ; aucun contrat SIGNE_COMPLET).
--
-- Empreintes (md5 de prosrc) :
--   dec_proteger_signature_contrat   LIVE 74fc529a241273583515084a5e27a1d5 → 0a9ca587f70235487c98088b19365708
--   fn_annuler_candidature_soignant  20261212123000 fe9d0ee952b031e342fe7886cfe71115 → 25b2d27564d0079592e1e3809638ed9f
--                                    (LIVE avant #1236 : de94f91ff48fb57c98bd5e4963560452, refusé : #1236 d'abord)

DO $rupture_signee_preflight$
DECLARE
  p record;
  v_md5 text;
  v_politiques text;
BEGIN
  SELECT * INTO p FROM pg_catalog.pg_proc
   WHERE oid = pg_catalog.to_regprocedure('public.dec_proteger_signature_contrat()');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : dec_proteger_signature_contrat absente';
  END IF;
  -- Corps LIVE d'avant, ou celui de cette migration (rejeu).
  IF pg_catalog.md5(p.prosrc) NOT IN ('74fc529a241273583515084a5e27a1d5', '0a9ca587f70235487c98088b19365708') THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : dec_proteger_signature_contrat différente de la définition LIVE relue (md5 %)',
      pg_catalog.md5(p.prosrc);
  END IF;
  IF p.prosecdef OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
     OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
     OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : dec_proteger_signature_contrat : attributs ou droits inattendus';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.contrats_mission'::regclass AND NOT t.tgisinternal
                    AND t.tgname = 'dec_proteger_signature_contrat' AND t.tgenabled = 'O' AND t.tgfoid = p.oid
                    AND (t.tgtype & 2) <> 0 AND (t.tgtype & 16) <> 0 AND (t.tgtype & 1) <> 0) THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : déclencheur dec_proteger_signature_contrat absent ou inattendu';
  END IF;
  -- Prérequis #1236 (20261212121000) : statuts de rupture admis et terminaux.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.contrats_mission'::regclass AND NOT t.tgisinternal
                    AND t.tgname = 'dec_contrat_rupture_terminale' AND t.tgenabled = 'O')
     OR COALESCE((SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint c
                   WHERE c.conrelid = 'public.contrats_mission'::regclass AND c.conname = 'contrats_mission_statut_check'), '')
        NOT LIKE '%RUPTURE_SOIGNANT%RUPTURE_ETAB%' THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : migration 20261212121000 (PR #1236) absente';
  END IF;
  -- Prérequis 20261212130500 : rappel DPAE_ANNULATION verrouillé avant que la rupture ne s'enregistre.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                  WHERE t.tgrelid = 'public.externalisation_actions'::regclass AND NOT t.tgisinternal
                    AND t.tgname = 'dec_verrou_rappel_dpae_annulation' AND t.tgenabled = 'O') THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : verrou du rappel DPAE_ANNULATION (20261212130500) absent';
  END IF;
  -- Aucune écriture client directe : RLS active et forcée, seule politique UPDATE permissive réservée à l'administrateur.
  IF NOT (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_catalog.pg_class c
           WHERE c.oid = 'public.contrats_mission'::regclass) THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : RLS de contrats_mission inactive';
  END IF;
  SELECT string_agg(pol.polname || '=' || COALESCE(pg_catalog.pg_get_expr(pol.polqual, pol.polrelid), '-'), ', ')
    INTO v_politiques
    FROM pg_catalog.pg_policy pol
   WHERE pol.polrelid = 'public.contrats_mission'::regclass AND pol.polpermissive AND pol.polcmd IN ('w', '*');
  IF v_politiques IS DISTINCT FROM 'pol_contrat_update=est_admin()' THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : politiques UPDATE permissives de contrats_mission inattendues : %', v_politiques;
  END IF;

  SELECT pg_catalog.md5(p2.prosrc) INTO v_md5 FROM pg_catalog.pg_proc p2
   WHERE p2.oid = pg_catalog.to_regprocedure('public.fn_annuler_candidature_soignant(uuid,text,text,text)');
  -- Version de 20261212123000 (PR #1236), ou celle de cette migration (rejeu).
  IF v_md5 IS NULL OR v_md5 NOT IN ('fe9d0ee952b031e342fe7886cfe71115', '25b2d27564d0079592e1e3809638ed9f') THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : fn_annuler_candidature_soignant absente ou différente de 20261212123000 (md5 %) : migrer #1236 d''abord',
      v_md5;
  END IF;
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : inventaire SECURITY DEFINER absent';
  END IF;
  IF EXISTS (SELECT 1 FROM private.security_definer_inventory i
              WHERE i.signature = 'fn_annuler_candidature_soignant(uuid,text,text,text)' AND i.categorie <> 'RPC_UTILISATEUR_AUTH_INTERNE') THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_PREFLIGHT : fn_annuler_candidature_soignant : catégorie d''inventaire inattendue';
  END IF;
END;
$rupture_signee_preflight$;

CREATE OR REPLACE FUNCTION public.dec_proteger_signature_contrat()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $dec_proteger_signature_terminal$
BEGIN
    IF est_soignant() AND NOT est_admin() THEN
        -- Le soignant ne peut signer QUE sa propre partie
        NEW.signature_etablissement := OLD.signature_etablissement;
        NEW.signature_etablissement_le := OLD.signature_etablissement_le;
        NEW.signature_image_etablissement := OLD.signature_image_etablissement;
        NEW.signature_ip_etablissement := OLD.signature_ip_etablissement;
        NEW.signature_navigateur_etablissement := OLD.signature_navigateur_etablissement;
        -- Il ne peut pas modifier le contenu ni le numéro
        NEW.contenu_html := OLD.contenu_html;
        NEW.numero_contrat := OLD.numero_contrat;
        NEW.type_contrat := OLD.type_contrat;
        NEW.etablissement_id := OLD.etablissement_id;
        NEW.soignant_id := OLD.soignant_id;
        NEW.mission_id := OLD.mission_id;
    END IF;

    IF est_admin_etablissement() AND NOT est_admin() THEN
        -- L'admin étab ne peut signer QUE sa propre partie
        NEW.signature_soignant := OLD.signature_soignant;
        NEW.signature_soignant_le := OLD.signature_soignant_le;
        NEW.signature_image_soignant := OLD.signature_image_soignant;
        NEW.signature_ip_soignant := OLD.signature_ip_soignant;
        NEW.signature_navigateur_soignant := OLD.signature_navigateur_soignant;
        -- Il ne peut pas modifier le contenu ni le numéro
        NEW.contenu_html := OLD.contenu_html;
        NEW.numero_contrat := OLD.numero_contrat;
        NEW.type_contrat := OLD.type_contrat;
        NEW.etablissement_id := OLD.etablissement_id;
        NEW.soignant_id := OLD.soignant_id;
        NEW.mission_id := OLD.mission_id;
    END IF;

    -- Auto-update du statut, sauf statut terminal (annulation, rupture) : il est conservé tel qu'écrit.
    IF NEW.statut IN ('ANNULE', 'RUPTURE_SOIGNANT', 'RUPTURE_ETAB') THEN
        NULL;
    ELSIF NEW.signature_soignant = TRUE AND NEW.signature_etablissement = TRUE THEN
        NEW.statut := 'SIGNE_COMPLET';
    ELSIF NEW.signature_soignant = TRUE AND OLD.signature_soignant IS DISTINCT FROM TRUE THEN
        NEW.statut := 'SIGNE_SOIGNANT';
    ELSIF NEW.signature_etablissement = TRUE AND OLD.signature_etablissement IS DISTINCT FROM TRUE THEN
        NEW.statut := 'SIGNE_ETABLISSEMENT';
    END IF;

    RETURN NEW;
END;
$dec_proteger_signature_terminal$;

CREATE OR REPLACE FUNCTION public.fn_annuler_candidature_soignant(p_candidature_id uuid, p_motif_categorie text, p_texte_libre text, p_justificatif_storage_path text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn_annuler_candidature_rupture$
DECLARE
  v_uid uuid := auth.uid();
  v_candidature RECORD;
  v_mission RECORD;
  v_contrat RECORD;
  v_penalite jsonb;
  v_event_id uuid;
  v_points int;
  v_motif_event text;
  v_signalement boolean;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'NON_AUTHENTIFIE', 'error', 'Non authentifié');
  END IF;

  IF p_motif_categorie IS NULL OR p_motif_categorie NOT IN (
    'URGENCE_PERSONNELLE', 'URGENCE_MEDICALE', 'DEUIL',
    'PROBLEME_TRANSPORT', 'CHANGEMENT_AVIS', 'AUTRE'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'MOTIF_INVALIDE',
                                'error', 'Motif requis (URGENCE_PERSONNELLE, URGENCE_MEDICALE, DEUIL, PROBLEME_TRANSPORT, CHANGEMENT_AVIS, AUTRE)');
  END IF;

  IF p_texte_libre IS NULL OR length(trim(p_texte_libre)) < 10 THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'TEXTE_REQUIS',
                                'error', 'Texte libre obligatoire (min 10 caractères)');
  END IF;

  SELECT * INTO v_candidature FROM public.candidatures WHERE id = p_candidature_id;
  IF v_candidature IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'CANDIDATURE_INTROUVABLE', 'error', 'Candidature introuvable');
  END IF;

  IF v_candidature.soignant_id IS DISTINCT FROM v_uid THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'NON_AUTORISE',
                                'error', 'Vous n''êtes pas le soignant de cette candidature');
  END IF;

  IF v_candidature.statut NOT IN ('ACCEPTEE', 'EN_ATTENTE') THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'STATUT_INVALIDE',
                                'error', 'Candidature pas dans un état annulable (statut : ' || v_candidature.statut || ')');
  END IF;

  SELECT * INTO v_mission FROM public.missions WHERE id = v_candidature.mission_id;
  IF v_mission IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'MISSION_INTROUVABLE', 'error', 'Mission introuvable');
  END IF;

  -- Candidature acceptée : la mission doit encore être attribuée à ce soignant (ASSIGNEE ou EN_COURS), sinon refus
  -- avant toute écriture. La ligne est verrouillée jusqu'à la libération plus bas.
  IF v_candidature.statut = 'ACCEPTEE' THEN
    PERFORM 1 FROM public.missions
     WHERE id = v_candidature.mission_id
       AND soignant_assigne_id = v_candidature.soignant_id
       AND statut IN ('ASSIGNEE', 'EN_COURS')
     FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error_code', 'STATUT_INVALIDE',
                                  'error', 'Cette mission ne vous est plus attribuée : la candidature ne peut plus être annulée.');
    END IF;
  END IF;

  PERFORM set_config('jolene.annulation_soignant_ctx', 'true', true);

  IF v_candidature.statut = 'EN_ATTENTE' THEN
    UPDATE public.candidatures SET
      statut = 'ANNULEE',
      traite_le = NOW(),
      motif_refus = p_texte_libre
    WHERE id = p_candidature_id;

    INSERT INTO public.journaux_audit (
      acteur_id, type_acteur, action, type_ressource, id_ressource, details
    ) VALUES (
      v_uid, 'SOIGNANT', 'SYSTEM', 'candidature', p_candidature_id,
      jsonb_build_object('evenement', 'CANDIDATURE_ANNULEE_PAR_SOIGNANT',
                          'motif_categorie', p_motif_categorie,
                          'texte_libre', p_texte_libre,
                          'libre', true,
                          'statut_initial', v_candidature.statut)
    );

    RETURN jsonb_build_object('success', true, 'libre', true, 'points', 0,
                                'message', 'Candidature retirée sans impact');
  END IF;

  v_penalite := public.fn_calculer_penalite_annulation_soignant(
    v_candidature.acceptee_a, v_mission.debut_le, v_mission.est_asap
  );

  v_points := (v_penalite->>'points')::int;
  v_motif_event := v_penalite->>'motif';
  v_signalement := COALESCE((v_penalite->>'signalement_admin')::boolean, false);

  -- Contrat du soignant qui annule (le plus récent), jamais celui d'un ancien titulaire de la mission. Lu AVANT la
  -- libération de la mission : fn_trg_annuler_contrat_orphelin passe alors ce contrat à ANNULE, et la condition de
  -- DPAE_ANNULATION porte sur son statut au moment de l'annulation.
  SELECT * INTO v_contrat FROM public.contrats_mission
  WHERE mission_id = v_candidature.mission_id
    AND soignant_id = v_candidature.soignant_id
  ORDER BY cree_le DESC, id DESC
  LIMIT 1;

  UPDATE public.candidatures SET
    statut = 'ANNULEE',
    traite_le = NOW(),
    motif_refus = p_motif_categorie || ' : ' || p_texte_libre
  WHERE id = p_candidature_id;

  UPDATE public.missions SET
    statut = 'OUVERTE',
    soignant_assigne_id = NULL,
    modifie_le = NOW()
  WHERE id = v_candidature.mission_id AND statut IN ('ASSIGNEE', 'EN_COURS');

  IF v_contrat.id IS NOT NULL THEN
    UPDATE public.contrats_mission SET
      statut = 'RUPTURE_SOIGNANT',
      modifie_le = NOW()
    WHERE id = v_contrat.id;

    IF public.fn_type_contrat_salarie(v_contrat.type_contrat)
       AND v_contrat.statut = 'SIGNE_COMPLET' THEN
      INSERT INTO public.externalisation_actions (type_action, payload, source, source_id)
      VALUES ('DPAE_ANNULATION',
              jsonb_build_object('contrat_id', v_contrat.id, 'mission_id', v_candidature.mission_id,
                                  'motif', 'ANNULATION_SOIGNANT', 'echeance_legale_h', 48),
              'ANNULATION_MISSION', p_candidature_id);
    END IF;
  END IF;

  IF v_points < 0 THEN
    INSERT INTO public.evenements_score_soignant (
      soignant_id, type_evenement, points, motif, contestable,
      mission_id, candidature_id, justificatif_storage_path,
      details
    ) VALUES (
      v_uid, v_motif_event, v_points,
      p_motif_categorie || ' : ' || left(p_texte_libre, 200),
      true,
      v_candidature.mission_id, p_candidature_id, p_justificatif_storage_path,
      jsonb_build_object(
        'motif_categorie', p_motif_categorie,
        'texte_libre', p_texte_libre,
        'delta_mission_h', EXTRACT(EPOCH FROM (v_mission.debut_le - NOW())) / 3600,
        'delta_retract_min', EXTRACT(EPOCH FROM (NOW() - v_candidature.acceptee_a)) / 60,
        'est_asap', v_mission.est_asap,
        'signalement_admin', v_signalement
      )
    ) RETURNING id INTO v_event_id;

    IF v_signalement THEN
      INSERT INTO public.journaux_audit (
        acteur_id, type_acteur, action, type_ressource, id_ressource, details
      ) VALUES (
        v_uid, 'SOIGNANT', 'SYSTEM', 'soignant', v_uid,
        jsonb_build_object('evenement', 'ALERTE_ADMIN_NO_SHOW',
                            'mission_id', v_candidature.mission_id,
                            'event_score_id', v_event_id,
                            'motif_categorie', p_motif_categorie,
                            'action_requise', 'REVISION_MANUELLE_ADMIN')
      );
    END IF;
  END IF;

  INSERT INTO public.externalisation_actions (type_action, payload, source, source_id)
  VALUES
    ('EMAIL_NOTIF', jsonb_build_object(
      'destinataire_id', v_mission.etablissement_id,
      'type', 'CANDIDATURE_ANNULEE_SOIGNANT',
      'data', jsonb_build_object(
        'mission_id', v_mission.id,
        'motif_categorie', p_motif_categorie,
        'libre', v_points = 0
      )
    ), 'ANNULATION_MISSION', p_candidature_id),
    ('PUSH_NOTIF', jsonb_build_object(
      'destinataire_id', v_mission.etablissement_id,
      'type_evenement', 'CANDIDATURE_ANNULEE_SOIGNANT',
      'titre', 'Le soignant a annulé',
      'corps', 'La mission est de nouveau disponible. Notifications envoyées aux soignants matching.'
    ), 'ANNULATION_MISSION', p_candidature_id);

  INSERT INTO public.journaux_audit (
    acteur_id, type_acteur, action, type_ressource, id_ressource, details
  ) VALUES (
    v_uid, 'SOIGNANT', 'SYSTEM', 'candidature', p_candidature_id,
    jsonb_build_object(
      'evenement', 'CANDIDATURE_ANNULEE_PAR_SOIGNANT',
      'motif_categorie', p_motif_categorie,
      'texte_libre', p_texte_libre,
      'points', v_points,
      'motif_score', v_motif_event,
      'event_score_id', v_event_id,
      'mission_id', v_mission.id,
      'signalement_admin', v_signalement
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'libre', v_points = 0,
    'points', v_points,
    'motif_score', v_motif_event,
    'event_score_id', v_event_id,
    'contestable', v_points < 0,
    'signalement_admin', v_signalement
  );
END;
$fn_annuler_candidature_rupture$;

INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT 'fn_annuler_candidature_soignant(uuid,text,text,text)', 'RPC_UTILISATEUR_AUTH_INTERNE', pg_catalog.md5(p.prosrc),
       'RPC authenticated: identité/tenancy interne observée (auth.uid). Contrat rompu : celui du soignant de la candidature, le plus récent, lu avant la libération de la mission ; candidature acceptée annulable seulement par le titulaire en cours. Source : 20261212131000_rupture_contrat_signe_enregistree.sql',
       pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE p.oid = 'public.fn_annuler_candidature_soignant(uuid,text,text,text)'::regprocedure
ON CONFLICT (signature) DO UPDATE
SET categorie = EXCLUDED.categorie,
    definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification,
    recense_le = EXCLUDED.recense_le;

DO $rupture_signee_postcondition$
DECLARE
  v_proteger oid := 'public.dec_proteger_signature_contrat()'::regprocedure;
  v_annuler oid := 'public.fn_annuler_candidature_soignant(uuid,text,text,text)'::regprocedure;
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p WHERE p.oid = v_proteger)
       IS DISTINCT FROM '0a9ca587f70235487c98088b19365708'
     OR (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_proteger)
     OR (SELECT p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid = v_proteger) IS DISTINCT FROM ARRAY['search_path=public']
     OR pg_catalog.has_function_privilege('authenticated', v_proteger, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_proteger, 'EXECUTE') THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_POSTCONDITION : dec_proteger_signature_contrat inattendue';
  END IF;
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p WHERE p.oid = v_annuler)
       IS DISTINCT FROM '25b2d27564d0079592e1e3809638ed9f'
     OR NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_annuler)
     OR (SELECT pg_catalog.pg_get_userbyid(p.proowner) FROM pg_catalog.pg_proc p WHERE p.oid = v_annuler) <> 'postgres'
     OR (SELECT p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid = v_annuler) IS DISTINCT FROM ARRAY['search_path=public']
     OR NOT pg_catalog.has_function_privilege('authenticated', v_annuler, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_annuler, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_annuler, 'EXECUTE') THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_POSTCONDITION : fn_annuler_candidature_soignant : corps, SECURITY DEFINER, propriétaire, search_path ou droits inattendus';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i, pg_catalog.pg_proc p
                  WHERE i.signature = 'fn_annuler_candidature_soignant(uuid,text,text,text)' AND p.oid = v_annuler
                    AND i.definition_md5 = pg_catalog.md5(p.prosrc) AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE') THEN
    RAISE EXCEPTION 'RUPTURE_SIGNEE_POSTCONDITION : inventaire SECURITY DEFINER non à jour';
  END IF;
END;
$rupture_signee_postcondition$;
