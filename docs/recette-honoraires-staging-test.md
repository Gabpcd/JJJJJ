# Recette d’émission d’honoraires en STAGE

L’admission est fermée par défaut : ni son installation ni le déploiement du
worker n’allouent de capacité ou ne déclenchent une génération. Le résultat de
chaque campagne doit être consigné séparément avec son commit et ses preuves.

## Périmètre et différence avec le parcours réel

Le scénario vise une mission TEST existante, privée, LIBERAL / TAUX_HORAIRE /
FINALE_UNIQUE, avec contrat signé et mandat actif. La clôture et la validation
des présences doivent être faites par les écrans habituels. Leur trigger crée
la demande 1075. L’admission ne crée ni ne modifie une mission ou une demande.

`{ "mode": "demandes-test" }` appelle une réservation dédiée dans **la même
file** `private.demandes_facturation_honoraires`. Elle prend le vrai bail,
appelle `generate-invoice`, puis `fn_constater_demande_facturation_honoraires`.
La génération garde la réservation, la numérotation, le bail documentaire,
PDF/XML, les snapshots et la commission canoniques. Le sélecteur des missions
réelles et le calendrier restent inchangés. Le prédicat TEST continue à renvoyer
`false` ; l’admission explicite ne prétend pas valider le sélecteur de production.

Ce scénario prouve le traitement automatique d’une demande après clôture,
déclenché par un appel opérateur du worker. Il ne prouve ni le déclenchement
temporel de pg_cron, ni HEBDO_ET_FINALE, ni une livraison email, ni un paiement.
La recette TEST n’active aucun cron.

## Fermeture et garde d’admission

Le script `scripts/ci/honoraires-staging-test.sql` est un supplément STAGE,
pas une migration de production. Il crée une table vide, sans activation,
deux fonctions et un trigger d’immuabilité. Il doit être appliqué dans une
transaction opérateur revue, sur le seul projet `mejpriaetwgtcstbgfid`, après
comparaison de ses empreintes avec les sources approuvées. Aucune règle
d’installation automatique ou modification des workflows n’est ajoutée.

Avant même la création du client Supabase, ce mode exige l’URL STAGE exacte,
une clé service présentée dans `Authorization: Bearer …`, et une configuration
temporaire exacte. Le secret d’automatisation seul ne suffit pas. La RPC impose
à nouveau le rôle service, l’identité STAGE et la capacité. Aucun droit de table
n’est accordé au service, à anon ou à authenticated.

La capacité désigne une seule mission, le soignant
`abba3c93-5408-47bf-96e3-0864c7de3cb7`, l’établissement
`fcaa6c97-46c1-4da9-8f74-1395aed616c5`, leur owner Auth de cohorte exact,
un SHA de source et un manifeste revus, et une fenêtre non prolongeable de
60 minutes maximum. Le SHA de configuration est une liaison au reçu de
déploiement, pas une preuve autonome du code déployé.

À chaque prise et juste avant invocation : profils/Auth toujours TEST, actifs,
non supprimés, contrat signé et hashé, régime/TVA/mandat inchangés, aucun
opt-in de cession automatique Defacto, établissement
privé sans Chorus, absence de mouvement/claim financier de cette mission,
crons tous inactifs, aucun cron en cours ni requête pg_net en attente, gate
Connect fermée et autres capacités SMS/Connect fermées. Les variables runtime
des admissions Stripe, SMS et email doivent également être absentes. Leur
absence sur **toutes** les fonctions concernées sera prouvée par l’opérateur ;
la lecture de l’environnement du worker seul ne prouve pas les autres Edge.

La première prise exige zéro FH/FC. Le compteur d’invocation est consommé
durablement avant l’appel. Une réponse perdue ne permet pas un second appel.
Pendant un bail actif, le rejeu renvoie 409 sans acquitter un travail en cours.
Après expiration du bail ou du délai de reprise, il prend un nouveau bail
uniquement pour le constat des pièces existantes. Une absence de pièces reste
un échec visible : ne pas réallouer, réinitialiser ou régénérer pour le masquer.
Une mission ne peut recevoir une seconde capacité dans cette table.

## Écart connu : garde de reprise non versionnée (constat du 10 décembre 2026)

Le staging porte quatre objets de cette recette que
`scripts/ci/honoraires-staging-test.sql` ne décrit pas :

- la fonction `private.fn_honoraires_test_reprise_unique` ;
- le trigger `honoraires_test_reprise_unique` sur
  `private.honoraires_test_capacities` ;
- les index `honoraires_test_mission_reserved` et
  `honoraires_test_mission_single_successor`.

Ils ont été relevés le 9 décembre par la requête de recalage du catalogue
(`docs/recettes/2026-12-09-recalage-catalogue-connect.sql`, listes `r_stage`,
`t_ajoutes` et `c_rel_ajoutees`). Cette requête ne lit que des noms et des
empreintes : elle établit leur existence, pas leur contenu.

**Leur définition exacte n'est écrite nulle part.** Recherches faites le
10 décembre, toutes sans résultat :

- le dépôt et tout son historique (`git log --all -S` sur les quatre noms : seuls
  les deux fichiers du recalage les citent, par leur nom) ;
- les PR et leurs commentaires (recherche GitHub sur les quatre noms, relecture
  de #1085 et #1087, les deux PR de la recette factures TEST) ;
- les journaux de CI : aucune garde n'imprime de SQL lu sur le staging.

Elle n'est donc pas versionnée ici : l'écrire de mémoire reviendrait à
l'inventer. Aucune écriture n'a été faite sur le staging ni sur la production.

Ce que le recalage permet de déduire, à confirmer par la lecture ci-dessous :

- La table du staging n'a pas l'index `honoraires_test_capacities_mission_id_key`.
  La reconstruction du 9 décembre retombe exactement sur l'ancien verrou en
  retirant cinq relations de la recette (la table, sa clé primaire,
  `honoraires_test_one_active` et les deux index ci-dessus) ; un sixième index
  l'aurait fait échouer. La contrainte `mission_id … UNIQUE` du script versionné
  n'existe donc pas sur le staging, ou plus.
- La phrase « Une mission ne peut recevoir une seconde capacité dans cette
  table », plus haut, décrit le script versionné. Le nom des index laisse penser
  que le staging admet à la place un seul successeur par mission. C'est une
  lecture des noms, pas un fait établi.

### Lecture à faire

`docs/recettes/2026-12-10-lecture-garde-reprise-honoraires.sql` lit, en une
transaction `READ ONLY` annulée :

- la définition, le propriétaire, les droits et l'empreinte md5 des fonctions de
  la recette : les trois connues, toute fonction de `public` ou `private` dont
  le nom contient `honoraires_test`, et toute fonction appelée par un trigger de
  la table (une fonction d'aide au nom inconnu n'échappe donc pas à la lecture ;
  les agrégats sont écartés, la lecture de leur définition échouerait) ;
- tous les triggers, index, contraintes, colonnes et policies de la table, sa
  RLS, ses droits et son nombre de lignes.

Elle ne lit aucune ligne et ne rend du Vault qu'un booléen (le projet est bien
le staging, adresse comparée comme le fait le témoin du seed Connect). Hors
staging elle ne rend aucune définition :
`{"refus": "LECTURE_HORS_STAGING"}`, ou une erreur si la table n'existe pas.

Elle a été exécutée sur un PostgreSQL local jetable (PGlite 0.6.3,
PostgreSQL 19.0) monté avec des objets factices : forme du résultat conforme,
refus hors staging, écriture refusée dans la transaction (`25006`), aucune
transaction laissée ouverte. **Elle n'a pas été exécutée sur le staging**, ni
essayée dans l'éditeur SQL du tableau de bord.

Limite : elle ne voit que ce qui touche la table ou porte ce motif de nom. Un
objet de la garde posé ailleurs sous un autre nom lui échapperait ; le relevé
du 9 décembre n'en montre pas.

À lancer dans l'éditeur SQL du projet `mejpriaetwgtcstbgfid` par une personne
qui y a accès, sans rien modifier.

### Suite, une fois la définition lue

1. Relire les corps avant de les copier : le dépôt est public.
2. Décider, dans une PR, entre deux issues. Soit **versionner** : porter dans
   `scripts/ci/honoraires-staging-test.sql` la fonction, le trigger, les deux
   index et l'état réel de la contrainte sur `mission_id`, à côté de
   `honoraires_test_immutable`, puis étendre
   `tests/security/honoraires-staging-test-isolated.test.sql` et corriger la
   phrase sur la seconde capacité. Soit **retirer** ces objets du staging par un
   chemin revu, si la reprise n'a plus d'usage.
3. Dans les deux cas, mettre à jour
   `tests/node/honoraires-garde-reprise-lecture.node.mjs` : ce test échoue dès que
   le script versionné nomme la garde de reprise alors que cette section annonce
   encore l'écart, ou l'inverse.
4. Un script versionné qui change la table ne s'applique pas tout seul : son
   `DO $install$` refuse si la table existe déjà. Toute mise en conformité du
   staging reste une opération opérateur revue, comme l'installation.

## Ordre opérateur à préparer après revue et tests

1. Confirmer le main/source déployé du worker, du générateur et de leurs helpers,
   les trois corps SQL 1075, leurs droits, le projet API et l’identité DB STAGE.
   Vérifier les autres capacités/variables fermées et l’exclusivité de campagne.
   Installer le supplément vide dans une transaction distincte, vérifier table
   vide, RLS/owner/ACL et garder les empreintes des objets préexistants.
2. Choisir une mission existante convenable dans la cohorte. Ne pas clôturer
   une fixture historique par commodité : relire contrat, plannings et preuves
   attachées. Aucun nouveau SMS, paiement ou changement de flags TEST.
3. Conserver l’état avant clôture et les empreintes hors mission. Valider les
   présences puis terminer via l’UI établissement ; recharger. Observer une
   demande durable, zéro FH/FC, absence de bail et de génération engagée.
4. Lier un UUID neuf, le SHA approuvé, le SHA du manifeste, cette mission et une
   fenêtre fraîche dans une copie opérateur. Le JSON runtime contient exactement
   `capabilityId`, `missionId`, `sourceSha`, `manifestSha256`, `createdAt`,
   `expiresAt`. Les timestamps correspondent exactement à la ligne SQL. Aucune
   valeur n’est fournie par cette préparation ; runtime absent = fermé.
   La ligne est d’abord désactivée, puis l’activation exige un preview rollback
   et une revue indépendante des bindings. Aucun helper d’allocation ouvert.
5. Faire un seul POST service `{ "mode": "demandes-test" }` sur le worker.
   Conserver l’intention durable et la réponse brute avant décodage. Ni retry HTTP
   automatique, ni appel direct au générateur, ni lancement du cron global.
6. Lire demande terminée, FH originale/finale unique, FC unique liée, numéros,
   heures/tarif et snapshots, version PDF/XML et chemins. Télécharger les deux
   fichiers et comparer leurs octets aux hashes SQL. Ouvrir les pièces dans les
   interfaces soignant/établissement et recharger, sur les formats requis.
7. Rejouer le même mode dans la fenêtre. Vérifier mêmes FH/FC/version/numéros,
   aucune nouvelle génération, aucun changement hors mission. Les lignes
   documentaires d’émission en file sont attendues du générateur canonique ;
   leur présence ne prouve aucun email envoyé. Vérifier explicitement zéro
   envoi email/SMS et zéro opération financière nouveaux.
8. Révoquer cette seule capacité (`enabled=false`, `revoked_at` présent),
   retirer le runtime et prouver le refus. Conserver lignes, pièces et historique.
   Aucun DELETE de capacité, réouverture ou prolongation de fenêtre.

## Vérifications ciblées

- `tests/node/honoraires-staging-test.node.mjs` : vrai handler/client/helpers,
  transports simulés ; refus avant SQL, portée exacte, budget avant invocation,
  réponse perdue, replay sans génération, constat obligatoire.
- `tests/node/demandes-facturation-honoraires.node.mjs` : assertions normales
  conservées ; seul chargement du nouveau module ajouté au banc.
- `tests/security/honoraires-staging-test-isolated.test.sql` : base PG17 vide
  avec `jolene.isolated_sql_test=on`, rollback intégral. Vrai trigger/producteur,
  prédicat canonique, demandes/baux/constat, ACL, refus cohorte/projet/transport,
  budget irréversible et reprise du constat. Les documents SQL sont des fixtures,
  pas une preuve PDF réelle. Aucun provider ou transport réseau dans ce banc.

Les suites utilisent des transports simulés ou une base jetable. Leur réussite
ne remplace pas la campagne intégrée décrite ci-dessus : les documents doivent
être réellement générés, téléchargés et relus dans l’interface avant d’annoncer
cette étape validée.
