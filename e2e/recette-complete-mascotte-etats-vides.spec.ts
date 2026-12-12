import { test, expect } from '@playwright/test';
import { writeFile, mkdir } from 'node:fs/promises';
import { simulerSoignant, entrer, aller, recharger, preuve, attendreAPI, simulations } from './helpers/recette-complete-soignant';

// Recette : dans un état vide, la mascotte est décorative. Avant correctif, la zone
// `role="status"` d'un état vide « warning » annonçait « Logo Jolene, traitement en
// cours » alors que rien ne charge. Les trois onglets vides de « Mes missions »
// soignant couvrent les états thinking (Candidatures, À venir) et empty (Passées).
// La CI la lance dans les cinq formats de la suite simulée ; la recette locale a porté
// sur iPhone 390 × 844 (WebKit) et ordinateur 1440 × 900 (Chromium).

test.use({ actionTimeout: 15_000 });

test.afterEach(async ({ page }, info) => {
  const state = simulations.get(page);
  if (state) await info.attach('appels-api-simules', { body: JSON.stringify(state, null, 2), contentType: 'application/json' });
});

const onglets = [
  { nom: 'Candidatures', param: 'candidatures', titre: 'Pas encore de candidature en attente', etat: 'thinking' },
  { nom: 'À venir', param: 'a-venir', titre: "Tu n'as pas encore de mission en cours", etat: 'thinking' },
  { nom: 'Passées', param: 'passees', titre: "Aucune mission dans l'historique", etat: 'empty' },
] as const;

test('SOIGNANT — Mes missions : la mascotte des états vides n’est pas annoncée', async ({ page }, info) => {
  const state = await simulerSoignant(page, 'minimal');
  await entrer(page, 'connexion');
  await aller(page, '/soignant/missions');
  await expect(page.getByRole('heading', { name: 'Mes missions', level: 1 })).toBeVisible();

  const dir = process.env.RECETTE_DIR ? `${process.env.RECETTE_DIR}/${info.project.name}` : info.outputPath('preuves');
  await mkdir(dir, { recursive: true });

  const verifierEtatVide = async (onglet: (typeof onglets)[number], suffixe: string) => {
    // Le changement d'onglet relance une lecture : attendre sa fin, puis cibler la
    // zone de statut qui porte le titre de l'état vide (pas celle du chargement).
    await attendreAPI(page);
    const panneau = page.getByRole('tabpanel');
    await expect(panneau.getByText(/Chargement/)).toHaveCount(0);
    const zone = panneau.getByRole('status').filter({ has: page.getByRole('heading', { name: onglet.titre, exact: true }) });
    await expect(zone).toHaveCount(1);
    await expect(zone.getByRole('heading', { name: onglet.titre, exact: true })).toBeVisible();
    // Dump ARIA de la zone de statut (preuve avant/après), écrit AVANT les assertions
    // pour que la version sans correctif laisse aussi sa trace.
    // Un rendu intermédiaire (re-lecture après changement d'onglet ou rechargement)
    // peut donner un instantané vide : relire jusqu'à obtenir l'état vide stable.
    let aria = '';
    await expect
      .poll(async () => (aria = await zone.ariaSnapshot({ timeout: 2_000 }).catch(() => '')), {
        message: 'Instantané ARIA stable de l’état vide',
      })
      .toContain(onglet.titre);
    await writeFile(`${dir}/mascotte-etat-vide-${onglet.param}${suffixe}.txt`, aria);
    await info.attach(`mascotte-etat-vide-${onglet.param}${suffixe}-aria`, { body: aria, contentType: 'text/plain' });

    // 1. Aucune image nommée dans la zone de statut ; rien n'annonce un traitement.
    await expect(zone.getByRole('img')).toHaveCount(0);
    expect(aria).not.toMatch(/Logo Jolene|traitement en cours/i);
    // 2. Titre (et description) sont la seule annonce : le nom accessible de la zone
    //    ne contient que du texte visible.
    expect(aria).toContain(onglet.titre);
    // 3. La mascotte reste rendue (visuel inchangé), cachée aux technologies d'assistance.
    const mascotte = zone.locator(`[data-mascotte-etat="${onglet.etat}"]`);
    await expect(mascotte).toHaveCount(1);
    await expect(mascotte).toBeVisible();
    await expect(mascotte).toHaveAttribute('aria-hidden', 'true');
    await expect(mascotte).not.toHaveAttribute('role', /.+/);
    await expect(mascotte).not.toHaveAttribute('aria-label', /.+/);
    // 4. Nulle part dans la page « traitement en cours » n'est exposé.
    await expect(page.locator('[aria-label*="traitement en cours" i]')).toHaveCount(0);
  };

  for (const onglet of onglets) {
    await test.step(`onglet ${onglet.nom}`, async () => {
      const tab = page.getByRole('tab', { name: onglet.nom, exact: true });
      await attendreAPI(page);
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await verifierEtatVide(onglet, '');
      await preuve(page, `mascotte-mes-missions-${onglet.param}`, info);
    });
  }

  // Reprise après rechargement, onglet ouvert par l'URL (thinking).
  await test.step('reprise après rechargement', async () => {
    await aller(page, '/soignant/missions?tab=candidatures');
    await recharger(page);
    await expect(page.getByRole('tab', { name: 'Candidatures', exact: true })).toHaveAttribute('aria-selected', 'true');
    await verifierEtatVide(onglets[0], '-apres-rechargement');
  });

  // En-têtes d'accueil (mascotte happy) : le titre h1 voisin porte le sens, la
  // mascotte n'annonce plus un « succès » qui n'a pas eu lieu.
  for (const [route, titre] of [
    ['/soignant/tableau-de-bord', /Bonjour|Bonsoir/],
    ['/soignant/mon-compte', /.+/],
  ] as const) {
    await test.step(`en-tête ${route}`, async () => {
      await aller(page, route);
      const main = page.locator('main');
      await expect(main.getByRole('heading', { level: 1 }).first()).toHaveText(titre);
      const entete = main.locator('[data-mascotte-etat="happy"]').first();
      await expect(entete).toBeVisible();
      await expect(entete).toHaveAttribute('aria-hidden', 'true');
      await expect(main.getByRole('img', { name: /Logo Jolene/ })).toHaveCount(0);
      await expect(page.locator('[aria-label*="succès" i][role="img"]')).toHaveCount(0);
      await preuve(page, `mascotte-entete${route.replaceAll('/', '-')}`, info);
    });
  }

  expect(state.unknown, 'Aucun endpoint simulé implicitement').toEqual([]);
  expect(state.errors, 'Aucune exception JavaScript').toEqual([]);
});
