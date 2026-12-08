#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════
# Garde-fous non-régression — motifs interdits dans src/.
#
# Chaque violation s'affiche avec fichier:ligne ; sortie 1 si au moins une.
# Règle : on corrige le CODE qui viole un garde-fou, on n'affaiblit JAMAIS
# les motifs ci-dessous.
#
# Usage : npm run test:guards   (depuis la racine du repo)
# ═══════════════════════════════════════════════════════════════════════════
set -uo pipefail
cd "$(dirname "$0")/../.."

FAIL=0

echo "── Garde-fou 1 : zéro 100vh dans src/ (Safari iOS → toujours 100dvh)"
if grep -rn "100vh" src/ --include='*.ts' --include='*.tsx' --include='*.css'; then
  FAIL=1
else
  echo "   OK"
fi

echo "── Garde-fou 2 : zéro catch vide dans src/ (toujours logger ou commenter)"
# perl -0777 : détecte aussi les catch vides multi-lignes, ce que grep ligne
# à ligne raterait. Un catch { /* raison */ } documenté ne matche pas.
EMPTY_CATCH=$(find src -type f \( -name '*.ts' -o -name '*.tsx' \) \
  -exec perl -0777 -ne 'print "$ARGV\n" if /catch\s*(\([^)]*\))?\s*\{\s*\}/' {} +)
if [ -n "$EMPTY_CATCH" ]; then
  echo "$EMPTY_CATCH"
  FAIL=1
else
  echo "   OK"
fi

echo "── Garde-fou 3 : zéro seed/secret de test en dur dans src/"
# Les seeds vivent dans e2e/helpers/, les secrets côté serveur (vault/edge
# functions). Aucun identifiant de compte de test ni clé service_role ne doit
# jamais atteindre le bundle frontend.
if grep -rnE "playwright-soignant|playwright-etab|seed-matching|seedMission|seedSwipe|sb_secret_|SERVICE_ROLE" \
  src/ --include='*.ts' --include='*.tsx'; then
  FAIL=1
else
  echo "   OK"
fi

echo "── Garde-fou 4 : zéro on_behalf_of dans les edge functions escrow (v15)"
# Le mandat SEPA nomme JOLENE créancier → Jolene merchant of record. Remettre
# on_behalf_of casserait les débits (Stripe exigerait un mandat au nom du compte
# connecté — bug recette run #10). Les mentions en commentaire sont autorisées.
OBO=$(grep -rn "on_behalf_of" supabase/functions/escrow-* supabase/functions/stripe-webhook \
  supabase/functions/_shared/stripe-webhook-handler.ts 2>/dev/null \
  | grep -vE ':[0-9]+:\s*(\*|//)' || true)
if [ -n "$OBO" ]; then
  echo "$OBO"
  FAIL=1
elif ! grep -q "mandate_data" supabase/functions/escrow-debit-echeance/index.ts; then
  echo "   mandate_data absent de escrow-debit-echeance (customer_acceptance offline requis)"
  FAIL=1
else
  echo "   OK"
fi

echo "── Garde-fou 5 : audit escrow DIRECT en table (jamais rpc fn_ecrire_audit_safe)"
# Bug binding uuid PostgREST 14.5 : un rpc fn_ecrire_audit_safe côté edge échoue
# (« invalid input syntax for type uuid: null ») → audits muets (bug recette).
# Les fonctions escrow écrivent via le helper auditEscrow (insert direct).
AUDIT_RPC=$(grep -rn "fn_ecrire_audit_safe" supabase/functions/escrow-debit-echeance supabase/functions/escrow-release 2>/dev/null \
  | grep -vE ':[0-9]+:\s*(\*|//)' || true)
if [ -n "$AUDIT_RPC" ]; then
  echo "$AUDIT_RPC"
  FAIL=1
else
  MISSING_AUDIT=0
  for f in escrow-debit-echeance escrow-release; do
    if ! grep -q "auditEscrow" "supabase/functions/$f/index.ts"; then
      echo "   helper auditEscrow absent de $f"
      MISSING_AUDIT=1
    fi
  done
  if ! grep -q "auditEscrow" "supabase/functions/_shared/stripe-webhook-handler.ts"; then
    echo "   helper auditEscrow absent du handler Stripe partagé"
    MISSING_AUDIT=1
  fi
  if [ "$MISSING_AUDIT" -ne 0 ]; then FAIL=1; else echo "   OK"; fi
fi

echo "── Garde-fou 6 : trigger enqueue release au passage DEBITE présent"
# Sans fn_trg_escrow_enqueue_on_debite (migration 20260709130000), un escrow
# DEBITE n'est jamais enfilé dans escrow_release_queue → aucun versement ne part
# (bug recette : release jamais déclenché après settlement).
if ! grep -rlq "fn_trg_escrow_enqueue_on_debite" supabase/migrations/; then
  echo "   migration du trigger fn_trg_escrow_enqueue_on_debite introuvable"
  FAIL=1
else
  echo "   OK"
fi

echo "── Garde-fou 7 : régime affiché = contrat de la MISSION, jamais le profil"
# Bug Lot 11/14 : Facturation affichait le type_exercice du PROFIL soignant
# comme chip de régime → « Libéral » sur une mission CDD. Le seul champ qui
# fait foi sur une ligne financière est type_contrat_applique (mission).
if grep -n "soignant_type_exercice" src/pages/FacturationEtablissement.tsx; then
  echo "   soignant_type_exercice réintroduit dans la Facturation (chip régime profil interdit)"
  FAIL=1
else
  echo "   OK"
fi

echo "── Garde-fou 8 : zéro upload ARRET_MALADIE côté front (zéro donnée de santé)"
# Mini-PR empêchement impérieux (docs/CONFORMITE.md §1.4) : le certificat
# médical ne doit JAMAIS revenir — attestation sur l'honneur uniquement.
if grep -rn "type_document: 'ARRET_MALADIE'" src/; then
  echo "   upload ARRET_MALADIE réintroduit dans src/ (donnée de santé interdite)"
  FAIL=1
else
  echo "   OK"
fi

echo "── Garde-fou 9 : mentions d’autorisation iOS exigées par les SDK natifs"
# Les SDK natifs doivent avoir leurs purpose strings avant toute ouverture du
# sélecteur système (caméra, photothèque, position), sinon le sélecteur échoue
# avant de s’afficher. Depuis le lot 7, l’app iOS livrée est l’app Swift
# (ios-native/) : la coquille Capacitor iOS (ios/) est retirée, voir
# docs/mobile-swift/LOT7.md. Les cinq mentions restent exigées sur l’app Swift.
IOS_PLIST="ios-native/Jolene/Info.plist"
MISSING_IOS_PURPOSE=0
for key in \
  NSLocationWhenInUseUsageDescription \
  NSLocationAlwaysAndWhenInUseUsageDescription \
  NSCameraUsageDescription \
  NSPhotoLibraryUsageDescription \
  NSPhotoLibraryAddUsageDescription; do
  if ! KEY="$key" perl -0777 -e '
    $s = <>;
    $k = $ENV{"KEY"};
    exit($s =~ m{<key>\Q$k\E</key>\s*<string>\s*\S.*?</string>}s ? 0 : 1);
  ' "$IOS_PLIST"; then
    echo "   $key absent ou vide dans $IOS_PLIST"
    MISSING_IOS_PURPOSE=1
  fi
done
if [ "$MISSING_IOS_PURPOSE" -ne 0 ]; then FAIL=1; else echo "   OK"; fi

echo "── Garde-fou 10 : App Links signés par la clé Play App Signing de Jolene"
# Les APK installés depuis Google Play sont signés par la clé gérée par Play,
# pas par la clé d'importation locale. Une empreinte d'upload ici ferait échouer
# l'ouverture vérifiée de https://jolene.app dans l'application publique.
ASSETLINKS="public/.well-known/assetlinks.json"
PLAY_APP_SIGNING_SHA256="18:6E:1F:3A:56:5D:DC:F0:88:0D:DD:58:EB:AF:D9:79:6C:88:7E:E9:61:81:0E:70:A8:3C:78:C3:0A:E8:EE:06"
if ! grep -q '"package_name": "app.jolene"' "$ASSETLINKS" \
  || ! grep -q "\"$PLAY_APP_SIGNING_SHA256\"" "$ASSETLINKS"; then
  echo "   $ASSETLINKS ne contient pas la clé Play App Signing attendue pour app.jolene"
  FAIL=1
else
  echo "   OK"
fi

echo "── Garde-fou 11 : aucun mot de passe de compte Store versionné"
if grep -rnE "Jolene(Test|Demo)[0-9]{4}!|TestJolene[0-9]{4}|const[[:space:]]+DEMO_PASSWORD[[:space:]]*=[[:space:]]*['\"]" \
  scripts docs src e2e --include='*.ts' --include='*.tsx' --include='*.md'; then
  FAIL=1
else
  echo "   OK"
fi

echo "── Garde-fou 12 : identité Jolene unique, sans ancien cœur"
if node scripts/check-brand-assets.mjs; then
  echo "   OK"
else
  FAIL=1
fi

echo "── Garde-fou 13 : aucun MFA administrateur ne peut être réintroduit"
if node scripts/check-no-admin-mfa.mjs; then
  echo "   OK"
else
  FAIL=1
fi

echo "── Garde-fou 14 : aucune fixture ne peut réinitialiser un compte administrateur"
if node scripts/check-admin-password-fixtures.mjs; then
  echo "   OK"
else
  FAIL=1
fi

echo "── Garde-fou 15 : versions mobiles alignées par plateforme (Android, iOS Swift, coquille iOS retirée au lot 7)"
if node scripts/check-mobile-build-alignment.mjs; then
  echo "   OK"
else
  FAIL=1
fi

echo "── Garde-fou 16 : promesses santé et contact RGPD cohérents"
LEGAL_CLAIMS_FAIL=0
LEGACY_DPO_EMAIL="dpo@"'jolene.app'
if grep -rni "$LEGACY_DPO_EMAIL" src README.md db/migrations_archive supabase/migrations; then
  echo "   ancienne adresse DPO réintroduite"
  LEGAL_CLAIMS_FAIL=1
fi
if grep -niE "certif(icat)? médical" \
  src/components/soignant/ModaleAnnulationCandidature.tsx \
  src/components/score/ModaleReclamationScore.tsx \
  | grep -v "N'envoyez aucun certificat médical"; then
  echo "   une modale propose à nouveau un certificat médical"
  LEGAL_CLAIMS_FAIL=1
fi
# Le H1 et les textes d'ouverture d'À propos vivent dans seo-routes.ts (HTML statique compris).
if grep -rni "0 donnée de santé" src/pages/APropos.tsx src/lib/seo-routes.ts src/lib/seo-contenu; then
  echo "   la page À propos promet à nouveau zéro donnée de santé"
  LEGAL_CLAIMS_FAIL=1
fi
if [ "$LEGAL_CLAIMS_FAIL" -ne 0 ]; then FAIL=1; else echo "   OK"; fi

echo "── Garde-fou 17 : le bouton photo ouvre directement la caméra native"
if grep -n "source: CameraSource.Prompt" src/lib/platform.ts; then
  echo "   le menu Capacitor non localisé a été réintroduit sur « Prendre une photo »"
  FAIL=1
else
  echo "   OK"
fi

echo "── Garde-fou 18 : aucun lecteur natif de notations (double-aveugle, lot 4)"
# Publication différée des notations (CLAUDE.md, filtre de visibilité centralisé) : l'app iOS ne lit
# les notes reçues que par fn_mes_notations_recues_avec_stats et fn_lister_notations_recues, qui
# répliquent le filtre de evaluations_publiees (publie_le IS NOT NULL AND masque = false). Aucun
# littéral Swift ne vaut exactement le nom d'une table de notations (PostgREST, Realtime) ; un test
# Swift qui cherche ces noms construit son motif sans les écrire entre guillemets
# (docs/mobile-swift/LOT4_PLAN.md §3 T0, CONTRATS_RPC_SOIGNANT.md fiche « Jamais notations_missions »).
MOTIF_NOTATIONS='"(notations_missions|evaluations|evaluations_publiees)"'
# Littéral Swift seulement (--include) : une fixture de démo, un vecteur golden, un catalogue de chaînes ou
# un xcassets peut porter la valeur brute « evaluations » (nom d'écran ou de route) sans lire aucune table.
# Fail-closed : un dossier absent ou renommé (avec --include, grep ignorerait l'opérande sans erreur),
# aucun fichier Swift trouvé ou grep en échec (code 2 : illisible) fait échouer la garde au lieu de la
# rendre muette.
# Exclusion unique, la même que la garde lexicale du lot 2 (tests/node/lecture-notes-ios.node.mjs,
# EXCLUSIONS ; DECISIONS_LOT2.md) : l'assertion négative de SupabaseNotationGatewayTests prouve qu'AUCUNE
# requête ne vise la table. Seule cette ligne de ce fichier de test est tolérée (portage du lot 4 sur main).
EXCLUSION18='/Tests/JoleneSupabaseTests/SupabaseNotationGatewayTests\.swift:[0-9]+:.*!\$0\.path\.contains\("notations_missions"\)'
if [ ! -d ios-native/Packages ] || [ ! -d ios-native/Jolene ]; then
  echo "   ios-native/Packages ou ios-native/Jolene absent (renommé ?) : garde-fou 18 non vérifié"
  FAIL=1
elif [ -z "$(find ios-native/Packages ios-native/Jolene -name '*.swift' -not -path '*/.build/*' -print -quit 2>/dev/null)" ]; then
  echo "   aucun fichier Swift sous ios-native/Packages et ios-native/Jolene : garde-fou 18 non vérifié"
  FAIL=1
else
  SORTIE18=$(grep -rnE "$MOTIF_NOTATIONS" ios-native/Packages ios-native/Jolene --include='*.swift' --exclude-dir=.build)
  RC18=$?
  RESTE18=""
  if [ "$RC18" -eq 0 ]; then RESTE18=$(printf '%s\n' "$SORTIE18" | grep -vE "$EXCLUSION18"); fi
  if [ -n "$RESTE18" ]; then
    printf '%s\n' "$RESTE18"
    echo "   l'app iOS lit une table de notations hors des deux RPC filtrées"
    FAIL=1
  elif [ "$RC18" -eq 0 ]; then
    echo "   OK (exclusion unique de la garde du lot 2 : assertion négative de SupabaseNotationGatewayTests)"
  elif [ "$RC18" -ne 1 ]; then
    echo "   grep en échec (code $RC18 : dossier absent ou illisible) : garde-fou 18 non vérifié"
    FAIL=1
  else
    echo "   OK"
  fi
fi

echo "── Garde-fou 19 : aucun envoi de message natif hors de l'edge messagerie-validate (lot 4)"
# L'envoi d'un message passe par l'edge messagerie-validate (anti-fuite puis insertion atomique en
# service_role) ; fn_envoyer_message n'est accordée à aucun rôle client et fn_envoyer_message_valide
# est réservée à l'edge. fn_envoyer_message_contact (formulaire d'aide) n'est pas un envoi de messagerie.
MOTIF_ENVOI='fn_envoyer_message(_valide)?([^a-z0-9_]|$)'
# Tous les fichiers de ios-native/ (Swift, fixtures, golden). Code 2 de grep (dossier absent ou
# illisible) : rouge, jamais « OK ».
grep -rnE "$MOTIF_ENVOI" ios-native/ --exclude-dir=.build
RC19=$?
if [ "$RC19" -eq 0 ]; then
  echo "   l'app iOS appelle une fonction d'envoi de message sans passer par l'edge messagerie-validate"
  FAIL=1
elif [ "$RC19" -ne 1 ]; then
  echo "   grep en échec (code $RC19 : ios-native/ absent ou illisible) : garde-fou 19 non vérifié"
  FAIL=1
else
  echo "   OK"
fi

if [ "$FAIL" -ne 0 ]; then
  echo "✗ guards.sh : au moins un garde-fou a échoué (voir ci-dessus)."
  exit 1
fi
echo "✓ guards.sh : les 19 garde-fous passent."
