import { test, expect } from '@playwright/test';
import { creerMissionSimulee, ids, preuveMission } from './helpers/recette-complete-mission';

// Interface réelle, réponses exclusivement simulées : aucun compte, aucune base, aucun paiement réel.
// Aperçu de l'annulation d'une mission attribuée qui porte deux contrats : celui, rompu, d'un ancien
// titulaire et celui, signé des deux côtés, du titulaire actuel. Le serveur (fn_annuler_mission_etab)
// retient le contrat le plus récent de la mission (ORDER BY cree_le DESC LIMIT 1) ; la route simulée
// applique cet ordre et cette limite comme PostgREST, et répond PGRST116 à une lecture « objet unique »
// sur plusieurs lignes (l'ancienne lecture `.maybeSingle()` de la modale).
const ancienTitulaire = '71000000-0000-4000-8000-0000000000a1';

for (const scenario of ['deux-contrats', 'lecture-en-erreur'] as const) {
  test(`annulation établissement — ${scenario}`, async ({ context, page }, info) => {
    const simulation = creerMissionSimulee();
    const { state } = simulation;
    state.mission.statut = 'ASSIGNEE';
    state.mission.soignant_assigne_id = ids.soignant;
    state.mission.type_contrat_applique = 'LIBERAL';
    await simulation.installer(context, 'ADMIN_ETABLISSEMENT');
    await context.addInitScript(() => {
      if (!Reflect.deleteProperty(Object.getPrototypeOf(navigator), 'serviceWorker') || 'serviceWorker' in navigator)
        throw new Error('La simulation exige un navigateur sans Service Worker.');
    });
    await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
    await page.clock.setFixedTime(new Date('2026-09-23T10:00:00Z'));

    const contrats = [
      { ...state.contrat, id: '71000000-0000-4000-8000-0000000000c1', soignant_id: ancienTitulaire,
        statut: 'RUPTURE_SOIGNANT', type_contrat: 'REMPLACEMENT_LIBERAL', cree_le: '2026-09-01T08:00:00.000Z',
        signature_soignant: true, signature_etablissement: true },
      { ...state.contrat, statut: 'SIGNE_COMPLET', type_contrat: 'REMPLACEMENT_LIBERAL', cree_le: '2026-09-10T08:00:00.000Z',
        signature_soignant: true, signature_etablissement: true },
    ];
    const lecturesAnnulation: string[] = [];
    const indemnites: Record<string, unknown>[] = [];
    await page.route('**/rest/v1/contrats_mission?**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,OPTIONS' };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      // Seule la lecture de la modale est servie ici ; les autres lectures gardent la simulation commune.
      if (url.searchParams.get('select') !== 'id,statut,type_contrat') return route.fallback();
      lecturesAnnulation.push(url.search);
      if (scenario === 'lecture-en-erreur') return route.fulfill({ status: 503, headers, json: { message: 'Failed to fetch' } });
      let lignes = contrats.filter(c => `eq.${c.mission_id}` === url.searchParams.get('mission_id'));
      if (url.searchParams.get('order') === 'cree_le.desc') lignes = [...lignes].sort((a, b) => b.cree_le.localeCompare(a.cree_le));
      const limite = Number(url.searchParams.get('limit') ?? lignes.length);
      lignes = lignes.slice(0, limite).map(({ id, statut, type_contrat }) => ({ id, statut, type_contrat }));
      if (request.headers().accept?.includes('vnd.pgrst.object') && lignes.length !== 1)
        return route.fulfill({ status: 406, headers, json: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } });
      return route.fulfill({ headers, json: lignes });
    });
    await page.route('**/rest/v1/rpc/fn_calculer_indemnite_annulation_etab', async route => {
      indemnites.push(route.request().postDataJSON());
      return route.fulfill({ json: { montant: 64, motif: 'CLAUSE_PENALE_PLUS_48H', base_calcul: '10 % de 640,00 €', type_contrat: 'REMPLACEMENT_LIBERAL' } });
    });
    await page.route(`**/rest/v1/rpc/fn_annuler_mission_etab`, route => route.fulfill({ json: { success: false, error: 'Hors simulation' } }));

    await page.goto(`/etablissement/missions/${ids.mission}`);
    await page.getByRole('button', { name: /^Annuler( la mission)?$/ }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Annuler cette mission' })).toBeVisible();

    if (scenario === 'deux-contrats') {
      await expect(dialog.getByText('Contrat signé avant pointage', { exact: true })).toBeVisible();
      await expect(dialog.getByText(/^Clause pénale à verser au soignant/)).toContainText('64,00');
      await expect(dialog.getByText(/Pas d'indemnité due/)).toHaveCount(0);
      expect(indemnites).toEqual([expect.objectContaining({ p_type_contrat: 'REMPLACEMENT_LIBERAL' })]);
      await expect(dialog.getByRole('alert')).toHaveCount(0);
    } else {
      await expect(dialog.getByRole('alert')).toHaveText('Erreur de connexion. Vérifiez votre accès internet.');
      await expect(dialog.getByText(/Pas d'indemnité due/)).toHaveCount(0);
      await expect(dialog.getByText('Mission acceptée, contrat non encore signé', { exact: true })).toHaveCount(0);
      await expect(dialog.getByText(/J'ai compris les conséquences financières/)).toHaveCount(0);
      await dialog.getByLabel(/Motif de l'annulation/).selectOption('AUTRE');
      await dialog.getByLabel(/Explication détaillée/).fill('Le besoin a disparu suite à une réorganisation.');
      await expect(dialog.getByRole('button', { name: 'Confirmer l’annulation', exact: true })).toBeDisabled();
      expect(indemnites).toEqual([]);
    }
    expect(lecturesAnnulation.length).toBeGreaterThan(0);
    for (const recherche of lecturesAnnulation) {
      const params = new URLSearchParams(recherche);
      expect(params.get('mission_id')).toBe(`eq.${ids.mission}`);
      expect(params.get('order')).toBe('cree_le.desc');
      expect(params.get('limit')).toBe('1');
    }
    await info.attach(`${scenario}-aria-modale`, { body: await dialog.ariaSnapshot(), contentType: 'text/plain' });
    await preuveMission(page, info, scenario);
    expect(state.unknown).toEqual([]);
    expect(state.external).toEqual([]);
  });
}
