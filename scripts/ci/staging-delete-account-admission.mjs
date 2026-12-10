// Admission lisible de la garde de suppression staging, lancée seule avant Playwright.
// Mêmes lectures que la garde (API de gestion, lecture seule). Imprime un code fixe et,
// après un refus, le diagnostic de la garde : champs épinglés changés (valeurs filtrées
// par publicValue), code du source et du catalogue. Jamais un message ni une réponse.
// Le rapport public de Playwright ne publie aucun message : sans cette étape, un refus
// de la garde reste anonyme.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createDeletionSafetyGate, isSafetyCode } from './staging-delete-account-safety.mjs';

export const ADMISSION_OK = 'DELETE_ACCOUNT_SAFETY_OK';

export async function admettre({ creer = createDeletionSafetyGate } = {}) {
  let verify;
  try {
    verify = creer();
    await verify();
    return { code: ADMISSION_OK };
  } catch (error) {
    const code = isSafetyCode(error) ? error.message : 'DELETE_ACCOUNT_SAFETY_UNKNOWN';
    // Refus après création de la garde : chaque contrôle est relu pour dire lequel refuse.
    if (typeof verify?.diagnose !== 'function') return { code };
    try { return { code, diagnostic: await verify.diagnose() }; } catch { return { code }; }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, diagnostic } = await admettre();
  const ligne = diagnostic ? `${code} ${JSON.stringify(diagnostic)}` : code;
  console.log(ligne);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Admission de la suppression staging : \`${ligne}\`\n`);
  }
  process.exitCode = code === ADMISSION_OK ? 0 : 1;
}
