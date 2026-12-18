// Schéma du dépôt tel qu'il était AVANT une migration, pour les bancs qui rejouent cette migration.
//
// supabase/schema/public.sql est re-baseliné après chaque déploiement : il contient alors les corps APRÈS migration,
// et le préflight de la migration (empreintes LIVE d'avant) refuse de la rejouer (PR #1204, 27/11/2026). Un banc qui
// prouve « LIVE avant → migration → post-condition » charge donc le dump d'une révision épinglée, antérieure à la
// migration : commit, blob git et SHA-256 vérifiés, jamais un fichier de travail. Les migrations restent celles du
// dépôt (fichiers immuables, appliqués en production).
//
// La CI clone en profondeur 1 : l'étape du banc récupère le commit épinglé (`git fetch --depth=1 origin <commit>`).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';

const CHEMIN = 'supabase/schema/public.sql';

/**
 * Dump avant #1198 et #1200 : re-baseline du 25/11/2026 après #1188 (#1193), dernière version de
 * supabase/schema/public.sql avant celle du 27/11/2026 qui intègre ces deux PR.
 */
export const DUMP_AVANT_REVUE_ET_SUPPRESSION = Object.freeze({
  commit: '739f3fcb4a97cbbc2fb8ec8734f74bd03f7a4a11',
  blob: '32bd710aeb7e03132c14a244d507e1655c7f8286',
  sha256: '6e2a0f85ec1ea1812bb31c72b662b69d11419a231e68649d74bd86a60bd2a2bf',
});

/**
 * Dump avant les migrations 20261128140000 et 20261128140100 (effacement des pièces à la suppression du compte
 * soignant) : re-baseline du 27/11/2026 après #1198 et #1200 (#1204).
 */
export const DUMP_AVANT_EFFACEMENT_PIECES = Object.freeze({
  commit: '1bfb14e8c3bf2ccf08a0d6164300a1acb067d2d9',
  blob: 'dc04e5dac3dbd7d63a22bc7c6f8b9ae06e28005b',
  sha256: '8ed217585fbbf50683fa87bd01c2c1aac9162cb3e796daf915e61488310f531c',
});

/**
 * Dump avant la migration 20261128150000 (B9, notifications et classement) : re-baseline du 27/11/2026 (#1204),
 * toujours le dump de main au 28/11/2026. Les migrations 20261128140000 et 20261128140100 (#1207), appliquées avant,
 * n'y figurent pas encore ; elles ne touchent aucun objet de la migration B9.
 */
export const DUMP_AVANT_B9_NOTIFICATIONS = Object.freeze({
  commit: '1bfb14e8c3bf2ccf08a0d6164300a1acb067d2d9',
  blob: 'dc04e5dac3dbd7d63a22bc7c6f8b9ae06e28005b',
  sha256: '8ed217585fbbf50683fa87bd01c2c1aac9162cb3e796daf915e61488310f531c',
});

/**
 * Dump avant la migration 20261210110000 (B9, écritures serveur des notifications : dépôt du contrat de travail et
 * relance de facture) : re-baseline du 28/11/2026 après #1206 et #1207 (#1209), toujours le dump de main au 10/12/2026.
 */
export const DUMP_AVANT_B9_ECRITURES_NOTIFICATIONS = Object.freeze({
  commit: '39bc9e6b1b31ea5d046ce68a8939eb566d9f288c',
  blob: 'f97e3b543b31d2011ec103d53e854e264f887690',
  sha256: 'de34f19e07433e19b85dd1afdd9194d147c04f0e043376faf1192b2ea375f235',
});

/**
 * Dump avant la migration 20261210210000 (commission d'une mission non terminée sans plafond générique) : même
 * re-baseline du 28/11/2026 (#1209), toujours le dump de main au 10/12/2026 ; ses corps des trois fonctions redéfinies
 * sont ceux relus en production le 10/12/2026.
 */
export const DUMP_AVANT_COMMISSION_PLAFOND = Object.freeze({
  commit: '39bc9e6b1b31ea5d046ce68a8939eb566d9f288c',
  blob: 'f97e3b543b31d2011ec103d53e854e264f887690',
  sha256: 'de34f19e07433e19b85dd1afdd9194d147c04f0e043376faf1192b2ea375f235',
});

/**
 * Dump avant la migration 20261212120000 (régime d'une mission rouverte remis à NULL) : re-baseline du 10/12/2026
 * (#1228), dump de main au 12/12/2026 (commit de base de la correction) ; ni la fonction ni les deux déclencheurs.
 */
export const DUMP_AVANT_REGIME_ROUVERTE = Object.freeze({
  commit: '9cd7096e6825f0c60c9259bd71da90929c9436a9',
  blob: 'b76df13a4d92fe74939990faddbca8ecd0bad8e3',
  sha256: '2e5d81250f0dc3984652b5033e5ab3b197d531a91f779d6e1f4dbbad24c48673',
});

/**
 * Dump avant la migration 20261214090000 (lot C des clés API : en-tête apikey des appels Base → Edge) : re-baseline du
 * 13/12/2026 après #1236 et #1239 (#1243), dump de main au 14/12/2026 ; ses corps des 24 fonctions redéfinies sont ceux
 * relus en production le 14/12/2026 (db/lot-c-cles-api/inventaire.json).
 */
export const DUMP_AVANT_LOT_C_CLES_API = Object.freeze({
  commit: 'ebba277b595eb13d3acc616fee996220cbdd3ede',
  blob: 'bfd1c7a505013dcdb35abaced7db8179f8684e96',
  sha256: '288bd9c9b8f019bb21033e9f63ea75a018bbc647d5ca40b22c197e1c9c2136b6',
});

/**
 * Dump avant la migration 20261215130000 (contrôles d'accès du détail du score et du type d'exclusion) : re-baseline
 * du 14/12/2026 après le lot C des clés API (#1256), toujours le dump de main au 15/12/2026 ; les deux corps y sont
 * ceux relus en production le 15/12/2026.
 */
export const DUMP_AVANT_CONTROLES_ACCES = Object.freeze({
  commit: 'adedd4c85ddfb9edf30d5b9aee520e7d416949e5',
  blob: '9ef44bb77e5c8bb0b68a998776680a1c4aaf846f',
  sha256: '6ea0d1e6c426e7a6e129adbf5733498e1215b6013ab942ee5222dbbeac63c41e',
});

/**
 * Dump avant la migration 20261217100000 (e-mail de la suspension automatique pour absences sans prévenir) :
 * re-baseline du 15/12/2026 après #1258 et #1259 (#1261), dump de main au 17/12/2026 ; le corps de
 * fn_trg_compteur_absences_sans_prevenir() y est celui de la migration 20261214090000 (lot C des clés API).
 */
export const DUMP_AVANT_EMAIL_SUSPENSION = Object.freeze({
  commit: 'acd2f19266b0536ce9f3e8e950f00059e335f218',
  blob: '789f8199f865f180b71e1508abb6590ebce63890',
  sha256: 'eddf2fd7bf008267af8b75ecbb0103c569164242880f9f3ec635ce648e38ff99',
});

/**
 * Dump avant la migration 20261217230000 (écritures réservées aux fonctions serveur) : re-baseline du 15/12/2026 après
 * #1258 et #1259 (#1261), toujours le dump de main au 17/12/2026 ; droits, politiques et déclencheurs des huit tables
 * y sont ceux relus en production le 17/12/2026.
 */
export const DUMP_AVANT_ECRITURES_DIRECTES = Object.freeze({
  commit: 'acd2f19266b0536ce9f3e8e950f00059e335f218',
  blob: '789f8199f865f180b71e1508abb6590ebce63890',
  sha256: 'eddf2fd7bf008267af8b75ecbb0103c569164242880f9f3ec635ce648e38ff99',
});

/**
 * Dump avant la migration 20261219090000 (modifications réservées aux fonctions serveur) : re-baseline du 15/12/2026
 * (#1261), toujours le dump de main au 17/12/2026 ; droits, politiques et déclencheurs de notations_missions,
 * paiements_soignant, scans_pointage, journaux_audit et candidatures y sont ceux relus en production le 17/12/2026.
 */
export const DUMP_AVANT_MODIFICATIONS_DIRECTES = Object.freeze({
  commit: 'acd2f19266b0536ce9f3e8e950f00059e335f218',
  blob: '789f8199f865f180b71e1508abb6590ebce63890',
  sha256: 'eddf2fd7bf008267af8b75ecbb0103c569164242880f9f3ec635ce648e38ff99',
});

/**
 * Dump avant la migration 20261220090000 (missions, contrats de travail, nouvelle proposition) : même révision que
 * DUMP_AVANT_EMAIL_SUSPENSION (dump de main au 17/12/2026, re-baseline #1261).
 */
export const DUMP_AVANT_MISSIONS_CONTRATS = Object.freeze({
  commit: 'acd2f19266b0536ce9f3e8e950f00059e335f218',
  blob: '789f8199f865f180b71e1508abb6590ebce63890',
  sha256: 'eddf2fd7bf008267af8b75ecbb0103c569164242880f9f3ec635ce648e38ff99',
});

/**
 * Dump avant la migration 20261221090000 (activation de l'établissement annoncée) : re-baseline du 15/12/2026 (#1261),
 * toujours le dump de main au 17/12/2026 ; 20261217100000, appliquée avant, ne touche aucun objet de cette migration.
 */
export const DUMP_AVANT_ACTIVATION_ETABLISSEMENT = Object.freeze({
  commit: 'acd2f19266b0536ce9f3e8e950f00059e335f218',
  blob: '789f8199f865f180b71e1508abb6590ebce63890',
  sha256: 'eddf2fd7bf008267af8b75ecbb0103c569164242880f9f3ec635ce648e38ff99',
});

/**
 * Dump avant la migration 20261218090000 (prospection : zones et textes) : re-baseline du 15/12/2026 (#1261), le dump
 * de main quand la migration a été écrite et rejouée par son banc. La re-baseline du 18/12/2026 y porte le corps de
 * public.fn_admin_growth_brouillon_decider redéfini par cette migration : son préflight refuserait de la rejouer.
 */
export const DUMP_AVANT_PROSPECTION_ZONES = Object.freeze({
  commit: 'acd2f19266b0536ce9f3e8e950f00059e335f218',
  blob: '789f8199f865f180b71e1508abb6590ebce63890',
  sha256: 'eddf2fd7bf008267af8b75ecbb0103c569164242880f9f3ec635ce648e38ff99',
});

const git = args => execFileSync('git', args, { cwd: RACINE, encoding: 'utf8', maxBuffer: 1 << 28,
  stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' } });

/**
 * Contenu vérifié du dump épinglé ; erreur explicite si le commit n'est pas dans le clone. `rev-parse --verify --quiet`
 * sort en 1, sans rien écrire, quand l'objet manque : seul ce cas est rapporté « commit absent ». git introuvable, dépôt
 * illisible ou autre statut sont nommés à part (revue B8 de #1204, mineur 2).
 */
export function dumpEpingle({ commit, blob, sha256 }, lire = git) {
  let objet;
  try {
    objet = lire(['rev-parse', '--verify', '--quiet', `${commit}:${CHEMIN}`]).trim();
  } catch (e) {
    if (e?.status === 1) {
      throw new Error(`Dump épinglé introuvable : commit ${commit} absent du clone. En CI : git fetch --no-tags --depth=1 origin ${commit}`);
    }
    if (e?.code === 'ENOENT') throw new Error('Dump épinglé illisible : git introuvable dans le PATH.');
    const detail = String(e?.stderr ?? e?.message ?? '').trim().split('\n')[0].slice(0, 200);
    throw new Error(`Dump épinglé illisible : git rev-parse a échoué (statut ${e?.status ?? 'inconnu'}${detail ? ` : ${detail}` : ''}).`);
  }
  if (objet !== blob) throw new Error(`Dump épinglé : blob ${objet} au lieu de ${blob} pour ${commit}:${CHEMIN}`);
  const contenu = lire(['cat-file', 'blob', blob]);
  const empreinte = createHash('sha256').update(contenu, 'utf8').digest('hex');
  if (empreinte !== sha256) throw new Error(`Dump épinglé : SHA-256 ${empreinte} au lieu de ${sha256}`);
  return contenu;
}

/**
 * Racine temporaire pour `charger(…, { racine })` : le dump épinglé, et un lien vers les migrations du dépôt.
 * `avantVersion` (horodatage à 14 chiffres) : seules les migrations antérieures y figurent, pour que le chargeur ne
 * rejoue pas d'avance les objets `private` des migrations que le banc applique lui-même ensuite.
 * Rendue avec `nettoyer()`.
 */
export function racineAvant(epingle, { lire = git, avantVersion = null } = {}) {
  const dossier = mkdtempSync(join(tmpdir(), 'jolene-schema-avant-'));
  try {
    mkdirSync(join(dossier, 'supabase/schema'), { recursive: true });
    writeFileSync(join(dossier, CHEMIN), dumpEpingle(epingle, lire));
    if (avantVersion === null) {
      symlinkSync(join(RACINE, 'supabase/migrations'), join(dossier, 'supabase/migrations'), 'dir');
    } else {
      if (!/^\d{14}$/.test(avantVersion)) throw new Error(`avantVersion : horodatage à 14 chiffres attendu (${avantVersion})`);
      mkdirSync(join(dossier, 'supabase/migrations'), { recursive: true });
      for (const f of readdirSync(join(RACINE, 'supabase/migrations')).filter(n => n.endsWith('.sql') && n.slice(0, 14) < avantVersion)) {
        symlinkSync(join(RACINE, 'supabase/migrations', f), join(dossier, 'supabase/migrations', f));
      }
    }
  } catch (e) {
    rmSync(dossier, { recursive: true, force: true });
    throw e;
  }
  return { racine: dossier, nettoyer: () => rmSync(dossier, { recursive: true, force: true }) };
}

/**
 * Corps (pg_proc.prosrc) de `schema.nom` dans un dump pg_dump (noms entre guillemets ; délimiteur `$$` ou `$_$`
 * quand le corps contient `$$`) ; null si absente.
 */
export function corpsDuDump(dump, schema, nom) {
  const i = dump.indexOf(`CREATE OR REPLACE FUNCTION "${schema}"."${nom}"(`);
  if (i < 0) return null;
  const suite = dump.slice(i);
  const ouverture = /\bAS\s+(\$[A-Za-z0-9_]*\$)/.exec(suite);
  if (!ouverture) return null;
  const debut = ouverture.index + ouverture[0].length;
  return suite.slice(debut, suite.indexOf(ouverture[1], debut));
}

export const md5 = texte => createHash('md5').update(texte, 'utf8').digest('hex');

/**
 * État du dump courant pour des fonctions redéfinies par une migration : tout LIVE d'avant (migration pas encore
 * re-baselinée) ou tout APRÈS (re-baseline fidèle) ; jamais un mélange ni une troisième version.
 */
export function etatDuDumpCourant(fonctions, dump = readFileSync(join(RACINE, CHEMIN), 'utf8')) {
  const lus = fonctions.map(({ schema, nom, avant, apres }) => {
    const corps = corpsDuDump(dump, schema, nom);
    const empreinte = corps === null ? null : md5(corps);
    return { fonction: `${schema}.${nom}`, empreinte, etat: empreinte === avant ? 'AVANT' : empreinte === apres ? 'APRES' : 'AUTRE' };
  });
  const etats = new Set(lus.map(l => l.etat));
  return { etat: etats.size === 1 ? [...etats][0] : 'MELANGE', fonctions: lus };
}
