/**
 * Bloc « Être rappelé(e) » des pages publiques destinées aux établissements.
 *
 * Texte unique, lu par le formulaire React (`FormulaireRappelEtablissement`) ET par le HTML
 * statique (`contenuRacine` du générateur, qui n'a pas de formulaire et donne l'adresse de
 * contact). Module pur (aucun import React/DOM).
 *
 * Règles : aucune promesse de délai (« sous 24 h »), aucun volume ; la seule affirmation est
 * que l'équipe recontacte la personne, ce que fait le circuit du formulaire de contact.
 */

/** Ancre de la section (`#etre-rappele`), cible des boutons « Être rappelé(e) ». */
export const ANCRE_RAPPEL = 'etre-rappele';

export const EMAIL_CONTACT = 'support@jolene.app';

export const CTA_ETRE_RAPPELE = 'Être rappelé(e)';

export interface BlocRappel {
  titre: string;
  intro: string;
  /** Phrase du HTML statique, sans JavaScript donc sans formulaire. */
  repli: string;
}

export const BLOC_RAPPEL: BlocRappel = {
  titre: 'Être rappelé(e)',
  intro: 'Vous préférez en parler avant de publier une mission ? Laissez vos coordonnées : l’équipe Jolene vous recontacte pour répondre à vos questions sur vos besoins de remplacement.',
  repli: `Pour être rappelé(e), écrivez à ${EMAIL_CONTACT} en indiquant le nom de l’établissement, votre nom, un numéro de téléphone ou une adresse e-mail, et la ville.`,
};

/**
 * Mention d'information au point de collecte, validée par la fondatrice le 18/12/2026 (HARD STOP
 * n°4) : à garder mot pour mot. L'information complète est au § 2.7 de la politique de
 * confidentialité (`src/pages/PageConfidentialite.tsx`).
 */
export const MENTION_DONNEES_RAPPEL = "Vos coordonnées servent à vous recontacter au sujet de cette demande. Elles nous parviennent par e-mail, avec la page d'où vous écrivez et le lien ou la campagne qui vous a amené(e) sur le site.";
export const LIEN_CONFIDENTIALITE = { href: '/confidentialite', label: 'Politique de confidentialité' };

/**
 * Durée maximale, annoncée au § 2.7 de la politique de confidentialité (texte validé le 18/12/2026 :
 * « 24 heures au plus »), de conservation des empreintes techniques du contact et de l'adresse IP qui
 * limitent les envois répétés (HMAC à clé serveur, `supabase/functions/_shared/empreinte-quota.ts`).
 * Tenue par le code : fenêtre de quota de 22 h dans `contact-form`, purge de ces lignes dès 22 h d'âge par
 * la tâche horaire (migration 20261223090000), soit 23 h au plus. Liens vérifiés par
 * `tests/node/purge-empreintes-contact.node.mjs` ; la page n'écrit la durée que par cette constante.
 */
export const DUREE_MAX_EMPREINTES_RAPPEL_HEURES = 24;
