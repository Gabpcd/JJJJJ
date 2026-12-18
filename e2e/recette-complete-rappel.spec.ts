import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { simulerPublic } from './helpers/recette-complete-public';
import { DUREE_MAX_EMPREINTES_RAPPEL_HEURES } from '../src/lib/seo-contenu/rappel';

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
/** Champ par son rôle et son nom accessible (l'astérisque est masqué aux lecteurs d'écran). */
const champ = (page: Page, nom: string) => formulaire(page).getByRole('textbox', { name: nom, exact: true });

/** Le haut du champ est visible et sous l'en-tête collant de la page, s'il y en a un. */
async function horsEnTete(page: Page, nom: string) {
  const boite = await champ(page, nom).boundingBox();
  expect(boite, nom).not.toBeNull();
  const basEnTete = await page.evaluate(() => {
    const entetes = [...document.querySelectorAll('header')].filter((h) => ['sticky', 'fixed'].includes(getComputedStyle(h).position));
    return Math.max(0, ...entetes.map((h) => h.getBoundingClientRect().bottom));
  });
  expect(boite!.y, `${nom} sous l'en-tête collant`).toBeGreaterThanOrEqual(basEnTete);
  expect(boite!.y + boite!.height, `${nom} dans l'écran`).toBeLessThanOrEqual(page.viewportSize()!.height);
}

async function remplir(page: Page, { telephone = '06 12 34 56 78', email = '' } = {}) {
  await champ(page, 'Nom de l’établissement (obligatoire)').fill('EHPAD de recette');
  await champ(page, 'Votre nom (obligatoire)').fill('Recette Jolene');
  if (telephone) await champ(page, 'Téléphone').fill(telephone);
  if (email) await champ(page, 'E-mail').fill(email);
  await champ(page, 'Ville (obligatoire)').fill('Lyon');
  await champ(page, 'Votre besoin (facultatif)').fill('Simulation : aucun message ne doit partir.');
}

const PAGES = ['/recruter-soignants', '/recruter-soignants/ehpad', '/recruter-soignants/infirmier', '/recruter-soignants/aide-soignant', '/tarifs'];

test('le formulaire est présent, accessible depuis le bouton du haut, sur chaque page établissement', async ({ page }, info) => {
  const state = await simulerPublic(page);
  for (const route of PAGES) await test.step(route, async () => {
    await page.goto(route);
    await expect(formulaire(page).getByRole('heading', { name: 'Être rappelé(e)', level: 2 })).toBeVisible();
    await expect(formulaire(page).getByRole('link', { name: 'Politique de confidentialité' })).toHaveAttribute('href', '/confidentialite');
    // Champs à 16 px au moins sur mobile (pas de zoom Safari iOS au focus).
    const taille = await champ(page, 'Ville (obligatoire)').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(taille).toBeGreaterThanOrEqual(16);
    await preuve(page, info, `formulaire${route.replaceAll('/', '-')}`);
  });
  // Lien interne à la page (en-tête).
  await page.goto('/recruter-soignants/infirmier');
  await page.getByRole('link', { name: 'Être rappelé(e)' }).first().click();
  await expect(page).toHaveURL(/#etre-rappele$/);
  await expect(formulaire(page).getByRole('heading', { name: 'Être rappelé(e)', level: 2 })).toBeInViewport();
  // Lien depuis une autre page (accueil) : la page d'arrivée s'ouvre sur la section.
  await page.goto('/');
  await page.getByTestId('accueil-cta-rappel').click();
  await expect(page).toHaveURL(/\/recruter-soignants#etre-rappele$/);
  await page.waitForLoadState('load');
  await expect(formulaire(page).getByRole('heading', { name: 'Être rappelé(e)', level: 2 })).toBeInViewport();
  // Adresse ouverte directement.
  await page.goto('/tarifs#etre-rappele');
  await expect(formulaire(page).getByRole('heading', { name: 'Être rappelé(e)', level: 2 })).toBeInViewport();
  await preuve(page, info, 'rappel-ancre-autre-page');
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
  await expect(champ(page, 'Nom de l’établissement (obligatoire)')).toBeFocused();
  await expect(champ(page, 'Nom de l’établissement (obligatoire)')).toHaveAttribute('aria-invalid', 'true');
  await horsEnTete(page, 'Nom de l’établissement (obligatoire)');
  // « Un téléphone ou un e-mail » : message relié aux deux champs.
  for (const nom of ['Téléphone', 'E-mail']) {
    await expect(champ(page, nom)).toHaveAccessibleDescription(/Indiquez un numéro de téléphone ou une adresse e-mail\./);
  }
  await preuve(page, info, 'rappel-champs-manquants');
  await remplir(page, { telephone: '123' });
  await f.getByRole('button', { name: 'Être rappelé(e)' }).click();
  await expect(f.getByText('Ce numéro de téléphone n’est pas valide.')).toBeVisible();
  await expect(champ(page, 'Téléphone')).toBeFocused();
  await horsEnTete(page, 'Téléphone');
  expect(state.calls.filter((c) => c.name === 'contact-form')).toHaveLength(0);
  expect(state.unknown).toEqual([]); expect(state.errors).toEqual([]);
});

test('échec réseau puis panne du service : saisie conservée, adresse de repli, le réessai aboutit une seule fois', async ({ page }, info) => {
  const state = await simulerPublic(page);
  await page.goto('/recruter-soignants/infirmier');
  const f = formulaire(page);
  await remplir(page, { telephone: '', email: 'recette@example.invalid' });

  // 1. Connexion coupée : la requête n'aboutit pas.
  const coupure = (route: import('@playwright/test').Route) => route.abort('internetdisconnected');
  await page.route('**/functions/v1/contact-form', coupure);
  await f.getByRole('button', { name: 'Être rappelé(e)' }).click();
  const alerte = f.getByRole('alert');
  await expect(alerte).toContainText('la connexion semble interrompue');
  await expect(alerte.getByRole('link', { name: 'support@jolene.app' })).toHaveAttribute('href', /^mailto:support@jolene\.app\?subject=/);
  await expect(champ(page, 'Ville (obligatoire)')).toHaveValue('Lyon');
  await preuve(page, info, 'rappel-echec-reseau');
  await page.unroute('**/functions/v1/contact-form', coupure);

  // 2. Service en panne (503) : message générique, toujours sans perte.
  state.failures.add('contact-form');
  await f.getByRole('button', { name: 'Réessayer' }).click();
  await expect(alerte).toContainText('L’envoi n’a pas abouti. Votre saisie est conservée : réessayez.');
  await expect(champ(page, 'Votre besoin (facultatif)')).toHaveValue('Simulation : aucun message ne doit partir.');

  // 3. Réessai : la demande part une fois, avec la page d'origine et le type.
  state.failures.clear();
  await f.getByRole('button', { name: 'Réessayer' }).click();
  await expect(f.getByRole('heading', { name: 'Demande envoyée' })).toBeFocused();
  await expect(f).toContainText('vous recontacte à l’adresse recette@example.invalid au sujet de vos besoins de remplacement.');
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
  await expect(formulaire(page)).toContainText('vous recontacte au 06 12 34 56 78 au sujet de vos besoins de remplacement.');
  expect(state.calls.filter((c) => c.name === 'contact-form')).toHaveLength(0);
  await preuve(page, info, 'rappel-piege');
  expect(state.unknown).toEqual([]); expect(state.errors).toEqual([]);
});

test('politique de confidentialité : le lien du formulaire mène au § 2.7, clause validée lisible', async ({ page }, info) => {
  await simulerPublic(page);
  await page.goto('/recruter-soignants');
  const lien = formulaire(page).getByRole('link', { name: 'Politique de confidentialité' });
  await expect(lien).toHaveAttribute('href', '/confidentialite');
  await lien.click();
  await expect(page).toHaveURL(/\/confidentialite$/);
  await expect(page.getByText(/Dernière mise à jour\s*:\s*18 décembre 2026/)).toBeVisible();
  const titre = page.getByRole('heading', { name: '2.7 — Demandes de rappel des établissements', level: 3 });
  await titre.scrollIntoViewIfNeeded();
  await expect(titre).toBeInViewport();
  const liste = page.locator('#demandes-rappel ~ ul').first();
  await expect(liste).toContainText('Durée : 3 ans après le dernier contact.');
  await expect(liste).toContainText('Resend traite ces données aux États-Unis ; ce transfert est encadré par les clauses contractuelles types de la Commission européenne.');
  await expect(liste).toContainText(`nous conservons pendant ${DUREE_MAX_EMPREINTES_RAPPEL_HEURES} heures au plus une empreinte technique de votre contact`);
  await info.attach('confidentialite-2-7.aria.yml', { body: `${await titre.ariaSnapshot()}\n${await page.locator('#demandes-rappel + p').ariaSnapshot()}\n${await liste.ariaSnapshot()}`, contentType: 'text/yaml' });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), { message: 'confidentialité sans débordement horizontal' }).toBeLessThanOrEqual(2);
  // Reprise après rechargement : la page se recharge sur le même texte.
  await page.reload();
  await expect(page.getByRole('heading', { name: '2.7 — Demandes de rappel des établissements', level: 3 })).toBeAttached();
});
