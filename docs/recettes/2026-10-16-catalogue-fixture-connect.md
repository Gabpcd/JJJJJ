# Revue du catalogue du témoin Connect sous rollback

Le 16 octobre 2026, les trois empreintes de `REVIEWED_CATALOGUE` sont renouvelées
manuellement pour le staging `mejpriaetwgtcstbgfid`. Le témoin s'exécute avant les
migrations de la PR : son verrou du 2 octobre ne décrivait plus la base déployée.
Cette revue ne change ni le seed, ni les barrières de contexte et de quiescence,
ni le contrat de préparation des acteurs, qui reste fermé (`ready:false`).

## Lectures et rapprochement

Trois requêtes explicites `BEGIN READ ONLY` ont été exécutées via le CLI lié au
seul staging, le 16 octobre à partir de 13:50 UTC. Elles lisent des métadonnées,
empreintes et compteurs ; elles n'appellent aucun métier ni fournisseur.

Le constructeur exact `catalogueSqlFixture()` donne :

| Élément | Empreinte MD5 relue |
| --- | --- |
| routines | `c9d5fa4245eea2bf374c213a2d4544a3` |
| triggers | `62e9482e5965040e763888baa8078bed` |
| columns | `90e5efeb01de258eda706210903145e1` |

Les trois compteurs `queuedRequests`, `activeCrons`, `runningCrons` sont zéro ;
`generationUrlAbsent` et `supportStagingExact` sont vrais. L'empreinte du helper
de commission reste `c736c66d76001b64ba425484f77c6ea2`.

Le catalogue détaillé est comparé à
`audits/2026-10-07-cloture-nationale/catalogue-staging.json` : 1 091 des 1 107
fonctions initiales sont identiques (corps, définition, ACL, propriétaire,
configuration). Les différences sont explicitées :

- les corps de `fn_calculer_montant_periode` et `fn_lister_missions_a_facturer`
  correspondent exactement à la migration versionnée `20261006144619` ;
- le corps de `fn_signer_contrat_otp` correspond exactement à la migration
  versionnée `20261006144554` ;
- `fn_envoyer_otp_signature` et les cinq fonctions nouvelles correspondent au
  supplément SMS installé puis réconcilié du run `38699509552` ;
- douze fonctions conservent leur définition et leurs autres métadonnées, avec
  le seul retrait du droit EXECUTE de PUBLIC ; aucun droit n'est ajouté.

Les 136 définitions et états des triggers de la projection du 7 octobre sont
inchangés. Ses 505 colonnes sont inchangées, hormis la qualification textuelle
de sept defaults `extensions.uuid_generate_v4()` par le search_path de lecture.
Cette projection partielle n'est pas utilisée seule pour accepter le catalogue.

Le snapshot canonique de l'installateur SMS est également relu, sans installer
quoi que ce soit. Ses **huit** routines correspondent à toutes les métadonnées
attendues du contrat versionné. Il donne `closed:true` et `quiet:true`. Les quatre
invariants complets et la cible sont strictement égaux au reçu réconcilié du
15 octobre `sms-sql-only-38699509552-postcommit-readonly.json` :

| Élément | MD5 identique au reçu réconcilié |
| --- | --- |
| structure hors supplément SMS | `d349e5b21984b03eedbfb22e897a85c0` |
| routines hors supplément SMS | `bf4f1bda1997824bdad1bf442e810354` |
| inventaire hors supplément SMS | `40ca9434c5f6074ea2664565c844744a` |
| registre des migrations | `5a8c3b616fa94d919a5c7556bcdb2c6d` |
| cible SMS complète | `4afa782ee97ecdfbc9e28fd3b0255474` |

Le digest des lignes métier a évolué ; il n'est ni accepté comme preuve
d'immutabilité ni épinglé par cette modification. Le témoin doit toujours créer
son propre instantané avant exécution et exiger sa restauration exacte après
rollback. Le run SMS initial reste historiquement en échec ; seule sa relecture
indépendante a réconcilié le commit, sans rejouer son SQL.

## Preuves conservées et limites

Les reçus bruts de ces nouvelles lectures sont conservés dans le dossier local
`audits/2026-10-14-reprise/preflight-fournisseurs/catalogue-fixture-20261016/` :

| Fichier | SHA256 |
| --- | --- |
| `catalogue-detail-readonly.json` | `e196f80d88d1e24df50f39f30897c41359190d33fe38abaa809529c7939e2e89` |
| `sms-snapshot-readonly.json` | `c358824c4cf3bfdcf401cd76c4cd9c5ad853f02cb9f81ad2b7f657785ea5cabb` |
| `catalogue-exact-readonly.json` | `dda41c42b7bc56cc8090d86dd65d0f30fa30b31268df61a772766e88011720cd` |

Ces lectures autorisent uniquement ce renouvellement manuel des trois valeurs
du verrou. Elles ne prouvent pas l'exécution du seed sous rollback avec la PR
actuelle, ni une recette frontend, un SMS reçu ou un paiement Stripe TEST. La CI
doit encore exécuter le témoin. Aucun contrôle n'est ignoré et aucun repin
automatique n'est introduit ; un prochain écart sera à nouveau refusé.

## Addition après installation des cinq migrations et du supplément V2

Cette seconde observation ne remplace pas la preuve de 13:50 UTC ci-dessus.
Les cinq migrations de la PR1063 au commit
`e3fd34005c86cccc903b110ff18c425f45c9a605` ont depuis été appliquées manuellement
sur le staging, puis le supplément fermé Connect TEST V2 a été installé. Les
sources SQL de ces cinq migrations ont déjà passé les bancs PostgreSQL 17 et
la transaction complète des 61 suites sur ce commit. Les autres vérifications
de cette révision ne sont pas pour autant toutes vertes : son ancien contrat
Auth-only expiré est corrigé séparément, sans réécrire sa preuve historique.

La lecture détaillée du catalogue après installation est datée
`2026-10-16T14:14:22.078065+00:00`. Elle donne les nouveaux verrous :

| Élément | MD5 après les cinq migrations et V2 |
| --- | --- |
| routines | `8e51417eabb5ac4376d1bec27aed5a04` |
| triggers | `3d6ef14ab83acb02a8ca0df3bc36231d` |
| columns | `b715fc97721c97f9a788b8cdc45a5e09` |

Le rapprochement avec le catalogue de 13:50 constate 23 fonctions ajoutées,
9 corps modifiés, aucune fonction retirée. Les 32 corps correspondent exactement
aux sources des cinq migrations ou au SQL V2 installé ; les métadonnées des
fonctions préexistantes restent identiques hors corps et définition de ces neuf
fonctions. Les six nouvelles fonctions privées restent exécutables seulement
par leur propriétaire ; les nouvelles RPC publiques sont réservées au service,
à l'exception de `fn_modalites_reglement_commission(uuid)`, également accordée à
`authenticated` conformément à sa vérification interne de l'établissement.
Les propriétaires, configurations et ACL ont été relus. Aucun droit PUBLIC ou
anon n'a été ajouté.

Les seuls autres écarts sont six triggers ajoutés (émission commission,
émission honoraires, onboarding serveur, claim de virement commission, admission
payout et réception des mouvements TEST), et 39 entrées ajoutées dans la
projection des colonnes, qui comprend aussi les colonnes d'index. Aucune entrée
existante de colonne ou de trigger n'est modifiée ou supprimée. Le helper de
commission et les cinq contrôles de quiescence et de routage restent identiques.

Les 79 statements conservés dans `supabase_migrations.schema_migrations` ont
été comparés en ordre, octet pour octet, aux fichiers suivants. Seuls le point-
virgule séparateur et les espaces entre statements sont consommés : aucun corps
de fonction n'est normalisé.

| Version | Statements | SHA256 du fichier appliqué |
| --- | --- | --- |
| `20261016125441` | 8 | `3d3de03113eab292b81f6ae04c7e82cf932f3e6ca6b8c29c816e72ec42512c2c` |
| `20261016125451` | 7 | `ed5f1ae477f221ebd32a5088b769fb533fd4527695e4d3dcc8e0fa009fe255d6` |
| `20261016125516` | 26 | `e53564c6a2107299e25822d91569cbc6f3b4a9f9eefe038deeb8a6611bcba810` |
| `20261016125521` | 18 | `a929e9f09e3265da6e7499497952339c2992d77914bec9599bd69f4531dd4e94` |
| `20261016125632` | 20 | `7ac23bfd7885839c78d106eb3dddf82f29f45eeb287ae7a9d3454e9438880b13` |

Le rendu V2 installé a pour SHA256
`25ef9895a8c7ea2b5032fb6c3b45c46532b1e676bafe7e3638a0bfaa127d12db`,
identique au rendu du banc PG17 vert du même commit. Le reçu d'installation
atteste la conservation des capacités, opérations et fonction de démarrage LIVE,
ainsi que la fermeture des accès. Ces observations ne créent aucune capacité.

Le helper `paiements-staging-installed.mjs` a ensuite effectué une nouvelle
lecture `BEGIN READ ONLY` : toutes les versions de la base
`d9146f3b31ffbe92834f407f6a3f6770360c8bd0` et ces cinq versions seulement sont
présentes. Le retour réel satisfait ses gardes de statements, de catalogue, de
canaux fermés et de capacités révoquées. Son mode `installed` évite uniquement
le bootstrap persistant et le rejeu des cinq migrations déjà appliquées ; les
61 suites restent exécutées sous SAVEPOINT/ROLLBACK et les bancs PG17 conservent
le rejeu des sources. Une relecture indépendante est imposée même après échec
SQL. Une version étrangère, une installation partielle, une source modifiée ou
un écart de catalogue sont refusés. Le contrôle général du bootstrap main reste
inchangé pour les autres cas. Cette exception ne permet ni déploiement ni repair.

Les preuves supplémentaires sont conservées dans le même dossier local :

| Fichier | SHA256 |
| --- | --- |
| `catalogue-apres-cinq-v2-readonly.json` | `670af8ebba9cb7ac189cd80c02b63f684ebcbe4b3b8899d740cbc776ddc951a7` |
| `catalogue-exact-apres-cinq-v2-readonly.json` | `5270d3157f3afc46a133921d81f6af2cdeaa5a01964d87f8216ad8126cfd7b97` |
| `catalogue-apres-cinq-v2-sources.json` | `12271ff573936c8eb36f0522d267daef3f9d36743903dd0e8ce153b6acf130e0` |
| `cinq-migrations-registre-readonly.json` | `a850a6975a6a79c2378ff0332099b2ec45ce20321a5f363744c06d0d803ed57e` |
| `cinq-migrations-comparaison.json` | `8a13bb2dc9407a1de1d01f2e39171c649cdc162fa4bd5008ed8c5979e71d49a6` |
| `reconnaissance-cinq-readonly.json` | `5a872a3584a16da205c4c63e0320e4a143ed91c3cfe1fadb668900c657b2d890` |
| `reconnaissance-cinq-validation.json` | `4addcbf199fed0eb9e9b95b39ad10bd8838f0e4fb749079220f3a113cfb2185a` |
| `reconnaissance-cinq-readonly.sql` | `7b89b5b0752365f49872541da89f3124e19cf3f98317810e596f2ed43098a573` |

Les données métier ne sont toujours pas épinglées comme immuables. Chaque banc
conserve ses instantanés et ses relectures de restauration. Ni cette seconde
reconnaissance ni le repin du témoin seed ne valent recette utilisateur intégrée,
paiement Stripe TEST, versement ou remboursement réellement exécuté.


## Correction additive après relecture indépendante

Le commit `204d352df7998f820f7f3437c5ed4c9476d625d9` ajoute la migration
`20261016144756`, sans modifier les cinq sources déjà installées. Les 61 suites
SQL passent avec ses trois fonctions sous ROLLBACK. La relecture indépendante
après annulation retrouve exactement les 1 135 routines, leurs propriétaires
et droits, les triggers, les colonnes et les compteurs initiaux.

Après le dry-run limité à cette migration, le CLI l'a appliquée au seul staging.
Les sept statements conservés dans le registre correspondent octet pour octet
à la source SHA256 `dc3fe609b61c25d64bdb171e96687b7e83cf3bd0c7bbfa64e13be9cfbcaec202`.
Le total de la PR est donc de six migrations et 86 statements. Seuls les corps
de `fn_connect_payout_constater`, `private.fn_admission_virement_commission` et
`private.mettre_emission_facture_en_file` changent ; les propriétaires et ACL
des 1 135 routines restent identiques. Aucun trigger ou colonne n'est modifié.

Le nouveau verrou routines est `f5a1148c69cd5d79f5447829d218b3b8`. Les verrous
triggers `3d6ef14ab83acb02a8ca0df3bc36231d` et colonnes
`b715fc97721c97f9a788b8cdc45a5e09` restent inchangés. Les trois compteurs sont
zéro ; le routage staging et l'absence d'URL de génération sont confirmés.

Preuves locales conservées dans le sous-dossier `revue-finale` du dossier
`audits/2026-10-14-reprise/preflight-fournisseurs/corrections-paiements-20261016` :

| Lecture | SHA256 |
| --- | --- |
| `jolene-1063-review6-before.private.json` | `72e7a1562ccc9a714f179372e20e47c49c09431ed21efe8f9972738dfb189052` |
| `jolene-1063-review6-after-preview.private.json` | `72e7a1562ccc9a714f179372e20e47c49c09431ed21efe8f9972738dfb189052` |
| `jolene-1063-review6-installed.private.json` | `69590b9d5bb6649893012b3c0b44086d9e3ae7941ecad9cdd5b99cf8eac40e89` |
| `jolene-1063-review6-61-preview.private.json` | `d82801be2657ca0963219cb91598b59ce6f5170199737c0acc28f138fb704608` |

Cette preuve de déploiement SQL ne remplace ni les simulations frontend finales
ni le parcours de paiement chez le fournisseur TEST. Aucun contrôle n'est
désactivé : les 61 suites et la comparaison exacte des six sources restent exigées.


## Complément salarié distinct après paiement carte de l’initiale

La revue indépendante de `2b81fa7` a identifié un cas où le claim de mission
de l’initiale salariée payée empêchait le virement d’une facture complémentaire.
Le commit `be0673dbe5533d2b4dc63b687fdb6f8a1f7f34ec` ajoute la seule migration
`20261016151740`, SHA256 `b82d79b009e09a3079d1126e9003e88b4548f33b4734699d435dcadf6cbc2efe`.
L’exception exige l’initiale canonique PAYEE du même établissement, son flux
CHECKOUT_INVOICE, ses claims FACTURE/MISSION et leurs références cohérentes.
Tout claim sur le complément lui-même demeure bloquant. Aucune ancienne pièce
ou claim n’est réécrit.

Les 61 suites SQL passent sous ROLLBACK avec ce seul corps supplémentaire.
La relecture après annulation est identique à la lecture précédente. Le dry-run
CLI ne proposait que cette migration ; après application au staging, les quatre
statements du registre correspondent exactement à la source. Les sept migrations
de la PR représentent désormais 90 statements, tous relus par le contrôle
`checkInstallation` en mode installé. Seul le corps de
`private.fn_admission_virement_commission(uuid)` change parmi les 1 135 routines ;
les propriétaires, ACL, triggers et colonnes restent identiques.

Le verrou routines devient `487105aa42c50a5127ad408d5b62a249`. Les canaux
restent fermés (aucun cron ni requête réseau en file), gate général Connect fermé
et capacités TEST révoquées. Preuves dans le même sous-dossier `revue-finale` :

| Lecture | SHA256 |
| --- | --- |
| `jolene-1063-review7-before.private.json` | `63eb58c0ecfb8cc360a76a7e5865e88f57251ceffb3a0b939d32b526f996a858` |
| `jolene-1063-review7-after-preview.private.json` | `63eb58c0ecfb8cc360a76a7e5865e88f57251ceffb3a0b939d32b526f996a858` |
| `jolene-1063-review7-installed.private.json` | `e3e0371c423cf64ccd151d62f1f1e66a5f805f7cc6e91127c1fd9da8c3a4851f` |
| `jolene-1063-review7-61-preview.private.json` | `eec1f731c58fbd74df67d798dee1c736f115cacf91e40fd522fe62508171b135` |
| `jolene-1063-review7-all-installed.private.json` | `dad33e8c925ca70456f0dfbe701aeb22fadbe3ea11e7ca30f65f9615d4d4a7a1` |

Cette relecture du staging n’atteste ni paiement Stripe, ni virement bancaire,
ni validation complète du parcours. Le témoin PG17 couvre séparément les claims
et la simulation frontend couvre la déclaration du complément avec réponses
simulées. Leurs résultats doivent être vérifiés sur le candidat final.


## Recalage du 9 décembre 2026

Le témoin seed a refusé la PR #1213 (`STAGING_PREFLIGHT_REFUSED`, run
`48159576988`, tentative 3, 9 décembre 03:26 UTC). Son catalogue ne
correspondait plus au verrou du 16 octobre. Le staging porte depuis toutes les
migrations versionnées jusqu'à `20261128140100` incluse : le registre est égal
au dépôt jusqu'à cette version, et `20261128150000` n'y est pas appliquée (elle
l'a été le 10 décembre : voir « Recalage du 10 décembre 2026 »). Il
porte aussi des mises à jour d'Auth et de Storage gérées par Supabase. Aucun
repin automatique n'est introduit et aucun contrôle n'est désactivé. Les
nouvelles valeurs sont posées à la main après la revue ci-dessous.

### Méthode

Le MCP Supabase n'a pas accès au staging. Les lectures passent donc par
l'éditeur SQL du projet staging, avec des SELECT seulement, le 9 décembre 2026
avant 04:10 UTC. Rien n'est écrit sur le staging. Les preuves locales du
16 octobre ne sont pas disponibles. Le recalage ne s'appuie donc pas sur un
diff entre deux lectures, mais sur une **reconstruction**. On part de l'état
actuel, on retire ce qui a été ajouté depuis le verrou, et on remet ce qui a été
modifié ou retiré, à partir des sources versionnées. Si la reconstruction
redonne **exactement** les trois anciennes empreintes, aucun autre changement
n'a eu lieu : un MD5 ne retombe pas sur sa valeur par hasard.

La requête complète est versionnée dans
[`2026-12-09-recalage-catalogue-connect.sql`](2026-12-09-recalage-catalogue-connect.sql).
Elle désigne les objets par signature et par nom, jamais par OID. Elle
s'exécute dans une transaction `BEGIN READ ONLY` et a renvoyé
`lecture_seule = on`. Sa partie hors commentaires est celle exécutée sur le
staging. La sortie brute de cette lecture n'est pas conservée : la requête
versionnée permet de la rejouer, tant que le staging n'a pas changé. Résultat :

| Élément | Verrou du 16 octobre | Reconstruit le 9 décembre | Actuel = nouveau verrou |
| --- | --- | --- | --- |
| routines | `487105aa42c50a5127ad408d5b62a249` | identique (1 135 routines) | `dbd53600ca5b597db92bda7237845218` (1 221) |
| triggers | `3d6ef14ab83acb02a8ca0df3bc36231d` | identique (301 triggers) | `709edc8129a153cb20cd34b35815907f` (325) |
| columns | `b715fc97721c97f9a788b8cdc45a5e09` | identique (4 212 entrées) | `79d1a31741f690a651a66f1abce9f767` (4 424) |

Les trois valeurs actuelles viennent de cette lecture du staging. Le rapport
du run refusé ne publie aucune empreinte : seulement sa phase, son code de
refus et des indicateurs. Le
constructeur exact `catalogueSqlFixture()`, relancé à part, les redonne. Il
donne aussi :

- un helper de commission inchangé, `c736c66d76001b64ba425484f77c6ea2` ;
- `queuedRequests`, `activeCrons` et `runningCrons` à zéro ;
- `generationUrlAbsent` et `supportStagingExact` vrais.

Les comptes de contrôle de la requête trouvent chaque objet listé : 83 routines
ajoutées, 97 définitions remises, 24 triggers, 56 relations et 13 colonnes.

### Routines : 86 ajoutées, 97 redéfinies, une ACL modifiée

- **83 routines ajoutées**, toutes créées par des migrations versionnées
  postérieures au verrou. Ces migrations sont `20261017064942`,
  `20261018140952`, `20261018180050`, `20261029080849`, `20261030000100`,
  `20261108223500`, `20261109102500`, `20261109140000`, `20261116143942`,
  `20261124123500`, `20261124170000`, `20261125120000`, `20261126100000`,
  `20261126100100` et `20261128140100`.
- **3 routines du complément de recette honoraires STAGE.**
  `public.fn_demande_honoraires_recette` et
  `private.fn_honoraires_test_immutable` viennent de
  `scripts/ci/honoraires-staging-test.sql`.
  `private.fn_honoraires_test_reprise_unique` est une garde de reprise unique
  de cette recette, exécutable par son seul propriétaire, et n'est **pas
  versionnée** (voir les limites).
- **97 routines préexistantes redéfinies après le verrou.** La reconstruction
  remet leur définition du 16 octobre :
  - 91 définitions sont recalculées depuis les sources antérieures au verrou.
    Ce calcul rejoue les réécritures dynamiques de `20260712230000` (hôte des
    URL), `20260714011105` (fragments de `fn_email_factures_impayees`) et
    `20260714125948` (retrait AAL2).
  - 6 définitions de fonctions privées de crons Edge sont obtenues en inversant
    exactement les remplacements dynamiques de `20261018180050`. Leurs corps
    retombent sur les empreintes de garde de cette migration.
  - Les 17 empreintes de définition gardées par `20261029080849` concordent.
    Cette migration garde aussi `fn_calculer_tous_documents_valides(uuid)` et
    `fn_documents_ok_pour_mission(uuid,text)`, mais dans leur état d'après
    `20261019113000`, elle-même postérieure au verrou. Ces deux gardes ne
    décrivent donc pas l'état du 16 octobre, et c'est attendu.
  - Ces routines sont redéfinies par 21 migrations versionnées :
    `20261017064942`, `20261017165819`, `20261017191635`, `20261018140952`,
    `20261018180050`, `20261019100000`, `20261019113000`, `20261029080849`,
    `20261102040000`, `20261102204820`, `20261102205212`, `20261102205808`,
    `20261102210943`, `20261108223500`, `20261109010957`, `20261109102500`,
    `20261118152150`, `20261126100000`, `20261126100100`, `20261127100000` et
    `20261128140100`.
- **Une ACL modifiée** : `fn_generer_facture(uuid)` perd EXECUTE pour
  `authenticated` (`20261109020404`).

Aucune routine n'est supprimée ni renommée, et aucun autre droit ne change.
Les propriétaires ne figurent pas à part dans l'empreinte des routines : ils
n'y apparaissent qu'à travers les ACL. L'absence de changement de propriétaire
n'est donc établie qu'à travers elles, et seulement pour les routines dont
l'ACL n'est pas vide.

### Triggers : 24 ajoutés, aucun modifié ni retiré

- **18 triggers viennent des migrations versionnées** :
  - `20261017064942` : émission de paiement commission ;
  - `20261018140952` : 7 triggers d'imputation des avoirs ;
  - `20261029080849` : 5 triggers internat ;
  - `20261125120000` : 2 triggers de taux minimum salarié ;
  - `20261126100000` : 3 triggers de revue store.
- **2 triggers viennent de la recette honoraires STAGE** :
  `honoraires_test_immutable`, versionné, et `honoraires_test_reprise_unique`,
  non versionné.
- **4 triggers viennent de Storage**, sur `storage.buckets` : migrations
  Supabase `0074-unlock-object-versioning` et `0079-lifecycle-writer-coordination`,
  exécutées le 8 décembre à 22:05 UTC d'après `storage.migrations`.

### Colonnes : 56 relations et 13 colonnes ajoutées, un index retiré

La projection compte aussi les colonnes d'index et de séquence.

- **56 relations nouvelles**, avec leurs index :
  - 41 viennent des migrations versionnées : unique d'événement des emails de
    facturation, avoirs commission, demandes de facturation honoraires,
    qualifications médicales et internat, agents de croissance, revue store,
    purges RGPD de stockage ;
  - 5 viennent de la recette honoraires STAGE : la table des capacités, sa clé
    et `honoraires_test_one_active` sont versionnées, mais pas les index
    `honoraires_test_mission_reserved` et
    `honoraires_test_mission_single_successor` ;
  - 1 vient d'Auth : l'index `one_time_tokens_link_token_hash_hash_idx` ;
  - 9 viennent de Storage, migrations `0076` à `0081`.
- **13 colonnes ajoutées à des tables existantes** :
  - `facturation_email_livraisons.evenement` (`20261017064942`) ;
  - trois colonnes de `factures` (`20261018140952`) ;
  - trois colonnes de `missions` et une de `soignants` (`20261029080849`) ;
  - `prospects_etablissements.email_provenance` (`20261124170000`) ;
  - quatre colonnes Auth, ajoutées par les versions GoTrue `20260911120000`
    (`link_token_hash`), `20261030120000` (`dedicated_scope`) et
    `20261116120000` (`client_auth_method`, `client_assertion_audience`).
- **Un index retiré** : l'unique `(famille, document_id, destinataire_id)` de
  `facturation_email_livraisons`, avec son nom par défaut PostgreSQL. Il est
  supprimé par `20261017064942` et remplacé par
  `facturation_email_evenement_unique`.

Aucune colonne existante ne change de type, de contrainte NOT NULL ou de
valeur par défaut.

La version GoTrue `20260911120000` est antérieure au verrou par sa date, mais
sa colonne et son index n'existaient pas le 16 octobre :

- la reconstruction ne retombe sur `b715fc97…` que sans eux ;
- l'index porte un OID postérieur à ceux créés par `20261109140000`.

Elle a donc été appliquée au staging après le verrou. Le registre Auth ne date
pas ses applications.

### Nouveaux verrous et limites

`REVIEWED_CATALOGUE` devient :

- routines `dbd53600ca5b597db92bda7237845218` ;
- triggers `709edc8129a153cb20cd34b35815907f` ;
- colonnes `79d1a31741f690a651a66f1abce9f767`.

Le 10 décembre, l'empreinte des routines devient d'abord
`55bdaa1c5c92cef47b419a183b709bfe` (« Recalage du 10 décembre 2026 »). Le même
jour, après deux autres bootstraps, les routines passent à
`df8960642e8e076993ef69cdf3bc127c` et les triggers à
`db77cfc764c59df58acedfca716b6dca` (« Second recalage du 10 décembre 2026 »).
L'empreinte des colonnes n'a pas changé.

L'assistant PR1063 `paiements-staging-installed.mjs` partageait ce verrou : son
test l'exigeait égal à celui du témoin seed. Il ne s'appliquait qu'à une PR
qui ajoute exactement les sept migrations PR1063, et son contrôle du registre
(base et sept versions seulement) ne pouvait plus réussir.

**Mise à jour du 10 décembre 2026.** Le fait est établi : ces sept migrations
sont dans main, aucune PR ne peut plus les ajouter, et l'étape imprimait
« unrecognized » sans lire le staging (par exemple run `46143944224` du
28 novembre). L'assistant est réécrit. Il ne porte plus ce verrou de catalogue,
qui reste celui du seul témoin seed. Il vérifie, avant tout bootstrap, que les
sept versions sont au registre du staging avec des statements identiques aux
sources, et publie `PAIEMENTS_INSTALLED_OK` ou un code fixe suivi de l'état de
chaque version.

Les limites :

- La reconstruction prouve qu'aucun objet hors des listes ci-dessus n'a
  changé, dans le périmètre des trois empreintes : routines de `public` et
  `private`, triggers et colonnes de `public`, `private`, `auth` et `storage`.
  Les policies, les droits sur les tables et les définitions de vues n'y sont
  pas.
- Elle ne vérifie pas le contenu actuel des objets ajoutés ou redéfinis,
  puisqu'elle retire les premiers et remplace l'empreinte de définition des
  seconds : leur **provenance** est tracée, pas leur contenu. L'ACL actuelle
  des 97 routines redéfinies reste, elle, vérifiée. Une modification manuelle
  de l'un de ces objets sur le staging, faite avant le 9 décembre, serait
  figée par le nouveau verrou.
- Le garde de reprise de la recette honoraires du 20 octobre n'est pas
  versionné : une fonction, un trigger et deux index. Il faut soit le versionner
  dans `scripts/ci/honoraires-staging-test.sql`, soit le retirer du staging par
  un chemin revu. Rien n'est fait ici, puisque rien ne doit être écrit sur le
  staging. Suite du 10 décembre : sa définition n'est lisible ni dans le dépôt,
  ni dans son historique, ni dans une PR, ni dans un journal ; la requête de
  lecture et la procédure sont dans `docs/recette-honoraires-staging-test.md`,
  section « Écart connu : garde de reprise non versionnée ».
- Ces verrous décrivent le staging lu le 9 décembre. La prochaine migration
  appliquée au staging, à commencer par `20261128150000`, sera de nouveau
  refusée jusqu'à une nouvelle revue. C'est arrivé le 10 décembre : voir
  « Recalage du 10 décembre 2026 ».
- Le témoin a tourné en CI avec ce verrou sur la tête `9ee8c942a` de la
  PR #1213 : étape « Connect — seed exact sous SAVEPOINT et ROLLBACK puis
  relecture » verte (run `48226785893`, 9 décembre, 04:13 UTC). Ni cette
  lecture ni ce run ne prouvent une recette frontend ou un paiement Stripe
  TEST.

### Refus lisible du préflight (10 décembre 2026)

`STAGING_PREFLIGHT_REFUSED` couvrait à lui seul les trois empreintes, les
canaux fermés et la cohorte vide : le refus du 9 décembre ne disait pas ce qui
avait bougé. Il porte désormais un diagnostic, dans le rapport JSON, en
annotation d'erreur et au résumé du job :

```
STAGING_PREFLIGHT_REFUSED {"phase":"preflight","refus":{"triggers":"<md5 lu>","columns":"<md5 lu>"}}
```

Les clés sont des noms fixes du script (`routines`, `triggers`, `columns`,
`authInsertTriggers`, `queuedRequests`, `activeCrons`, `runningCrons`,
`generationUrlAbsent`, `supportStagingExact`, `externalNotifications`,
`emailQueue`, `externalQueues`, `cohort`). Une valeur lue n'est publiée que sous
une forme fixe : empreinte md5 du catalogue, compteur ou booléen ; toute autre
forme est remplacée par `<non publiable>`. Les empreintes des notifications et
des files, qui résument des lignes, ne sont jamais publiées : seule leur forme
est jugée (`FORME`). Le contrôle de forme est un peu plus strict qu'avant : une
de ces trois valeurs rendue sous forme de tableau est refusée même si elle
contient une empreinte. La requête du témoin ne rend jamais cette forme.

Le verrou ne change pas. Lire l'empreinte dans le journal ne dispense pas de la
revue : une empreinte ne dit pas quels objets ont été ajoutés ni d'où ils
viennent. L'inventaire des autres épinglages et de ce qu'une restauration
casse est dans `docs/recettes/2026-12-10-epinglages-gardes-staging.md`.


## Recalage du 10 décembre 2026

Premier refus lu avec son diagnostic. Sur la PR #1222 (run `48540988544`,
12:30 UTC), le témoin a refusé au préflight, sans rien tenter :

```
STAGING_PREFLIGHT_REFUSED {"phase":"preflight","refus":{"routines":"55bdaa1c5c92cef47b419a183b709bfe"}}
```

Seule l'empreinte des routines est refusée. Les triggers, les colonnes, les
canaux fermés et la cohorte vide sont conformes.

### Ce qui a changé

La migration de main `20261128150000_borner_notifications_et_classement.sql` a
été appliquée au staging à 12:12 UTC, par l'étape « Synchroniser le schéma main
vers le staging » du job SQL de la PR #1223 (run `48535746682`). Le journal de
cette étape compte 264 migrations de base dont 263 appliquées, puis applique
celle-là et aucune autre. C'est le bootstrap normal d'une PR qui porte une
migration : le staging rattrape main avant le test sous rollback. La migration
propre à cette PR n'est pas persistée.

Cette migration change quatre routines de `public`. Elle ne crée ni ne modifie
aucun trigger, aucune table, aucune colonne :

| Routine | Changement |
| --- | --- |
| `fn_creer_notification(uuid,text,text,text,text,text,text,uuid)` | droits seulement : EXECUTE retiré à PUBLIC, `anon` et `authenticated` ; corps inchangé |
| `fn_alerter_pool_urgence(uuid)` | ajoutée |
| `fn_admin_relancer_mandat_facturation(uuid)` | ajoutée |
| `fn_top_soignants(text,integer)` | supprimée puis recréée : type de retour, corps et droits |

Effet sur le seed : aucun. Aucun trigger ne change, et aucun corps appelé par
un trigger ne change. `fn_creer_notification` garde son corps ; ses appelants
sont des fonctions `SECURITY DEFINER` du propriétaire, que le retrait des
droits ne touche pas (la migration le vérifie avant de s'appliquer). Les trois
autres sont des RPC appelées par les clients : ni le seed ni les scripts du
témoin ne les appellent.

### Méthode : la chaîne des journaux

Le staging n'est lu ici que par les jobs de CI. Rien n'y a été lu ni écrit à la
main.

| Heure (UTC) | Job | Ce qu'il établit |
| --- | --- | --- |
| 11:51 | #1222, run `48533938849` | témoin vert : les trois empreintes sont celles du verrou du 9 décembre |
| 12:12 | #1223, run `48535746682` | applique `20261128150000` et rien d'autre ; le préflight de la migration (corps d'origine des fonctions touchées) et sa post-condition (corps installés, droits, inventaire) passent |
| 12:17 | une autre PR, run `48539143084` | job SQL sans synchronisation |
| 12:30 | #1222, run `48540988544` | témoin refusé : routines `55bdaa1c…`, tout le reste conforme |

Entre 11:51 et 12:30, aucun autre job de `validate-pr` n'a synchronisé le
staging. Les autres workflows qui ont tourné dans l'intervalle n'y écrivent pas
de fonction : `staging-comptes` n'y écrit que des données de comptes, et les
autres n'ont pas d'accès au staging.

`REVIEWED_CATALOGUE.routines` devient `55bdaa1c5c92cef47b419a183b709bfe`, la
valeur lue dans le journal de 12:30. Les triggers et les colonnes ne changent
pas. Le résultat du témoin avec ce verrou se lit dans l'étape « Connect — seed
exact sous SAVEPOINT et ROLLBACK puis relecture » de la PR #1222 ; il est
reporté dans sa description.

### Limites

- Ce n'est pas la reconstruction du 9 décembre. La chaîne établit qu'un seul
  écrivain automatisé est passé entre deux lectures du témoin. Elle n'exclut
  pas une modification faite à la main sur une fonction de `public` ou de
  `private` pendant ces 39 minutes : elle serait figée par le nouveau verrou.
  Une reconstruction demanderait l'ancienne liste de droits de deux fonctions
  et l'ancienne définition de `fn_top_soignants`, que le staging ne porte plus.
- L'empreinte ne dit rien du contenu des quatre routines. Il est attesté par
  la post-condition de la migration, pas par cette revue.
- L'empreinte des routines change à chaque migration qui ajoute, redéfinit ou
  change les droits d'une fonction de `public` ou de `private`. Le témoin ne
  tourne que sur les PR qui touchent ses fichiers : entre deux, le verrou se
  périme sans que rien ne le signale. La prochaine PR qui les touche après une
  telle migration devra refaire cette revue. Le diagnostic dit laquelle des
  trois empreintes a bougé ; la migration appliquée se lit dans le journal de
  l'étape « Synchroniser le schéma main vers le staging » qui a précédé.


## Second recalage du 10 décembre 2026

Sur la PR #1222 (run `48600831120`, job `149346392317`, tête `97d6040ff`,
17:15 UTC), le témoin a de nouveau refusé au préflight, sans rien tenter :

```
STAGING_PREFLIGHT_REFUSED {"phase":"preflight","refus":{"routines":"df8960642e8e076993ef69cdf3bc127c","triggers":"db77cfc764c59df58acedfca716b6dca"}}
```

Les routines et les triggers sont refusés. Les colonnes, les canaux fermés et
la cohorte vide sont conformes. Même méthode que le premier recalage du jour :
la chaîne des journaux entre deux lectures du témoin, sans lecture du staging à
la main.

### Ce qui a changé

Quatre migrations ont été mergées sur main ce jour-là après le premier
recalage. Trois seulement ont atteint le staging avant le refus :

| Migration (PR) | Appliquée au staging | Routines (`public`) | Triggers | Colonnes |
| --- | --- | --- | --- | --- |
| `20261210110000_notifications_depot_contrat_et_relance_facture` (#1223) | 14:27 UTC | 2 ajoutées : `dec_notifier_depot_contrat_travail()` (EXECUTE accordé à `service_role` seul, propriétaire mis à part) et `fn_admin_notifier_relance_facture(uuid)` (EXECUTE à `authenticated` et `service_role`) ; `fn_creer_notification` non modifiée (corps vérifié au préflight, aucun droit changé) | 1 ajouté : `trg_notifier_depot_contrat_travail`, AFTER INSERT sur `public.contrats_travail_missions` | aucune ; la contrainte `notifications_type_check` change, elle n'entre pas dans l'empreinte |
| `20261210200000_contrat_service_v101_assiette_commission` (#1225) | 16:24 UTC | 1 redéfinie : `fn_signer_contrat_service(text,text,text,text,text)`, droits réaffirmés par la migration (REVOKE sur PUBLIC et `anon`, GRANT à `authenticated` et `service_role`) ; sa post-condition contrôle `anon`, `authenticated` et PUBLIC, pas l'ACL exacte du staging | aucun | aucune |
| `20261210200100_article_aide_commission_assiette` (#1225) | 16:24 UTC | aucune (données seulement ; sur le staging, article absent : rien n'est écrit) | aucun | aucune |
| `20261210210000_commission_mission_sans_plafond_generique` (#1227) | **non appliquée** | (3 redéfinitions, hors de ce verrou) | aucun | aucune |

Aucune routine de `private` n'est créée ni redéfinie : les migrations n'y
écrivent que des lignes (`private.security_definer_inventory`). Aucune migration
ne crée de table, n'ajoute, ne modifie ni ne supprime de colonne ou de valeur
par défaut : c'est cohérent avec l'empreinte des colonnes, non refusée.
L'empreinte des triggers ne lit que la définition et l'état d'activation des
triggers : redéfinir une fonction appelée par un trigger ne la change pas. Le
seul trigger ajouté explique donc à lui seul ce refus.

`20261210210000` a été mergée à 16:59 UTC. Les deux jobs SQL qui ont tourné
ensuite, avant le refus (runs `48599925954` et `48600227531`, PR #1226), ne
portaient pas de migration : leur étape de synchronisation est sautée. Le
verrou posé ici ne la contient donc pas. Le premier bootstrap qui l'appliquera
périmera de nouveau l'empreinte des routines (trois fonctions de `public`
redéfinies, aucun trigger créé ni modifié, aucune colonne).

Effet sur le seed : aucun attendu. Le trigger ajouté ne se déclenche qu'à
l'insertion d'un contrat de travail de mission ; le seed n'en insère pas. Les
deux nouvelles fonctions et `fn_signer_contrat_service` ne sont appelées ni par
le seed ni par les scripts du témoin.

### Méthode : la chaîne des journaux

| Heure (UTC) | Job | Ce qu'il établit |
| --- | --- | --- |
| 12:59 | #1222, run `48549212459`, job `149161380525` (tête `dd1dc44f0`) | témoin vert (`success: true`, phase `complete`) avec le verrou `55bdaa1c…` / `709edc81…` / `79d1a317…` |
| 13:12 | #1217, run `48552937854` | sans migration : synchronisation sautée |
| 14:16 | #1221, run `48565518259` | sans migration : synchronisation sautée |
| 14:27 | #1225, run `48565835062`, job `149220206154` (main `969cc401f`) | « 265 migrations de base, 264 appliquées » ; applique `20261210110000` et rien d'autre |
| 14:37 | #1226, run `48569227159` | sans migration : synchronisation sautée |
| 15:09 | #1218, run `48576582418` | sans migration : synchronisation sautée |
| 15:17 | #1227, run `48578364155`, job `149264923325` (main `52eb3714a`) | « 265 de base, 265 appliquées », « Remote database is up to date » ; la transaction de la PR échoue (HTTP 400) : rien n'est persisté |
| 15:32 | #1227, run `48581590566`, job `149276510663` (main `52eb3714a`) | à jour, rien appliqué ; migration de la PR sous ROLLBACK |
| 15:46 | #1225, run `48584340756`, job `149286412652` (main `7fadbac39`) | à jour, rien appliqué ; migrations de la PR sous ROLLBACK |
| 16:24 | #1227, run `48592157165`, job `149314746591` (main `21519add6`) | « 267 de base, 265 appliquées » ; applique `20261210200000` puis `20261210200100` et rien d'autre |
| 17:05 | #1226, run `48599925954` | sans migration : synchronisation sautée |
| 17:12 | #1226, run `48600227531` | sans migration : synchronisation sautée |
| 17:15 | #1222, run `48600831120`, job `149346392317` (tête `97d6040ff`) | témoin refusé : routines `df896064…`, triggers `db77cfc7…` ; le reste conforme |

Les migrations propres à une PR passent dans une seule requête
`BEGIN … ROLLBACK` : celles de #1225 et #1227 n'ont pas été persistées par leurs
propres jobs. Entre 12:59 et 17:15, aucun autre job de `validate-pr` n'a
synchronisé le staging. Parmi les autres workflows qui ont accès au staging, deux
seulement ont tourné dans l'intervalle : `staging-comptes`, qui n'y écrit que
des données de comptes (aucun DDL dans ses scripts), et
`signature-sms-staging`, qui simule Auth et RPC sans aucun identifiant du
staging. `deploy-supabase` (quatre exécutions) déploie la production, pas le
staging.

`REVIEWED_CATALOGUE.routines` devient `df8960642e8e076993ef69cdf3bc127c` et
`REVIEWED_CATALOGUE.triggers` devient `db77cfc764c59df58acedfca716b6dca`, les
valeurs lues dans le journal de 17:15. Les colonnes ne changent pas.

### Limites

- Comme le premier recalage du jour, ce n'est pas une reconstruction. La
  chaîne établit que deux écrivains automatisés sont passés entre deux lectures
  du témoin, et ce qu'ils ont appliqué. Elle n'exclut pas une modification
  faite à la main sur une fonction de `public` ou de `private`, ou sur un
  trigger, pendant ces quatre heures et quart : elle serait figée par le
  nouveau verrou. Elle n'exclut pas non plus une mise à jour d'Auth ou de
  Storage par Supabase qui ajouterait un trigger dans ces schémas ; l'empreinte
  des colonnes, inchangée, rend ce cas peu probable sans l'exclure.
- Les empreintes ne sont pas reproduites hors du staging. Elles portent sur
  tout son catalogue (plus de 1 200 routines avec leurs droits, triggers
  d'`auth` et de `storage`, supplément honoraires STAGE), dont aucune copie
  locale n'existe ; le dump épinglé du dépôt vient de la production, qui a
  d'autres routines. Un banc local établirait la liste des objets changés par
  les migrations, pas ces md5.
- L'empreinte ne dit rien du contenu des routines et du trigger ajoutés. Il est
  attesté par les post-conditions des migrations (corps, droits, inventaire
  `SECURITY DEFINER`, présence du trigger), qui ont passé, pas par cette revue.
- Le verrou est périssable à court terme : `20261210210000` est sur main et
  sera appliquée au staging par le prochain bootstrap d'une PR qui porte une
  migration. Le témoin refusera alors les routines seules. La revue suivante
  partira de ce tableau : trois redéfinitions attendues
  (`fn_calculer_financier_mission()`, `dec_calculer_commission()`,
  `fn_trg_escrow_creer_a_confirmation()`), aucun trigger créé ni modifié,
  aucune colonne. Ces trois fonctions sont les corps de triggers de
  `missions` (`zzzz_calculer_financier`, `dec_mission_zz_commission`,
  `trg_escrow_creer_a_confirmation`), et le seed insère puis met à jour une
  mission (`scripts/ci/connect-test-fixture-prepare.sql`) : l'effet sur le
  seed devra être établi par cette revue, il ne peut pas être présumé nul.
