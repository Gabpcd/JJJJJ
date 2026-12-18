# Prospection : une seule règle de catégorie pour l'email, la liste d'appels et le décompte (migration 20261225090000)

Migration `supabase/migrations/20261225090000_prospection_fiches_appel_categorie.sql`. Deux fonctions neuves
(`private.fn_growth_categorie_ciblee(text, text)`, `private.fn_growth_motif_hors_categorie()`), trois redéfinies à
partir de leur définition LIVE (`private.fn_growth_agent_prospection()`, `private.fn_growth_agent_appels()`,
`private.fn_growth_cibles_prospection()`). Toutes SECURITY INVOKER, `search_path` vide, sans droit pour PUBLIC, `anon`
ni `authenticated` ; aucune ligne de `private.security_definer_inventory`. Une écriture de données : les fiches d'appel
du point 3.

## Règles posées

1. **Une règle, écrite une fois.** `private.fn_growth_categorie_ciblee(type_jolene, categorie_lib)` dit si une cible
   est dans la catégorie FINESS que son type vise. Aujourd'hui : une cible typée `EHPAD` doit porter, aux accents, à
   la casse et aux espaces près, le libellé « Etablissement d'hébergement pour personnes âgées dépendantes » ; les
   autres types passent. C'est l'expression de `20261224090000`, sans changement. Le prédicat ne rend jamais NULL ;
   le motif est ancré aux deux bouts (un libellé qui contient celui des EHPAD sans l'égaler est refusé) ; un libellé
   bordé d'une tabulation ou d'une espace insécable est refusé (refus sûr, voulu).
2. **Trois lecteurs.** L'agent email l'appelle au décompte et à la sélection (comportement inchangé). L'agent
   d'appels l'applique à son tour : aucune fiche pour une cible hors catégorie, écartée avant la sélection et comptée
   dans `exclus_categorie_sans_texte` (même clé que l'agent email). Le décompte des cibles ne compte plus que les
   structures de la catégorie ciblée ; les autres figurent à part (`etablissements_hors_categorie`).
3. **Fiches déjà en file.** Les fiches d'appel (`APPEL_ETABLISSEMENT`) en `BROUILLON`, jamais validées, dont la cible
   est hors catégorie passent à `EXPIRE` avec le motif `private.fn_growth_motif_hors_categorie()`, interne à
   l'administration. Jamais `REJETE` : une fiche jamais validée qui expire libère sa cible et son numéro (une
   structure de la catégorie ciblée qui partage ce numéro redevient proposable). Ce motif ne consomme pas le quota de
   la semaine. Rien d'autre n'est touché : ni brouillon d'email, ni fiche validée, notée, rejetée ou déjà expirée, ni
   fiche d'un autre agent. Aucune suppression.
4. **Départage des fiches.** À score égal, l'ordre suit `md5(finess)` puis le FINESS, plus le nom, comme pour
   l'email. Quota de la semaine, plafond de file, alternance par département, « jamais proposés d'abord » :
   inchangés.
5. Script d'appel, textes des emails, phrase de commission, mention d'opposition, relance : inchangés. Aucun texte
   destiné à un prospect n'est ajouté ni modifié.

Test-garde : toute fonction qui insère un brouillon destiné à un établissement prospect doit appeler le prédicat
(énumération par le catalogue dans le banc et la suite du staging, par les fichiers de migration dans le test node).

## Empreintes md5(prosrc)

| Fonction | Avant | Après |
| --- | --- | --- |
| `fn_growth_agent_prospection()` | `1d5e0d9d95044239fffcbd145c1ada0d` | `2a7537b42f147a3e26936320bc104510` |
| `fn_growth_agent_appels()` | `26dbf7420f2c2eae7edadbfabeec7238` | `aa2c38742f4d9014c8f42c83fc4cd75f` |
| `fn_growth_cibles_prospection()` | `5b8d02f0eb7311f4619965dff5c5db3a` | `9a25326c3a30a2b0d28e9645565540c7` |
| `fn_growth_categorie_ciblee(text, text)` | absente | `29c12a825dfc2f9c44ddda1a44ad30d9` |
| `fn_growth_motif_hors_categorie()` | absente | `d6c74fac212f22855af35076305ef3fa` |

La migration refuse de s'appliquer si un corps d'avant diffère (préflight), et se rejoue sans effet.

## Retour arrière

Par une migration, dans cet ordre :

1. `avant/fn_growth_agent_prospection.sql`, `avant/fn_growth_agent_appels.sql`,
   `avant/fn_growth_cibles_prospection.sql` : les définitions d'avant, qui n'appellent aucune fonction de ce lot.
2. `retour-fiches-et-fonctions.sql` : remet en file les fiches expirées par ce lot quand elles peuvent encore l'être
   (non échues, clé d'origine libre, cible sans autre ligne vivante, numéro non repris par une autre fiche), puis
   supprime les deux fonctions neuves. Il refuse de s'exécuter si l'étape 1 n'a pas été passée.

Les fiches qui ne peuvent plus revenir restent expirées. La date de mise à jour d'une fiche remise en file est celle du
retour arrière.

## Limites connues

- Une fiche jamais validée mais retouchée à la main est expirée comme les autres : la règle porte sur la cible, pas
  sur le texte. Son contenu reste lisible dans la ligne expirée.
- Une fiche déjà validée ou notée pour une cible hors catégorie est laissée telle quelle. La validation et l'appel
  (`public.fn_admin_growth_brouillon_decider`) ne relisent pas la catégorie : les y soumettre demande de redéfinir
  une fonction SECURITY DEFINER du schéma `public`, hors de ce lot.
- Les brouillons d'email déjà en file ne sont pas relus par ce lot. La relance d'un premier contact déjà envoyé n'est
  pas filtrée par la catégorie.
- L'écran d'administration lit les mêmes clés du décompte (aucun changement de code) ; il n'affiche ni
  `etablissements_hors_categorie` ni `exclus_categorie_sans_texte`. Les décomptes déjà figés dans l'entonnoir
  hebdomadaire ne sont pas recalculés.
- La catégorie est lue dans le libellé (`categorie_lib`), le code FINESS n'étant pas importé : un libellé renommé
  couperait fiches et brouillons EHPAD (refus, pas de contact erroné), ce que les compteurs montreraient.

## Preuves

`tests/node/prospection-fiches-appel-categorie.node.mjs` (statique) et
`tests/postgres/prospection-fiches-appel-categorie.pg17.mjs` (exécution, PostgreSQL 17 de la CI ou PGlite local) ;
suite du staging `tests/security/agents-croissance-brouillons.test.sql` (§ 15).
