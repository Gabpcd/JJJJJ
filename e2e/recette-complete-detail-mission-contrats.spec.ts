import { test, expect, type Page } from '@playwright/test';
import { creerMissionSimulee, ids, now, preuveMission } from './helpers/recette-complete-mission';

// Détail de mission établissement (/etablissement/missions/:id → MissionDepuisNotification → DetailMission →
// CarteContratElectroniqueMission) quand la mission porte plusieurs contrats.
// RÉPONSES SIMULÉES : contrats_mission est servi par une route Playwright qui applique les filtres eq/in, l'ordre
// cree_le puis id décroissants et la limite reçus, comme PostgREST le ferait ; aucune base, aucune RLS exécutée.
// Les statuts RUPTURE_* n'existent en base qu'après la migration 20261212121000 (#1236, non mergée).
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
const ANCIEN_TITULAIRE = '71000000-0000-4000-8000-0000000000a1';
const CONTRAT_ANCIEN = '71000000-0000-4000-8000-0000000000c1';

type Scenario = {
  nom: string;
  statutMission: string;
  contrats: (contrat: Record<string, unknown>) => Record<string, unknown>[];
  verifier: (page: Page) => Promise<void>;
};

const carteAbsente = async (page: Page) => {
  await expect(page.getByText(/^Contrat électronique/)).toHaveCount(0);
  await expect(page.getByText('Contrat électronique en préparation', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Ouvrir et signer le contrat|Consulter le contrat/ })).toHaveCount(0);
};

const scenarios: Scenario[] = [
  {
    // Mission attribuée à un nouveau titulaire dont le contrat n'est pas encore créé ; l'ancien contrat, signé des deux
    // côtés, reste SIGNE_COMPLET (dec_proteger_signature_contrat recalcule le statut depuis les signatures).
    nom: 'ancien titulaire signé, titulaire sans contrat',
    statutMission: 'ASSIGNEE',
    contrats: contrat => [{ ...contrat, id: CONTRAT_ANCIEN, soignant_id: ANCIEN_TITULAIRE, statut: 'SIGNE_COMPLET',
      signature_soignant: true, signature_etablissement: true, cree_le: '2026-09-20T08:00:00.000Z' }],
    verifier: async page => {
      await expect(page.getByText('Contrat électronique en préparation', { exact: true })).toBeVisible();
      await expect(page.getByText('Contrat électronique signé', { exact: true })).toHaveCount(0);
      await expect(page.getByText(/est signé par les deux parties/)).toHaveCount(0);
    },
  },
  {
    nom: 'contrat rompu de l’ancien titulaire et contrat vivant du titulaire',
    statutMission: 'ASSIGNEE',
    contrats: contrat => [
      { ...contrat, id: CONTRAT_ANCIEN, soignant_id: ANCIEN_TITULAIRE, statut: 'RUPTURE_SOIGNANT',
        signature_etablissement: true, cree_le: '2026-09-20T08:00:00.000Z' },
      { ...contrat, statut: 'SIGNE_SOIGNANT', signature_soignant: true, cree_le: '2026-09-22T08:00:00.000Z' },
    ],
    verifier: async page => {
      await expect(page.getByText('Contrat électronique Jolene', { exact: true })).toBeVisible();
      await expect(page.getByText('Le soignant a signé. La signature de l’établissement est requise avant le début de la mission.', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Ouvrir et signer le contrat', exact: true })).toBeVisible();
    },
  },
  {
    nom: 'contrat rompu seul (mission annulée par l’établissement)',
    statutMission: 'ANNULEE_PAR_ETABLISSEMENT',
    contrats: contrat => [{ ...contrat, statut: 'RUPTURE_ETAB', signature_etablissement: true }],
    verifier: carteAbsente,
  },
  {
    nom: 'contrat signé par une partie puis annulé',
    statutMission: 'ANNULEE_PAR_ETABLISSEMENT',
    contrats: contrat => [{ ...contrat, statut: 'ANNULE', signature_etablissement: true }],
    verifier: carteAbsente,
  },
];

for (const scenario of scenarios) {
  test(`DÉTAIL MISSION — ${scenario.nom} : carte du contrat, après rechargement`, async ({ context, page }, info) => {
    const { state, installer } = creerMissionSimulee();
    Object.assign(state.mission, { statut: scenario.statutMission, soignant_assigne_id: ids.soignant, type_contrat_applique: 'LIBERAL' });
    state.contratCree = true;
    const contrats = scenario.contrats(state.contrat);
    const lectures: string[] = [];
    await installer(context, 'ADMIN_ETABLISSEMENT');
    await page.clock.setFixedTime(new Date(now));
    await context.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
    // Déclaré après le harnais : prioritaire pour contrats_mission seulement.
    await page.route('**/rest/v1/contrats_mission?**', async route => {
      const requete = route.request();
      if (requete.method() === 'OPTIONS') return route.fulfill({ json: {}, headers: cors });
      if (requete.method() !== 'GET') return route.fallback();
      const url = new URL(requete.url());
      lectures.push(url.search);
      let lignes = contrats.filter(ligne => [...url.searchParams.entries()].every(([cle, valeur]) => {
        if (['select', 'order', 'limit', 'offset'].includes(cle)) return true;
        if (valeur.startsWith('eq.')) return String(ligne[cle]) === valeur.slice(3);
        if (valeur.startsWith('in.(')) return valeur.slice(4, -1).split(',').map(v => v.replaceAll('"', '')).includes(String(ligne[cle]));
        throw new Error(`Filtre non simulé : ${cle}=${valeur}`);
      }));
      lignes = [...lignes].sort((a, b) => String(b.cree_le).localeCompare(String(a.cree_le)) || String(b.id).localeCompare(String(a.id)));
      const limite = url.searchParams.get('limit');
      if (limite) lignes = lignes.slice(0, Number(limite));
      const objet = (requete.headers().accept || '').includes('vnd.pgrst.object');
      return route.fulfill({ json: objet ? (lignes[0] ?? null) : lignes, headers: cors });
    });
    try {
      await page.goto(`/etablissement/missions/${ids.mission}`);
      await expect(page.getByRole('heading', { name: state.mission.intitule, exact: true })).toBeVisible();
      await expect.poll(() => lectures.some(l => l.includes('numero_contrat'))).toBe(true);
      await scenario.verifier(page);
      await preuveMission(page, info, `detail-mission-${scenario.nom}`);
      await page.reload();
      await expect(page.getByRole('heading', { name: state.mission.intitule, exact: true })).toBeVisible();
      await scenario.verifier(page);
      await preuveMission(page, info, `detail-mission-${scenario.nom}-recharge`);
      if (scenario.statutMission === 'ASSIGNEE' && contrats.length === 2) {
        await page.getByRole('button', { name: 'Ouvrir et signer le contrat', exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/contrat/${ids.contrat}$`));
      }
      expect(state.calls.filter(call => /fn_(envoyer_otp|signer_contrat)/.test(call.name))).toEqual([]);
      expect(state.unknown).toEqual([]); expect(state.external).toEqual([]); expect(state.errors).toEqual([]);
    } finally {
      await info.attach(`journal-detail-mission-${scenario.nom}`, { body: JSON.stringify({ scenario: scenario.nom, lectures,
        calls: state.calls.map(call => call.name), unknown: state.unknown, external: state.external, errors: state.errors }),
      contentType: 'application/json' });
    }
  });
}
