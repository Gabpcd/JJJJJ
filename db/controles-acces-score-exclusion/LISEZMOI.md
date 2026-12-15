# Contrôles d'accès du détail du score et du type d'exclusion

Migration `supabase/migrations/20261215130000_controles_acces_detail_score_et_exclusion.sql`.

- `avant/` : les deux définitions telles que relues en production le 15/12/2026 (`pg_get_functiondef`) et le
  droit de table retiré (`droits_exclusions.sql`), pour un retour arrière. Chaque fichier s'exécute tel quel ; les
  lignes correspondantes de `private.security_definer_inventory` sont ensuite à réaligner sur `md5(prosrc)`.
- Preuves : `tests/node/controles-acces-score-exclusion.node.mjs` (statique) et
  `tests/postgres/controles-acces-score-exclusion.pg17.mjs` (exécution, PostgreSQL 17 de la CI ou PGlite local).
