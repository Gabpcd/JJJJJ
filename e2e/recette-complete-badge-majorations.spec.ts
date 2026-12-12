import { expect, test, type Page } from '@playwright/test';
import { simulerSoignant, entrer, aller, recharger, sansDebordement, preuve, mission, etablissement, simulations } from './helpers/recette-complete-soignant';

// Recette du badge de majorations de la carte mission (Explorer › Liste).
// Réponses simulées : les montants et heures stockés reproduisent la formule de
// fn_calculer_remuneration_mission (heures × taux horaire × taux étab / 100).
// RECETTE_AVANT=1 : capture seulement les dumps ARIA (build de main, sans assertions sur le badge).
const avant = process.env.RECETTE_AVANT === '1';

test.afterEach(async ({ page }, info) => {
  const state = simulations.get(page);
  if (state) await info.attach('appels-api-simules', { body: JSON.stringify(state, null, 2), contentType: 'application/json' });
});

const etabTaux = { ...etablissement, taux_majoration_nuit_pourcent: 25, taux_majoration_dimanche_pourcent: 50, taux_majoration_ferie_pourcent: 100, paiement_rapide: false, jour_paie_habituel: null };
// Garde 21 h → 6 h à Paris (heure d'hiver, UTC+1) : 9 h de nuit au sens du serveur.
const debutNuit = new Date(mission.debut_le); debutNuit.setUTCHours(20, 0, 0, 0);
const finNuit = new Date(debutNuit.getTime() + 9 * 3600000);
const nuit = { ...mission, intitule: 'Garde de nuit — simulation', debut_le: debutNuit.toISOString(), fin_le: finNuit.toISOString(), duree_heures: 9, heures_nuit: 9, heures_dimanche: 0, heures_ferie: 0,
  montant_majoration_nuit: 67.5, montant_majoration_dimanche: 0, montant_majoration_ferie: 0 };
// Montant stocké calculé avec un ancien taux (150 %) : le taux actuel (100 %) ne l'explique pas.
const ferie = { ...mission, id: '69000000-0000-4000-8000-000000000081', serie_id: null, intitule: 'Renfort jour férié — simulation',
  heures_nuit: 0, heures_dimanche: 0, heures_ferie: 8, montant_majoration_nuit: 0, montant_majoration_dimanche: 0, montant_majoration_ferie: 360 };
const jour = { ...mission, id: '69000000-0000-4000-8000-000000000082', serie_id: null, intitule: 'Renfort de jour — simulation',
  heures_nuit: 0, heures_dimanche: 0, heures_ferie: 0, montant_majoration_nuit: 0, montant_majoration_dimanche: 0, montant_majoration_ferie: 0 };

const entetes = (n: number) => ({ 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range', 'content-range': n ? `0-${n - 1}/${n}` : '*/0' });

/** Comme PostgREST : seules les colonnes demandées par `select` reviennent (la carte n'a que ce que la requête lit). */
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
  await expect(page.getByText(nuit.intitule, { exact: true })).toBeVisible();
}

const carte = (page: Page, intitule: string) => page.locator('.card-base').filter({ has: page.getByRole('heading', { name: intitule, exact: true }) });

test('soignant — badge de majorations aligné sur le calcul du serveur, Explorer › Liste, après rechargement', async ({ page }, info) => {
  const etat = await simulerSoignant(page);
  etat.offers = true;
  etat.overrides.set('fn_etablissements_safe', [etabTaux]);
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', route => route.fulfill({ body: '' }));
  const lectures: string[] = [];
  await simulerLectureMissions(page, [nuit, ferie, jour], lectures);
  await entrer(page, 'connexion');
  await ouvrirListe(page);
  await preuve(page, avant ? 'avant-liste' : 'apres-liste', info, true);
  if (avant) return;

  // Nuit : taux de l'établissement retrouvant le montant stocké → pourcentage affiché.
  await expect(carte(page, nuit.intitule).getByTestId('badge-majoration-nuit')).toHaveText('Nuit +25\u00a0%');
  await expect(carte(page, nuit.intitule).getByText(/€\/h/)).toHaveAttribute('title',
    'Majorations calculées sur les horaires prévus de cette mission :\nNuit : +25\u00a0%, 67,50\u00a0€');
  // Férié : montant d'un ancien taux → nature seule, sans chiffre.
  await expect(carte(page, ferie.intitule).getByTestId('badge-majoration-ferie')).toHaveText('Jour férié');
  await expect(carte(page, ferie.intitule).getByText(/€\/h/)).toHaveAttribute('title',
    'Majorations calculées sur les horaires prévus de cette mission :\nJour férié : 360,00\u00a0€');
  // Jour ouvré : aucun badge.
  await expect(carte(page, jour.intitule).getByTestId(/badge-majoration-/)).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/CCN|art\. ?\d|convention collective/i);
  await expect(page.getByText('majorations calculées', { exact: true })).toHaveCount(0);
  // Lecteurs d'écran / tactile : le détail de l'infobulle est dans l'arbre d'accessibilité.
  await expect(carte(page, nuit.intitule).getByTestId('detail-majorations')).toHaveText(
    'Majorations calculées sur les horaires prévus de cette mission : Nuit : +25\u00a0%, 67,50\u00a0€');
  await expect(carte(page, nuit.intitule).getByTestId('detail-majorations')).toHaveCSS('position', 'absolute');
  // Une seule annonce : le badge visible (même nature et même pourcentage, sans le
  // montant) est sorti de l'arbre d'accessibilité, il reste visible à l'écran.
  await expect(carte(page, nuit.intitule).getByTestId('badge-majoration-nuit')).toHaveAttribute('aria-hidden', 'true');
  await expect(carte(page, nuit.intitule).getByTestId('badge-majoration-nuit')).toBeVisible();
  const arbreNuit = await carte(page, nuit.intitule).ariaSnapshot();
  expect(arbreNuit.match(/Nuit/g)).toHaveLength(1);
  expect(arbreNuit).toContain('Nuit : +25 %, 67,50 €');
  await sansDebordement(page);

  await recharger(page);
  await expect(page.getByRole('tab', { name: 'Liste', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(carte(page, nuit.intitule).getByTestId('badge-majoration-nuit')).toHaveText('Nuit +25\u00a0%');
  await expect(carte(page, ferie.intitule).getByTestId('badge-majoration-ferie')).toHaveText('Jour férié');
  await preuve(page, 'apres-liste-rechargement', info);

  // La lecture de la liste demande bien les heures et montants stockés.
  const lecture = lectures.find(u => u.includes('statut=eq.OUVERTE'));
  expect(lecture).toMatch(/heures_nuit[\s\S]*montant_majoration_ferie/);

  // « Mes missions » (/soignant/missions) monte aussi CarteMissionSoignant, mais seulement dans
  // l'onglet « disponibles », qu'aucun bouton ni paramètre d'URL n'ouvre : la carte n'y est pas rendue.
  await aller(page, '/soignant/missions');
  await expect(page.getByRole('tablist', { name: 'Catégories de missions' }).getByRole('tab'))
    .toHaveText(['Candidatures', 'À venir', 'Passées']);
  await expect(page.getByTestId(/badge-majoration-/)).toHaveCount(0);
  await preuve(page, 'apres-mes-missions', info);
  expect(etat.unknown).toEqual([]); expect(etat.errors).toEqual([]);
});
