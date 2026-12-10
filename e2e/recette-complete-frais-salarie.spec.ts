import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { simulerEtablissement, entrer, allerA, stabiliserLectures, etablissement, ids, preuve } from './helpers/recette-complete-etablissement';

// Vrai frontend et réponses fictives : aucun SQL, aucune publication, aucun fournisseur.
// Frais estimés d'une mission SALARIÉE = taux × (brut majorations incluses + IFM + ICP),
// comme dec_calculer_finance_mission + dec_calculer_commission (lecture LIVE du 10/12/2026).
const maintenant = '2026-10-18T06:00:00.000Z';
// Jeudi 22/10/2026, 08:00 → 18:00 à Paris : 10 h de jour.
const jour = { debut: '2026-10-22T06:00:00.000Z', fin: '2026-10-22T16:00:00.000Z' };
// Jeudi 22/10/2026, 15:00 → 01:00 à Paris : 10 h dont 4 h de nuit (21 h - 1 h).
const nuit = { debut: '2026-10-22T13:00:00.000Z', fin: '2026-10-22T23:00:00.000Z' };
const mode = { niveau: 'NON_PROPOSE', categorie: 'prive', source_libelle: 'Configuration fictive.',
  source_force: 'CONFORMITE_JOLENE', source_url: null };

async function activer(page: Page, cible: Locator, info: TestInfo) {
  await cible.scrollIntoViewIfNeeded();
  if (info.project.use.hasTouch) await cible.tap(); else await cible.click();
}

const cas = [
  { nom: 'sans-majoration', creneau: jour, brut: 200, lignes: {
    brut: '200.00', ifm: '20.00', icp: '22.00', base: '242.00', ht: '36.30', tva: '7.26', ttc: '43.56', total: '285.56' } },
  { nom: 'nuit-4h', creneau: nuit, brut: 220, lignes: {
    brut: '220.00', ifm: '22.00', icp: '24.20', base: '266.20', ht: '39.93', tva: '7.99', ttc: '47.92', total: '314.12' } },
] as const;

for (const c of cas) {
  test(`Création SALARIÉE ${c.nom} : formulaire et récapitulatif annoncent ${c.lignes.ht} € HT, après recharge`, async ({ page }, info) => {
    const { etat, parcours } = await simulerEtablissement(page);
    const appels: unknown[] = [];
    Object.assign(parcours.donnees, { brouillonMission: true, missionFormulaire: {
      intitule: `IDE salarié — ${c.nom}`, profession: 'IDE', service: 'Soins',
      description: 'Brouillon fictif repris par le vrai formulaire.', tauxHoraire: '20',
      estUrgente: false, modeAttribution: 'CANDIDATURE', contratPreference: 'SALARIE',
      creneaux: [c.creneau],
    } });
    etat.overrides.set('fn_mon_etablissement_complet', { ...etablissement, est_secteur_public: false,
      taux_commission_effectif: 15, taux_majoration_nuit_pourcent: 25 });
    etat.overrides.set('fn_mode_exercice', mode);
    await page.clock.setFixedTime(new Date(maintenant));
    await page.route('**/rest/v1/rpc/fn_calculer_remuneration_mission', async route => {
      const requete = route.request();
      expect(['localhost', '127.0.0.1']).toContain(new URL(requete.url()).hostname);
      const corps = requete.postDataJSON(); appels.push(corps);
      expect(corps).toMatchObject({ p_etablissement_id: ids.etab, p_taux_base: 20 });
      expect(new Date(corps.p_debut).toISOString()).toBe(c.creneau.debut);
      expect(new Date(corps.p_fin).toISOString()).toBe(c.creneau.fin);
      // Réponse de la RPC sans soignant : CDD par défaut, IFM/ICP dans net_a_payer.
      return route.fulfill({ json: { total_brut: c.brut, net_a_payer: Number(c.lignes.base) } });
    });
    const l = c.lignes;
    try {
      await entrer(page, 'connexion');
      await allerA(page, '/etablissement/missions/creer');
      for (const recharge of [false, true]) {
        if (recharge) { await stabiliserLectures(page); await page.reload(); }
        await expect(page.getByLabel('Intitulé *', { exact: true })).toHaveValue(`IDE salarié — ${c.nom}`);
        await expect(page.getByText('Base brute estimée, hors majorations', { exact: true }).locator('..')).toContainText('~200.00 €');
        const encart = page.getByText('Frais Jolene distincts', { exact: true }).locator('..').locator('..');
        await expect(encart).toContainText(`Total brut estimé, majorations incluses~${l.brut} €`);
        await expect(encart).toContainText(`IFM (10%)~${l.ifm} €`);
        await expect(encart).toContainText(`ICP (10%)~${l.icp} €`);
        await expect(encart).toContainText(`Frais Jolene HT (15%)~${l.ht} €`);
        await expect(encart).toContainText(`Calcul : 15% HT × ${l.base} € brut total (base + IFM + ICP)`);
        await expect(encart).toContainText(`TVA (20%)~${l.tva} €`);
        await expect(encart).toContainText(`Frais Jolene TTC~${l.ttc} €`);
        await expect(encart).not.toContainText('~30.00 €');
        await expect(encart).not.toContainText('hors majorations');
        await info.attach(`encart-${c.nom}-${recharge ? 'recharge' : 'initial'}-aria`, {
          body: await encart.ariaSnapshot(), contentType: 'text/plain' });

        await activer(page, page.getByRole('button', { name: 'Publier la mission', exact: true }), info);
        const dialogue = page.getByRole('dialog');
        await expect(dialogue.getByText('Taux de base', { exact: true }).locator('..')).toContainText('20.00 €/h');
        await expect(dialogue.getByText('Total brut estimé, majorations incluses', { exact: true }).locator('..')).toContainText(`${l.brut} €`);
        await expect(dialogue.getByText('IFM (10%)', { exact: true }).locator('..')).toContainText(`${l.ifm} €`);
        await expect(dialogue.getByText('ICP (10%)', { exact: true }).locator('..')).toContainText(`${l.icp} €`);
        await expect(dialogue.getByText('Frais Jolene (15% HT)', { exact: true }).locator('..')).toContainText(`+${l.ht} €`);
        await expect(dialogue.getByText(`Calcul : 15% HT × ${l.base} € brut total (base + IFM + ICP)`, { exact: true })).toBeVisible();
        await expect(dialogue.getByText('TVA 20 % sur les frais Jolene', { exact: true }).locator('..')).toContainText(`+${l.tva} €`);
        await expect(dialogue.getByText('Total estimé avant charges employeur', { exact: true }).locator('..')).toContainText(`${l.total} €`);
        await expect(dialogue).toContainText('Estimation indicative. Le bulletin employeur fera foi et ajoutera les charges applicables au CDD.');
        await expect(dialogue).not.toContainText('+30.00 €');
        await expect(dialogue.getByRole('button', { name: /Publier/ })).toBeEnabled();
        await preuve(page, `frais-salarie-${c.nom}-recap-${recharge ? 'recharge' : 'initial'}`, info);
        await activer(page, dialogue.getByRole('button', { name: /Modifier/ }), info);
        await expect(dialogue).toBeHidden();
      }
      // Un calcul par chargement du formulaire ; le récapitulatif reprend le cache par créneau.
      expect(appels).toHaveLength(2);
      expect(etat.operations).toEqual([]); expect(etat.ecritures).toEqual([]);
      expect(etat.inconnues).toEqual([]); expect(etat.erreurs).toEqual([]);
    } finally {
      await info.attach(`frais-salarie-${c.nom}-reponses-fictives`, { body: JSON.stringify({
        simulation: true, backendVerified: false, providerVerified: false, published: false,
        appels, inconnus: etat.inconnues, erreurs: etat.erreurs,
      }, null, 2), contentType: 'application/json' });
    }
  });
}

test('Création SALARIÉE, calcul serveur en échec : message et taux affichés, publication possible', async ({ page }, info) => {
  const { etat, parcours } = await simulerEtablissement(page);
  let appels = 0;
  Object.assign(parcours.donnees, { brouillonMission: true, missionFormulaire: {
    intitule: 'IDE salarié — calcul en échec', profession: 'IDE', service: 'Soins',
    description: 'Brouillon fictif repris par le vrai formulaire.', tauxHoraire: '20',
    estUrgente: false, modeAttribution: 'CANDIDATURE', contratPreference: 'SALARIE', creneaux: [jour],
  } });
  etat.overrides.set('fn_mon_etablissement_complet', { ...etablissement, est_secteur_public: false, taux_commission_effectif: 15 });
  etat.overrides.set('fn_mode_exercice', mode);
  await page.clock.setFixedTime(new Date(maintenant));
  await page.route('**/rest/v1/rpc/fn_calculer_remuneration_mission', route => {
    appels += 1;
    return route.fulfill({ status: 503, json: { message: 'Indisponible (simulation)' } });
  });
  await entrer(page, 'connexion');
  await allerA(page, '/etablissement/missions/creer');
  for (const recharge of [false, true]) {
    if (recharge) { await stabiliserLectures(page); await page.reload(); }
    const encart = page.getByText('Frais Jolene distincts', { exact: true }).locator('..').locator('..');
    await expect(encart.getByRole('alert')).toHaveText('Le coût avec majorations ne peut pas être calculé.');
    await expect(encart).toContainText('Taux appliqué : 15% HT (18% TTC)');
    await activer(page, page.getByRole('button', { name: 'Publier la mission', exact: true }), info);
    const dialogue = page.getByRole('dialog');
    await expect(dialogue.getByRole('alert')).toHaveText('Le coût avec majorations ne peut pas être calculé. Revenez au formulaire puis réessayez.');
    await expect(dialogue.getByText('Frais Jolene : 15 % HT', { exact: true })).toBeVisible();
    await expect(dialogue.getByText('Total estimé avant charges employeur', { exact: true })).toHaveCount(0);
    await expect(dialogue.getByRole('button', { name: /Publier/ })).toBeEnabled();
    await preuve(page, `frais-salarie-echec-recap-${recharge ? 'recharge' : 'initial'}`, info);
    await activer(page, dialogue.getByRole('button', { name: /Modifier/ }), info);
    await expect(dialogue).toBeHidden();
  }
  // Rien n'est mis en cache en échec : formulaire et récapitulatif redemandent à chaque fois.
  expect(appels).toBe(4);
  expect(etat.operations).toEqual([]); expect(etat.ecritures).toEqual([]);
  expect(etat.inconnues).toEqual([]); expect(etat.erreurs).toEqual([]);
});
