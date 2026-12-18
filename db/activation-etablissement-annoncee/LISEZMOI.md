# Activation de l'établissement annoncée

Migration `supabase/migrations/20261221090000_activation_etablissement_annoncee.sql`.

- Aucune fonction existante n'est redéfinie : pas de définition d'avant à garder.
- `retour-arriere.sql` : retrait des deux déclencheurs, de leurs fonctions, du prédicat
  `private.fn_etablissement_peut_publier` et des lignes d'inventaire.
- Preuves : `tests/node/activation-etablissement-annoncee.node.mjs` (statique) et
  `tests/postgres/activation-etablissement-annoncee.pg17.mjs` (exécution, PostgreSQL 17 de la CI ou PGlite local).
