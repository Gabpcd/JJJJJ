// send-email : données des types ouverts aux clients, tenues par le serveur.
//
// Pour un jeton d'utilisateur, le serveur décide seul de ce que dit l'e-mail :
// - le couple appelant × type est vérifié par la relation lue en base (partie
//   assignée à la mission, établissement de la mission, signataire du contrat…) ;
// - l'état en base doit correspondre à l'événement annoncé ;
// - les valeurs affichées viennent de la base ; celles de l'appelant sont
//   ignorées. Les champs que les écrans n'envoient pas restent absents, pour
//   que l'e-mail d'un envoi légitime soit inchangé.
//
// Deux cas gardent une valeur de l'appelant, et ne sont acceptés que vers
// l'appelant lui-même : MISSION_TERMINEE (heures et montant ; sans mission_id,
// charges utiles des versions publiées, toutes ses valeurs) et le prénom de la
// copie à soi de CONTRAT_SIGNE envoyée par un compte d'établissement
// (propriétaire ou membre habilité aux contrats).
//
// Identifiants ajoutés aux charges utiles après Android 1.0.10 (mission_id de
// MISSION_TERMINEE, paiement_id de PAIEMENT_SOIGNANT_DECLARE) : présents, ils
// sont exigés valides et donnent le contrôle précis ; absents, la règle des
// versions publiées s'applique.
// Garde : tests/admin/security/send-email-rendu-serveur.test.ts.

// deno-lint-ignore no-explicit-any
type Client = any;

export type ResultatRendu =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; code: string; error: string };

type Contexte = {
  type: string;
  appelant: string;
  destinataire: string;
  admin: boolean;
  data: Record<string, unknown>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Libellés des méthodes de paiement, identiques à ceux de l'écran de
// déclaration (src/pages/FacturationEtablissement.tsx, METHODE_LABELS).
export const LIBELLES_METHODE_PAIEMENT: Readonly<Record<string, string>> = Object.freeze({
  VIREMENT: 'Virement bancaire',
  CHEQUE: 'Chèque',
  BULLETIN_PAIE: 'Virement de salaire (bulletin employeur)',
  NOTE_HONORAIRES: 'Note d\'honoraires',
});

// Fenêtre dans laquelle une déclaration de paiement justifie son e-mail : l'écran
// l'envoie juste après la déclaration.
export const FENETRE_DECLARATION_PAIEMENT_MS = 60 * 60 * 1000;

const STATUTS_MISSION_ATTRIBUEE = new Set(['ASSIGNEE', 'EN_COURS', 'TERMINEE']);

function refus(code: string, error: string, status = 403): ResultatRendu {
  return { ok: false, status, code, error: `${error} (send-email : rendu serveur des types clients)` };
}

const nonJustifie = (type: string) =>
  refus('ENVOI_NON_JUSTIFIE', `Envoi ${type} non justifié par l'état en base`);

function identifiant(data: Record<string, unknown>, cle: string): string | null {
  const valeur = data[cle];
  return typeof valeur === 'string' && UUID.test(valeur) ? valeur : null;
}

// ── Formats de date (heure de Paris), ceux des écrans appelants ──────────────

function parties(iso: string, options: Intl.DateTimeFormatOptions): Record<string, string> {
  const sortie: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', ...options }).formatToParts(new Date(iso))) {
    sortie[p.type] = p.value;
  }
  return sortie;
}

/** « lundi 15 mars 2026 » (date-fns 'EEEE d MMMM yyyy'). */
export function dateLongue(iso: string): string {
  const p = parties(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return `${p.weekday} ${p.day} ${p.month} ${p.year}`;
}

/** « 15/03/2026 » (date-fns 'dd/MM/yyyy'). */
export function dateCourte(iso: string): string {
  const p = parties(iso, { day: '2-digit', month: '2-digit', year: 'numeric' });
  return `${p.day}/${p.month}/${p.year}`;
}

/** Heure de Paris, « 07h30 » (séparateur 'h') ou « 07:30 » (séparateur ':'). */
export function heure(iso: string, separateur: 'h' | ':'): string {
  const p = parties(iso, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${p.hour}${separateur}${p.minute}`;
}

/** Date SQL « 2026-03-15 » → « 15/03/2026 ». */
function dateSqlFr(valeur: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(valeur ?? ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

// ── Lectures ─────────────────────────────────────────────────────────────────

async function lire(sb: Client, table: string, colonnes: string, id: string) {
  const { data, error } = await sb.from(table).select(colonnes).eq('id', id).maybeSingle();
  if (error) throw new Error(`lecture ${table} impossible`);
  return data as Record<string, any> | null;
}

const lireMission = (sb: Client, id: string) => lire(sb, 'missions',
  'id, intitule, debut_le, fin_le, taux_horaire_base, etablissement_id, soignant_assigne_id, statut, est_urgente', id);
const lireSoignant = (sb: Client, id: string) => lire(sb, 'soignants', 'id, prenom, nom, profession, disponible_urgence', id);
const lireEtablissement = (sb: Client, id: string) => lire(sb, 'etablissements', 'id, nom', id);

// Rôles d'équipe qui ont la permission `contrats` (fn_a_permission_etablissement).
const ROLES_PERMISSION_CONTRATS: ReadonlySet<string> = new Set(['PROPRIETAIRE', 'ADMIN_GROUPE', 'RH']);

/**
 * Membre actif de l'établissement, habilité à signer ses contrats : même
 * critère que fn_signer_contrat_etablissement (fn_role_etablissement_courant
 * puis fn_a_permission_etablissement('contrats')).
 */
async function membreHabiliteContrats(sb: Client, utilisateur: string, etablissementId: string): Promise<boolean> {
  const { data, error } = await sb.from('membres_etablissement').select('role')
    .eq('user_id', utilisateur).eq('etablissement_id', etablissementId).eq('actif', true);
  if (error) throw new Error('lecture membres_etablissement impossible');
  const lignes = Array.isArray(data) ? data : [];
  if (!lignes.some((m: Record<string, unknown>) => ROLES_PERMISSION_CONTRATS.has(String(m.role)))) return false;
  const etablissement = await lire(sb, 'etablissements', 'id, supprime_le', etablissementId);
  return !!etablissement && etablissement.supprime_le == null;
}

// ── Règles par type ──────────────────────────────────────────────────────────

async function missionAcceptee(sb: Client, c: Contexte): Promise<ResultatRendu> {
  const missionId = identifiant(c.data, 'mission_id');
  if (!missionId) return refus('IDENTIFIANT_REQUIS', `${c.type} exige mission_id`, 400);
  const mission = await lireMission(sb, missionId);
  // Émis par le soignant à qui la mission vient d'être attribuée.
  if (!mission || mission.soignant_assigne_id !== c.appelant || !STATUTS_MISSION_ATTRIBUEE.has(mission.statut)) {
    return nonJustifie(c.type);
  }
  const soignant = await lireSoignant(sb, c.appelant);
  if (!soignant) return nonJustifie(c.type);

  if (c.type === 'MISSION_ACCEPTEE_SOIGNANT') {
    if (c.destinataire !== c.appelant) return nonJustifie(c.type);
    const etablissement = await lireEtablissement(sb, mission.etablissement_id);
    return {
      ok: true,
      data: {
        prenom: soignant.prenom,
        mission: mission.intitule,
        etablissement: etablissement?.nom || '',
        date: dateLongue(mission.debut_le),
        heure_debut: heure(mission.debut_le, 'h'),
        heure_fin: heure(mission.fin_le, 'h'),
        taux_horaire: mission.taux_horaire_base,
        mission_id: mission.id,
      },
    };
  }
  // MISSION_ACCEPTEE_ETABLISSEMENT : vers l'établissement de la mission.
  if (c.destinataire !== mission.etablissement_id) return nonJustifie(c.type);
  return {
    ok: true,
    data: {
      soignant_nom: `${soignant.prenom} ${soignant.nom}`,
      profession: soignant.profession,
      mission: mission.intitule,
      date: dateLongue(mission.debut_le),
      mission_id: mission.id,
    },
  };
}

async function missionTerminee(sb: Client, c: Contexte): Promise<ResultatRendu> {
  // Toujours d'un soignant vers lui-même.
  if (c.destinataire !== c.appelant) return nonJustifie(c.type);
  const soignant = await lireSoignant(sb, c.appelant);
  if (!soignant) return nonJustifie(c.type);
  const { prenom, mission, etablissement, heures, net } = c.data;
  if (c.data.mission_id === undefined) {
    // Charges utiles des versions publiées, sans identifiant : valeurs de l'appelant.
    return { ok: true, data: { prenom, mission, etablissement, heures, net } };
  }
  const missionId = identifiant(c.data, 'mission_id');
  if (!missionId) return refus('IDENTIFIANT_REQUIS', `${c.type} : mission_id invalide`, 400);
  const ligne = await lireMission(sb, missionId);
  // Mission attribuée à l'appelant, dont il a pointé le départ.
  if (!ligne || ligne.soignant_assigne_id !== c.appelant) return nonJustifie(c.type);
  const { data: depart, error } = await sb.from('presences').select('id')
    .eq('mission_id', ligne.id).eq('soignant_id', c.appelant).not('pointage_depart_le', 'is', null)
    .limit(1).maybeSingle();
  if (error) throw new Error('lecture presences impossible');
  if (!depart) return nonJustifie(c.type);
  const etab = await lireEtablissement(sb, ligne.etablissement_id);
  return {
    ok: true,
    data: { prenom: soignant.prenom, mission: ligne.intitule || 'Mission', etablissement: etab?.nom || '', heures, net },
  };
}

async function contratSigne(sb: Client, c: Contexte): Promise<ResultatRendu> {
  const contratId = identifiant(c.data, 'contrat_id');
  if (!contratId) return refus('IDENTIFIANT_REQUIS', `${c.type} exige contrat_id`, 400);
  const contrat = await lire(sb, 'contrats_mission',
    'id, mission_id, soignant_id, etablissement_id, signature_soignant, signature_etablissement', contratId);
  // Émis par un signataire, une fois les deux signatures posées, vers lui-même
  // ou l'autre partie. Un membre d'équipe qui signe pour l'établissement n'est
  // pas une partie : il ne reçoit que sa propre copie.
  const parties = contrat ? [contrat.soignant_id, contrat.etablissement_id] : [];
  if (!contrat || contrat.signature_soignant !== true || contrat.signature_etablissement !== true) {
    return nonJustifie(c.type);
  }
  const partie = parties.includes(c.appelant) && parties.includes(c.destinataire);
  const copieMembre = !partie && c.destinataire === c.appelant
    && await membreHabiliteContrats(sb, c.appelant, contrat.etablissement_id);
  if (!partie && !copieMembre) return nonJustifie(c.type);
  const mission = await lireMission(sb, contrat.mission_id);
  const data: Record<string, unknown> = { mission: mission?.intitule || 'Mission', contrat_id: contrat.id };
  if (c.destinataire === c.appelant) {
    // Copie à soi-même : l'écran y met le prénom du compte.
    const soignant = c.appelant === contrat.soignant_id ? await lireSoignant(sb, c.appelant) : null;
    data.prenom = soignant ? soignant.prenom : (typeof c.data.prenom === 'string' ? c.data.prenom : '');
  }
  return { ok: true, data };
}

async function contratTravailDepose(sb: Client, c: Contexte): Promise<ResultatRendu> {
  const missionId = identifiant(c.data, 'mission_id');
  if (!missionId) return refus('IDENTIFIANT_REQUIS', `${c.type} exige mission_id`, 400);
  const mission = await lireMission(sb, missionId);
  // Émis par l'établissement de la mission (ou un administrateur vérifié, qui
  // peut déposer depuis /admin/missions/:id), vers le soignant assigné, une
  // fois le contrat de travail déposé.
  if (!mission || (!c.admin && mission.etablissement_id !== c.appelant) || mission.soignant_assigne_id !== c.destinataire) {
    return nonJustifie(c.type);
  }
  const { data: depot, error } = await sb.from('contrats_travail_missions').select('id')
    .eq('mission_id', mission.id).eq('soignant_id', c.destinataire).limit(1).maybeSingle();
  if (error) throw new Error('lecture contrats_travail_missions impossible');
  if (!depot) return nonJustifie(c.type);
  return { ok: true, data: { mission_id: mission.id } };
}

async function paiementDeclare(sb: Client, c: Contexte): Promise<ResultatRendu> {
  // Déclaration de l'établissement appelant pour ce soignant, encore DECLARE,
  // enregistrée dans la fenêtre (l'écran envoie l'e-mail juste après la RPC).
  // paiement_id précise la déclaration visée ; sans lui (versions publiées),
  // la plus récente de la fenêtre.
  const colonnes = 'id, mission_id, montant_net, methode, reference_virement, date_paiement, montant_du_reference, solde_restant';
  const depuis = new Date(Date.now() - FENETRE_DECLARATION_PAIEMENT_MS).toISOString();
  let requete = sb.from('paiements_soignant').select(colonnes)
    .eq('etablissement_id', c.appelant).eq('soignant_id', c.destinataire).eq('statut', 'DECLARE')
    .gte('cree_le', depuis);
  if (c.data.paiement_id !== undefined) {
    const paiementId = identifiant(c.data, 'paiement_id');
    if (!paiementId) return refus('IDENTIFIANT_REQUIS', `${c.type} : paiement_id invalide`, 400);
    requete = requete.eq('id', paiementId);
  } else {
    requete = requete.order('cree_le', { ascending: false });
  }
  const { data: paiement, error } = await requete.limit(1).maybeSingle();
  if (error) throw new Error('lecture paiements_soignant impossible');
  if (!paiement) return nonJustifie(c.type);
  const [soignant, mission] = await Promise.all([
    lireSoignant(sb, c.destinataire), lireMission(sb, paiement.mission_id),
  ]);
  const montant = Number(paiement.montant_net);
  const du = paiement.montant_du_reference == null ? null : Number(paiement.montant_du_reference);
  return {
    ok: true,
    data: {
      soignant_prenom: soignant?.prenom || '',
      montant_formatte: montant.toFixed(2),
      ...(du == null ? {} : {
        montant_total_du_formatte: du.toFixed(2),
        solde_restant_formatte: Math.max(du - montant, 0).toFixed(2),
      }),
      methode: paiement.methode,
      methode_libelle: LIBELLES_METHODE_PAIEMENT[paiement.methode] || '',
      reference_virement: paiement.reference_virement || '',
      date_paiement: paiement.date_paiement || '',
      date_paiement_fr: dateSqlFr(paiement.date_paiement),
      // L'écran n'a jamais transmis le nom : l'e-mail dit « Votre établissement ».
      etablissement_nom: '',
      mission_intitule: mission?.intitule || '',
      deep_link: '/soignant/mes-gains',
    },
  };
}

async function missionPourSoignant(sb: Client, c: Contexte): Promise<ResultatRendu> {
  const missionId = identifiant(c.data, 'mission_id');
  if (!missionId) return refus('IDENTIFIANT_REQUIS', `${c.type} exige mission_id`, 400);
  const mission = await lireMission(sb, missionId);
  // Émis par l'établissement de la mission (ou un administrateur plateforme
  // vérifié), pour une mission encore ouverte.
  if (!mission || (!c.admin && mission.etablissement_id !== c.appelant) || mission.statut !== 'OUVERTE') {
    return nonJustifie(c.type);
  }
  if (c.type === 'MISSION_PROPOSEE') {
    const { data: proposition, error } = await sb.from('candidatures').select('id')
      .eq('mission_id', mission.id).eq('soignant_id', c.destinataire).eq('statut', 'PROPOSEE')
      .limit(1).maybeSingle();
    if (error) throw new Error('lecture candidatures impossible');
    if (!proposition) return nonJustifie(c.type);
  } else if (mission.est_urgente !== true) {
    // MISSION_URGENTE : l'écran n'alerte que pour une mission urgente.
    return nonJustifie(c.type);
  }
  const [soignant, etablissement] = await Promise.all([
    lireSoignant(sb, c.destinataire), lireEtablissement(sb, mission.etablissement_id),
  ]);
  if (!soignant) return nonJustifie(c.type);
  // MISSION_URGENTE : destinataire inscrit au pool d'urgence (fn_soignants_urgence).
  if (c.type === 'MISSION_URGENTE' && soignant.disponible_urgence !== true) return nonJustifie(c.type);
  const taux = mission.taux_horaire_base;
  return {
    ok: true,
    data: {
      prenom: soignant.prenom,
      mission: mission.intitule,
      etablissement: etablissement?.nom || (c.type === 'MISSION_PROPOSEE' ? 'Établissement Jolene' : ''),
      date: dateCourte(mission.debut_le),
      heure_debut: heure(mission.debut_le, ':'),
      heure_fin: heure(mission.fin_le, ':'),
      taux_horaire: taux == null ? '' : String(taux),
      mission_id: mission.id,
    },
  };
}

const REGLES: Readonly<Record<string, (sb: Client, c: Contexte) => Promise<ResultatRendu>>> = Object.freeze({
  MISSION_ACCEPTEE_SOIGNANT: missionAcceptee,
  MISSION_ACCEPTEE_ETABLISSEMENT: missionAcceptee,
  MISSION_TERMINEE: missionTerminee,
  CONTRAT_SIGNE: contratSigne,
  CONTRAT_TRAVAIL_DEPOSE: contratTravailDepose,
  PAIEMENT_SOIGNANT_DECLARE: paiementDeclare,
  MISSION_PROPOSEE: missionPourSoignant,
  MISSION_URGENTE: missionPourSoignant,
});

export const TYPES_RENDUS_PAR_LE_SERVEUR: ReadonlySet<string> = new Set(Object.keys(REGLES));

/**
 * Données d'un type ouvert aux clients, demandé par un jeton d'utilisateur.
 * Un type sans règle est refusé : ouvrir un type exige d'écrire sa règle ici.
 */
export async function donneesTenuesParLeServeur(sb: Client, c: Contexte): Promise<ResultatRendu> {
  const regle = REGLES[c.type];
  if (!regle) return refus('TYPE_SANS_RENDU_SERVEUR', `Type ${c.type} sans règle de rendu serveur`);
  if (!UUID.test(c.appelant) || !UUID.test(c.destinataire)) return nonJustifie(c.type);
  try {
    return await regle(sb, c);
  } catch (e) {
    console.error('[send-email] rendu serveur indisponible', c.type, e instanceof Error ? e.message : e);
    return refus('RENDU_SERVEUR_INDISPONIBLE', 'Vérification en base indisponible', 503);
  }
}
