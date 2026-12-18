// send-email : types ouverts aux clients, rendus par le serveur.
//
// Exécute le VRAI handler de supabase/functions/send-email/index.ts et le vrai
// ./rendu-serveur.ts (transpilés, imports fermés), avec les vrais modules de
// clés et d'appel de service. La base est une petite table en mémoire, Auth et
// le fournisseur d'e-mails sont simulés : aucun réseau.
//
// Règles : pour un jeton d'utilisateur, le couple appelant × type est vérifié
// par la relation lue en base, l'état en base doit correspondre à l'événement,
// et les valeurs affichées viennent de la base. La charge utile qu'envoie un
// écran publié aboutit au même e-mail qu'avant.
import * as commissionEmail from '../../../supabase/functions/_shared/commission-email';
import * as renduServeur from '../../../supabase/functions/send-email/rendu-serveur';
import * as activationEtablissement from '../../../supabase/functions/send-email/activation-etablissement';
import { formatParis } from '../../../src/lib/date-heure-paris';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { chargerAppelService, chargerClesSupabase } from '../../helpers/cles-supabase-modules.mjs';

const SOURCE = readFileSync('supabase/functions/send-email/index.ts', 'utf8');
const CODE = ts.transpileModule(SOURCE, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const uuid = (n: number) => '7e540000-0000-4000-8000-' + String(n).padStart(12, '0');
const ETAB = uuid(1);
const SOIGNANT = uuid(2);
const AUTRE = uuid(3);
const ADMIN = uuid(4);
// Comptes d'équipe : uid distincts de l'établissement (membres_etablissement).
const MEMBRE = uuid(5);
const LECTEUR = uuid(6);
const ANCIEN = uuid(7);
const MEMBRE_AILLEURS = uuid(8);
const ETAB_AILLEURS = uuid(9);
const M_ASSIGNEE = uuid(10);
const M_OUVERTE = uuid(11);
const M_AUTRE = uuid(12);
const C_SIGNE = uuid(20);
const C_PARTIEL = uuid(21);
// Valeur factice, assemblée pour ne pas ressembler à une vraie clé aux détecteurs de secrets.
const SECRET_ENV = 'simulation-' + 'cle-secrete-environnement';
const JETONS: Record<string, string> = {
  ['jeton-' + 'soignant']: SOIGNANT,
  ['jeton-' + 'etab']: ETAB,
  ['jeton-' + 'autre']: AUTRE,
  ['jeton-' + 'admin']: ADMIN,
  ['jeton-' + 'membre']: MEMBRE,
  ['jeton-' + 'lecteur']: LECTEUR,
  ['jeton-' + 'ancien']: ANCIEN,
  ['jeton-' + 'membre-ailleurs']: MEMBRE_AILLEURS,
};
const jeton = (id: string) => ({ Authorization: `Bearer ${Object.keys(JETONS).find(k => JETONS[k] === id)}` });
const SERVICE = { Authorization: `Bearer ${SECRET_ENV}` };

type Ligne = Record<string, any>;
type Base = Record<string, Ligne[]>;

function base(options: { paiementIlYa?: number } = {}): Base {
  const ilYa = (ms: number) => new Date(Date.now() - ms).toISOString();
  return {
    etablissements: [
      { id: ETAB, nom: 'Résidence du banc', email_contact: 'etab@example.invalid', groupe_sante_id: null, supprime_le: null },
      { id: ETAB_AILLEURS, nom: 'Autre résidence', email_contact: 'ailleurs@example.invalid', groupe_sante_id: null, supprime_le: null },
    ],
    membres_etablissement: [
      { user_id: MEMBRE, etablissement_id: ETAB, role: 'RH', actif: true },
      { user_id: LECTEUR, etablissement_id: ETAB, role: 'LECTURE_SEULE', actif: true },
      { user_id: ANCIEN, etablissement_id: ETAB, role: 'RH', actif: false },
      { user_id: MEMBRE_AILLEURS, etablissement_id: ETAB_AILLEURS, role: 'PROPRIETAIRE', actif: true },
    ],
    soignants: [
      { id: SOIGNANT, prenom: 'Camille', nom: 'Martin', profession: 'INFIRMIER', email: 'soignant@example.invalid', disponible_urgence: true },
      { id: AUTRE, prenom: 'Alex', nom: 'Durand', profession: 'AIDE_SOIGNANT', email: 'autre@example.invalid', disponible_urgence: false },
    ],
    missions: [
      { id: M_ASSIGNEE, intitule: 'Remplacement de jour', debut_le: '2026-03-16T06:30:00Z', fin_le: '2026-03-16T18:30:00Z',
        taux_horaire_base: 14.5, etablissement_id: ETAB, soignant_assigne_id: SOIGNANT, statut: 'ASSIGNEE' },
      { id: M_OUVERTE, intitule: 'Nuit en urgence', debut_le: '2026-03-20T19:00:00Z', fin_le: '2026-03-21T05:00:00Z',
        taux_horaire_base: 16, etablissement_id: ETAB, soignant_assigne_id: null, statut: 'OUVERTE', est_urgente: true },
      { id: M_AUTRE, intitule: 'Mission passée', debut_le: '2026-02-02T07:00:00Z', fin_le: '2026-02-02T15:00:00Z',
        taux_horaire_base: 13, etablissement_id: ETAB, soignant_assigne_id: AUTRE, statut: 'TERMINEE' },
    ],
    contrats_mission: [
      { id: C_SIGNE, mission_id: M_ASSIGNEE, soignant_id: SOIGNANT, etablissement_id: ETAB, signature_soignant: true, signature_etablissement: true },
      { id: C_PARTIEL, mission_id: M_AUTRE, soignant_id: AUTRE, etablissement_id: ETAB, signature_soignant: true, signature_etablissement: false },
    ],
    contrats_travail_missions: [{ id: uuid(30), mission_id: M_ASSIGNEE, soignant_id: SOIGNANT }],
    candidatures: [
      { id: uuid(40), mission_id: M_OUVERTE, soignant_id: SOIGNANT, statut: 'PROPOSEE' },
      { id: uuid(41), mission_id: M_OUVERTE, soignant_id: AUTRE, statut: 'EXPIREE' },
    ],
    paiements_soignant: [{
      id: uuid(50), mission_id: M_ASSIGNEE, soignant_id: SOIGNANT, etablissement_id: ETAB, statut: 'DECLARE',
      montant_net: 120.5, methode: 'VIREMENT', reference_virement: 'REF-BANC-01', date_paiement: '2026-03-14',
      montant_du_reference: 120.5, solde_restant: 0, cree_le: ilYa(options.paiementIlYa ?? 5 * 60_000),
    }],
    presences: [
      { id: uuid(60), mission_id: M_ASSIGNEE, soignant_id: SOIGNANT, pointage_arrivee_le: '2026-03-16T06:31:00Z', pointage_depart_le: '2026-03-16T18:29:00Z' },
      { id: uuid(61), mission_id: M_AUTRE, soignant_id: AUTRE, pointage_arrivee_le: '2026-02-02T07:00:00Z', pointage_depart_le: null },
    ],
    preferences_notifications: [],
    admins_groupe_sante: [],
  };
}

function banc(options: { paiementIlYa?: number; panne?: string } = {}) {
  const tables = base(options);
  const etat = { envois: [] as Array<{ to: string[]; subject: string; html: string }>, journal: [] as Ligne[], audit: [] as Ligne[], rpc: [] as Array<[string, Ligne]> };
  const env: Record<string, string> = {
    SUPABASE_URL: 'https://example.invalid',
    SUPABASE_SERVICE_ROLE_KEY: SECRET_ENV,
    SUPABASE_ANON_KEY: 'sb_publishable_simulation',
    RESEND_API_KEY: 'simulation-fournisseur',
  };

  // Requête PostgREST minimale sur les tables en mémoire.
  const requete = (table: string) => {
    const filtres: Array<(l: Ligne) => boolean> = [];
    let ou: string | null = null;
    let tri: string | null = null;
    let compte = false;
    const lignes = () => {
      let r = (tables[table] || []).filter(l => filtres.every(f => f(l)));
      if (tri) r = [...r].sort((a, b) => String(b[tri!]).localeCompare(String(a[tri!])));
      return r;
    };
    const panne = { data: null, error: { message: 'lecture simulée en échec' } };
    const resultat = () => {
      if (table === options.panne) return panne;
      if (ou) {
        // Contrôle de cible : mission liant l'appelant et le destinataire.
        const paires = [...ou.matchAll(/etablissement_id\.eq\.([^,)]+),soignant_assigne_id\.eq\.([^,)]+)/g)];
        const n = tables.missions.filter(m => paires.some(([, e, s]) => m.etablissement_id === e && m.soignant_assigne_id === s)).length;
        return { data: null, error: null, count: n };
      }
      const r = lignes();
      return compte ? { data: null, error: null, count: r.length } : { data: r, error: null };
    };
    const q: any = {
      select: (_c: string, o?: { count?: string }) => { compte = Boolean(o?.count); return q; },
      eq: (c: string, v: unknown) => { filtres.push(l => l[c] === v); return q; },
      in: (c: string, v: unknown[]) => { filtres.push(l => v.includes(l[c])); return q; },
      gte: (c: string, v: string) => { filtres.push(l => String(l[c]) >= v); return q; },
      not: (c: string, op: string, v: unknown) => {
        if (op !== 'is' || v !== null) throw new Error(`filtre not imprévu ${op}`);
        filtres.push(l => l[c] != null); return q;
      },
      or: (expr: string) => { ou = expr; return q; },
      order: (c: string) => { tri = c; return q; },
      limit: () => q,
      maybeSingle: async () => table === options.panne ? panne : ({ data: lignes()[0] ?? null, error: null }),
      single: async () => table === options.panne ? panne : ({ data: lignes()[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve().then(resultat).then(ok, ko),
      insert: async (l: Ligne) => {
        if (table === 'emails_envoyes') etat.journal.push(l);
        if (table === 'journaux_audit') etat.audit.push(l);
        return { error: null };
      },
      upsert: async (l: Ligne) => { if (table === 'emails_envoyes') etat.journal.push(l); return { error: null }; },
      update: () => q,
    };
    return q;
  };

  const client = {
    auth: {
      getUser: async (j: string) => JETONS[j]
        ? { data: { user: { id: JETONS[j], email: 'compte@example.invalid', app_metadata: { role: JETONS[j] === ADMIN ? 'ADMIN_PLATEFORME' : 'AUTRE' } } }, error: null }
        : { data: { user: null }, error: { message: 'jeton invalide' } },
      admin: { getUserById: async () => ({ data: { user: { email: 'admin@example.invalid' } }, error: null }) },
    },
    from: requete,
    rpc: async (nom: string, args: Ligne) => {
      etat.rpc.push([nom, args]);
      return nom === 'fn_reserver_envoi_email_idempotent' ? { data: { statut: 'RESERVE' }, error: null } : { data: null, error: null };
    },
  };

  const appelService = chargerAppelService({
    env: (nom: string) => env[nom],
    adminAuth: {
      verifyAdminOrServiceRole: async (req: Request) => (req.headers.get('Authorization') || '').endsWith('jeton-' + 'admin')
        ? { ok: true, isServiceRole: false, userId: ADMIN, userEmail: null }
        : { ok: false, status: 403, error: 'Admin requis' },
      verifyUserOrServiceRole: async () => ({ ok: false, status: 401, error: 'non utilisé' }),
    },
  });

  const modules: Record<string, unknown> = {
    'npm:@supabase/supabase-js@2.99.2': { createClient: () => client },
    '../_shared/commission-email.ts': commissionEmail,
    '../_shared/preferences-alertes-email.ts': { verifierPreferencesEvenementsEmail: async () => true },
    '../_shared/rate-limit.ts': { applyRateLimit: () => false, getClientIp: () => '127.0.0.1' },
    '../_shared/appel-service.ts': appelService,
    '../_shared/facturation-email-source.ts': { resolveFacturationEmailSource: async () => ({ ok: true, isTest: false }) },
    '../_shared/invoice-email-staging-test.ts': { admitStagingInvoiceEmail: async () => null },
    '../_shared/test-account.ts': {
      resolveOperationalTestAccount: async () => ({ ok: true, isTest: false }),
      resolveOperationalTestSource: async () => ({ ok: true, isTest: false }),
    },
    '../_shared/cles-supabase.ts': chargerClesSupabase((nom: string) => env[nom]),
    './rendu-serveur.ts': renduServeur,
    './activation-etablissement.ts': activationEtablissement,
  };

  let handler!: (req: Request) => Promise<Response>;
  runInNewContext(CODE, {
    exports: {}, Request, Response, TextEncoder, crypto: webcrypto, atob, btoa,
    console: { log() {}, warn() {}, error() {} },
    require: (nom: string) => {
      if (!(nom in modules)) throw new Error(`Import imprévu ${nom}`);
      return modules[nom];
    },
    Deno: { env: { get: (nom: string) => env[nom] }, serve: (h: typeof handler) => { handler = h; } },
    fetch: async (url: string, o: RequestInit) => {
      expect(url).toBe('https://api.resend.com/emails');
      etat.envois.push(JSON.parse(o.body as string));
      return Response.json({ id: 'envoi-simule' });
    },
  });

  const appeler = async (type: string, entetes: Record<string, string>, destinataire: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const r = await handler(new Request('https://example.invalid/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...entetes },
      body: JSON.stringify({ type, destinataire_id: destinataire, data, ...extra }),
    }));
    return { status: r.status, corps: await r.json() as Record<string, unknown> };
  };
  return { appeler, etat, tables, client };
}

// ── Charges utiles des écrans publiés (web et Android 1.0.8 à 1.0.10) ────────
// Construites comme les écrans les construisent, à partir des mêmes lignes.
const t = base();
const mA = t.missions[0];
const mO = t.missions[1];
const PUBLIEES: Record<string, { appelant: string; destinataire: string; data: Record<string, unknown>; ecran: string }> = {
  MISSION_ACCEPTEE_SOIGNANT: {
    ecran: 'DetailMissionSoignant.tsx', appelant: SOIGNANT, destinataire: SOIGNANT,
    data: { prenom: 'Camille', mission: mA.intitule, etablissement: 'Résidence du banc', date: formatParis(mA.debut_le, 'EEEE d MMMM yyyy'),
      heure_debut: formatParis(mA.debut_le, "HH'h'mm"), heure_fin: formatParis(mA.fin_le, "HH'h'mm"), taux_horaire: mA.taux_horaire_base, mission_id: M_ASSIGNEE },
  },
  MISSION_ACCEPTEE_ETABLISSEMENT: {
    ecran: 'DetailMissionSoignant.tsx', appelant: SOIGNANT, destinataire: ETAB,
    data: { soignant_nom: 'Camille Martin', profession: 'INFIRMIER', mission: mA.intitule, date: formatParis(mA.debut_le, 'EEEE d MMMM yyyy'), mission_id: M_ASSIGNEE },
  },
  MISSION_TERMINEE: {
    ecran: 'PresencesSoignant.tsx', appelant: SOIGNANT, destinataire: SOIGNANT,
    data: { prenom: 'Camille', mission: mA.intitule, etablissement: 'Résidence du banc', heures: 12, net: 160.4 },
  },
  CONTRAT_SIGNE: {
    ecran: 'ContratMission.tsx (copie à soi)', appelant: SOIGNANT, destinataire: SOIGNANT,
    data: { prenom: 'Camille', mission: mA.intitule, contrat_id: C_SIGNE },
  },
  CONTRAT_TRAVAIL_DEPOSE: {
    ecran: 'BlocContratTravailMission.tsx', appelant: ETAB, destinataire: SOIGNANT,
    data: { mission_id: M_ASSIGNEE, lien: `https://jolene.app/soignant/missions/${M_ASSIGNEE}` },
  },
  PAIEMENT_SOIGNANT_DECLARE: {
    ecran: 'FacturationEtablissement.tsx', appelant: ETAB, destinataire: SOIGNANT,
    data: { soignant_prenom: 'Camille', montant_formatte: '120.50', montant_total_du_formatte: '120.50', solde_restant_formatte: '0.00',
      methode: 'VIREMENT', methode_libelle: 'Virement bancaire', reference_virement: 'REF-BANC-01', date_paiement: '2026-03-14',
      date_paiement_fr: new Date('2026-03-14').toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' }), etablissement_nom: '',
      mission_intitule: mA.intitule, deep_link: '/soignant/mes-gains' },
  },
  MISSION_PROPOSEE: {
    ecran: 'PoolUrgenceEtablissement.tsx', appelant: ETAB, destinataire: SOIGNANT,
    data: { prenom: 'Camille', mission: mO.intitule, etablissement: 'Résidence du banc', date: formatParis(mO.debut_le, 'dd/MM/yyyy'),
      heure_debut: formatParis(mO.debut_le, 'HH:mm'), heure_fin: formatParis(mO.fin_le, 'HH:mm'), taux_horaire: String(mO.taux_horaire_base), mission_id: M_OUVERTE },
  },
  MISSION_URGENTE: {
    ecran: 'DetailMission.tsx', appelant: ETAB, destinataire: SOIGNANT,
    data: { prenom: 'Camille', mission: mO.intitule, etablissement: 'Résidence du banc', date: formatParis(mO.debut_le, 'dd/MM/yyyy'),
      heure_debut: formatParis(mO.debut_le, 'HH:mm'), heure_fin: formatParis(mO.fin_le, 'HH:mm'), taux_horaire: String(mO.taux_horaire_base), mission_id: M_OUVERTE },
  },
};

const liste = (nom: string): string[] => {
  const debut = SOURCE.indexOf(`const ${nom} = new Set([`);
  return [...SOURCE.slice(debut, SOURCE.indexOf(']);', debut)).matchAll(/'([A-Z0-9_]+)'/g)].map(m => m[1]);
};

describe('send-email : rendu serveur — charges utiles publiées', () => {
  it('chaque type ouvert aux clients a une règle de rendu et une charge utile publiée au banc', () => {
    const ouverts = liste('TYPES_OUVERTS_AUX_CLIENTS').sort();
    expect([...renduServeur.TYPES_RENDUS_PAR_LE_SERVEUR].sort()).toEqual(ouverts);
    expect(Object.keys(PUBLIEES).sort()).toEqual(ouverts);
  });

  it.each(Object.keys(PUBLIEES))('%s : la charge utile de l\'écran aboutit au même e-mail que son rendu direct', async type => {
    const p = PUBLIEES[type];
    const { appeler, etat } = banc();
    const direct = await appeler(type, SERVICE, p.destinataire, p.data);
    expect(direct.status).toBe(200);
    const parUtilisateur = await appeler(type, jeton(p.appelant), p.destinataire, p.data);
    expect(parUtilisateur.status).toBe(200);
    expect(etat.envois).toHaveLength(2);
    const [a, b] = etat.envois;
    expect(b.to).toEqual(a.to);
    expect(b.subject).toBe(a.subject);
    expect(b.html).toBe(a.html);
  });

  it('CONTRAT_SIGNE : copie à l\'établissement envoyée par le soignant, même e-mail', async () => {
    const { appeler, etat } = banc();
    const data = { mission: mA.intitule, contrat_id: C_SIGNE };
    expect((await appeler('CONTRAT_SIGNE', SERVICE, ETAB, data)).status).toBe(200);
    expect((await appeler('CONTRAT_SIGNE', jeton(SOIGNANT), ETAB, data)).status).toBe(200);
    expect(etat.envois[1].html).toBe(etat.envois[0].html);
  });

  it('les libellés de méthode de paiement sont ceux de l\'écran de déclaration', () => {
    const ecran = readFileSync('src/pages/FacturationEtablissement.tsx', 'utf8');
    const bloc = /const METHODE_LABELS[^=]*=\s*\{([\s\S]*?)\};/.exec(ecran)![1];
    const libelles = Object.fromEntries([...bloc.matchAll(/([A-Z_]+):\s*'((?:[^'\\]|\\.)*)'/g)].map(([, k, v]) => [k, v.replace(/\\'/g, '\'')]));
    expect(renduServeur.LIBELLES_METHODE_PAIEMENT).toEqual(libelles);
  });
});

describe('send-email : rendu serveur — valeurs tenues par la base', () => {
  const INVENTE = 'Valeur ' + 'inventée';
  it.each(Object.keys(PUBLIEES).filter(t => t !== 'MISSION_TERMINEE'))('%s : les valeurs d\'affichage fournies sont ignorées', async type => {
    const p = PUBLIEES[type];
    const { appeler, etat } = banc();
    const data = Object.fromEntries(Object.entries(p.data).map(([k, v]) => [k, /_id$/.test(k) ? v : INVENTE]));
    data.montant_formatte = '9999.00';
    const r = await appeler(type, jeton(p.appelant), p.destinataire, data);
    expect(r.status).toBe(200);
    expect(etat.envois[0].subject + etat.envois[0].html).not.toContain(INVENTE);
    expect(etat.envois[0].subject + etat.envois[0].html).not.toContain('9999');
  });

  it('PAIEMENT_SOIGNANT_DECLARE : montant, méthode et date lus dans la déclaration', async () => {
    const { appeler, etat } = banc();
    await appeler('PAIEMENT_SOIGNANT_DECLARE', jeton(ETAB), SOIGNANT, { montant_formatte: '1.00' });
    expect(etat.envois[0].subject).toContain('120.50');
    expect(etat.envois[0].html).toContain('Virement bancaire');
    expect(etat.envois[0].html).toContain('14/03/2026');
    expect(etat.envois[0].html).toContain('REF-BANC-01');
  });

  it.each(Object.keys(PUBLIEES))('%s : journal emails_envoyes identique à celui du rendu direct', async type => {
    const p = PUBLIEES[type];
    const { appeler, etat } = banc();
    await appeler(type, SERVICE, p.destinataire, p.data);
    await appeler(type, jeton(p.appelant), p.destinataire, p.data);
    expect(etat.journal).toHaveLength(2);
    expect(etat.journal[1]).toEqual(etat.journal[0]);
  });
});

describe('send-email : rendu serveur — appelant × type et état en base', () => {
  const refuse = async (type: string, appelant: string, destinataire: string, data: Record<string, unknown>, code = 'ENVOI_NON_JUSTIFIE', b = banc()) => {
    const r = await b.appeler(type, jeton(appelant), destinataire, data);
    expect(r.corps.code).toBe(code);
    expect(b.etat.envois).toEqual([]);
  };

  it('MISSION_ACCEPTEE_SOIGNANT : vers le soignant assigné seulement, émis par lui', async () => {
    await refuse('MISSION_ACCEPTEE_SOIGNANT', ETAB, SOIGNANT, { mission_id: M_ASSIGNEE });
    await refuse('MISSION_ACCEPTEE_SOIGNANT', AUTRE, AUTRE, { mission_id: M_ASSIGNEE });
    await refuse('MISSION_ACCEPTEE_SOIGNANT', SOIGNANT, ETAB, { mission_id: M_ASSIGNEE });
  });

  it('MISSION_ACCEPTEE_ETABLISSEMENT : émis par le soignant assigné, vers l\'établissement de la mission', async () => {
    await refuse('MISSION_ACCEPTEE_ETABLISSEMENT', AUTRE, ETAB, { mission_id: M_ASSIGNEE });
    await refuse('MISSION_ACCEPTEE_ETABLISSEMENT', SOIGNANT, ETAB, { mission_id: M_OUVERTE });
    await refuse('MISSION_ACCEPTEE_ETABLISSEMENT', SOIGNANT, SOIGNANT, { mission_id: M_ASSIGNEE });
  });

  it('MISSION_ACCEPTEE_* : mission dont l\'attribution est close refusée', async () => {
    const b = banc();
    b.tables.missions[0].statut = 'ANNULEE_PAR_SOIGNANT';
    await refuse('MISSION_ACCEPTEE_ETABLISSEMENT', SOIGNANT, ETAB, { mission_id: M_ASSIGNEE }, 'ENVOI_NON_JUSTIFIE', b);
  });

  it('MISSION_TERMINEE : vers le soignant appelant seulement', async () => {
    await refuse('MISSION_TERMINEE', SOIGNANT, ETAB, PUBLIEES.MISSION_TERMINEE.data);
    await refuse('MISSION_TERMINEE', ETAB, SOIGNANT, PUBLIEES.MISSION_TERMINEE.data);
  });

  it('CONTRAT_SIGNE : contrat signé des deux parties, entre ses signataires', async () => {
    await refuse('CONTRAT_SIGNE', AUTRE, ETAB, { contrat_id: C_PARTIEL });
    await refuse('CONTRAT_SIGNE', AUTRE, ETAB, { contrat_id: C_SIGNE });
  });

  it('CONTRAT_TRAVAIL_DEPOSE : émis par l\'établissement, contrat déposé pour le soignant assigné', async () => {
    await refuse('CONTRAT_TRAVAIL_DEPOSE', SOIGNANT, ETAB, { mission_id: M_ASSIGNEE });
    await refuse('CONTRAT_TRAVAIL_DEPOSE', ETAB, AUTRE, { mission_id: M_AUTRE });
    await refuse('CONTRAT_TRAVAIL_DEPOSE', SOIGNANT, SOIGNANT, { mission_id: M_ASSIGNEE });
  });

  it('PAIEMENT_SOIGNANT_DECLARE : déclaration récente de l\'établissement appelant pour ce soignant', async () => {
    await refuse('PAIEMENT_SOIGNANT_DECLARE', SOIGNANT, ETAB, PUBLIEES.PAIEMENT_SOIGNANT_DECLARE.data);
    await refuse('PAIEMENT_SOIGNANT_DECLARE', ETAB, AUTRE, PUBLIEES.PAIEMENT_SOIGNANT_DECLARE.data);
    await refuse('PAIEMENT_SOIGNANT_DECLARE', SOIGNANT, SOIGNANT, PUBLIEES.PAIEMENT_SOIGNANT_DECLARE.data);
    await refuse('PAIEMENT_SOIGNANT_DECLARE', ETAB, SOIGNANT, PUBLIEES.PAIEMENT_SOIGNANT_DECLARE.data, 'ENVOI_NON_JUSTIFIE',
      banc({ paiementIlYa: renduServeur.FENETRE_DECLARATION_PAIEMENT_MS + 60_000 }));
  });

  it('MISSION_PROPOSEE : proposition en cours pour ce soignant, sur une mission ouverte de l\'appelant', async () => {
    await refuse('MISSION_PROPOSEE', ETAB, AUTRE, { mission_id: M_OUVERTE });
    await refuse('MISSION_PROPOSEE', SOIGNANT, SOIGNANT, { mission_id: M_OUVERTE });
  });

  it('MISSION_URGENTE : mission encore ouverte, de l\'établissement appelant', async () => {
    await refuse('MISSION_URGENTE', ETAB, SOIGNANT, { mission_id: M_ASSIGNEE });
    await refuse('MISSION_URGENTE', SOIGNANT, SOIGNANT, { mission_id: M_OUVERTE });
  });

  it('CONTRAT_SIGNE : copie à soi d\'un membre d\'équipe habilité aux contrats de l\'établissement', async () => {
    const { appeler, etat } = banc();
    const r = await appeler('CONTRAT_SIGNE', jeton(MEMBRE), MEMBRE, { prenom: 'Sacha', mission: 'Autre', contrat_id: C_SIGNE });
    expect(r.status).toBe(200);
    expect(etat.envois).toHaveLength(1);
    expect(etat.envois[0].subject).toContain(mA.intitule);
    expect(etat.envois[0].html).toContain('Sacha');
  });

  it('CONTRAT_SIGNE : membre sans permission, inactif, d\'un autre établissement ou d\'un établissement supprimé refusé', async () => {
    await refuse('CONTRAT_SIGNE', LECTEUR, LECTEUR, { contrat_id: C_SIGNE });
    await refuse('CONTRAT_SIGNE', ANCIEN, ANCIEN, { contrat_id: C_SIGNE });
    await refuse('CONTRAT_SIGNE', MEMBRE_AILLEURS, MEMBRE_AILLEURS, { contrat_id: C_SIGNE });
    await refuse('CONTRAT_SIGNE', MEMBRE, MEMBRE, { contrat_id: C_PARTIEL });
    const b = banc();
    b.tables.etablissements[0].supprime_le = '2026-01-01T00:00:00Z';
    await refuse('CONTRAT_SIGNE', MEMBRE, MEMBRE, { contrat_id: C_SIGNE }, 'ENVOI_NON_JUSTIFIE', b);
  });

  it('CONTRAT_SIGNE : un membre d\'équipe ne reçoit que sa propre copie (règle du module)', async () => {
    const { client } = banc();
    for (const destinataire of [SOIGNANT, ETAB]) {
      const r = await renduServeur.donneesTenuesParLeServeur(client, {
        type: 'CONTRAT_SIGNE', appelant: MEMBRE, destinataire, admin: false, data: { contrat_id: C_SIGNE },
      });
      expect(r).toMatchObject({ ok: false, code: 'ENVOI_NON_JUSTIFIE' });
    }
  });

  it('lecture en base en échec : refus 503, aucun envoi', async () => {
    for (const [type, appelant, destinataire, data, panne] of [
      ['CONTRAT_TRAVAIL_DEPOSE', ETAB, SOIGNANT, { mission_id: M_ASSIGNEE }, 'contrats_travail_missions'],
      ['CONTRAT_SIGNE', SOIGNANT, SOIGNANT, { contrat_id: C_SIGNE }, 'contrats_mission'],
      ['CONTRAT_SIGNE', MEMBRE, MEMBRE, { contrat_id: C_SIGNE }, 'membres_etablissement'],
    ] as const) {
      const b = banc({ panne });
      const r = await b.appeler(type, jeton(appelant), destinataire, data);
      expect(r.status).toBe(503);
      expect(r.corps.code).toBe('RENDU_SERVEUR_INDISPONIBLE');
      expect(b.etat.envois).toEqual([]);
    }
  });

  it.each(['MISSION_ACCEPTEE_SOIGNANT', 'CONTRAT_SIGNE', 'CONTRAT_TRAVAIL_DEPOSE', 'MISSION_URGENTE'])(
    '%s : identifiant absent ou invalide refusé', async type => {
      await refuse(type, type === 'CONTRAT_TRAVAIL_DEPOSE' || type === 'MISSION_URGENTE' ? ETAB : SOIGNANT, SOIGNANT,
        { mission_id: 'a/b', contrat_id: 'x' }, 'IDENTIFIANT_REQUIS');
    });
});

describe('send-email : rendu serveur — administrateur plateforme', () => {
  it('envoi d\'essai à soi-même : données fournies conservées', async () => {
    const { appeler, etat } = banc();
    const r = await appeler('MISSION_ACCEPTEE_SOIGNANT', jeton(ADMIN), ADMIN, { prenom: '[TEST] Marie', mission: '[TEST] Mission' });
    expect(r.status).toBe(200);
    expect(etat.envois[0].subject).toContain('[TEST] Mission');
  });

  it('MISSION_PROPOSEE depuis le pool d\'administration : rendu serveur', async () => {
    const { appeler, etat } = banc();
    const r = await appeler('MISSION_PROPOSEE', jeton(ADMIN), SOIGNANT, { mission_id: M_OUVERTE, mission: 'Autre' });
    expect(r.status).toBe(200);
    expect(etat.envois[0].subject).toContain(mO.intitule);
  });

  it('MISSION_URGENTE depuis le détail de mission d\'administration : rendu serveur', async () => {
    const { appeler, etat } = banc();
    const r = await appeler('MISSION_URGENTE', jeton(ADMIN), SOIGNANT, { mission_id: M_OUVERTE, mission: 'Autre' });
    expect(r.status).toBe(200);
    expect(etat.envois[0].subject).toContain(mO.intitule);
  });

  it('CONTRAT_TRAVAIL_DEPOSE depuis /admin/missions/:id : vers le soignant assigné, contrat déposé', async () => {
    const { appeler, etat } = banc();
    const r = await appeler('CONTRAT_TRAVAIL_DEPOSE', jeton(ADMIN), SOIGNANT, { mission_id: M_ASSIGNEE });
    expect(r.status).toBe(200);
    expect(etat.envois).toHaveLength(1);
  });

  it('CONTRAT_TRAVAIL_DEPOSE par un administrateur : soignant non assigné ou contrat absent refusé', async () => {
    const refuseAdmin = async (destinataire: string, missionId: string, b = banc()) => {
      const r = await b.appeler('CONTRAT_TRAVAIL_DEPOSE', jeton(ADMIN), destinataire, { mission_id: missionId });
      expect(r.corps.code).toBe('ENVOI_NON_JUSTIFIE');
      expect(b.etat.envois).toEqual([]);
    };
    // Dépôt resté au nom d'un ancien soignant de la mission.
    const reattribuee = banc();
    reattribuee.tables.contrats_travail_missions.push({ id: uuid(31), mission_id: M_ASSIGNEE, soignant_id: AUTRE });
    await refuseAdmin(AUTRE, M_ASSIGNEE, reattribuee);
    await refuseAdmin(SOIGNANT, M_OUVERTE);
    const sansDepot = banc();
    sansDepot.tables.contrats_travail_missions = [];
    await refuseAdmin(SOIGNANT, M_ASSIGNEE, sansDepot);
  });

  it('type côté soignant vers un tiers : refusé', async () => {
    const { appeler, etat } = banc();
    const r = await appeler('MISSION_ACCEPTEE_ETABLISSEMENT', jeton(ADMIN), ETAB, { mission_id: M_ASSIGNEE });
    expect(r.corps.code).toBe('ENVOI_NON_JUSTIFIE');
    expect(etat.envois).toEqual([]);
  });
});

describe('send-email : clé d\'idempotence réservée au service et aux administrateurs vérifiés', () => {
  const cle = 'banc-' + 'idempotence-0001';
  const reservations = (etat: { rpc: Array<[string, Ligne]> }) =>
    etat.rpc.filter(([nom]) => nom === 'fn_reserver_envoi_email_idempotent');

  it('appel de service : clé réservée, envoi et journal portent la clé', async () => {
    const { appeler, etat } = banc();
    const p = PUBLIEES.CONTRAT_TRAVAIL_DEPOSE;
    const r = await appeler('CONTRAT_TRAVAIL_DEPOSE', SERVICE, p.destinataire, p.data, { idempotency_key: cle });
    expect(r.status).toBe(200);
    expect(reservations(etat).map(([, a]) => a.p_idempotency_key)).toEqual([cle]);
    expect(etat.envois).toHaveLength(1);
    expect(etat.journal.map(l => l.idempotency_key)).toEqual([cle]);
  });

  it('administrateur plateforme vérifié (envoi d\'essai à soi) : clé réservée', async () => {
    const { appeler, etat } = banc();
    const r = await appeler('MISSION_ACCEPTEE_SOIGNANT', jeton(ADMIN), ADMIN, { prenom: '[TEST] Marie', mission: '[TEST] Mission' },
      { idempotency_key: cle });
    expect(r.status).toBe(200);
    expect(reservations(etat)).toHaveLength(1);
    expect(etat.envois).toHaveLength(1);
  });

  it.each([
    ['soignant', 'MISSION_TERMINEE', SOIGNANT, SOIGNANT, PUBLIEES.MISSION_TERMINEE.data],
    ['établissement', 'CONTRAT_TRAVAIL_DEPOSE', ETAB, SOIGNANT, PUBLIEES.CONTRAT_TRAVAIL_DEPOSE.data],
  ] as const)('jeton de %s avec une clé : 400 nommé, ni réservation, ni envoi, ni journal', async (_r, type, appelant, destinataire, data) => {
    const { appeler, etat } = banc();
    const r = await appeler(type, jeton(appelant), destinataire, data, { idempotency_key: cle });
    expect(r.status).toBe(400);
    expect(r.corps.code).toBe('IDEMPOTENCY_KEY_RESERVEE_SERVICE');
    expect(etat.rpc).toEqual([]);
    expect(etat.envois).toEqual([]);
    expect(etat.journal).toEqual([]);
  });

  it('envoi d\'un jeton d\'utilisateur sans clé : inchangé, aucune réservation, journal sans clé', async () => {
    const { appeler, etat } = banc();
    const p = PUBLIEES.MISSION_TERMINEE;
    const r = await appeler('MISSION_TERMINEE', jeton(SOIGNANT), SOIGNANT, p.data);
    expect(r.status).toBe(200);
    expect(reservations(etat)).toEqual([]);
    expect(etat.envois).toHaveLength(1);
    expect(etat.journal).toHaveLength(1);
    expect(etat.journal[0].idempotency_key).toBeNull();
  });
});

// ── Identifiants transmis par le front de main (après Android 1.0.10) ───────
describe('send-email : identifiants transmis par le front, contrôle précis', () => {
  const refuse = async (type: string, appelant: string, destinataire: string, data: Record<string, unknown>, code = 'ENVOI_NON_JUSTIFIE', b = banc()) => {
    const r = await b.appeler(type, jeton(appelant), destinataire, data);
    expect(r.corps.code).toBe(code);
    expect(b.etat.envois).toEqual([]);
  };
  const P_SOIGNANT = uuid(50);

  it('les écrans de main transmettent mission_id (fin de mission) et paiement_id (déclaration)', () => {
    const presences = readFileSync('src/pages/PresencesSoignant.tsx', 'utf8');
    const debut = presences.indexOf("type: 'MISSION_TERMINEE'");
    expect(presences.slice(debut, presences.indexOf('destinataire_id: user.id', debut))).toContain('mission_id: missionId');
    const facturation = readFileSync('src/pages/FacturationEtablissement.tsx', 'utf8');
    const debutP = facturation.indexOf("type: 'PAIEMENT_SOIGNANT_DECLARE'");
    expect(facturation.slice(debutP, facturation.indexOf('if (erreurEmail', debutP))).toContain('paiement_id: res.paiement_id');
  });

  it.each([
    ['MISSION_TERMINEE', { mission_id: M_ASSIGNEE }],
    ['PAIEMENT_SOIGNANT_DECLARE', { paiement_id: P_SOIGNANT }],
  ] as const)('%s : avec l\'identifiant, même e-mail et même journal qu\'avec la charge utile publiée', async (type, ajout) => {
    const p = PUBLIEES[type];
    const { appeler, etat } = banc();
    expect((await appeler(type, jeton(p.appelant), p.destinataire, p.data)).status).toBe(200);
    expect((await appeler(type, jeton(p.appelant), p.destinataire, { ...p.data, ...ajout })).status).toBe(200);
    expect(etat.envois).toHaveLength(2);
    expect(etat.envois[1].subject).toBe(etat.envois[0].subject);
    expect(etat.envois[1].html).toBe(etat.envois[0].html);
    expect(etat.journal[1]).toEqual(etat.journal[0]);
  });

  it('MISSION_TERMINEE avec mission_id : mission, établissement et prénom lus en base', async () => {
    const { appeler, etat } = banc();
    const INVENTE = 'Valeur ' + 'inventée';
    const r = await appeler('MISSION_TERMINEE', jeton(SOIGNANT), SOIGNANT,
      { ...PUBLIEES.MISSION_TERMINEE.data, prenom: INVENTE, mission: INVENTE, etablissement: INVENTE, mission_id: M_ASSIGNEE });
    expect(r.status).toBe(200);
    expect(etat.envois[0].subject + etat.envois[0].html).not.toContain(INVENTE);
    expect(etat.envois[0].subject + etat.envois[0].html).toContain(mA.intitule);
  });

  it('MISSION_TERMINEE avec mission_id : mission de l\'appelant dont il a pointé le départ', async () => {
    const data = PUBLIEES.MISSION_TERMINEE.data;
    await refuse('MISSION_TERMINEE', SOIGNANT, SOIGNANT, { ...data, mission_id: 'a/b' }, 'IDENTIFIANT_REQUIS');
    await refuse('MISSION_TERMINEE', SOIGNANT, SOIGNANT, { ...data, mission_id: uuid(99) });
    // Mission de l'appelant, départ non pointé.
    await refuse('MISSION_TERMINEE', AUTRE, AUTRE, { ...data, mission_id: M_AUTRE });
    // Mission attribuée à un autre soignant que l'appelant.
    await refuse('MISSION_TERMINEE', AUTRE, AUTRE, { ...data, mission_id: M_ASSIGNEE });
    const sansDepart = banc();
    sansDepart.tables.presences[0].pointage_depart_le = null;
    await refuse('MISSION_TERMINEE', SOIGNANT, SOIGNANT, { ...data, mission_id: M_ASSIGNEE }, 'ENVOI_NON_JUSTIFIE', sansDepart);
    // Départ pointé par un autre compte sur la mission de l'appelant.
    const departAutre = banc();
    departAutre.tables.presences[0].soignant_id = AUTRE;
    await refuse('MISSION_TERMINEE', SOIGNANT, SOIGNANT, { ...data, mission_id: M_ASSIGNEE }, 'ENVOI_NON_JUSTIFIE', departAutre);
    // Départ pointé par un ancien soignant de la mission, réattribuée depuis.
    const reattribuee = banc();
    reattribuee.tables.presences.push({ id: uuid(62), mission_id: M_ASSIGNEE, soignant_id: AUTRE, pointage_depart_le: '2026-03-16T10:00:00Z' });
    await refuse('MISSION_TERMINEE', AUTRE, AUTRE, { ...data, mission_id: M_ASSIGNEE }, 'ENVOI_NON_JUSTIFIE', reattribuee);
    // Toujours vers l'appelant lui-même.
    await refuse('MISSION_TERMINEE', SOIGNANT, ETAB, { ...data, mission_id: M_ASSIGNEE });
  });

  it('PAIEMENT_SOIGNANT_DECLARE avec paiement_id : la déclaration désignée parmi celles de la fenêtre', async () => {
    const b = banc();
    b.tables.paiements_soignant.push({
      ...b.tables.paiements_soignant[0], id: uuid(51), montant_net: 80, reference_virement: 'REF-BANC-02', cree_le: new Date().toISOString(),
    });
    // Sans identifiant : la plus récente dans la fenêtre.
    expect((await b.appeler('PAIEMENT_SOIGNANT_DECLARE', jeton(ETAB), SOIGNANT, {})).status).toBe(200);
    expect(b.etat.envois[0].html).toContain('REF-BANC-02');
    // Avec identifiant : la déclaration désignée, même si une autre est plus récente.
    expect((await b.appeler('PAIEMENT_SOIGNANT_DECLARE', jeton(ETAB), SOIGNANT, { paiement_id: P_SOIGNANT })).status).toBe(200);
    expect(b.etat.envois[1].html).toContain('REF-BANC-01');
    expect(b.etat.envois[1].subject).toContain('120.50');
  });

  it('PAIEMENT_SOIGNANT_DECLARE : déclaration hors fenêtre refusée, avec et sans identifiant', async () => {
    const ancienne = () => banc({ paiementIlYa: renduServeur.FENETRE_DECLARATION_PAIEMENT_MS + 60_000 });
    await refuse('PAIEMENT_SOIGNANT_DECLARE', ETAB, SOIGNANT, {}, 'ENVOI_NON_JUSTIFIE', ancienne());
    await refuse('PAIEMENT_SOIGNANT_DECLARE', ETAB, SOIGNANT, { paiement_id: P_SOIGNANT }, 'ENVOI_NON_JUSTIFIE', ancienne());
  });

  it.each([
    ['MISSION_TERMINEE', SOIGNANT, SOIGNANT, 'mission_id'],
    ['PAIEMENT_SOIGNANT_DECLARE', ETAB, SOIGNANT, 'paiement_id'],
  ] as const)('%s : identifiant null, tableau ou nombre refusé (400)', async (type, appelant, destinataire, cle) => {
    for (const valeur of [null, [P_SOIGNANT], 42]) {
      await refuse(type, appelant, destinataire, { ...PUBLIEES[type].data, [cle]: valeur }, 'IDENTIFIANT_REQUIS');
    }
  });

  it('PAIEMENT_SOIGNANT_DECLARE avec paiement_id : déclaration DECLARE de l\'appelant pour ce soignant', async () => {
    await refuse('PAIEMENT_SOIGNANT_DECLARE', ETAB, SOIGNANT, { paiement_id: 'x' }, 'IDENTIFIANT_REQUIS');
    await refuse('PAIEMENT_SOIGNANT_DECLARE', ETAB, SOIGNANT, { paiement_id: uuid(98) });
    const confirme = banc();
    confirme.tables.paiements_soignant[0].statut = 'CONFIRME';
    await refuse('PAIEMENT_SOIGNANT_DECLARE', ETAB, SOIGNANT, { paiement_id: P_SOIGNANT }, 'ENVOI_NON_JUSTIFIE', confirme);
    // Déclaration d'un autre soignant, désignée vers celui-ci.
    const autre = banc();
    autre.tables.paiements_soignant.push({ ...autre.tables.paiements_soignant[0], id: uuid(52), soignant_id: AUTRE, mission_id: M_AUTRE });
    await refuse('PAIEMENT_SOIGNANT_DECLARE', ETAB, SOIGNANT, { paiement_id: uuid(52) }, 'ENVOI_NON_JUSTIFIE', autre);
    // Déclaration d'un autre établissement.
    const ailleurs = banc();
    ailleurs.tables.paiements_soignant[0].etablissement_id = ETAB_AILLEURS;
    await refuse('PAIEMENT_SOIGNANT_DECLARE', ETAB, SOIGNANT, { paiement_id: P_SOIGNANT }, 'ENVOI_NON_JUSTIFIE', ailleurs);
  });

  it('MISSION_URGENTE : mission marquée urgente, destinataire inscrit au pool d\'urgence', async () => {
    const data = { mission_id: M_OUVERTE };
    const nonUrgente = banc();
    nonUrgente.tables.missions[1].est_urgente = false;
    await refuse('MISSION_URGENTE', ETAB, SOIGNANT, data, 'ENVOI_NON_JUSTIFIE', nonUrgente);
    const pourvue = banc();
    pourvue.tables.missions[1].statut = 'ASSIGNEE';
    await refuse('MISSION_URGENTE', ETAB, SOIGNANT, data, 'ENVOI_NON_JUSTIFIE', pourvue);
    const horsPool = banc();
    horsPool.tables.soignants[0].disponible_urgence = false;
    await refuse('MISSION_URGENTE', ETAB, SOIGNANT, data, 'ENVOI_NON_JUSTIFIE', horsPool);
    // Même règle depuis l'administration.
    const r = await horsPool.appeler('MISSION_URGENTE', jeton(ADMIN), SOIGNANT, data);
    expect(r.corps.code).toBe('ENVOI_NON_JUSTIFIE');
    // La proposition nominative n'exige ni l'un ni l'autre.
    const p = await nonUrgente.appeler('MISSION_PROPOSEE', jeton(ETAB), SOIGNANT, data);
    expect(p.status).toBe(200);
    const proposeHorsPool = await horsPool.appeler('MISSION_PROPOSEE', jeton(ETAB), SOIGNANT, data);
    expect(proposeHorsPool.status).toBe(200);
  });

  it.each(['PROPRIETAIRE', 'ADMIN_GROUPE', 'RH'])('CONTRAT_SIGNE : copie à soi d\'un membre %s (permission contrats)', async role => {
    const b = banc();
    b.tables.membres_etablissement[0].role = role;
    const r = await b.appeler('CONTRAT_SIGNE', jeton(MEMBRE), MEMBRE, { prenom: 'Sacha', contrat_id: C_SIGNE });
    expect(r.status).toBe(200);
    expect(b.etat.envois).toHaveLength(1);
  });

  it.each(['POINTAGE_ONLY', 'LECTURE_SEULE'])('CONTRAT_SIGNE : membre %s (sans permission contrats) refusé', async role => {
    const b = banc();
    b.tables.membres_etablissement[0].role = role;
    await refuse('CONTRAT_SIGNE', MEMBRE, MEMBRE, { contrat_id: C_SIGNE }, 'ENVOI_NON_JUSTIFIE', b);
  });

  it('lecture des présences en échec : refus 503', async () => {
    const b = banc({ panne: 'presences' });
    const r = await b.appeler('MISSION_TERMINEE', jeton(SOIGNANT), SOIGNANT, { ...PUBLIEES.MISSION_TERMINEE.data, mission_id: M_ASSIGNEE });
    expect(r.status).toBe(503);
    expect(b.etat.envois).toEqual([]);
  });
});

// ── E-mails de l'activation d'un établissement (activation-etablissement.ts) ──
describe('send-email : activation d’un établissement — brouillon établi par le serveur, adresse d’un membre', () => {
  const PHRASE = 'Vous pouvez déjà préparer votre mission : elle reste en brouillon jusqu’à la fin de l’activation.';

  it('bienvenue : la phrase du brouillon seulement si le serveur trouve la ligne parcours_inscription ETABLISSEMENT', async () => {
    const avec = banc();
    avec.tables.parcours_inscription = [{ user_id: ETAB, type_compte: 'ETABLISSEMENT' }];
    const r1 = await avec.appeler('BIENVENUE_ETABLISSEMENT', SERVICE, ETAB, { nom_etablissement: 'Résidence du banc' });
    expect(r1.status).toBe(200);
    expect(avec.etat.envois).toHaveLength(1);
    expect(avec.etat.envois[0].html).toContain(PHRASE);

    const sans = banc();
    sans.tables.parcours_inscription = [{ user_id: ETAB, type_compte: 'SOIGNANT' }];
    // Une valeur fournie par l'appelant ne suffit jamais : le serveur l'écrase.
    const r2 = await sans.appeler('BIENVENUE_ETABLISSEMENT', SERVICE, ETAB,
      { nom_etablissement: 'Résidence du banc', brouillon_mission_serveur: true });
    expect(r2.status).toBe(200);
    expect(sans.etat.envois).toHaveLength(1);
    expect(sans.etat.envois[0].html).not.toContain('brouillon');
    // Le reste du message est inchangé.
    expect(sans.etat.envois[0].html.replace(/\s+/g, ' '))
      .toBe(avec.etat.envois[0].html.replace(`<p style="color:#334155;">${PHRASE}</p>`, '').replace(/\s+/g, ' '));

    const panne = banc({ panne: 'parcours_inscription' });
    await panne.appeler('BIENVENUE_ETABLISSEMENT', SERVICE, ETAB, { nom_etablissement: 'Résidence du banc' });
    expect(panne.etat.envois[0].html).not.toContain('brouillon');
  });

  it('décision : adresse d’un membre introuvable (erreur d’auth.admin) → refus explicite journalisé, aucun envoi', async () => {
    const b = banc();
    b.tables.etablissements[0].statut_verification = 'VERIFIE';
    b.tables.membres_etablissement.push({ user_id: MEMBRE, etablissement_id: ETAB, role: 'PROPRIETAIRE', actif: true });
    b.client.auth.admin.getUserById = async () => ({ data: { user: null }, error: { message: 'clé refusée (simulation)' } });
    const r = await b.appeler('ETABLISSEMENT_VERIFIE', SERVICE, MEMBRE, { etablissement_id: ETAB });
    expect(r.status).toBe(422);
    expect(r.corps.code).toBe('ADRESSE_MEMBRE_INTROUVABLE');
    expect(b.etat.envois).toEqual([]);
    expect(b.etat.audit).toEqual([expect.objectContaining({
      action: 'NOTIFICATION_SKIPPED', id_ressource: MEMBRE,
      details: { type: 'ETABLISSEMENT_VERIFIE', canal: 'EMAIL', raison: 'adresse_membre_introuvable', cause: 'auth_admin_erreur' },
    })]);

    // Contre-épreuve : adresse trouvée, l'e-mail part au membre.
    const ok = banc();
    ok.tables.etablissements[0].statut_verification = 'VERIFIE';
    ok.tables.membres_etablissement.push({ user_id: MEMBRE, etablissement_id: ETAB, role: 'PROPRIETAIRE', actif: true });
    const r2 = await ok.appeler('ETABLISSEMENT_VERIFIE', SERVICE, MEMBRE, { etablissement_id: ETAB });
    expect(r2.status).toBe(200);
    expect(ok.etat.envois).toHaveLength(1);
    expect(ok.etat.envois[0].to).toEqual(['admin@example.invalid']);
  });

  it('autres types : adresse introuvable → 404 « Destinataire introuvable » inchangé, sans audit ni code', async () => {
    const b = banc();
    b.client.auth.admin.getUserById = async () => ({ data: { user: null }, error: { message: 'clé refusée (simulation)' } });
    // Appel de service vers un identifiant sans ligne soignant ni établissement : chemin commun à tous les types.
    for (const type of ['BIENVENUE_ETABLISSEMENT', 'BIENVENUE_SOIGNANT']) {
      const r = await b.appeler(type, SERVICE, MEMBRE, { nom_etablissement: 'Résidence du banc', prenom: 'Camille' });
      expect(r.status).toBe(404);
      expect(r.corps).toEqual({ error: 'Destinataire introuvable' });
    }
    // Exception levée par auth.admin : même réponse.
    b.client.auth.admin.getUserById = async () => { throw new Error('panne simulée'); };
    const r = await b.appeler('BIENVENUE_ETABLISSEMENT', SERVICE, MEMBRE, { nom_etablissement: 'Résidence du banc' });
    expect(r.status).toBe(404);
    expect(b.etat.envois).toEqual([]);
    expect(b.etat.audit.filter(l => l.details?.raison === 'adresse_membre_introuvable')).toEqual([]);
  });
});
