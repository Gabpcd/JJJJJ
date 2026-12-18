# Agents de croissance — diagnostic, plan et exploitation

> 08/11/2026. Demande de Gabrielle : « mettre en place des agents pour acquérir du
> trafic, des clients, et faire remplir les missions ». Ce document complète
> `STRATEGIE_GROWTH_SERIE_A.md`, `STRATEGIE_LANCEMENT_PILOTE.md` et
> `STRATEGIE_PRODUIT_ACQUISITION.md` sans les remplacer.

## 1. Diagnostic (prod, cohorte réelle, comptes de test exclus)

| Indicateur | Valeur au 08/11 |
|---|---:|
| Soignants réels inscrits | 2 (2 → 6 octobre), 0 sur les 30 derniers jours |
| Soignants réels avec documents validés | 1 |
| Établissements réels inscrits | 0 |
| Missions réelles publiées / pourvues / terminées | 0 / 0 / 0 |
| Comptes créés en 30 jours (toutes cohortes) | 1 251, dont 3 hors fixtures CI |
| Prospects établissements (FINESS) | 64 058, dont 30 633 avec email et 55 989 avec téléphone |
| Prospects établissements déjà contactés | 0 |
| Prospects soignants (RPPS) | 1 893 868, dont 170 886 avec email : **inutilisables en prospection froide** (§5) |
| Recommandations radar en attente | 913, toutes en BROUILLON depuis juillet |
| Contacts CRM | 5 |
| Mesure d'audience | aucune : Vercel Web Analytics non activé, aucun traceur |

Les inscriptions publiques sont ouvertes depuis le 25/09 (`inscriptions_publiques_actives=1`).
Le problème n'est pas le produit : **personne n'a encore été contacté**.

État des automatismes :
- **Actifs, sans envoi** : `relance-soignants-inactifs`, `digest-hebdo-soignants` et
  `avis-parrainage-post-mission` tournent mais répondent « ignoré » tant que
  `growth_config.automatisations_marketing_actives=false`.
- **En pause depuis le 29/07** (saturation CPU, `20260729121442`) :
  `jolene_acquisition_brouillons`, `jolene_crm_generer_taches`, `jolene_sourcing_*_hebdo`,
  `jolene_acquisition_boamp_quotidien`, `jolene_acquisition_bmo_mensuel`,
  `jolene_prospection_compteurs_quotidien`.
- **Supprimés** : `enrich-prospects-etab`, `enrich-prospects-soignant`, `jolene_sourcing_rpps_watchdog`.

Dettes repérées pendant le diagnostic (hors périmètre de cette PR) :
- `fn_admin_generer_posts` (onglet « Posts de la semaine ») compte aussi les missions de test.
- `sales-outreach` envoie un contenu libre sans vérifier `growth_config` ; `relance-inactifs` et
  `digest-hebdo` ignorent `preferences_notifications`. Aucun lien de désinscription en 1 clic ni
  d'en-tête `List-Unsubscribe` n'existe. Les réponses STOP sont saisies à la main.
- Les pages SEO sont une SPA sans prérendu. Le sitemap est figé au 15/06, et un slug inconnu
  est indexable (soft-404). C'est traité dans une PR SEO séparée.

## 2. Plan de croissance priorisé

Règle d'or inchangée : **densité avant étendue**. Les marchés pilotes sont Paris/92 et Lorient/56.
La demande (établissements) passe avant l'offre : un soignant inscrit sans mission repart.

### Établissements (priorité 1)

| Canal | Effort | Impact attendu | Délai |
|---|---|---|---|
| Emails B2B personnalisés via l'agent de prospection : 20 à 30 par jour, envoyés depuis le Gmail de la fondatrice, un premier email puis une relance unique à 7 jours | 20 min/j | Établissements d'Île-de-France, de Bretagne et de Loire-Atlantique joignables par une adresse classique (les adresses MSSanté sont exclues, §4) ; 2 à 4 % de réponses positives attendues | 1-4 semaines |
| Appels ciblés : liste hebdomadaire de 30 fiches d'appel préparée par l'agent (§4 bis), puis rappels dans « Actions du jour » | 30 min/j | Le meilleur taux de conversion B2B santé ; seul canal ouvert tant que les adresses des cibles sont en messagerie fermée | chaque lundi |
| Concierge première mission : publier au téléphone avec l'établissement | 15 min par établissement | Lève le blocage « première mission » | immédiat |
| Signaux BOAMP et France Travail : bonus de score dans l'agent | 0 (réactivation des imports) | Cible les établissements qui recrutent déjà | après go |
| Sièges de groupes (EMEIS, Korian, mutualistes) en direct | élevé | Fort, mais cycle long | 2-6 mois |
| Partenariats IFSI/IFAS (899 écoles, inclus dans l'agent) | faible | Flux de jeunes diplômés | rentrée, remises de diplômes |

### Soignants (priorité 2, à caler sur la demande réelle)

| Canal | Effort | Impact attendu | Délai |
|---|---|---|---|
| Posts hebdomadaires dans les groupes Facebook (93 groupes AS/IDE recensés), via l'agent | 15 min/sem | Le canal le moins cher au lancement | immédiat |
| SEO ville × métier avec HTML statique crawlable (PR séparée) | fait | Trafic organique durable | 4-12 semaines (indexation) |
| Post LinkedIn hebdomadaire de la fondatrice (cible directions) | 10 min/sem | Notoriété, crédibilité B2B | continu |
| Parrainage soignant (existant) | 0 | Fort une fois les premières missions payées | après 1res missions |
| Réactivation des inscrits bloqués (agent) | 5 min/j | Débloque l'étape documents | immédiat |
| Publicité payante | budget | À n'engager qu'une fois un marché aux seuils du cockpit | pas avant liquidité |

### Remplissage des missions

| Mécanisme | État |
|---|---|
| Vagues de notification urgentes, matching inversé des disponibilités, relance des missions sans candidat | actifs en prod |
| Agent « missions à pourvoir » : post prêt à partager pour chaque mission réelle ouverte depuis plus de 6 h sans candidature | livré, brouillons seulement |
| Appel des soignants vérifiés du même métier (le compte figure dans le brouillon) | manuel |

## 3. Veille concurrentielle (courte, sources partielles)

- **Hublo** (ex-Whoog + medGo) : logiciel de pool interne. Il aurait été refinancé de 40 M€
  en février 2026 (BeBeez, article non consultable). C'est un SaaS : il n'apporte pas de
  soignants. Il faut le compléter, pas l'affronter.
- **Mediflash** : marketplace de freelances (EHPAD, cliniques), avec une prospection terrain.
  Il est critiqué sur le risque de requalification.
- **Brigad** : freelances multi-secteurs avec une offre santé ; base large, santé secondaire.
- **Medelse**, **Click&Care** : plateformes établies ; financement non vérifié.
- **Nouveaux entrants 2025-2026** : aucun n'a été trouvé dans les sources accessibles. Les
  « apps vibe-codées » sont probablement trop jeunes pour être indexées. L'écart à combler est
  la distribution, pas les fonctionnalités.
- **Contexte réglementaire** :
  - Décret 2025-1147 : 24 mois d'exercice hors intérim avant toute mise à disposition par une ETT.
  - Plafond de dépenses d'intérim (décret 2025-612) : 54 € HT/h pour un IDE.
  - Ces deux textes pourraient être un argument pour la vacation directe. **À instruire en
    HARD STOP n°4** avant toute mention publique.

## 4. Agents livrés (`20261109140000_agents_croissance_brouillons.sql`)

Ce sont cinq routines SQL quotidiennes (la cinquième, la liste d'appels, date du 24/11/2026 : §4 bis),
plus un rapport hebdomadaire. **Aucune n'envoie quoi que ce soit ni n'appelle personne** : ni pg_net,
ni Resend, ni SMS, ni téléphonie, ni publication. Elles n'appellent pas de LLM, donc ne coûtent rien
en tokens.

Les deux crons (`jolene_growth_agents_quotidien`, `jolene_growth_rapport_hebdo`) sont créés
**désactivés**, en production comme sur le staging, qui doit rester sans cron actif. La fondatrice
les active depuis l'onglet Agents (« Activer la préparation automatique »). Ce bouton appelle
`fn_admin_growth_planification(true)` et ne demande aucun SQL manuel en production.
« Préparer maintenant » lance les agents à la demande, que la préparation automatique soit active
ou non.

| Agent | Quand | Produit |
|---|---|---|
| Prospection établissements | chaque jour à 05:50 UTC, une fois activé | Jusqu'à 20 premiers emails par jour (file plafonnée à 60), plus les relances étapes 2 et 3 des contacts CRM échus. Détail ci-dessous. |
| Appels établissements | chaque jour, dans la limite de la semaine | Jusqu'à 30 fiches d'appel par semaine (file plafonnée à 60) : nom, numéro, raisons du classement, script modifiable. Détail au §4 bis. |
| Posts sociaux | chaque jour (idempotent à la semaine) | 1 post Facebook par département × {AS, IDE} et 1 post LinkedIn par semaine. Chiffres réels : missions ouvertes réelles, ou à défaut données BMO publiques. Groupes suggérés. |
| Missions à pourvoir | chaque jour | 1 post par mission réelle ouverte depuis plus de 6 h, sans candidature, avec lien `/mission/:id` et UTM |
| Réactivation | chaque jour | Email aux inscrits réels bloqués (documents, vérification, candidature, première mission), au plus un tous les 14 jours, `preferences_notifications` respecté |
| Rapport hebdomadaire | lundi à 05:15 UTC | Entonnoir de la semaine ISO écoulée figé dans `growth_rapports_hebdo` |

Détail de l'agent de prospection :
- Cible : 75/92/56 jusqu'au 18/12/2026, puis Île-de-France, Bretagne et Loire-Atlantique (§ 4 quater), types EHPAD, HANDICAP, DOMICILE, CENTRE_SANTE, HOPITAL, DIALYSE, ECOLE_SANTE.
- Score explicable : type d'établissement, email générique, téléphone, signal BOAMP sur 90 jours, tension BMO.
- Les départements alternent dans la file.
- Donnée BMO citée dans les brouillons (prospection et posts) : depuis le 18/12/2026 (§ 4 quater),
  la phrase du baromètre du site, et elle seule (`private.fn_growth_bmo_phrase`, valeurs de
  `src/lib/seo-bmo-2026.json` pour les aides-soignants des treize départements ciblés) : « au moins
  N projets » quand un bassin du département masque ses chiffres, part des projets « jugés
  difficiles » seulement quand elle est calculable, aucun chiffre pour un autre département ni pour
  les infirmiers. `acquisition_territoires` (ancienne méthode d'import, qui donnait par exemple 74 %
  pour les aides-soignants du Morbihan, part en réalité non calculable) ne sert plus qu'au score de
  sélection ; ses valeurs restent celles de l'ancien calcul tant que l'import n'a pas été relancé
  (Admin → Acquisition → Priorités externes → « Synchroniser BMO + BOAMP »). Le score de tension du
  radar interne lit une part vide comme 0 % (`fn_admin_acquisition_cibles`,
  `fn_admin_acquisition_radar_externe`) : le corriger demande une migration sur des fonctions
  SECURITY DEFINER, donc un accord explicite.
- Exclusions : STOP, PERDU, OPPOSITION, adresse déjà en séquence.
- Adresses MSSanté exclues (domaine `mssante.fr` et ses sous-domaines, `20261116143942`) : premiers contacts, relances, et revalidation par le prédicat unique (§5). Une seule règle, `private.fn_growth_email_mssante`. Les brouillons MSSanté encore en file (`BROUILLON` ou `VALIDE`) ont expiré au déploiement, avec un motif visible dans l'historique, et ne comptent pas dans le quota du jour. MSSanté est un espace de confiance fermé, une boîte MSSanté n'échange qu'avec les messageries MSSanté de la liste blanche de l'ANS, donc un email envoyé depuis Gmail est rejeté (ANS : [doctrine MSSanté](https://esante.gouv.fr/doctrine/mssante), [« Basiques de la MSSanté », 08/2026](https://esante.gouv.fr/sites/default/files/media/document/Pr%C3%A9sentation%20-%20Basiques%20de%20la%20MSSant%C3%A9%20-%20082026.pdf)).
- Adresses Apicrypt exclues aussi (domaine `apicrypt.org` et ses sous-domaines, `20261117060000`), par la même règle, donc par les mêmes premiers contacts, relances, revalidation, expiration et quota. Constat du 17/11 : le premier passage après `20261116143942` a préparé 7 brouillons, tous vers une adresse `@interop-mssante.apicrypt.org` ; 554 prospects ont une telle adresse. Ce sont les adresses MSSanté des utilisateurs d'Apicrypt, publiées dans l'annuaire national ([FAQ Apicrypt](https://www.apicrypt.org/files/FAQ_mars2019_BD.pdf)) : même espace fermé. Force des sources : la FAQ fonde `interop-mssante.apicrypt.org` ; le reste d'`apicrypt.org` (messagerie chiffrée entre apicrypteurs) est un **choix de conformité Jolene**, prudent, sans adresse concernée au 17/11. `gmsi-mssante.fr` (1 adresse) n'est pas exclu, faute de source primaire. La migration verrouille par empreinte la règle et les quatre fonctions qui l'appliquent, puis vérifie le prédicat et la file après l'expiration.

### 4 bis. Zéro visible et liste d'appels (`20261124123500_prospection_zero_visible_liste_appels.sql`)

Constat du 20/11/2026 (lecture seule en production) : une fois les messageries fermées exclues, l'agent
email n'a plus de cible. Sur les 2 318 établissements ciblés de 75, 92 et 56, 656 ont une adresse, toutes
MSSanté ou Apicrypt ; 2 017 ont un téléphone (1 796 numéros distincts). Il ne préparait plus rien, sans
erreur ni message.

**Un seul univers ciblé.** `private.fn_growth_prospects_cibles()` lit une fois les départements et les
types ciblés et dit, pour chaque établissement : adresse fermée, adresse utilisable, téléphone
utilisable (un numéro français complet), cible disponible, et les points du score (type, signal BOAMP
de moins de 90 jours, tension BMO exacte). L'agent email, l'agent d'appels et le décompte lisent cette
fonction : aucun ne re-décide le ciblage.

Une cible est **disponible** si elle n'a jamais été contactée, n'est pas au CRM (date d'ajout sur le
prospect, ou contact CRM au même FINESS), n'a pas de compte établissement au même FINESS (un compte
suspendu par un administrateur compte encore ; un compte supprimé par l'établissement lui-même perd son
FINESS et ne compte plus), n'est ni ignorée ni en opposition, et n'a aucun brouillon vivant. Deux décisions à connaître :
- une cible n'a qu'un canal à la fois, et un brouillon **rejeté**, ou **validé puis expiré**, ferme la
  cible aux deux canaux. « Ne pas appeler » sur une fiche prive donc aussi l'établissement d'un email
  futur. C'est voulu : vous avez écarté cet établissement, ou vous avez pu le contacter sans le noter.
  Seul un brouillon jamais validé qui expire libère sa cible ;
- un numéro se compare sous sa forme nationale : `01 23 45 67 89`, `+33 1 23 45 67 89`,
  `+33 (0)1 23 45 67 89` et `0033 1 23 45 67 89` désignent le même numéro
  (`private.fn_growth_telephone_national`), pour le dédoublonnage comme pour le STOP. Un champ qui
  contient deux numéros, un numéro incomplet, ou un indicatif d'outre-mer écrit à l'international
  (`+262…`) n'est pas utilisable. Au 24/11/2026, les 2 017 numéros des cibles pilotes sont tous
  écrits sur dix chiffres.

Conséquences assumées de ces règles, à connaître :
- un rejet posé par le serveur (opposition, prospect disparu, numéro devenu inutilisable) ferme la
  cible comme un rejet de votre main ;
- un « Pas intéressé » ou un STOP posé sur un contact écarte aussi les établissements qui partagent
  son adresse ou son numéro (siège, standard commun) : c'est le fonctionnement du STOP existant ;
- au 24/11/2026, aucun ancien brouillon d'email ne ferme de cible : les 67 brouillons MSSanté et
  Apicrypt ont expiré sans avoir été validés.

**Zéro visible.** `private.fn_growth_cibles_prospection()` compte l'univers : établissements ciblés,
adresses fermées, adresses utilisables, adresses restant à contacter, téléphones utilisables, téléphones
restants. Ce décompte figure dans le résultat de l'agent email (`growth_agent_executions.details.cibles`)
et dans l'entonnoir figé chaque semaine (`prospection.cibles_agent`). L'écran l'affiche :
- en haut de page, quel que soit l'onglet : « Prospection par email à l'arrêt » quand aucune adresse
  n'est utilisable, « Plus aucune adresse à contacter par email » quand elles sont toutes traitées ;
- sur la carte de l'agent : « Aucune cible joignable » à la place de « Brouillons seulement », et le décompte ;
- dans le rapport hebdomadaire : colonnes « Fiches d'appel notées » et « Adresses utilisables ».

L'agent ne lève pas d'erreur : une exception annulerait aussi les relances préparées au même passage.

**Catégorie ciblée.** Une cible typée `EHPAD` doit être dans la catégorie FINESS des EHPAD :
`private.fn_growth_categorie_ciblee` porte cette règle une seule fois, pour l'agent email, l'agent
d'appels et le décompte (structures écartées comptées dans `exclus_categorie_sans_texte`, et à part
dans le décompte, `etablissements_hors_categorie`). Une fiche d'appel jamais validée dont la cible
est hors catégorie expire avec le motif `private.fn_growth_motif_hors_categorie()` : ce motif ne
consomme pas le quota de la semaine, et l'expiration libère la cible et son numéro (migration
`20261225090000`, `db/prospection-fiches-appel-categorie/LISEZMOI.md`).

**Liste d'appels.** `private.fn_growth_agent_appels()` écrit des fiches dans `growth_brouillons`
(agent `APPEL_ETABLISSEMENT`, canal `TELEPHONE`) :
- 30 fiches par semaine (lundi, heure de Paris) et 60 en file au plus. Ce sont des défauts du code ;
  les clés facultatives `agents_appels_quota_semaine` et `agents_appels_file_max` les remplacent ;
- classement par le score existant sans sa part email, les départements alternant comme pour l'email.
  Au 24/11, aucun signal BOAMP n'a moins de 90 jours et la tension BMO est la même dans tout un
  département : l'ordre suit donc le type (EHPAD, hôpitaux, handicap, domicile, centres de santé et
  dialyse, écoles) ;
- mêmes interdits que l'email, par le prédicat unique `fn_growth_destinataire_bloque` (STOP, opposition,
  contact perdu, comparés par FINESS, adresse et numéro), moins le motif `MSSANTE` qui ne dit rien d'un
  appel : `private.fn_growth_appel_bloque`. Un même numéro (standard partagé) n'est proposé qu'une fois,
  fiche rejetée comprise ;
- la sélection n'est pas bornée avant ces contrôles : des cibles écartées en tête de classement ne
  tarissent pas la liste (c'était un défaut de l'agent email, corrigé pour les deux agents). Quand des
  places restent vides, l'agent le dit (`places_non_pourvues`) et sa carte affiche « Liste épuisée » ;
- une fiche non traitée expire au bout de 14 jours ; jamais validée, elle libère sa cible.

**Sur l'écran.** La fiche montre le nom, le numéro et son origine, les raisons du classement et le
script, modifiable.
1. « Valider la fiche » revérifie les interdits. Rien n'est composé.
2. « Appeler le … » revérifie la fiche **à chaque fois**, côté serveur, puis ouvre le composeur du
   téléphone : une opposition, un passage au CRM ou une inscription arrivés depuis la validation sont
   vus avant l'appel, pas après, et un numéro modifié dans l'annuaire est celui qui est composé. C'est
   vous qui confirmez l'appel sur votre téléphone. Un lien « composer le … » reste affiché deux minutes
   si le composeur ne s'est pas ouvert. Le numéro reste lisible sur la fiche : si vous le composez
   vous-même, cliquez quand même sur « Appeler » juste avant, sinon la fiche n'est pas revérifiée
   (l'écran le rappelle).
3. Après l'appel, vous notez le résultat : A répondu, Sans réponse, Intéressé, À rappeler, Pas intéressé
   ou STOP. Le décideur crée la fiche CRM silencieuse (`fn_admin_sourcing_ajouter_crm`) et traite le
   résultat par la logique CRM existante (`fn_admin_crm_effectuer_action`) : les rappels arrivent dans
   Prospects → « Actions du jour » ; « Pas intéressé » et « STOP » ferment tout contact ultérieur, email
   compris.

Si une opposition, un contact CRM ou une inscription arrivent pendant l'appel lui-même : un refus
entendu (STOP, Pas intéressé) est toujours enregistré, sur le contact CRM et sur le prospect (statut
« opposition ») ; tout autre résultat n'entre pas au CRM (« appel non enregistré au CRM »), ne réécrit
pas le suivi du contact existant, et reste lisible sur la fiche.

Le rapport hebdomadaire compte les **fiches d'appel notées** de la semaine. Les rappels suivants se
suivent dans le CRM.

Limites connues, non traitées dans ce lot :
- l'avertissement lit le dernier passage de l'agent email : il apparaît après le premier passage qui
  suit le déploiement (06 h 50, ou « Préparer maintenant ») ;
- une fiche validée qui expire (14 jours) avant que le résultat soit noté ne peut plus le recevoir :
  notez-le alors dans le CRM ;
- le lien `tel:` s'ouvre après la revérification, donc après un court délai réseau : comportement à
  vérifier sur un iPhone (le lien « composer le … » sert de secours) ;
- dans le CRM, un second « À rappeler » sur un contact resté à l'étape 0 ne crée pas de tâche
  (`fn_crm_generer_taches`, clé déjà utilisée) : défaut antérieur à ce lot, à corriger à part ;
- `fn_sales_outreach_est_interdit` compare les numéros tels qu'ils sont saisis. La liste d'appels
  présente donc chaque numéro sous ses cinq écritures ; les autres écrans du CRM ne le font pas.

**Script d'appel** (`private.fn_growth_script_appel`). Il ne reprend que des phrases déjà publiées :

| Phrase du script | Source publiée |
|---|---|
| Remplacée le 18/12/2026 (§ 4 quater) — « Jolene facture à l'établissement une commission de 15 % HT sur la base financière validée : honoraires HT pour une mission libérale ou rémunération brute contractuelle pour une mission salariée, majorations et indemnités incluses lorsqu'elles entrent dans cette base. » | FAQ de l'accueil, « Comment fonctionne la commission ? » (`src/lib/seo-contenu/accueil.ts`), mot pour mot |
| « Il n'y a ni abonnement ni frais d'entrée : vous ne payez que lorsque vous recrutez. » | Guide, « Combien coûte la publication d'une mission ? » (`src/lib/seo-contenu/guides.ts`), mot pour mot |
| « plateforme de mise en relation directe », « vous publiez votre besoin, des soignants vérifiés candidatent » | FAQ de `/recruter-soignants` (`src/lib/seo-contenu/recruter-soignants.ts`) |
| « le contrat est signé en ligne » | Accroche de l'accueil (« Contrat signé en ligne ») |
| « pour des missions et remplacements ponctuels », « l'inscription est gratuite pour les soignants » | Description de l'accueil (`src/lib/seo-routes.ts`) |

Il ne contient aucun chiffre hors le tarif publié, aucune promesse de délai, aucune comparaison avec un
autre type de prestataire, aucune règle de droit. Il se termine par l'origine du numéro puis la
possibilité de s'opposer : « Je vous appelle au numéro de votre établissement, publié dans les
annuaires publics des établissements de santé (répertoire FINESS et Annuaire Santé). Si vous préférez
ne pas être rappelé, dites-le-moi : je le note et Jolene ne vous rappellera plus. » Les écoles de santé
ont une variante (faire connaître Jolene aux jeunes diplômés), sans tarif.
`tests/node/prospection-liste-appels.node.mjs` compare ces phrases à leur source à chaque PR.

Parcours de la fondatrice (Admin → Acquisition → **Agents de croissance**, `/admin/fondateur/agents`) :
1. **À valider** : relire, modifier si besoin, puis « Valider et ouvrir Gmail » (email pré-rempli)
   ou « Valider et copier » (post).
2. Envoyer depuis Gmail, ou publier dans le groupe.
3. « J'ai envoyé » / « J'ai publié ». Pour un établissement, l'ajout au CRM et la séquence
   se font via `fn_admin_sourcing_ajouter_crm` et `fn_crm_enregistrer_email_envoye`. La relance
   (étape 2) revient en brouillon au plus tôt 7 jours après l'envoi constaté ; son propre « J'ai
   envoyé » ferme la séquence CRM (plus de relance programmée ni de tâche ouverte).
4. Une réponse STOP se saisit dans le CRM (action STOP existante). Elle est revérifiée à chaque
   validation : un brouillon devenu interdit est rejeté et le rejet persiste.

**Entonnoir** : vue en direct sur 7, 30 ou 90 jours (cohorte réelle) et historique hebdomadaire.
**Agents** : dernier passage, erreurs, bouton « Préparer maintenant ».

Réglages (`growth_config`, texte) : `agents_croissance_actifs`, `agents_departements_cibles`,
`agents_types_cibles`, `agents_prospection_quota_jour`, `agents_prospection_file_max`,
`prospection_signature`, `prospection_mention_opposition`, et, facultatives (absentes de la table,
défauts 30 et 60 dans le code), `agents_appels_quota_semaine` et `agents_appels_file_max`. Sans mention d'opposition, l'agent de
prospection refuse de tourner : le verrou est explicite et l'erreur est tracée.

### 4 ter. Adresses publiques des établissements pour personnes âgées (`20261124170000_prospection_adresses_annuaire_personnes_agees.sql`)

**Pourquoi.** Les seules adresses des établissements ciblés venaient de l'Annuaire Santé, et ce sont
des messageries de santé fermées (MSSanté, Apicrypt) : un email envoyé depuis Gmail y est rejeté.
L'agent email n'avait donc aucune cible (§4 bis).

**Source.** L'annuaire officiel des établissements pour personnes âgées
([pour-les-personnes-agees.gouv.fr](https://www.pour-les-personnes-agees.gouv.fr/annuaire-ehpad-et-maisons-de-retraite),
portail géré par la CNSA), tel que republié en données ouvertes sur data.gouv.fr :
[« Etablissements EHPAD, ESLD, résidences autonomie, accueils de jour »](https://www.data.gouv.fr/datasets/etablissements-ehpad-esld-residences-autonomie-accueils-de-jour),
Licence Ouverte 2.0, fichier `base-etablissements.csv` publié le 11/11/2020 (c'est la dernière
publication : les adresses ont six ans). Trois points lus le 24/11/2026, à connaître :
- ce jeu n'est pas une publication de la CNSA : c'est une reprise des données du site par un compte
  de data.gouv.fr, supprimé depuis, et le jeu n'est rattaché à aucune organisation. La Licence
  Ouverte affichée a été posée par ce compte ;
- le site d'origine dit lui-même, dans ses mentions légales (« Droits de reproduction »), que ses
  contenus « sont des informations publiques librement et gratuitement réutilisables dans les
  conditions fixées par la loi n°78-753 du 17 juillet 1978 », « à l'exception des marques et logos
  et des contenus grevés de droits de propriété intellectuelle de tiers ou contenant des données
  personnelles ». D'où le tri ci-dessous : une adresse qui peut nommer une personne n'est pas reprise ;
- la même page ajoute : « Si vous souhaitez réutiliser des contenus présents sur ce site, merci de
  bien vouloir nous contacter. » Ce contact n'a pas été pris (aucun message n'est envoyé à un
  tiers sans vous) : à vous de décider s'il faut écrire à la CNSA.

**Tri (script reproductible `scripts/acquisition/extraire-annuaire-personnes-agees.mjs`).** Le
fichier porte 10 901 lignes. **Seules sont importées les adresses qui portent un mot de fonction ou
de type d'établissement** (contact, direction, accueil, ehpad, résidence…) et dont tout le reste de
l'identifiant (avant « @ ») s'explique par le nom de l'établissement ou de sa commune. Aucune
adresse n'est devinée. Sont écartées :
- une adresse au seul nom de la structure, sans mot de fonction (classe « structure ») : un
  établissement peut porter le nom d'une personne (« dupont@ » pour une résidence Dupont,
  `prenom.nom@` pour un établissement éponyme), et rien dans le fichier ne le distingue d'une
  adresse personnelle. La revue de la PR en a trouvé six de cette forme. Ces adresses sont
  comptées, pas importées : les reprendre est une décision à part (§6) ;
- une adresse dont un mot reste inexpliqué, ou qui porte une initiale isolée : `prenom.nom@`,
  `p.nom@`, `pnom@` ;
- une adresse qui ne s'explique que par le champ « gestionnaire » du fichier : ce champ est parfois
  le nom d'une personne (la revue de la PR a trouvé une adresse `nom.prenom@` retenue pour cette
  raison ; le champ n'est plus lu) ;
- un prénom courant sans mot de fonction, même s'il figure dans le nom de l'établissement ou de la
  commune : « jean.moulin@ » pour une résidence Jean-Moulin, « martin@ » pour Saint-Martin ;
- un sigle de deux lettres à côté d'un mot du nom de l'établissement (« mr.dupont@ », « ch.dupont@ »,
  qui se lisent aussi « Monsieur Dupont ») ; à côté du nom de la commune, le sigle passe ;
- un nom fait de mots de liaison collés (« direction.lesaux@ ») ;
- un domaine à une faute de frappe d'un domaine courant (« orane.fr », « gmail.com.fr ») : le
  message partirait ailleurs.

| | Lignes |
|---|---|
| **Importées** : un mot de fonction ou de type d'établissement (classe « fonction »), une par FINESS | **5 138**, soit 4 459 adresses distinctes |
| Non importées : le seul nom de la structure ou de la commune (classe « structure ») | 1 610 |
| Écartées : peuvent nommer une personne | 3 509 |
| Écartées : domaine probablement fautif (quelques-uns sont sans doute justes) | 22 |
| Écartées : pas d'adresse, adresse mal formée | 568, 16 |
| Non lues : établissements de Corse (FINESS en 2A ou 2B, que le script ne lit pas) | 38 |

La règle est volontairement stricte : elle écarte aussi des adresses légitimes qu'elle reconnaît mal
(« secret.direction@ », « casvp-s10@ », « lestilleuls@ » pour un EHPAD Les Tilleuls). **Elle reste
une heuristique**, relue par échantillon et par deux revues, sans preuve qu'aucune adresse importée
ne nomme quelqu'un : c'est une des raisons pour lesquelles chaque brouillon est relu avant envoi,
avec l'adresse sous les yeux.

**Ce qui est écrit en base, par la migration seulement.** Une colonne
`prospects_etablissements.email_provenance` (l'adresse décrite, la source, l'adresse de la page du
jeu, la date de publication, la date de mise à jour de la fiche, la date du relevé, la classe, et
l'ancienne adresse fermée remplacée). L'adresse de l'annuaire est écrite sur le prospect de même
FINESS quand il n'a pas d'adresse, ou une adresse en messagerie fermée. Une adresse ouverte déjà
présente est conservée ; un prospect en opposition n'est pas touché. La migration le contrôle
elle-même après l'écriture (aucune adresse ouverte du bloc modifiée, aucune opposition touchée,
comptes qui se recoupent) et s'annule en entier sinon.

**Une adresse ne reçoit que la mention de sa propre origine.** La provenance ne vaut que pour
l'adresse qu'elle décrit. L'agent ne prépare **aucun brouillon**, parce qu'aucune mention
d'opposition ne dirait vrai sur l'origine de l'adresse, et il le compte (« Au dernier passage,
N adresses laissées sans brouillon », sur la carte de l'agent) :
- pour l'adresse d'un établissement dont la provenance décrit **une autre adresse** (adresse changée
  depuis l'import) ;
- pour la **fiche CRM corrigée à la main** d'un tel établissement, au moment de la relance ;
- pour une origine que le code ne connaît pas.

Limite antérieure à ce lot, inchangée : une adresse saisie à la main dans Sales (possible seulement
pour un établissement sans adresse), ou portée par une fiche CRM créée à la main, n'a pas de
provenance et reçoit la mention historique (« FINESS et Annuaire Santé »), fausse pour elle. Le
verrou est prêt en base : une provenance de code `SAISIE_MANUELLE` est acceptée sans page source et
ne reçoit aucune mention. L'écran Sales ne la pose pas encore ; ce branchement, sa recette
d'interface et le texte d'une mention propre à ces adresses font l'objet d'un lot à part (§6).

**L'envoi groupé ne les emporte pas.** `sales-outreach-batch` (éteint avant le lancement par
`automatisations_marketing_actives`) envoie un même texte à tous les prospects jamais contactés. Il
ignore désormais toute adresse d'établissement qui porte une provenance : son texte unique ne peut
pas dire d'où vient chaque adresse. Ces adresses ne passent que par les brouillons relus un par un.

**Rendement, départements pilotes (mesures du 24/11/2026, avant import).** Le fichier porte 585
lignes en 56, 75 et 92 (162, 251 et 172). 181 ont une adresse importée (83, 32 et 66). Lecture
seule en production : 167 de ces établissements sont dans la base, tous ciblés, tous des EHPAD, tous
jamais contactés, aucun en opposition, aucun avec une adresse ouverte (80 ont une adresse en
messagerie fermée, 87 n'en ont pas). **167 adresses attendues** (56 : 78, 75 : 28, 92 : 61), sur
les 2 318 établissements ciblés, soit 7 %. Au rythme de 20 premiers contacts par jour, cela
représente neuf passages, moins les adresses de groupe partagées. La classe « structure », non
importée, en aurait ajouté 94 dans ces départements. Le nombre exact écrit en production est donné par la migration (message
`ADRESSES_PUBLIQUES_IMPORT` du déploiement) et relu ensuite. Les autres familles ciblées (handicap,
domicile, hôpitaux, centres de santé, écoles) ne sont pas dans cette source : elles restent sur la
liste d'appels.

**Email ou appel.** Une cible n'a qu'un canal à la fois. Depuis cet import, un EHPAD peut être
joint par email : les fiches d'appel vont donc d'abord aux établissements qu'aucun email ne peut
joindre (sans adresse, ou adresse en messagerie fermée), puis seulement aux autres. L'agent email
passe avant l'agent d'appels à chaque passage.

**Ce que vous voyez.** Chaque brouillon dont l'adresse vient de l'annuaire affiche « Source de
l'adresse », avec la date de la fiche, la date du relevé, « Adresse non vérifiée : elle a pu changer
depuis » et un lien vers la page du jeu. La carte de l'agent dit combien d'adresses utilisables
viennent d'un annuaire public. L'avertissement « Prospection par email à l'arrêt » disparaît de
lui-même dès qu'une adresse est utilisable.

**Limites connues.**
- Les adresses datent de 2020 : certaines reviendront en erreur. Rien ne le note encore dans
  l'application. Si un message revient en erreur, rejetez la relance quand elle se présente ; le
  marquage « adresse en erreur » (qui retirerait aussi l'adresse des autres établissements du même
  groupe) fait l'objet d'un lot à part.
- Une même adresse de groupe ou de siège ne reçoit qu'une séquence (règle existante de l'agent) :
  le nombre de brouillons sera donc inférieur au nombre d'adresses.
- La liste d'appels sert d'abord les établissements sans adresse utilisable. Un EHPAD dont l'adresse
  est utilisable mais que l'agent email ne sert pas (adresse de groupe déjà en séquence, adresse
  laissée sans brouillon) passe donc en fin de liste d'appels.
- Retour arrière : une migration qui remet `email` à la valeur gardée dans `email_provenance.remplace`
  (ou à NULL), efface la provenance, puis restaure les trois corps de fonctions de
  `20261124123500`. Les brouillons déjà préparés restent à rejeter à la main.
- Le jeu ne couvre que les établissements pour personnes âgées. Les pharmacies d'officine ne sont pas
  ciblées, par choix : le produit ne sert pas une officine (la publication d'une mission y est
  refusée par `dec_verifier_profession_etablissement`, le formulaire la désactive, et les pages
  publiques de missions les excluent).

### 4 quater. Zones, textes, rotation et relance unique (`20261218090000_prospection_zones_et_textes.sql`)

- **Zones** : `agents_departements_cibles` = 75, 77, 78, 91, 92, 93, 94, 95, 22, 29, 35, 56, 44 ;
  `agents_prospection_quota_jour` = 40 ; `agents_prospection_file_max` = 150. La migration ne change
  une valeur que si elle vaut encore l'ancienne (75,92,56 / 20 / 60) : un réglage fait à la main est
  laissé tel quel (avis `PROSPECTION_ZONES_CONFIG_LAISSEE`). Adresses ouvertes relevées le 17/12 : 866
  sur les treize départements, soit environ 22 jours de génération à 40 par jour. Le quota règle la
  préparation des brouillons, pas l'envoi : la file de 150 couvre une semaine d'envois à la main
  (20 à 30 par jour) et les brouillons expirent à 14 jours. Liste d'appels inchangée (30 par semaine,
  60 en file). Les publications Facebook passent à 26 par semaine (13 départements × AS, IDE).
- **Rotation** : les établissements jamais proposés passent avant ceux dont un brouillon a déjà
  expiré (email et appel), compteur `cibles_reproposees` dans le résultat de l'agent. Constat du 17/12 :
  120 établissements avaient reçu deux ou trois brouillons, le reste de la réserve jamais.
- **Textes** : un seul appel à l'action (répondre à l'email), aucune promesse de délai ni de volume,
  aucune comparaison avec un autre prestataire, « Jolene démarre » au lieu de « Nous démarrons dans
  votre secteur », zones de la publication LinkedIn tirées de la configuration
  (`private.fn_growth_zones_libelle`, phrase omise si un département n'a pas de libellé). Le lien suivi
  reste dans la colonne `lien`, hors du corps. Commission : une seule phrase
  (`private.fn_growth_phrase_commission`), la réponse de la FAQ de `/recruter-soignants` à « Combien
  coûte le service ? » (`src/lib/seo-contenu/recruter-soignants.ts`), mot pour mot : « 15 % HT de
  commission sur le montant de la mission, soit 18 % TTC avec la TVA de 20 %, sans abonnement ni frais
  d'entrée. Vous ne payez que lorsque vous recrutez. » La garde la compare à la source du site. Email
  aux écoles : « aux jeunes diplômés de votre établissement », sans nom d'établissement.
- **Chiffres BMO** : uniquement ceux du baromètre du site (`private.fn_growth_bmo_publie` et
  `private.fn_growth_bmo_phrase`, valeurs de `src/lib/seo-bmo-2026.json` pour les aides-soignants
  des treize départements, égalité gardée par `tests/node/prospection-zones-textes.node.mjs`) :
  « au moins N » quand une valeur de bassin est masquée, part seulement quand elle est calculable,
  aucun chiffre hors de cette table. `acquisition_territoires` (ancienne méthode) ne sert plus qu'au
  score de sélection. Constat du 17/12 : 21 emails et 1 publication du Morbihan citaient « 74 % ».
- **Relance** : une seule (étape 2), au plus tôt 7 jours après l'envoi constaté de l'étape 1 et
  seulement sans réponse ni opposition ; plus d'étape 3. Le constat d'envoi de l'étape 2 ferme la
  séquence CRM (`sequence_active` et `a_rappeler` à false, plus de date de relance, tâches ouvertes
  annulées), comme le faisait celui de l'étape 3 : seul changement du décideur
  `public.fn_admin_growth_brouillon_decider` (corps LIVE à cet écart près, SECURITY DEFINER, droits et
  inventaire inchangés). Une réponse ou une opposition garde son traitement actuel.
- **File** : les brouillons jamais validés à l'ancien texte (emails d'étape 1, fiches d'appel,
  publications) expirent avec un motif dédié ; ces expirations ne consomment pas le quota. Un
  brouillon modifié à la main (`maj_le > cree_le`), même non validé, est gardé tel quel. Aucune
  suppression.
- **Preuves** : banc `tests/postgres/prospection-zones-textes.pg17.mjs` (PostgreSQL 17 de la CI ou
  PGlite en local), garde `tests/node/prospection-zones-textes.node.mjs`, suite du staging § 13.
- **Retour arrière** : une migration qui restaure les cinq corps de fonctions des migrations
  `20261124170000` (agents email et appels), `20261124123500` (script et décideur, avec son
  empreinte d'inventaire) et `20261120150000` (publications), supprime les cinq fonctions neuves et remet les trois réglages. Les brouillons
  expirés ne reviennent pas : l'agent en prépare de nouveaux au passage suivant.

## 5. Conformité — HARD STOP n°4 (validation de Gabrielle requise avant merge)

Wording exposé aux prospects, ajouté en pied de chaque email de prospection :

> Vos coordonnées professionnelles proviennent des annuaires publics des établissements de santé
> (répertoire FINESS et Annuaire Santé). Si vous ne souhaitez plus être contacté par Jolene, répondez
> simplement « STOP » à cet email : nous ne vous écrirons plus.

Origine vérifiée en base au 08/11 : les 64 058 établissements viennent de FINESS, et leurs 30 633 emails
viennent de l'enrichissement Annuaire Santé (FHIR ANS). Les relances de l'agent ne concernent que les
contacts qu'il a lui-même ouverts, ce qui garde cette mention exacte.

Depuis le 24/11/2026 (§4 ter), une adresse venue de l'annuaire des établissements pour personnes
âgées porte une autre mention, parce que la première serait fausse pour elle :

> Votre adresse de contact provient de l'annuaire public des établissements pour personnes âgées
> (pour-les-personnes-agees.gouv.fr, données ouvertes publiées sur data.gouv.fr). Si vous ne souhaitez
> plus être contacté par Jolene, répondez simplement « STOP » à cet email : nous ne vous écrirons plus.

La phrase d'opposition est reprise mot pour mot ; seule l'origine déclarée change. Une fonction
unique, `private.fn_growth_mention_opposition`, choisit la mention d'après la provenance de
l'adresse, pour le premier email comme pour les relances. Une adresse dont l'origine n'a pas de
mention connue ne reçoit aucun brouillon (l'agent le compte dans `exclus_sans_mention`, et la carte
de l'agent l'affiche) : adresse changée depuis l'import, fiche CRM corrigée à la main pour un
établissement importé, origine inconnue du code (§4 ter). Défaut porté
par le code, modifiable par la clé facultative `prospection_mention_opposition_annuaire_pa` : si vous
modifiez un jour la phrase d'opposition de la mention historique, modifiez aussi celle-ci.

Base retenue pour ces adresses (sources lues le 24/11/2026) :
- CNIL, [« La prospection commerciale par courrier électronique »](https://www.cnil.fr/fr/la-prospection-commerciale-par-courrier-electronique-sms-mms-et-automate-dappel)
  (page datée du 10/06/2026, doctrine de l'autorité), onglet consacré aux professionnels : deux
  règles, l'information et l'opposition simple et gratuite, et ce rappel : « Les adresses génériques
  de type info[@]nomsociete.fr, contact[@]nomsociete.fr ou commande[@]nomsociete.fr, qui concernent
  de personnes morales, ne sont pas soumises aux principes rappelés ci-dessus. » ;
- [CPCE, art. L34-5](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000042155961) (texte
  légal) : le consentement préalable vise la prospection « utilisant les coordonnées d'une personne
  physique » ; dans tous les cas, l'émetteur doit être identifiable et indiquer des « coordonnées
  valables » pour demander l'arrêt. La page porte une note, lue le 24/11/2026 : par sa décision
  n° 2026-1210 QPC du 25 juin 2026, le Conseil constitutionnel a déclaré contraires à la Constitution
  les sixième, huitième et avant-dernier alinéas de cet article, avec une abrogation reportée au
  31 octobre 2027. Ce ne sont pas les alinéas cités ici (le premier, sur le consentement, et celui sur
  l'identité de l'émetteur) ; la décision elle-même n'a pas été lue.
- Mentions légales de pour-les-personnes-agees.gouv.fr (conditions de réutilisation, citées au
  §4 ter) : réutilisation libre et gratuite, sauf contenus contenant des données personnelles, et
  demande d'être contacté par qui réutilise les contenus. Ce contact n'a pas été pris.
- Choix de conformité Jolene : ne reprendre que des adresses qui ne nomment personne (tri du §4 ter),
  dire quand même l'origine de l'adresse et offrir l'opposition dans chaque message, n'envoyer qu'à la
  main, garder la source et la date de chaque adresse.

Ce texte et ce choix sont une décision prise par Claude sur délégation explicite de Gabrielle du
08/11/2026, à relire par elle (HARD STOP n°4).

| Source | Force | Ce qu'elle impose |
|---|---|---|
| [CPCE art. L34-5](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000042155961) | texte légal | Consentement préalable pour la prospection par email d'une **personne physique** ; dans tous les cas, identité de l'émetteur et moyen valable de demander l'arrêt |
| [RGPD art. 14.3.b et art. 21](https://eur-lex.europa.eu/legal-content/FR/TXT/?uri=CELEX:32016R0679) | texte légal | Informer de la source des données au plus tard à la première communication ; droit d'opposition à la prospection, sans condition |
| [CNIL, prospection par courrier électronique](https://www.cnil.fr/fr/la-prospection-commerciale-par-courrier-electronique-sms-mms-et-automate-dappel) | doctrine de l'autorité | B2B sans consentement préalable si (1) le message est en lien avec la profession, (2) la personne est informée de l'origine des données et de la finalité, (3) elle peut s'opposer simplement |
| Envoi manuel depuis Gmail, quota de 20/j, STOP revérifié, cibles = établissements (personnes morales) via adresses professionnelles | choix de conformité Jolene | Délivrabilité, réputation, aucune automatisation d'envoi |

Choix de conformité proposés :
- **Pas de prospection des soignants particuliers.** Les 170 886 emails RPPS ne sont pas utilisés,
  car le consentement préalable est requis (L34-5).
- Les emails de réactivation ne visent que des inscrits (relation existante). Ils respectent
  `preferences_notifications.canal_email` et rappellent que les préférences se gèrent dans le compte.
- Les posts sont publiés à la main dans des groupes publics : pas d'auto-post, pas de scraping des
  membres (règles Meta).

Les emails reprennent uniquement des affirmations déjà publiques sur `/recruter-soignants` :
15 % HT de commission, sans abonnement, contrôle de l'identité et des qualifications (RPPS lorsqu'il
existe), contrats et facturation automatiques. Il n'y a aucune mention réglementaire.

Garde-fous du code :
- Appels (24/11/2026). Choix de conformité Jolene, sans règle de droit affichée : les fiches ne visent
  que le numéro publié de l'établissement dans les annuaires publics (FINESS, Annuaire Santé), jamais un
  particulier ; la fondatrice appelle elle-même ; le script propose de ne plus être rappelé, et « STOP »
  ou « Pas intéressé » sont définitifs pour tous les canaux. Source lue le 24/11/2026 : CNIL,
  [« Prospection commerciale par téléphone (hors automate d'appel) : quelles sont les règles ? »](https://www.cnil.fr/fr/prospection-commerciale-par-telephone-hors-automate-dappel-quelles-sont-les-regles)
  (page datée du 10/06/2026, doctrine de l'autorité). Elle indique que les règles ont changé le
  11/08/2026 : consentement préalable pour les particuliers (la page renvoie alors, sous son onglet
  consacré aux consommateurs, à l'article L. 223-1 du code de la consommation), et, pour les
  professionnels, deux règles,
  « Information » et « Opposition simple et gratuite », la prospection pouvant se fonder sur l'intérêt
  légitime « lorsque l'objet de la sollicitation est en rapport avec la profession de la personne
  démarchée ». D'où les deux dernières phrases du script (origine du numéro, possibilité de ne plus
  être rappelé) et l'affichage de la source sur la fiche. Aucun texte n'est cité à l'interlocuteur.
  Le texte de l'article L. 223-1 n'a pas été relu sur Légifrance dans ce lot : il n'est invoqué par
  aucune phrase du script. Ces deux phrases du script sont une décision prise par Claude sur
  délégation explicite de Gabrielle du 08/11/2026, à relire par elle (HARD STOP n°4).
- Un **prédicat unique**, `private.fn_growth_destinataire_bloque`, sert aux agents comme à la
  validation. Il refuse un compte supprimé, les emails désactivés (préférence globale ou événement
  `SERIE_ONBOARDING`), les oppositions STOP et, en dernier, les adresses MSSanté (motif `MSSANTE`,
  affiché « Destinataire invalide » à la validation).
- La visibilité d'une mission vient de `fn_mission_publique`.
- Les brouillons d'un compte supprimé sont effacés.
- Un brouillon non envoyé, même validé, expire.
- Après le dernier email, la séquence CRM s'arrête. Depuis le 18/12/2026 (§ 4 quater), l'agent ne prépare plus qu'une relance (étape 2), et c'est le constat d'envoi de cette étape 2 qui ferme la séquence (une étape 3 restée d'une ancienne file la ferme aussi).
- Écart connu (A4, non bloquant) : quand un compte est supprimé, ses brouillons sont effacés au
  passage suivant des agents (quotidien une fois activés, ou « Préparer maintenant »). D'ici là, ils
  restent visibles des seuls admins, et aucun envoi n'est possible : la validation revérifie le compte
  et efface le brouillon. La correction complète consiste à purger les brouillons dans le parcours de
  suppression de compte (`fn_supprimer_mon_compte*`), ce qui sort du périmètre de cette PR.
- Une relance validée puis expirée bloque l'étape suivante de ce contact. C'est un choix prudent :
  l'email a pu partir sans constat. Le contact reste suivi dans le CRM.

## 6. Ce qui attend le feu vert de Gabrielle

1. **Merge de cette PR** (tiering B9 : nouvelles tables RLS, RPC SECURITY DEFINER, GRANT ; HARD
   STOP n°4 sur le wording du §5).
2. **Activation** : dans Admin → Agents de croissance → onglet Agents, cliquer sur « Activer la
   préparation automatique ». Les brouillons arrivent ensuite chaque matin à 06:50 (heure de Paris).
   On peut aussi cliquer sur « Préparer maintenant » pour en avoir tout de suite.
3. **Premiers envois réels** : c'est la fondatrice qui valide et envoie chaque email depuis son Gmail.
4. **Réactivation des imports BOAMP, BMO et FINESS** (crons en pause) : à rejouer après correction
   de l'authentification de service, une source à la fois, en surveillant le CPU.
5. **`automatisations_marketing_actives=true`** (relance, digest, avis) : non recommandé avant
   d'avoir ajouté le lien de désinscription en 1 clic et le respect de `preferences_notifications`
   dans ces trois Edge Functions.
6. **Activer Vercel Web Analytics** (ou un équivalent sans cookie) pour mesurer le trafic SEO.
7. **Instruction juridique** de l'argument « vacation directe vs intérim » (§3) avant tout usage public.
8. **Annuaire des établissements pour personnes âgées (§4 ter)** : décider s'il faut écrire à la CNSA,
   dont le site demande à être contacté par qui réutilise ses contenus ; décider du texte de la
   mention d'opposition des adresses saisies à la main (aujourd'hui elles reçoivent la mention
   historique, fausse pour elles ; le verrou est prêt en base, l'écran Sales reste à brancher avec
   sa recette) ; décider si les adresses au seul nom de la structure (1 610, dont 94 dans les
   départements pilotes) sont à reprendre, après en avoir lu un échantillon : certaines sont le nom
   d'une personne qui a donné son nom à l'établissement.
