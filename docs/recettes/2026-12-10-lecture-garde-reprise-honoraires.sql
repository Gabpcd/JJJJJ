-- Lecture exacte de la garde de reprise de la recette honoraires STAGE, 10 décembre 2026.
-- Lecture seule, staging mejpriaetwgtcstbgfid uniquement. Explications et suite à donner :
-- docs/recette-honoraires-staging-test.md, section « Écart connu : garde de reprise non versionnée ».
--
-- Pourquoi cette requête : la fonction private.fn_honoraires_test_reprise_unique, le trigger
-- honoraires_test_reprise_unique et les index honoraires_test_mission_reserved et
-- honoraires_test_mission_single_successor existent sur le staging (relevés le 9 décembre par
-- docs/recettes/2026-12-09-recalage-catalogue-connect.sql) mais leur définition n'est écrite
-- nulle part : ni dans le dépôt, ni dans son historique, ni dans une PR, ni dans un journal de CI.
-- Elle ne doit pas être reconstituée de mémoire. Cette requête la lit telle qu'elle est.
--
-- Rend un seul objet JSON : la confirmation du projet (un booléen, jamais une valeur du Vault) ;
-- la définition, le propriétaire, les droits et l'empreinte md5 de chaque fonction
-- de la recette ; tous les triggers, index et contraintes de private.honoraires_test_capacities ;
-- ses colonnes ; son propriétaire, sa RLS et ses droits ; son nombre de lignes (aucune ligne lue).
-- Les objets déjà versionnés dans scripts/ci/honoraires-staging-test.sql sont lus aussi, pour
-- comparer le staging au script d'un seul coup d'œil.
--
-- Avant de versionner le résultat : relire chaque corps (le dépôt est public), puis suivre la
-- procédure de la section citée. Ne rien écrire sur le staging depuis cette lecture.
BEGIN READ ONLY;
SELECT jsonb_pretty(jsonb_build_object(
  'lecture_seule', current_setting('transaction_read_only') = 'on',
  'projet_staging', (SELECT count(*) = 1 AND bool_and(decrypted_secret = 'https://mejpriaetwgtcstbgfid.supabase.co')
                     FROM vault.decrypted_secrets WHERE name = 'supabase_url'),
  'fonctions', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'signature', p.oid::regprocedure::text,
      'proprietaire', pg_get_userbyid(p.proowner),
      'acl', coalesce(p.proacl::text, ''),
      'security_definer', p.prosecdef,
      'reglages', coalesce(to_jsonb(p.proconfig), '[]'::jsonb),
      'definition_md5', md5(pg_get_functiondef(p.oid)),
      'definition', pg_get_functiondef(p.oid)
    ) ORDER BY p.oid::regprocedure::text), '[]'::jsonb)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (n.nspname, p.proname) IN (
      ('private', 'fn_honoraires_test_reprise_unique'),
      ('private', 'fn_honoraires_test_immutable'),
      ('public', 'fn_demande_honoraires_recette'))
  ),
  'triggers', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'nom', t.tgname,
      'etat', t.tgenabled::text,
      'definition', pg_get_triggerdef(t.oid)
    ) ORDER BY t.tgname), '[]'::jsonb)
    FROM pg_trigger t
    WHERE t.tgrelid = 'private.honoraires_test_capacities'::regclass AND NOT t.tgisinternal
  ),
  'index', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'nom', c.relname,
      'unique', i.indisunique,
      'definition', pg_get_indexdef(i.indexrelid)
    ) ORDER BY c.relname), '[]'::jsonb)
    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = 'private.honoraires_test_capacities'::regclass
  ),
  'contraintes', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'nom', k.conname,
      'type', k.contype::text,
      'definition', pg_get_constraintdef(k.oid)
    ) ORDER BY k.conname), '[]'::jsonb)
    FROM pg_constraint k
    WHERE k.conrelid = 'private.honoraires_test_capacities'::regclass
  ),
  'colonnes', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'nom', a.attname,
      'type', format_type(a.atttypid, a.atttypmod),
      'not_null', a.attnotnull,
      'defaut', pg_get_expr(d.adbin, d.adrelid)
    ) ORDER BY a.attnum), '[]'::jsonb)
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = 'private.honoraires_test_capacities'::regclass AND a.attnum > 0 AND NOT a.attisdropped
  ),
  'table', (
    SELECT jsonb_build_object(
      'proprietaire', pg_get_userbyid(c.relowner),
      'rls', c.relrowsecurity,
      'rls_forcee', c.relforcerowsecurity,
      'acl', coalesce(c.relacl::text, ''),
      'policies', (SELECT count(*) FROM pg_policy WHERE polrelid = c.oid))
    FROM pg_class c WHERE c.oid = 'private.honoraires_test_capacities'::regclass
  ),
  'lignes', (SELECT count(*) FROM private.honoraires_test_capacities)
)) AS garde_reprise_honoraires;
ROLLBACK;
