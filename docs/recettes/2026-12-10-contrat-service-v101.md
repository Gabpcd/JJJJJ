# Contrat de service établissement v1.0.1 : assiette et taux de commission

Recette du 10 décembre 2026. Branche `fix/contrat-service-v101-assiette-commission`.

## Décision et sources

Décision prise par Claude sur délégation explicite de la fondatrice du 10/12/2026 (« Prends toutes les
décisions ») ; feu vert B9 de la fondatrice du 24/11/2026 (« t'as mon go pour tout faire et tout merger
meme paiements etc »). Voie 1 de `docs/COMMISSION_ASSIETTE_ECART.md` (branche
`claude/textes-commission-confidentialite-71790f`) : le contrat est mis en accord avec l'article 2 des
CGV et avec le calcul. Le calcul et les CGV ne changent pas.

- § 4.3 : l'assiette reprend mot pour mot l'article 2 des CGV (`src/pages/PageCGV.tsx:36`, texte
  existant) ; les heures retenues décrivent le serveur (comportement du serveur).
- § 4.4 : le taux est figé à l'assignation, le montant résulte de ce taux appliqué à la base
  (comportement du serveur ; « taux » au lieu de « commission » : choix de conformité Jolene).
- Définitions lues en production le 10/12/2026 (md5 de `prosrc`) : `dec_calculer_finance_mission`
  `26a5d74a…`, `fn_calculer_financier_mission` `0c3fc926…`, `dec_calculer_commission` `2767aab4…`,
  `fn_geler_mission_a_assignation` `75b4fa60…`, `fn_signer_contrat_service` `63a4c9d3…` (point de
  départ de la redéfinition, garde-fou 9.0 n°2).
- Aucun établissement réel signataire au 10/12/2026 : 14 établissements marqués signés, tous des
  comptes de test ; une seule ligne de preuve (v1.0, 24/06/2026, compte de test). Rien n'est modifié
  pour eux.
- Dérive corrigée au passage : depuis le 04/08/2026 (`870be807f`), le texte affiché sous « v1.0 » ne
  correspondait plus à l'empreinte du modèle attendue par le serveur (`11202a83…`, texte du 14/07).
  Le test `src/constantes/contratServiceEtablissement.test.ts` lie désormais texte, sha256, version et
  dernière définition SQL.
- Écarts connus laissés au lot v1.1 : § 2.3 et 6.1 (bulletins de paie « établis » par Jolene),
  § 7.2 (DPA « annexé », inexistant). Point ouvert pour un conseil : « indemnités » au § 4.3 pour un
  CDD (le Code du travail parle d'indemnité de fin de contrat ; « IFM » vient d'un autre régime) ;
  aucun terme nouveau n'est introduit dans le contrat.

## Compatibilité

- **Android 1.0.9 (26)** : bundle web embarqué, texte v1.0, appel avec `p_version: 'v1.0'`. Après la
  migration, la signature est refusée avec « Cette version du contrat n'est plus proposée. Rechargez
  la page ; depuis l'application Android, signez le contrat sur jolene.app. », affiché tel quel
  (`ActiverEtablissement`, tag `mobile-native-source-android-26`, lignes 281 et 287). Refus
  volontaire : accepter `v1.0` lierait la preuve au texte du 14/07 alors que l'app affiche celui du
  04/08, et créerait un premier signataire réel du § 4.3 fautif. Aucune OTA possible (le diff touche
  `supabase/`) ; signature sur le site ; suite : Android 1.0.10. Consigné dans
  `docs/mobile-swift/DECISION_ANDROID.md` (§ 2).
- **iOS Swift 2.0.0** : aucune signature dans l'app ; `CONTRAT_SERVICE_REQUIS` ouvre
  `https://jolene.app/etablissement/activer` dans Safari, donc le web à jour.
- **Fenêtre entre Vercel et `deploy-supabase`** : web à jour et base ancienne → « Version du contrat
  non reconnue » ; base migrée et page web ancienne → le message ci-dessus. Aucune preuve n'est
  enregistrée pour un texte non affiché.
- **Comptes déjà signés** : la ligne « contrat signé » affiche la version de la signature active
  (lecture directe de `contrats_service_signatures`, politique `css_select` : `etablissement_id =
  mon_etablissement_id()`), jamais la version courante du modèle ; sans preuve lisible, aucun numéro.

## Article d'aide `etab-comprendre-commission-jolene`

Migration `20261210200100` : mise à jour par slug, seulement si le texte a le md5 lu en production le
10/12/2026 (`8793e27b168b1f58ab5d53f75abb3b41`) ; nouveau md5 `c230cbbd9092131f1f89633e591ec7f1`.
Sans effet si l'article est déjà à jour ou absent. **Si l'article du staging diffère de la
production**, le job SQL de la PR est rouge avec « Article etab-comprendre-commission-jolene modifié
depuis la lecture du 10/12/2026 (md5 <lu>, attendu 8793e27b…) ». Que faire : ne pas assouplir la
garde ; relire le texte du staging (éditeur SQL, SELECT seul), et soit le remettre à la version de
production par la voie habituelle du staging si l'écart vient d'un essai, soit, si l'écart est
légitime, ajouter son md5 aux versions acceptées dans une nouvelle revue. L'article `cgu-jolene`
(non publié) n'est pas touché.

## À reprendre avec le lot contrat v1.1 (aucun fichier du lot n'est modifié ici)

- `tests/fixtures/contrat-service-v11/catalogue-attendu.json:84` épingle
  `public.fn_signer_contrat_service(text,text,text,text,text)` à `aa66e115…` : la valeur changera après
  cette migration, à recapturer avec le reste du catalogue (avec la revue des sept objets de #1220).
- `tests/security/contrat-service-v11.test.sql:107-108` appelle `fn_signer_contrat_service('v1.0', …)`
  et attend un succès en `v1.0` (« Client legacy refusé ») : la v1.0 est désormais refusée ; le
  scénario legacy doit signer en `v1.0.1`, et tester le refus de `v1.0`.
- `tests/fixtures/contrat-service-v11/draft.sql:374` : `fn_lire_contrat_service_signe` ne traite
  comme preuve historique sans document que `version = 'v1.0'` ; elle doit aussi accepter `'v1.0.1'`
  (sinon `DOCUMENT_INDISPONIBLE` pour les signatures faites avec cette version).
- Le texte v1.1 rendu par le serveur (`draft.sql:150,152`) doit reprendre les § 4.3 et 4.4 de la
  v1.0.1.

## Témoin du seed Connect : recalage après application au staging

**Fait le 10/12/2026, par la PR #1222 (merge `abfbac194`), autrement que par la procédure ci-dessous.**
Référence : `docs/recettes/2026-10-16-catalogue-fixture-connect.md`, « Second recalage du 10 décembre 2026 ».
Ce qui y est établi :

- `20261210200000` et `20261210200100` ont été appliquées au staging à 16:24 UTC par le bootstrap du job SQL
  de la PR #1227 (run `48592157165`), avec `20261210110000` (#1223, appliquée à 14:27 UTC) entre deux lectures
  du témoin ;
- le témoin a refusé sur #1222 à 17:15 UTC (run `48600831120`) : routines `df8960642e8e076993ef69cdf3bc127c`,
  triggers `db77cfc764c59df58acedfca716b6dca` (le trigger vient de `20261210110000`) ;
- `REVIEWED_CATALOGUE` porte depuis #1222 ces deux valeurs, colonnes inchangées
  (`79d1a31741f690a651a66f1abce9f767`).

Méthode retenue : la chaîne des journaux de CI entre deux lectures du témoin, pas la reconstruction décrite
ci-dessous. Les md5 de `fn_signer_contrat_service` donnés au point 2 (`3098ef81…`, `a98f0248…`) n'ont donc
pas été comparés à une lecture du staging : ce document ne les établit pas comme les valeurs installées. Les
limites du recalage (modification manuelle non exclue, empreintes non reproductibles hors du staging) sont dans
le document de référence. Le même document annonce que ce verrou se périme au premier bootstrap qui applique
`20261210210000` (#1227). Témoin vert avec ce verrou : run `48604499320` sur la tête `b0bc0739c` de #1222,
lecture du témoin à 17:28:53 UTC, phase `complete`, run terminé à 17:33:49 UTC (journal du run et commentaire de
la PR #1222, relus le 12/12/2026 ; le dépôt ne le consigne pas).
Que ce bootstrap ait eu lieu depuis n'est pas établi ici.

Procédure d'origine, conservée pour une prochaine redéfinition de routine :

La migration redéfinit une routine ; l'empreinte `routines` de `REVIEWED_CATALOGUE`
(`scripts/ci/connect-test-fixture-rollback.mjs`) sera périmée dès que le bootstrap de la PR l'aura
appliquée au staging. Elle ne peut pas être calculée sans lire le staging (la production a d'autres
routines : 1 197 contre plus de 1 221). La PR ne touche pas les fichiers du témoin, qui ne s'y exécute
donc pas. Procédure, sur `origin/main` à jour (après #1222) :

1. Lire sur le staging, en `BEGIN READ ONLY`, la sortie de `catalogueSqlFixture()`
   (`scripts/ci/connect-test-fixture-sql.mjs`).
2. Provenance attendue : une seule routine change, `public.fn_signer_contrat_service(text,text,text,text,text)`.
   `md5(pg_get_functiondef)` passe de `cb2e86717d3f095acb5bf2585392d850` à
   `3098ef81715ce91a161332e9a9a86491` (`md5(prosrc)` : `63a4c9d3…` → `a98f0248aa89efa995c3ee482e026323`) ;
   droits inchangés `{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}`. La
   migration de l'article ne crée aucune routine ; triggers et colonnes inchangés.
3. Reconstruction : dans l'agrégat lu, remplacer le md5 de cette fonction par `cb2e8671…` ; on doit
   retrouver exactement la valeur épinglée. Sinon, une autre migration est passée : la tracer aussi.
4. Poser la valeur lue dans un commit séparé, après revue, et la consigner dans
   `docs/recettes/2026-10-16-catalogue-fixture-connect.md`. Jamais de réépinglage automatique.

Ces deux md5 dépendent du corps exact de la fonction : après tout rebase qui le modifie, les
recalculer (corps entre les tags `$signer_contrat_v101$`, en-tête et pied de `pg_get_functiondef`
lus en production).

## Preuves

Simulation (réponses simulées) et banc local seulement ; ni staging, ni production, ni appareil.

- `npx tsc -b`, `npm run test:guards` (19/19), les 40 étapes `node --test` de `validate-pr.yml`.
- Vitest ciblé : `src/constantes/contratServiceEtablissement.test.ts`,
  `src/lib/contratEtablissement.test.ts`, `tests/admin/security/etablissement-verification-trigger.test.ts`,
  `tests/admin/security/security-definer-manifest.test.ts`.
- Banc PGlite (structures minimales, migrations telles quelles) : refus `v1.0`, signature `v1.0.1` et
  empreinte serveur, droits, inventaire, article (mise à jour, idempotence, échec sur md5 inattendu,
  absence).
- Playwright `e2e/recette-complete-contrat-service-v101.spec.ts`, iPhone 390 × 844 (WebKit) et
  ordinateur 1440 × 900 (Chromium).

### Dumps ARIA

Copiés depuis la sortie de la recette du 10/12/2026 (`RECETTE_DIR`). Les dumps ordinateur (1440 × 900) sont identiques à ceux de l'iPhone (390 × 844), à une différence près : le bouton « Retour » de l'en-tête, absent sur iPhone.

#### iPhone : `contrat-v101-avant-signature`

```yaml
- main:
  - heading "Activer mon établissement" [level=1]:
    - img
    - text: Activer mon établissement
  - paragraph: Signez le contrat de service et vérifiez votre établissement pour publier des missions.
  - img
  - paragraph: Activation en cours
  - paragraph: Étape 1 — contrat de service à compléter.
  - button "Signer le contrat":
    - text: Signer le contrat
    - img
  - img
  - paragraph: 1. Contrat de service
  - paragraph: Signature électronique du contrat plateforme Jolene
  - text: À compléter
  - paragraph: Contrat de service Jolene — Version v1.0.1
  - heading "Contrat de service Jolene" [level=1]
  - separator
  - heading "Parties" [level=2]
  - paragraph:
    - strong: JOLENE
    - text: ", société par actions simplifiée unipersonnelle au capital de 1 000 euros, immatriculée au Registre du Commerce et des Sociétés de Paris sous le numéro 103 305 744, dont le siège social est situé 103 rue de Vaugirard, 75006 Paris, représentée par Madame Gabrielle Nahida Lina PICARD, en sa qualité de Présidente,"
  - paragraph: ci-après dénommée « Jolene »,
  - paragraph:
    - strong: "ET :"
  - paragraph:
    - strong: Résidence Camille — recette
    - text: ", établissement de santé de type EHPAD, SIRET 12345678900011, situé 10 rue de la Recette, 75001, Paris, contact recette-etablissement@example.invalid,"
  - paragraph: ci-après dénommé « l'Établissement »,
  - paragraph: ci-après désignés ensemble « les Parties ».
  - separator
  - heading "Article 1 — Objet" [level=2]
  - paragraph: "Le présent contrat a pour objet de définir les conditions dans lesquelles Jolene met à disposition de l'Établissement la plateforme numérique jolene.app permettant de :"
  - list:
    - listitem: publier des missions de remplacement de professionnels de santé,
    - listitem: recevoir des candidatures de soignants inscrits sur la plateforme,
    - listitem: assigner les missions et gérer leur exécution,
    - listitem: gérer la facturation et le paiement des prestations.
  - separator
  - heading "Article 2 — Nature de la relation" [level=2]
  - paragraph: 2.1 Jolene agit en qualité d'intermédiaire technique et de mandataire de facturation au sens de l'article 289 I-2 du Code général des impôts pour les soignants exerçant en libéral.
  - paragraph:
    - text: 2.2 Pour les soignants en exercice salarié (CDD notamment), l'Établissement demeure
    - strong: seul employeur
    - text: du soignant. Jolene n'est en aucun cas employeur des soignants. L'Établissement assume l'intégralité des obligations légales afférentes à la qualité d'employeur, notamment le respect du Code du travail, la déclaration aux organismes sociaux, et la responsabilité de la sécurité du soignant pendant la mission.
  - paragraph: 2.3 Jolene fournit, à titre de service accessoire, l'établissement automatisé des bulletins de paie au nom de l'Établissement employeur, conformément à l'article R3243-1 du Code du travail. La responsabilité finale du contenu du bulletin et du paiement des cotisations incombe à l'Établissement.
  - separator
  - heading "Article 3 — Inscription et accès à la plateforme" [level=2]
  - paragraph: 3.1 L'Établissement déclare exercer une activité d'établissement de santé légalement constituée et autorisée à employer ou faire intervenir des professionnels de santé.
  - paragraph: "3.2 L'Établissement fournit lors de son inscription :"
  - list:
    - listitem: un numéro SIRET valide,
    - listitem: les coordonnées d'un représentant légal habilité à signer le présent contrat,
    - listitem: un relevé d'identité bancaire (RIB) pour les opérations de paiement,
    - listitem: toute pièce demandée par Jolene aux fins de vérification d'identité.
  - paragraph: 3.3 L'Établissement s'engage à maintenir ses informations à jour pendant toute la durée du contrat.
  - separator
  - heading "Article 4 — Commission Jolene" [level=2]
  - paragraph: 4.1 En contrepartie du service rendu, Jolene perçoit une commission sur chaque mission réalisée par l'intermédiaire de la plateforme.
  - paragraph: 4.2 Le taux de commission applicable est exprimé hors taxes et correspond à celui défini sur le profil Établissement au moment de l'assignation de la mission. Le taux standard est de 15 % HT. Il peut être négocié individuellement ou au niveau du groupe de santé d'appartenance.
  - paragraph: "4.3 La commission est calculée sur la base financière validée dans la Plateforme : honoraires HT pour une mission libérale, ou rémunération brute contractuelle pour une mission salariée, majorations et indemnités incluses lorsqu'elles entrent dans cette base. Les heures retenues pour cette base sont, pauses exclues, le plus élevé du total des heures prévues et du total des heures pointées, sauf lorsque la résolution d'un litige fixe les heures. La TVA au taux en vigueur s'y ajoute ; au taux de 20 %, la commission standard de 15 % HT représente 18 % TTC. Elle est due exclusivement par l'Établissement à Jolene et ne réduit jamais la rémunération du Soignant."
  - paragraph: "4.4 Le taux de commission est figé au moment de l'assignation de la mission et ne peut être modifié a posteriori sauf renégociation explicite. Le montant de la commission n'est pas figé à l'assignation : il résulte de l'application de ce taux à la base définie à l'article 4.3."
  - paragraph: 4.5 Jolene émet une facture de commission à l'Établissement selon une fréquence mensuelle ou hebdomadaire selon les modalités de la mission. Cette facture est payable à 30 jours date d'émission.
  - separator
  - heading "Article 5 — Obligations de l'Établissement" [level=2]
  - paragraph: "5.1 L'Établissement s'engage à :"
  - list:
    - listitem: décrire les missions publiées de manière sincère et complète,
    - listitem: respecter les taux de majoration légaux et conventionnels (nuit, dimanche, fériés),
    - listitem: déclarer dans les 48 heures les heures réellement travaillées par le soignant via la plateforme,
    - listitem: payer les sommes dues aux soignants (paie pour les salariés, factures pour les libéraux par l'intermédiaire de Jolene),
    - listitem: assurer les conditions de sécurité du soignant pendant la mission,
    - listitem: conclure, le cas échéant, un contrat de travail individuel (CDD notamment) avec le soignant pour les missions salariées, dans les formes et délais prévus par le Code du travail.
  - paragraph: 5.2 L'Établissement s'engage à uploader sur la plateforme une copie signée du contrat de travail conclu avec le soignant pour chaque mission salariée, au plus tard le premier jour de la mission.
  - paragraph: 5.3 L'Établissement s'engage à respecter la convention collective applicable à son secteur (FHP, FEHAP, CCU, Croix-Rouge, FPH ou autre).
  - separator
  - heading "Article 6 — Obligations de Jolene" [level=2]
  - paragraph: "6.1 Jolene s'engage à :"
  - list:
    - listitem: mettre à disposition la plateforme avec une disponibilité raisonnable (objectif 99 % mensuel hors maintenance planifiée),
    - listitem: assurer le support utilisateur durant les heures ouvrables,
    - listitem: préserver la confidentialité des données conformément au Règlement Général sur la Protection des Données (RGPD),
    - listitem: établir les factures d'honoraires libérales et les bulletins de paie salariés conformément aux obligations fiscales et sociales applicables.
  - paragraph: 6.2 Jolene n'est pas garante du choix du soignant ni de la qualité des prestations fournies par celui-ci. Elle agit comme intermédiaire neutre.
  - separator
  - heading "Article 7 — Données personnelles" [level=2]
  - paragraph: 7.1 Dans le cadre de ce contrat, chaque Partie agit en qualité de responsable de traitement pour les données qu'elle collecte directement.
  - paragraph: 7.2 Jolene est sous-traitant de l'Établissement pour le traitement des données salariés et libéraux dans le cadre de l'établissement des bulletins de paie et factures, conformément à l'article 28 du RGPD. Un accord de sous-traitance des données (DPA) est annexé au présent contrat.
  - separator
  - heading "Article 8 — Durée et résiliation" [level=2]
  - paragraph: 8.1 Le contrat est conclu pour une durée indéterminée à compter de sa signature électronique sur la plateforme.
  - paragraph: 8.2 Chaque Partie peut résilier le contrat à tout moment moyennant un préavis de 30 jours notifié par écrit.
  - paragraph: 8.3 En cas de manquement grave de l'une des Parties à ses obligations, l'autre Partie peut résilier le contrat sans préavis, sous réserve d'une mise en demeure préalable de 8 jours non suivie d'effet.
  - paragraph: 8.4 La résiliation n'éteint pas les obligations nées avant la résiliation, notamment le paiement des commissions et des sommes dues aux soignants.
  - separator
  - heading "Article 9 — Responsabilité" [level=2]
  - paragraph: 9.1 Chaque Partie est responsable des conséquences de ses propres manquements.
  - paragraph: 9.2 La responsabilité de Jolene au titre du présent contrat est plafonnée au montant des commissions effectivement perçues par Jolene au titre des 12 mois précédant le fait générateur, sauf cas de faute lourde ou intentionnelle.
  - separator
  - heading "Article 10 — Confidentialité" [level=2]
  - paragraph: Chaque Partie s'engage à conserver confidentielles toutes informations auxquelles elle pourrait avoir accès dans le cadre du présent contrat, et à ne pas les divulguer à des tiers sans autorisation écrite préalable de l'autre Partie.
  - separator
  - heading "Article 11 — Modifications" [level=2]
  - paragraph: Toute modification du présent contrat doit faire l'objet d'un avenant écrit, notifié à l'Établissement avec un préavis de 30 jours et accepté par celui-ci.
  - separator
  - heading "Article 12 — Droit applicable et juridiction" [level=2]
  - paragraph: Le présent contrat est régi par le droit français. Tout litige relatif à son exécution ou son interprétation sera soumis aux tribunaux compétents de Paris.
  - separator
  - heading "Article 13 — Signature électronique" [level=2]
  - paragraph: Le présent contrat est signé électroniquement par l'Établissement via la plateforme jolene.app. Cette signature électronique vaut accord et engagement ferme et définitif sur l'ensemble des clauses, conformément aux articles 1366 et 1367 du Code civil.
  - separator
  - paragraph:
    - strong: Version du contrat
    - text: ": v1.0.1"
  - paragraph:
    - strong: Dernière mise à jour
    - text: ": 10 décembre 2026"
  - checkbox "J'ai lu et j'accepte le contrat de service Jolene" [checked]:
    - img
  - text: J'ai lu et j'accepte le contrat de service Jolene
  - checkbox "Je certifie être habilité(e) à engager mon établissement" [checked]:
    - img
  - text: Je certifie être habilité(e) à engager mon établissement
  - paragraph: "Votre signature :"
  - paragraph: "Signez ci-dessous avec votre souris ou votre doigt :"
  - button "Effacer"
  - button "Valider la signature"
  - img
  - paragraph: 2. Vérification de l'établissement
  - paragraph: FINESS, identité et habilitation du représentant
  - text: À faire
  - paragraph: Signez d'abord le contrat de service (étape 1) pour débloquer la vérification.
  - img
  - paragraph: 3. Paiement des commissions
  - paragraph: Prélèvement SEPA recommandé — 2 minutes
  - text: Plus tard
  - paragraph: Signez le mandat SEPA une fois — plus aucune action ensuite.
  - paragraph: Les factures éligibles sont présentées automatiquement au prélèvement après leur émission. Une éventuelle option de paiement accéléré reste propre à chaque mission et n'est jamais garantie par le seul mandat SEPA.
  - button "Activer le prélèvement SEPA (2 min)"
  - button "Passer cette étape"
  - text: Jour de paie habituel de vos salariés (optionnel)
  - paragraph: "Affiché aux soignants sur vos missions salariées : « Salaire versé vers le X du mois ». La prévisibilité fait candidater."
  - textbox "Jour de paie habituel de vos salariés (optionnel)":
    - /placeholder: ex. 28
  - button "Enregistrer" [disabled]```

#### iPhone : `contrat-v101-apres-signature`

```yaml
- main:
  - heading "Activer mon établissement" [level=1]:
    - img
    - text: Activer mon établissement
  - paragraph: Signez le contrat de service et vérifiez votre établissement pour publier des missions.
  - img
  - paragraph: Activation en cours
  - paragraph: Étape 2 — vérification de l’établissement à compléter.
  - button "Vérifier mon établissement":
    - text: Vérifier mon établissement
    - img
  - img
  - paragraph: 1. Contrat de service
  - paragraph: Signature électronique du contrat plateforme Jolene
  - text: Terminé
  - img
  - paragraph: Contrat de service signé
  - paragraph: Version v1.0.1 — signé le 10/12/2026
  - img
  - paragraph: 2. Vérification de l'établissement
  - paragraph: FINESS, identité et habilitation du représentant
  - text: À compléter
  - paragraph:
    - img
    - text: Numéro FINESS
  - paragraph: Le numéro FINESS (9 chiffres) identifie votre structure dans l'Annuaire Santé officiel.
  - text: Numéro FINESS
  - textbox "Numéro FINESS":
    - /placeholder: Ex. 750100125
  - button "Vérifier"
  - paragraph:
    - img
    - text: Représentant de l'établissement
  - paragraph: Renseignez l'identité de la personne habilitée et téléversez sa pièce d'identité (CNI, passeport ou titre de séjour). Pour les petites structures, une correspondance automatique avec le dirigeant déclaré valide le rattachement.
  - text: Prénom
  - textbox "Prénom"
  - text: Nom
  - textbox "Nom":
    - /placeholder: Nom de famille
  - text: Type de document
  - combobox "Type de document":
    - option "Carte nationale d'identité" [selected]
    - option "Passeport"
    - option "Titre de séjour"
  - text: Pièce d'identité
  - button "Pièce d'identité"
  - button "Vérifier la pièce d'identité" [disabled]:
    - img
    - text: Vérifier la pièce d'identité
  - paragraph:
    - img
    - text: Justificatif de fonction
  - paragraph: Si vous êtes RH, chef de service ou délégataire, ajoutez un document officiel qui mentionne votre nom et l'établissement.
  - text: Type de justificatif
  - combobox "Type de justificatif":
    - option "Délégation de signature / pouvoir" [selected]
    - option "Décision de nomination"
    - option "Attestation employeur (revue manuelle)"
    - option "Fiche de poste (revue manuelle)"
    - option "Contrat de travail (revue manuelle)"
  - text: Justificatif de fonction
  - button "Justificatif de fonction"
  - paragraph: Vérifiez d'abord la pièce d'identité du représentant.
  - button "Vérifier le justificatif" [disabled]:
    - img
    - text: Vérifier le justificatif
  - paragraph:
    - img
    - text: E-mail de contact (optionnel)
  - paragraph: Confirmez l'adresse utilisée pour les notifications. L'e-mail seul ne remplace pas la preuve d'habilitation du représentant.
  - text: E-mail professionnel
  - textbox "E-mail professionnel":
    - /placeholder: prenom.nom@etablissement.fr
    - text: recette-etablissement@example.invalid
  - button "Envoyer le lien"
  - img
  - paragraph: Si aucune de ces méthodes n'aboutit, un administrateur Jolene validera manuellement votre rattachement après examen de votre dossier.
  - img
  - paragraph: 3. Paiement des commissions
  - paragraph: Prélèvement SEPA recommandé — 2 minutes
  - text: Plus tard
  - paragraph: Signez le mandat SEPA une fois — plus aucune action ensuite.
  - paragraph: Les factures éligibles sont présentées automatiquement au prélèvement après leur émission. Une éventuelle option de paiement accéléré reste propre à chaque mission et n'est jamais garantie par le seul mandat SEPA.
  - button "Activer le prélèvement SEPA (2 min)"
  - button "Passer cette étape"
  - text: Jour de paie habituel de vos salariés (optionnel)
  - paragraph: "Affiché aux soignants sur vos missions salariées : « Salaire versé vers le X du mois ». La prévisibilité fait candidater."
  - textbox "Jour de paie habituel de vos salariés (optionnel)":
    - /placeholder: ex. 28
  - button "Enregistrer" [disabled]```

#### iPhone : `contrat-v101-refus-version-retiree`

```yaml
- main:
  - heading "Activer mon établissement" [level=1]:
    - img
    - text: Activer mon établissement
  - paragraph: Signez le contrat de service et vérifiez votre établissement pour publier des missions.
  - img
  - paragraph: Activation en cours
  - paragraph: Étape 1 — contrat de service à compléter.
  - button "Signer le contrat":
    - text: Signer le contrat
    - img
  - img
  - paragraph: 1. Contrat de service
  - paragraph: Signature électronique du contrat plateforme Jolene
  - text: À compléter
  - paragraph: Contrat de service Jolene — Version v1.0.1
  - heading "Contrat de service Jolene" [level=1]
  - separator
  - heading "Parties" [level=2]
  - paragraph:
    - strong: JOLENE
    - text: ", société par actions simplifiée unipersonnelle au capital de 1 000 euros, immatriculée au Registre du Commerce et des Sociétés de Paris sous le numéro 103 305 744, dont le siège social est situé 103 rue de Vaugirard, 75006 Paris, représentée par Madame Gabrielle Nahida Lina PICARD, en sa qualité de Présidente,"
  - paragraph: ci-après dénommée « Jolene »,
  - paragraph:
    - strong: "ET :"
  - paragraph:
    - strong: Résidence Camille — recette
    - text: ", établissement de santé de type EHPAD, SIRET 12345678900011, situé 10 rue de la Recette, 75001, Paris, contact recette-etablissement@example.invalid,"
  - paragraph: ci-après dénommé « l'Établissement »,
  - paragraph: ci-après désignés ensemble « les Parties ».
  - separator
  - heading "Article 1 — Objet" [level=2]
  - paragraph: "Le présent contrat a pour objet de définir les conditions dans lesquelles Jolene met à disposition de l'Établissement la plateforme numérique jolene.app permettant de :"
  - list:
    - listitem: publier des missions de remplacement de professionnels de santé,
    - listitem: recevoir des candidatures de soignants inscrits sur la plateforme,
    - listitem: assigner les missions et gérer leur exécution,
    - listitem: gérer la facturation et le paiement des prestations.
  - separator
  - heading "Article 2 — Nature de la relation" [level=2]
  - paragraph: 2.1 Jolene agit en qualité d'intermédiaire technique et de mandataire de facturation au sens de l'article 289 I-2 du Code général des impôts pour les soignants exerçant en libéral.
  - paragraph:
    - text: 2.2 Pour les soignants en exercice salarié (CDD notamment), l'Établissement demeure
    - strong: seul employeur
    - text: du soignant. Jolene n'est en aucun cas employeur des soignants. L'Établissement assume l'intégralité des obligations légales afférentes à la qualité d'employeur, notamment le respect du Code du travail, la déclaration aux organismes sociaux, et la responsabilité de la sécurité du soignant pendant la mission.
  - paragraph: 2.3 Jolene fournit, à titre de service accessoire, l'établissement automatisé des bulletins de paie au nom de l'Établissement employeur, conformément à l'article R3243-1 du Code du travail. La responsabilité finale du contenu du bulletin et du paiement des cotisations incombe à l'Établissement.
  - separator
  - heading "Article 3 — Inscription et accès à la plateforme" [level=2]
  - paragraph: 3.1 L'Établissement déclare exercer une activité d'établissement de santé légalement constituée et autorisée à employer ou faire intervenir des professionnels de santé.
  - paragraph: "3.2 L'Établissement fournit lors de son inscription :"
  - list:
    - listitem: un numéro SIRET valide,
    - listitem: les coordonnées d'un représentant légal habilité à signer le présent contrat,
    - listitem: un relevé d'identité bancaire (RIB) pour les opérations de paiement,
    - listitem: toute pièce demandée par Jolene aux fins de vérification d'identité.
  - paragraph: 3.3 L'Établissement s'engage à maintenir ses informations à jour pendant toute la durée du contrat.
  - separator
  - heading "Article 4 — Commission Jolene" [level=2]
  - paragraph: 4.1 En contrepartie du service rendu, Jolene perçoit une commission sur chaque mission réalisée par l'intermédiaire de la plateforme.
  - paragraph: 4.2 Le taux de commission applicable est exprimé hors taxes et correspond à celui défini sur le profil Établissement au moment de l'assignation de la mission. Le taux standard est de 15 % HT. Il peut être négocié individuellement ou au niveau du groupe de santé d'appartenance.
  - paragraph: "4.3 La commission est calculée sur la base financière validée dans la Plateforme : honoraires HT pour une mission libérale, ou rémunération brute contractuelle pour une mission salariée, majorations et indemnités incluses lorsqu'elles entrent dans cette base. Les heures retenues pour cette base sont, pauses exclues, le plus élevé du total des heures prévues et du total des heures pointées, sauf lorsque la résolution d'un litige fixe les heures. La TVA au taux en vigueur s'y ajoute ; au taux de 20 %, la commission standard de 15 % HT représente 18 % TTC. Elle est due exclusivement par l'Établissement à Jolene et ne réduit jamais la rémunération du Soignant."
  - paragraph: "4.4 Le taux de commission est figé au moment de l'assignation de la mission et ne peut être modifié a posteriori sauf renégociation explicite. Le montant de la commission n'est pas figé à l'assignation : il résulte de l'application de ce taux à la base définie à l'article 4.3."
  - paragraph: 4.5 Jolene émet une facture de commission à l'Établissement selon une fréquence mensuelle ou hebdomadaire selon les modalités de la mission. Cette facture est payable à 30 jours date d'émission.
  - separator
  - heading "Article 5 — Obligations de l'Établissement" [level=2]
  - paragraph: "5.1 L'Établissement s'engage à :"
  - list:
    - listitem: décrire les missions publiées de manière sincère et complète,
    - listitem: respecter les taux de majoration légaux et conventionnels (nuit, dimanche, fériés),
    - listitem: déclarer dans les 48 heures les heures réellement travaillées par le soignant via la plateforme,
    - listitem: payer les sommes dues aux soignants (paie pour les salariés, factures pour les libéraux par l'intermédiaire de Jolene),
    - listitem: assurer les conditions de sécurité du soignant pendant la mission,
    - listitem: conclure, le cas échéant, un contrat de travail individuel (CDD notamment) avec le soignant pour les missions salariées, dans les formes et délais prévus par le Code du travail.
  - paragraph: 5.2 L'Établissement s'engage à uploader sur la plateforme une copie signée du contrat de travail conclu avec le soignant pour chaque mission salariée, au plus tard le premier jour de la mission.
  - paragraph: 5.3 L'Établissement s'engage à respecter la convention collective applicable à son secteur (FHP, FEHAP, CCU, Croix-Rouge, FPH ou autre).
  - separator
  - heading "Article 6 — Obligations de Jolene" [level=2]
  - paragraph: "6.1 Jolene s'engage à :"
  - list:
    - listitem: mettre à disposition la plateforme avec une disponibilité raisonnable (objectif 99 % mensuel hors maintenance planifiée),
    - listitem: assurer le support utilisateur durant les heures ouvrables,
    - listitem: préserver la confidentialité des données conformément au Règlement Général sur la Protection des Données (RGPD),
    - listitem: établir les factures d'honoraires libérales et les bulletins de paie salariés conformément aux obligations fiscales et sociales applicables.
  - paragraph: 6.2 Jolene n'est pas garante du choix du soignant ni de la qualité des prestations fournies par celui-ci. Elle agit comme intermédiaire neutre.
  - separator
  - heading "Article 7 — Données personnelles" [level=2]
  - paragraph: 7.1 Dans le cadre de ce contrat, chaque Partie agit en qualité de responsable de traitement pour les données qu'elle collecte directement.
  - paragraph: 7.2 Jolene est sous-traitant de l'Établissement pour le traitement des données salariés et libéraux dans le cadre de l'établissement des bulletins de paie et factures, conformément à l'article 28 du RGPD. Un accord de sous-traitance des données (DPA) est annexé au présent contrat.
  - separator
  - heading "Article 8 — Durée et résiliation" [level=2]
  - paragraph: 8.1 Le contrat est conclu pour une durée indéterminée à compter de sa signature électronique sur la plateforme.
  - paragraph: 8.2 Chaque Partie peut résilier le contrat à tout moment moyennant un préavis de 30 jours notifié par écrit.
  - paragraph: 8.3 En cas de manquement grave de l'une des Parties à ses obligations, l'autre Partie peut résilier le contrat sans préavis, sous réserve d'une mise en demeure préalable de 8 jours non suivie d'effet.
  - paragraph: 8.4 La résiliation n'éteint pas les obligations nées avant la résiliation, notamment le paiement des commissions et des sommes dues aux soignants.
  - separator
  - heading "Article 9 — Responsabilité" [level=2]
  - paragraph: 9.1 Chaque Partie est responsable des conséquences de ses propres manquements.
  - paragraph: 9.2 La responsabilité de Jolene au titre du présent contrat est plafonnée au montant des commissions effectivement perçues par Jolene au titre des 12 mois précédant le fait générateur, sauf cas de faute lourde ou intentionnelle.
  - separator
  - heading "Article 10 — Confidentialité" [level=2]
  - paragraph: Chaque Partie s'engage à conserver confidentielles toutes informations auxquelles elle pourrait avoir accès dans le cadre du présent contrat, et à ne pas les divulguer à des tiers sans autorisation écrite préalable de l'autre Partie.
  - separator
  - heading "Article 11 — Modifications" [level=2]
  - paragraph: Toute modification du présent contrat doit faire l'objet d'un avenant écrit, notifié à l'Établissement avec un préavis de 30 jours et accepté par celui-ci.
  - separator
  - heading "Article 12 — Droit applicable et juridiction" [level=2]
  - paragraph: Le présent contrat est régi par le droit français. Tout litige relatif à son exécution ou son interprétation sera soumis aux tribunaux compétents de Paris.
  - separator
  - heading "Article 13 — Signature électronique" [level=2]
  - paragraph: Le présent contrat est signé électroniquement par l'Établissement via la plateforme jolene.app. Cette signature électronique vaut accord et engagement ferme et définitif sur l'ensemble des clauses, conformément aux articles 1366 et 1367 du Code civil.
  - separator
  - paragraph:
    - strong: Version du contrat
    - text: ": v1.0.1"
  - paragraph:
    - strong: Dernière mise à jour
    - text: ": 10 décembre 2026"
  - checkbox "J'ai lu et j'accepte le contrat de service Jolene" [checked]:
    - img
  - text: J'ai lu et j'accepte le contrat de service Jolene
  - checkbox "Je certifie être habilité(e) à engager mon établissement" [checked]:
    - img
  - text: Je certifie être habilité(e) à engager mon établissement
  - paragraph: "Votre signature :"
  - paragraph: "Signez ci-dessous avec votre souris ou votre doigt :"
  - button "Effacer"
  - button "Valider la signature"
  - img
  - paragraph: 2. Vérification de l'établissement
  - paragraph: FINESS, identité et habilitation du représentant
  - text: À faire
  - paragraph: Signez d'abord le contrat de service (étape 1) pour débloquer la vérification.
  - img
  - paragraph: 3. Paiement des commissions
  - paragraph: Prélèvement SEPA recommandé — 2 minutes
  - text: Plus tard
  - paragraph: Signez le mandat SEPA une fois — plus aucune action ensuite.
  - paragraph: Les factures éligibles sont présentées automatiquement au prélèvement après leur émission. Une éventuelle option de paiement accéléré reste propre à chaque mission et n'est jamais garantie par le seul mandat SEPA.
  - button "Activer le prélèvement SEPA (2 min)"
  - button "Passer cette étape"
  - text: Jour de paie habituel de vos salariés (optionnel)
  - paragraph: "Affiché aux soignants sur vos missions salariées : « Salaire versé vers le X du mois ». La prévisibilité fait candidater."
  - textbox "Jour de paie habituel de vos salariés (optionnel)":
    - /placeholder: ex. 28
  - button "Enregistrer" [disabled]```

#### iPhone : `contrat-v101-compte-signe-v10`

```yaml
- main:
  - heading "Activer mon établissement" [level=1]:
    - img
    - text: Activer mon établissement
  - paragraph: Signez le contrat de service et vérifiez votre établissement pour publier des missions.
  - img
  - paragraph: Activation en cours
  - paragraph: Étape 2 — vérification de l’établissement à compléter.
  - button "Vérifier mon établissement":
    - text: Vérifier mon établissement
    - img
  - img
  - paragraph: 1. Contrat de service
  - paragraph: Signature électronique du contrat plateforme Jolene
  - text: Terminé
  - img
  - paragraph: Contrat de service signé
  - paragraph: Version v1.0 — signé le 24/06/2026
  - img
  - paragraph: 2. Vérification de l'établissement
  - paragraph: FINESS, identité et habilitation du représentant
  - text: À compléter
  - paragraph:
    - img
    - text: Numéro FINESS
  - paragraph: Le numéro FINESS (9 chiffres) identifie votre structure dans l'Annuaire Santé officiel.
  - text: Numéro FINESS
  - textbox "Numéro FINESS":
    - /placeholder: Ex. 750100125
  - button "Vérifier"
  - paragraph:
    - img
    - text: Représentant de l'établissement
  - paragraph: Renseignez l'identité de la personne habilitée et téléversez sa pièce d'identité (CNI, passeport ou titre de séjour). Pour les petites structures, une correspondance automatique avec le dirigeant déclaré valide le rattachement.
  - text: Prénom
  - textbox "Prénom"
  - text: Nom
  - textbox "Nom":
    - /placeholder: Nom de famille
  - text: Type de document
  - combobox "Type de document":
    - option "Carte nationale d'identité" [selected]
    - option "Passeport"
    - option "Titre de séjour"
  - text: Pièce d'identité
  - button "Pièce d'identité"
  - button "Vérifier la pièce d'identité" [disabled]:
    - img
    - text: Vérifier la pièce d'identité
  - paragraph:
    - img
    - text: Justificatif de fonction
  - paragraph: Si vous êtes RH, chef de service ou délégataire, ajoutez un document officiel qui mentionne votre nom et l'établissement.
  - text: Type de justificatif
  - combobox "Type de justificatif":
    - option "Délégation de signature / pouvoir" [selected]
    - option "Décision de nomination"
    - option "Attestation employeur (revue manuelle)"
    - option "Fiche de poste (revue manuelle)"
    - option "Contrat de travail (revue manuelle)"
  - text: Justificatif de fonction
  - button "Justificatif de fonction"
  - paragraph: Vérifiez d'abord la pièce d'identité du représentant.
  - button "Vérifier le justificatif" [disabled]:
    - img
    - text: Vérifier le justificatif
  - paragraph:
    - img
    - text: E-mail de contact (optionnel)
  - paragraph: Confirmez l'adresse utilisée pour les notifications. L'e-mail seul ne remplace pas la preuve d'habilitation du représentant.
  - text: E-mail professionnel
  - textbox "E-mail professionnel":
    - /placeholder: prenom.nom@etablissement.fr
    - text: recette-etablissement@example.invalid
  - button "Envoyer le lien"
  - img
  - paragraph: Si aucune de ces méthodes n'aboutit, un administrateur Jolene validera manuellement votre rattachement après examen de votre dossier.
  - img
  - paragraph: 3. Paiement des commissions
  - paragraph: Prélèvement SEPA recommandé — 2 minutes
  - text: Plus tard
  - paragraph: Signez le mandat SEPA une fois — plus aucune action ensuite.
  - paragraph: Les factures éligibles sont présentées automatiquement au prélèvement après leur émission. Une éventuelle option de paiement accéléré reste propre à chaque mission et n'est jamais garantie par le seul mandat SEPA.
  - button "Activer le prélèvement SEPA (2 min)"
  - button "Passer cette étape"
  - text: Jour de paie habituel de vos salariés (optionnel)
  - paragraph: "Affiché aux soignants sur vos missions salariées : « Salaire versé vers le X du mois ». La prévisibilité fait candidater."
  - textbox "Jour de paie habituel de vos salariés (optionnel)":
    - /placeholder: ex. 28
  - button "Enregistrer" [disabled]```

#### iPhone : `contrat-v101-compte-signe-sans-preuve`

```yaml
- main:
  - heading "Activer mon établissement" [level=1]:
    - img
    - text: Activer mon établissement
  - paragraph: Signez le contrat de service et vérifiez votre établissement pour publier des missions.
  - img
  - paragraph: Activation en cours
  - paragraph: Étape 2 — vérification de l’établissement à compléter.
  - button "Vérifier mon établissement":
    - text: Vérifier mon établissement
    - img
  - img
  - paragraph: 1. Contrat de service
  - paragraph: Signature électronique du contrat plateforme Jolene
  - text: Terminé
  - img
  - paragraph: Contrat de service signé
  - paragraph: Signé le 24/06/2026
  - img
  - paragraph: 2. Vérification de l'établissement
  - paragraph: FINESS, identité et habilitation du représentant
  - text: À compléter
  - paragraph:
    - img
    - text: Numéro FINESS
  - paragraph: Le numéro FINESS (9 chiffres) identifie votre structure dans l'Annuaire Santé officiel.
  - text: Numéro FINESS
  - textbox "Numéro FINESS":
    - /placeholder: Ex. 750100125
  - button "Vérifier"
  - paragraph:
    - img
    - text: Représentant de l'établissement
  - paragraph: Renseignez l'identité de la personne habilitée et téléversez sa pièce d'identité (CNI, passeport ou titre de séjour). Pour les petites structures, une correspondance automatique avec le dirigeant déclaré valide le rattachement.
  - text: Prénom
  - textbox "Prénom"
  - text: Nom
  - textbox "Nom":
    - /placeholder: Nom de famille
  - text: Type de document
  - combobox "Type de document":
    - option "Carte nationale d'identité" [selected]
    - option "Passeport"
    - option "Titre de séjour"
  - text: Pièce d'identité
  - button "Pièce d'identité"
  - button "Vérifier la pièce d'identité" [disabled]:
    - img
    - text: Vérifier la pièce d'identité
  - paragraph:
    - img
    - text: Justificatif de fonction
  - paragraph: Si vous êtes RH, chef de service ou délégataire, ajoutez un document officiel qui mentionne votre nom et l'établissement.
  - text: Type de justificatif
  - combobox "Type de justificatif":
    - option "Délégation de signature / pouvoir" [selected]
    - option "Décision de nomination"
    - option "Attestation employeur (revue manuelle)"
    - option "Fiche de poste (revue manuelle)"
    - option "Contrat de travail (revue manuelle)"
  - text: Justificatif de fonction
  - button "Justificatif de fonction"
  - paragraph: Vérifiez d'abord la pièce d'identité du représentant.
  - button "Vérifier le justificatif" [disabled]:
    - img
    - text: Vérifier le justificatif
  - paragraph:
    - img
    - text: E-mail de contact (optionnel)
  - paragraph: Confirmez l'adresse utilisée pour les notifications. L'e-mail seul ne remplace pas la preuve d'habilitation du représentant.
  - text: E-mail professionnel
  - textbox "E-mail professionnel":
    - /placeholder: prenom.nom@etablissement.fr
    - text: recette-etablissement@example.invalid
  - button "Envoyer le lien"
  - img
  - paragraph: Si aucune de ces méthodes n'aboutit, un administrateur Jolene validera manuellement votre rattachement après examen de votre dossier.
  - img
  - paragraph: 3. Paiement des commissions
  - paragraph: Prélèvement SEPA recommandé — 2 minutes
  - text: Plus tard
  - paragraph: Signez le mandat SEPA une fois — plus aucune action ensuite.
  - paragraph: Les factures éligibles sont présentées automatiquement au prélèvement après leur émission. Une éventuelle option de paiement accéléré reste propre à chaque mission et n'est jamais garantie par le seul mandat SEPA.
  - button "Activer le prélèvement SEPA (2 min)"
  - button "Passer cette étape"
  - text: Jour de paie habituel de vos salariés (optionnel)
  - paragraph: "Affiché aux soignants sur vos missions salariées : « Salaire versé vers le X du mois ». La prévisibilité fait candidater."
  - textbox "Jour de paie habituel de vos salariés (optionnel)":
    - /placeholder: ex. 28
  - button "Enregistrer" [disabled]```
