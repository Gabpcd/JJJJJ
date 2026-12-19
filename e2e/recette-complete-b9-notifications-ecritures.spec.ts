import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { creerMissionSimulee, ids as idsMission, now } from './helpers/recette-complete-mission';
import { simulerEtablissement, entrer as entrerEtablissement, ids as idsEtab, etablissement, stabiliserLectures, suivreLectures }
  from './helpers/recette-complete-etablissement';

// B9, migration 20261210110000 : aucun compte n'insère dans public.notifications. Simulation fermée (vraie interface,
// réponses simulées, aucune base, aucun envoi) des deux parcours rebranchés : dépôt du contrat de travail (notification
// du soignant écrite par un déclencheur serveur) et relance d'une facture impayée (RPC administrateur). Le « serveur »
// d'ici refuse toute écriture directe comme la production (42501) et ne crée une notification que là où la migration
// en crée une ; la preuve des droits et du contenu reste la suite SQL et le banc PostgreSQL 17 de la même PR.
test.setTimeout(240_000);

type Ligne = Record<string, any>;
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' };

async function preuve(surface: Locator, nom: string, info: TestInfo) {
  const dir = process.env.RECETTE_DIR ? `${process.env.RECETTE_DIR}/${info.project.name}` : info.outputPath('preuves');
  await mkdir(dir, { recursive: true });
  const aria = await surface.ariaSnapshot();
  await writeFile(`${dir}/${nom}.txt`, aria);
  await info.attach(`${nom}-aria`, { body: aria, contentType: 'text/plain' });
}

/** Table notifications telle qu'un compte la voit : lecture, marquage « lue » ; toute autre écriture est refusée et notée. */
async function brancherNotifications(page: Page, lignes: Ligne[], interdits: string[]) {
  await page.route(/\/rest\/v1\/(notifications(\?.*)?|rpc\/fn_creer_notification)$/, async route => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.pathname.endsWith('/fn_creer_notification') || !['GET', 'HEAD', 'PATCH'].includes(req.method())) {
      interdits.push(`${req.method()} ${url.pathname}`);
      return route.fulfill({ status: 403, json: { code: '42501', message: 'permission denied for table notifications' }, headers: cors });
    }
    const retenues = lignes.filter(ligne => [...url.searchParams].every(([cle, valeur]) => {
      if (['select', 'order', 'limit', 'offset'].includes(cle)) return true;
      if (valeur.startsWith('eq.')) return String(ligne[cle]) === valeur.slice(3);
      if (valeur.startsWith('in.(')) return valeur.slice(4, -1).split(',').map(v => v.replaceAll('"', '')).includes(String(ligne[cle]));
      return true;
    }));
    if (req.method() === 'PATCH') {
      const corps = req.postDataJSON();
      // Le destinataire ne marque que « lue » (politique et déclencheurs de la table) : rien d'autre n'est accepté ici.
      expect(Object.keys(corps).sort()).toEqual(['lue', 'lue_le']);
      for (const ligne of retenues) Object.assign(ligne, corps);
      return route.fulfill({ status: 204, body: '', headers: cors });
    }
    return route.fulfill({ json: retenues, headers: { ...cors, 'content-range': retenues.length ? `0-${retenues.length - 1}/${retenues.length}` : '*/0' } });
  });
}

const pdf = { name: 'contrat-cdd.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% contrat fictif de recette\n%%EOF\n') };
const TITRE_DEPOT = 'Contrat de travail déposé';
const CORPS_DEPOT = 'Votre établissement a déposé votre contrat de travail pour cette mission.';

/** Dépôt simulé : stockage, RPC, vérification, email ; au premier dépôt accepté, la notification que pose le déclencheur. */
function serveurDepot() {
  const serveur = {
    contrat: null as Ligne | null, notifications: [] as Ligne[], refuserDepot: false, emailEnPanne: false,
    depots: [] as Ligne[], emails: [] as Ligne[], objets: [] as string[], verifications: [] as Ligne[], interdits: [] as string[],
  };
  const brancher = async (page: Page) => {
    // Hors du contrat du harnais de mission : feuille de polices, et deux lectures du détail côté soignant.
    await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
    await page.route('**/rest/v1/rpc/fn_score_etab_public', route => route.fulfill({ json: null, headers: cors }));
    await page.route('**/rest/v1/rpc/fn_user_id_pour_etablissement', route => route.fulfill({ json: idsMission.etablissement, headers: cors }));
    await brancherNotifications(page, serveur.notifications, serveur.interdits);
    await page.route('**/storage/v1/object/jolene-documents/**', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      const cle = decodeURIComponent(new URL(route.request().url()).pathname.split('/object/jolene-documents/')[1]);
      serveur.objets.push(cle);
      return route.fulfill({ json: { Key: `jolene-documents/${cle}`, Id: 'objet-recette' }, headers: cors });
    });
    await page.route(/\/rest\/v1\/contrats_travail_missions(\?.*)?$/, async route => {
      const req = route.request();
      if (!['GET', 'HEAD'].includes(req.method())) {
        serveur.interdits.push(`${req.method()} contrats_travail_missions`);
        return route.fulfill({ status: 403, json: { code: '42501', message: 'Écriture directe hors RPC' }, headers: cors });
      }
      const lignes = serveur.contrat ? [serveur.contrat] : [];
      return route.fulfill({ json: req.headers().accept?.includes('object') ? (lignes[0] ?? null) : lignes,
        headers: { ...cors, 'content-range': lignes.length ? '0-0/1' : '*/0' } });
    });
    await page.route('**/rest/v1/rpc/fn_uploader_contrat_travail_mission', async route => {
      const corps = route.request().postDataJSON();
      serveur.depots.push(corps);
      if (serveur.refuserDepot) return route.fulfill({ json: { error: 'Accès refusé' }, headers: cors });
      const premier = !serveur.contrat;
      serveur.contrat = { id: '71000000-0000-4000-8000-0000000000c1', pdf_s3_key: corps.p_pdf_s3_key, nom_fichier: corps.p_nom_fichier,
        taille_octets: corps.p_taille_octets, uploaded_at: now, uploaded_by: idsMission.etablissement };
      // Déclencheur AFTER INSERT (premier dépôt seulement ; un remplacement est un UPDATE) : destinataire lu sur la mission.
      if (premier) serveur.notifications.push({ id: '71000000-0000-4000-8000-0000000000d1', destinataire_id: idsMission.soignant,
        type_destinataire: 'SOIGNANT', type: 'CONTRAT_TRAVAIL_DEPOSE', titre: TITRE_DEPOT, corps: CORPS_DEPOT,
        lien: `/soignant/missions/${idsMission.mission}`, type_ressource: 'mission', id_ressource: idsMission.mission,
        lue: false, lue_le: null, cree_le: now });
      return route.fulfill({ json: { success: true }, headers: cors });
    });
    await page.route('**/functions/v1/verify-contrat-travail', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      serveur.verifications.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true }, headers: cors });
    });
    await page.route('**/functions/v1/send-email', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      serveur.emails.push(route.request().postDataJSON());
      if (serveur.emailEnPanne) return route.fulfill({ status: 503, json: { error: 'Service email de recette indisponible' }, headers: cors });
      return route.fulfill({ json: { success: true }, headers: cors });
    });
  };
  return { serveur, brancher };
}

function missionSalarieeAssignee() {
  const simulation = creerMissionSimulee();
  Object.assign(simulation.state.mission, { statut: 'ASSIGNEE', soignant_assigne_id: idsMission.soignant,
    type_contrat_applique: 'SALARIE', type_contrat_recherche: 'SALARIE' });
  return simulation;
}
const blocContrat = (page: Page, titre: string) =>
  page.getByText(titre, { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
/**
 * La page mission de l'établissement relit l'état du pointage toutes les 5 s
 * (AffichageCodeRotatifEtab, refetchInterval 5000). Un rechargement pendant
 * cette lecture la coupe, et WebKit le signale en erreur de page (« … due to
 * access control checks. »). Recharger juste après la fin d'une lecture laisse
 * l'intervalle entier au rechargement. Si la page cesse de relire, l'attente
 * échoue au lieu de passer en silence.
 */
async function rechargerApresLecturePointage(page: Page) {
  await page.waitForEvent('requestfinished', {
    predicate: req => new URL(req.url()).pathname === '/rest/v1/rpc/fn_etat_pointage_mission' && req.method() === 'POST',
    timeout: 12_000,
  });
  await page.reload();
}
const sansEcritureDirecte = (serveur: { interdits: string[] }, appels: { name: string }[]) => {
  expect(serveur.interdits).toEqual([]);
  expect(appels.filter(a => a.name === 'fn_creer_notification')).toEqual([]);
};

test('ÉTABLISSEMENT → SOIGNANT — dépôt du contrat de travail : refus dit, notification du serveur, lien vers la mission', async ({ browser, context, page }, info) => {
  const simulation = missionSalarieeAssignee(); const { state } = simulation;
  const { serveur, brancher } = serveurDepot();
  await simulation.installer(context, 'ADMIN_ETABLISSEMENT');
  await page.clock.setFixedTime(new Date(now));
  await brancher(page);
  const contexteSoignant = await browser.newContext({ ...info.project.use });
  try {
    await simulation.installer(contexteSoignant, 'SOIGNANT');
    const soignant = await contexteSoignant.newPage();
    // Règle : la page du soignant ne change de document qu'une fois ses lectures au repos. Sa page mission lance
    // la messagerie en dernier, par une chaîne (conversation, messages, puis fn_marquer_messages_lus et
    // fn_est_bloque) que le bloc attendu plus bas ne retient pas. Un goto parti au milieu laisse le maillon
    // suivant démarrer pendant la navigation : WebKit le refuse et le signale en erreur de page (« … due to
    // access control checks. »), relevée par state.errors ; l'erreur n'est ni filtrée ni tolérée. Cette page
    // vient du harnais de mission, que stabiliserLectures() ne suit pas (elle rendrait la main sans attendre) :
    // suivreLectures() la suit et rend l'attente, qui échoue avec son message si le repos ne vient pas.
    const reposSoignant = suivreLectures(soignant);
    await soignant.clock.setFixedTime(new Date(now));
    await brancher(soignant);

    // SOIGNANT, avant : la copie de l'employeur manque, aucune notification.
    await soignant.goto(`/soignant/missions/${idsMission.mission}`);
    await expect(soignant.getByText('Copie PDF employeur à déposer', { exact: true })).toBeVisible();
    await preuve(blocContrat(soignant, 'Copie PDF employeur à déposer'), 'depot-soignant-mission-avant', info);
    await reposSoignant();
    await soignant.goto('/soignant/notifications');
    await expect(soignant.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
    await expect(soignant.getByText('Tout est lu !', { exact: true })).toBeVisible();
    await preuve(soignant.locator('main'), 'depot-soignant-notifications-avant', info);

    // ÉTABLISSEMENT : le serveur refuse le dépôt. L'erreur est affichée, rien n'est annoncé, aucun email ne part.
    await page.goto(`/etablissement/missions/${idsMission.mission}`);
    const aDeposer = blocContrat(page, 'Contrat de travail à déposer');
    await expect(aDeposer).toBeVisible();
    await preuve(aDeposer, 'depot-etablissement-avant', info);
    await aDeposer.locator('input[type="file"]').setInputFiles(pdf);
    await expect(aDeposer.getByText('contrat-cdd.pdf (0 Ko)', { exact: true })).toBeVisible();
    serveur.refuserDepot = true;
    await aDeposer.getByRole('button', { name: 'Déposer', exact: true }).click();
    await expect(page.getByText('Accès refusé', { exact: true })).toBeVisible();
    await expect(aDeposer.getByRole('button', { name: 'Déposer', exact: true })).toBeEnabled();
    expect(serveur.emails).toEqual([]); expect(serveur.notifications).toEqual([]);
    expect(serveur.verifications).toEqual([{ mission_id: idsMission.mission, action: 'cleanup_orphan', pdf_s3_key: serveur.objets[0] }]);
    await preuve(aDeposer, 'depot-etablissement-refus', info);

    // Dépôt accepté : une RPC, un email ; la notification est celle du serveur, le client n'en écrit aucune.
    serveur.refuserDepot = false;
    await aDeposer.getByRole('button', { name: 'Déposer', exact: true }).click();
    await expect(page.getByText('Contrat de travail déposé. Le soignant a été notifié.', { exact: true })).toBeVisible();
    const depose = blocContrat(page, TITRE_DEPOT);
    await expect(depose).toContainText('Déposé le 24 septembre 2026');
    await expect(depose).toContainText('contrat-cdd.pdf');
    expect(serveur.depots).toHaveLength(2);
    expect(serveur.depots[1]).toEqual({ p_mission_id: idsMission.mission, p_pdf_s3_key: serveur.objets[1],
      p_nom_fichier: 'contrat-cdd.pdf', p_taille_octets: pdf.buffer.length });
    expect(serveur.objets[1]).toMatch(new RegExp(`^${idsMission.etablissement}/contrats-travail/${idsMission.mission}/\\d+-[0-9a-f-]{36}-contrat\\.pdf$`));
    expect(serveur.emails).toEqual([{ type: 'CONTRAT_TRAVAIL_DEPOSE', destinataire_id: idsMission.soignant,
      data: { mission_id: idsMission.mission, lien: `https://jolene.app/soignant/missions/${idsMission.mission}` } }]);
    expect(serveur.notifications).toHaveLength(1);
    await preuve(depose, 'depot-etablissement-depose', info);

    // Reprise après rechargement, puis remplacement : ni email ni nouvelle notification.
    await rechargerApresLecturePointage(page);
    const relu = blocContrat(page, TITRE_DEPOT);
    await expect(relu).toContainText('Déposé le 24 septembre 2026');
    await relu.getByRole('button', { name: 'Remplacer', exact: true }).click();
    await relu.locator('input[type="file"]').setInputFiles({ ...pdf, name: 'contrat-cdd-signe.pdf' });
    await expect(relu.getByRole('button', { name: 'Annuler', exact: true })).toBeVisible();
    await relu.getByRole('button', { name: 'Remplacer', exact: true }).click();
    await expect(page.getByText('Contrat de travail remplacé', { exact: true })).toBeVisible();
    await expect(blocContrat(page, TITRE_DEPOT)).toContainText('contrat-cdd-signe.pdf');
    expect(serveur.depots).toHaveLength(3);
    expect(serveur.emails).toHaveLength(1); expect(serveur.notifications).toHaveLength(1);
    await preuve(blocContrat(page, TITRE_DEPOT), 'depot-etablissement-remplace', info);

    // SOIGNANT, après : la notification du serveur, son lien ouvre la mission, le contrat y est.
    await reposSoignant();
    await soignant.goto('/soignant/notifications');
    const notification = soignant.getByRole('button', { name: new RegExp(`^${TITRE_DEPOT}`) });
    await expect(notification).toContainText(CORPS_DEPOT);
    await expect(notification).toContainText('Voir');
    await preuve(soignant.locator('main'), 'depot-soignant-notifications-apres', info);
    await notification.click();
    await expect(soignant).toHaveURL(new RegExp(`/soignant/missions/${idsMission.mission}$`));
    const monContrat = blocContrat(soignant, 'Mon contrat de travail');
    await expect(monContrat).toContainText('Déposé le 24 septembre 2026');
    await expect(soignant.getByText('Copie PDF employeur à déposer', { exact: true })).toHaveCount(0);
    expect(serveur.notifications[0]).toMatchObject({ lue: true, destinataire_id: idsMission.soignant, type: 'CONTRAT_TRAVAIL_DEPOSE' });
    await preuve(monContrat, 'depot-soignant-mission-apres', info);

    sansEcritureDirecte(serveur, state.calls);
    expect(state.unknown).toEqual([]); expect(state.external).toEqual([]); expect(state.errors).toEqual([]);
  } finally { await contexteSoignant.close(); }
});

test('ÉTABLISSEMENT — dépôt accepté, email en échec : le dépôt reste acquis et l’échec de l’email est dit', async ({ context, page }, info) => {
  const simulation = missionSalarieeAssignee(); const { state } = simulation;
  const { serveur, brancher } = serveurDepot();
  serveur.emailEnPanne = true;
  await simulation.installer(context, 'ADMIN_ETABLISSEMENT');
  await page.clock.setFixedTime(new Date(now));
  await brancher(page);
  await page.goto(`/etablissement/missions/${idsMission.mission}`);
  const aDeposer = blocContrat(page, 'Contrat de travail à déposer');
  await aDeposer.locator('input[type="file"]').setInputFiles(pdf);
  await aDeposer.getByRole('button', { name: 'Déposer', exact: true }).click();
  await expect(page.getByText('Contrat de travail déposé. Le soignant a été notifié dans l’application, mais l’email n’a pas pu être envoyé.', { exact: true })).toBeVisible();
  await expect(page.getByText('Contrat de travail déposé. Le soignant a été notifié.', { exact: true })).toHaveCount(0);
  await expect(blocContrat(page, TITRE_DEPOT)).toContainText('Déposé le 24 septembre 2026');
  expect(serveur.emails).toHaveLength(1); expect(serveur.notifications).toHaveLength(1);
  await preuve(blocContrat(page, TITRE_DEPOT), 'depot-etablissement-email-en-echec', info);
  sansEcritureDirecte(serveur, state.calls);
  expect(state.unknown).toEqual([]); expect(state.external).toEqual([]); expect(state.errors).toEqual([]);
});

test('ADMIN → ÉTABLISSEMENT — relance d’une facture impayée : journal écrit par le serveur, refus dit, lien vers la facturation', async ({ browser, page }, info) => {
  const { etat } = await simulerEtablissement(page);
  await page.clock.setFixedTime(new Date('2026-10-18T12:00:00Z'));
  etat.overrides.set('fn_get_my_role', { role: 'ADMIN_PLATEFORME' });
  etat.overrides.set('fn_admin_mes_acces', { acces_total: true, groupes: [] });
  const facture = { id: idsEtab.facture, numero_facture: 'JOL-2026-C-000042', montant_ht: 100, montant_tva: 20, montant_ttc: 120,
    montant_avoirs_imputes: 40, montant_a_payer: 80, rapprochement_paiement_requis: false, statut: 'EN_RETARD',
    date_emission: '2026-10-01', date_echeance: '2026-10-15', nombre_missions: 0, etablissement_id: idsEtab.etab,
    periode_debut: null, periode_fin: null, type_document: 'FACTURE' };
  const titre = `Relance facture ${facture.numero_facture}`;
  // Texte posé par le serveur : net dû (80,00 €, pas le TTC de 120,00 €) et retard en jours civils de Paris.
  const corps = `Rappel : facture ${facture.numero_facture}, net dû 80,00\u00a0€, en retard de 3 jour(s).`;
  const notifications: Ligne[] = []; const interdits: string[] = []; const sequence: string[] = [];
  const relances: unknown[] = []; const emails: Ligne[] = [];
  let refuser = true;
  await brancherNotifications(page, notifications, interdits);
  await page.route(/\/rest\/v1\/factures\?/, async route => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({ json: [facture], headers: { ...cors, 'content-range': '0-0/1' } });
  });
  await page.route(/\/rest\/v1\/etablissements\?/, async route => {
    if (!new URL(route.request().url()).searchParams.get('select')?.includes('est_compte_test')) return route.fallback();
    return route.fulfill({ json: [{ id: idsEtab.etab, nom: etablissement.nom, email_contact: etablissement.email_contact, telephone_contact: null,
      type: 'EHPAD', adresse_ville: 'Paris', taux_commission_negocie: null, groupe_sante_id: null, est_compte_test: false }], headers: cors });
  });
  await page.route('**/functions/v1/send-email', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    emails.push(route.request().postDataJSON()); sequence.push('email');
    return route.fulfill({ json: { success: true }, headers: cors });
  });
  await page.route('**/rest/v1/rpc/fn_admin_notifier_relance_facture', async route => {
    expect(route.request().method()).toBe('POST');
    relances.push(route.request().postDataJSON()); sequence.push('rpc');
    if (refuser) return route.fulfill({ status: 400, json: { code: '22023', message: 'Facture non relançable : type, statut, échéance ou solde' }, headers: cors });
    // RPC bornée : destinataire, texte, montant et lien viennent de la facture relue par le serveur.
    notifications.push({ id: `79000000-0000-4000-8000-0000000000e${notifications.length + 1}`, destinataire_id: idsEtab.etab,
      type_destinataire: 'ETABLISSEMENT', type: 'MESSAGE_ADMIN', titre, corps, lien: '/etablissement/facturation',
      type_ressource: 'facture', id_ressource: facture.id, lue: false, lue_le: null, cree_le: '2026-10-18T12:00:00Z' });
    return route.fulfill({ json: notifications.at(-1)!.id, headers: cors });
  });
  await page.addInitScript(({ id }) => sessionStorage.setItem('sb-127-auth-token', JSON.stringify({
    user: { id, email: 'admin-recette@example.invalid', email_confirmed_at: '2026-10-01T10:00:00Z', app_metadata: { role: 'ADMIN_PLATEFORME' }, user_metadata: {}, aud: 'authenticated', role: 'authenticated' },
    access_token: 'simulation-admin', refresh_token: 'simulation-admin-refresh', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
  })), { id: idsEtab.user });

  await page.goto('/admin/impayees');
  await expect(page.getByRole('heading', { name: 'Factures impayées', exact: true })).toBeVisible();
  const carte = page.getByRole('button', { name: new RegExp(`^${facture.numero_facture}`) });
  await expect(carte).toContainText(/80,00\s*€ net dû/);
  await expect(carte).not.toContainText(/relance/);
  await carte.click();
  const relancer = page.getByRole('button', { name: 'Envoyer une relance', exact: true });
  await expect(relancer).toBeVisible();
  await preuve(page.locator('main'), 'relance-admin-avant', info);

  // Le serveur refuse de journaliser : envoi partiel dit, aucun succès, aucune relance comptée.
  await relancer.click();
  await expect(page.getByText('Email envoyé, mais sa journalisation a échoué. Vérifiez le journal email avant toute relance.', { exact: true })).toBeVisible();
  await expect(page.getByText(`Relance envoyée à ${etablissement.nom}`, { exact: true })).toHaveCount(0);
  await expect(carte).not.toContainText(/relance/);
  expect(notifications).toEqual([]);
  await preuve(page.locator('main'), 'relance-admin-refus', info);

  // Accepté : l'email d'abord, puis la RPC avec la seule facture ; le compteur relit le journal du serveur.
  refuser = false;
  await relancer.click();
  await expect(page.getByText(`Relance envoyée à ${etablissement.nom}`, { exact: true })).toBeVisible();
  await expect(carte).toContainText('1 relance');
  expect(relances).toEqual([{ p_facture_id: facture.id }, { p_facture_id: facture.id }]);
  expect(sequence).toEqual(['email', 'rpc', 'email', 'rpc']);
  expect(emails.at(-1)).toMatchObject({ type: 'RAPPEL_FACTURE', destinataire_id: idsEtab.etab,
    data: { numero: facture.numero_facture, facture_id: facture.id, montant_ttc: '120.00', montant_a_payer: '80.00', jours_retard: 3 } });
  await preuve(page.locator('main'), 'relance-admin-envoyee', info);

  // Reprise après rechargement : la relance reste comptée.
  await stabiliserLectures(page);
  await page.reload();
  await expect(page.getByRole('button', { name: new RegExp(`^${facture.numero_facture}`) })).toContainText('1 relance');
  expect(interdits).toEqual([]);
  expect(etat.appels.filter(a => a.includes('fn_creer_notification'))).toEqual([]);
  expect(etat.erreurs).toEqual([]);

  // ÉTABLISSEMENT : la notification du serveur, son lien ouvre la facturation.
  const contexteEtablissement = await browser.newContext({ ...info.project.use });
  try {
    const etab = await contexteEtablissement.newPage();
    const { etat: etatEtab } = await simulerEtablissement(etab);
    await brancherNotifications(etab, notifications, interdits);
    await entrerEtablissement(etab, 'connexion');
    await stabiliserLectures(etab);
    await etab.goto('/etablissement/notifications');
    const notification = etab.getByRole('button', { name: new RegExp(`^${titre}`) });
    await expect(notification).toContainText(corps);
    await preuve(etab.locator('main'), 'relance-etablissement-notification', info);
    await notification.click();
    await expect(etab).toHaveURL(/\/etablissement\/facturation$/);
    await expect(etab.getByRole('heading', { name: 'Facturation', exact: true })).toBeVisible();
    expect(notifications[0]).toMatchObject({ lue: true, destinataire_id: idsEtab.etab, type: 'MESSAGE_ADMIN', id_ressource: facture.id });
    expect(interdits).toEqual([]);
    expect(etatEtab.inconnues).toEqual([]); expect(etatEtab.erreurs).toEqual([]);
  } finally { await contexteEtablissement.close(); }
});
