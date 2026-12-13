# Décision Android (lot 7, 08/12/2026)

Point de revue prévu par `docs/PLAN_APP_NATIVE_SWIFT.md` §7 : à la fin du lot 7, go/no-go entre trois
options (Kotlin jumeau de JoleneCore, maintien durable de la coquille Capacitor, Kotlin limité au
pointage terrain).

**Décision : maintien de la coquille Capacitor sur Android, sans chantier Kotlin, jusqu'au premier
seuil de réexamen du §5.** Décision prise par Claude sur délégation explicite de la fondatrice du
08/11/2026. C'est un choix technique et produit : aucune règle juridique exposée à l'utilisateur n'est
créée ou modifiée (hors HARD STOP n°4).

## 1. Données d'usage

Usage Android très faible, mesuré en production le 08/12/2026 (tokens push par plateforme, audits de
connexion, missions ouvertes) ; chiffres conservés hors du dépôt, qui est public. Deux constats
qualitatifs suffisent à la décision :

- l'usage de l'app native Android est très faible, et le nombre de tokens push Android ne reflète
  pas un nombre d'utilisateurs (un compte peut en porter plusieurs) ;
- le pointage terrain sur Android, seul cas d'usage qui justifierait du natif (pointage GPS et QR sur
  place, plan §9), reste marginal à cette date.

## 2. État réel de la coquille Android : front figé à chaque version Google Play

- La coquille embarque le build web : `capacitor.config.ts` sert `webDir: 'dist'`, sans `server.url`
  distant (la ligne `url` n'existe qu'en commentaire, pour le développement local). La 1.0.8 (25)
  publiée sur Google Play exécute donc le front de son commit source, `aafc749be` du 25/11/2026 (tags
  `mobile-native-source-android-25` et `mobile-native-android-25`).
- **Aucune mise à jour OTA n'a jamais été publiée** : le dépôt n'a aucune release GitHub, alors que le
  client lit les archives signées sous `releases/download/` (`src/lib/mobileUpdates.ts`).
- **Le planificateur refuse toute OTA depuis le 25/11/2026, pas depuis le lot 7.** Le mode `ota` de
  `scripts/mobile/delivery-plan.mjs` part de la base `mobile-native-android-N` (N = `versionCode` de
  `config/mobile-release.json`). Dans l'ordre du code : il rend `none` sans soumission Google Play
  consignée pour ce N ; il refuse en erreur un N de 24 ou moins, runtime partagé avec la coquille iOS
  1.0.7 (`exigerOtaAndroidSeul`, sans objet depuis la 1.0.8) ; il rend `none` si le commit lancé n'est
  pas le merge d'une PR étiquetée `mobile:ota`. Il refuse ensuite, en erreur, dès qu'une de ces trois
  conditions est vraie depuis la base :
  1. **chemin natif, de configuration ou de dépendance modifié** : `ios`, `ios-native`, `android`,
     `package.json`, `package-lock.json`, `capacitor.config.ts`, `config`, `vite.config.ts`,
     `scripts/mobile` ;
  2. **fichier modifié hors du front** : hors de `src/`, `public/`, `tests/`, `e2e/`, `docs/` (par
     exemple `supabase/`, `.github/`, `fastlane/`, `scripts/`), ou dont le chemin contient `auth`,
     `inscription`, `connexion`, `consent`, `cgu`, `legal`, `payment`, `paiement`, `escrow`, `stripe`,
     `sepa`, `mobileUpdates` ou `NativeUpdateReady` (casse ignorée) ;
  3. **commit sans revue OTA** : un commit de premier parent qui touche `src/` ou `public/` sans être le
     merge d'une PR étiquetée `mobile:ota`.

  Depuis `mobile-native-android-25`, les trois sont vraies : les conditions 1 et 2 dès le premier
  commit de `main` après la 1.0.8, #1185 (25/11/2026), qui touche `ios-native/` et `.github/` ; la
  condition 3 depuis #1188, quatrième commit de premier parent, le même jour, qui touche `src/` sans
  l'étiquette. Le lot 7 n'a ajouté que des chemins à la
  condition 1 (`ios/`, `package.json`, `package-lock.json`, `capacitor.config.ts`). Avec la condition 2,
  une seule évolution serveur ou CI mergée après la base suffit à bloquer toute OTA jusqu'à la version
  Google Play suivante.
- Conséquence : les utilisateurs Android gardent le front du 25/11 face au serveur à jour, jusqu'à la
  1.0.9 (26), préparée le 08/12/2026. Une évolution qui touche à la fois le serveur et `src/` (par
  exemple #1206) n'atteint Android qu'au prochain build Google Play ; la compatibilité de l'ancien front
  avec le nouveau serveur se vérifie parcours par parcours (inventaire ci-dessous).

### Inventaire : front de la 1.0.8 face au serveur du 08/12/2026

Méthode : appels du front au tag `mobile-native-android-25` (`src/` hors tests : RPC, tables en
lecture et en écriture, fonctions edge, stockage), comparés au diff `supabase/` depuis ce tag (huit
migrations du 25/11 au 28/11, toutes enregistrées en production, aucune autre depuis) et relus en
lecture seule sur la production le 08/12/2026 (`has_function_privilege`, `has_table_privilege`,
`has_column_privilege`, `pg_get_function_result`, déclencheurs, fonctions edge actives). Seuls les
fichiers du front modifiés depuis le tag peuvent se comporter autrement que le site actuel ; les autres
sont identiques sur `main`.

| Parcours | Appel de la 1.0.8 | Changement serveur | Effet sur la 1.0.8 | Classement |
|---|---|---|---|---|
| Établissement : « Alerter le pool d'urgence » (`DetailMission`) | `fn_creer_notification`, une par soignant | EXECUTE retiré à `authenticated` (#1206, migration `20261128150000`) ; lu en production : `has_function_privilege('authenticated', …)` faux | refus non lu par l'écran, qui affiche « N soignants alertés » ; e-mail et SMS partent encore. Le pool a déjà reçu la notification dans l'application de `trg_auto_notify_mission_urgente`, à la création de la mission urgente, à son passage en urgence ou à sa réouverture ; il ne manque que celle des soignants que ce déclencheur n'avait pas atteints (entrés dans le pool ou devenus éligibles depuis, déjà candidats, ou écartés par une mission assignée qui chevauche) : `fn_alerter_pool_urgence` (1.0.9) ne notifie qu'eux. Le bouton n'envoie de push dans aucune des deux versions | dégradé |
| Établissement : publication ou modification d'une mission salariée ou TOUS (`FormulaireMission`) | `fn_creer_mission_multi_jours_v4`, `fn_modifier_mission_etablissement_v5` | verrou différé du taux horaire minimal (#1188, migration `20261125120000`) ; le champ de la 1.0.8 accepte un taux sous ce plancher | mission non enregistrée, message du serveur affiché tel quel ; aucun état incohérent | dégradé |
| Administration : relance du mandat de facturation (`AdminMandatsFacturation`) | `fn_creer_notification` | même retrait | e-mail envoyé, notification absente, l'écran affiche un envoi partiel | dégradé (administrateur) |
| Soignant et établissement : contestation d'une présence (`PanneauContestation`) | `fn_creer_notification` après `fn_ouvrir_litige_rate_limited` | même retrait | refus ignoré ; l'autre partie reste notifiée par `trg_notifier_creation_litige` (présent, actif) ; seule la notification en double disparaît | sans effet |
| Soignant : classement (`ClassementSoignants`) | `fn_top_soignants` | type de retour changé (#1206) : ni identifiant ni nombre d'évaluations, nom réduit à l'initiale | la page ne lit que les colonnes restantes, le rang est calculé côté client ; même affichage que le site | sans effet |
| Missions de revue des stores et cohorte de test (#1198) ; suppression du compte soignant (#1200, #1207) | missions, `delete-account` | politique RESTRICTIVE limitée à `REVUE_STORE`, corps de fonctions serveur | rien ne change pour un compte réel ; code du front identique à `main` | sans effet |

Le reste : toutes les autres RPC appelées existent et restent exécutables par `authenticated` ; le
schéma de production n'a retiré ni colonne ni droit de table depuis le tag (diff de
`supabase/schema/public.sql`) ; les fonctions edge appelées sont actives ; les compartiments de stockage
existent. Les textes de la 1.0.8 gardent les mentions remplacées par #1188 (signature électronique,
article de la DPAE, minimum du champ de taux) : pas un appel refusé, corrigé par la 1.0.9.

Refus antérieurs à la 1.0.8, identiques sur le site actuel : `fn_calculer_bfa_safe` (`WidgetBFA`, non
monté), `fn_admission_otp_signature_recette` (staging seul), `qr_codes_mission` (`QRPointageEtab`, non
monté), `calendar_events_sync` (page non routée), sans effet ; et l'écriture directe dans
`notifications` (aucun droit INSERT pour `authenticated`) de `BlocContratTravailMission` (dépôt du
contrat de travail : le soignant ne reçoit pas la notification dans l'application, l'e-mail part) et
d'`AdminImpayees` (relance d'impayé : envoi affiché partiel). Ces deux derniers parcours étaient cassés
sur le site comme dans l'app. Corrigés le 10 décembre 2026 (B9, migration
`20261210110000_notifications_depot_contrat_et_relance_facture`) : le dépôt du contrat notifie le soignant
par un déclencheur serveur (`trg_notifier_depot_contrat_travail`, sans mise à jour de l'app), la relance
passe par `fn_admin_notifier_relance_facture` ; aucun client n'insère plus dans `notifications`.

### Inventaire : front de la 1.0.9 face au serveur du 10/12/2026

La 1.0.9 (26), publiée sur Google Play le 10/12/2026, exécute le front de `546828adb` (tags
`mobile-native-source-android-26` et `mobile-native-android-26`). Méthode, la même que pour la 1.0.8 :
appels du front au tag comparés au diff `supabase/` depuis ce tag (quatre migrations du 10/12/2026,
`20261210110000`, `20261210200000`, `20261210200100` et `20261210210000`, toutes enregistrées en
production, aucune autre) et relus en lecture seule sur la production le 10/12/2026
(`schema_migrations`, `has_function_privilege`, `has_table_privilege`, corps des fonctions,
déclencheurs, contrainte `notifications_type_check`). Le diff de `supabase/schema/public.sql` depuis le
tag n'ajoute que des objets : aucune colonne, aucune fonction ni aucun droit retiré.

| Parcours | Appel de la 1.0.9 | Changement serveur | Effet sur la 1.0.9 | Classement |
|---|---|---|---|---|
| Établissement : signature du contrat de service (`ActiverEtablissement`, `/etablissement/activer`) | `fn_signer_contrat_service` avec `p_version: 'v1.0'` | migration `20261210200000` (#1225) : seule `v1.0.1` est acceptée ; `v1.0` reçoit `CONTRAT_VERSION_PERIMEE` ; production : refus présent dans le corps, EXECUTE accordé à `authenticated` | signature **refusée** ; l'écran affiche tel quel « Cette version du contrat n'est plus proposée. Rechargez la page ; depuis l'application Android, signez le contrat sur jolene.app. » Aucune ligne de signature ; l'image de signature, envoyée avant l'appel, reste dans le stockage comme à tout refus. Recharger ne change rien dans l'app (front embarqué) : seule la signature sur le site aboutit | cassé dans l'app, contournement sur le site |
| Établissement : dépôt du contrat de travail (`BlocContratTravailMission`) | insertion directe dans `notifications` (type `CONTRAT_GENERE`), erreur non lue | migration `20261210110000` (#1223) : déclencheur `trg_notifier_depot_contrat_travail` (AFTER INSERT sur `contrats_travail_missions`) ; production : déclencheur actif, type `CONTRAT_TRAVAIL_DEPOSE` admis, INSERT toujours refusé à `authenticated` | l'insertion du front échoue toujours en silence ; le soignant reçoit désormais la notification du serveur, quel que soit le client. L'écran n'annonce pas l'échec éventuel de l'e-mail (correction du front de #1223) | corrigé par le serveur |
| Administration : relance d'une facture impayée (`AdminImpayees`) | insertion directe dans `notifications` | RPC `fn_admin_notifier_relance_facture` (#1223), non appelée par la 1.0.9 | inchangé : notification absente, envoi affiché partiel | dégradé (administrateur), inchangé |
| Établissement : estimation des frais avant publication (`FormulaireMission`, `ModalRecapMission`) | calcul local « taux × durée » | commission des missions non terminées sans plafond générique (#1227, migration `20261210210000`, déclencheurs seulement) ; estimation du site alignée sur le serveur (#1226, front seul) | l'estimation affichée avant publication reste celle d'avant #1226 : sans majorations, indemnité de fin de mission ni indemnité de congés payés pour une mission salariée, donc en dessous du montant calculé par le serveur dès qu'il y en a ; publication non bloquée, montants enregistrés calculés par le serveur | dégradé (affichage) |
| Soignant : carte mission (Explorer, liste) | requête sans les montants de majoration | aucun (#1226, front seul) | pas de badge de majorations, comme avant | sans effet (fonction absente) |
| Tous : politique de confidentialité (`PageConfidentialite`) | page embarquée | texte mis à jour par #1218 (front seul) | l'app affiche l'ancien article 5 (« Documents professionnels », 5 ans) | texte périmé |
| Établissement : texte du contrat de service affiché | `CONTRAT_SERVICE_TEXTE` v1.0 embarqué | v1.0.1 (#1225) | ancien § 4.3 et § 4.4 affichés ; la signature étant refusée, aucun établissement ne signe ce texte depuis l'app | texte périmé, sans signature possible |
| Fonctions edge appelées avec un jeton utilisateur ou la clé publique (inscription, vérifications, e-mails) | `supabase.functions.invoke` | #1217 : lecture des clés par un assistant, appel de service prouvé par une clé secrète (`apikey` ou Bearer) | chemin utilisateur et clé publique inchangés à la lecture du diff (`register-soignant`, `verify-rpps`, `send-email` relus) ; aucun appel réel | sans effet attendu, non recetté |
| Commission des missions ouvertes, escrow, litiges salariés | aucun appel direct (déclencheurs) | #1227 | mêmes montants pour tous les clients, calculés par le serveur | sans effet propre à l'app |

Décision du 10/12/2026 (#1225) : le refus de `v1.0` est volontaire. Accepter `v1.0` lierait la preuve à
l'empreinte du texte du 14/07 alors que la 1.0.9 affiche celui du 04/08 (dérive corrigée par cette
migration), et ferait d'un établissement réel le premier signataire du § 4.3 que la v1.0.1 corrige. Les
signatures existantes en production sont toutes en `v1.0`, ni modifiées ni révoquées. Aucune OTA ne
peut porter le correctif : le diff touche `supabase/` (condition 2 ci-dessus). Les autres parcours de
l'app ne dépendent que du drapeau `contrat_service_signe`, inchangé. Suite : Android 1.0.10 (27),
préparée le 10/12/2026, envoyée à Google Play le 10/12/2026 à 22:26 UTC (run `mobile-delivery` 48660944123), état
publié relu le 11/12/2026 à 06:29 UTC (run `mobile-store-status` 48728694119 ; date de publication par Google non connue), qui embarque le front de `main` (texte et version v1.0.1, estimation des frais,
badge de majorations, politique de confidentialité). Détail : `docs/recettes/2026-12-10-contrat-service-v101.md`.

### Inventaire : front de la 1.0.10 face au serveur du 13/12/2026

La 1.0.10 (27) exécute le front de `c4a848244` (tags `mobile-native-source-android-27` et
`mobile-native-android-27`). Méthode, la même : appels du front au tag (`src/` hors tests) comparés au diff
`supabase/` depuis ce tag. Huit migrations du 12/12/2026 (`20261212120000` à `20261212123000`, #1236 ;
`20261212130000` à `20261212131500`, #1239) et trois fonctions Edge (`send-email`, `send-push`, `admin-invoke`,
#1240 et #1242). Le diff de `supabase/schema/public.sql` (re-baseline #1243) n'ajoute que trois fonctions de
déclencheur, quatre déclencheurs et leurs droits, et élargit `contrats_mission_statut_check` à
`RUPTURE_SOIGNANT` et `RUPTURE_ETAB` : aucune colonne, fonction ni aucun droit retiré, aucune signature de RPC
changée. Les commentaires « Mergée » de #1236, #1239, #1240 et #1242 consignent, en lecture seule,
l'enregistrement des huit migrations, les empreintes des fonctions redéfinies, les déclencheurs de #1236 et
les versions actives des trois Edge. Relevé de production en lecture seule, agrégats seulement (13/12/2026,
vers 03:10 puis 03:22 UTC) : aucun contrat `RUPTURE_SOIGNANT` ni `RUPTURE_ETAB`, aucun contrat `ANNULE` ni `EXPIRE`,
aucun code de signature envoyé pour un contrat rompu, aucune mission à plusieurs contrats,
`dec_verrou_rappel_dpae_annulation` présent et actif, `fn_envoyer_otp_signature` avec sa clause
`IN ('ANNULE', 'EXPIRE')` et sans mention de `RUPTURE`. À cette date, le défaut « cassé » (contrat rompu), la ligne
`DetailMission` (contrat annulé du titulaire) et les défauts liés à plusieurs contrats par mission (aperçu
d'annulation, suivi) ne touchent donc aucun contrat ni aucune mission : la 1.0.11 est une livraison préventive.
Le relevé ne dit rien des contrats créés ensuite. Non relus : la part des appareils en 1.0.10.

| Parcours | Appel de la 1.0.10 | Changement serveur | Effet sur la 1.0.10 | Classement |
|---|---|---|---|---|
| Soignant et établissement : contrat de mission rompu (liste `ListeContrats`, page `/contrat/:id`, signature SMS `SignerContratOtp`) | lecture de `contrats_mission` ; seuls `ANNULE`, `EXPIRE` et `REFUSE` sont tenus pour clos ; signature par `fn_signer_contrat_soignant` / `_etablissement`, ou `fn_envoyer_otp_signature` puis `fn_signer_contrat_otp` | `RUPTURE_SOIGNANT` écrit par `fn_annuler_candidature_soignant`, `RUPTURE_ETAB` par `fn_annuler_mission_etab`, désormais enregistrés (`20261212121000`), y compris sur un contrat signé des deux côtés (`20261212131000`) ; déclencheur `dec_contrat_rupture_terminale` : toute signature refusée (23514, « Ce contrat ne peut plus être signé. ») ; `fn_envoyer_otp_signature` inchangée, ne refuse que `ANNULE` et `EXPIRE` | pastille « ⏳ En attente », appel « ✍️ Signer », filtre « En attente » ; page : « Statut : ⏳ En attente de signatures », compte à rebours de 72 h, et zone « Votre signature » si la partie n'a pas signé. Signature SMS : le code part (limite existante de 3 par 24 h), puis la validation est refusée avec « Une erreur est survenue. Veuillez réessayer. » ; manuscrite : « Erreur lors de la signature ». Aucun état modifié. Contrat signé des deux côtés puis rompu : en-tête « en attente » et compte à rebours, sans zone de signature | **cassé** (affichage trompeur, signature impossible, SMS envoyé pour rien) ; corrigé par #1237, sur le site seulement |
| Établissement : carte « contrat électronique » du détail de mission (`DetailMission`) | contrat le plus récent de la mission parmi une liste de statuts ouverts et `SIGNE_COMPLET`, sans filtre de soignant | ruptures et annulations conservées sur un contrat signé (`20261212131000`) ; nouveau contrat à chaque réattribution (`20261212121000`) | contrat clos du titulaire (mission annulée) : « Contrat électronique en préparation… Actualisez… » au lieu d'une carte absente ; un contrat signé des deux côtés puis annulé, affiché « signé » avant le 12/12, passe dans ce cas | dégradé (affichage) |
| Établissement : aperçu des conséquences d'une annulation (`ModaleAnnulationMissionEtab`) | `.eq('mission_id').maybeSingle()` sur `contrats_mission`, erreur ignorée | missions à deux contrats plus fréquentes : nouveau contrat à la réattribution au même soignant, validation du pool d'urgence par `fn_finaliser_attribution_mission` (#1236) | avec deux contrats, la lecture échoue (PGRST116) en silence et l'aperçu annonce « Pas d'indemnité due » même si le contrat en cours est signé ; le montant appliqué à la confirmation reste celui du serveur (`fn_annuler_mission_etab`) | dégradé (aperçu faux, montant final juste) |
| Soignant et établissement : suivi de mission (`SuiviMission`) | contrat le plus récent de la mission, tout soignant | idem | après une réattribution sans nouveau contrat signé, état du contrat de l'ancien titulaire (rompu : « Signature à vérifier ») | dégradé (affichage) |
| Soignant : annulation d'une candidature acceptée (`ModaleAnnulationCandidature`) | `fn_annuler_candidature_soignant` | échouait en 23514 dès qu'un contrat non signé des deux côtés existait (`RUPTURE_SOIGNANT` refusé par la contrainte) ; contrat du soignant qui annule, garde titulaire (`20261212123000`, `20261212131000`) | l'annulation aboutit ; un ancien titulaire reçoit le refus `STATUT_INVALIDE` du serveur, affiché tel quel | corrigé par le serveur |
| Établissement : validation d'une acceptation du pool d'urgence (`BannerCandidaturesPoolUrgence`) | `fn_etab_valider_acceptation_urgence`, mêmes paramètres | attribution par `fn_finaliser_attribution_mission` (`20261212122000`) : régime et contrat posés | la validation aboutit aussi sur une mission jamais attribuée ; régime du nouveau titulaire sur une mission rouverte | corrigé par le serveur |
| Soignant : pointage (`PresencesSoignant`, `SyncHorsLigne`, `PointageRotatifSoignant`) | `fn_pointer_arrivee`, `fn_scanner_code_pointage` | contrat `SIGNE_COMPLET` du titulaire actuel exigé (`20261212130000`) ; refus par la fonction, message existant | refus au même moment qu'avant (le déclencheur refusait déjà) : `fn_pointer_arrivee` rend `{error}`, affiché tel quel ; `fn_scanner_code_pointage` lève 23514 comme le déclencheur avant lui | sans effet visible attendu |
| Soignant : « Mes DPAE » (`MesDPAE`) | `fn_mes_dpae` | statu quo sans doublon (`20261212131500`) | un contrat signé puis rompu reste listé, comme avant | sans effet |
| E-mails déclenchés par les écrans (attribution, contrat signé, dépôt du contrat de travail, déclaration de paiement, proposition, urgence, fin de mission) | `send-email`, jeton utilisateur | types fermés par défaut (#1240) ; valeurs prises en base et état exigé (#1242) | mêmes types et mêmes charges utiles qu'aux tags `mobile-native-source-android-25` à `-27` (études de #1240 et #1242, charges publiées rejouées au banc) ; écarts de format assumés (heure de Paris pour `MISSION_PROPOSEE`) | sans effet attendu, non recetté en exécution |
| Établissement : alerte du pool d'urgence (`PoolUrgenceEtablissement`) | `send-push`, deux textes littéraux | repli e-mail réservé aux textes tenus par le serveur (#1240) ; clé d'idempotence réservée au service (#1242) | mêmes textes, aucune clé envoyée : repli inchangé | sans effet |
| Administration (pages embarquées) | `admin-invoke` | contrôle partagé `verifyAdminOrServiceRole` (#1240) | administrateur à accès complet : inchangé ; accès partiel refusé, comme sur le site | sans effet propre à l'app |
| Missions rouvertes, rappel `DPAE_ANNULATION` | aucun appel direct (déclencheurs) | régime remis à NULL (`20261212120000`) ; rappel verrouillé (`20261212130500`) | mêmes valeurs pour tous les clients | sans effet propre à l'app |

Défauts du front de la 1.0.10 sans lien avec le serveur, corrigés sur `main` : liste de l'Explorer qui affiche
« Calculé après assignation » pour une mission salariée (#1234), badge de majoration annoncé deux fois et
mascotte annoncée comme un traitement en cours par les lecteurs d'écran (#1234, #1235). Aucune OTA ne peut
porter ces correctifs : depuis `mobile-native-android-27`, la condition 1 est vraie dès #1230 (`ios-native/`), la
condition 2 dès #1230 (`scripts/`) et #1236 (`supabase/`), la condition 3 dès #1234 (`src/` sans l'étiquette). Suite : Android 1.0.11 (28), préparée le 13/12/2026, qui embarque le front de `main` à `75b05f2f6` ; envoyée à Google Play le 13/12/2026 à 06:44 UTC (run `mobile-delivery` 49077655642), état publié relu à 12:29 UTC (run `mobile-store-status` 49109652232 ; date de publication par Google non connue, part des appareils servis non connue). Elle n'embarque pas #1246, mergée après l'envoi (identifiants de mission et de paiement transmis par le front aux e-mails de fin de mission et de paiement déclaré) : ces identifiants partent avec la version Android suivante (décision de la fondatrice du 13/12/2026 : pas de 1.0.12 pour ce seul motif).

## 3. Les trois options

Les coûts sont des estimations de Claude, en effort de réalisation et en charge récurrente, pas en
euros. Point de comparaison : l'app Swift compte environ 105 000 lignes de code de production
(JoleneCore 62 700, JoleneSupabase 11 000, JoleneDesign 5 200, app 26 000) et 94 000 lignes de tests ;
elle a été construite du 01/11 au 27/11/2026 (le plan prévoyait environ 25 semaines pour les lots 0 à
6), avec une recette sur appareil encore incomplète au 28/11 (`LOT6_PLAN.md` §2).

### A. Kotlin, jumeau de JoleneCore

- **Contenu** : réécriture native Android des parcours soignant et établissement terrain, JoleneCore
  servant de spécification (mêmes vecteurs golden, mêmes contrats RPC, mêmes identifiants
  d'accessibilité) ; push FCM v1 via `send-push` inchangé.
- **Coût initial** : du même ordre que l'app Swift, soit plusieurs semaines de travail continu
  (estimation : 4 à 8 semaines calendaires au rythme de novembre 2026), plus une recette sur
  plusieurs téléphones et une tablette Android, une fiche Play à refaire (captures, sécurité des
  données) et une reconnexion forcée de tous les utilisateurs Android.
- **Charge récurrente** : chaque évolution produit se fait trois fois (web, Swift, Kotlin), avec trois
  surfaces de preuve ; chaque correctif passe par la revue Google Play.
- **Gain** : parité d'expérience avec iOS, indépendance vis-à-vis de Capacitor.

### B. Maintien durable de la coquille Capacitor (retenue)

- **Contenu** : la coquille Android actuelle (`capacitor.config.ts`, plugins, wrappers `src/lib`, lane
  fastlane `android`, `android-native-recette.yml`), qui embarque le front au moment de son build.
- **Coût initial** : nul.
- **Charge récurrente, la vraie** : tant qu'aucune OTA ne peut partir (§2), **chaque évolution du front
  qui compte pour les utilisateurs Android exige une version Google Play** : PR de release (version,
  `versionCode`, notes), recette Android, `mobile-delivery.yml` en mode `native`, revue Google Play.
  L'autre voie est de rétablir un chemin OTA : après un nouveau build Google Play qui sert de runtime
  de base, revoir le planificateur pour ne compter comme natif, côté Android, que ce qui change le
  runtime Android (aujourd'hui, une modification sous `ios-native/`, `config/` ou `scripts/mobile/`
  bloque aussi l'OTA Android, comme tout fichier modifié hors du front, `supabase/` et `.github/`
  compris : conditions 1 et 2 du §2) ; suivi à ouvrir, hors de ce lot. S'y ajoutent les montées de
  version Capacitor et des plugins (8.x aujourd'hui), le niveau d'API cible exigé chaque année par
  Google Play (`targetSdkVersion` 36 aujourd'hui) et la compatibilité des pages mémoire de 16 Ko
  exigée pour les mises à jour à partir du 01/02/2027, non vérifiée à ce jour (`LOT6_PLAN.md` §4).
- **Limites** : l'expérience Android reste celle du site dans une WebView, différente de l'app iOS ;
  les wrappers `src/lib` gardent des branches iOS devenues mortes côté natif (Safari iOS les utilise
  encore).

### C. Kotlin limité au pointage terrain

- **Contenu** : écran de pointage natif (GPS, scan du code rotatif, journal des tentatives et reçus)
  dans la coquille, le reste restant web. Base : `Pointage/` et `Receipts/` de JoleneCore (environ
  4 700 lignes) et leurs vecteurs golden.
- **Coût initial** : estimation 1,5 à 3 semaines, dont une recette sur appareil obligatoire : le
  pointage est juridiquement sensible (plan §9).
- **Charge récurrente** : celle de B (le reste de l'app reste un front embarqué), plus deux mondes dans
  une même app (session Supabase partagée entre la WebView et le module natif, sans jamais exposer de
  refresh token côté web : contrainte du plan §9) et deux implémentations natives du pointage à tenir
  alignées avec le serveur.
- **Gain** : utile seulement si le pointage Android est réellement utilisé, ce qui n'est pas établi
  aujourd'hui (§1).

## 4. Recommandation et raisons

Option B. Les données ne justifient ni A ni C : un usage Android natif très faible, un pointage
terrain marginal sur Android. A et C ajoutent une base de code native à maintenir pour un usage qui n'existe
pas encore. B a un coût réel (une version Google Play pour chaque évolution du front qui compte, tant
qu'aucune OTA ne peut partir), mais ce coût est proportionnel à l'usage et ne crée aucun code de plus.
L'effort est mieux placé sur ce qui reste ouvert : recette sur iPhone des liens universels et du push
de production, mesure du crash-free, audit de connexion de l'app Swift (`LOT7.md` §6), et un build
Android de resynchronisation dès qu'une évolution du front doit atteindre les utilisateurs Android. Le
premier est la 1.0.9 (26), préparée le 08/12/2026 : elle embarque le front de `main` et rétablit
la notification dans l'application de l'alerte du pool d'urgence pour les soignants que le déclencheur
de mise en urgence n'avait pas atteints, dégradée sur la 1.0.8 (inventaire du §2). Le
second est la 1.0.10 (27), préparée le 10/12/2026, envoyée le 10/12, état publié relu le 11/12/2026 à 06:29 UTC (date de publication par Google non connue) : la signature du contrat de service, refusée à la
1.0.9 depuis le passage du serveur à la v1.0.1, y redevient possible (inventaire du §2). Le troisième est la
1.0.11 (28), préparée et envoyée le 13/12/2026, état publié relu le 13/12/2026 à 12:29 UTC (date de publication par Google non connue) : un contrat rompu, statut que le serveur produit depuis le 12/12/2026,
s'y affiche clos au lieu de proposer une signature refusée (inventaire du §2).

Seuil 4 du §5 à relire par la fondatrice : trois versions Google Play en décembre 2026 (1.0.9 envoyée le
08/12, 1.0.10 envoyée le 10/12, état publié relu le 11/12 ; 1.0.11 envoyée le 13/12, état publié relu le même jour). La deuxième est imposée par un refus serveur volontaire plus que par les
seules évolutions du front ; la troisième suit un changement serveur (statuts de rupture) que le front embarqué
affiche mal. C'est la lecture de Claude, qui ne rouvre pas la décision seule.

Conséquences : interdiction maintenue d'ajouter un plugin natif Android sans décision écrite ; gardes
`isNative()` du web conservées ; flows Maestro consultables au tag `archive/mobile-native-pilote` comme
base de scénarios si A ou C sont lancés plus tard.

## 5. Seuils de réexamen

La décision est rouverte au premier de ces événements :

1. **Usage natif** : au moins 15 comptes distincts avec un token push Android actif (`tokens_push`,
   `plateforme = 'ANDROID'`, `actif`).
2. **Terrain** : un établissement réel publie des missions deux mois de suite, ce qui ouvre le pointage
   sur place ; réexaminer alors en priorité l'option C.
3. **Technique** : un blocage de la coquille sans correctif Capacitor ou plugin sous 30 jours (refus
   Google Play, exigence des pages de 16 Ko non tenue, plugin abandonné).
4. **Livraison** : plus d'une version Google Play par mois imposée par les seules évolutions du front,
   sans chemin OTA rétabli.
5. **Date** : au plus tard le 08/06/2027.

Le réexamen refait les lectures du §1, hors du dépôt, et chiffre de nouveau les trois options.
