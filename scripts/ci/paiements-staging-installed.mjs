// Témoin en lecture seule des sept migrations PR1063 installées à la main sur le staging.
// Elles sont dans main depuis be0673dbe : aucune PR ne peut plus les « ajouter ». L'ancien
// contrôle (registre égal à la base plus ces sept versions, catalogue entier épinglé) ne
// pouvait donc plus ni s'exécuter ni réussir ; il imprimait « unrecognized » sur chaque PR.
// Ce qui compte encore est vérifié ici, avant tout bootstrap : chaque version reste au
// registre du staging, sous son nom, avec des statements identiques à la source versionnée.
// Sans ligne de registre, `supabase db push` rejouerait une migration de paiement déjà
// appliquée ; sans statements, un rejeu du registre la passerait sous silence.
// Aucun bootstrap, rejeu, repair ni réépinglage automatique. Le journal reçoit un code fixe
// et un état par version ; jamais le SQL lu, un jeton ou une réponse brute.
// La garde précède le bootstrap : sur un staging reconstruit sans ces sept lignes, elle refuse
// (MIGRATIONS_ABSENTES) et le bootstrap ne les rejoue pas. C'est voulu : la sortie est une
// remise à niveau du staging par un opérateur, pas une relance de la PR.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';
import { readOnlySql, PROJECT } from './connect-test-fixture.mjs';

export const REVIEWED_INSTALLATION = Object.freeze({
  sourceSha: 'be0673dbe5533d2b4dc63b687fdb6f8a1f7f34ec',
  // [fichier, sha256 de la source, nombre de statements au registre].
  migrations: [
    ['20261016125441_aligner_relances_commission_echeance.sql', '3d3de03113eab292b81f6ae04c7e82cf932f3e6ca6b8c29c816e72ec42512c2c', 8],
    ['20261016125451_diagnostic_disponibilite_connect.sql', 'ed5f1ae477f221ebd32a5088b769fb533fd4527695e4d3dcc8e0fa009fe255d6', 7],
    ['20261016125516_securiser_beneficiaire_connect_et_versements_standard.sql', 'e53564c6a2107299e25822d91569cbc6f3b4a9f9eefe038deeb8a6611bcba810', 26],
    ['20261016125521_fiabiliser_emails_factures.sql', 'a929e9f09e3265da6e7499497952339c2992d77914bec9599bd69f4531dd4e94', 18],
    ['20261016125632_securiser_reglement_commission_separee_et_taux_groupe.sql', '7ac23bfd7885839c78d106eb3dddf82f29f45eeb287ae7a9d3454e9438880b13', 20],
    ['20261016144756_fermer_replays_payout_et_isoler_sources_facturation.sql', 'dc3fe609b61c25d64bdb171e96687b7e83cf3bd0c7bbfa64e13be9cfbcaec202', 7],
    ['20261016151740_separer_claim_initial_et_complement_salarie.sql', 'b82d79b009e09a3079d1126e9003e88b4548f33b4734699d435dcadf6cbc2efe', 4],
  ],
});
export const PAIEMENTS_OK = 'PAIEMENTS_INSTALLED_OK';
const PREFIX = 'PAIEMENTS_INSTALLED_';
const digest = value => createHash('sha256').update(value).digest('hex');
const versionOf = name => name.slice(0, 14);
const versions = REVIEWED_INSTALLATION.migrations.map(([name]) => versionOf(name));
const refus = (code, diagnostic) => ({ code: `${PREFIX}${code}`, ...(diagnostic === undefined ? {} : { diagnostic }) });

// Rang (à partir de 1) du premier statement du registre qui s'écarte de la source, 0 si tous
// correspondent octet pour octet et dans l'ordre. Seuls les séparateurs `;` et les blancs
// ENTRE statements sont consommés ; les corps de fonction ne sont pas touchés. Un reste de
// source après le dernier statement compte comme un écart au rang suivant.
export function premierEcart(source, statements) {
  let rest = source;
  for (let i = 0; i < statements.length; i++) {
    const statement = statements[i];
    if (typeof statement !== 'string' || !statement.length) return i + 1;
    rest = rest.trimStart();
    if (!rest.startsWith(statement)) return i + 1;
    rest = rest.slice(statement.length);
    if (rest.startsWith(';')) rest = rest.slice(1);
    else if (rest.trim()) return i + 1;
  }
  return rest.trim() === '' ? 0 : statements.length + 1;
}

export function statementsMatch(source, statements) {
  return typeof source === 'string' && Array.isArray(statements) && statements.length > 0
    && premierEcart(source, statements) === 0;
}

export function inspectionSql() {
  return readOnlySql(`SELECT jsonb_build_object(
    'readOnly',current_setting('transaction_read_only')='on',
    'migrations',(SELECT coalesce(jsonb_agg(jsonb_build_object('version',version,'name',name,'statements',statements) ORDER BY version),'[]'::jsonb)
      FROM supabase_migrations.schema_migrations WHERE version IN (${versions.map(v => `'${v}'`).join(',')}))
  ) AS installation;`);
}

// Versions dont la source versionnée manque ou ne porte plus l'empreinte revue.
export function sourcesModifiees(sources) {
  return REVIEWED_INSTALLATION.migrations
    .filter(([name, hash]) => typeof sources?.[name] !== 'string' || digest(sources[name]) !== hash)
    .map(([name]) => versionOf(name));
}

// État de chaque version dans la réponse du registre. Vocabulaire fixe : OK, ABSENTE, NOM,
// STATEMENTS_ABSENTS, STATEMENTS_NOMBRE:<lus>/<attendus>, STATEMENTS_CONTENU:<rang>.
// Seuls des entiers calculés ici accompagnent ces mots : aucun texte lu n'est recopié.
export function examinerRegistre(rows, sources) {
  if (!Array.isArray(rows) || rows.length !== 1 || !same(Object.keys(rows[0] ?? {}), ['installation'])) return refus('RESPONSE_SHAPE');
  const s = rows[0].installation;
  const lignes = Array.isArray(s?.migrations) ? s.migrations : null;
  if (s?.readOnly !== true || !lignes || lignes.some(row => !versions.includes(row?.version))
    || new Set(lignes.map(row => row.version)).size !== lignes.length) {
    return refus('REGISTRY_SHAPE', { lectureSeule: s?.readOnly === true, lignes: lignes ? lignes.length : null });
  }
  const etats = {};
  for (const [name, , count] of REVIEWED_INSTALLATION.migrations) {
    const row = lignes.find(candidate => candidate.version === versionOf(name));
    let etat = 'OK';
    if (!row) etat = 'ABSENTE';
    else if (row.name !== name.slice(15, -4)) etat = 'NOM';
    else if (!Array.isArray(row.statements) || row.statements.length === 0) etat = 'STATEMENTS_ABSENTS';
    else if (row.statements.length !== count) etat = `STATEMENTS_NOMBRE:${row.statements.length}/${count}`;
    else {
      const rang = premierEcart(sources[name], row.statements);
      if (rang) etat = `STATEMENTS_CONTENU:${rang}`;
    }
    etats[versionOf(name)] = etat;
  }
  const valeurs = Object.values(etats);
  if (valeurs.every(etat => etat === 'OK')) return { code: PAIEMENTS_OK };
  return refus(valeurs.includes('ABSENTE') ? 'MIGRATIONS_ABSENTES' : 'STATEMENTS_CHANGED', etats);
}

export function contexteAdmis(env, head) {
  return env.GITHUB_ACTIONS === 'true' && env.GITHUB_EVENT_NAME === 'pull_request'
    && env.GITHUB_REPOSITORY === 'Gabpcd/JJJJJ' && env.PR_HEAD_REPOSITORY === 'Gabpcd/JJJJJ'
    && env.STAGING_SUPABASE_PROJECT_REF === PROJECT
    && /^[a-f0-9]{40}$/.test(head ?? '') && env.CANDIDATE_SHA === head
    && typeof env.STAGING_SUPABASE_ACCESS_TOKEN === 'string' && env.STAGING_SUPABASE_ACCESS_TOKEN.length > 10;
}

// Toujours un résultat { code, diagnostic? } : un refus attendu ne lève pas.
export async function verifier({ env, sources, head, fetcher = fetch }) {
  if (!contexteAdmis(env, head)) return refus('CONTEXT');
  const modifiees = sourcesModifiees(sources);
  if (modifiees.length) return refus('SOURCE_CHANGED', { sources: modifiees });
  let response;
  try {
    response = await fetcher(`https://api.supabase.com/v1/projects/${PROJECT}/database/query`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(40000),
      headers: { Authorization: `Bearer ${env.STAGING_SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: inspectionSql() }),
    });
  } catch { return refus('READ_FAILED', { lecture: 'RESEAU' }); }
  // Le statut HTTP seul est publié : il distingue un staging en pause d'un jeton refusé.
  if (!response?.ok || response.redirected) {
    return refus('READ_FAILED', { http: Number.isInteger(response?.status) ? response.status : null });
  }
  // Corps reçu mais pas du JSON : forme. Corps interrompu (délai, connexion) : lecture.
  let rows;
  try { rows = await response.json(); }
  catch (error) { return error instanceof SyntaxError ? refus('RESPONSE_SHAPE') : refus('READ_FAILED', { lecture: 'CORPS' }); }
  return examinerRegistre(rows, sources);
}

export function ligneJournal({ code, diagnostic }) {
  return diagnostic === undefined ? code : `${code} ${JSON.stringify(diagnostic)}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let resultat;
  try {
    if (process.argv.length > 2) resultat = refus('COMMAND');
    else {
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const sources = Object.fromEntries(REVIEWED_INSTALLATION.migrations.map(([name]) => {
        try { return [name, readFileSync(`supabase/migrations/${name}`, 'utf8')]; } catch { return [name, null]; }
      }));
      resultat = await verifier({ env: process.env, sources, head });
    }
  } catch { resultat = refus('UNKNOWN'); }
  const ligne = ligneJournal(resultat), admis = resultat.code === PAIEMENTS_OK;
  console.log(admis
    ? `${ligne} : les sept migrations installées à la main sont au registre du staging avec leurs statements. Lecture seule, rien n'est rejoué.`
    : `::error::${ligne}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Registre des sept migrations paiements du staging : \`${ligne}\`\n`);
  }
  process.exitCode = admis ? 0 : 1;
}
