-- Article d'aide publié « Comprendre la commission Jolene »
-- (slug etab-comprendre-commission-jolene, audience ETABLISSEMENT) : assiette
-- mise en accord avec le calcul du serveur et avec l'article 2 des CGV, comme
-- le contrat de service v1.0.1 (migration 20261210200000). Le calcul ne
-- change pas.
--
-- Avant : « 15 % du montant brut total », base = heures × taux + majorations,
-- exemple sans IFM ni ICP et arrondi à 31,87 € (le serveur arrondit à 31,88 €).
-- Après : mots de l'article 2 des CGV, heures retenues, libellés déjà affichés
-- par le détail financier et la facture (« honoraires bruts », « brut total
-- (base + IFM + ICP) »). Aucune formule « heures × taux » énoncée comme règle
-- (le serveur peut retenir un taux plafonné) : les chiffres sont un exemple
-- aux hypothèses dites, recalculé avec les arrondis de
-- fn_calculer_financier_mission.
--
-- Mise à jour par slug, sur la seule version lue en production le 10/12/2026
-- (md5 8793e27b168b1f58ab5d53f75abb3b41). Idempotente : sans effet si le
-- texte est déjà à jour ou si l'article n'existe pas (base neuve sans les
-- articles). Un texte modifié entre-temps fait échouer la migration au lieu
-- d'être écrasé ou laissé faux en silence. L'article « cgu-jolene » (non
-- publié) n'est pas touché.

DO $article_commission_assiette$
DECLARE
  v_slug constant text := 'etab-comprendre-commission-jolene';
  v_md5_avant constant text := '8793e27b168b1f58ab5d53f75abb3b41';
  v_contenu_actuel text;
  v_contenu text := $contenu_article$## Principe

En contrepartie du service rendu (mise à disposition de la plateforme, mandat de facturation, bulletin de paie automatisé, support, etc.), Jolene perçoit une **commission** sur chaque mission réalisée par votre intermédiaire.

Cette commission est due par votre établissement à Jolene SASU. Elle est définie dans l'**article 4 du contrat de service** que vous avez signé.

## Taux de commission

### Taux par défaut
**15 % HT** de la base financière de la mission (taux standard contractuel).

### Cascade de résolution
Le taux applicable suit cette cascade au moment de l'assignation :

1. **Taux établissement** (`etablissements.taux_commission_negocie`) — si vous avez négocié un taux personnalisé avec Jolene
2. **Taux groupe santé** (`groupes_sante.taux_commission_negocie`) — si votre étab appartient à un groupe avec accord-cadre
3. **Défaut 15 %** — si ni taux étab ni taux groupe

Le taux est consultable dans **Profil → Paramètres financiers**.

### Figement à l'assignation
Le **taux** est **figé** au moment de l'assignation du soignant à la mission (colonne `missions.taux_commission_fige`). Toute renégociation ultérieure n'affecte que les **futures missions**, pas les missions déjà assignées.

Le **montant** de la commission n'est pas figé à l'assignation : il résulte de l'application de ce taux à la base financière de la mission (article 4.4 du contrat de service).

## Calcul

```
Commission HT = Base financière de la mission × Taux commission
```

La commission est calculée sur la base financière validée dans la Plateforme : honoraires HT pour une mission libérale, ou rémunération brute contractuelle pour une mission salariée, majorations et indemnités incluses lorsqu'elles entrent dans cette base (article 2 des CGV, article 4.3 du contrat de service).

Les heures retenues pour cette base sont, pauses exclues, le plus élevé du total des heures prévues et du total des heures pointées, sauf lorsque la résolution d'un litige fixe les heures.

Dans le détail financier de la mission et sur la facture de commission, cette base apparaît sous le libellé **honoraires bruts** pour une mission libérale, et **brut total (base + IFM + ICP)** pour une mission salariée.

Exemple, avec ces hypothèses : 8 heures retenues à 25 €/h (taux appliqué sans plafond), dont 2 heures de nuit majorées de 25 %, au taux de commission standard de 15 % HT ; pour la mission salariée, une IFM de 10 % de la base et une ICP de 10 % de la base et de l'IFM.
- Base = 8 × 25 + 2 × 25 × 25 % = 200 + 12,50 = **212,50 €**
- Mission libérale : commission = 15 % × 212,50 € = **31,88 € HT**
- Mission salariée : IFM = 21,25 € ; ICP = 10 % × (212,50 + 21,25) = 23,38 € ; brut total (base + IFM + ICP) = **257,13 €** ; commission = 15 % × 257,13 € = **38,57 € HT**

TVA applicable Jolene : **20 %** standard (Jolene est une SASU non exonérée pour ses prestations de service).

## Fréquence de facturation

Selon votre configuration de paiement :

### Sans Stripe Connect (mode classique)
- **Facturation mensuelle** consolidée le 1er du mois suivant
- 1 facture regroupant toutes les commissions du mois
- Payable à 30 jours par virement bancaire vers Jolene SAS

### Avec Stripe Connect activé
- **Facturation hebdomadaire** automatique (cron `fn_auto_facturation_mensuelle` adapté)
- 1 facture par semaine ISO échue
- Prélèvement automatique sur votre carte/IBAN Stripe sous 7 jours

### Mode mission par mission (en option)
Si configuré (`mode_facturation = PAR_MISSION`), une facture est générée à chaque mission terminée. Utile pour les groupes ou EHPAD qui veulent un suivi détaillé.

## Délai de paiement

**30 jours date d'émission** par défaut (article 4.5 contrat de service). Configurable par négociation.

Au-delà de 30 jours : email de relance automatique (J+7), puis blocage de publication de nouvelles missions à J+21 (article 5.1 contrat). Réactivation immédiate à régularisation.

## Téléchargement des factures

Allez sur **Finances → Factures de commission**. Chaque facture est en PDF + XML Factur-X (conforme facturation électronique). Vous pouvez aussi consulter l'historique de prélèvements Stripe si applicable.

## Avoir / régularisation

En cas de litige résolu en faveur du soignant ou d'ajustement post-mission, Jolene émet un **avoir** (type_document = `AVOIR`) qui se déduit de la prochaine facture.

## Liens utiles

- [Pourquoi déposer mon RIB](/aide/etab-pourquoi-deposer-rib)
- [Publier ma première mission](/aide/etab-publier-premiere-mission)
- [Comment résoudre un litige](/aide/etab-resoudre-litige)$contenu_article$;
BEGIN
  SELECT a.contenu INTO v_contenu_actuel FROM public.articles_aide a WHERE a.slug = v_slug;
  IF NOT FOUND THEN
    RAISE NOTICE 'Article % absent : rien à mettre à jour (base sans articles d''aide).', v_slug;
    RETURN;
  END IF;
  IF v_contenu_actuel = v_contenu THEN
    RETURN;
  END IF;
  IF pg_catalog.md5(v_contenu_actuel) IS DISTINCT FROM v_md5_avant THEN
    RAISE EXCEPTION 'Article % modifié depuis la lecture du 10/12/2026 (md5 %, attendu %) : relire le texte avant de le remplacer.',
      v_slug, pg_catalog.md5(v_contenu_actuel), v_md5_avant;
  END IF;
  UPDATE public.articles_aide SET contenu = v_contenu WHERE slug = v_slug;
END;
$article_commission_assiette$;
