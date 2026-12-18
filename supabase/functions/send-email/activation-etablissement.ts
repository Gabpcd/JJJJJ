// send-email : e-mails de l'activation d'un établissement.
//
// Textes validés par la fondatrice le 18/12/2026 (bienvenue, établissement vérifié, dossier à compléter, J1 de la
// série d'accueil, option A : sans chiffre ni règle de droit). Le gabarit (WRAPPER, bouton, encadré) reste dans
// index.ts ; ce module ne contient que le contenu, pour que les tests en épinglent le texte exact.
//
// ETABLISSEMENT_VERIFIE et ETABLISSEMENT_DOSSIER_A_COMPLETER sont réservés aux appels de service : les déclencheurs de
// la migration 20261222090000 les demandent au changement de statut. Le serveur ne garde de la charge que
// l'identifiant de l'établissement ; il relit le nom et vérifie le statut, et que le destinataire est le compte de
// l'établissement ou l'un de ses membres PROPRIETAIRE ou ADMIN_GROUPE actifs.
// BIENVENUE_ETABLISSEMENT : la phrase sur la mission en brouillon n'est écrite que si le serveur trouve la ligne
// parcours_inscription (type ETABLISSEMENT) du destinataire, seule condition de l'enregistrement d'un brouillon avant
// l'activation ; jamais sur une donnée de l'appelant.
// Gardes : tests/node/emails-activation-etablissement.node.mjs (textes, rendu serveur) et les harnais de send-email
// de tests/admin/security (types réservés, adresse d'un membre introuvable).

// deno-lint-ignore no-explicit-any
type Client = any;

export type Briques = {
  appUrl: string;
  bouton: (texte: string, url: string) => string;
  encadre: (contenu: string) => string;
};

export type Modele = { subject: string; contenu: string };

const P = 'color:#334155;';
const LIEN = 'color:#E04590;';

const support = () =>
  `<p style="${P}">Une question ? Répondez à cet e-mail ou écrivez à <a href="mailto:support@jolene.app" style="${LIEN}">support@jolene.app</a>.</p>`;

/**
 * `nom` est déjà échappé par l'appelant. `brouillonPossible` vient du serveur (brouillonMissionPossible) : sans lui,
 * la phrase sur le brouillon est omise, le reste inchangé.
 */
export function modeleBienvenueEtablissement(nom: string, b: Briques, brouillonPossible = false): Modele {
  return {
    subject: 'Bienvenue sur Jolene',
    contenu: `
          <h2 style="color:#0F172A;margin:0 0 12px;">${nom ? `Bienvenue ${nom} !` : 'Bienvenue !'}</h2>
          <p style="${P}">Votre compte est créé. Pour publier votre première mission, trois étapes :</p>
          ${b.encadre(`
            <strong style="color:#0F172A;">1.</strong> Signer le contrat de service Jolene.<br/>
            <strong style="color:#0F172A;">2.</strong> Faire vérifier votre établissement (FINESS) et la personne qui le représente (pièce d’identité, habilitation).<br/>
            <strong style="color:#0F172A;">3.</strong> Attendre la validation du dossier par l’équipe Jolene.
          `)}
          ${brouillonPossible ? `<p style="${P}">Vous pouvez déjà préparer votre mission : elle reste en brouillon jusqu’à la fin de l’activation.</p>` : ''}
          ${b.bouton('Terminer mon activation →', `${b.appUrl}/etablissement/activer`)}
        `,
  };
}

export function modeleEtablissementVerifie(nom: string, b: Briques): Modele {
  return {
    subject: 'Votre établissement est vérifié sur Jolene',
    contenu: `
          <p style="${P}">Bonjour,</p>
          <p style="${P}">L’équipe Jolene a validé le dossier de <strong>${nom}</strong>. Vous pouvez maintenant publier vos missions.</p>
          <p style="${P}">Si vous aviez préparé une mission pendant l’activation, vous la retrouverez sur la page de création.</p>
          ${b.bouton('Publier une mission →', `${b.appUrl}/etablissement/missions/creer`)}
          ${support()}
        `,
  };
}

export function modeleDossierACompleter(nom: string, b: Briques): Modele {
  return {
    subject: 'Votre dossier Jolene doit être complété',
    contenu: `
          <p style="${P}">Bonjour,</p>
          <p style="${P}">L’équipe Jolene n’a pas pu valider le dossier de <strong>${nom}</strong>. Le motif et la marche à suivre sont indiqués sur votre page d’activation.</p>
          ${b.bouton('Voir mon dossier →', `${b.appUrl}/etablissement/activer`)}
          ${support()}
        `,
  };
}

export function modeleSerieEtabJ1(b: Briques): Modele {
  return {
    subject: 'Conseils pour attirer les meilleurs soignants',
    contenu: `
          <h2 style="color:#0F172A;margin:0 0 12px;">Publier une mission attractive</h2>
          <p style="${P}">Pour maximiser vos chances de recevoir des candidatures de qualité rapidement :</p>
          ${b.encadre(`
            <strong style="color:#0F172A;">1. Description précise</strong> — Service, équipe, matériel, contexte. Plus vous êtes clair, plus vos candidatures sont pertinentes.<br/><br/>
            <strong style="color:#0F172A;">2. Taux horaire compétitif</strong> — Comparez avec votre convention collective (FHP, FEHAP, CCU, FPH...) et le marché local.<br/><br/>
            <strong style="color:#0F172A;">3. Majorations de nuit, de dimanche et de jour férié</strong> — Renseignez celles de votre convention collective dans les paramètres de votre établissement. Jolene applique en plus des seuils minimums dans l’application.
          `)}
          <p style="${P}">Les missions urgentes (cochez la case lors de la création) bénéficient d'alertes push et SMS auprès des soignants disponibles dans le rayon.</p>
          ${b.bouton('Publier ma première mission →', `${b.appUrl}/etablissement/missions/creer`)}
          <p style="color:#64748B;font-size:13px;margin-top:16px;">📖 <a href="${b.appUrl}/aide/etab-publier-premiere-mission" style="color:#9333EA;">Article complet : Publier ma première mission</a></p>
        `,
  };
}

/**
 * Vrai seulement si le destinataire a une ligne parcours_inscription de type ETABLISSEMENT : c'est elle qui reçoit le
 * brouillon de mission tant que l'établissement n'est pas activé (FormulaireMission). Erreur de lecture, identifiant
 * invalide ou ligne absente : faux, l'e-mail part sans la phrase.
 */
export async function brouillonMissionPossible(client: Client, destinataire: unknown): Promise<boolean> {
  if (typeof destinataire !== 'string' || !UUID.test(destinataire)) return false;
  try {
    const { data, error } = await client.from('parcours_inscription')
      .select('user_id').eq('user_id', destinataire).eq('type_compte', 'ETABLISSEMENT').limit(1);
    return !error && Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  }
}

// ── Rendu serveur des deux types de décision ─────────────────────────────────

export const TYPES_DECISION_ETABLISSEMENT: ReadonlySet<string> = new Set([
  'ETABLISSEMENT_VERIFIE', 'ETABLISSEMENT_DOSSIER_A_COMPLETER',
]);

const STATUT_ANNONCE: Readonly<Record<string, string>> = Object.freeze({
  ETABLISSEMENT_VERIFIE: 'VERIFIE',
  ETABLISSEMENT_DOSSIER_A_COMPLETER: 'REJETE',
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ResultatDecision =
  | { ok: true; data: { etablissement_id: string; nom_etablissement: string } }
  | { ok: false; status: number; code: string; error: string };

function refus(code: string, error: string, status: number): ResultatDecision {
  return { ok: false, status, code, error: `${error} (send-email : e-mails de l'activation d'un établissement)` };
}

/**
 * Données d'un e-mail de décision, relues en base. La charge de l'appelant n'apporte que `etablissement_id` ;
 * l'envoi est refusé si le statut ne correspond plus à la décision annoncée ou si le destinataire n'est ni le compte
 * de l'établissement ni l'un de ses membres PROPRIETAIRE ou ADMIN_GROUPE actifs.
 */
export async function donneesDecisionEtablissement(
  client: Client,
  ctx: { type: string; destinataire: string; data: Record<string, unknown> },
): Promise<ResultatDecision> {
  const attendu = STATUT_ANNONCE[ctx.type];
  if (!attendu) return refus('TYPE_INCONNU', `Type ${ctx.type} hors des décisions d'activation`, 400);
  const etab = typeof ctx.data?.etablissement_id === 'string' && UUID.test(ctx.data.etablissement_id)
    ? ctx.data.etablissement_id : null;
  if (!etab) return refus('DONNEES_INVALIDES', 'etablissement_id manquant ou invalide', 400);

  const { data: ligne, error } = await client.from('etablissements')
    .select('id, nom, statut_verification, supprime_le').eq('id', etab).maybeSingle();
  if (error) return refus('LECTURE_IMPOSSIBLE', 'Lecture de l’établissement impossible', 503);
  if (!ligne || ligne.supprime_le) return refus('ENVOI_NON_JUSTIFIE', 'Établissement introuvable', 409);
  if (ligne.statut_verification !== attendu) {
    return refus('ENVOI_NON_JUSTIFIE', `Envoi ${ctx.type} non justifié par le statut en base`, 409);
  }

  if (ctx.destinataire !== etab) {
    const { data: membres, error: erreurMembres } = await client.from('membres_etablissement')
      .select('user_id').eq('etablissement_id', etab).eq('user_id', ctx.destinataire).eq('actif', true)
      .in('role', ['PROPRIETAIRE', 'ADMIN_GROUPE']).limit(1);
    if (erreurMembres) return refus('LECTURE_IMPOSSIBLE', 'Lecture des membres impossible', 503);
    if (!Array.isArray(membres) || membres.length === 0) {
      return refus('DESTINATAIRE_NON_AUTORISE', 'Destinataire hors du compte et des responsables de l’établissement', 403);
    }
  }

  const nom = typeof ligne.nom === 'string' && ligne.nom.trim() ? ligne.nom.trim() : 'votre établissement';
  return { ok: true, data: { etablissement_id: etab, nom_etablissement: nom } };
}
