# Activation de l'établissement annoncée

Migration `supabase/migrations/20261221090000_activation_etablissement_annoncee.sql`.

- `avant/fn_enregistrer_parcours_inscription.sql` : définition LIVE relue en production le 17/12/2026
  (`md5(prosrc)` = `264710000d64df17a90ac5ac280ab6e5`), s'exécute telle quelle.
- `retour-arriere.sql` : retrait des deux déclencheurs, de leurs fonctions et de leurs lignes d'inventaire ;
  étapes pour remettre l'ancienne fonction du brouillon (après retour du front).
- Preuves : `tests/node/activation-etablissement-annoncee.node.mjs` (statique) et
  `tests/postgres/activation-etablissement-annoncee.pg17.mjs` (exécution, PostgreSQL 17 de la CI ou PGlite local).
