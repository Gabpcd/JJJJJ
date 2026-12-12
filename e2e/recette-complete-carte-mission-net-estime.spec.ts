import { expect, test, type Page } from '@playwright/test';
import { simulerSoignant, entrer, aller, recharger, sansDebordement, preuve, mission, etablissement, simulations } from './helpers/recette-complete-soignant';

// Recette de la carte de mission ouverte (Explorer › Liste) et de « Mes missions ».
// Réponses simulées : la lecture des missions renvoie, comme PostgREST, uniquement
// les colonnes demandées par `select` ; une colonne que la requête ne lit pas
// n'arrive donc jamais à la carte. Aucun appel au staging ni à la production.
// RECETTE_AVANT=1 : capture seulement les dumps ARIA (build de main, sans assertions).
const avant = process.env.RECETTE_AVANT === '1';

test.afterEach(async ({ page }, info) => {
  const state = simulations.get(page);
  if (state) await info.attach('appels-api-simules', { body: JSON.stringify(state, null, 2), contentType: 'application/json' });
});

const etabTaux = { ...etablissement, taux_majoration_nuit_pourcent: 25, taux_majoration_dimanche_pourcent: 50, taux_majoration_ferie_pourcent: 100, paiement_rapide: false, jour_paie_habituel: null };
const sansMajoration = { heures_nuit: 0, heures_dimanche: 0, heures_ferie: 0, montant_majoration_nuit: 0, montant_majoration_dimanche: 0, montant_majoration_ferie: 0 };
// Garde 21 h → 6 h à Paris (heure d'hiver, UTC+1) : 9 h de nuit au sens du serveur.
const debutNuit = new Date(mission.debut_le); debutNuit.setUTCHours(20, 0, 0, 0);
const finNuit = new Date(debutNuit.getTime() + 9 * 3600000);
// Montants tels que le serveur les stocke pour une mission ouverte (aucun recalcul côté client).
const salariee = { ...mission, serie_id: null, intitule: 'Garde de nuit salariée — simulation', type_contrat_recherche: 'SALARIE', type_contrat_applique: null,
  debut_le: debutNuit.toISOString(), fin_le: finNuit.toISOString(), duree_heures: 9,
  heures_nuit: 9, heures_dimanche: 0, heures_ferie: 0, montant_majoration_nuit: 67.5, montant_majoration_dimanche: 0, montant_majoration_ferie: 0,
  total_brut: 337.5, net_a_payer: 371.25, net_estime: 263.25 };
const auChoix = { ...mission, ...sansMajoration, id: '69000000-0000-4000-8000-000000000091', serie_id: null, intitule: 'Renfort au choix — simulation',
  type_contrat_recherche: 'TOUS', type_contrat_applique: null, total_brut: 240, net_a_payer: 264, net_estime: 187.2 };
const sansMontant = { ...mission, ...sansMajoration, id: '69000000-0000-4000-8000-000000000092', serie_id: null, intitule: 'Renfort sans montant — simulation',
  type_contrat_recherche: 'SALARIE', type_contrat_applique: null, total_brut: null, net_a_payer: null, net_estime: null };

const entetes = (n: number) => ({ 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range', 'content-range': n ? `0-${n - 1}/${n}` : '*/0' });

async function simulerLectureMissions(page: Page, lignes: Record<string, unknown>[], lectures: string[]) {
  await page.route('**/rest/v1/missions?*', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const params = new URL(route.request().url()).searchParams;
    lectures.push(decodeURIComponent(new URL(route.request().url()).search));
    const colonnes = (params.get('select') ?? '*').split(',').map(c => c.trim()).filter(c => c && !c.includes('('));
    const statut = params.get('statut');
    const rows = lignes.filter(l => !statut || statut === `eq.${l.statut}`)
      .map(l => colonnes.includes('*') ? l : Object.fromEntries(colonnes.filter(c => c in l).map(c => [c, l[c]])));
    await route.fulfill({ json: rows, headers: entetes(rows.length) });
  });
  await page.route('**/rest/v1/mission_creneaux?*', async route => {
    const demandes = new URL(route.request().url()).searchParams.get('mission_id') ?? '';
    const rows = lignes.filter(m => demandes.includes(String(m.id))).map(m => ({ id: `creneau-${m.id}`, mission_id: m.id, debut: m.debut_le, fin: m.fin_le, est_pause: false, type_creneau: 'PREVISIONNEL' }));
    await route.fulfill({ json: rows, headers: entetes(rows.length) });
  });
}

async function ouvrirListe(page: Page) {
  await aller(page, '/soignant/recherche-missions');
  const quiz = page.getByRole('dialog', { name: '5 questions pour un deck qui te ressemble' });
  await quiz.getByRole('button', { name: 'Plus tard', exact: true }).click();
  await expect(quiz).toHaveCount(0);
  await page.getByRole('tab', { name: 'Liste', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Liste', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(salariee.intitule, { exact: true })).toBeVisible();
}

const carte = (page: Page, intitule: string) => page.locator('.card-base').filter({ has: page.getByRole('heading', { name: intitule, exact: true }) });

async function verifierMontants(page: Page) {
  await expect(carte(page, salariee.intitule).getByText(/^Net salarié estimé\*/)).toHaveText('Net salarié estimé* : ~263,25\u00a0€');
  await expect(carte(page, salariee.intitule).getByText('Calculé après assignation', { exact: true })).toHaveCount(0);
  await expect(carte(page, auChoix.intitule).getByText(/^Rémunération brute indicative/)).toHaveText('Rémunération brute indicative : ~240,00\u00a0€');
  await expect(carte(page, sansMontant.intitule).getByText('Calculé après assignation', { exact: true })).toBeVisible();
}

test('soignant — carte de mission ouverte : montant stocké et majorations annoncées une fois, Explorer › Liste, après rechargement', async ({ page }, info) => {
  const etat = await simulerSoignant(page);
  etat.offers = true;
  etat.overrides.set('fn_etablissements_safe', [etabTaux]);
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', route => route.fulfill({ body: '' }));
  const lectures: string[] = [];
  await simulerLectureMissions(page, [salariee, auChoix, sansMontant], lectures);
  await entrer(page, 'connexion');
  await ouvrirListe(page);
  await preuve(page, avant ? 'avant-explorer-liste' : 'apres-explorer-liste', info, true);
  if (avant) return;

  // Point 1 : la requête lit les colonnes financières, la carte affiche le montant stocké.
  const lecture = lectures.find(u => u.includes('statut=eq.OUVERTE'));
  expect(lecture).toMatch(/net_estime/);
  expect(lecture).toMatch(/type_contrat_applique/);
  await verifierMontants(page);

  // Point 2 : badge visible mais hors de l'arbre d'accessibilité ; détail complet annoncé une fois.
  const badge = carte(page, salariee.intitule).getByTestId('badge-majoration-nuit');
  await expect(badge).toHaveText('Nuit +25\u00a0%');
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute('aria-hidden', 'true');
  await expect(carte(page, salariee.intitule).getByTestId('detail-majorations')).toHaveText(
    'Majorations calculées sur les horaires prévus de cette mission : Nuit : +25\u00a0%, 67,50\u00a0€');
  const arbre = await carte(page, salariee.intitule).ariaSnapshot();
  expect(arbre.match(/Nuit/g)).toHaveLength(1);
  expect(arbre).toMatch(/Nuit : \+25\s%, 67,50\s€/);
  await sansDebordement(page);

  await recharger(page);
  await expect(page.getByRole('tab', { name: 'Liste', exact: true })).toHaveAttribute('aria-selected', 'true');
  await verifierMontants(page);
  await expect(carte(page, salariee.intitule).getByTestId('badge-majoration-nuit')).toHaveAttribute('aria-hidden', 'true');
  await preuve(page, 'apres-explorer-liste-rechargement', info);
  expect(etat.unknown).toEqual([]); expect(etat.errors).toEqual([]);
});

test('soignant — « Mes missions » : trois onglets inchangés, reprise après rechargement', async ({ page }, info) => {
  const etat = await simulerSoignant(page);
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', route => route.fulfill({ body: '' }));
  await entrer(page, 'connexion');
  await aller(page, '/soignant/missions');
  const onglets = page.getByRole('tablist', { name: 'Catégories de missions' }).getByRole('tab');
  await expect(onglets).toHaveText(['Candidatures', 'À venir', 'Passées']);
  await preuve(page, avant ? 'avant-mes-missions-a-venir' : 'apres-mes-missions-a-venir', info);
  if (avant) {
    for (const [nom, fichier] of [['Candidatures', 'candidatures'], ['Passées', 'passees']] as const) {
      await page.getByRole('tab', { name: nom, exact: true }).click();
      await preuve(page, `avant-mes-missions-${fichier}`, info);
    }
    return;
  }

  await expect(page.getByRole('tab', { name: 'À venir', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: "Tu n'as pas encore de mission en cours" })).toBeVisible();

  await page.getByRole('tab', { name: 'Candidatures', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Candidatures', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'missions-tab-candidatures');
  await expect(page.getByRole('heading', { name: 'Pas encore de candidature en attente' })).toBeVisible();
  await preuve(page, 'apres-mes-missions-candidatures', info);

  await page.getByRole('tab', { name: 'Passées', exact: true }).click();
  await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'missions-tab-historique');
  await expect(page.getByRole('heading', { name: "Aucune mission dans l'historique" })).toBeVisible();
  await preuve(page, 'apres-mes-missions-passees', info);

  // Reprise après rechargement : l'onglet suit l'URL, comme avant.
  await aller(page, '/soignant/missions?tab=passees');
  await recharger(page);
  await expect(page.getByRole('tab', { name: 'Passées', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: "Aucune mission dans l'historique" })).toBeVisible();
  await aller(page, '/soignant/missions?tab=candidatures');
  await expect(page.getByRole('tab', { name: 'Candidatures', exact: true })).toHaveAttribute('aria-selected', 'true');
  // Un ancien lien vers l'onglet retiré ouvre « À venir », comme avant le retrait.
  await aller(page, '/soignant/missions?tab=disponibles');
  await expect(onglets).toHaveText(['Candidatures', 'À venir', 'Passées']);
  await expect(page.getByRole('tab', { name: 'À venir', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId(/badge-majoration-/)).toHaveCount(0);
  await sansDebordement(page);
  expect(etat.unknown).toEqual([]); expect(etat.errors).toEqual([]);
});
