import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { simulerPublic } from './helpers/recette-complete-public';

/**
 * Formulaire « Être rappelé(e) » des pages établissement (simulation : réponses de l'API
 * simulées, aucun message envoyé). Succès, champs manquants, échec réseau puis réessai, panne
 * du service, champ piège, sur chaque page qui porte le formulaire.
 */
async function preuve(page: Page, info: TestInfo, name: string) {
  await info.attach(`${name}.aria.yml`, { body: await page.locator('#etre-rappele').ariaSnapshot(), contentType: 'text/yaml' });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), { message: `${name} sans débordement horizontal` }).toBeLessThanOrEqual(2);
}

const formulaire = (page: Page) => page.locator('#etre-rappele');

async function remplir(page: Page, { telephone = '06 12 34 56 78', email = '' } = {}) {
  const f = formulaire(page);
  await f.getByLabel('Nom de l’établissement (obligatoire)').fill('EHPAD de recette');
  await f.getByLabel('Votre nom (obligatoire)').fill('Recette Jolene');
  if (telephone) await f.getByLabel('Téléphone', { exact: true }).fill(telephone);
  if (email) await f.getByLabel('E-mail', { exact: true }).fill(email);
  await f.getByLabel('Ville (obligatoire)').fill('Lyon');
  await f.getByLabel('Votre besoin (facultatif)').fill('Simulation : aucun message ne doit partir.');
}

const PAGES = ['/recruter-soignants', '/recruter-soignants/ehpad', '/recruter-soignants/infirmier', '/recruter-soignants/aide-soignant', '/tarifs'];

test('le formulaire est présent, accessible depuis le bouton du haut, sur chaque page établissement', async ({ page }, info) => {
  const state = await simulerPublic(page);
  for (const route of PAGES) await test.step(route, async () => {
    await page.goto(route);
    await expect(formulaire(page).getByRole('heading', { name: 'Être rappelé(e)', level: 2 })).toBeVisible();
    await expect(formulaire(page).getByRole('link', { name: 'Politique de confidentialité' })).toHaveAttribute('href', '/confidentialite');
    // Champs à 16 px au moins sur mobile (pas de zoom Safari iOS au focus).
    const taille = await formulaire(page).getByLabel('Ville (obligatoire)').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(taille).toBeGreaterThanOrEqual(16);
    await preuve(page, info, `formulaire${route.replaceAll('/', '-')}`);
  });
  await page.goto('/recruter-soignants/infirmier');
  await page.getByRole('link', { name: 'Être rappelé(e)' }).first().click();
  await expect(page).toHaveURL(/#etre-rappele$/);
  await expect(formulaire(page)).toBeInViewport();
  expect(state.calls.filter((c) => c.name === 'contact-form')).toHaveLength(0);
  expect(state.unknown).toEqual([]); expect(state.errors).toEqual([]);
});

test('champs manquants : messages par champ, focus sur le premier, aucun envoi', async ({ page }, info) => {
  const state = await simulerPublic(page);
  await page.goto('/recruter-soignants/ehpad');
  const f = formulaire(page);
  await f.getByRole('button', { name: 'Être rappelé(e)' }).click();
  await expect(f.getByText('Indiquez le nom de l’établissement.')).toBeVisible();
  await expect(f.getByText('Indiquez votre nom.')).toBeVisible();
  await expect(f.getByText('Indiquez un numéro de téléphone ou une adresse e-mail.')).toBeVisible();
  await expect(f.getByText('Indiquez la ville.')).toBeVisible();
  await expect(f.getByLabel('Nom de l’établissement (obligatoire)')).toBeFocused();
  await expect(f.getByLabel('Nom de l’établissement (obligatoire)')).toHaveAttribute('aria-invalid', 'true');
  await preuve(page, info, 'rappel-champs-manquants');
  await remplir(page, { telephone: '123' });
  await f.getByRole('button', { name: 'Être rappelé(e)' }).click();
  await expect(f.getByText('Ce numéro de téléphone n’est pas valide.')).toBeVisible();
  await expect(f.getByLabel('Téléphone', { exact: true })).toBeFocused();
  expect(state.calls.filter((c) => c.name === 'contact-form')).toHaveLength(0);
  expect(state.unknown).toEqual([]); expect(state.errors).toEqual([]);
});

test('échec réseau puis panne du service : saisie conservée, adresse de repli, le réessai aboutit une seule fois', async ({ page }, info) => {
  const state = await simulerPublic(page);
  await page.goto('/recruter-soignants/infirmier');
  const f = formulaire(page);
  await remplir(page, { email: 'recette@example.invalid' });

  // 1. Connexion coupée : la requête n'aboutit pas.
  const coupure = (route: import('@playwright/test').Route) => route.abort('internetdisconnected');
  await page.route('**/functions/v1/contact-form', coupure);
  await f.getByRole('button', { name: 'Être rappelé(e)' }).click();
  const alerte = f.getByRole('alert');
  await expect(alerte).toContainText('la connexion semble interrompue');
  await expect(alerte.getByRole('link', { name: 'support@jolene.app' })).toHaveAttribute('href', /^mailto:support@jolene\.app\?subject=/);
  await expect(f.getByLabel('Ville (obligatoire)')).toHaveValue('Lyon');
  await preuve(page, info, 'rappel-echec-reseau');
  await page.unroute('**/functions/v1/contact-form', coupure);

  // 2. Service en panne (503) : message générique, toujours sans perte.
  state.failures.add('contact-form');
  await f.getByRole('button', { name: 'Réessayer' }).click();
  await expect(alerte).toContainText('L’envoi n’a pas abouti. Votre saisie est conservée : réessayez.');
  await expect(f.getByLabel('Votre besoin (facultatif)')).toHaveValue('Simulation : aucun message ne doit partir.');

  // 3. Réessai : la demande part une fois, avec la page d'origine et le type.
  state.failures.clear();
  await f.getByRole('button', { name: 'Réessayer' }).click();
  await expect(f.getByRole('heading', { name: 'Demande envoyée' })).toBeFocused();
  await expect(f).toContainText('vous recontacte au recette@example.invalid');
  const envois = state.calls.filter((c) => c.name === 'contact-form');
  expect(envois).toHaveLength(2); // la coupure réseau n'atteint pas l'API simulée
  expect(envois.at(-1)!.body).toMatchObject({
    type: 'rappel_etablissement', etablissement: 'EHPAD de recette', nom: 'Recette Jolene', email: 'recette@example.invalid',
    telephone: '', ville: 'Lyon', page: '/recruter-soignants/infirmier', hp: '',
  });
  expect(envois.at(-1)!.body).toHaveProperty('attribution');
  await preuve(page, info, 'rappel-envoye');
  expect(state.unknown).toEqual([]); expect(state.errors).toEqual([]);
});

test('champ piège rempli (robot) : réponse neutre, aucun appel', async ({ page }, info) => {
  const state = await simulerPublic(page);
  await page.goto('/tarifs');
  await remplir(page);
  await page.locator('#rappel-site-web').fill('https://spam.example', { force: true });
  await formulaire(page).getByRole('button', { name: 'Être rappelé(e)' }).click();
  await expect(formulaire(page).getByRole('heading', { name: 'Demande envoyée' })).toBeVisible();
  expect(state.calls.filter((c) => c.name === 'contact-form')).toHaveLength(0);
  await preuve(page, info, 'rappel-piege');
  expect(state.unknown).toEqual([]); expect(state.errors).toEqual([]);
});
