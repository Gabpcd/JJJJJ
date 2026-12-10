-- Contrat de service établissement v1.0.1 : § 4.3 (assiette de la commission,
-- mots de l'article 2 des CGV, heures retenues) et § 4.4 (taux figé, montant
-- calculé). Le calcul ne change pas.
--
-- Redéfinition partie de la définition LIVE de production lue le 10/12/2026
-- (md5(prosrc) 63a4c9d32aa2270bd53bc002a3ea0406, garde-fou 9.0 n°2). Seuls
-- changent :
--   * la version acceptée : 'v1.0.1' seulement ;
--   * 'v1.0' reçoit un refus explicite (code CONTRAT_VERSION_PERIMEE) : le
--     texte v1.0 n'est plus affiché, une signature v1.0 lierait une preuve à
--     un texte que le signataire n'a pas vu (principe « un gap connu reste
--     verrouillé ») ;
--   * l'empreinte du modèle : sha256 de CONTRAT_SERVICE_TEXTE
--     (src/constantes/contratServiceEtablissement.ts), gardée par
--     src/constantes/contratServiceEtablissement.test.ts.
-- Les signatures existantes (comptes de test uniquement au 10/12/2026) ne
-- sont ni modifiées ni révoquées.

CREATE OR REPLACE FUNCTION public.fn_signer_contrat_service(p_version text, p_ip text, p_user_agent text, p_contenu_hash text, p_signature_s3_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'storage', 'extensions'
AS $signer_contrat_v101$
DECLARE
  v_uid uuid := auth.uid();
  v_etab_id uuid := public.mon_etablissement_id();
  v_etab record;
  v_headers jsonb;
  v_real_ip text;
  v_user_agent text;
  v_canonical_hash text;
  v_signature_le timestamptz;
BEGIN
  IF v_uid IS NULL OR NOT public.fn_compte_auth_actif() OR v_etab_id IS NULL
     OR NOT public.fn_a_permission_etablissement('profil_etab', v_etab_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Accès refusé');
  END IF;
  -- Texte v1.0 retiré le 10/12/2026 (migration 20261210200000). Une page web
  -- ancienne doit être rechargée ; l'application Android 1.0.9 (26) embarque
  -- l'ancien texte sans mise à jour possible : signature sur le site
  -- (docs/mobile-swift/DECISION_ANDROID.md, docs/recettes/2026-12-10-contrat-service-v101.md).
  IF p_version = 'v1.0' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'CONTRAT_VERSION_PERIMEE',
      'error', 'Cette version du contrat n''est plus proposée. Rechargez la page ; depuis l''application Android, signez le contrat sur jolene.app.'
    );
  END IF;
  IF p_version IS DISTINCT FROM 'v1.0.1' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Version du contrat non reconnue');
  END IF;
  IF p_signature_s3_key IS NULL
     OR p_signature_s3_key NOT LIKE v_uid::text || '/signatures/contrat-service-%'
     OR p_signature_s3_key LIKE '%..%'
     OR NOT EXISTS (
       SELECT 1 FROM storage.objects o
       WHERE o.bucket_id = 'jolene-documents'
         AND o.name = p_signature_s3_key
         AND COALESCE(o.metadata->>'mimetype', '') IN ('image/png', 'image/jpeg')
     ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Signature électronique manquante ou invalide');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_etab_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.contrats_service_signatures
    WHERE etablissement_id = v_etab_id AND revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Contrat déjà signé et actif');
  END IF;

  SELECT id, nom, siret, type, adresse_rue, adresse_code_postal,
         adresse_ville, email_contact, representant_nom, representant_prenom
    INTO v_etab
  FROM public.etablissements
  WHERE id = v_etab_id AND supprime_le IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Établissement introuvable'); END IF;

  -- Cette empreinte ne dépend d'aucune valeur envoyée par le navigateur. Elle
  -- lie la version du modèle et les données légales relues en base.
  v_canonical_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'template_fingerprint', '87ab7c149d255be2f22df2bd6137bd833585bf42d148a9f7dac6dc42bd411464',
    'version', 'v1.0.1',
    'etablissement_id', v_etab.id,
    'nom', COALESCE(v_etab.nom, ''),
    'siret', COALESCE(v_etab.siret, ''),
    'type', COALESCE(v_etab.type::text, ''),
    'adresse_rue', COALESCE(v_etab.adresse_rue, ''),
    'adresse_code_postal', COALESCE(v_etab.adresse_code_postal, ''),
    'adresse_ville', COALESCE(v_etab.adresse_ville, ''),
    'email_contact', COALESCE(v_etab.email_contact, ''),
    'representant_nom', COALESCE(v_etab.representant_nom, ''),
    'representant_prenom', COALESCE(v_etab.representant_prenom, '')
  )::text, 'UTF8'), 'sha256'), 'hex');

  BEGIN
    v_headers := current_setting('request.headers', true)::jsonb;
  EXCEPTION WHEN OTHERS THEN
    v_headers := '{}'::jsonb;
  END;
  v_real_ip := COALESCE(
    NULLIF(v_headers->>'cf-connecting-ip', ''),
    NULLIF(split_part(COALESCE(v_headers->>'x-forwarded-for', ''), ',', 1), ''),
    NULLIF(v_headers->>'x-real-ip', ''),
    'unknown'
  );
  v_user_agent := left(COALESCE(NULLIF(v_headers->>'user-agent', ''), NULLIF(p_user_agent, ''), 'unknown'), 500);

  INSERT INTO public.contrats_service_signatures
    (etablissement_id, version, ip_address, user_agent, contenu_hash, signature_s3_key)
  VALUES
    (v_etab_id, 'v1.0.1', v_real_ip, v_user_agent, v_canonical_hash, p_signature_s3_key)
  RETURNING signed_at INTO v_signature_le;

  UPDATE public.etablissements
  SET contrat_service_signe = true,
      contrat_service_signe_le = v_signature_le,
      modifie_le = now()
  WHERE id = v_etab_id;

  PERFORM public.fn_ecrire_audit_safe(
    p_acteur_id := v_uid,
    p_type_acteur := 'ADMIN_ETABLISSEMENT',
    p_action := 'CONTRAT_SIGNE',
    p_type_ressource := 'etablissement',
    p_id_ressource := v_etab_id,
    p_details := jsonb_build_object(
      'type', 'contrat_service_jolene', 'version', 'v1.0.1',
      'empreinte_serveur', true, 'has_signature_image', true
    )
  );
  RETURN jsonb_build_object('success', true, 'version', 'v1.0.1', 'contenu_hash', v_canonical_hash);
END;
$signer_contrat_v101$;

-- Droits identiques à la production (postgres, authenticated, service_role ;
-- ni PUBLIC ni anon). CREATE OR REPLACE les conserve ; on les repose pour une
-- base neuve et on les vérifie.
REVOKE ALL ON FUNCTION public.fn_signer_contrat_service(text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_signer_contrat_service(text, text, text, text, text) TO authenticated, service_role;

UPDATE private.security_definer_inventory i
   SET definition_md5 = pg_catalog.md5(p.prosrc),
       recense_le = pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE i.signature = 'fn_signer_contrat_service(text,text,text,text,text)'
   AND p.oid = 'public.fn_signer_contrat_service(text,text,text,text,text)'::pg_catalog.regprocedure;

DO $verifier_contrat_v101$
DECLARE
  v_oid oid := 'public.fn_signer_contrat_service(text,text,text,text,text)'::pg_catalog.regprocedure;
BEGIN
  IF pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_signer_contrat_service : EXECUTE ne doit pas être accordé à anon';
  END IF;
  IF NOT pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_signer_contrat_service : EXECUTE manquant pour authenticated';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p, pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
    WHERE p.oid = v_oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'fn_signer_contrat_service : EXECUTE ne doit pas être accordé à PUBLIC';
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.security_definer_inventory i, pg_catalog.pg_proc p
    WHERE i.signature = 'fn_signer_contrat_service(text,text,text,text,text)'
      AND p.oid = v_oid AND i.definition_md5 IS DISTINCT FROM pg_catalog.md5(p.prosrc)
  ) THEN
    RAISE EXCEPTION 'fn_signer_contrat_service : inventaire SECURITY DEFINER non à jour';
  END IF;
END;
$verifier_contrat_v101$;
