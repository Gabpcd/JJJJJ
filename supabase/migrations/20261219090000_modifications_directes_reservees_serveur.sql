-- Modifications réservées aux fonctions serveur (catégorie B9 : droits de table et déclencheur).
--
-- Règle : une décision portée par une ligne (notation et sa publication, déclaration et confirmation d'un
-- paiement, validation d'un scan de pointage, entrée du journal d'audit, date d'une candidature) n'est posée
-- que par les fonctions serveur qui en portent les contrôles, ou par l'administration.
--
-- 1. Droit UPDATE retiré à authenticated sur notations_missions, paiements_soignant et scans_pointage ;
--    droit INSERT retiré à authenticated sur journaux_audit. Aucun client (web, iOS, Android, versions
--    publiées comprises) n'y écrit directement : notation, paiement, scan et audit passent par des RPC
--    SECURITY DEFINER dont le propriétaire écrit sans dépendre de ces droits (vérifié au préflight).
--    Lecture inchangée ; les politiques d'écriture restent en place, sans effet faute de droit (aucune
--    suppression d'objet dans ce lot). service_role inchangé.
-- 2. candidatures : la date de création (cree_le) est celle du serveur. Une création directe par un compte
--    connecté (invitation d'un établissement) garde la valeur par défaut ; une autre valeur, ou sa
--    modification ensuite, est refusée. Les fonctions serveur (SECURITY DEFINER), service_role et
--    l'administration ne sont pas concernés. Le déclencheur est SECURITY INVOKER : il lit le rôle courant de
--    l'instruction (authenticated pour une requête PostgREST, le propriétaire dans une fonction serveur).
--
-- Indépendant de la migration 20261217230000 (droit INSERT et politique pol_cand_insert) : le préflight
-- accepte l'état d'avant ou d'après elle. État relu en production le 17/12/2026 (lecture du catalogue).
-- Retour arrière : db/modifications-directes-serveur/avant/. Preuves :
-- tests/node/modifications-directes-serveur.node.mjs, tests/postgres/modifications-directes-serveur.pg17.mjs.

-- ── 1. Préflight ─────────────────────────────────────────────────────────────
DO $modifications_preflight$
DECLARE
  r record;
  v_droits text;
BEGIN
  IF pg_catalog.to_regprocedure('public.est_admin()') IS NULL THEN
    RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : fonction de rôle absente';
  END IF;

  -- Droits de authenticated : avant ou après 20261217230000, avant ou après cette migration (rejeu).
  FOR r IN SELECT * FROM (VALUES
    ('notations_missions', ARRAY['SELECT+INSERT+UPDATE', 'SELECT+UPDATE', 'SELECT+INSERT', 'SELECT']),
    ('scans_pointage',     ARRAY['SELECT+INSERT+UPDATE', 'SELECT+UPDATE', 'SELECT+INSERT', 'SELECT']),
    ('paiements_soignant', ARRAY['SELECT+INSERT+UPDATE', 'SELECT+INSERT']),
    ('journaux_audit',     ARRAY['SELECT+INSERT', 'SELECT']),
    ('candidatures',       ARRAY['SELECT+INSERT+UPDATE'])
  ) AS v(nom, admis) LOOP
    IF pg_catalog.to_regclass('public.' || r.nom) IS NULL THEN
      RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : table % absente', r.nom;
    END IF;
    IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = ('public.' || r.nom)::regclass) THEN
      RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : RLS inactive sur %', r.nom;
    END IF;
    SELECT string_agg(d, '+' ORDER BY o) INTO v_droits
      FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS t(d, o)
     WHERE pg_catalog.has_table_privilege('authenticated', 'public.' || r.nom, d);
    IF v_droits IS NULL OR NOT (v_droits = ANY (r.admis)) THEN
      RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : droits inattendus de authenticated sur % (%)', r.nom, v_droits;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
                WHERE a.attrelid = ('public.' || r.nom)::regclass AND a.attnum > 0 AND a.attacl IS NOT NULL) THEN
      RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : droits par colonne sur %', r.nom;
    END IF;
    IF pg_catalog.has_any_column_privilege('anon', 'public.' || r.nom, 'INSERT')
       OR pg_catalog.has_any_column_privilege('anon', 'public.' || r.nom, 'UPDATE')
       OR pg_catalog.has_table_privilege('anon', 'public.' || r.nom, 'DELETE') THEN
      RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : anon peut écrire dans %', r.nom;
    END IF;
  END LOOP;

  -- Toute fonction qui écrit ces lignes (ou appelle fn_ecrire_audit) doit écrire sans dépendre des droits retirés :
  -- SECURITY DEFINER d'un propriétaire BYPASSRLS. Trois exceptions relues en production, SECURITY INVOKER :
  -- fn_ecrire_audit (appelée seulement par des fonctions SECURITY DEFINER), et deux fonctions internes de paiement
  -- appelées seulement par leur RPC SECURITY DEFINER, non exécutables par un compte.
  FOR r IN
    SELECT n.nspname || '.' || p.proname AS nom, p.oid, p.prosecdef, a.rolbypassrls, a.rolsuper
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_catalog.pg_roles a ON a.oid = p.proowner
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
       AND (p.prosrc ~* 'update\s+(only\s+)?(public\.)?"?(notations_missions|paiements_soignant|scans_pointage)"?\M'
         OR p.prosrc ~* 'insert\s+into\s+(public\.)?"?(notations_missions|paiements_soignant|scans_pointage|journaux_audit)"?\M'
         OR p.prosrc ~* '\mfn_ecrire_audit\s*\(')
  LOOP
    IF r.nom IN ('public.fn_ecrire_audit', 'public.fn_declarer_paiement_soignant_internal_20260801',
                 'public.fn_modifier_reference_paiement_internal_20260801') THEN
      IF r.nom <> 'public.fn_ecrire_audit'
         AND (pg_catalog.has_function_privilege('authenticated', r.oid, 'EXECUTE')
              OR pg_catalog.has_function_privilege('anon', r.oid, 'EXECUTE')) THEN
        RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : % exécutable par un compte', r.nom;
      END IF;
      CONTINUE;
    END IF;
    IF NOT r.prosecdef OR NOT (r.rolbypassrls OR r.rolsuper) THEN
      RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : % écrit une table de ce lot sans SECURITY DEFINER d''un propriétaire BYPASSRLS', r.nom;
    END IF;
  END LOOP;

  -- Un verrou de ligne (FOR UPDATE / FOR SHARE) demande le droit UPDATE : aucune fonction SECURITY INVOKER
  -- exécutable par un compte ne doit en poser sur les trois tables.
  FOR r IN
    SELECT n.nspname || '.' || p.proname AS nom
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_'
       AND NOT p.prosecdef
       AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND p.prosrc ~* '\m(notations_missions|paiements_soignant|scans_pointage)\M'
       AND p.prosrc ~* 'for\s+(no\s+key\s+)?(update|share)'
  LOOP
    RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : % verrouille une ligne de ce lot sans SECURITY DEFINER', r.nom;
  END LOOP;

  -- Déclencheur de date des candidatures : absent (avant) ou celui de cette migration (rejeu).
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
              WHERE t.tgrelid = 'public.candidatures'::regclass AND t.tgname = 'trg_00_candidature_date_serveur'
                AND t.tgfoid IS DISTINCT FROM pg_catalog.to_regprocedure('private.fn_trg_candidature_date_serveur()')) THEN
    RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : déclencheur trg_00_candidature_date_serveur inattendu';
  END IF;
  IF pg_catalog.to_regprocedure('private.fn_trg_candidature_date_serveur()') IS NOT NULL
     AND (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc p
           WHERE p.oid = pg_catalog.to_regprocedure('private.fn_trg_candidature_date_serveur()'))
         IS DISTINCT FROM '667036e17fce4d4abd337319d43423ad' THEN
    RAISE EXCEPTION 'MODIFICATIONS_PREFLIGHT : private.fn_trg_candidature_date_serveur() différente de celle de cette migration';
  END IF;
END
$modifications_preflight$;

-- ── 2. Droits retirés ────────────────────────────────────────────────────────
REVOKE UPDATE ON TABLE public.notations_missions, public.paiements_soignant, public.scans_pointage FROM authenticated;
REVOKE INSERT ON TABLE public.journaux_audit FROM authenticated;

-- ── 3. Date de création des candidatures posée par le serveur ────────────────
CREATE OR REPLACE FUNCTION private.fn_trg_candidature_date_serveur()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $body$
BEGIN
  -- Fonctions serveur (SECURITY DEFINER), service_role, crons : le rôle courant n'est pas authenticated.
  IF current_user <> 'authenticated' OR COALESCE(public.est_admin(), false) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.cree_le IS DISTINCT FROM now() THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'CANDIDATURE_DATE_SERVEUR',
        DETAIL = 'La date de création d''une candidature est posée par le serveur.';
    END IF;
  ELSIF NEW.cree_le IS DISTINCT FROM OLD.cree_le THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'CANDIDATURE_DATE_SERVEUR',
      DETAIL = 'La date de création d''une candidature est posée par le serveur.';
  END IF;
  RETURN NEW;
END;
$body$;

REVOKE ALL ON FUNCTION private.fn_trg_candidature_date_serveur() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_00_candidature_date_serveur
  BEFORE INSERT OR UPDATE OF cree_le ON public.candidatures
  FOR EACH ROW EXECUTE FUNCTION private.fn_trg_candidature_date_serveur();

-- ── 4. Post-condition ────────────────────────────────────────────────────────
DO $modifications_postcondition$
DECLARE
  r record;
  v_droits text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('notations_missions', ARRAY['SELECT+INSERT', 'SELECT']),
    ('scans_pointage',     ARRAY['SELECT+INSERT', 'SELECT']),
    ('paiements_soignant', ARRAY['SELECT+INSERT']),
    ('journaux_audit',     ARRAY['SELECT']),
    ('candidatures',       ARRAY['SELECT+INSERT+UPDATE'])
  ) AS v(nom, admis) LOOP
    SELECT string_agg(d, '+' ORDER BY o) INTO v_droits
      FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS t(d, o)
     WHERE pg_catalog.has_table_privilege('authenticated', 'public.' || r.nom, d);
    IF v_droits IS NULL OR NOT (v_droits = ANY (r.admis)) THEN
      RAISE EXCEPTION 'MODIFICATIONS_POSTCONDITION : droits de authenticated sur % = %', r.nom, v_droits;
    END IF;
  END LOOP;
  -- Aucun droit par colonne ne rend ce que la table retire.
  IF pg_catalog.has_any_column_privilege('authenticated', 'public.notations_missions', 'UPDATE')
     OR pg_catalog.has_any_column_privilege('authenticated', 'public.paiements_soignant', 'UPDATE')
     OR pg_catalog.has_any_column_privilege('authenticated', 'public.scans_pointage', 'UPDATE')
     OR pg_catalog.has_any_column_privilege('authenticated', 'public.journaux_audit', 'INSERT') THEN
    RAISE EXCEPTION 'MODIFICATIONS_POSTCONDITION : droit d''écriture par colonne restant';
  END IF;
  -- Tables de 20261217230000 : une table sans INSERT n'en garde aucun par colonne.
  FOR r IN SELECT unnest(ARRAY['presences', 'pauses_presence', 'scans_pointage', 'notations_missions',
                               'parrainages_etablissements', 'reclamations', 'reclamations_scoring']) AS nom LOOP
    IF NOT pg_catalog.has_table_privilege('authenticated', 'public.' || r.nom, 'INSERT')
       AND pg_catalog.has_any_column_privilege('authenticated', 'public.' || r.nom, 'INSERT') THEN
      RAISE EXCEPTION 'MODIFICATIONS_POSTCONDITION : droit INSERT par colonne restant sur %', r.nom;
    END IF;
  END LOOP;
  FOR r IN SELECT unnest(ARRAY['notations_missions', 'paiements_soignant', 'scans_pointage']) AS nom LOOP
    IF NOT pg_catalog.has_table_privilege('service_role', 'public.' || r.nom, 'UPDATE') THEN
      RAISE EXCEPTION 'MODIFICATIONS_POSTCONDITION : service_role ne peut plus modifier %', r.nom;
    END IF;
  END LOOP;
  IF NOT pg_catalog.has_table_privilege('service_role', 'public.journaux_audit', 'INSERT') THEN
    RAISE EXCEPTION 'MODIFICATIONS_POSTCONDITION : service_role ne peut plus écrire le journal d''audit';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
                  WHERE t.tgrelid = 'public.candidatures'::regclass AND t.tgname = 'trg_00_candidature_date_serveur'
                    AND t.tgenabled = 'O' AND NOT p.prosecdef
                    AND p.oid = pg_catalog.to_regprocedure('private.fn_trg_candidature_date_serveur()')
                    AND pg_catalog.md5(p.prosrc) = '667036e17fce4d4abd337319d43423ad')
     OR pg_catalog.has_function_privilege('authenticated', 'private.fn_trg_candidature_date_serveur()', 'EXECUTE') THEN
    RAISE EXCEPTION 'MODIFICATIONS_POSTCONDITION : déclencheur de date des candidatures absent ou inattendu';
  END IF;
END
$modifications_postcondition$;
