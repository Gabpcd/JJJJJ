import { test, expect, type Page } from '@playwright/test';
import { creerMissionSimulee, ids, now, preuveMission, type RoleRecette } from './helpers/recette-complete-mission';

// Contrat rompu (RUPTURE_SOIGNANT, RUPTURE_ETAB) affiché comme un contrat clos, côté soignant et côté établissement.
// RÉPONSES SIMULÉES : ces statuts ne sont enregistrables qu'après la migration 20261212121000 (lot serveur non mergé) ;
// aucune base, aucun SMS, aucune signature réels. Le refus « Ce contrat ne peut plus être signé. » est celui du
// déclencheur dec_contrat_rupture_terminale (erreur PostgREST 23514), reproduit ici, pas exécuté.
const REFUS_SERVEUR = 'Ce contrat ne peut plus être signé.';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

async function verifierContratClos(page: Page) {
  await expect(page.getByRole('heading', { name: 'Contrat SIM-2026-0001', exact: true })).toBeVisible();
  await expect(page.getByText(/^Statut :/)).toHaveText('Statut : ❌ Annulé');
  await expect(page.getByText(/En attente de signatures/)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Votre signature', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Recevoir le code SMS pour signer', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Signer/ })).toHaveCount(0);
  await expect(page.getByRole('timer')).toHaveCount(0);
  await expect(page.getByText(/Signature à finaliser sous|Signature urgente|Délai de signature expiré/)).toHaveCount(0);
  await expect(page.getByText("⏳ L'autre partie a déjà signé", { exact: true })).toHaveCount(0);
}

for (const role of ['SOIGNANT', 'ADMIN_ETABLISSEMENT'] as RoleRecette[]) {
  for (const statut of ['RUPTURE_SOIGNANT', 'RUPTURE_ETAB'] as const) {
    test(`CONTRAT ROMPU — ${role} ${statut} : détail et liste clos, après rechargement`, async ({ context, page }, info) => {
      const { state, installer } = creerMissionSimulee();
      state.contratCree = true;
      // Une partie a signé avant la rupture : le bandeau « L'autre partie a déjà signé » ne doit plus inviter à signer.
      Object.assign(state.contrat, { statut, signature_etablissement: true, signature_etablissement_le: now });
      if (role === 'ADMIN_ETABLISSEMENT') Object.assign(state.contrat, { signature_etablissement: false,
        signature_etablissement_le: null, signature_soignant: true, signature_soignant_le: now });
      const original = structuredClone(state.contrat);
      const generations: string[] = [];
      await installer(context, role);
      await page.clock.setFixedTime(new Date(now));
      await context.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
      await context.route('**/functions/v1/generate-contrat-mission-pdf', route => {
        generations.push(route.request().method());
        return route.fulfill({ status: 409, json: { error: 'Aucun rendu attendu pour un contrat clos' }, headers: cors });
      });
      try {
        await page.goto(`/contrat/${ids.contrat}`);
        await verifierContratClos(page);
        await preuveMission(page, info, `${role}-${statut}-detail`);
        await page.reload();
        await verifierContratClos(page);
        await preuveMission(page, info, `${role}-${statut}-detail-recharge`);

        const soignant = role === 'SOIGNANT';
        await page.goto(soignant ? '/soignant/mes-documents?tab=contrats' : '/etablissement/contrats');
        const zone = soignant ? page.getByRole('tabpanel', { name: 'Contrats', exact: true }) : page.getByRole('main');
        await expect(zone.getByRole('heading', { name: soignant ? 'Mes contrats' : 'Contrats', exact: true })).toBeVisible();
        const numero = zone.getByText('SIM-2026-0001', { exact: true });
        await expect(numero).toBeVisible();
        await expect(zone.getByText('❌ Annulé', { exact: true })).toBeVisible();
        await expect(zone.getByText('⏳ En attente', { exact: true })).toHaveCount(0);
        await expect(zone.getByRole('button', { name: /Signer/ })).toHaveCount(0);
        await expect(zone.getByRole('button', { name: /^Voir/ })).toBeVisible();
        await info.attach(`${role}-${statut}-liste-tous-aria`, { body: await zone.ariaSnapshot(), contentType: 'text/plain' });

        await zone.getByRole('button', { name: 'En attente', exact: true }).click();
        await expect(zone.getByText('Aucun contrat en attente', { exact: true })).toBeVisible();
        await expect(zone.getByText('SIM-2026-0001', { exact: true })).toHaveCount(0);
        await zone.getByRole('button', { name: 'Annulés', exact: true }).click();
        await expect(zone.getByText('SIM-2026-0001', { exact: true })).toBeVisible();
        await page.reload();
        await expect(page).toHaveURL(url => url.searchParams.get('statut') === 'ANNULE');
        await expect(zone.getByText('SIM-2026-0001', { exact: true })).toBeVisible();
        await expect(zone.getByText('❌ Annulé', { exact: true })).toBeVisible();
        await info.attach(`${role}-${statut}-liste-annules-recharge-aria`, { body: await zone.ariaSnapshot(), contentType: 'text/plain' });

        expect(generations).toEqual([]);
        expect(state.contrat).toEqual(original);
        expect(state.calls.filter(call => /fn_(envoyer_otp|signer_contrat)/.test(call.name))).toEqual([]);
        expect(state.sms).toEqual([]); expect(state.signatures).toEqual([]);
        expect(state.unknown).toEqual([]); expect(state.external).toEqual([]); expect(state.errors).toEqual([]);
      } finally {
        await info.attach(`journal-contrat-rompu-${role}-${statut}`, { body: JSON.stringify({ role, statut, generations,
          calls: state.calls.map(call => call.name), unknown: state.unknown, external: state.external, errors: state.errors }),
        contentType: 'application/json' });
      }
    });
  }

  test(`CONTRAT ROMPU — ${role} : rompu pendant la lecture, refus serveur affiché tel quel puis contrat clos`, async ({ context, page }, info) => {
    const { state, installer } = creerMissionSimulee();
    state.contratCree = true;
    const generations: string[] = [];
    const refus: unknown[] = [];
    await installer(context, role);
    await page.clock.setFixedTime(new Date(now));
    await context.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
    await context.route('**/functions/v1/generate-contrat-mission-pdf', route => {
      generations.push(route.request().method());
      return route.fulfill({ status: 409, json: { error: 'Original synthétique à conserver' }, headers: cors });
    });
    // Déclaré après le harnais : prioritaire. Le contrat a été rompu entre l'affichage et la validation du code.
    await context.route('**/rest/v1/rpc/fn_signer_contrat_otp', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ json: {}, headers: cors });
      refus.push(route.request().postDataJSON());
      state.contrat.statut = role === 'SOIGNANT' ? 'RUPTURE_SOIGNANT' : 'RUPTURE_ETAB';
      return route.fulfill({ status: 400, headers: cors,
        json: { code: '23514', message: REFUS_SERVEUR, details: null, hint: null } });
    });
    try {
      await page.goto(`/contrat/${ids.contrat}`);
      await expect(page.getByText(/^Statut :/)).toHaveText('Statut : ⏳ En attente de signatures');
      await expect(page.getByRole('heading', { name: 'Votre signature', exact: true })).toBeVisible();
      await page.getByRole('checkbox', { name: /J'ai lu l'intégralité du contrat/ }).check();
      await page.getByRole('button', { name: 'Recevoir le code SMS pour signer', exact: true }).click();
      await page.getByRole('textbox', { name: 'Code SMS à 6 chiffres' }).fill('123456');
      await page.getByRole('button', { name: 'Signer', exact: true }).click();
      await expect(page.getByRole('alert')).toHaveText(REFUS_SERVEUR);
      expect(refus).toEqual([expect.objectContaining({ p_contrat_id: ids.contrat, p_otp_code: '123456' })]);
      await preuveMission(page, info, `${role}-refus-contrat-rompu`);

      await page.reload();
      await verifierContratClos(page);
      await preuveMission(page, info, `${role}-refus-contrat-rompu-recharge`);
      expect(generations).toEqual([]);
      expect(state.signatures).toEqual([]);
      expect(state.contrat.signature_soignant).toBe(false); expect(state.contrat.signature_etablissement).toBe(false);
      expect(state.unknown).toEqual([]); expect(state.external).toEqual([]); expect(state.errors).toEqual([]);
    } finally {
      await info.attach(`journal-refus-contrat-rompu-${role}`, { body: JSON.stringify({ role, refus, generations,
        sms: state.sms.length, statut: state.contrat.statut, unknown: state.unknown, errors: state.errors }),
      contentType: 'application/json' });
    }
  });
}
