# E-mail de la suspension automatique (absences sans prévenir)

Migration `supabase/migrations/20261217100000_email_suspension_absences_sans_prevenir.sql`.

- `avant/fn_trg_compteur_absences_sans_prevenir.sql` : la définition LIVE d'avant (relevé de production du
  15/12/2026, corps de la migration `20261214090000`), pour un retour arrière. Le fichier s'exécute tel quel ; la
  ligne de `private.security_definer_inventory` de cette fonction, si elle existe, est ensuite à réaligner sur
  `md5(prosrc)`.
- La ligne d'inventaire de `dec_email_invitation_equipe_etab()` réalignée par la migration n'a pas de retour arrière
  utile : l'empreinte d'avant, posée le 04/08/2026, était celle de `pg_get_functiondef` d'un corps remplacé depuis
  (dernier en date : `20261214090000`), et sa valeur n'est pas versionnée.
- Preuves : `tests/node/email-suspension-absences.node.mjs` (statique) et
  `tests/postgres/email-suspension-absences.pg17.mjs` (exécution, PostgreSQL 17 de la CI ou PGlite local).
