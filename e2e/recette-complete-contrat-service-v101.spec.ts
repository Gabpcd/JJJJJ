import { test, expect, type Page } from '@playwright/test';
import { simulerEtablissement, entrer, etablissement, preuve } from './helpers/recette-complete-etablissement';

// Recette du contrat de service v1.0.1 sur /etablissement/activer (réponses
// simulées, aucun compte réel). Preuve : texte des § 4.3 et 4.4 rendu, version
// affichée, charge utile de la RPC, et refus serveur de la v1.0 affiché tel quel.

const ARTICLE_43 = "4.3 La commission est calculée sur la base financière validée dans la Plateforme : honoraires HT pour une mission libérale, ou rémunération brute contractuelle pour une mission salariée, majorations et indemnités incluses lorsqu'elles entrent dans cette base. Les heures retenues pour cette base sont, pauses exclues, le plus élevé du total des heures prévues et du total des heures pointées, sauf lorsque la résolution d'un litige fixe les heures. La TVA au taux en vigueur s'y ajoute ; au taux de 20 %, la commission standard de 15 % HT représente 18 % TTC. Elle est due exclusivement par l'Établissement à Jolene et ne réduit jamais la rémunération du Soignant.";
const ARTICLE_44 = "4.4 Le taux de commission est figé au moment de l'assignation de la mission et ne peut être modifié a posteriori sauf renégociation explicite. Le montant de la commission n'est pas figé à l'assignation : il résulte de l'application de ce taux à la base définie à l'article 4.3.";
const REFUS_V10 = "Cette version du contrat n'est plus proposée. Rechargez la page ; depuis l'application Android, signez le contrat sur jolene.app.";

async function ouvrirEtSigner(page: Page) {
  await page.goto('/etablissement/activer');
  await expect(page.getByText('Contrat de service Jolene — Version v1.0.1', { exact: true })).toBeVisible();
  const contrat = page.locator('div.max-h-\\[50vh\\]');
  await expect(contrat.getByText(ARTICLE_43, { exact: true })).toBeAttached();
  await expect(contrat.getByText(ARTICLE_44, { exact: true })).toBeAttached();
  await expect(contrat).not.toContainText('heures travaillées multipliées par le taux horaire');
  await expect(contrat).toContainText('Version du contrat : v1.0.1');
  await expect(contrat).toContainText('Dernière mise à jour : 10 décembre 2026');
  await contrat.evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
  await page.getByRole('checkbox').nth(0).check();
  await page.getByRole('checkbox').nth(1).check();
  const canvas = page.locator('canvas');
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  for (let i = 0; i < 2; i++) {
    await page.mouse.move(box.x + 20, box.y + 20 + i * 25);
    await page.mouse.down();
    await page.mouse.move(box.x + 150, box.y + 50 + i * 25, { steps: 12 });
    await page.mouse.up();
  }
  const valider = page.getByRole('button', { name: 'Valider la signature', exact: true });
  await expect(valider).toBeEnabled();
  return valider;
}

async function preparer(page: Page, reponseRpc: (payload: Record<string, unknown>) => unknown) {
  const { etat } = await simulerEtablissement(page);
  const appels: Record<string, unknown>[] = [];
  await page.route('**/rest/v1/rpc/fn_upsert_token_push', r => r.fulfill({ json: null }));
  await entrer(page, 'connexion');
  etat.overrides.set('etablissements', { ...etablissement, contrat_service_signe: false });
  // Enregistrées après le harnais : prioritaires sur sa réponse « non simulé ».
  await page.route('**/storage/v1/object/jolene-documents/**', r => r.fulfill({
    json: { Key: 'jolene-documents/signature-recette.png', Id: 'signature-recette' },
    headers: { 'access-control-allow-origin': '*' },
  }));
  await page.route('**/rest/v1/rpc/fn_signer_contrat_service', async r => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    const payload = r.request().postDataJSON() as Record<string, unknown>;
    appels.push(payload);
    const json = reponseRpc(payload);
    if ((json as { success?: boolean }).success) {
      etat.overrides.set('etablissements', { ...etablissement, contrat_service_signe: true, contrat_service_signe_le: new Date().toISOString() });
      etat.overrides.set('contrats_service_signatures', [{ version: payload.p_version }]);
    }
    return r.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
  });
  return { etat, appels };
}

test('contrat v1.0.1 : texte des § 4.3 et 4.4, version affichée et RPC appelée en v1.0.1', async ({ page }, info) => {
  const { appels } = await preparer(page, p => ({ success: true, version: p.p_version, contenu_hash: 'a'.repeat(64) }));
  const valider = await ouvrirEtSigner(page);
  await preuve(page, 'contrat-v101-avant-signature', info);
  await valider.click();
  await expect.poll(() => appels.length).toBe(1);
  expect(appels[0]).toMatchObject({ p_version: 'v1.0.1', p_ip: '' });
  expect(String(appels[0].p_contenu_hash)).toMatch(/^[a-f0-9]{64}$/);
  expect(String(appels[0].p_signature_s3_key)).toMatch(/\/signatures\/contrat-service-\d+\.png$/);
  await expect(page.getByText('Contrat de service signé avec succès !')).toBeVisible();
  await expect(page.getByText(/^Version v1\.0\.1 — signé le /)).toBeVisible();
  await preuve(page, 'contrat-v101-apres-signature', info);
});

test('contrat v1.0.1 : le refus du serveur pour une version retirée est affiché tel quel', async ({ page }, info) => {
  const { appels } = await preparer(page, () => ({ success: false, code: 'CONTRAT_VERSION_PERIMEE', error: REFUS_V10 }));
  const valider = await ouvrirEtSigner(page);
  await valider.click();
  await expect.poll(() => appels.length).toBe(1);
  await expect(page.getByText(REFUS_V10, { exact: true })).toBeVisible();
  await expect(page.getByText('Contrat de service signé avec succès !')).toHaveCount(0);
  await preuve(page, 'contrat-v101-refus-version-retiree', info);
});

test('compte déjà signé : la ligne affiche la version de la signature active, pas celle du modèle', async ({ page }, info) => {
  const { etat } = await simulerEtablissement(page);
  await page.route('**/rest/v1/rpc/fn_upsert_token_push', r => r.fulfill({ json: null }));
  await entrer(page, 'connexion');
  etat.overrides.set('etablissements', { ...etablissement, contrat_service_signe: true, contrat_service_signe_le: '2026-06-24T10:00:00Z' });
  etat.overrides.set('contrats_service_signatures', [{ version: 'v1.0' }]);
  await page.goto('/etablissement/activer');
  await expect(page.getByText('Version v1.0 — signé le 24/06/2026', { exact: true })).toBeVisible();
  await expect(page.getByText(/Version v1\.0\.1/)).toHaveCount(0);
  await preuve(page, 'contrat-v101-compte-signe-v10', info);
  // Compte marqué signé sans preuve lisible : aucun numéro de version.
  etat.overrides.set('contrats_service_signatures', []);
  await page.reload();
  await expect(page.getByText('Signé le 24/06/2026', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Version v/)).toHaveCount(0);
  await preuve(page, 'contrat-v101-compte-signe-sans-preuve', info);
});
