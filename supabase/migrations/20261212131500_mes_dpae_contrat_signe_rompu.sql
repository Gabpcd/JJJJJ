-- « Mes DPAE » : un contrat signé des deux côtés puis annulé ou rompu reste listé, sans doublon par mission.
--
-- Constat (dump re-baseliné du 10/12/2026, supabase/schema/public.sql, l. 42363-42401 ; empreinte relue en production
-- le 12/12/2026 : d039081ef6328df33c983199b984f240) : public.fn_mes_dpae() ne liste que les contrats
-- « cm.statut IN ('SIGNE_COMPLET', 'SIGNE_PARTIEL') » (l. 42397). Jusqu'à 20261212131000, un contrat signé des deux
-- côtés restait SIGNE_COMPLET après une annulation ou une rupture (dec_proteger_signature_contrat recalculait le statut) :
-- il restait donc listé, avec son numéro de DPAE. Depuis 20261212131000, ANNULE, RUPTURE_ETAB et RUPTURE_SOIGNANT
-- tiennent : sans cette migration, le contrat disparaîtrait de « Mes DPAE » (src/pages/MesDPAE.tsx) dès le merge et le
-- soignant perdrait la vue du numéro de DPAE saisi par l'établissement.
--
-- Correction (statu quo d'affichage) : redéfinition depuis le corps LIVE (préflight par empreinte), un seul écart :
-- un contrat au statut ANNULE, RUPTURE_ETAB ou RUPTURE_SOIGNANT portant les deux signatures reste listé (statu quo
-- d'avant le lot, où il restait SIGNE_COMPLET), sauf s'il existe pour la même mission et le même soignant un contrat
-- plus récent (cree_le, puis id) que la fonction liste elle-même (SIGNE_COMPLET, SIGNE_PARTIEL, ou terminal portant les
-- deux signatures) ; il n'est alors listé que si une DPAE y a été déclarée (dpae_effectuee, le critère par lequel la
-- page sépare « Validées » de « À confirmer par l'étab »). Effet : par mission et par soignant, seul le contrat signé le
-- plus récent peut apparaître « à confirmer » (pas de doublon après une rupture puis une réattribution au même
-- soignant, ni après une double rupture) ; un contrat signé ne disparaît jamais tant qu'il est le seul.
-- Écart admis : tant que le contrat de la réattribution n'est pas signé (EN_ATTENTE_SIGNATURES, non listé), l'ancien
-- contrat rompu reste listé ; il disparaît (sans DPAE déclarée) à la signature du nouveau.
-- Un contrat annulé ou rompu avant la double signature reste exclu, comme avant (il n'était jamais SIGNE_COMPLET).
-- Le champ statut_contrat renvoie désormais le statut réel ; la page web ne l'affiche pas et n'en dérive aucune action
-- (badge, numéro et boutons dépendent de dpae_effectuee et dpae_numero) ; aucune app native ne lit cette RPC.
-- Messages, forme du retour, ordre, signature, propriétaire, STABLE, SECURITY DEFINER, search_path et droits inchangés
-- (CREATE OR REPLACE conserve les ACL ; aucun GRANT ni REVOKE). Inventaire SECURITY DEFINER : empreinte mise à jour,
-- catégorie RPC_UTILISATEUR_AUTH_INTERNE conservée. Aucune donnée modifiée.
-- Migration séparée de 20261212131000 : un seul objet, une seule empreinte LIVE à vérifier, et un préflight qui exige
-- la version de dec_proteger_signature_contrat dont ce statu quo dépend.
-- fn_rappel_dpae_quotidien (l. 52326, SIGNE_COMPLET seul) n'est pas modifiée : plus de relance de déclaration pour un
-- contrat rompu (décision de la fondatrice à confirmer, voir la PR).
--
-- Empreintes (md5 de prosrc) :
--   fn_mes_dpae()  LIVE d039081ef6328df33c983199b984f240 → 46073f37173b2d017e40a28f5ed1d154

DO $mes_dpae_rompu_preflight$
DECLARE
  p record;
BEGIN
  IF pg_catalog.to_regclass('private.security_definer_inventory') IS NULL THEN
    RAISE EXCEPTION 'MES_DPAE_ROMPU_PREFLIGHT : inventaire SECURITY DEFINER absent';
  END IF;
  SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.fn_mes_dpae()');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MES_DPAE_ROMPU_PREFLIGHT : fn_mes_dpae() absente';
  END IF;
  -- Corps LIVE d'avant, ou celui de cette migration (rejeu).
  IF pg_catalog.md5(p.prosrc) NOT IN ('d039081ef6328df33c983199b984f240', '46073f37173b2d017e40a28f5ed1d154') THEN
    RAISE EXCEPTION 'MES_DPAE_ROMPU_PREFLIGHT : fn_mes_dpae() différente de la définition LIVE relue (md5 %)',
      pg_catalog.md5(p.prosrc);
  END IF;
  IF NOT p.prosecdef OR p.provolatile <> 's'
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
     OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
     OR pg_catalog.pg_get_function_arguments(p.oid) <> ''
     OR pg_catalog.format_type(p.prorettype, NULL) <> 'jsonb' THEN
    RAISE EXCEPTION 'MES_DPAE_ROMPU_PREFLIGHT : fn_mes_dpae() : attributs inattendus';
  END IF;
  IF NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'MES_DPAE_ROMPU_PREFLIGHT : fn_mes_dpae() : droits inattendus';
  END IF;
  IF EXISTS (SELECT 1 FROM private.security_definer_inventory i
              WHERE i.signature = 'fn_mes_dpae()' AND i.categorie <> 'RPC_UTILISATEUR_AUTH_INTERNE') THEN
    RAISE EXCEPTION 'MES_DPAE_ROMPU_PREFLIGHT : fn_mes_dpae() : catégorie d''inventaire inattendue';
  END IF;
  -- Prérequis : les statuts terminaux existent (20261212121000) et tiennent sur un contrat signé (20261212131000).
  IF pg_catalog.to_regprocedure('public.dec_contrat_rupture_terminale()') IS NULL
     OR pg_catalog.md5((SELECT x.prosrc FROM pg_catalog.pg_proc x
                         WHERE x.oid = 'public.dec_proteger_signature_contrat()'::regprocedure))
        <> '0a9ca587f70235487c98088b19365708' THEN
    RAISE EXCEPTION 'MES_DPAE_ROMPU_PREFLIGHT : prérequis 20261212121000 ou 20261212131000 absent';
  END IF;
END;
$mes_dpae_rompu_preflight$;

CREATE OR REPLACE FUNCTION public.fn_mes_dpae()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $fn_mes_dpae_rompu$
DECLARE
  v_uid uuid := auth.uid();
  v_dpae jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error_code', 'NON_AUTHENTIFIE');
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'contrat_id', cm.id,
    'mission_id', cm.mission_id,
    'mission_intitule', m.intitule,
    'etablissement_id', m.etablissement_id,
    'etablissement_nom', e.nom,
    'debut_le', m.debut_le,
    'fin_le', m.fin_le,
    'type_contrat', cm.type_contrat,
    'dpae_effectuee', cm.dpae_effectuee,
    'dpae_numero', cm.dpae_numero,
    'dpae_effectuee_le', cm.dpae_effectuee_le,
    'rappel_dpae_affiche', cm.rappel_dpae_affiche,
    'rappel_dpae_affiche_le', cm.rappel_dpae_affiche_le,
    'statut_contrat', cm.statut
  ) ORDER BY m.debut_le DESC), '[]'::jsonb)
  INTO v_dpae
  FROM public.contrats_mission cm
  JOIN public.missions m ON m.id = cm.mission_id
  JOIN public.etablissements e ON e.id = m.etablissement_id
  WHERE cm.soignant_id = v_uid
    AND public.fn_type_contrat_salarie(cm.type_contrat)
    AND (cm.statut IN ('SIGNE_COMPLET', 'SIGNE_PARTIEL')
         -- Contrat signé des deux côtés puis annulé ou rompu : reste listé, comme avant que le statut terminal ne
         -- s'enregistre (20261212131000), sauf s'il existe pour la même mission et le même soignant un contrat plus
         -- récent que cette fonction liste elle-même : il n'est alors listé que si une DPAE y a été déclarée (pas
         -- deux lignes « à confirmer » pour la même mission).
         OR (cm.statut IN ('RUPTURE_SOIGNANT', 'RUPTURE_ETAB', 'ANNULE')
             AND cm.signature_soignant IS TRUE AND cm.signature_etablissement IS TRUE
             AND (cm.dpae_effectuee IS TRUE
                  OR NOT EXISTS (
                    SELECT 1 FROM public.contrats_mission cr
                     WHERE cr.mission_id = cm.mission_id AND cr.soignant_id = cm.soignant_id
                       AND (cr.cree_le, cr.id) > (cm.cree_le, cm.id)
                       AND public.fn_type_contrat_salarie(cr.type_contrat)
                       AND (cr.statut IN ('SIGNE_COMPLET', 'SIGNE_PARTIEL')
                            OR (cr.statut IN ('RUPTURE_SOIGNANT', 'RUPTURE_ETAB', 'ANNULE')
                                AND cr.signature_soignant IS TRUE AND cr.signature_etablissement IS TRUE))))));

  RETURN jsonb_build_object('success', true, 'dpae', v_dpae);
END;
$fn_mes_dpae_rompu$;

INSERT INTO private.security_definer_inventory (signature, categorie, definition_md5, justification, recense_le)
SELECT 'fn_mes_dpae()', 'RPC_UTILISATEUR_AUTH_INTERNE', pg_catalog.md5(p.prosrc),
       'RPC authenticated: identité interne observée (contrats du soignant connecté). Contrat signé des deux côtés puis annulé ou rompu toujours listé, sauf contrat plus récent de la même mission (alors seulement avec DPAE déclarée). Source : 20261212131500_mes_dpae_contrat_signe_rompu.sql',
       pg_catalog.now()
  FROM pg_catalog.pg_proc p
 WHERE p.oid = pg_catalog.to_regprocedure('public.fn_mes_dpae()')
ON CONFLICT (signature) DO UPDATE
SET definition_md5 = EXCLUDED.definition_md5,
    justification = EXCLUDED.justification,
    recense_le = EXCLUDED.recense_le;

DO $mes_dpae_rompu_postcondition$
DECLARE
  p record;
BEGIN
  SELECT * INTO p FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.fn_mes_dpae()');
  IF pg_catalog.md5(p.prosrc) IS DISTINCT FROM '46073f37173b2d017e40a28f5ed1d154' THEN
    RAISE EXCEPTION 'MES_DPAE_ROMPU_POSTCONDITION : corps inattendu';
  END IF;
  IF NOT p.prosecdef OR p.provolatile <> 's' OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public']::text[]
     OR pg_catalog.pg_get_userbyid(p.proowner) <> 'postgres'
     OR NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'MES_DPAE_ROMPU_POSTCONDITION : SECURITY DEFINER, volatilité, propriétaire, search_path ou droits inattendus';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.security_definer_inventory i
                  WHERE i.signature = 'fn_mes_dpae()' AND i.categorie = 'RPC_UTILISATEUR_AUTH_INTERNE'
                    AND i.definition_md5 = pg_catalog.md5(p.prosrc)) THEN
    RAISE EXCEPTION 'MES_DPAE_ROMPU_POSTCONDITION : inventaire SECURITY DEFINER non à jour';
  END IF;
END;
$mes_dpae_rompu_postcondition$;
