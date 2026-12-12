-- Annulation d'une candidature acceptée : le contrat rompu est celui du soignant qui annule, et seul le titulaire en
-- cours de la mission peut l'annuler.
--
-- Constat (définition LIVE relue en production le 12/12/2026, md5 du corps de94f91ff48fb57c98bd5e4963560452, identique
-- au dump re-baseliné du 10/12/2026) : public.fn_annuler_candidature_soignant lit le contrat par
--   SELECT * INTO v_contrat FROM public.contrats_mission WHERE mission_id = v_candidature.mission_id LIMIT 1;
-- sans filtre de soignant ni ordre. Une mission réattribuée porte deux contrats (ancien titulaire, puis nouveau) : c'est
-- l'état normal après réouverture, que les migrations 20261212120000 à 20261212122000 rendent correct. L'annulation par
-- le nouveau titulaire pouvait alors rompre le contrat de l'ancien et évaluer la condition de DPAE_ANNULATION sur ce
-- mauvais contrat (avant 20261212121000, l'écriture échouait en 23514 ; après, elle réussissait).
--
-- Second constat (revue B8 de la PR #1236) : la branche ACCEPTEE libère la mission
--   UPDATE missions SET statut = 'OUVERTE', soignant_assigne_id = NULL WHERE id = … AND statut IN ('ASSIGNEE','EN_COURS')
-- sans vérifier que la mission est encore attribuée au soignant de la candidature. Or une candidature ACCEPTEE survit à
-- la libération de son soignant (fn_annuler_mission_soignant et dec_penalite_annulation_tardive ne touchent pas
-- candidatures). Un ancien titulaire appelant la RPC avec sa candidature périmée retirait donc le titulaire actuel
-- (dont le contrat passait à ANNULE), recevait une pénalité et l'établissement était notifié ; sur une mission restée
-- OUVERTE, il recevait une seconde pénalité et une seconde notification. Avant 20261212121000/123000 ce chemin finissait
-- le plus souvent en 23514 ; il aurait réussi avec ces deux corrections seules.
--
-- Correction : redéfinition depuis le corps LIVE, trois écarts et aucun autre :
--   1. la sélection du contrat se limite au soignant de la candidature et prend son contrat le plus récent
--      (cree_le DESC, id DESC) ; si ce soignant n'a aucun contrat sur la mission, aucun contrat n'est touché ;
--   2. garde titulaire : une candidature ACCEPTEE n'est annulable que si la mission est ASSIGNEE ou EN_COURS avec ce
--      soignant pour titulaire (ligne lue FOR UPDATE) ; sinon refus avant toute écriture, sans pénalité, rupture,
--      notification ni audit : {success:false, error_code:'STATUT_INVALIDE', error:'Cette mission ne vous est plus
--      attribuée : la candidature ne peut plus être annulée.'} (code existant, déjà traité par le web et iOS qui
--      affichent error tel quel). La branche EN_ATTENTE (retrait libre) est inchangée. Les attributions qui posent
--      ACCEPTEE (fn_traiter_candidature, fn_repondre_proposition, fn_etab_valider_acceptation_urgence) attribuent la
--      mission au même soignant dans la même transaction : aucun parcours légitime n'est fermé.
--   3. réécriture sans effet de la garde d'identité (ci-dessous).
-- Écriture du statut du contrat, condition et charge utile de DPAE_ANNULATION, pénalités, score, notifications, audit,
-- messages et forme du retour inchangés.
-- Hors périmètre : la candidature laissée ACCEPTEE par fn_annuler_mission_soignant reste visible comme telle ; son
-- annulation est désormais refusée.
-- Réécriture d'écriture seule, sans effet : la garde d'identité « v_candidature.soignant_id != v_uid » devient
-- « IS DISTINCT FROM » (le contrôle tests/node/gardes-null-security-definer.node.mjs refuse toute garde de refus
-- NULL-dangereuse dans une nouvelle migration) ; candidatures.soignant_id est NOT NULL et v_uid NULL est déjà renvoyé
-- en NON_AUTHENTIFIE plus haut : même résultat sur toutes les entrées atteignables.
-- Signature, propriétaire, SECURITY DEFINER, search_path et droits inchangés (CREATE OR REPLACE conserve les ACL ; aucun
-- GRANT). Inventaire SECURITY DEFINER : empreinte mise à jour, catégorie RPC_UTILISATEUR_AUTH_INTERNE conservée.

DO $annulation_candidature_preflight$
DECLARE
  v_md5 text;
BEGIN
  SELECT pg_catalog.md5(p.prosrc) INTO v_md5
    FROM pg_catalog.pg_proc p
   WHERE p.oid = pg_catalog.to_regprocedure('public.fn_annuler_candidature_soignant(uuid,text,text,text)');
  IF v_md5 IS NULL THEN
    RAISE EXCEPTION 'ANNULATION_CANDIDATURE_PREFLIGHT : fn_annuler_candidature_soignant(uuid,text,text,text) absente';
  END IF;
  -- Corps LIVE d'avant, ou celui de cette migration (rejeu).
  IF v_md5 NOT IN ('de94f91ff48fb57c98bd5e4963560452', 'fe9d0ee952b031e342fe7886cfe71115') THEN
    RAISE EXCEPTION 'ANNULATION_CANDIDATURE_PREFLIGHT : corps différent de la définition LIVE relue (md5 %)', v_md5;
  END IF;
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL THEN
    RAISE EXCEPTION 'ANNULATION_CANDIDATURE_PREFLIGHT : inventaire SECURITY DEFINER absent';
  END IF;
END;
$annulation_candidature_preflight$;

CREATE OR REPLACE FUNCTION public.fn_annuler_candidature_soignant(p_candidature_id uuid, p_motif_categorie text, p_texte_libre text, p_justificatif_storage_path text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn_annuler_candidature$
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

  -- Contrat du soignant qui annule (le plus récent), jamais celui d'un ancien titulaire de la mission.
  SELECT * INTO v_contrat FROM public.contrats_mission
  WHERE mission_id = v_candidature.mission_id
    AND soignant_id = v_candidature.soignant_id
  ORDER BY cree_le DESC, id DESC
  LIMIT 1;
  IF FOUND THEN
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
$fn_annuler_candidature$;

INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT 'fn_annuler_candidature_soignant(uuid,text,text,text)', 'RPC_UTILISATEUR_AUTH_INTERNE', pg_catalog.md5(p.prosrc),
       'RPC authenticated: identité/tenancy interne observée (auth.uid). Contrat rompu : celui du soignant de la candidature, le plus récent ; candidature acceptée annulable seulement par le titulaire en cours. Source : 20261212123000_annulation_candidature_contrat_du_soignant.sql',
       pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE p.oid = 'public.fn_annuler_candidature_soignant(uuid,text,text,text)'::regprocedure
ON CONFLICT (signature) DO UPDATE
SET categorie = EXCLUDED.categorie,
    definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification,
    recense_le = EXCLUDED.recense_le;

DO $annulation_candidature_postcondition$
DECLARE
  v_proc oid := 'public.fn_annuler_candidature_soignant(uuid,text,text,text)'::regprocedure;
BEGIN
  IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = v_proc)
     OR (SELECT pg_catalog.pg_get_userbyid(p.proowner) FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) <> 'postgres'
     OR (SELECT p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) IS DISTINCT FROM ARRAY['search_path=public']
     OR NOT pg_catalog.has_function_privilege('authenticated', v_proc, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_proc, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_proc, 'EXECUTE') THEN
    RAISE EXCEPTION 'ANNULATION_CANDIDATURE_POSTCONDITION : SECURITY DEFINER, propriétaire, search_path ou droits inattendus';
  END IF;
  IF (SELECT p.prosrc FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) !~ 'AND soignant_id = v_candidature\.soignant_id\s+ORDER BY cree_le DESC, id DESC' THEN
    RAISE EXCEPTION 'ANNULATION_CANDIDATURE_POSTCONDITION : sélection du contrat non limitée au soignant de la candidature';
  END IF;
  IF (SELECT p.prosrc FROM pg_catalog.pg_proc p WHERE p.oid = v_proc) !~ 'AND soignant_assigne_id = v_candidature\.soignant_id\s+AND statut IN \(''ASSIGNEE'', ''EN_COURS''\)\s+FOR UPDATE;\s+IF NOT FOUND THEN\s+RETURN jsonb_build_object\(''success'', false, ''error_code'', ''STATUT_INVALIDE''' THEN
    RAISE EXCEPTION 'ANNULATION_CANDIDATURE_POSTCONDITION : garde titulaire absente (candidature acceptée sans attribution en cours)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i, pg_catalog.pg_proc p
                  WHERE i.signature = 'fn_annuler_candidature_soignant(uuid,text,text,text)' AND p.oid = v_proc
                    AND i.definition_md5 = pg_catalog.md5(p.prosrc) AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE') THEN
    RAISE EXCEPTION 'ANNULATION_CANDIDATURE_POSTCONDITION : inventaire SECURITY DEFINER non à jour';
  END IF;
END;
$annulation_candidature_postcondition$;
