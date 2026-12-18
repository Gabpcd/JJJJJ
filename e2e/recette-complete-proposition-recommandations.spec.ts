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
  mixte2: '72000000-0000-4000-8000-0000000000a5',
};
const MISSION_2 = '71000000-0000-4000-8000-0000000000f3';
const recommandation = (id: string, prenom: string, nom: string, type_exercice: string, score: number) => ({
  id, prenom, nom, type_exercice, score_fiabilite: 80, note_moyenne: 4.5, nb_evaluations: 3, distance_km: 2.4,
  missions_etablissement: 1, score_matching: score, tous_documents_valides: true, est_favori: false,
});
const RECOMMANDATIONS = [
  recommandation(SOIGNANTS.refuse, 'Alix', 'Refus', 'LIBERAL', 92),
  recommandation(SOIGNANTS.expire, 'Bastien', 'Expire', 'LIBERAL', 88),
  recommandation(SOIGNANTS.mixte, 'Chloé', 'Mixte', 'MIXTE', 85),
  recommandation(SOIGNANTS.enCours, 'Dana', 'EnCours', 'LIBERAL', 80),
  recommandation(SOIGNANTS.mixte2, 'Eden', 'Mixte', 'MIXTE', 78),
];
// Libellés de fn_resoudre_contrat_mission.
const OPTIONS = [{ value: 'SALARIE', label: 'Salarié (CDD / bulletin de paie)' }, { value: 'LIBERAL', label: "Libéral (note d'honoraires)" }];
const TITRE_CHOIX = 'Choisissez le contrat proposé';
const TEXTE_CHOIX = 'Cette mission accepte les deux types de contrat et ce soignant exerce dans les deux modes. Choisissez le contrat que vous lui proposez.';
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
      if ([SOIGNANTS.mixte, SOIGNANTS.mixte2].includes(corps.p_soignant_id) && !corps.p_choix_contrat) {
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
/** Toucher sur les profils tactiles (iPhone, Android), clic sur ordinateur. */
const appuyer = (l: Locator, info: TestInfo) => (info.project.use.hasTouch ? l.tap() : l.click());
const proposer = (page: Page, nom: string, info: TestInfo) => appuyer(ligne(page, nom).getByRole('button', { name: 'Proposer', exact: true }), info);

test('ÉTABLISSEMENT — proposition depuis les recommandations : nouvelle proposition après refus ou expiration, choix du contrat, refus dit, reprise', async ({ context, page }, info) => {
  const simulation = creerMissionSimulee(); const { state } = simulation;
  const { serveur, brancher } = serveurPropositions();
  await simulation.installer(context, 'ADMIN_ETABLISSEMENT');
  await page.clock.setFixedTime(new Date(now));
  await brancher(page);

  await page.goto(`/etablissement/missions/${ids.mission}`);
  await appuyer(onglet(page), info);
  await expect(onglet(page)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Soignants recommandés par l\'IA' })).toBeVisible();
  for (const r of RECOMMANDATIONS) await expect(ligne(page, `${r.prenom} ${r.nom}`)).toBeVisible();
  const panneau = page.getByRole('tabpanel');
  await preuve(panneau, 'recommandations-avant', info);

  // Proposition refusée auparavant : nouvelle proposition acceptée par le serveur.
  await proposer(page, 'Alix Refus', info);
  await expect(succes(page)).toBeVisible();
  expect(serveur.appels.at(-1)).toEqual({ p_mission_id: ids.mission, p_soignant_id: SOIGNANTS.refuse });
  expect(serveur.statuts.get(SOIGNANTS.refuse)).toBe('PROPOSEE');
  await expect(ligne(page, 'Alix Refus').getByRole('button', { name: 'Proposer', exact: true })).toBeEnabled();
  await preuve(panneau, 'recommandations-apres-refus', info);

  // Proposition expirée : même chose.
  await proposer(page, 'Bastien Expire', info);
  await expect.poll(() => serveur.statuts.get(SOIGNANTS.expire)).toBe('PROPOSEE');
  expect(serveur.appels.at(-1)).toEqual({ p_mission_id: ids.mission, p_soignant_id: SOIGNANTS.expire });

  // Proposition en cours : le refus du serveur est dit, rien n'est annoncé en succès.
  await expect(succes(page)).toHaveCount(0, { timeout: 15_000 });
  await proposer(page, 'Dana EnCours', info);
  await expect(page.getByText(DEJA, { exact: true })).toBeVisible();
  await expect(succes(page)).toHaveCount(0);
  expect(serveur.statuts.get(SOIGNANTS.enCours)).toBe('PROPOSEE');
  await preuve(panneau, 'recommandations-refus-dit', info);

  // Profil mixte : le serveur demande le contrat ; dialogue adressé à l'établissement, annuler n'envoie rien, un choix
  // annulé ne revient pas pour le soignant suivant, confirmer renvoie le choix.
  await proposer(page, 'Chloé Mixte', info);
  const dialogue = page.getByRole('dialog');
  await expect(dialogue.getByRole('heading', { name: TITRE_CHOIX })).toBeVisible();
  await expect(dialogue.getByText(TEXTE_CHOIX, { exact: true })).toBeVisible();
  await expect(dialogue.getByText('Choisissez votre mode de contrat')).toHaveCount(0);
  for (const o of OPTIONS) await expect(dialogue.getByRole('button', { name: o.label })).toBeVisible();
  await expect(dialogue.getByRole('button', { name: 'Confirmer', exact: true })).toBeDisabled();
  await preuve(dialogue, 'recommandations-choix-contrat', info);
  const appelsAvantAnnulation = serveur.appels.length;
  await appuyer(dialogue.getByRole('button', { name: OPTIONS[1].label }), info);
  await expect(dialogue.getByRole('button', { name: 'Confirmer', exact: true })).toBeEnabled();
  await appuyer(dialogue.getByRole('button', { name: 'Annuler', exact: true }), info);
  await expect(dialogue).toHaveCount(0);
  expect(serveur.appels).toHaveLength(appelsAvantAnnulation);
  expect(serveur.statuts.has(SOIGNANTS.mixte)).toBe(false);
  // Dernière ligne du tableau, touchée sur les profils tactiles : le bouton reste en place entre l'appui et le relâchement.
  await proposer(page, 'Eden Mixte', info);
  await expect(page.getByRole('dialog').getByRole('heading', { name: TITRE_CHOIX })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Confirmer', exact: true })).toBeDisabled();
  await appuyer(page.getByRole('dialog').getByRole('button', { name: 'Annuler', exact: true }), info);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(serveur.statuts.has(SOIGNANTS.mixte2)).toBe(false);
  await proposer(page, 'Chloé Mixte', info);
  await appuyer(page.getByRole('dialog').getByRole('button', { name: OPTIONS[0].label }), info);
  await appuyer(page.getByRole('dialog').getByRole('button', { name: 'Confirmer', exact: true }), info);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => serveur.statuts.get(SOIGNANTS.mixte)).toBe('PROPOSEE');
  expect(serveur.appels.at(-1)).toEqual({ p_mission_id: ids.mission, p_soignant_id: SOIGNANTS.mixte, p_choix_contrat: 'SALARIE' });
  await preuve(panneau, 'recommandations-apres-choix', info);

  // Reprise après rechargement : l'état est celui du serveur, une nouvelle proposition au même soignant est refusée.
  await page.reload();
  await appuyer(onglet(page), info);
  await expect(ligne(page, 'Alix Refus')).toBeVisible();
  await proposer(page, 'Alix Refus', info);
  await expect(page.getByText(DEJA, { exact: true }).first()).toBeVisible();
  expect(serveur.appels.at(-1)).toEqual({ p_mission_id: ids.mission, p_soignant_id: SOIGNANTS.refuse });
  expect(serveur.recommandations).toBe(2);
  await preuve(page.getByRole('tabpanel'), 'recommandations-reprise', info);

  // Aucune écriture directe : toutes les propositions sont passées par la RPC.
  expect(serveur.interdits).toEqual([]);
  expect(serveur.appels.map(a => a.p_soignant_id)).toEqual([SOIGNANTS.refuse, SOIGNANTS.expire, SOIGNANTS.enCours,
    SOIGNANTS.mixte, SOIGNANTS.mixte2, SOIGNANTS.mixte, SOIGNANTS.mixte, SOIGNANTS.refuse]);
  expect(state.unknown).toEqual([]); expect(state.external).toEqual([]); expect(state.errors).toEqual([]);
});

test('ÉTABLISSEMENT — recommandations : erreur de chargement puis « Réessayer », réponse en retard ignorée, autre mission rechargée', async ({ context, page }, info) => {
  const simulation = creerMissionSimulee(); const { state } = simulation;
  await simulation.installer(context, 'ADMIN_ETABLISSEMENT');
  await page.clock.setFixedTime(new Date(now));
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  // Seconde mission : même fiche servie par la simulation, identifiant distinct dans l'adresse.
  await page.route(/\/rest\/v1\/missions\?/, route => {
    const url = route.request().url();
    return url.includes(MISSION_2) ? route.fallback({ url: url.replaceAll(MISSION_2, ids.mission) }) : route.fallback();
  });
  const demandes: { mission: string; liberer: () => void }[] = [];
  let reponses: (string | 'erreur')[] = ['erreur', 'Alix Refus', 'Bastien Expire', 'Chloé Mixte'];
  await page.route('**/rest/v1/rpc/fn_recommander_soignants', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const mission = (route.request().postDataJSON() as { p_mission_id: string }).p_mission_id;
    const [reponse, ...reste] = reponses; reponses = reste;
    let liberer = () => {};
    const attente = new Promise<void>(r => { liberer = r; });
    demandes.push({ mission, liberer });
    // La deuxième demande (après « Réessayer ») reste en attente jusqu'à ce que le test la libère.
    if (demandes.length === 3) await attente;
    if (reponse === 'erreur') return route.fulfill({ status: 500, json: { code: 'XX000', message: 'indisponible' }, headers: cors });
    return route.fulfill({ json: RECOMMANDATIONS.filter(r => `${r.prenom} ${r.nom}` === reponse), headers: cors });
  });

  await page.goto(`/etablissement/missions/${ids.mission}`);
  await appuyer(onglet(page), info);
  const panneau = page.getByRole('tabpanel');
  const alerte = panneau.getByRole('alert');
  await expect(alerte).toContainText('Les recommandations n\'ont pas pu être chargées.');
  await expect(panneau.getByText('Aucun soignant disponible pour cette profession.')).toHaveCount(0);
  await preuve(panneau, 'recommandations-erreur', info);

  // Réessayer : nouvelle demande, liste affichée.
  await appuyer(alerte.getByRole('button', { name: 'Réessayer', exact: true }), info);
  await expect(ligne(page, 'Alix Refus')).toBeVisible();
  await expect(alerte).toHaveCount(0);

  // Onglet quitté puis rouvert pendant une demande : la réponse arrivée en retard n'est pas affichée.
  await appuyer(page.getByRole('tab', { name: 'Détails' }), info);
  await appuyer(onglet(page), info);
  await expect.poll(() => demandes.length).toBe(3);
  await appuyer(page.getByRole('tab', { name: 'Détails' }), info);
  await appuyer(onglet(page), info);
  await expect(ligne(page, 'Chloé Mixte')).toBeVisible();
  demandes[2].liberer();
  await page.waitForTimeout(500);
  await expect(ligne(page, 'Bastien Expire')).toHaveCount(0);
  await expect(ligne(page, 'Chloé Mixte')).toBeVisible();
  await preuve(panneau, 'recommandations-reponse-en-retard', info);

  // Autre mission ouverte depuis l'application : les recommandations sont redemandées pour elle.
  reponses = ['Dana EnCours'];
  await page.evaluate(id => { window.history.pushState({}, '', `/etablissement/missions/${id}`); window.dispatchEvent(new PopStateEvent('popstate')); }, MISSION_2);
  await expect(page).toHaveURL(new RegExp(MISSION_2));
  if (await onglet(page).getAttribute('aria-selected') !== 'true') await appuyer(onglet(page), info);
  await expect(ligne(page, 'Dana EnCours')).toBeVisible();
  await expect(ligne(page, 'Chloé Mixte')).toHaveCount(0);
  expect(demandes.at(-1)?.mission).toBe(MISSION_2);
  await preuve(page.getByRole('tabpanel'), 'recommandations-autre-mission', info);
  expect(demandes.slice(0, 4).map(d => d.mission)).toEqual([ids.mission, ids.mission, ids.mission, ids.mission]);
  expect(state.errors).toEqual([]); expect(state.external).toEqual([]);
});

// Proposer exige la permission candidatures (fn_proposer_mission_soignant, migration 20261220090000) : un membre
// d'équipe sans cette permission voit les recommandations, sans commande « Proposer ».
for (const role of ['LECTURE_SEULE', 'POINTAGE_ONLY']) {
  test(`ÉTABLISSEMENT — recommandations, membre ${role} : liste lisible, aucune commande « Proposer », reprise`, async ({ context, page }, info) => {
    const simulation = creerMissionSimulee(); const { state } = simulation;
    const { serveur, brancher } = serveurPropositions();
    await simulation.installer(context, 'ADMIN_ETABLISSEMENT');
    await page.clock.setFixedTime(new Date(now));
    await brancher(page);
    let lecturesPermissions = 0;
    await page.route('**/rest/v1/rpc/fn_mes_permissions_etab', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      lecturesPermissions += 1;
      return route.fulfill({ json: { success: true, role, etablissement_id: ids.etablissement,
        permissions: { lecture: true, missions: false, candidatures: false, contrats: false, pointage: role === 'POINTAGE_ONLY' } }, headers: cors });
    });

    await page.goto(`/etablissement/missions/${ids.mission}`);
    await appuyer(onglet(page), info);
    await expect(onglet(page)).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'Soignants recommandés par l\'IA' })).toBeVisible();
    for (const r of RECOMMANDATIONS) await expect(ligne(page, `${r.prenom} ${r.nom}`)).toBeVisible();
    await expect.poll(() => lecturesPermissions).toBeGreaterThan(0);
    await expect(page.getByRole('tabpanel').getByRole('button', { name: 'Proposer', exact: true })).toHaveCount(0);
    await preuve(page.getByRole('tabpanel'), `recommandations-${role.toLowerCase()}`, info);

    // Reprise après rechargement : même état, toujours aucune commande.
    await page.reload();
    await appuyer(onglet(page), info);
    await expect(ligne(page, 'Alix Refus')).toBeVisible();
    await expect(page.getByRole('tabpanel').getByRole('button', { name: 'Proposer', exact: true })).toHaveCount(0);

    expect(serveur.appels).toEqual([]);
    expect(serveur.interdits).toEqual([]);
    expect(state.unknown).toEqual([]); expect(state.external).toEqual([]); expect(state.errors).toEqual([]);
  });
}

// Compte membre de plusieurs établissements : la commande « Proposer » suit la permission de l'établissement de la
// mission affichée (celui que le serveur contrôle), pas celle de l'établissement courant du compte. Les droits sont
// servis ici par établissement demandé ; une demande sans identifiant reçoit ceux de l'établissement courant.
for (const cas of [
  { nom: 'permission sur l’établissement courant seulement', cle: 'courant-seul', courant: true, mission: false },
  { nom: 'permission sur l’établissement de la mission seulement', cle: 'mission-seule', courant: false, mission: true },
]) {
  test(`ÉTABLISSEMENT — recommandations, plusieurs établissements, ${cas.nom} : la commande suit l’établissement de la mission, reprise`, async ({ context, page }, info) => {
    const simulation = creerMissionSimulee(); const { state } = simulation;
    const { serveur, brancher } = serveurPropositions();
    await simulation.installer(context, 'ADMIN_ETABLISSEMENT');
    await page.clock.setFixedTime(new Date(now));
    await brancher(page);
    const demandes: Array<string | null> = [];
    await page.route('**/rest/v1/rpc/fn_mes_permissions_etab', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const demande = (route.request().postDataJSON() as { p_etablissement_id?: string | null }).p_etablissement_id ?? null;
      demandes.push(demande);
      const candidatures = demande === ids.etablissement ? cas.mission : cas.courant;
      return route.fulfill({ json: { success: true, role: candidatures ? 'RH' : 'LECTURE_SEULE', etablissement_id: demande,
        permissions: { lecture: true, missions: false, candidatures, contrats: false, pointage: false } }, headers: cors });
    });
    const commandes = () => page.getByRole('tabpanel').getByRole('button', { name: 'Proposer', exact: true });
    const verifier = async () => {
      await appuyer(onglet(page), info);
      await expect(onglet(page)).toHaveAttribute('aria-selected', 'true');
      for (const r of RECOMMANDATIONS) await expect(ligne(page, `${r.prenom} ${r.nom}`)).toBeVisible();
      await expect.poll(() => demandes.includes(ids.etablissement), { message: 'permission lue pour l’établissement de la mission' }).toBe(true);
      await expect(commandes()).toHaveCount(cas.mission ? RECOMMANDATIONS.length : 0);
    };

    await page.goto(`/etablissement/missions/${ids.mission}`);
    await verifier();
    await preuve(page.getByRole('tabpanel'), `recommandations-plusieurs-etablissements-${cas.cle}`, info);

    // Reprise après rechargement : même état.
    demandes.length = 0;
    await page.reload();
    await verifier();

    expect(serveur.appels).toEqual([]);
    expect(serveur.interdits).toEqual([]);
    expect(state.unknown).toEqual([]); expect(state.external).toEqual([]); expect(state.errors).toEqual([]);
  });
}
