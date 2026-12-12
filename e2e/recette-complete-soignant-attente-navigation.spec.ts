import { test, expect } from '@playwright/test';
import { simulerSoignant, entrer, aller } from './helpers/recette-complete-soignant';

test.use({ actionTimeout: 15_000 });

// Garde du collecteur : aller() ne doit naviguer qu'une fois terminée la
// transition SPA en cours, module lazy compris, puis la lecture qu'il lance.
// Le module de l'accueil est retardé au-delà de la fenêtre de calme (500 ms)
// et du palier de sondage (850 ms) : avant le suivi des modules, le goto
// l'annulait à chaque passage (« Importing a module script failed »).
test('SOIGNANT — aller() attend le module de la page cible et sa lecture avant de naviguer', async ({ page }) => {
  const state = await simulerSoignant(page);
  state.overrides.set('delete-account', { success: true });
  state.overrides.set('fn_missions_publiques_recherche', []);
  const annulees: string[] = [];
  page.on('requestfailed', r => { const url = new URL(r.url()); if (url.hostname === '127.0.0.1') annulees.push(`${url.pathname} : ${r.failure()?.errorText}`); });
  let retardes = 0;
  await page.route(/\/assets\/PageAccueil-[^/]*\.js$/, async route => { retardes++; await new Promise(r => setTimeout(r, 1_200)); await route.fallback(); });
  await entrer(page, 'connexion');
  await aller(page, '/soignant/profil?tab=confidentialite');
  await page.getByRole('button', { name: 'Supprimer mon compte', exact: true }).click();
  await page.getByPlaceholder('Tape SUPPRIMER', { exact: true }).fill('SUPPRIMER');
  await page.getByRole('button', { name: 'Supprimer définitivement', exact: true }).click();
  await expect(page).not.toHaveURL(/\/soignant\//);
  // Navigation immédiate, pendant le chargement retardé de l'accueil.
  await aller(page, '/soignant/mes-documents');
  await expect(page).toHaveURL(/\/connexion/);
  // Sans ce contrôle, la garde passerait sans rien prouver si le module était renommé ou préchargé.
  expect(retardes, 'Le module retardé doit être demandé une seule fois, pendant la transition vers l’accueil : vérifier le nom du chunk PageAccueil-*.js dans dist/assets et qu’il n’est pas préchargé avant la suppression.').toBe(1);
  expect(state.calls.filter(c => c.name === 'fn_missions_publiques_recherche')).toHaveLength(1);
  expect(annulees).toEqual([]);
  expect(state.unknown).toEqual([]); expect(state.errors).toEqual([]);
});
