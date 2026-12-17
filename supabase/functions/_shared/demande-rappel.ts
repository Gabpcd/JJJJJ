/**
 * Demande de rappel d'un établissement (formulaire « Être rappelé » des pages publiques).
 *
 * Module pur, sans API Deno ni navigateur : la fonction Edge `contact-form` l'utilise pour
 * valider et mettre en forme la demande, le formulaire React (`FormulaireRappelEtablissement`)
 * pour valider avant l'envoi. Les deux appliquent donc exactement les mêmes règles.
 *
 * Ce qui est transmis : l'établissement, le nom, un téléphone ou un e-mail, la ville, le besoin
 * (facultatif), la page d'origine et l'attribution d'acquisition (`src/lib/attribution.ts`).
 * Rien n'est enregistré en base : la demande part par e-mail à l'adresse de support, comme un
 * message du formulaire de contact.
 */

/** Valeur du champ `type` qui distingue une demande de rappel d'un message de contact. */
export const TYPE_RAPPEL_ETABLISSEMENT = 'rappel_etablissement';

/** Début de l'objet du message reçu par Jolene : c'est lui qui rend la demande identifiable. */
export const SUJET_RAPPEL_ETABLISSEMENT = 'Demande de rappel établissement';

export const LONGUEURS_RAPPEL = { etablissement: 160, nom: 120, ville: 120, email: 160, telephone: 30, besoin: 1000, page: 200, attribution: 200 } as const;

/** Clés reprises de l'attribution d'acquisition ; toute autre clé est ignorée. */
export const CLES_ATTRIBUTION = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'referrer', 'ref_code', 'landing_path', 'captured_at'] as const;

export interface DemandeRappel {
  etablissement: string;
  nom: string;
  /** Chiffres seulement, avec le « + » initial s'il a été saisi. Vide si non renseigné. */
  telephone: string;
  /** En minuscules. Vide si non renseigné. */
  email: string;
  ville: string;
  besoin: string;
  /** Chemin de la page d'où la demande est partie (« /recruter-soignants/ehpad »), ou vide. */
  page: string;
  attribution: Partial<Record<(typeof CLES_ATTRIBUTION)[number], string>>;
}

export type ChampRappel = 'etablissement' | 'nom' | 'contact' | 'telephone' | 'email' | 'ville';

export type ResultatRappel =
  | { ok: true; demande: DemandeRappel }
  | { ok: false; erreurs: Partial<Record<ChampRappel, string>>; erreur: string };

export const MESSAGES_RAPPEL: Record<ChampRappel, string> = {
  etablissement: 'Indiquez le nom de l’établissement.',
  nom: 'Indiquez votre nom.',
  contact: 'Indiquez un numéro de téléphone ou une adresse e-mail.',
  telephone: 'Ce numéro de téléphone n’est pas valide.',
  email: 'Cette adresse e-mail n’est pas valide.',
  ville: 'Indiquez la ville.',
};

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Une ligne de texte : retours à la ligne et espaces multiples réduits, longueur bornée. */
export function ligne(valeur: unknown, max: number): string {
  return String(valeur ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Téléphone : on retire espaces, points, tirets et parenthèses, et on garde le « + » initial.
 * Accepté : 9 à 15 chiffres (numéro français à 10 chiffres, ou format international).
 * Renvoie la forme réduite, ou null si le numéro n'est pas valide.
 */
export function normaliserTelephone(valeur: unknown): string | null {
  const brut = String(valeur ?? '').trim();
  if (!brut) return '';
  const reduit = brut.replace(/[\s.\-()]/g, '');
  return /^\+?\d{9,15}$/.test(reduit) ? reduit : null;
}

function chemin(valeur: unknown): string {
  const v = String(valeur ?? '').trim().slice(0, LONGUEURS_RAPPEL.page);
  return /^\/[\w\-/]*$/.test(v) ? v : '';
}

function attribution(valeur: unknown): DemandeRappel['attribution'] {
  if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) return {};
  const source = valeur as Record<string, unknown>;
  const resultat: DemandeRappel['attribution'] = {};
  for (const cle of CLES_ATTRIBUTION) {
    const v = typeof source[cle] === 'string' ? ligne(source[cle], LONGUEURS_RAPPEL.attribution) : '';
    if (v) resultat[cle] = v;
  }
  return resultat;
}

/** Valide une demande reçue (corps JSON de la fonction Edge, ou état du formulaire). */
export function validerDemandeRappel(corps: Record<string, unknown>): ResultatRappel {
  const etablissement = ligne(corps.etablissement, LONGUEURS_RAPPEL.etablissement);
  const nom = ligne(corps.nom, LONGUEURS_RAPPEL.nom);
  const ville = ligne(corps.ville, LONGUEURS_RAPPEL.ville);
  const emailSaisi = ligne(corps.email, LONGUEURS_RAPPEL.email).toLowerCase();
  const telephone = normaliserTelephone(String(corps.telephone ?? '').slice(0, LONGUEURS_RAPPEL.telephone));
  const besoin = String(corps.besoin ?? '').replace(/\r\n?/g, '\n').trim().slice(0, LONGUEURS_RAPPEL.besoin);

  const erreurs: Partial<Record<ChampRappel, string>> = {};
  if (etablissement.length < 2) erreurs.etablissement = MESSAGES_RAPPEL.etablissement;
  if (nom.length < 2) erreurs.nom = MESSAGES_RAPPEL.nom;
  if (telephone === null) erreurs.telephone = MESSAGES_RAPPEL.telephone;
  if (emailSaisi && !EMAIL.test(emailSaisi)) erreurs.email = MESSAGES_RAPPEL.email;
  if (!emailSaisi && !telephone && !erreurs.telephone) erreurs.contact = MESSAGES_RAPPEL.contact;
  if (ville.length < 2) erreurs.ville = MESSAGES_RAPPEL.ville;

  const champs = Object.keys(erreurs) as ChampRappel[];
  if (champs.length > 0) {
    return { ok: false, erreurs, erreur: champs.length === 1 ? erreurs[champs[0]]! : 'Certains champs sont à compléter ou à corriger.' };
  }
  return {
    ok: true,
    demande: { etablissement, nom, telephone: telephone ?? '', email: emailSaisi, ville, besoin, page: chemin(corps.page), attribution: attribution(corps.attribution) },
  };
}

/** Objet du message reçu par Jolene. */
export function sujetRappel(d: DemandeRappel): string {
  return `${SUJET_RAPPEL_ETABLISSEMENT} — ${d.etablissement} (${d.ville})`;
}

/** Clé de quota : l'adresse e-mail si elle est donnée, sinon le téléphone. */
export function cleQuotaRappel(d: DemandeRappel): string {
  return d.email || `tel:${d.telephone}`;
}

/** Corps HTML du message reçu par Jolene. `esc` échappe le HTML (fourni par l'appelant). */
export function corpsHtmlRappel(d: DemandeRappel, esc: (v: string) => string): string {
  const ligneHtml = (libelle: string, valeur: string) => `<p><strong>${libelle} :</strong> ${valeur ? esc(valeur) : '<em>non renseigné</em>'}</p>`;
  const attributions = CLES_ATTRIBUTION.filter((c) => d.attribution[c]).map((c) => `<li>${c} : ${esc(d.attribution[c]!)}</li>`).join('');
  return `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;color:#1E293B">
          <p><strong>${SUJET_RAPPEL_ETABLISSEMENT}</strong></p>
          ${ligneHtml('Établissement', d.etablissement)}
          ${ligneHtml('Nom', d.nom)}
          ${ligneHtml('Téléphone', d.telephone)}
          ${ligneHtml('E-mail', d.email)}
          ${ligneHtml('Ville', d.ville)}
          <p><strong>Besoin :</strong></p>
          <p style="white-space:pre-wrap">${d.besoin ? esc(d.besoin) : '<em>non renseigné</em>'}</p>
          <hr style="border:none;border-top:1px solid #eee"/>
          ${ligneHtml('Page d’origine', d.page)}
          <p><strong>Attribution :</strong></p>
          ${attributions ? `<ul>${attributions}</ul>` : '<p><em>aucune (arrivée directe ou non enregistrée)</em></p>'}
        </div>`;
}
