import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { creerMissionSimulee, ids, now } from './helpers/recette-complete-mission';

// Mission de l'établissement, onglet « Soignants recommandés » : la proposition, première ou nouvelle après un refus
// ou une expiration, passe par fn_proposer_mission_soignant (migration 20261220090000). Simulation fermée (vraie
// interface, réponses simulées, aucune base) : le « serveur » d'ici tient l'état des candidatures comme la RPC
// (nouvelle proposition après un refus ou une expiration, choix du contrat demandé, proposition en cours refusée) et
// refuse toute écriture directe dans candidatures (42501). La preuve des droits, du contexte de transition et de la
// date de proposition reste le banc PostgreSQL 17 de la même PR.
test.setTimeout(180_000);

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' };
const SOIGNANTS = {
  refuse: '72000000-0000-4000-8000-0000000000a1',
  expire: '72000000-0000-4000-8000-0000000000a2',
  mixte: '72000000-0000-4000-8000-0000000000a3',
  enCours: '72000000-0000-4000-8000-0000000000a4',
};
const recommandation = (id: string, prenom: string, nom: string, type_exercice: string, score: number) => ({
  id, prenom, nom, type_exercice, score_fiabilite: 80, note_moyenne: 4.5, nb_evaluations: 3, distance_km: 2.4,
  missions_etablissement: 1, score_matching: score, tous_documents_valides: true, est_favori: false,
});
const RECOMMANDATIONS = [
  recommandation(SOIGNANTS.refuse, 'Alix', 'Refus', 'LIBERAL', 92),
  recommandation(SOIGNANTS.expire, 'Bastien', 'Expire', 'LIBERAL', 88),
  recommandation(SOIGNANTS.mixte, 'Chloé', 'Mixte', 'MIXTE', 85),
  recommandation(SOIGNANTS.enCours, 'Dana', 'EnCours', 'LIBERAL', 80),
];
const OPTIONS = [{ value: 'LIBERAL', label: 'Libéral (note d’honoraires)' }, { value: 'SALARIE', label: 'Salarié (contrat de mission)' }];
const DEJA = 'Cette mission a déjà été proposée à ce soignant.';

async function preuve(surface: Locator, nom: string, info: TestInfo) {
  const dir = process.env.RECETTE_DIR ? `${process.env.RECETTE_DIR}/${info.project.name}` : info.outputPath('preuves');
  await mkdir(dir, { recursive: true });
  const aria = await surface.ariaSnapshot();
  await writeFile(`${dir}/${nom}.txt`, aria);
  await info.attach(`${nom}-aria`, { body: aria, contentType: 'text/plain' });
}

/** Candidatures telles que la RPC les tient ; aucune écriture directe acceptée. */
function serveurPropositions() {
  const serveur = {
    statuts: new Map<string, string>([[SOIGNANTS.refuse, 'REFUSEE'], [SOIGNANTS.expire, 'EXPIREE'], [SOIGNANTS.enCours, 'PROPOSEE']]),
    appels: [] as Record<string, unknown>[], interdits: [] as string[], recommandations: 0,
  };
  const brancher = async (page: Page) => {
    await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
    await page.route('**/rest/v1/rpc/fn_recommander_soignants', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      expect(route.request().postDataJSON()).toEqual({ p_mission_id: ids.mission });
      serveur.recommandations += 1;
      return route.fulfill({ json: RECOMMANDATIONS, headers: cors });
    });
    await page.route(/\/rest\/v1\/candidatures(\?.*)?$/, async route => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (!['GET', 'HEAD'].includes(req.method())) {
        serveur.interdits.push(`${req.method()} candidatures`);
        return route.fulfill({ status: 403, json: { code: '42501', message: 'permission denied for table candidatures' }, headers: cors });
      }
      return route.fallback();
    });
    await page.route('**/rest/v1/rpc/fn_proposer_mission_soignant', async route => {
      const corps = route.request().postDataJSON() as { p_mission_id: string; p_soignant_id: string; p_choix_contrat?: string };
      serveur.appels.push(corps);
      expect(corps.p_mission_id).toBe(ids.mission);
      const statut = serveur.statuts.get(corps.p_soignant_id);
      if (statut && !['REFUSEE', 'EXPIREE'].includes(statut)) return route.fulfill({ json: { error: DEJA }, headers: cors });
      if (corps.p_soignant_id === SOIGNANTS.mixte && !corps.p_choix_contrat) {
        return route.fulfill({ json: { choix_requis: true, options: OPTIONS }, headers: cors });
      }
      serveur.statuts.set(corps.p_soignant_id, 'PROPOSEE');
      return route.fulfill({ json: { success: true, candidature_id: '72000000-0000-4000-8000-0000000000c1',
        reactivation: Boolean(statut), choix_persiste: corps.p_choix_contrat ?? 'LIBERAL', profession_requise: 'MEDECIN' }, headers: cors });
    });
  };
  return { serveur, brancher };
}

const ligne = (page: Page, nom: string) => page.getByRole('row').filter({ hasText: nom });
const onglet = (page: Page) => page.getByRole('tab', { name: 'Soignants recommandés', exact: true });
const succes = (page: Page) => page.getByText('Mission proposée au soignant !', { exact: true });

test('ÉTABLISSEMENT — proposition depuis les recommandations : nouvelle proposition après refus ou expiration, choix du contrat, refus dit, reprise', async ({ context, page }, info) => {
  const simulation = creerMissionSimulee(); const { state } = simulation;
  const { serveur, brancher } = serveurPropositions();
  await simulation.installer(context, 'ADMIN_ETABLISSEMENT');
  await page.clock.setFixedTime(new Date(now));
  await brancher(page);

  await page.goto(`/etablissement/missions/${ids.mission}`);
  await onglet(page).click();
  await expect(onglet(page)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Soignants recommandés par l\'IA' })).toBeVisible();
  for (const r of RECOMMANDATIONS) await expect(ligne(page, `${r.prenom} ${r.nom}`)).toBeVisible();
  const panneau = page.getByRole('tabpanel');
  await preuve(panneau, 'recommandations-avant', info);

  // Proposition refusée auparavant : nouvelle proposition acceptée par le serveur.
  await ligne(page, 'Alix Refus').getByRole('button', { name: 'Proposer', exact: true }).click();
  await expect(succes(page)).toBeVisible();
  expect(serveur.appels.at(-1)).toEqual({ p_mission_id: ids.mission, p_soignant_id: SOIGNANTS.refuse });
  expect(serveur.statuts.get(SOIGNANTS.refuse)).toBe('PROPOSEE');
  await expect(ligne(page, 'Alix Refus').getByRole('button', { name: 'Proposer', exact: true })).toBeEnabled();
  await preuve(panneau, 'recommandations-apres-refus', info);

  // Proposition expirée : même chose.
  await ligne(page, 'Bastien Expire').getByRole('button', { name: 'Proposer', exact: true }).click();
  await expect.poll(() => serveur.statuts.get(SOIGNANTS.expire)).toBe('PROPOSEE');
  expect(serveur.appels.at(-1)).toEqual({ p_mission_id: ids.mission, p_soignant_id: SOIGNANTS.expire });

  // Proposition en cours : le refus du serveur est dit, rien n'est annoncé en succès.
  await expect(succes(page)).toHaveCount(0, { timeout: 15_000 });
  await ligne(page, 'Dana EnCours').getByRole('button', { name: 'Proposer', exact: true }).click();
  await expect(page.getByText(DEJA, { exact: true })).toBeVisible();
  await expect(succes(page)).toHaveCount(0);
  expect(serveur.statuts.get(SOIGNANTS.enCours)).toBe('PROPOSEE');
  await preuve(panneau, 'recommandations-refus-dit', info);

  // Profil mixte : le serveur demande le contrat ; annuler n'envoie rien, confirmer renvoie le choix.
  await ligne(page, 'Chloé Mixte').getByRole('button', { name: 'Proposer', exact: true }).click();
  const dialogue = page.getByRole('dialog');
  await expect(dialogue.getByRole('heading', { name: 'Choisissez votre mode de contrat' })).toBeVisible();
  for (const o of OPTIONS) await expect(dialogue.getByRole('button', { name: o.label })).toBeVisible();
  await expect(dialogue.getByRole('button', { name: 'Confirmer', exact: true })).toBeDisabled();
  await preuve(dialogue, 'recommandations-choix-contrat', info);
  const appelsAvantAnnulation = serveur.appels.length;
  await dialogue.getByRole('button', { name: 'Annuler', exact: true }).click();
  await expect(dialogue).toHaveCount(0);
  expect(serveur.appels).toHaveLength(appelsAvantAnnulation);
  expect(serveur.statuts.has(SOIGNANTS.mixte)).toBe(false);
  await ligne(page, 'Chloé Mixte').getByRole('button', { name: 'Proposer', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Salarié (contrat de mission)' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmer', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => serveur.statuts.get(SOIGNANTS.mixte)).toBe('PROPOSEE');
  expect(serveur.appels.at(-1)).toEqual({ p_mission_id: ids.mission, p_soignant_id: SOIGNANTS.mixte, p_choix_contrat: 'SALARIE' });
  await preuve(panneau, 'recommandations-apres-choix', info);

  // Reprise après rechargement : l'état est celui du serveur, une nouvelle proposition au même soignant est refusée.
  await page.reload();
  await onglet(page).click();
  await expect(ligne(page, 'Alix Refus')).toBeVisible();
  await ligne(page, 'Alix Refus').getByRole('button', { name: 'Proposer', exact: true }).click();
  await expect(page.getByText(DEJA, { exact: true }).first()).toBeVisible();
  expect(serveur.appels.at(-1)).toEqual({ p_mission_id: ids.mission, p_soignant_id: SOIGNANTS.refuse });
  expect(serveur.recommandations).toBe(2);
  await preuve(page.getByRole('tabpanel'), 'recommandations-reprise', info);

  // Aucune écriture directe : toutes les propositions sont passées par la RPC.
  expect(serveur.interdits).toEqual([]);
  expect(serveur.appels.map(a => a.p_soignant_id)).toEqual([SOIGNANTS.refuse, SOIGNANTS.expire, SOIGNANTS.enCours,
    SOIGNANTS.mixte, SOIGNANTS.mixte, SOIGNANTS.mixte, SOIGNANTS.refuse]);
  expect(state.unknown).toEqual([]); expect(state.external).toEqual([]); expect(state.errors).toEqual([]);
});
