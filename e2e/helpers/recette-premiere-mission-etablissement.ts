import { type Page, type Route } from '@playwright/test';
import { etablissement } from './recette-complete-etablissement';

/**
 * États successifs du dossier d'un établissement neuf, de l'inscription à la
 * validation finale. Seules les lectures du dossier (table `etablissements` et
 * `fn_mon_etablissement_complet`) et les vérifications SIRET sont remplacées ;
 * tout le reste passe par le banc `simulerEtablissement`.
 */
export const dossierNeuf = {
  ...etablissement,
  statut_verification: 'EN_ATTENTE',
  est_verifie: false,
  peut_publier_missions: false,
  contrat_service_signe: false,
  contrat_service_statut: 'NON_SIGNE',
  contrat_service_signe_le: null,
  siret_verifie: false,
  finess: null,
  finess_verifie: false,
  finess_raison_sociale: null,
  representant_nom: null,
  representant_prenom: null,
  representant_identite_verifiee: false,
  representant_piece_s3_key: null,
  justificatif_fonction_verifie: false,
  justificatif_fonction_s3_key: null,
  rattachement_methode: null,
  rattachement_verifie: false,
  email_contact_verifie: false,
  motif_rejet: null,
  verification_source_version: 1,
  mode_paiement_commission: null,
  stripe_sepa_payment_method_id: null,
  jour_paie_habituel: null,
  bloque_auto_le: null,
} as Record<string, unknown>;

export async function simulerDossier(page: Page, initial: Record<string, unknown> = dossierNeuf) {
  const dossier = { courant: { ...initial } };
  const repondre = (route: Route, json: unknown) => route.fulfill({ status: 200, json });
  await page.route(/\/rest\/v1\/(etablissements|rpc\/fn_mon_etablissement_complet)(\?|$)/, async route => {
    const req = route.request();
    if (!['GET', 'HEAD', 'POST'].includes(req.method())) return route.fallback();
    if (req.url().includes('/rpc/')) return repondre(route, dossier.courant);
    if (req.method() !== 'GET') return route.fallback();
    const objet = req.headers().accept?.includes('object');
    return repondre(route, objet ? dossier.courant : [dossier.courant]);
  });
  return dossier;
}

export async function simulerSiret(page: Page, statut: 'VERIFIE' | 'ALERTE', raisonSociale: string) {
  await page.route('**/functions/v1/verify-siret', route => route.fulfill({
    status: 200,
    json: {
      statut, raison_sociale: raisonSociale, est_actif: true, est_sante: true, est_public: false,
      code_naf: '8710A', libelle_naf: null, categorie_juridique: null,
      message: statut === 'VERIFIE' ? 'SIRET vérifié auprès de l’INSEE (simulation).' : 'Vérification simulée : dossier à examiner.',
    },
  }));
}
