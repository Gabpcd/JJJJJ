-- Définition LIVE de production relue le 17/12/2026 (md5(prosrc) = 264710000d64df17a90ac5ac280ab6e5),
-- avant 20261221090000. S'exécute telle quelle ; signature, attributs et droits inchangés.
CREATE OR REPLACE FUNCTION public.fn_enregistrer_parcours_inscription(p_donnees jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE v_parcours public.parcours_inscription;
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_compte_auth_actif() THEN
    RAISE EXCEPTION 'Session invalide.' USING ERRCODE = '42501';
  END IF;
  IF p_donnees IS NULL OR jsonb_typeof(p_donnees) <> 'object' OR octet_length(p_donnees::text) > 32768 THEN
    RAISE EXCEPTION 'Brouillon invalide.' USING ERRCODE = '22023';
  END IF;
  -- Aucun mot de passe, jeton, pièce ni état de vérification dans le brouillon.
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_donnees) k WHERE k NOT IN (
    'profession','prenom','nom','telephone','dateNaissance','typesContrat','rpps','rayon',
    'estSalarieEtablissement','estEtudiant','scolariteFormation','scolariteAnnee',
    'siret','finess','type','rue','ville','codePostal','departement','emailContact',
    'telephoneContact','numeroLicence','missionProfession','missionVille','missionDate',
    'missionDebut','missionFin','missionChoisie','brouillonMission','missionFormulaire'
  )) THEN RAISE EXCEPTION 'Champ non autorisé dans le brouillon.' USING ERRCODE = '22023'; END IF;
  IF p_donnees ? 'missionFormulaire' AND (
    jsonb_typeof(p_donnees->'missionFormulaire') <> 'object'
    OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_donnees->'missionFormulaire') k
      WHERE k NOT IN ('intitule','description','profession','specialite','service',
        'tauxHoraire','estUrgente','niveauUrgence','modeAttribution','contratPreference','creneaux','accepteInternes'))
  ) THEN RAISE EXCEPTION 'Brouillon de mission invalide.' USING ERRCODE='22023'; END IF;
  IF (p_donnees->'missionFormulaire') ? 'accepteInternes' AND (
    jsonb_typeof(p_donnees#>'{missionFormulaire,accepteInternes}') IS DISTINCT FROM 'boolean'
    OR (p_donnees#>'{missionFormulaire,accepteInternes}' = 'true'::jsonb
      AND p_donnees#>>'{missionFormulaire,profession}' IS DISTINCT FROM 'MEDECIN')
  ) THEN RAISE EXCEPTION 'Choix des internes invalide dans le brouillon.' USING ERRCODE='22023'; END IF;
  UPDATE public.parcours_inscription SET donnees = donnees || p_donnees, modifie_le = now()
    WHERE user_id = auth.uid() RETURNING * INTO v_parcours;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inscription introuvable.' USING ERRCODE = 'P0002'; END IF;
  RETURN to_jsonb(v_parcours);
END;
$function$;
