// Alignement des versions mobiles sur config/mobile-release.json, par plateforme (lot 6,
// docs/mobile-swift/DECISIONS_LOT6.md) :
//   - Android (coquille Capacitor) : versionCode et versionName de android/app/build.gradle ;
//   - iOS (app Swift) : MARKETING_VERSION de ios-native/Config/Base.xcconfig. Le numéro de build
//     n'est pas comparé : il est attribué à l'envoi TestFlight ;
//   - coquille Capacitor iOS (ios/) : retirée au lot 7 (docs/mobile-swift/LOT7.md). Son retour sur
//     main n'est admis que par la procédure de retour arrière écrite dans LOT7.md, qui lève ce verrou
//     dans la même PR : des fichiers suivis par git sous ios/ sont refusés. Un résidu local non suivi
//     (ancien `npx cap sync`, Pods) n'est pas livré : il donne un avertissement, pas un échec.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { lireConfigLivraison } from './mobile/release-config.mjs';

export const DOC_LOT7 = 'docs/mobile-swift/LOT7.md';

export const CONSIGNE_RESIDU_IOS = 'résidu local : `git status --ignored ios` pour le voir, puis supprimer le dossier ios/';

/** Fichiers suivis par git sous ios/. Échoue nettement si git ne répond pas : la garde ne passe jamais en silence. */
export function listerFichiersIosSuivis(root) {
  try {
    return execFileSync('git', ['ls-files', '--', 'ios'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  } catch (erreur) {
    throw new Error(`git ls-files -- ios a échoué (${erreur.message}) : impossible de vérifier que la coquille iOS retirée au lot 7 n'est pas revenue (voir ${DOC_LOT7})`);
  }
}

/** Rend la liste des écarts ; vide quand tout est aligné. `fichiersIosSuivis` : fichiers suivis par git sous ios/. */
export function verifierAlignement({ config, androidGradle, baseXcconfig, fichiersIosSuivis = [] }) {
  const failures = [];
  const androidBuild = Number(androidGradle.match(/\bversionCode\s+(\d+)/)?.[1]);
  const androidVersion = androidGradle.match(/\bversionName\s+"([^"]+)"/)?.[1];
  if (androidBuild !== config.android.buildNumber) {
    failures.push(`Android versionCode=${Number.isNaN(androidBuild) ? 'absent' : androidBuild}, attendu ${config.android.buildNumber}`);
  }
  if (androidVersion !== config.android.marketingVersion) {
    failures.push(`Android versionName=${androidVersion ?? 'absent'}, attendu ${config.android.marketingVersion}`);
  }
  const swiftVersion = baseXcconfig.match(/^MARKETING_VERSION\s*=\s*(\S+)\s*$/m)?.[1];
  if (swiftVersion !== config.ios.marketingVersion) {
    failures.push(`iOS Swift MARKETING_VERSION=${swiftVersion ?? 'absent'}, attendu ${config.ios.marketingVersion} (ios-native/Config/Base.xcconfig)`);
  }
  if (fichiersIosSuivis.length > 0) {
    const exemples = fichiersIosSuivis.slice(0, 3).join(', ');
    failures.push(`coquille Capacitor iOS (ios/) suivie par git (${fichiersIosSuivis.length} fichier(s), dont ${exemples}) : elle a été retirée au lot 7 et n'est plus livrée ; la restaurer passe par la procédure de retour arrière, qui lève ce verrou dans la même PR (voir ${DOC_LOT7}). Ajout involontaire : \`git rm -r --cached ios\`, puis ${CONSIGNE_RESIDU_IOS}`);
  }
  return failures;
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const read = (path) => readFileSync(join(root, path), 'utf8');
  const config = lireConfigLivraison(read('config/mobile-release.json'));
  const fichiersIosSuivis = listerFichiersIosSuivis(root);
  const failures = verifierAlignement({
    config,
    androidGradle: read('android/app/build.gradle'),
    baseXcconfig: read('ios-native/Config/Base.xcconfig'),
    fichiersIosSuivis,
  });
  if (fichiersIosSuivis.length === 0 && existsSync(join(root, 'ios'))) {
    console.warn(`⚠ dossier ios/ présent mais non suivi par git (non livré, ignoré par cette garde) ; ${CONSIGNE_RESIDU_IOS}`);
  }
  if (failures.length > 0) {
    console.error('Versions mobiles désalignées :');
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
  }
  console.log(`✓ Android aligné sur ${config.android.marketingVersion} (${config.android.buildNumber}), iOS Swift sur ${config.ios.marketingVersion} (build TestFlight ≥ ${config.ios.minimumBuildNumber}), aucune coquille iOS suivie`);
}
