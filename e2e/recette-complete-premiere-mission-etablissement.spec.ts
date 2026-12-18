import { test, expect } from '@playwright/test';
import { entrer, allerA, preuve, simulerEtablissement } from './helpers/recette-complete-etablissement';
import { dossierNeuf, simulerDossier, simulerSiret } from './helpers/recette-premiere-mission-etablissement';

test.setTimeout(180_000);
test.use({ actionTimeout: 15_000 });

const siret = '90000000000001';
const titre = 'Renfort IDE — première mission';

/**
 * Parcours d'un établissement neuf jusqu'à sa première mission : un dump ARIA
 * par écran et par état du dossier, et ce que chaque écran doit dire de ce qui
 * reste à faire avant de pouvoir publier. Tout est simulé (aucune écriture
 * réelle) : les états du dossier sont posés par le banc, pas obtenus.
 */
test('premier établissement : écrans du parcours, de l’inscription à la publication', async ({ page }, info) => {
  const { etat, parcours } = await simulerEtablissement(page, 'minimal');
  const dossier = await simulerDossier(page);
  await simulerSiret(page, 'VERIFIE', 'Résidence Camille');
  const main = page.locator('main');

  await page.goto('/inscription/etablissement');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await preuve(page, 'p01-inscription', info);

  await entrer(page, 'inscription');
  await preuve(page, 'p02-tableau-de-bord-preparation', info);

  // Préparation avant tout dossier : le bouton dit qu'il enregistre, pas qu'il publie.
  await allerA(page, '/etablissement/missions/creer');
  await expect(page.getByLabel('Intitulé *')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enregistrer et compléter mon établissement', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Publier la mission/ })).toHaveCount(0);
  await expect(page.getByText(/Rien n’est publié à cette étape/)).toBeVisible();
  await preuve(page, 'p03-mission-preparation', info);

  // SIRET reconnu : pas de promesse de publication immédiate.
  await allerA(page, '/inscription/completer');
  await page.getByLabel('SIRET * (14 chiffres)', { exact: true }).fill(siret);
  await page.getByLabel('Ville *', { exact: true }).click();
  await expect(page.getByText('SIRET vérifié auprès de l’INSEE (simulation).')).toBeVisible();
  await expect(page.getByText(/Avant de publier, il restera à signer le contrat de service/)).toBeVisible();
  await expect(page.getByText(/publier des missions immédiatement/)).toHaveCount(0);
  await preuve(page, 'p04-completer-siret-verifie', info);

  // Profil créé (SIRET vérifié à l'inscription), contrat non signé.
  etat.mode = 'complet';
  dossier.courant = { ...dossierNeuf, siret_verifie: true, statut_verification: 'EN_COURS' };
  await allerA(page, '/etablissement/tableau-de-bord');
  await expect(page.getByTestId('dashboard-etablissement-ready')).toBeAttached();
  await expect(main.getByTestId('activation-contrat')).toContainText('À signer');
  await expect(main.getByTestId('activation-verification')).toContainText('validation par l’équipe Jolene');
  await expect(main.getByRole('button', { name: 'Préparer ma mission', exact: true })).toBeEnabled();
  await expect(main.getByRole('button', { name: 'Publier une mission', exact: true })).toHaveCount(0);
  await preuve(page, 'p05-tableau-de-bord-non-verifie', info);

  await allerA(page, '/etablissement/activer');
  await expect(page.getByRole('heading', { name: /Activer mon établissement/ })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Préparer ma mission', exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Contacter l’équipe Jolene', exact: true }).first()).toBeVisible();
  await preuve(page, 'p06-activer-contrat', info);

  // Formulaire bloqué : la raison est écrite et la saisie peut être gardée.
  await allerA(page, '/etablissement/missions/creer');
  await expect(page.getByLabel('Intitulé *')).toBeVisible();
  await page.getByLabel('Intitulé *', { exact: true }).fill(titre);
  await expect(page.getByText(/^Pour publier, il reste : signer le contrat de service ; terminer la vérification de l’établissement/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Publier la mission/ })).toBeDisabled();
  await expect(page.getByText('La nature de TVA n’est pas gardée dans le brouillon : elle sera à choisir de nouveau.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Enregistrer le brouillon', exact: true }).click();
  await expect(page.getByText('Brouillon enregistré. Il vous attend sur cette page.', { exact: true })).toBeVisible();
  expect(parcours.donnees).toMatchObject({ brouillonMission: true, missionFormulaire: { intitule: titre } });
  await preuve(page, 'p07-mission-bloquee', info);
  await page.reload();
  await expect(page.getByLabel('Intitulé *', { exact: true })).toHaveValue(titre);

  // Contrat signé, pièces déposées en attente d'examen.
  dossier.courant = {
    ...dossierNeuf, siret_verifie: true, contrat_service_signe: true, contrat_service_signe_le: '2026-12-01T09:00:00Z', statut_verification: 'EN_COURS',
    finess: '750000001', finess_verifie: true, finess_raison_sociale: 'Résidence Camille',
    representant_nom: 'Recette', representant_prenom: 'Direction',
    representant_piece_s3_key: 'etab/representant-piece-1.pdf', justificatif_fonction_s3_key: 'etab/justificatif-fonction-1.pdf',
  };
  await allerA(page, '/etablissement/activer');
  await expect(page.getByRole('heading', { name: /Activer mon établissement/ })).toBeVisible();
  await expect(page.getByTestId('activation-siret')).toContainText('Vérifié auprès de l’INSEE');
  await expect(page.getByText(/^Pièce d’identité reçue\./)).toBeVisible();
  await expect(page.getByText(/^Justificatif reçu\./)).toBeVisible();
  await preuve(page, 'p08-activer-pieces-recues', info);

  dossier.courant = { ...dossier.courant, statut_verification: 'REJETE', motif_rejet: 'Le justificatif ne mentionne pas l’établissement.' };
  await allerA(page, '/etablissement/activer');
  await expect(page.getByRole('heading', { name: /Activer mon établissement/ })).toBeVisible();
  await expect(page.getByText('L’équipe Jolene n’a pas pu valider votre dossier.', { exact: true })).toBeVisible();
  await expect(page.getByTestId('refus-dossier')).toContainText('Motif indiqué par l’équipe Jolene : Le justificatif ne mentionne pas l’établissement.');
  await preuve(page, 'p09-activer-rejete', info);
  await allerA(page, '/etablissement/tableau-de-bord');
  await expect(page.getByTestId('dashboard-etablissement-ready')).toBeAttached();
  await expect(main.getByTestId('activation-verification')).toContainText('Dossier à corriger : le motif est indiqué sur la page d’activation');
  await expect(main.getByRole('button', { name: 'Corriger mon dossier', exact: true })).toBeEnabled();
  await preuve(page, 'p09b-tableau-de-bord-dossier-a-corriger', info);

  // Refus du FINESS en revue manuelle : statut resté EN_COURS, motif posé.
  dossier.courant = { ...dossier.courant, statut_verification: 'EN_COURS', finess_verifie: false,
    motif_rejet: 'FINESS rejete en revue manuelle : Le numéro correspond à une autre structure.' };
  await allerA(page, '/etablissement/activer');
  await expect(page.getByText(/^Le numéro FINESS n’a pas été validé par l’équipe Jolene : Le numéro correspond à une autre structure\./)).toBeVisible();
  await preuve(page, 'p09c-activer-finess-refuse', info);

  dossier.courant = {
    ...dossier.courant, statut_verification: 'VERIFIE', motif_rejet: null, peut_publier_missions: true, est_verifie: true, finess_verifie: true,
    siret_verifie: true, representant_identite_verifiee: true, justificatif_fonction_verifie: true,
    rattachement_methode: 'JUSTIFICATIF', rattachement_verifie: true,
  };
  await allerA(page, '/etablissement/activer');
  await expect(page.getByText('Établissement activé', { exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Publier une mission', exact: true })).toBeVisible();
  await preuve(page, 'p10-activer-active', info);

  await allerA(page, '/etablissement/tableau-de-bord');
  await expect(page.getByTestId('dashboard-etablissement-ready')).toBeAttached();
  await expect(main.getByRole('button', { name: 'Publier une mission', exact: true })).toBeEnabled();
  await expect(main.getByTestId('activation-contrat')).toHaveCount(0);
  await preuve(page, 'p11-tableau-de-bord-verifie', info);
  expect(etat.erreurs).toEqual([]);
});

test('membre sans ligne d’inscription : pas de bouton de brouillon, la perte de la saisie est dite', async ({ page }, info) => {
  const { etat } = await simulerEtablissement(page);
  const dossier = await simulerDossier(page);
  dossier.courant = { ...dossierNeuf, siret_verifie: true, statut_verification: 'EN_COURS' };
  await entrer(page, 'connexion');
  // Aucune ligne parcours_inscription pour ce compte (membre invité, ancien parcours).
  etat.overrides.set('parcours_inscription', null);
  await allerA(page, '/etablissement/missions/creer');
  await page.getByLabel('Intitulé *', { exact: true }).fill(titre);
  await expect(page.getByText(/^Pour publier, il reste : signer le contrat de service/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enregistrer le brouillon', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('brouillon-indisponible')).toHaveText(
    'Votre établissement n’est pas encore activé. Cette saisie ne peut pas être enregistrée depuis ce compte : elle sera perdue si vous quittez la page. Vous pourrez publier la mission une fois l’activation terminée.');
  await preuve(page, 'p12-mission-bloquee-sans-brouillon', info);
  expect(etat.operations.filter(o => o.nom === 'fn_enregistrer_parcours_inscription')).toEqual([]);
  expect(etat.erreurs).toEqual([]);
});
