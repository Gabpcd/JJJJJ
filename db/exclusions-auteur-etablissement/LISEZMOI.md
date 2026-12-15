# Exclusions posées côté établissement : l'auteur est l'établissement

Migration `supabase/migrations/20261215150000_exclusions_auteur_etablissement.sql`.

- `avant/` : les deux définitions d'avant (`fn_exclure_utilisateur` telle que posée par 20261215130000,
  `fn_retirer_exclusion` telle que relue en production le 15/12/2026) et les politiques de la table
  (`politiques_exclusions.sql`), pour un retour arrière. Chaque fichier s'exécute tel quel ; les lignes
  correspondantes de `private.security_definer_inventory` sont ensuite à réaligner sur `md5(prosrc)`.
- La normalisation des lignes existantes (auteur membre → établissement) n'est pas défaite par le retour arrière :
  une ligne normalisée reste une exclusion de l'établissement, retirable par le compte propriétaire.
- Preuves : `tests/node/exclusions-auteur-etablissement.node.mjs` (statique) et
  `tests/postgres/exclusions-auteur-etablissement.pg17.mjs` (exécution, PostgreSQL 17 de la CI ou PGlite local).
