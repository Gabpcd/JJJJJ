# Prospection : premier contact « EHPAD » réservé aux EHPAD (migration 20261224090000)

Migration `supabase/migrations/20261224090000_prospection_ciblage_ehpad.sql`. Seule fonction redéfinie :
`private.fn_growth_agent_prospection()` (SECURITY INVOKER, aucune ligne de `private.security_definer_inventory`).

## Règles posées

- Le texte de premier contact « EHPAD » ne part qu'à une structure dont `prospects_etablissements.categorie_lib` est,
  aux accents, à la casse et aux espaces près, « Etablissement d'hébergement pour personnes âgées dépendantes »
  (catégorie FINESS 500, libellé contrôlé par `scripts/seo/extraire-finess.mjs`). Une structure classée `EHPAD` d'une
  autre catégorie (centre de jour, résidence autonomie, EHPA…) ou sans catégorie connue ne reçoit aucun brouillon :
  écartée avant la sélection, comptée dans `exclus_categorie_sans_texte`. Aucun texte de remplacement : un texte pour
  ces structures doit d'abord être validé par la fondatrice.
- À score égal, le départage suit `md5(finess)` puis le FINESS, plus le nom. Jamais proposés d'abord, rang par
  département, score, quota du jour et plafond de file inchangés.
- Textes, phrase de commission, mention d'opposition, relance, droits : inchangés. Aucune donnée touchée.

## Retour arrière

`avant/fn_growth_agent_prospection.sql` : la définition d'avant (corps de `20261218090000`, md5(prosrc)
`6e0c5155fec9f01cbef081ccf77e729a`), à passer par une migration. Il s'exécute tel quel ; rien d'autre à remettre.
Depuis `20261225090000`, cette fonction appelle le prédicat de ce lot-là : revenir d'abord sur lui
(`db/prospection-fiches-appel-categorie/LISEZMOI.md`).

## Limites connues

- La catégorie est lue dans le libellé (`categorie_lib`), le code FINESS (`categetab`) n'étant pas importé. Un
  libellé renommé par le ministère couperait les brouillons EHPAD (refus, pas d'envoi erroné) : le compteur
  `exclus_categorie_sans_texte` le montrerait.
- L'écran d'administration n'affiche pas encore ce compteur.
- La liste d'appels suit la même règle de catégorie et le même départage depuis `20261225090000`
  (`db/prospection-fiches-appel-categorie/LISEZMOI.md`) ; son script est inchangé.

## Preuves

`tests/node/prospection-ciblage-ehpad.node.mjs` (statique) et `tests/postgres/prospection-ciblage-ehpad.pg17.mjs`
(exécution, PostgreSQL 17 de la CI ou PGlite local) ; suite du staging `tests/security/agents-croissance-brouillons.test.sql`
(§ 14).
