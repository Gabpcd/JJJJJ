// Admission lisible de la garde de suppression staging, lancée seule avant Playwright.
// Mêmes lectures que la garde (API de gestion, lecture seule) ; n'imprime qu'un code
// fixe, jamais un message, une réponse ou une valeur. Le rapport public de Playwright
// ne publie aucun message : sans cette étape, un refus de la garde reste anonyme.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createDeletionSafetyGate, isSafetyCode } from './staging-delete-account-safety.mjs';

export const ADMISSION_OK = 'DELETE_ACCOUNT_SAFETY_OK';

export async function admettre({ creer = createDeletionSafetyGate } = {}) {
  try {
    await creer()();
    return ADMISSION_OK;
  } catch (error) {
    return isSafetyCode(error) ? error.message : 'DELETE_ACCOUNT_SAFETY_UNKNOWN';
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await admettre();
  console.log(code);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Admission de la suppression staging : \`${code}\`\n`);
  }
  process.exitCode = code === ADMISSION_OK ? 0 : 1;
}
