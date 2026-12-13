import { expect } from '@playwright/test';
import { test } from './helpers/simulation-websocket-isolee';
import { RELOAD_WATCHDOG_MS } from '../src/lib/chunkRecovery';

// Vrai bundle de production et vrai helper Vite ; seul le transport d'un chunk
// est défaillant. Aucune API, session authentifiée ou transmission fournisseur.
for (const cible of ['page', 'dependance'] as const) {
for (const panne of ['temporaire', 'persistante', 'module'] as const) {
  test(`préchargement ${cible} — ${panne}, erreur d’origine et reprise visible`, async ({ page }, info) => {
    const documents: string[] = [];
    const erreursSecondaires: string[] = [];
    let appelsChunk = 0;
    let retabli = false;
    page.on('request', request => {
      if (request.resourceType() === 'document' && request.isNavigationRequest()
        && request.frame() === page.mainFrame()) documents.push(new URL(request.url()).pathname);
    });
    const navigationsEchouees: string[] = [];
    page.on('requestfailed', request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        navigationsEchouees.push(`${new URL(request.url()).pathname} : ${request.failure()?.errorText}`);
      }
    });
    page.on('console', message => {
      if (message.type() === 'error' && /_result\.default|reading ['"]default|default.*undefined|undefined.*default/i.test(message.text())) {
        erreursSecondaires.push('module-undefined');
      }
    });
    await page.addInitScript(() => {
      localStorage.setItem('cookie-consent', 'refused');
      window.addEventListener('vite:preloadError', event => {
        queueMicrotask(() => {
          const precedente = JSON.parse(sessionStorage.getItem('recette-preload') || '[]');
          precedente.push({ cancelled: event.defaultPrevented });
          sessionStorage.setItem('recette-preload', JSON.stringify(precedente));
        });
      });
    });
    await page.route(cible === 'page' ? '**/assets/PageContact-*.js' : '**/assets/send-*.js', async route => {
      appelsChunk++;
      if (panne === 'module') {
        // Les octets restent identiques avant/après : simuler une exception
        // applicative, sans remplacer le contenu d'une URL immutable.
        const response = await route.fetch();
        return route.fulfill({ response, body: `if (sessionStorage.getItem('recette-module-retablie') !== '1') throw new Error("Erreur applicative de recette");\n${await response.text()}` });
      }
      if (retabli || (panne === 'temporaire' && appelsChunk > 1)) return route.continue();
      return route.fulfill({ status: 404, contentType: 'text/javascript', body: '' });
    });
    await page.goto('/contact?debug=1', { waitUntil: 'commit' });
    if (panne !== 'temporaire') {
      if (panne === 'persistante') {
        // Le second import appartient au document rechargé : ne pas inspecter
        // l'ErrorBoundary transitoire juste avant la navigation automatique.
        await expect.poll(() => appelsChunk).toBe(2);
      }
      await expect(page.getByRole('heading', { name: 'Une erreur est survenue' })).toBeVisible();
      await page.getByText('Détails techniques', { exact: true }).click();
      const details = page.locator('details');
      await expect(details).toContainText(panne === 'module'
        ? 'Erreur applicative de recette'
        : /Importing a module script failed|Failed to fetch dynamically imported module|modulepreload/i);
      await expect(details).not.toContainText(/_result\.default|undefined.*default|default.*undefined/i);
      expect(documents).toHaveLength(panne === 'module' ? 1 : 2);
      await page.screenshot({ path: info.outputPath('panne-visible.png'), animations: 'disabled' });
      await info.attach('panne-visible-aria', { body: await page.locator('body').ariaSnapshot(), contentType: 'text/plain' });
      retabli = true;
      if (panne === 'module') await page.evaluate(() => sessionStorage.setItem('recette-module-retablie', '1'));
      await page.getByRole('button', { name: 'Rafraîchir la page' }).click();
    }
    await expect(page.getByRole('heading', { name: 'Une question ? Écrivez-nous.' })).toBeVisible();
    try {
      await expect(page.getByLabel('Votre nom *', { exact: true })).toBeVisible();
    } catch (erreur) {
      // Un rechargement qui échoue dans le navigateur laisse l'ancien document :
      // le dire dans l'échec, avec les navigations et requêtes de modules.
      throw new Error(`${(erreur as Error).message}\n\nDocuments demandés : ${JSON.stringify(documents)}`
        + `\nNavigations échouées : ${JSON.stringify(navigationsEchouees)}\nAppels du chunk : ${appelsChunk}`);
    }
    expect(navigationsEchouees).toEqual([]);
    expect(documents).toHaveLength(panne === 'persistante' ? 3 : 2);
    expect(appelsChunk).toBe(panne === 'persistante' ? 3 : 2);
    const evenements = await page.evaluate(() => JSON.parse(sessionStorage.getItem('recette-preload') || '[]'));
    expect(evenements.length).toBeGreaterThan(0);
    expect(evenements.every((e: { cancelled: boolean }) => e.cancelled === false)).toBe(true);
    expect(erreursSecondaires).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('page-retablie.png'), animations: 'disabled' });
    await info.attach('page-retablie-aria', { body: await page.locator('body').ariaSnapshot(), contentType: 'text/plain' });
    await info.attach('reprise-chunk', { body: JSON.stringify({ simulationTransport: true, cible, panne,
      documents: documents.length, appelsChunk, evenements, erreursSecondaires, fournisseur: false }), contentType: 'application/json' });
  });
}
}

// Échec CI du 13/12 (iPad paysage) : le rechargement automatique est parti puis
// a échoué dans WebKit sans remplacer le document, et la route est restée sur
// « Chargement en cours » sans erreur ni bouton. Cet état est reproduit ici (le
// chemin exact de la CI ne l'est pas) : lazyRetry porte seul la reprise, le
// gestionnaire Vite de l'application ne voyant pas l'événement, et le
// rechargement répond 204, ce qui garde l'ancien document. Attendu : l'écran
// d'erreur et « Rafraîchir la page » après RELOAD_WATCHDOG_MS, puis la page.
test('préchargement page — rechargement sans effet, erreur visible puis reprise', async ({ page }, info) => {
  const documents: string[] = [];
  let appelsChunk = 0;
  let retabli = false;
  await page.addInitScript(() => {
    localStorage.setItem('cookie-consent', 'refused');
    window.addEventListener('vite:preloadError', event => event.stopImmediatePropagation());
  });
  await page.route('**/contact?debug=1', route => {
    documents.push('contact');
    if (documents.length === 2) return route.fulfill({ status: 204, body: '' });
    return route.continue();
  });
  await page.route('**/assets/PageContact-*.js', route => {
    appelsChunk++;
    if (retabli) return route.continue();
    return route.fulfill({ status: 404, contentType: 'text/javascript', body: '' });
  });
  await page.goto('/contact?debug=1', { waitUntil: 'commit' });
  await expect.poll(() => documents.length).toBe(2);
  await expect(page.getByRole('status', { name: 'Chargement en cours' })).toBeVisible();
  // Délai produit + marge d'assertion habituelle : l'écran d'erreur doit
  // remplacer l'attente sans action, alors qu'avant il n'arrivait jamais.
  await expect(page.getByRole('heading', { name: 'Une erreur est survenue' }))
    .toBeVisible({ timeout: RELOAD_WATCHDOG_MS + 12_000 });
  await page.getByText('Détails techniques', { exact: true }).click();
  await expect(page.locator('details')).toContainText(/Importing a module script failed|Failed to fetch dynamically imported module/i);
  expect(appelsChunk).toBe(1);
  expect(documents).toHaveLength(2);
  await page.screenshot({ path: info.outputPath('rechargement-sans-effet.png'), animations: 'disabled' });
  await info.attach('rechargement-sans-effet-aria', { body: await page.locator('body').ariaSnapshot(), contentType: 'text/plain' });
  retabli = true;
  await page.getByRole('button', { name: 'Rafraîchir la page' }).click();
  await expect(page.getByLabel('Votre nom *', { exact: true })).toBeVisible();
  expect(documents).toHaveLength(3);
  expect(appelsChunk).toBe(2);
});
