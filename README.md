# Jolene

Jolene est une plateforme française de mise en relation directe entre
établissements de santé et professionnels soignants. Elle couvre le cycle de
la mission : publication, candidature, contrat, pointage, facturation et
paiement.

Le produit comprend trois espaces distincts :

- **Soignant** : missions compatibles, candidatures, contrats, pointage,
  revenus et documents administratifs ;
- **Établissement** : publication et suivi des missions, candidatures,
  contrats, pointages, factures et équipe ;
- **Administration** : conformité, modération, pilotage, support et
  observabilité.

Jolene est un outil professionnel de staffing. Il ne fournit ni diagnostic ni
soin médical aux patients. Il conserve uniquement certaines déclarations de
conformité professionnelle susceptibles de révéler une information liée à la
santé, avec un accès restreint ; aucun dossier patient ni certificat médical
n'est demandé.

## Stack

- React 18, TypeScript, Vite, Tailwind CSS et shadcn/ui ;
- Supabase (PostgreSQL, Auth, Storage, Realtime et Edge Functions) ;
- Capacitor 8 pour iOS et Android ;
- Stripe Connect, Yousign, Pro Santé Connect et Chorus Pro ;
- Vitest, Playwright, Lighthouse et GitHub Actions.

## Développement local

Prérequis : Node.js 24 et npm.

```bash
npm ci
npm run dev
```

Les variables Supabase et les secrets tiers ne sont jamais versionnés. Voir
[la procédure staging](docs/staging.md) pour la configuration des
environnements.

## Vérifications

```bash
npm run build
npm test
npm run test:guards
npm run test:regression
npm run test:e2e
```

## Applications natives

- **iOS** : app Swift native dans `ios-native/` (en vente depuis la 2.0.0),
  voir [docs/mobile-swift/](docs/mobile-swift/). La coquille Capacitor iOS
  (`ios/`) est retirée depuis le lot 7 : [docs/mobile-swift/LOT7.md](docs/mobile-swift/LOT7.md).
- **Android** : coquille Capacitor (`android/`).

```bash
npx cap sync
npm run open:android
```

La préparation de production Android, les signatures et les hard stops sont
décrits dans (les parties iOS Capacitor de ces documents sont périmées) :

- [Production Capacitor](docs/CAPACITOR_PRODUCTION.md)
- [Préparation App Store et Play Store](docs/store-readiness.md)
- [Push natif iOS et Android](docs/PUSH_NATIVE_FINAL.md)
- [Métadonnées stores fr-FR](docs/STORE_METADATA_FR.md)

## Sécurité et données

- Aucun secret, keystore ou fichier Firebase n'est accepté dans Git.
- Les tables exposées utilisent RLS et les opérations privilégiées passent par
  des fonctions serveur contrôlées.
- La politique de confidentialité publique est disponible sur
  [jolene.app/confidentialite](https://jolene.app/confidentialite).
- Les vulnérabilités ne doivent pas être publiées dans une issue publique ; le
  contact est `support@jolene.app`.

Projet propriétaire — Jolene SASU.
