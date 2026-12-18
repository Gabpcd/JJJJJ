import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { entrer, etablissement, ids, preuve, simulerEtablissement, stabiliserLectures } from './helpers/recette-complete-etablissement';

// Simulation fermée (migration 20261221090000) : les notifications sont celles que les déclencheurs écrivent
// (mêmes titres, textes, types et liens, nom de l'établissement compris) ; aucun SQL, aucun push ni e-mail réel.
const NOM = etablissement.nom;
const VERIFIE = { id: '79000000-0000-4000-8000-0000000000a1', destinataire_id: ids.user, type_destinataire: 'ETABLISSEMENT',
  type: 'DOCUMENT_VERIFIE', titre: 'Votre établissement est vérifié',
  corps: `L’équipe Jolene a validé le dossier de ${NOM}. Vous pouvez publier vos missions.`,
  lien: '/etablissement/missions/creer', lue: false, cree_le: new Date(Date.now() - 3_600_000).toISOString() };
const REJETE = { id: '79000000-0000-4000-8000-0000000000a2', destinataire_id: ids.user, type_destinataire: 'ETABLISSEMENT',
  type: 'DOCUMENT_REJETE', titre: 'Votre dossier doit être complété',
  corps: `L’équipe Jolene n’a pas pu valider le dossier de ${NOM}. Le motif et la marche à suivre sont indiqués sur la page d’activation.`,
  lien: '/etablissement/activer', lue: false, cree_le: new Date(Date.now() - 86_400_000).toISOString() };
const ADMIN = { id: '79000000-0000-4000-8000-0000000000a3', destinataire_id: ids.user, type_destinataire: 'ADMIN',
  type: 'SYSTEM', titre: 'Dossier établissement prêt à vérifier',
  corps: 'Un dossier d’établissement complet (contrat signé, pièces déposées) attend la vérification de l’équipe.',
  lien: '/admin/verification-etablissements', lue: false, cree_le: new Date(Date.now() - 7_200_000).toISOString() };

async function servirNotifications(page: Page, notifications: (typeof VERIFIE)[]) {
  const marquees: string[] = [];
  await page.route('**/rest/v1/notifications?*', async route => {
    const req = route.request(), url = new URL(req.url());
    expect(url.searchParams.get('destinataire_id')).toBe(`eq.${ids.user}`);
    if (req.method() === 'PATCH') {
      expect(req.postDataJSON()).toMatchObject({ lue: true });
      const cible = url.searchParams.get('id') ?? '';
      for (const n of notifications) if (cible.includes(n.id)) { n.lue = true; marquees.push(n.id); }
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    }
    expect(['GET', 'HEAD']).toContain(req.method());
    const nonLues = notifications.filter(n => !n.lue).length;
    return route.fulfill({ json: req.method() === 'GET' ? notifications : undefined, body: req.method() === 'HEAD' ? '' : undefined,
      headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range',
        'content-range': nonLues ? `0-${nonLues - 1}/${nonLues}` : '*/0' } });
  });
  return marquees;
}

/** Pages d'administration : deux repères main imbriqués (défaut préexistant), on relève le cadre extérieur. */
async function preuveAdmin(page: Page, nom: string, info: TestInfo) {
  const dir = process.env.RECETTE_DIR ? `${process.env.RECETTE_DIR}/${info.project.name}` : info.outputPath('preuves');
  await mkdir(dir, { recursive: true });
  const aria = await page.locator('#main-content').ariaSnapshot();
  await writeFile(`${dir}/${nom}.txt`, aria);
  await info.attach(`${nom}-aria`, { body: aria, contentType: 'text/plain' });
}

async function ouvrirEtCliquer(page: Page, notification: typeof VERIFIE) {
  await page.getByRole('button', { name: /^Notifications/ }).first().click();
  await expect(page.getByText(notification.corps, { exact: true })).toBeVisible();
  await page.getByText(notification.titre, { exact: true }).click();
}

test('établissement : dossier refusé puis vérifié, annonces lisibles, liens suivis, rechargement', async ({ page }, info) => {
  const { etat } = await simulerEtablissement(page);
  const notifications = [{ ...VERIFIE }, { ...REJETE }];
  const marquees = await servirNotifications(page, notifications);
  await entrer(page, 'connexion');

  await page.getByRole('button', { name: /^Notifications/ }).first().click();
  for (const n of notifications) {
    await expect(page.getByText(n.titre, { exact: true })).toBeVisible();
    await expect(page.getByText(n.corps, { exact: true })).toBeVisible();
  }
  // Ni motif ni SIRET dans l'annonce : le motif se lit sur la page d'activation.
  await expect(page.getByText(/12345678900011/)).toHaveCount(0);
  await preuve(page, 'annonces-etablissement-liste', info);
  await page.getByText(REJETE.titre, { exact: true }).click();
  await expect(page).toHaveURL(/\/etablissement\/activer$/);
  await expect.poll(() => marquees.includes(REJETE.id)).toBe(true);
  await stabiliserLectures(page);
  await preuve(page, 'annonce-refus-page-activation', info);

  await ouvrirEtCliquer(page, notifications[0]);
  await expect(page).toHaveURL(/\/etablissement\/missions\/creer$/);
  await expect(page.getByLabel('Intitulé *')).toBeVisible();
  await expect.poll(() => marquees.includes(VERIFIE.id)).toBe(true);
  await stabiliserLectures(page);
  await preuve(page, 'annonce-verifie-creation-mission', info);

  await page.reload();
  await expect(page.getByLabel('Intitulé *')).toBeVisible();
  await page.getByRole('button', { name: /^Notifications/ }).first().click();
  await expect(page.getByText(VERIFIE.titre, { exact: true })).toBeVisible();
  await stabiliserLectures(page);
  await preuve(page, 'annonces-apres-rechargement', info);
  expect(etat.inconnues).toEqual([]); expect(etat.erreurs).toEqual([]);
  expect(etat.ecritures).toEqual([]);
});

test('administrateur : dossier complet signalé, lien vers la file de vérification', async ({ page }, info) => {
  const { etat } = await simulerEtablissement(page);
  etat.overrides.set('fn_get_my_role', { role: 'ADMIN_PLATEFORME' });
  etat.overrides.set('fn_admin_mes_acces', { acces_total: true, groupes: [] });
  etat.overrides.set('fn_admin_incoherences_identite', []);
  etat.overrides.set('documents_soignants', []);
  etat.overrides.set('fn_admin_lister_etablissements_a_verifier', { success: true, etablissements: [] });
  // Page d'atterrissage (modération) : file des remboursements, vide.
  await page.route('**/rest/v1/stripe_refunds_queue?*', route => route.fulfill({ json: [], headers: {
    'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range', 'content-range': '*/0' } }));
  const notifications = [{ ...ADMIN }];
  const marquees = await servirNotifications(page, notifications);
  await page.addInitScript(({ id }) => sessionStorage.setItem('sb-127-auth-token', JSON.stringify({
    user: { id, email: 'admin-recette@example.invalid', email_confirmed_at: '2026-12-21T10:00:00Z', app_metadata: { role: 'ADMIN_PLATEFORME' }, user_metadata: {}, aud: 'authenticated', role: 'authenticated' },
    access_token: 'simulation-admin', refresh_token: 'simulation-admin-refresh', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
  })), { id: ids.user });

  await page.goto('/admin/moderation?onglet=documents&origine=recette');
  await ouvrirEtCliquer(page, notifications[0]);
  await expect(page).toHaveURL(/\/admin\/verification-etablissements$/);
  await expect.poll(() => marquees).toEqual([ADMIN.id]);
  await stabiliserLectures(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Vérification des établissements' })).toBeVisible();
  await expect(page.getByText('Aucun dossier en attente', { exact: true })).toBeVisible();
  await expect(page.getByText('Dossiers indisponibles', { exact: true })).toHaveCount(0);
  await preuveAdmin(page, 'annonce-admin-file-verification', info);
  await page.reload();
  await expect(page).toHaveURL(/\/admin\/verification-etablissements$/);
  await stabiliserLectures(page);
  await preuveAdmin(page, 'annonce-admin-apres-rechargement', info);
  expect(etat.inconnues).toEqual([]); expect(etat.erreurs).toEqual([]);
  expect(etat.ecritures).toEqual([]);
});

/** Établissement refusé, servi par-dessus la simulation (le dernier routage posé l'emporte). */
async function servirRefus(page: Page, refus: Record<string, unknown>) {
  const ligne = { ...etablissement, statut_verification: 'REJETE', est_verifie: false, peut_publier_missions: false,
    siret_verifie: true, finess: '750000001', finess_verifie: true, representant_nom: 'Recette', representant_prenom: 'Camille',
    representant_identite_verifiee: true, justificatif_fonction_verifie: true, rattachement_methode: 'ADMIN',
    rattachement_verifie: true, email_contact_verifie: true, representant_piece_s3_key: `${ids.etab}/piece.pdf`,
    justificatif_fonction_s3_key: `${ids.etab}/justificatif.pdf`, verification_source_version: 3, ...refus };
  await page.route('**/rest/v1/etablissements?*', route => {
    const req = route.request();
    if (!['GET', 'HEAD'].includes(req.method())) return route.fallback();
    const objet = req.headers().accept?.includes('object');
    return route.fulfill({ json: objet ? ligne : [ligne], headers: { 'access-control-allow-origin': '*' } });
  });
}

// `etapeOuverte` : l'étape de vérification est dépliée (un élément reste à reprendre). `siretNonVerifie` : le bloc
// SIRET affiche sa phrase et son bouton de contact.
for (const cas of [
  { nom: 'motif saisi, dossier sans élément modifiable', cle: 'motif', etapeOuverte: false, siretNonVerifie: false,
    refus: { motif_rejet: 'Le justificatif de fonction ne mentionne pas le signataire.' },
    attendus: ['Motif indiqué par l’équipe Jolene : Le justificatif de fonction ne mentionne pas le signataire.',
      'Pour reprendre votre dossier, écrivez à support@jolene.app.'], absents: ['Reprenez les éléments à compléter ci-dessous, ou écrivez à support@jolene.app.'] },
  { nom: 'motif vide, pièce à reprendre', cle: 'sans-motif', etapeOuverte: true, siretNonVerifie: false,
    refus: { motif_rejet: null, representant_identite_verifiee: false, rattachement_verifie: false },
    attendus: ['Reprenez les éléments à compléter ci-dessous, ou écrivez à support@jolene.app.'], absents: ['Motif indiqué par l’équipe Jolene :'] },
  { nom: 'motif vide, SIRET non vérifié', cle: 'siret-non-verifie', etapeOuverte: true, siretNonVerifie: true,
    refus: { motif_rejet: null, siret_verifie: false },
    attendus: ['Reprenez les éléments à compléter ci-dessous, ou écrivez à support@jolene.app.'], absents: ['Motif indiqué par l’équipe Jolene :'] },
]) {
  test(`page d’activation d’un dossier refusé : ${cas.nom}, rechargement`, async ({ page }, info) => {
    const { etat } = await simulerEtablissement(page);
    await servirRefus(page, cas.refus);
    await entrer(page, 'connexion');
    await page.goto('/etablissement/activer');
    const refus = page.getByTestId('refus-dossier');
    const verifier = async () => {
      await expect(page.getByText('Dossier non validé', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('L’équipe Jolene n’a pas pu valider votre dossier.', { exact: true })).toBeVisible();
      for (const t of cas.attendus) await expect(refus).toContainText(t);
      for (const t of cas.absents) await expect(refus).not.toContainText(t);
      await expect(refus.getByRole('link', { name: 'support@jolene.app' })).toHaveAttribute('href', 'mailto:support@jolene.app');
      await expect(page.getByText(/REJETE|Le statut final est/)).toHaveCount(0);
      // Dossier refusé : l'adresse du message de refus tient lieu de contact. Ni bouton de contact à sa suite dans le
      // bandeau, ni lien de contact au bas de l'étape de vérification, ni phrase sur la mission gardée en brouillon
      // « jusqu'à la fin de l'activation ». Les autres commandes du bandeau restent. Le bloc SIRET garde son bouton
      // quand il affiche sa phrase (SIRET non vérifié) : c'est alors le seul bouton de contact de la page.
      const main = page.locator('main');
      const contacts = main.getByRole('button', { name: /Contacter l’équipe Jolene/ });
      await expect(main.locator('a[href^="mailto:"]')).toHaveCount(1);
      await expect(main.getByRole('button', { name: /Une question sur votre dossier/ })).toHaveCount(0);
      await expect(contacts).toHaveCount(cas.siretNonVerifie ? 1 : 0);
      if (cas.siretNonVerifie) {
        const blocSiret = page.getByTestId('activation-siret');
        await expect(blocSiret).toContainText('Cette vérification est nécessaire pour publier : contactez l’équipe Jolene pour la faire aboutir.');
        await expect(blocSiret.getByRole('button', { name: 'Contacter l’équipe Jolene', exact: true })).toBeEnabled();
      }
      await expect(main.getByText(/Vous pouvez déjà préparer votre mission/)).toHaveCount(0);
      await expect(main.getByRole('button', { name: /Vérifier mon établissement/ })).toBeVisible();
      await expect(main.getByRole('button', { name: 'Préparer ma mission', exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'aucun débordement horizontal').toBe(true);
    };
    await verifier();
    // Étape de vérification ouverte : son texte de bas d'étape reste, sans son lien de contact.
    if (cas.etapeOuverte) await expect(page.getByText(/^Si aucune de ces méthodes n'aboutit/)).toBeVisible();
    await stabiliserLectures(page);
    await preuve(page, `activation-refus-${cas.cle}`, info);
    await page.reload();
    await verifier();
    await stabiliserLectures(page);
    await preuve(page, `activation-refus-${cas.cle}-apres-rechargement`, info);
    expect(etat.inconnues).toEqual([]); expect(etat.erreurs).toEqual([]);
    expect(etat.ecritures).toEqual([]);
  });
}
