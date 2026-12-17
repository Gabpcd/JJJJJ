-- Écritures réservées aux fonctions serveur (catégorie B9 : droits de table et RLS).
--
-- Règle : une ligne qui porte une décision (pointage et sa validation, candidature et son
-- traitement, notation, parrainage, réclamation, pause, scan de pointage) n'est créée que par
-- les fonctions serveur qui en portent les contrôles, ou par l'administration.
--
-- 1. Droit INSERT retiré à authenticated sur sept tables : presences, pauses_presence,
--    scans_pointage, notations_missions, parrainages_etablissements, reclamations,
--    reclamations_scoring. Aucun client (web, iOS, Android, versions publiées comprises) n'y
--    insère directement : le pointage, les pauses, les notations, les parrainages et les
--    réclamations passent par des RPC SECURITY DEFINER dont le propriétaire écrit sans dépendre
--    de ce droit (vérifié au préflight). Lecture, mise à jour et suppression : inchangées.
--    Les politiques d'insertion restent en place, sans effet faute de droit (aucune suppression
--    d'objet dans ce lot).
-- 2. candidatures, politique pol_cand_insert : la création directe est réservée à l'invitation
--    par un établissement (écrans « Proposer » et « Favoris », habilitation candidatures) et à
--    l'administration. Une invitation directe est créée au statut PROPOSEE, sans date
--    d'acceptation, de traitement, ni motif de refus ou contrat choisi : la réponse du soignant
--    passe par la RPC. La candidature d'un soignant passe par fn_postuler_mission,
--    fn_enregistrer_swipe ou fn_accepter_mission_urgence, qui portent leurs contrôles. Le droit
--    INSERT de la table reste (invitation directe).
--
-- État relu en production le 17/12/2026 (lecture du catalogue) : droits, politiques et
-- déclencheurs de ces huit tables ; toutes les fonctions qui y insèrent sont SECURITY DEFINER,
-- propriétaire postgres (BYPASSRLS). Retour arrière : db/ecritures-directes-serveur/avant/.
-- Preuves : tests/node/ecritures-directes-serveur.node.mjs,
-- tests/postgres/ecritures-directes-serveur.pg17.mjs.

-- ── 1. Préflight ─────────────────────────────────────────────────────────────
DO $ecritures_preflight$
DECLARE
  r record;
  v_droits text;
  v_expr text;
  v_search_path text := pg_catalog.current_setting('search_path');
BEGIN
  IF pg_catalog.to_regprocedure('public.est_admin()') IS NULL
     OR pg_catalog.to_regprocedure('public.mon_etablissement_id()') IS NULL
     OR pg_catalog.to_regprocedure('public.fn_a_permission_etablissement(text,uuid)') IS NULL
     OR pg_catalog.to_regprocedure('private.fn_comptes_meme_cohorte_test(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'ECRITURES_PREFLIGHT : fonction de rôle absente';
  END IF;

  -- Droits de authenticated : ceux relus en production (avant) ou ceux de cette migration (rejeu).
  FOR r IN SELECT * FROM (VALUES
    ('presences',                  'SELECT+INSERT+UPDATE+DELETE', 'SELECT+UPDATE+DELETE'),
    ('pauses_presence',            'SELECT+INSERT+UPDATE+DELETE', 'SELECT+UPDATE+DELETE'),
    ('scans_pointage',             'SELECT+INSERT+UPDATE',        'SELECT+UPDATE'),
    ('notations_missions',         'SELECT+INSERT+UPDATE',        'SELECT+UPDATE'),
    ('parrainages_etablissements', 'SELECT+INSERT',               'SELECT'),
    ('reclamations',               'SELECT+INSERT',               'SELECT'),
    ('reclamations_scoring',       'SELECT+INSERT+UPDATE',        'SELECT+UPDATE'),
    ('candidatures',               'SELECT+INSERT+UPDATE',        'SELECT+INSERT+UPDATE')
  ) AS v(nom, avant, apres) LOOP
    IF pg_catalog.to_regclass('public.' || r.nom) IS NULL THEN
      RAISE EXCEPTION 'ECRITURES_PREFLIGHT : table % absente', r.nom;
    END IF;
    IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = ('public.' || r.nom)::regclass) THEN
      RAISE EXCEPTION 'ECRITURES_PREFLIGHT : RLS inactive sur %', r.nom;
    END IF;
    SELECT string_agg(d, '+' ORDER BY o) INTO v_droits
      FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS t(d, o)
     WHERE pg_catalog.has_table_privilege('authenticated', 'public.' || r.nom, d);
    IF v_droits IS DISTINCT FROM r.avant AND v_droits IS DISTINCT FROM r.apres THEN
      RAISE EXCEPTION 'ECRITURES_PREFLIGHT : droits inattendus de authenticated sur % (%)', r.nom, v_droits;
    END IF;
    IF pg_catalog.has_table_privilege('anon', 'public.' || r.nom, 'INSERT') THEN
      RAISE EXCEPTION 'ECRITURES_PREFLIGHT : anon peut insérer dans %', r.nom;
    END IF;
  END LOOP;

  -- Toute fonction qui insère dans ces tables doit écrire sans dépendre du droit retiré ni de la RLS.
  FOR r IN
    SELECT n.nspname || '.' || p.proname AS nom, p.prosecdef, a.rolbypassrls, a.rolsuper
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_catalog.pg_roles a ON a.oid = p.proowner
     WHERE n.nspname IN ('public', 'private')
       AND p.prosrc ~* 'insert\s+into\s+(public\.)?"?(presences|pauses_presence|scans_pointage|notations_missions|parrainages_etablissements|reclamations|reclamations_scoring|candidatures)"?\M'
  LOOP
    IF NOT r.prosecdef OR NOT (r.rolbypassrls OR r.rolsuper) THEN
      RAISE EXCEPTION 'ECRITURES_PREFLIGHT : % insère dans une table de ce lot sans SECURITY DEFINER d''un propriétaire BYPASSRLS', r.nom;
    END IF;
  END LOOP;

  -- Politique d'insertion des candidatures : celle relue en production, ou celle de cette migration.
  -- Empreinte du texte rendu par pg_get_expr, qui dépend du search_path : celui des clients (public).
  PERFORM pg_catalog.set_config('search_path', 'public, extensions', true);
  SELECT pg_catalog.md5(pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid)) INTO v_expr
    FROM pg_catalog.pg_policy pol
   WHERE pol.polrelid = 'public.candidatures'::regclass AND pol.polname = 'pol_cand_insert'
     AND pol.polcmd = 'a' AND pol.polpermissive
     AND pol.polroles = ARRAY['authenticated'::regrole::oid];
  PERFORM pg_catalog.set_config('search_path', v_search_path, true);
  IF v_expr IS NULL THEN
    RAISE EXCEPTION 'ECRITURES_PREFLIGHT : politique pol_cand_insert absente ou attributs inattendus';
  END IF;
  IF v_expr NOT IN ('81186cc3ab20bfd43a9d295309c3ba93', 'b2942de9a26801e1baaf239f0c6f7aaa') THEN
    RAISE EXCEPTION 'ECRITURES_PREFLIGHT : politique pol_cand_insert différente de la définition LIVE relue (md5 %)', v_expr;
  END IF;
END
$ecritures_preflight$;

-- ── 2. Droit INSERT direct retiré ────────────────────────────────────────────
REVOKE INSERT ON TABLE public.presences, public.pauses_presence, public.scans_pointage,
  public.notations_missions, public.parrainages_etablissements, public.reclamations,
  public.reclamations_scoring FROM authenticated;

-- ── 3. Candidatures : invitation par l'établissement et administration seulement ──
ALTER POLICY "pol_cand_insert" ON "public"."candidatures" WITH CHECK (
  (( SELECT "public"."est_admin"() AS "est_admin")
   OR (("statut" = 'PROPOSEE'::"text")
       AND ("acceptee_a" IS NULL) AND ("traite_le" IS NULL)
       AND ("motif_refus" IS NULL) AND ("type_contrat_choisi" IS NULL)
       AND (EXISTS ( SELECT 1
          FROM "public"."missions" "m"
         WHERE (("m"."id" = "candidatures"."mission_id")
           AND ("m"."etablissement_id" = ( SELECT "public"."mon_etablissement_id"() AS "mon_etablissement_id"))
           AND "private"."fn_comptes_meme_cohorte_test"("candidatures"."soignant_id", "m"."etablissement_id")
           AND ( SELECT "public"."fn_a_permission_etablissement"('candidatures'::"text", "m"."etablissement_id") AS "fn_a_permission_etablissement"))))))
);

-- ── 4. Post-condition ────────────────────────────────────────────────────────
DO $ecritures_postcondition$
DECLARE
  r record;
  v_droits text;
  v_expr text;
  v_search_path text := pg_catalog.current_setting('search_path');
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('presences',                  'SELECT+UPDATE+DELETE'),
    ('pauses_presence',            'SELECT+UPDATE+DELETE'),
    ('scans_pointage',             'SELECT+UPDATE'),
    ('notations_missions',         'SELECT+UPDATE'),
    ('parrainages_etablissements', 'SELECT'),
    ('reclamations',               'SELECT'),
    ('reclamations_scoring',       'SELECT+UPDATE'),
    ('candidatures',               'SELECT+INSERT+UPDATE')
  ) AS v(nom, apres) LOOP
    SELECT string_agg(d, '+' ORDER BY o) INTO v_droits
      FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) WITH ORDINALITY AS t(d, o)
     WHERE pg_catalog.has_table_privilege('authenticated', 'public.' || r.nom, d);
    IF v_droits IS DISTINCT FROM r.apres THEN
      RAISE EXCEPTION 'ECRITURES_POSTCONDITION : droits de authenticated sur % = % (attendu %)', r.nom, v_droits, r.apres;
    END IF;
    IF NOT pg_catalog.has_table_privilege('service_role', 'public.' || r.nom, 'INSERT') THEN
      RAISE EXCEPTION 'ECRITURES_POSTCONDITION : service_role ne peut plus insérer dans %', r.nom;
    END IF;
  END LOOP;
  PERFORM pg_catalog.set_config('search_path', 'public, extensions', true);
  SELECT pg_catalog.md5(pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid)) INTO v_expr
    FROM pg_catalog.pg_policy pol
   WHERE pol.polrelid = 'public.candidatures'::regclass AND pol.polname = 'pol_cand_insert'
     AND pol.polcmd = 'a' AND pol.polpermissive
     AND pol.polroles = ARRAY['authenticated'::regrole::oid];
  PERFORM pg_catalog.set_config('search_path', v_search_path, true);
  IF v_expr IS DISTINCT FROM 'b2942de9a26801e1baaf239f0c6f7aaa' THEN
    RAISE EXCEPTION 'ECRITURES_POSTCONDITION : politique pol_cand_insert inattendue (md5 %)', v_expr;
  END IF;
END
$ecritures_postcondition$;
