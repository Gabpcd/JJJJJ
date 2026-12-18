# Assiette de la commission : écart entre le contrat de service et le calcul

> Constat du 10/12/2026, établi en lecture seule sur la production. **Ni le contrat, ni les CGV, ni
> le calcul ne sont modifiés** : la règle de délégation permet d'aligner un texte sur le contrat ou
> sur le serveur, pas de choisir entre les deux quand ils divergent. La décision (§8) revient à la
> fondatrice (HARD STOP n°4 pour le texte, B9 pour le calcul).

**Suite :** écarts n°1 et n°2 et point du § 6 résolus par #1225 (voie 1 du § 8 : contrat de service v1.0.1 du 10/12/2026, § 4.3 et § 4.4 réécrits).

## 1. En bref

- Le contrat de service de l'établissement (§ 4.3) définit l'assiette par une parenthèse :
  « heures travaillées multipliées par le taux horaire, majorations incluses ».
- Le serveur applique le taux à `net_a_payer`. Pour une mission **libérale**, c'est bien ce
  montant. Pour une mission **salariée**, `net_a_payer` ajoute l'indemnité de fin de mission (10 %)
  et l'indemnité compensatrice de congés payés (10 % du brut et de l'IFM) : l'assiette vaut
  1,21 fois le montant décrit par la parenthèse.
- Les CGV (art. 2), elles, décrivent le calcul : « majorations et indemnités incluses ».
- Second écart, plus petit : le contrat parle d'heures « travaillées », le serveur retient le plus
  élevé du prévu et du pointé.
- Aucun texte ne contredit à la fois le contrat et le calcul : **aucun texte n'est aligné** par
  la PR qui apporte cette note. Un montant, lui, est en dessous des deux : l'estimation des frais
  avant publication d'une mission salariée, qui n'inclut ni majorations ni indemnités (§7).

## 2. Les textes

### 2.1 Contrat de service de l'établissement

Fichier `src/constantes/contratServiceEtablissement.ts`, version `v1.0` (`CONTRAT_SERVICE_VERSION`),
accepté à l'activation du compte établissement.

> 4.2 Le taux de commission applicable est exprimé hors taxes et correspond à celui défini sur le
> profil Établissement au moment de l'assignation de la mission. Le taux standard est de 15 % HT.
> Il peut être négocié individuellement ou au niveau du groupe de santé d'appartenance.
>
> 4.3 La commission est calculée sur le montant brut total de la mission (heures travaillées
> multipliées par le taux horaire, majorations incluses). La TVA au taux en vigueur s'y ajoute ; au
> taux de 20 %, la commission standard de 15 % HT représente 18 % TTC. Elle est due exclusivement
> par l'Établissement à Jolene et ne réduit jamais la rémunération du Soignant.
>
> 4.4 La commission est figée au moment de l'assignation de la mission et ne peut être modifiée a
> posteriori sauf renégociation explicite.

Dans ce contrat, « majoration » désigne les majorations de nuit, de dimanche et de jour férié
(§ 5.1). Les mots « indemnité », « IFM » et « congés payés » n'y figurent pas. Aucune clause ne
règle la hiérarchie entre ce contrat et les CGV. L'article 11 prévoit que toute modification passe
par un avenant écrit, notifié avec un préavis de 30 jours et accepté par l'établissement.

### 2.2 Conditions générales de vente

Fichier `src/pages/PageCGV.tsx`.

> Article 2 — […] Jolene facture à l'Établissement des frais de service calculés sur la base
> financière validée dans la Plateforme : honoraires HT pour une mission libérale, ou rémunération
> brute contractuelle pour une mission salariée, majorations et indemnités incluses lorsqu'elles
> entrent dans cette base.
>
> Article 3 — […] une commission de 15 % HT de la base financière définie à l'article 2, facturée
> à l'Établissement.

### 2.3 Conditions générales d'utilisation

`src/pages/PageCGU.tsx` ne dit rien de la commission ni de son assiette.

## 3. Le calcul

Définitions LIVE lues le 10/12/2026 par `pg_get_functiondef` (projet de production). Les
empreintes sont celles de `md5(prosrc)`.

| Fonction (schéma `public`) | Empreinte | Rôle |
|---|---|---|
| `dec_calculer_finance_mission` | `26a5d74ace998afe928489c47fc756c0` | trigger `dec_mission_z_finance` : brut, majorations, IFM, ICP, `net_a_payer` |
| `dec_calculer_commission` | `2767aab47df4d531744cd751a4faed95` | trigger `dec_mission_zz_commission` : commission |
| `fn_calculer_financier_mission` | `0c3fc9261f2a8dfe16c8f62fe3dfa635` | trigger `zzzz_calculer_financier`, dernier de la chaîne : même calcul, refait |
| `fn_calculer_remuneration_mission` | `453cddf37d5455cd855ec277a9f7cd28` | brut d'un créneau, majorations comprises |

Les triggers de `missions` s'exécutent dans l'ordre alphabétique de leur nom ; les trois premiers
du tableau s'enchaînent dans cet ordre.

**Assiette.** `dec_calculer_finance_mission` :

```sql
  IF NOT v_est_liberal THEN
    v_taux_ifm := 0.10;
    v_taux_icp := 0.10;
    v_ifm := round(v_brut * v_taux_ifm, 2);
    v_icp := round((v_brut + v_ifm) * v_taux_icp, 2);
  END IF;
  …
  NEW.total_brut := round(v_brut, 2);
  …
  NEW.net_a_payer := round(v_brut + v_ifm + v_icp, 2);
```

**Commission.** `dec_calculer_commission` (mission `TERMINEE`, ou `EN_COURS` en libéral) :

```sql
        NEW.montant_commission_ht := ROUND(NEW.net_a_payer * (v_taux / 100.0), 2);
        NEW.montant_commission_tva := ROUND(NEW.montant_commission_ht * 0.20, 2);
```

`fn_calculer_financier_mission` refait le même calcul
(`v_commission_ht := ROUND(NEW.net_a_payer * v_commission_taux / 100.0, 2)`) et porte ce
commentaire, qui montre que l'assiette est voulue dans le code :

```sql
  -- Les congés payés d'un CDD incluent l'IFM dans leur assiette. Conserver
  -- cette assiette canonique évite de sous-estimer à la fois le dû soignant
  -- et la commission calculée ensuite sur ce dû.
```

**En clair.**

- `total_brut` = heures × taux horaire (plafonné si le plafond de l'établissement s'applique)
  + majorations de nuit, de dimanche et de jour férié. C'est le montant que décrit la parenthèse
  du § 4.3.
- `net_a_payer` = `total_brut` en libéral ; `total_brut` + IFM + ICP en salarié, soit
  `total_brut` × 1,21.
- Commission HT = `net_a_payer` × taux ÷ 100, arrondie au centime. TVA : 20 %.
- Taux, en résumé : celui figé à l'assignation (`taux_commission_fige`), à défaut le taux négocié
  de l'établissement, à défaut le paramètre `commission_defaut_pct` (15). La cascade exacte est
  dans `dec_calculer_commission` et `fn_calculer_financier_mission`.
- Heures : le plus élevé du total des créneaux prévus et du total des créneaux pointés, pauses
  exclues (`GREATEST(…)` dans `fn_calculer_financier_mission`), ou les heures fixées par la
  résolution d'un litige.

**Facturation.** La facture de commission additionne les `montant_commission_ht` des missions
(`fn_generer_facture`, `fn_auto_facturation_mensuelle`,
`fn_generer_facture_mensuelle_internal_20260801`). En libéral,
`fn_preparer_facture_commission_periode` applique le taux au montant HT de la facture
d'honoraires.

**Données.** Recoupé en production, en lecture seule : sur une mission salariée assignée, la
commission enregistrée est égale au taux appliqué à `net_a_payer` et différente du taux appliqué
à `total_brut` ; sur une mission libérale, les deux coïncident.

## 4. Écart n°1 : indemnités de la mission salariée

| | Contrat § 4.3 (lecture de la parenthèse) | Calcul |
|---|---|---|
| Assiette en libéral | heures × taux, majorations incluses | identique |
| Assiette en salarié | heures × taux, majorations incluses | ce montant + IFM 10 % + ICP 10 % (× 1,21) |

Exemple : mission salariée de 10 heures à 20 € de l'heure, sans majoration, au taux standard.

| | Montant |
|---|---|
| Brut (`total_brut`) | 200,00 € |
| IFM, 10 % du brut | 20,00 € |
| ICP, 10 % du brut et de l'IFM | 22,00 € |
| Assiette du calcul (`net_a_payer`) | 242,00 € |
| **Commission HT calculée** (15 % de 242,00 €) | **36,30 €** |
| Commission HT selon la parenthèse du § 4.3 (15 % de 200,00 €) | 30,00 € |
| Écart | 6,30 € HT, soit + 21 % |

Rapportée à « heures × taux », la commission calculée vaut 18,15 % HT, et non 15 %. La même
mission en libéral donne 30,00 € dans les deux lectures.

Ce que la note ne tranche pas : « montant brut total de la mission » peut se lire, hors de sa
parenthèse, comme incluant les indemnités dues au salarié. La parenthèse, elle, ne les mentionne
pas. Dire laquelle des deux lectures l'emporterait en cas de contestation est une question de
droit, à poser à un conseil ; cette note constate seulement que le texte ne décrit pas le calcul.

## 5. Écart n°2 : heures « travaillées »

Le contrat calcule sur les heures « travaillées ». Le serveur retient le plus élevé du prévu et du
pointé, pauses exclues : si le soignant travaille moins que prévu, l'établissement est facturé sur
le prévu. C'est la règle de rémunération du projet (plancher prévisionnel garanti, `CLAUDE.md`),
mais le contrat ne l'énonce pas.

Exemple : 10 heures prévues, 8 heures pointées, 20 € de l'heure, mission libérale. Assiette du
calcul : 200,00 € ; assiette selon « heures travaillées » : 160,00 €.

## 6. Point voisin, non instruit : § 4.4

Le § 4.4 dit que « la commission est figée au moment de l'assignation ». Le serveur fige le
**taux** à l'assignation (`taux_commission_fige`) et calcule le **montant** quand la mission se
termine, sur les heures retenues. Le § 4.2 parle bien du taux ; le § 4.4 gagnerait à le dire aussi.

## 7. Surfaces relues

« Contrat » : accord avec la parenthèse du § 4.3. « Calcul » : accord avec le serveur. Une surface
n'aurait été alignée que si elle contredisait les deux.

| Surface | Texte | Contrat | Calcul |
|---|---|---|---|
| CGV art. 2 et 3 (`PageCGV.tsx`) | « rémunération brute contractuelle […], majorations et indemnités incluses lorsqu'elles entrent dans cette base » | écart (indemnités) | oui |
| FAQ de l'accueil (`seo-contenu/accueil.ts`) | reprend les CGV mot pour mot | écart (indemnités) | oui |
| Script d'appel des agents de croissance (`private.fn_growth_script_appel`) | reprend les CGV | écart (indemnités) | oui |
| Page Tarifs (`Tarifs.tsx`, `seo-routes.ts`) | « honoraires HT d'une mission libérale ou […] rémunération brute contractuelle d'une mission salariée » ; « base financière validée » | ne contredit pas | ne contredit pas |
| Guide établissement (`seo-contenu/guides.ts`) | « sur la base financière validée de la mission » | ne contredit pas | ne contredit pas |
| Pages « recruter » (`recruter-soignants.ts`, `RecruterSoignants.tsx`) | « sur le montant de la mission » | ne contredit pas | ne contredit pas |
| E-mail de prospection et publication des agents (`private.fn_growth_agent_prospection`, `private.fn_growth_agent_posts`) | « sur le montant de la mission » | ne contredit pas | ne contredit pas |
| Détail financier d'une mission salariée (`DecompositionFinanciere.tsx`) | « {taux}% HT × {montant} brut total (base + IFM + ICP) » | écart (indemnités) | oui |
| Détail financier d'une mission libérale (`DecompositionFinanciere.tsx`) | « {taux}% HT × {montant} honoraires bruts » | oui | oui |
| Facture de commission en PDF (`facture-commission-pdf.ts`) | « super brut (base + IFM + ICP) » ; « honoraires bruts » | écart (indemnités, salarié) | oui |
| CGV art. 8.2, mission réalisée hors plateforme (`PageCGV.tsx`) | « 15 % HT des montants versés au Professionnel » | écart (indemnités, salarié) | oui |
| Argumentaire interne (`AdminSales.tsx`) | taux seulement | sans objet | sans objet |
| Application iOS | aucun texte sur l'assiette | sans objet | sans objet |

Les surfaces en « écart » avec le contrat disent toutes la même chose que le serveur : les modifier
reviendrait à choisir le contrat contre le calcul, ce que la délégation exclut.

**Estimation avant publication : un montant en dessous des deux.** Le formulaire de mission
(`FormulaireMission.tsx`, `EncartCommissionDegressif.tsx`) et le récapitulatif
(`mission/ModalRecapMission.tsx`) estiment, pour une mission salariée, des frais égaux au taux
appliqué à « taux horaire × durée », sans majorations, IFM ni ICP.

- Sans majoration, l'estimation donne le montant de la parenthèse du § 4.3 et reste en dessous du
  calcul (dans l'exemple du §4 : 30,00 € annoncés, 36,30 € calculés).
- Avec une majoration de nuit, de dimanche ou de jour férié, elle est en dessous **du contrat et
  du calcul** : les deux incluent les majorations. Même mission avec 4 heures de nuit majorées de
  25 % : brut 220,00 € ; estimation 30,00 € ; 33,00 € selon la parenthèse du contrat ; 39,93 €
  calculés (15 % de 266,20 €).

Les textes qui entourent ce montant n'énoncent pas l'assiette : la base est affichée (libellé
« Base brute estimée », suivi du taux horaire et de la durée entre parenthèses), et la mention
« Estimation indicative. Le bulletin employeur fera foi et ajoutera les charges, majorations CCN,
IFM 10 % et ICP 10 % applicables au CDD. » parle du bulletin, pas des frais de Jolene. En libéral,
le récapitulatif inclut déjà les majorations (« Honoraires estimés HT, majorations incluses »).

**Choix de lecture à faire valider.** La ligne « Frais Jolene », suivie du taux (« 15 % HT » au
taux par défaut) et placée juste sous cette base, peut se lire comme l'énoncé d'une assiette sans
majorations ni indemnités. Cette note la traite comme un calcul à corriger, pas comme un texte à
aligner : la fondatrice doit voir ce choix.

Ce montant n'est pas corrigé par la PR qui apporte cette note : c'est un calcul affiché sur un
écran établissement, pas un texte, et sa formule complète dépend de la décision du §8. Y inclure
les majorations ne dépend en revanche d'aucune décision (contrat et calcul sont d'accord) : à
faire dans une PR à part, avec la recette de l'écran aux deux tailles.

## 8. Décision à prendre

Trois voies. Aucune n'est engagée.

1. **Mettre le contrat en accord avec les CGV et le calcul.** Réécrire le § 4.3 avec la
   formulation de l'article 2 des CGV (et préciser le § 4.4 : taux figé, montant calculé en fin de
   mission ; heures retenues). C'est une modification contractuelle : nouvelle version du contrat,
   et, pour les établissements qui ont accepté la version `v1.0`, l'avenant de l'article 11
   (notification, préavis de 30 jours, acceptation). Les estimations avant publication sont alors
   à corriger pour inclure les indemnités.
2. **Mettre le calcul en accord avec la parenthèse du contrat.** Appliquer le taux à
   `total_brut` en salarié. La commission salariée baisserait de 17,4 % (1 − 1 ÷ 1,21) ; seraient
   touchés les triggers financiers, la facture de commission, le détail financier et les CGV.
   Catégorie B9 (paiements).
3. **Ne rien changer.** L'écart resterait. La portée de la parenthèse du § 4.3 face à une facture
   de mission salariée est une question de droit, à poser à un conseil.

**Recommandation de Claude** (une proposition, pas une décision) : la voie 1, après avis d'un
conseil sur la rédaction du § 4.3 et sur le traitement des contrats déjà acceptés. Motif : le
calcul est celui que décrivent les CGV, la facture et le détail financier ; le contrat serait le
seul texte à mettre à jour. Tant que la décision n'est pas
prise, ne pas écrire de nouveau texte qui reprenne la parenthèse du § 4.3 ni la formule « base
+ IFM + ICP » sur une page publique : « sur la base financière validée de la mission » reste la
formulation compatible avec les deux.

## 9. Relevés en passant, hors du périmètre de cette note

- La publication générée par `private.fn_growth_agent_posts` contient « Pas de marge d'agence. » :
  comparaison avec un autre type de prestataire, à relire au regard de la règle 4 de la section
  « Pages publiques et SEO » de `CLAUDE.md`.
- `fn_commission_info_etablissement` renvoie encore une explication du modèle par paliers,
  abandonné ; le composant qui l'affichait n'est plus monté.
- `docs/SEO_STRATEGIE_ACQUISITION.md` signalait déjà l'écart entre le contrat et les CGV comme « à
  trancher » ; il renvoie désormais à cette note.
