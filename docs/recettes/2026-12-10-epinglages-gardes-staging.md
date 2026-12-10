# Épinglages des gardes du staging : ce qu'une restauration casse

Recensement du 10 décembre 2026, après la mise en pause puis la restauration du
staging des 8 et 9 décembre. Deux gardes avaient alors refusé sans dire
pourquoi : le témoin du seed Connect (recalé par #1213 et #1215) et la garde de
suppression de compte (rendue lisible par #1216).

## Ce qu'une restauration change, et ce qu'elle ne change pas

Constaté les 8 et 9 décembre (`docs/recettes/2026-10-16-catalogue-fixture-connect.md`,
section « Recalage du 9 décembre 2026 », et #1216) :

- **change** : le numéro de `version` d'une fonction Edge, sans changement de
  code (`delete-account` est passée de 55 à 56) ;
- **change** : les schémas `auth` et `storage`, où la plateforme rejoue ses
  propres migrations (triggers, relations et colonnes ajoutés) ;
- **ne change pas** : les objets de `public` et `private`, ni le registre
  `supabase_migrations.schema_migrations`, restaurés tels quels.

Une garde casse donc à la restauration si elle épingle une version ou un
identifiant de déploiement Edge, ou une empreinte qui couvre `auth` ou
`storage`. Une empreinte limitée à `public` et `private` ne bouge que par
migration.

## Méthode et niveau de preuve

`git grep` sous `scripts/ci`, `tests/fixtures`, `e2e/staging` et
`.github/workflows` des empreintes littérales (md5, sha256), des numéros de
version et des identifiants de déploiement, puis lecture de chaque garde : ce
qu'elle épingle, quand elle s'exécute, ce qu'elle imprime en refusant.

C'est une lecture du code. Seuls les états marqués « observé » viennent d'un
journal de CI ; le reste est déduit et dit comme tel. Rien n'a été lu ni écrit
sur le staging en dehors des jobs de CI.

## Gardes lancées par les PR

| Garde | Ce qu'elle épingle | Restauration | Refus avant ce lot | Décision |
|---|---|---|---|---|
| `staging-delete-account-safety.mjs` (workflow `staging-comptes`) | version, identifiant et empreinte de `delete-account`, catalogue | **casse**, observé le 9/12 | anonyme | fait par #1216 : `DELETE_ACCOUNT_SAFETY_*` et diagnostic par champ |
| `connect-test-fixture-rollback.mjs` (témoin du seed Connect) | trois md5 : routines de `public` et `private` ; triggers et colonnes de `public`, `private`, `auth`, `storage` | **casse**, observé le 9/12 (run `48159576988`) ; refuse aussi après toute migration qui touche une fonction ou un trigger, observé deux fois le 10/12 (runs `48540988544` et `48600831120`) | `STAGING_PREFLIGHT_REFUSED`, le même code pour les trois épinglages, les canaux fermés et la cohorte | **durci ici** : le code est suivi du contrôle refusé ; empreintes des routines, puis des routines et des triggers, recalées le 10/12 après revue |
| `contrat-v11-sql-proof.mjs` (preuve du draft contrat v1.1) | md5 de 29 tables et 52 fonctions, dont `auth.users`, `storage.buckets`, `storage.objects` ; absence de `storage.prefixes` | **refuse aujourd'hui**, observé le 10/12 dans #1220 : sept objets en écart, dont quatre gérés par la plateforme | `catalogue_divergent`, sans nom d'objet | durcissement écrit dans #1220, **non livrable seul** (voir plus bas) |
| `paiements-staging-installed.mjs` | sha256 des sept migrations PR1063 et leurs `statements` | ne casse pas (registre restauré tel quel) | inerte : imprimait « unrecognized » sans lire le staging | **réécrit ici** : `PAIEMENTS_INSTALLED_*` et état par version |
| `check-staging-migration-base.mjs` | aucune empreinte : compare le registre aux fichiers de la base | ne casse pas | codes propres | rien à faire |
| `reconcile-staging-litige-base.mjs` (bootstrap de toute PR avec migration) | md5 du corps d'une fonction de `public` | ne casse pas ; bouge par migration | phrase en clair, sans code fixe | rien à faire ici |
| `paiements-catalogue.mjs`, `numerotation-catalogue.mjs`, `push-candidatures-catalogue.mjs`, `suppression-historique-catalogue.mjs`, `diagnostic-financier-catalogue.mjs` | aucun littéral : état « avant » et « après » du même job | ne casse pas | codes propres (`…_CATALOGUE_MODIFIE`…) | rien à faire |
| F1, étape en ligne de `validate-pr.yml` (PR qui touche la recette F1) | md5 d'une fonction applicative | ne casse pas ; bouge par migration | `jq -e` sans code : échec sans cause | suite proposée, hors restauration |

### Le témoin du seed Connect

`STAGING_PREFLIGHT_REFUSED` est maintenant suivi d'un diagnostic, dans le
rapport JSON, en annotation d'erreur et au résumé du job :

```
STAGING_PREFLIGHT_REFUSED {"phase":"preflight","refus":{"triggers":"<md5 lu>","columns":"<md5 lu>"}}
```

Les clés sont des noms fixes du script. Une valeur lue n'est publiée que sous
une forme fixe : empreinte md5 du catalogue (de même nature que les épinglages,
déjà publics), compteur ou booléen. Les empreintes des files d'attente et des
notifications, qui résument des lignes, ne sont jamais publiées : seule leur
forme est jugée. Aucun réépinglage automatique : la prochaine migration
appliquée au staging est refusée jusqu'à une nouvelle revue, cette fois en
disant laquelle des trois empreintes a bougé.

**Premier usage réel, le 10 décembre.** Pendant la revue de ce lot, le
bootstrap d'une autre PR a appliqué au staging la migration de main
`20261128150000`. Le témoin a refusé en nommant la seule empreinte des
routines (run `48540988544`). La revue et le recalage sont dans
`docs/recettes/2026-10-16-catalogue-fixture-connect.md`, « Recalage du
10 décembre 2026 » : une migration de main, quatre routines, aucun trigger ;
provenance tracée par les journaux de CI entre deux lectures du témoin, sans
reconstruction.

**Second usage, le même jour.** Deux bootstraps ont ensuite appliqué au staging
`20261210110000` (#1223), puis `20261210200000` et `20261210200100` (#1225).
Le témoin a refusé les routines et les triggers (run `48600831120`) : deux
routines et un trigger ajoutés, une routine redéfinie, aucune colonne. La revue
est dans le même document, « Second recalage du 10 décembre 2026 ».
`20261210210000` (#1227), mergée ensuite, n'était pas encore appliquée : le
verrou se périmera au prochain bootstrap qui l'appliquera.

Ce que cet épisode montre : ce verrou ne casse pas seulement à une
restauration. L'empreinte des routines change à chaque migration qui ajoute,
redéfinit ou change les droits d'une fonction de `public` ou de `private`, et
le témoin ne tourne que sur les PR qui touchent ses fichiers. Entre deux, le
verrou se périme sans que rien ne le signale.

### La preuve du draft contrat v1.1

Son catalogue attendu date du 2 octobre 2026 (#1021). Il épingle des tables et
des fonctions que les migrations de main ont pu modifier depuis, en plus des
schémas `auth` et `storage` touchés par la restauration. La preuve ne tourne
que lorsqu'une PR modifie le draft, sa suite, son catalogue ou son script : elle
n'avait pas tourné depuis.

Le même durcissement (noms des objets en écart, valeurs de forme fixe) est
écrit et testé dans #1220. Il ne peut pas être livré seul : modifier le script
déclenche la preuve réelle, dans un contrôle requis.

**Observé le 10 décembre** (job « Migrations + sécurité SQL » de #1220, run
`48533015297`) : la preuve refuse au préflight, avant toute transaction, et le
nouveau diagnostic nomme sept objets en écart.

- Gérés par la plateforme : les tables `storage.buckets` et `storage.objects`,
  les fonctions `extensions.pgrst_ddl_watch()` et `extensions.pgrst_drop_watch()`.
- Applicatifs, modifiés par des migrations de main depuis le 2 octobre : les
  tables `public.soignants` et `public.journaux_audit`, la fonction
  `public.fn_supprimer_mon_compte_etablissement()`.

`auth.users` et l'absence de `storage.prefixes` n'ont pas bougé. Le journal ne
dit pas si les quatre objets de la plateforme ont changé à la restauration ou
avant : la preuve n'avait pas tourné depuis octobre.

#1220 reste donc en brouillon. Elle ne peut passer qu'avec la reprise du lot
contrat v1.1 : revue de ces sept objets, vérification que le draft s'applique
encore au schéma actuel, puis recalage du catalogue attendu. Elle ne doit pas
être réépinglée pour passer.

### Conditions mortes

Quatre gardes de `validate-pr.yml` ne s'exécutent plus, pour la raison qui
rendait inerte la garde du registre paiements : elles attendent une PR qui
*ajoute* une migration déjà dans main.

- `connect-staging-admission-pg17.py`, `connect-staging-installed-proof.mjs`
  (`inspect`, `regressions`) et `connect-staging-catalogue-proof.mjs` : migration
  `20261001201055_reserver_remboursement_connect_avant_transfert.sql` ;
- `f1-heures-temoin-avant-migration.mjs` : migration
  `20261001102511_aligner_commissions_pieces_et_estimation.sql`.

Une restauration ne les casse pas, puisqu'elles ne lisent plus rien. Elles ne
protègent plus rien non plus. Suite proposée : leur appliquer le traitement de
la garde paiements (vérifier ce qui compte encore, ou retirer en l'expliquant).
Non fait ici : chacune demande d'établir son fait, comme pour le point 1.

## Workflows manuels (`workflow_dispatch`)

Aucun ne tourne sur une PR : une restauration ne les rend pas rouges en
silence, elle fera refuser leur prochaine exécution manuelle.

| Garde | Ce qu'elle épingle | État | Refus |
|---|---|---|---|
| `refresh-generate-invoice-staging.mjs` | version de `generate-invoice` | action unique déjà faite | code propre (`STAGING_VERSION_OR_JWT_DRIFT`) |
| `align-staging-107.mjs` (même workflow) | md5 de catalogue de son contrat (`align-staging-107.contract.json`) | action unique déjà faite | codes propres (`ALIGN_CATALOGUE_CHANGED`…) |
| `connect-staging-closed.mjs`, `install-sms-staging-closed.mjs`, `resume-sms-staging-sql-only.mjs` | état d'installation d'un lot | actions uniques déjà faites | codes propres |
| `connect-test-fixture.mjs`, `connect-test-fixture-ci.mjs`, `auth-test-frontend-ci.mjs`, `stripe-test-provider-actors.mjs`, `f1-cloud-*.mjs` | versions de fonctions Edge, catalogue | contrats fermés (`ready: false`, refus avant toute lecture) | à revoir à la réouverture : les versions Edge épinglées auront bougé |
| `prove-candidatures-rollback.mjs`, `recette-candidatures-staging.mjs` (workflow `load-tests`) | catalogue D2 | recette manuelle récurrente | `CATALOGUE_DIVERGENT` sans nom d'objet ; le parcours frontend finit par une phrase sans code |
| `prepare-dashboard-fixture.mjs` | empreintes de la fixture | préparation manuelle | « Requête staging refusée (HTTP …) », sans code |
| `prepare-load-fixtures.mjs`, `diagnose-load-fixtures.mjs` (workflow `load-tests`) | md5 de la définition de trois fonctions de `public` (la recherche publique, deux fonctions de trigger) : une migration les casse, une restauration non | préparation manuelle des tests de charge | exceptions SQL en clair, sans code fixe |
| `invoice-emails-staging-test.mjs` | version de déploiement | aucun workflow ne le lance | code propre (`DEPLOYMENT_DRIFT`) |
| `allouer-capacite-sms-signature-staging.mjs`, `psc-staging-diagnostic.mjs` | aucune empreinte de déploiement | manuel | codes propres |

Suite proposée pour les deux lignes sans code lisible (recette candidatures D2,
fixture du tableau de bord) : le même diagnostic que le témoin seed, le jour où
ces recettes sont reprises. Elles ne bloquent aucune PR.

## Ce qu'il faut faire après la prochaine restauration

1. Lire la ligne de refus de chaque garde rouge : `DELETE_ACCOUNT_SAFETY_…`,
   `STAGING_PREFLIGHT_REFUSED {…}`, `PAIEMENTS_INSTALLED_…`.
2. Version Edge seule changée, code identique : réépingler après avoir vérifié
   l'empreinte du code (précédent #1216).
3. Empreinte `triggers` ou `columns` changée : tracer la provenance des objets
   ajoutés avant tout recalage (précédent
   `docs/recettes/2026-12-09-recalage-catalogue-connect.sql`). Empreinte
   `routines` seule changée : chercher d'abord la migration de main appliquée
   par un bootstrap depuis le dernier passage vert du témoin (précédent du
   10 décembre, même document). Un trigger ajouté par une migration de main
   relève de la même chaîne des journaux (second précédent du 10 décembre).
4. `PAIEMENTS_INSTALLED_MIGRATIONS_ABSENTES` ou `…_STATEMENTS_CHANGED` : le
   registre n'a pas été restauré tel quel. Ne rien rejouer avant d'avoir compris.
   La garde précède le bootstrap et le bloque : sur un staging reconstruit sans
   ces sept lignes, relancer la PR ne sert à rien. La sortie est une remise à
   niveau du staging par un opérateur, par un chemin revu.
