import { test, expect, type Page, type Route } from '@playwright/test';
import { simulerEtablissement, entrer, preuve, allerA, stabiliserLectures } from './helpers/recette-complete-etablissement';

// Pool d'urgence : une alerte n'est annoncée envoyée qu'après une livraison
// confirmée par send-push. Réponses simulées, aucun appel hors simulation.
test.setTimeout(180_000);

const soignant = (n: number, prenom: string, nom: string) => ({
  id: `79000000-0000-4000-8000-00000000090${n}`, soignant_id: `79000000-0000-4000-8000-00000000090${n}`,
  prenom, nom, profession: 'IDE', score_fiabilite: 90, pool_urgence_rayon_km: 20, distance_km: 3,
  missions_urgence_terminees: 2, en_mission_maintenant: false, derniere_mission_chez_nous: null,
  bio: null, avatar_url: null, est_favori: false,
});
const CAMILLE = soignant(1, 'Camille', 'Martin');
const ALEX = soignant(2, 'Alex', 'Durand');

const ERREUR = "Erreur lors de l'envoi de l'alerte";
const LIVRE = { success: true, sent: 1, sentWeb: 0, sentFcm: 1, sentApns: 0, total: 1 };
const NON_LIVRE = { success: true, skipped: true, reason: 'no_active_token', sent: 0, total: 0, email_fallback: false };
const ISSUE_INCONNUE = { success: false, pending: true, reason: 'en_cours' };

async function preparer(page: Page, reponses: Record<string, Record<string, unknown>>) {
  const { etat } = await simulerEtablissement(page);
  etat.donnees = true; // une urgence à pourvoir, condition des boutons d'alerte
  etat.overrides.set('fn_pool_urgence_etablissement', [CAMILLE, ALEX]);
  const envois: Record<string, unknown>[] = [];
  await page.route('**/functions/v1/send-push', async (route: Route) => {
    const req = route.request();
    const entetes = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, body: '', headers: entetes });
    expect(req.method()).toBe('POST');
    const corps = req.postDataJSON() as Record<string, unknown>;
    envois.push(corps);
    const reponse = reponses[String(corps.destinataire_id)];
    expect(reponse, `réponse simulée pour ${String(corps.destinataire_id)}`).toBeDefined();
    const status = reponse.pending ? 202 : 200;
    return route.fulfill({ status, json: reponse, headers: entetes });
  });
  await entrer(page, 'connexion');
  await allerA(page, '/etablissement/pool-urgence');
  await expect(page.locator('main').getByText('Camille Martin', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await stabiliserLectures(page);
  return { etat, envois };
}

const boutonAlerte = (page: Page, nom: string) =>
  page.getByRole('button', { name: new RegExp(`^Alerter ${nom}`) }).filter({ visible: true }).first();

async function finir(page: Page, etat: Awaited<ReturnType<typeof simulerEtablissement>>['etat']) {
  await stabiliserLectures(page);
  expect(etat.inconnues).toEqual([]);
  expect(etat.erreurs).toEqual([]);
  expect(etat.ecritures).toEqual([]);
}

test('alerte à un soignant livrée : message de réussite existant', async ({ page }, info) => {
  const { etat, envois } = await preparer(page, { [CAMILLE.soignant_id]: LIVRE });
  await boutonAlerte(page, 'Camille Martin').click();
  await expect(page.getByText('🚨 Alerte envoyée à Camille Martin', { exact: true })).toBeVisible();
  await expect(page.getByText(ERREUR, { exact: true })).toHaveCount(0);
  expect(envois).toEqual([{ destinataire_id: CAMILLE.soignant_id, titre: '🚨 Mission urgente disponible',
    corps: 'Un établissement a besoin de vous en urgence.', lien: '/soignant/missions' }]);
  await preuve(page, 'pool-urgence-alerte-livree', info);
  await finir(page, etat);
});

for (const [cas, reponse] of [['aucun appareil inscrit (2xx skipped)', NON_LIVRE], ['issue inconnue (2xx pending)', ISSUE_INCONNUE]] as const) {
  test(`alerte à un soignant non livrée, ${cas} : message d'erreur existant, aucune réussite annoncée`, async ({ page }, info) => {
    const { etat, envois } = await preparer(page, { [CAMILLE.soignant_id]: reponse });
    await boutonAlerte(page, 'Camille Martin').click();
    await expect(page.getByText(ERREUR, { exact: true })).toBeVisible();
    await expect(page.getByText(/Alerte envoyée/)).toHaveCount(0);
    expect(envois).toHaveLength(1);
    await preuve(page, `pool-urgence-alerte-non-livree-${reponse === NON_LIVRE ? 'skipped' : 'pending'}`, info);
    await finir(page, etat);
  });
}

test('alerte à tout le pool, une partie livrée : le décompte ne compte que les livraisons', async ({ page }, info) => {
  const { etat, envois } = await preparer(page, { [CAMILLE.soignant_id]: LIVRE, [ALEX.soignant_id]: NON_LIVRE });
  await page.getByRole('button', { name: 'Alerter tout le pool 🚨', exact: true }).click();
  await page.getByRole('button', { name: "Envoyer l'alerte 🚨", exact: true }).click();
  await expect(page.getByText('🚨 Alerte envoyée à 1/2 soignants', { exact: true })).toBeVisible();
  await expect(page.getByText(ERREUR, { exact: true })).toHaveCount(0);
  expect(envois.map(e => e.destinataire_id).sort()).toEqual([CAMILLE.soignant_id, ALEX.soignant_id].sort());
  await preuve(page, 'pool-urgence-tous-partiel', info);
  await finir(page, etat);
});

test('alerte à tout le pool, aucune livrée : message d\'erreur existant, aucun décompte', async ({ page }, info) => {
  const { etat, envois } = await preparer(page, { [CAMILLE.soignant_id]: NON_LIVRE, [ALEX.soignant_id]: ISSUE_INCONNUE });
  await page.getByRole('button', { name: 'Alerter tout le pool 🚨', exact: true }).click();
  await page.getByRole('button', { name: "Envoyer l'alerte 🚨", exact: true }).click();
  await expect(page.getByText(ERREUR, { exact: true })).toBeVisible();
  await expect(page.getByText(/Alerte envoyée/)).toHaveCount(0);
  expect(envois).toHaveLength(2);
  await preuve(page, 'pool-urgence-tous-aucune', info);
  await finir(page, etat);
});
