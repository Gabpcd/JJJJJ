# Conformité — Jolene

> Document de suivi conformité. **Rien n'est implémenté ici** : décisions actées
> + chantiers à câbler, avec base légale et échéance. Protocole de validation :
> **Gabrielle valide** (ce protocole tient lieu de relecture — pas d'avocat).

## 1. Audit des documents soignants + données de santé

### 1.1 Types de documents (enum `type_document`, prod 09/07/2026)

**Effectivement collectés / requis** (référentiel `documents_requis_par_profession`) :

| Type | Nature | Donnée de santé ? |
|---|---|---|
| `CARTE_IDENTITE` (+ `PASSEPORT`, `TITRE_SEJOUR`) | Identité | Non |
| `DIPLOME` | Qualification | Non |
| `RPPS_ADELI` / `CARTE_ORDRE` | Enregistrement professionnel | Non |
| `RCP_ASSURANCE` | Assurance responsabilité civile pro | Non |
| `RIB` | Coordonnées bancaires | Non |
| `ATTESTATION_URSSAF` | Situation sociale (libéral) | Non |
| `AUTORISATION_EXERCICE` / `LICENCE_REMPLACEMENT` | Droit d'exercer | Non |
| `KBIS` | Société (BNC/libéral) | Non |
| `NOTE_HONORAIRES`, `ATTESTATION_3200H`, `ATTESTATION_SCOLARITE`, `ATTESTATION_CPAM` | Administratif / parcours | Non |

### 1.2 Décision actée : aucun document médical, collecte déclarative minimale

- **Aucun document médical n'est collecté ni requis.** Jolene conserve toutefois
  la déclaration sur l'honneur du Soignant relative à ses vaccinations
  obligatoires et à sa visite de médecine du travail, ainsi que sa date de
  signature. Même sans certificat ni diagnostic, cette déclaration peut révéler
  une information liée à la santé : elle est donc traitée et déclarée comme une
  donnée de santé dans les informations de confidentialité des stores.
- La seule absence de document médical ne permet pas de conclure à elle seule au
  régime d'hébergement applicable. L'analyse HDS doit être confirmée au regard du
  rôle exact de Jolene et de l'article **L1111-8 CSP** ; le produit ne doit plus
  justifier une exclusion par l'affirmation inexacte « aucune donnée de santé ».
- Corollaire produit : documents requis = identité + qualification + assurance +
  situation administrative/bancaire uniquement.

### 1.3 Types de données « santé » de l'enum `type_document` — verrou (pas de retrait)

L'enum `type_document` **contient** 3 valeurs qui sont des données de santé
(RGPD art. 9). **On ne retire PAS les valeurs de l'enum** (drop d'une valeur
d'enum Postgres = migration à risque). À la place, un **trigger BEFORE INSERT**
(`fn_trg_bloquer_documents_sante`, migration `20260709180000`) **rejette** tout
stockage, avec un message renvoyant à ce document. **Le verrou remplace le
retrait.**

| Type | Statut | Verrou DB | Chemin frontend |
|---|---|---|---|
| `VACCINATIONS` | Dormant (0 requis, 0 stocké) | ✅ Verrouillé | Déjà exclu de l'upload (`src/lib/documents.ts` `TYPES_DOCUMENTS_EXCLUS_UPLOAD`) |
| `MEDECINE_TRAVAIL` | Dormant (0 requis, 0 stocké) | ✅ Verrouillé | Déjà exclu de l'upload |
| `ARRET_MALADIE` | Démantelé (0 stocké, chemin upload supprimé) | ✅ **Verrouillé** (migration `20260710090000`, voir §1.4) | Remplacé par `fn_declarer_empechement_imperieux` + `<DeclarationEmpechement>` |

**Remplacement de référence** (si un besoin santé émerge) : **attestation sur
l'honneur du soignant + vérification par l'établissement** (dans son rôle
d'employeur/donneur d'ordre), jamais de stockage du document médical par Jolene.

### 1.4 ⚠️ FINDING — `ARRET_MALADIE` est une fonctionnalité vivante (donnée de santé)

**Constat initial** : `ARRET_MALADIE` n'était pas dormant —
`src/pages/DetailMissionSoignant.tsx:863-899` téléversait un **certificat
médical** (`INSERT documents_soignants(type_document='ARRET_MALADIE')` +
vérification IA) pour justifier un désistement. C'était du stockage de donnée de
santé, contraire à la décision « zéro donnée de santé ».

### ✅ RÉSOLU — empêchement impérieux sur l'honneur, zéro donnée de santé, verrou 3/3

**Décision (Gabrielle, 09/07/2026)** : remplacer par une **attestation sur
l'honneur d'empêchement impérieux** (santé, urgence familiale…), **le motif
générique n'étant PAS stocké** — le seul fait d'être malade est déjà une donnée
de santé (RGPD art. 9) ; un motif générique sort Jolene entièrement du champ.

**Mini-PR EXÉCUTÉE le 10/07/2026** (migration `20260710090000_attestation_empechement_imperieux.sql`
+ `src/components/DeclarationEmpechement.tsx`) — périmètre livré, cf.
`docs/MINI_PR_ARRET_MALADIE.md` :
1. Déclaration **structurée** : case sur l'honneur + **dates d'indisponibilité**,
   **AUCUN champ libre**, aucune catégorie/justificatif stockés.
2. **Anti-abus** : attestation horodatée dans `journaux_audit` ; compteur par
   soignant en paramètre (`fn_param_num`, défaut **2** annulations justifiées /
   12 mois glissants) — au-delà, pénalité de score **malgré** l'attestation +
   revue. Fausse déclaration = responsabilité utilisateur (ligne CGU ajoutée au
   wagon §4.6 en cours).
3. **Démantèlement** : upload `ARRET_MALADIE` retiré de `DetailMissionSoignant`,
   pipeline IA débranché pour ce type, **0 document `ARRET_MALADIE` stocké**
   vérifié (prod = 0 au 09/07/2026 ; purger seeds si trouvés), puis
   `ARRET_MALADIE` **ajouté au verrou** trigger → **3/3**.
4. CGU : le wording d'annulation actuel **ne mentionne pas** « certificat
   médical » (vérifié) — rien à réaligner ; clause attestation ajoutée à
   l'amendement §4.6.

**Conséquence store** : privacy labels iOS/Android = **donnée de santé collectée
de manière déclarative et liée au compte**, pour la fonctionnalité de conformité
professionnelle ; aucun document médical, diagnostic ou donnée de patient n'est
collecté.

## 2. DAC7 — déclaration annuelle des revenus des opérateurs de plateforme

- **Base** : Jolene est **opérateur de plateforme au sens des art. 1649 ter A et s.
  CGI** (directive (UE) 2021/514, **DAC7**), qui portent l'obligation **déclarative**
  DAC7 ; l'art. **242 bis CGI** porte, lui, l'obligation d'**information des
  utilisateurs** (cf. §3).
- **Obligation** : déclaration annuelle à la **DGFiP en janvier** (au titre de
  l'année N-1) des revenus perçus par les soignants via la plateforme, avec leurs
  données d'identification fiscale.
- **À câbler AVANT la première clôture annuelle avec revenus** :
  1. **Collecte des données fiscales à l'onboarding** : NIF/numéro fiscal, date
     et lieu de naissance, adresse, n° TVA le cas échéant, État de résidence.
  2. Agrégation annuelle par soignant des montants encaissés + commissions.
  3. Génération du fichier déclaratif au format DGFiP + télétransmission janvier.
- **Statut** : NON implémenté. Chantier à planifier dès qu'il y a des revenus
  réels sur une année civile.

## 3. Art. 242 bis CGI — information des utilisateurs

- **Obligation** (art. **242 bis CGI**) : informer chaque utilisateur, à chaque
  transaction et via un **récapitulatif annuel**, de ses **obligations fiscales
  et sociales** relatives aux revenus perçus via la plateforme.
- **À câbler** :
  1. Mention des obligations fiscales/sociales (déjà partiellement présent côté
     revenus soignant — cf. module fiscal libéral) → **formaliser**.
  2. **Récapitulatif annuel** par soignant (somme des transactions de l'année,
     envoyé/téléchargeable) — **avant la première clôture annuelle**.
- **Statut** : partiellement couvert (info fiscale libérale existante) ;
  récapitulatif annuel formel NON implémenté.

## 4. Facturation électronique — réforme (généralisation)

> Réforme TVA / facturation électronique B2B. Deux volets distincts.

### 4.1 RÉCEPTION de factures via plateforme agréée (PA)

- **Échéance** : **1er septembre 2026** (toutes les entreprises doivent pouvoir
  **recevoir** des factures électroniques via une PA).
- **Action** : **hors code, Gabrielle, sous 15 jours** — choisir + raccorder une
  **plateforme agréée** pour la réception. (Action administrative, pas de dev.)

### 4.2 ÉMISSION de factures via PA

- **Échéance** : **septembre 2027** (émission via PA, y compris les factures
  **émises au nom des soignants** par Jolene en tant que mandataire de
  facturation).
- **Existant** : le format **Factur-X** déjà généré est **conforme**.
- **Chantier futur** : **raccordement à une PA pour l'émission** (transmission
  des Factur-X via la plateforme agréée). À planifier d'ici 2027.

### 4.3 Secteur public — Chorus Pro

- **Inchangé** : les factures vers le secteur public continuent de passer par
  **Chorus Pro** (déjà intégré). La réforme B2B ne modifie pas ce canal.

## 5. Matrice des modes d'exercice (profession × établissement) — ✅ GO GABRIELLE AVEC C1-C7 (12/07/2026)

> **Décision validée sous réserve de C1-C7**, intégrées ci-dessous. La migration
> initiale `20260712160000` a créé et seedé la table ; la migration corrective
> `20260712161000` prépare le câblage des consommateurs, corrige le seed public, ajoute les
> sources cliquables et supprime les règles juridiques clientes en dur.

### 5.0 Constat initial — règle en dur, binaire et sur-appliquée

- Avant la migration corrective, `fn_profession_peut_etre_liberal` (booléen en dur)
  autorisait le libéral pour IDE,
  **IADE, IBODE**, SAGE_FEMME, KINE, MEDECIN, PHARMACIEN, ORTHOPHONISTE, DIETETICIEN,
  ERGOTHERAPEUTE, PSYCHOMOTRICIEN, MANIPULATEUR_RADIO, **DENTISTE** ; bloque AS, AES,
  AUXILIAIRE_PUERICULTURE, PREPARATEUR_PHARMA.
- **Incohérences constatées** : IADE et IBODE étaient **autorisés libéral à tort** (ils font partie
  des 7 professions de la lettre du 30/12/2021) ; IDE et paramédicaux autorisés sans
  la nuance « risque de requalification » ; **aucune dimension type d'établissement**
  (centre de santé vs clinique privée).
- **Citations inexactes précédemment exposées à l'utilisateur** (4 surfaces, cf. recensement A3) :
  - `src/lib/constantes.ts:52-91` (`LIBERAL_COMPATIBILITY` / `PROFESSIONS_NON_LIBERAL` /
    `peutExercerLiberal()`) — la matrice en dur qui pilote tout.
  - `src/components/FormulaireMission.tsx:650-654` — « le mode libéral n'est pas autorisé
    par la réglementation (salariat déguisé, cf CE 11/02/2025 arrêt Mediflash) ».
  - `src/components/mission/ModalRecapMission.tsx:95-100, 221-238` — « la réglementation
    interdit le mode libéral … CE 11/02/2025 arrêt Mediflash ».
  - `src/components/BannerMediflashExplication.tsx:33-89` — cite l'arrêt **n°488367**.
  → Ces quatre surfaces sont corrigées par `20260712161000` et le présent diff : elles
    ne généralisent plus l'arrêt, qui ne juge **que les aides-soignants**.
- **✅ Numéro d'arrêt TRANCHÉ (C1)** : le bon numéro est **n°491128** (CE, 5e-6e chambres
  réunies, 11/02/2025 — Légifrance **CETATEXT000051156546**). Le **n°488367** cité par
  `BannerMediflashExplication` était **erroné** → corrigé sur les 4 surfaces. Le
  **n°491130** est l'**ordonnance de référé du 05/02/2024** (CETATEXT000049101638) :
  citable **en complément**, jamais à la place de l'arrêt au fond.

### 5.1 Sources primaires (C1-C2) — passages VERBATIM

**Arrêt CE, 5e-6e ch. réunies, 11/02/2025, n°491128** (Légifrance CETATEXT000051156546) :

> **Cons. 1** — « la lettre qu'ils avaient adressée, le 30 décembre 2021, aux directeurs
> des établissements sanitaires, sociaux et médico-sociaux sur le recours aux services de
> personnels paramédicaux sous un statut de travailleur indépendant, par l'intermédiaire de
> plateformes de mise en relation, **en tant qu'elle vise la profession d'aide-soignant**. »
>
> **Cons. 3** — « La lettre du 30 décembre 2021 … vise explicitement à mettre en garde les
> directeurs d'établissements de santé, sociaux et médico-sociaux quant au recours aux
> services de **certains professionnels paramédicaux, dont les aides-soignants**, sous un
> statut de travailleur indépendant. »
>
> **Cons. 6** — « lorsqu'ils exercent au sein d'un tel établissement, les aides-soignants
> doivent nécessairement être regardés comme étant **placés sous l'autorité et le contrôle
> de la hiérarchie** de cet établissement. »
>
> **Article 1er** — « La requête de la société Médiflash est **rejetée**. »

**Ce que l'arrêt JUGE réellement (C2)** : la seule profession **jugée** est
l'**aide-soignant** (Cons. 1 + Article 1er). L'arrêt **n'énumère PAS** la liste complète :
il renvoie à la lettre, qui vise « certains professionnels paramédicaux, dont les
aides-soignants ». La liste complète se vérifie dans la **copie primaire de la lettre
D21-031940 mise à disposition par la FEHAP** : aides-soignants, auxiliaires de
puériculture, infirmiers de bloc opératoire diplômés d'État, infirmiers anesthésistes
diplômés d'État, infirmiers en puériculture, conseillers en génétique et assistants
dentaires. Source primaire : [lettre interministérielle du 30/12/2021](https://www.fehap.fr/upload/docs/application/pdf/2023-02/courrierconjointministeres_30decembre2021_.pdf).

**Mapping vers l'enum professions Jolene** (résout la divergence) : les 7 professions de
la lettre → **seules 4 existent dans Jolene** : `AS` (JUGÉ), `AUXILIAIRE_PUERICULTURE`,
`IBODE`, `IADE` (doctrine ministérielle). « Infirmier en puériculture », « conseiller en
génétique », « assistant dentaire » **ne sont pas des professions Jolene** → **sans objet**
(la divergence « infirmiers puériculteurs » ne concerne aucune cellule de la matrice).

- **Force des sources** : `AS` = **JUGÉ** (CE n°491128) ; `AUXILIAIRE_PUERICULTURE` / `IBODE`
  / `IADE` = **doctrine ministérielle** (lettre 30/12/2021) + absence de cadre d'exercice
  libéral. Centres de santé : **L.6323-1-5 CSP** (« Les professionnels qui exercent au sein
  des centres de santé sont **salariés** ») — **interdiction légale**, pas choix (C5).

#### Démonstration « ni statut autonome, ni nomenclature en propre » (professions de la lettre présentes dans Jolene)

| Profession | Cadre d'actes primaire | Nomenclature / statut libéral propre |
|---|---|---|
| `AUXILIAIRE_PUERICULTURE` | Depuis le 30/06/2026, **R.4311-5 CSP** : l'infirmier confie, sous sa responsabilité, certains actes aux auxiliaires qu'il encadre (la décision CE cite l'ancien R.4311-4, en vigueur lors du litige). | Aucun titre propre dans la NGAP ; l'auxiliaire n'est pas un facturant conventionnel autonome. |
| `IBODE` | **R.4311-11 et R.4311-11-1 CSP** : activité en bloc, présence de l'opérateur ; actes sur protocole signé par le chirurgien, en sa présence ou sur sa demande expresse selon l'acte. | Spécialisation du titre infirmier, sans statut conventionnel IBODE ni cotation NGAP IBODE en propre. |
| `IADE` | **[R.4301-10-1 CSP](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000053185744)** (en vigueur depuis le 30/06/2026, transfert de l'ancien R.4311-12) : activité sous le contrôle exclusif d'un médecin anesthésiste-réanimateur, présent sur site et pouvant intervenir à tout moment. | Spécialisation du titre infirmier, sans statut conventionnel IADE ni cotation NGAP IADE en propre. |

Référentiel de nomenclature contrôlé : [NGAP Assurance Maladie, version du 21/06/2026](https://www.ameli.fr/infirmier/exercice-liberal/facturation-remuneration/nomenclatures-ngap-lpp). L'absence est établie par la structure exhaustive de la NGAP (actes remboursables) combinée aux articles d'exercice ci-dessus ; elle ne transforme pas la doctrine ministérielle en décision juridictionnelle pour ces trois professions.

### 5.2 Matrice cible — 3 niveaux, TABLE PARAMÉTRÉE (zéro règle en dur), C3-C6

Lecture sur la **profession REQUISE PAR LA MISSION**, jamais sur les diplômes du soignant
(une IADE peut candidater à une mission IDE → règles **IDE** ; une mission IADE/IBODE est
salariée sans exception). **Défaut de la table (C6) : NON PROPOSÉ → salarié** — toute
combinaison absente tombe en salarié ; **AUTORISÉ n'existe que par cellule explicite et
sourcée**.

| Profession requise (mission) | Établissement privé (clinique…) | Centre de santé | Établissement public | Source / force |
|---|---|---|---|---|
| `AS` | **BLOQUÉ** | **BLOQUÉ** | **NON PROPOSÉ → salarié (défaut public)** | **JUGÉ** — CE n°491128 |
| `AUXILIAIRE_PUERICULTURE`, `IBODE`, `IADE` | **BLOQUÉ** | **BLOQUÉ** | **NON PROPOSÉ → salarié (défaut public)** | Doctrine — lettre 30/12/2021 (n° D21-031940), validée par CE n°491128 |
| `AES`, `PREPARATEUR_PHARMA` (sans exercice libéral) | **BLOQUÉ** | **BLOQUÉ** | **NON PROPOSÉ → salarié (défaut public)** | Absence de cadre libéral de la profession |
| **`MANIPULATEUR_RADIO`** (C4) | **BLOQUÉ** | **BLOQUÉ** | **NON PROPOSÉ → salarié (défaut public)** | L.4351-1 CSP : prescription et responsabilité d'un médecin ; aucune nomenclature d'actes en propre. |
| **`MEDECIN`, `DENTISTE`, `SAGE_FEMME`** (praticiens) | **AUTORISÉ** (contrat d'exercice libéral, honoraires facturés directement) | **BLOQUÉ** (C5) | salarié (défaut public — recrutement contractuel ; L.6146-2 CSP hors flux plateforme au lancement) | AUTORISÉ = cellule explicite ; centre de santé = **L.6323-1-5 CSP** |
| **`PHARMACIEN`** (C3) | **NON PROPOSÉ → salarié** | **NON PROPOSÉ → salarié** | salarié | Mission d'établissement = pharmacien de **PUI** (salarié) ; le remplacement de titulaire d'officine n'est pas une mission d'établissement Jolene |
| **`IDE`** + paramédicaux libéraux (`KINE`, `ORTHOPHONISTE`, `DIETETICIEN`, `ERGOTHERAPEUTE`, `PSYCHOMOTRICIEN`) | **NON PROPOSÉ → salarié par défaut** | **NON PROPOSÉ → salarié** | salarié | Faisceau : raisonnement CE transposable (subordination organisationnelle), soins inclus dans les tarifs de l'établissement, contrôles URSSAF — **choix de conformité Jolene** |
| *Toute combinaison absente* | **NON PROPOSÉ → salarié** (défaut C6) | idem | idem | Défaut table (testé) |

- **AUTORISÉ** = Jolene propose le libéral (cellule explicite sourcée uniquement).
- **NON PROPOSÉ** = Jolene ne propose que le salarié (risque de requalification), sans
  l'interdire juridiquement — choix de conformité.
- **BLOQUÉ** = interdiction sourcée, libéral non proposable.

### 5.3 Wordings par niveau (C7 — plus jamais de citation inexacte)

- **BLOQUÉ** :
  - `AS` : « L'exercice libéral n'est pas ouvert aux aides-soignants (**Conseil d'État,
    11/02/2025, n°491128**). Mission proposée en salarié. »
  - `AUXILIAIRE_PUERICULTURE` / `IBODE` / `IADE` (C7 — **double source, jamais « instruction »**) :
    « L'exercice libéral n'est pas prévu pour cette profession — **lettre interministérielle
    du 30 décembre 2021 (n° D21-031940), validée par le Conseil d'État (11/02/2025,
    n°491128)**. Mission proposée en salarié. »
    L'interface affiche séparément la **copie du texte original de la lettre** et
    l'**arrêt CE n°491128, cas aide-soignant uniquement** ; ce second lien ne vaut ni
    liste des professions ni jugement au fond pour les trois cellules de doctrine.
  - `AES` / `PREPARATEUR_PHARMA` / `MANIPULATEUR_RADIO` : « Cette profession n'a pas de cadre
    d'exercice libéral. Mission proposée en salarié. »
  - Praticien × **centre de santé** : « Au sein d'un centre de santé, les professionnels
    sont **salariés** (**art. L.6323-1-5 du code de la santé publique**). »
- **NON PROPOSÉ** : « Jolene propose cette mission en **salarié** : l'exercice libéral au
  sein d'un établissement expose à une **requalification**. » + lien **« comprendre pourquoi »**.
- **« Vacation »** : **retiré de l'UI** ou **défini comme un CDD court** (l'app n'a que
  **deux modes réels** : salarié / libéral). Retrait de la citation Mediflash générique des
  **4 surfaces** (`constantes.ts`, `FormulaireMission.tsx:650-654`, `ModalRecapMission.tsx`,
  `BannerMediflashExplication.tsx` — dont correction **n°488367 → n°491128**).
- **Reframe soignant IDE** (côté soignant) : « Tes missions **salariées** comptent dans les
  **3200 h** d'expérience requises pour l'installation en libéral. »

### 5.4 Encodage technique (C1-C7 intégrées — prêt pour relecture éclair)

- Table `matrice_modes_exercice(profession, type_etablissement, niveau, source_libelle,
  source_force)` — **seed cellule par cellule depuis 5.2**, **défaut = NON PROPOSÉ/salarié**
  (C6) ; **zéro règle juridique en dur** (`grep` doit le prouver). `fn_profession_peut_etre_liberal`
  et le trigger `dec_valider_compatibilite_mission_liberal` réécrits pour **lire la table** ;
  `fn_mode_exercice(profession, type_etablissement)` → `{niveau, source_libelle}` consommée
  par le formulaire.
- **Types d'établissement** : mapping `type` → catégorie {privé, centre_de_santé, public}
  (à dériver de `etablissements.type` / `finess_secteur`).
- **Tests** : un par niveau (`AS`→BLOQUÉ source CE n°491128 ; `DENTISTE`×clinique→AUTORISÉ ;
  `DENTISTE`×centre_de_santé→BLOQUÉ L.6323-1-5 ; `IDE`×clinique→NON PROPOSÉ ;
  `PHARMACIEN`→NON PROPOSÉ ; `MANIPULATEUR_RADIO`→BLOQUÉ) + **test du défaut** (combinaison
  inconnue → salarié) + « profil IADE × mission IDE → règles IDE » + e2e des 3 cas dans le
  formulaire.

**➡️ Dernière relecture éclair (Gabrielle)** : avant merge, la PR contiendra **(1) le diff
des wordings finaux tels qu'affichés** et **(2) le seed complet de la table** — relecture
sur ces deux artefacts uniquement, puis merge + cascade section D.

## 6. Suppression du compte soignant — effacement, anonymisation, conservation (28/11/2026)

> Choix de conservation instruit et proposé par Claude, sources primaires à l'appui, appliqué aux
> données seulement (migrations `20261128140000` et `20261128140100`) sur délégation de Gabrielle
> (décider et documenter). Le 28/11/2026, aucun texte montré à l'utilisateur n'était modifié. La
> ligne « Documents professionnels » de la politique de confidentialité a été alignée sur ce
> comportement le 10/12/2026 (§6.7, HARD STOP n°4) : décision prise par Claude sur délégation
> explicite de la fondatrice du 10/12/2026, qui peut revenir sur ce choix.

### 6.1 Sources primaires (relues le 28/11/2026, versions en vigueur)

| Source | Ce qu'elle prévoit | Force |
|---|---|---|
| [RGPD](https://eur-lex.europa.eu/legal-content/FR/TXT/HTML/?uri=CELEX:32016R0679) art. 17.1 a | effacement « dans les meilleurs délais » des données qui « ne sont plus nécessaires au regard des finalités » | Règlement (UE) 2016/679 (CELEX 32016R0679) |
| RGPD art. 17.3 b | pas d'effacement dans la mesure où le traitement est nécessaire « pour respecter une obligation légale » | Règlement |
| RGPD art. 17.3 e | pas d'effacement dans la mesure où le traitement est nécessaire « à la constatation, à l'exercice ou à la défense de droits en justice » | Règlement |
| RGPD art. 5.1 c et art. 5.1 e | minimisation des données ; conservation limitée à la durée nécessaire aux finalités | Règlement |
| RGPD art. 12.3 | réponse à la demande « en tout état de cause dans un délai d'un mois » | Règlement |
| [C. com. L123-22](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000006219327) al. 2 | documents comptables et pièces justificatives conservés dix ans | Loi |
| [LPF L102 B](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000046869194) I | pièces soumises au contrôle fiscal conservées six ans | Loi |
| [C. civ. 2224](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000019017112) | prescription de cinq ans des actions personnelles | Loi |
| [C. trav. L1221-10](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000006900849) | la déclaration préalable à l'embauche est accomplie par l'employeur | Loi |

### 6.2 Décision : ce qui est effacé, anonymisé ou conservé

| Donnée du soignant supprimé | Sort | Base | Durée |
|---|---|---|---|
| Fichiers des pièces (identité, diplôme, RPPS/ADELI, RCP, RIB, URSSAF, KBIS…), versions remplacées, photos de profil, attestations d'heures externes, justificatifs de réclamation et d'annulation de candidature | **Effacés** (API Storage, cron horaire, alerte à 24 h) | art. 17.1 a : la vérification est faite, la finalité épuisée ; aucune obligation légale ne pèse sur Jolene pour ces copies (la DPAE et la vigilance sont des obligations de l'employeur, L1221-10) | aucune |
| Données lues par l'IA (noms, prénoms, résultat, score, cohérence, texte de rejet rédigé par l'IA), nom de fichier d'origine, libellé, tentative de vérification en cours ; attestations d'heures externes ; motifs, données d'origine et notes de la revue manuelle des pièces et de l'identité (cohérence, revue d'identité SIRET avec l'identité déclarée), et de ses décisions | **Effacés** dans la transaction de suppression (exception, donc suppression annulée, si un résidu subsiste) | art. 17.1 a, art. 5.1 c | aucune |
| Trace de vérification de chaque pièce (type, statut, dates de vérification et de validité, vérificateur), rattachée à l'identifiant d'un profil anonymisé, sans copie ni contenu lu | **Conservée, pseudonymisée** | art. 17.3 e : preuve de la vérification si une mise en relation est contestée — *choix de conformité Jolene* | 5 ans (C. civ. 2224) ; purge non automatisée (§6.6) |
| Factures et avoirs (lignes et PDF, dont le nom du soignant sur une facture émise en son nom) | **Conservés** | art. 17.3 b : L123-22 et L102 B | 10 ans |
| Relevés de rétrocession (bucket `justificatifs`, dossier `retrocession`) | **Conservés** | art. 17.3 b : pièce justificative d'un montant d'honoraires (L123-22) | 10 ans |
| Contrats de mission signés (bucket `contrats-signes`) | **Conservés** (inchangé) | art. 17.3 e : C. civ. 2224 | 5 ans |
| Numéro de DPAE sur la mission | **Conservé** avec la mission (inchangé) | déclaration faite par l'employeur (L1221-10) ; Jolene ne garde que la référence, art. 17.3 e | comme la mission |
| Copies de bulletins de paie (bucket `copies-bulletins-paie`, déposées par l'établissement) | Inchangées, **hors périmètre** | à instruire (§6.6) | — |
| Alertes de fraude au pointage et revues de suspension (file de revue manuelle) | **Conservées** (inchangé) | art. 17.3 e : preuve en cas de litige | comme le litige |
| Journal d'audit | **Conservé, immuable** | art. 17.3 e ; identifiants pseudonymes, compteurs, noms de champs (exceptions relevées §6.6, points 1 et 17) | jusqu'à 5 ans (politique de confidentialité, art. 4) |

Un fichier du préfixe du soignant hors des dossiers connus, ou un chemin de pièce saisi hors de ce
préfixe, n'est **jamais effacé à l'aveugle** : il est conservé et une alerte CRITICAL
(`RGPD_PURGE_STOCKAGE_DOSSIER_INCONNU`, sans nom de fichier, identifiants des soignants concernés
cumulés) demande son classement ; il est consigné dans la liste privée `private.rgpd_fichiers_a_classer`
(seule trace de son chemin une fois les références réécrites). Dossiers effacés : `jolene-documents` `<id>/documents/`,
`<id>/heures-externes/`, `<id>/seed/` (pièces de démonstration), `<id>/avatar-<horodatage>.<ext>` ;
`attestations-heures-externes` `<id>/` ; `justificatifs` `<id>/reclamations/`,
`<id>/annulations-candidature/`. Conservé : `justificatifs` `<id>/retrocession/`.

### 6.3 Mécanisme

- `public.fn_supprimer_mon_compte` (corps LIVE + trois ajouts) appelle
  `private.fn_rgpd_effacer_pieces_soignant` à la place de la seule pose de `supprime_le` sur les pièces :
  fichiers mis en file (`private.rgpd_purges_stockage`), contenu des pièces effacé et chemin réécrit,
  attestations d'heures supprimées, revues anonymisées, post-condition fail-closed.
- Aucune suppression SQL de `storage.objects` et aucun appel réseau dans la transaction de
  suppression. Le cron `jolene_rgpd_purge_stockage` (minute 41 de chaque heure) appelle l'edge
  `purge-stockage-rgpd`, qui efface par l'API Storage ; la base ne tient un fichier pour effacé que
  s'il a disparu de `storage.objects`, efface alors son chemin de la file (empreinte SHA-256
  conservée) et écrit l'audit `RGPD_SUPPRESSION_DONNEES`. Un fichier en échec attend le passage
  suivant et passe derrière les nouveaux. Délai : au plus une heure en marche
  normale, bien en deçà du mois de l'art. 12.3 ; alerte CRITICAL au-delà de 24 h.
- Preuves : `tests/security/suppression-compte-soignant-effacement.test.sql` (staging et
  PostgreSQL 17), `tests/node/suppression-compte-soignant-effacement.node.mjs`,
  `tests/node/rgpd-purge-stockage.node.mjs`.

### 6.4 Audit des modifications d'identité (`IDENTITE_PROFIL_MODIFIEE`)

Constat (28/11/2026) : l'action, écrite par `fn_invalider_preuves_identite_sur_changement` à chaque
changement de nom, prénom ou date de naissance, manquait au CHECK `journaux_audit_action_check` ;
`fn_ecrire_audit_safe` avalait l'erreur, l'audit était muet (aucune ligne en production). Ajoutée par
`20261128140000`, avec les deux actions de l'edge `delete-account` (retrait d'un collaborateur ou
d'un administrateur de groupe) refusées pour la même raison.

### 6.5 Purge automatique des inactifs — verrouillée

`public.fn_rgpd_purge_automatique_inactifs` (non planifiée au 28/11/2026, proposée dans
`docs/actions-gabrielle-pre-pilotes.md`) anonymisait bien moins que la suppression de compte
(numéro de sécurité sociale, IBAN, adresse, pièces et fichiers conservés) et écrasait le chemin des
pièces (`s3_cle = 'PURGE'`), rendant leurs fichiers introuvables. Elle lève désormais
`RGPD_PURGE_INACTIFS_VERROUILLEE` (SQLSTATE 0A000). Avant toute planification : la réaligner sur
`fn_supprimer_mon_compte` et `private.fn_rgpd_effacer_pieces_soignant`, et fixer la durée
d'inactivité par une décision documentée.

### 6.6 Limites connues et suivis

1. **Chemin de fichier dans l'audit immuable** : `journaux_audit.cle_s3_ressource` des audits
   `DOCUMENT_VERIFICATION_AUTO` contient le chemin Storage, dont le nom de fichier d'origine
   (horodatage suivi du nom choisi par le soignant). Non effaçable (journal immuable) ; correctif à
   la source : nom d'objet opaque à l'upload (web et iOS).
2. **Traces de vérification et profils anonymisés** : purge à 5 ans non automatisée. Le journal
   d'audit a une fonction de purge à cinq ans (`fn_purger_audit_ancien`) que rien n'appelle et que
   ses déclencheurs feraient échouer (`dec_audit_immuable` et `dec_proteger_audit_delete` refusent
   toute suppression, point 17) : la durée de 5 ans que la politique de confidentialité lui donne
   (art. 4 et art. 5) reste à outiller.
3. **Quatorze autres actions d'audit** écrites par des fonctions LIVE sont absentes du CHECK
   (`BULLETIN_PAIE_EMIS`, `CADRE_ETUDIANT_AS_CONFIRME`, `COMPTE_LEVEE_SUSPENSION`, `COMPTE_SUSPENDU`,
   `CONDITIONS_SCOLARITE_CONFIRMEES`, `LITIGE_ADMIN_TRANCHE`, `MEDIATION_OUVERTE`,
   `MEDIATION_REVUE_ADMIN_DEMANDEE`, `MISSION_PROPOSEE_SOIGNANT`, `NOTATION_MASQUEE`,
   `RAPPEL_NOTATION_J1_ENVOYE`, `REMPLACEMENT_ESCALADE`, `SCORE_ETAB_RECALCULE`,
   `SIGNALEMENT_UTILISATEUR`) : alignement complet et garde statique à faire.
4. **Écritures système** : `fn_ecrire_audit_safe` refuse un appelant sans identité ni rôle de
   service ; l'audit d'un changement d'identité fait par un cron ou une migration reste muet.
5. **Copies de bulletins de paie** : durée de conservation à instruire.
6. **Garde du staging** `tests/fixtures/staging-delete-account/safe-v56.json` : empreinte de
   `fn_supprimer_mon_compte` recalée le 28/11/2026 (#1206). Le catalogue audité intègre le corps
   établissement de #1198 ; le corps de #1207 est le seul successeur déclaré ; aucun autre corps n'est admis.
   Constaté le 09/12/2026 (#1216) : `delete-account` est en version 56 sur le staging au lieu de 55, sans
   autre changement (même paquet `ezbr_sha256`, même chemin d'entrée, mêmes réglages, source des quatre
   fichiers et catalogue identiques). Aucun workflow du dépôt ne l'a redéployée (dernier
   `deploy-supabase-staging` le 03/09) ; cause probable, non vérifiée : la restauration du projet mis en
   pause. Seul le numéro de version épinglé change.
7. **Justificatifs de réclamation et d'annulation** : les fichiers sont effacés, mais
   `reclamations_score.justificatif_storage_path` et `evenements_score_soignant.justificatif_storage_path`
   gardent leur chemin (nom d'origine assaini) et `reclamations_score.texte_libre` reste (catégories
   dont l'urgence médicale) : sort à décider (preuve d'une contestation de score, art. 17.3 e, ou
   effacement), revue de la revue fraîche n°3 de la PR #1207.
8. **Revue d'une pièce supprimée physiquement** (`pol_doc_delete`, pièce EN_ATTENTE ou REJETE) :
   sa revue `TELEVERSEMENT_DOCUMENT` n'est plus rattachable par l'identifiant de la pièce ; aucune
   voie applicative ne fait ce DELETE aujourd'hui.
9. **Surveillance du cron** `jolene_rgpd_purge_stockage` : ses alertes viennent du job lui-même ;
   l'ajouter au contrôle de santé des crons (un job inactif ne lève rien).
10. **Empreinte de la file** : SHA-256 non salé de `bucket/chemin`, conservé après purge ; un lecteur
    de la base peut confirmer un nom de fichier deviné. HMAC (clé Vault) ou empreinte aléatoire
    après purge à envisager.
11. **Rattrapage** : sur une base qui aurait déjà des comptes supprimés (aucun en production au
    28/11/2026), la suppression des heures externes recrée une ligne `suivi_conversion_3200h` que
    le rattrapage ne retire pas (la suppression de compte, elle, la retire).
12. **Pièces d'un compte établissement** (constat du 10/12/2026, revue fraîche de la PR #1218) :
    `fn_supprimer_mon_compte_etablissement` (corps LIVE, md5 `a5dd6e6858e7ad641f4bd353753f3223`)
    anonymise l'établissement mais n'efface ni les fichiers déposés pour sa vérification (pièce
    d'identité du représentant, justificatif de fonction, RIB), ni leurs chemins
    (`representant_piece_s3_key`, `justificatif_fonction_s3_key`, `rib_s3_key`), ni ce que l'IA y a
    lu (`representant_identite_resultat_ia`, `justificatif_fonction_resultat_ia`,
    `rib_ia_resultat`), ni le nom et le prénom du représentant. Aucun fichier n'est mis en file de purge. Le §6 ne traite que du compte
    soignant : sort de ces pièces à décider, puis effacement à livrer (migration B9 à partir de la
    définition LIVE). D'ici là, la politique de confidentialité ne promet l'effacement que pour les
    pièces du Soignant (§6.7).
13. **Champs du profil soignant issus d'une licence de remplacement ou d'une attestation de
    scolarité** (même constat) : la vérification de l'une de ces pièces recopie sur le profil
    `licence_remplacement_specialite`, `licence_remplacement_valide_jusqua`,
    `licence_remplacement_le`, `licence_remplacement_verifiee`, `scolarite_formation`,
    `scolarite_annee_validee`, `scolarite_profession_autorisee`, `scolarite_verifiee`,
    `scolarite_verifiee_le` et met `est_etudiant` à vrai (`fn_finaliser_document_verification`) ;
    `internat_medical_identifie` en dérive et ne revient jamais à faux
    (`private.fn_identifier_parcours_interne`). Ni `fn_supprimer_mon_compte` ni
    `private.fn_rgpd_effacer_pieces_soignant` ne vident ces onze champs : ils restent sur le profil
    anonymisé. Les autres informations lues sur une pièce ou renvoyées par une vérification et
    posées sur le profil sont bien effacées à la suppression (les états du profil qui en découlent
    sont au point 16) : date et lieu de naissance, sexe et IBAN par `fn_supprimer_mon_compte` ; noms
    et profession renvoyés par les annuaires RPPS et ADELI, spécialité, détail de cohérence
    d'identité par `fn_invalider_preuves_identite_sur_changement` (le nom et le prénom changent) ;
    preuves de la vérification du SIRET par `fn_proteger_verification_siret_liberal`. Le tableau du
    §6.2 ne prévoyait pas ces onze champs : soit les effacer à la suppression (migration B9, avec
    une assertion dans la suite SQL), soit acter leur conservation dans la trace. D'ici là, la
    politique les range dans la trace (« qualification vérifiée », §6.7).
14. **Suppressions hors du parcours de l'application** (relevées par la même revue, non
    instruites) : `fn_admin_supprimer_compte_test`, la suppression physique d'un utilisateur Auth
    (`fn_auth_user_deleted_cleanup_soignant`) et `fn_purger_demo` suppriment la ligne du soignant
    sans passer par `private.fn_rgpd_effacer_pieces_soignant` (corps LIVE, 10/12/2026) ; la demande
    de suppression par e-mail annoncée par `/supprimer-mon-compte` n'a pas de voie serveur
    outillée. « Effacés à la suppression du compte » ne vaut donc que pour la suppression faite
    depuis l'application. Ces voies ne sont pas verrouillées (principe « un gap connu reste
    verrouillé ») : à outiller, ou à faire passer par l'effacement des pièces.
15. **Décisions de qualification après internat** (constat du 10/12/2026, seconde revue fraîche de
    la PR #1218) : `private.qualifications_medicales` garde, pour chaque décision prise par un
    administrateur devant l'attestation de l'Ordre, `specialite_code`, `preuve_empreinte`
    (empreinte SHA-256 de l'état du profil et de la ligne de la pièce au moment de la décision,
    `private.fn_empreinte_qualification` ; pas une copie, ni l'empreinte du fichier), `decide_par`,
    `decide_le`, `motif` (texte libre de 20 à 1 000 caractères) et, en cas de révocation,
    `revoque_le`, `revoque_par`, `motif_revocation`.
    La table n'a ni clé étrangère ni déclencheur ; aucune des quatre fonctions qui la citent
    (`fn_admin_decider_qualification_medicale`, `fn_admin_revoquer_qualification_medicale`,
    `fn_admin_lire_qualification_medicale`, `private.fn_qualification_medicale_actuelle`) n'efface
    une ligne ni un motif, et ni `fn_supprimer_mon_compte` ni
    `private.fn_rgpd_effacer_pieces_soignant` ne la citent : elle survit entière à la suppression
    du compte, alors que la spécialité est retirée du profil. Les deux motifs sont aussi recopiés
    dans le journal d'audit, immuable. Cette table manquait à l'inventaire du §6.2, qui range les
    motifs des décisions de revue parmi les données effacées : un texte libre peut reprendre ce
    qui est lu sur l'attestation. Conservation constatée, pas décidée : soit neutraliser les deux
    motifs à la suppression et cesser de les recopier dans le journal d'audit, où ils ne peuvent
    plus être retirés (migration B9 à partir de la définition LIVE, avec une assertion dans la
    suite SQL ; recommandé, par cohérence avec le §6.2), soit acter leur conservation. D'ici là,
    la politique nomme cette décision dans la trace (« décision motivée correspondante », §6.7) ;
    si les motifs sont neutralisés dans la table, retirer ces mots.
16. **Autres données d'identification non effacées à la suppression** (relevées le 10/12/2026, non
    instruites) : sur le profil, `telephone_en_attente_verification` et `etudiant_details` (texte
    déclaré par le soignant) ne sont cités ni par les deux fonctions de suppression ni par les
    déclencheurs lus au point 13 ; les tables `emails_envoyes` (adresse du destinataire),
    `otps_telephone` (numéro de téléphone), `parcours_inscription` et `parcours_liberal_soignants`
    ne sont pas citées non plus ; `sms_envoyes` perd le numéro et le lien au soignant mais garde
    `contenu`. Elles relèvent de la ligne « Données d'identification » de la politique, pas des
    pièces. Des états du profil posés par la vérification du SIRET ou par le parcours ne sont pas
    non plus remis à leur valeur de départ (`statut_liberal`, `date_passage_liberal`, `code_ape`,
    `type_exercice`, `type_contrat`, `nir_verifie`) : ce sont des états, pas des informations lues
    sur une pièce.
17. **Journal d'audit : informations d'une pièce écrites lors d'une revue manuelle** (constat du
    10/12/2026, même revue). Le journal est immuable (`dec_audit_immuable`,
    `dec_proteger_audit_delete`, `dec_proteger_audit_update`) et la suppression du compte n'y fait
    que des insertions : ce qui y est écrit reste. Or il ne contient pas que des identifiants
    pseudonymes, des compteurs et des noms de champs (ligne « Journal d'audit » du §6.2). Relevé non
    exhaustif des écrivains :
    - `fn_admin_moderer_document_internal_20260810` (corps LIVE, md5
      `a7202351ae742b236aa4c08360a2df08`), appelée quand un administrateur valide ou rejette une
      pièce : l'entrée `MODERATION_DOCUMENT` porte, à la validation, `champs_confirmes` (nom et
      prénom lus sur la pièce, date de naissance, numéro professionnel, quatre derniers caractères
      de l'IBAN, dates d'émission et d'expiration, profession, formation, année validée, spécialité
      de la licence) et `override_raison` en texte libre ; au rejet, le motif en texte libre ; dans
      les deux cas un `snapshot` avec le nom, le prénom et la date de naissance du profil, le motif
      du rejet précédent et la clé de stockage ;
    - `fn_verifier_coherence_documents` : l'entrée `COHERENCE_DOCUMENTS_ALERTE` porte le nom et le
      prénom du profil ;
    - les deux motifs du point 15 et le chemin de fichier du point 1.

    La suite SQL de la suppression ne le voit pas : elle ne relit que les entrées d'audit
    rattachées au soignant, pas à ses pièces. L'article 4 de la politique de confidentialité
    (« Seules les métadonnées administratives (qui a fait quoi, quand, depuis où) sont
    enregistrées ») est donc inexact pour ces entrées. Deux voies, qui ne s'excluent pas : ne plus
    écrire ces valeurs dans le journal (migration B9 à partir de la définition LIVE ; recommandé),
    et aligner l'article 4 (HARD STOP n°4), puisque les entrées déjà écrites ne se corrigent pas.
    D'ici là, la ligne « Documents professionnels » de la politique exclut nommément les journaux
    d'audit (§6.7).

### 6.7 Texte utilisateur — politique de confidentialité alignée le 10/12/2026 (HARD STOP n°4)

Surface : `src/pages/PageConfidentialite.tsx`, art. 5 « Durées de conservation », tableau
(colonnes « Catégorie de données », « Durée active », « Archivage »). Seule surface qui portait
cette affirmation : les CGU, la page `/supprimer-mon-compte` et l'application iOS (qui ouvre la
page web `/confidentialite`) ne la reprennent pas.

| | Catégorie de données | Durée active | Archivage |
|---|---|---|---|
| Ancien texte (jusqu'au 10/12/2026) | Documents professionnels | Durée de validité | 5 ans |
| Nouveau texte, ligne 1 | Documents professionnels du Soignant (copies et informations lues sur le document, hors trace et journaux d'audit ci-dessous) | Pendant la durée du compte | Effacés à la suppression du compte |
| Nouveau texte, ligne 2 | Trace de la vérification de ces documents (type de document, dates, résultat, qualification vérifiée et décision motivée correspondante, sans copie) | Pendant la durée du compte | 5 ans |

**Texte de départ.** La proposition du 28/11/2026 : « Documents professionnels (copies et
informations lues sur le document) : pendant la durée du compte ; effacés à la suppression du
compte. Trace de la vérification (type de document, date, résultat, sans copie) : 5 ans. »

**Ajustements, chacun parce que le serveur fait autre chose que ce que disait la proposition.**

| Mots ajoutés ou changés | Ce que fait le serveur |
|---|---|
| « du Soignant », « de ces documents » | La suppression d'un compte établissement n'efface pas ses pièces (§6.6, point 12). La promesse d'effacement et la durée de 5 ans ne valent que pour le compte soignant. |
| « hors trace […] ci-dessous » | Tout ce qui est lu sur une pièce n'est pas effacé : les dates de validité restent sur la ligne de la pièce (décision du §6.2), onze champs du profil restent pour une licence de remplacement ou une attestation de scolarité (§6.6, point 13), et la décision de qualification après internat reste entière (§6.6, point 15). |
| « dates » au pluriel | La trace garde les dates de dépôt, de vérification et de validité. |
| « résultat, qualification vérifiée » | La trace garde le statut de vérification et ce que la vérification a établi : spécialité et validité de la licence de remplacement, formation, année validée, profession autorisée, statut d'étudiant ou d'interne, spécialité reconnue après internat. |
| « et décision motivée correspondante » | Pour la qualification après internat, le serveur garde la décision de l'administrateur : date, auteur, empreinte de l'état vérifié, motif en texte libre, révocation éventuelle et son motif (§6.6, point 15). |
| « et journaux d'audit » | Le journal d'audit est immuable et la suppression n'y retire rien. Quand un administrateur a validé ou rejeté une pièce à la main, l'entrée garde ce qu'il a confirmé sur la pièce (nom, prénom, date de naissance, numéro professionnel, dates, formation) et ses motifs (§6.6, point 17). Les journaux ont leur ligne plus bas dans le même tableau (« Journaux d'audit | — | 5 ans »). |

Autres adaptations, de forme : la phrase est répartie sur deux lignes du tableau, et la trace
reçoit la même durée active que la pièce dont elle est issue. La date de mise à jour affichée par
la page passe au 10 décembre 2026.

**Pourquoi l'ancien texte était faux.** « Durée de validité » : aucune fonction ne supprime une
pièce à son échéance (le cron des pièces arrivant à expiration n'envoie que des rappels) ; la pièce
reste tant que le compte existe. « 5 ans » d'archivage : depuis le 28/11/2026, les copies des
pièces du soignant sont effacées à la suppression du compte ; seule la trace sans copie est gardée.

**Vérification du serveur (production, lecture seule, 10/12/2026).**

- Les migrations `20261128140000` et `20261128140100` sont enregistrées avec leurs `statements`.
- Le corps LIVE de cinq fonctions a la même empreinte md5 que celui du fichier
  `20261128140100` : `private.fn_rgpd_effacer_pieces_soignant`, `public.fn_supprimer_mon_compte`,
  `public.fn_rgpd_purge_automatique_inactifs`, `private.fn_lancer_purge_stockage_rgpd`,
  `private.fn_rgpd_decision_objet_soignant`.
- Chaîne de la suppression : edge `delete-account` → `fn_supprimer_compte_rate_limited` →
  `fn_supprimer_mon_compte` → `private.fn_rgpd_effacer_pieces_soignant`.
- Le cron `jolene_rgpd_purge_stockage` est actif (168 passages réussis sur les sept derniers
  jours) et l'edge `purge-stockage-rgpd` est déployée.
- Effacé dans la transaction, sur la ligne de la pièce : `nom_fichier`, `libelle`, `motif_rejet`,
  `resultat_ia`, `nom_extrait_ia`, `prenom_extrait_ia`, `coherence_nom`, `score_confiance_ia`,
  `s3_version_id`, `verification_attempt_id`. Effacé sur le profil, parmi ce qu'une pièce ou une
  vérification y avait posé : date et lieu de naissance, sexe, IBAN, noms et profession des
  annuaires RPPS et ADELI, spécialité, détail de cohérence d'identité, preuves du SIRET (§6.6,
  point 13).
- Gardé (la « trace »), inventaire fait le 10/12/2026 sur les colonnes du profil et sur les tables
  liées à une pièce que les deux fonctions de suppression ne citent pas :
  - sur la ligne de la pièce : type, statut de vérification, dates de dépôt, de vérification et de
    validité, vérificateur, type et taille du fichier, révocation éventuelle ;
  - sur le profil anonymisé : les onze champs du §6.6, point 13 ;
  - dans `private.qualifications_medicales` : la décision de qualification après internat, motifs
    compris (§6.6, point 15).
- Le journal d'audit, immuable, n'est pas touché par la suppression : il garde ce qui y a été
  écrit, dont des informations lues sur une pièce quand un administrateur l'a validée ou rejetée à
  la main, et les motifs du point 15 (§6.6, point 17). Le texte l'exclut nommément ; il a sa ligne
  dans le même tableau de la politique (« Journaux d'audit | — | 5 ans »).
- Aucun compte soignant n'est supprimé en production à cette date : les files de purge sont vides.

**Deux précisions que le texte ne détaille pas**, sans le contredire :

1. Les fichiers sont effacés par le cron horaire, donc au plus une heure après la suppression en
   marche normale (alerte au-delà de 24 h, §6.3).
2. La purge de la trace à 5 ans n'est pas automatisée (§6.6, point 2). Aucune trace ne peut
   atteindre cinq ans avant décembre 2031 ; l'automatisation est à livrer avant cette date, sans
   quoi le texte publié deviendrait inexact.

**Ce que le texte ne couvre pas** : les pièces de vérification d'un établissement, dont le sort à
la suppression du compte reste à décider (§6.6, point 12). La politique n'en disait rien d'exact
avant ; elle n'en dit rien après. Et il ne vaut que pour la suppression faite depuis
l'application (§6.6, point 14).

**Force des sources.** « Effacés à la suppression du compte » et le contenu de la trace décrivent
le serveur. « 5 ans » est un *choix de conformité Jolene* (§6.2 : preuve de la vérification si une
mise en relation est contestée, durée de la prescription de C. civ. 2224), pas une durée imposée
par un texte. Décrire ce que le serveur garde ne décide pas qu'il doit le garder : les points 13,
15 et 17 du §6.6 restent des décisions à prendre. Si le serveur est corrigé, le texte se
resserre d'autant : « et décision motivée correspondante » se retire si les motifs sont neutralisés
(point 15) ; « qualification vérifiée » si les onze champs et la décision elle-même sont effacés
(points 13 et 15). L'exclusion des journaux d'audit reste due tant que des entrées déjà écrites
portent ces informations (point 17), et « dates » au pluriel reste exact dans tous les cas.

Décision prise par Claude sur délégation explicite de la fondatrice du 10/12/2026 (« Prends toutes
les décisions »), dans la continuité de celle du 24/11/2026 (« t'as mon go pour tout faire et tout
merger meme paiements etc »). Règle suivie : un texte s'aligne sur le comportement réel du serveur,
sources à l'appui ; aucune règle de droit nouvelle, ni contrat ni CGU modifiés.

## Récapitulatif — à câbler avant échéance

| Sujet | Échéance | Type | Statut |
|---|---|---|---|
| DAC7 (collecte fiscale + déclaration) | 1ère clôture annuelle avec revenus | Dev | À faire |
| 242 bis — récapitulatif annuel | 1ère clôture annuelle | Dev | À faire |
| Réception factures via PA | 01/09/2026 | Admin (Gabrielle, 15 j) | À faire |
| Émission via PA (Factur-X → PA) | 09/2027 | Dev | À planifier |
| Verrou docs santé (VACCINATIONS/MEDECINE_TRAVAIL) | Fait | Dev (trigger) | ✅ Verrouillé |
| ARRET_MALADIE : attestation sur l'honneur + verrou | Fait (10/07/2026) | Produit + Dev | ✅ Livré — migration 20260710090000 (§1.4) |
| Suppression compte soignant : fichiers et noms lus par l'IA effacés | Fait (28/11/2026) | Dev | ✅ Migrations 20261128140000 et 20261128140100 (§6) |
| Politique de confidentialité, ligne « Documents professionnels » | PR #1218, texte daté du 10/12/2026 | HARD STOP n°4, sur délégation du 10/12/2026 | Alignée sur le serveur (§6.7) |
| Purge à 5 ans de la trace de vérification des pièces | Avant décembre 2031 | Dev | À faire (§6.6, point 2 ; §6.7) |
| Suppression compte établissement : pièces de vérification non effacées | À décider | Décision + Dev (B9) | À faire (§6.6, point 12) |
| Suppression compte soignant : onze champs de licence et de scolarité gardés sur le profil | À décider | Décision + Dev (B9) | À faire (§6.6, point 13) |
| Suppression compte soignant : décisions de qualification après internat gardées, motifs compris | À décider | Décision + Dev (B9) | À faire (§6.6, point 15) |
| Suppressions hors du parcours de l'application : pièces non effacées, voie par e-mail non outillée | À planifier | Dev (B9) | À faire, non verrouillé (§6.6, point 14) |
| Journal d'audit : informations d'une pièce écrites à la revue manuelle ; article 4 de la politique inexact pour ces entrées | À décider | Décision + Dev (B9) ou HARD STOP n°4 | À faire (§6.6, point 17) |
| Purge des inactifs : réalignement avant planification | Avant planification | Dev + décision | Verrouillée (§6.5) |
| Nom d'objet opaque à l'upload (audit immuable) | À planifier | Dev web + iOS | À faire (§6.6) |
