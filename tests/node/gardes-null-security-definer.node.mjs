// Garde statique B9 « gardes NULL » : aucune fonction SECURITY DEFINER ne doit
// refuser l'accès avec une comparaison nue à mon_etablissement_id() (NULL pour
// un appelant sans établissement) ou à auth.uid() (colonne nullable), ni nier
// est_admin_etablissement() (NULL sans rôle) : `IF x != NULL AND NOT est_admin()
// THEN refus` vaut NULL et laisse passer. Seule une liste revue, motivée et
// référencée est tolérée ; une entrée devenue sans objet échoue aussi (le gap
// connu reste verrouillé), et une entrée qui renvoie au correctif d'une autre PR
// B9 exige sa preuve dans le dépôt (ordre de merge verrouillé).
// Contexte : docs/GARDES_NULL_SECURITY_DEFINER.md.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const md5 = value => createHash('md5').update(value, 'utf8').digest('hex');

const MIGRATION = '20261109010957_gardes_null_security_definer.sql';
const DOC = 'docs/GARDES_NULL_SECURITY_DEFINER.md';
const SQL_SUITE = 'tests/security/gardes-null-security-definer.test.sql';
// pg_get_functiondef LIVE exact des 20 fonctions, avant correctif (relu le 09/11).
const LIVE = 'tests/security/fixtures/gardes-null-security-definer-live.sql';
// Dernière version du registre de production relue le 09/11, et migration de la
// PR voisine #1124 (fix/dpae-serveur-cddu-vacation), mergée avant ce lot.
const DERNIERE_VERSION_DISTANTE = '20261102210943';
const MIGRATION_1124 = '20261108223500';
// Fichiers de ce lot : aucune chaîne hexadécimale ≥ 32 (GitGuardian, empreintes calculées).
// Seconde migration du lot : verrou du gap « double facturation » (M2 de la revue
// B8 ; décision prise par Claude sur délégation explicite de Gabrielle du 08/11/2026).
const MIGRATION_VERROU = '20261109020404_verrou_double_facturation_generer_facture.sql';
// Bancs PostgreSQL 17 isolés (job paiements-concurrence de validate-pr).
const BANC = 'tests/security/fixtures/gardes-null-security-definer-banc.sql';
const BANC_B5B = 'tests/security/fixtures/visibilite-etablissement-permission-banc.sql';
const ISOLE = 'tests/security/gardes-null-security-definer-isolated.test.sql';
const REJEU = 'tests/security/gardes-null-security-definer-rejeu.test.sql';
const FICHIERS_DU_LOT = [
  `supabase/migrations/${MIGRATION}`, `supabase/migrations/${MIGRATION_VERROU}`, LIVE, BANC, ISOLE, REJEU,
  SQL_SUITE, DOC, 'tests/node/gardes-null-security-definer.node.mjs',
  'e2e/recette-complete-gardes-null.spec.ts', 'e2e/helpers/recette-complete-gardes-null.ts',
];
const FICHIERS_SQL_DU_LOT = FICHIERS_DU_LOT.filter(chemin => chemin.endsWith('.sql'));
// Littéral SQL tel que la migration et la recette l'écrivent.
const litteralSql = v => /[\n\\]/.test(v)
  ? `E'${v.replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/\n/g, '\\n')}'`
  : `'${v.replace(/'/g, "''")}'`;

// ── Analyse ────────────────────────────────────────────────────────────────

// PL/pgSQL : un CASE au niveau 0 d'une condition IF/ELSIF voit son THEN clore la
// condition (erreur de syntaxe à la compilation du bloc). Renvoie chaque
// condition fautive, hors littéraux et commentaires.
export function casesNonParentheses(sql) {
  const fautes = [];
  const code = sql.replace(/--[^\n]*/g, '');
  let dansIf = false, profondeur = 0, caseNu = false, debut = 0;
  for (const m of code.matchAll(/'(?:[^']|'')*'|\(|\)|\b(?:ELSIF|IF|THEN|CASE)\b/gi)) {
    const jeton = m[0].toUpperCase();
    if (jeton.startsWith("'")) continue;
    if (!dansIf) {
      if ((jeton === 'IF' || jeton === 'ELSIF') && !/END\s*$/i.test(code.slice(Math.max(0, m.index - 8), m.index))) {
        dansIf = true; profondeur = 0; caseNu = false; debut = m.index;
      }
      continue;
    }
    if (jeton === '(') profondeur += 1;
    else if (jeton === ')') profondeur -= 1;
    else if (jeton === 'CASE' && profondeur === 0) caseNu = true;
    else if (jeton === 'THEN' && profondeur === 0) {
      if (caseNu) fautes.push(code.slice(debut, m.index + 4));
      dansIf = false;
    }
  }
  return fautes;
}

export function functions(sql) {
  const out = [];
  const re = /CREATE OR REPLACE FUNCTION\s+("?)(\w+)\1\.("?)(\w+)\3\(/g;
  let m;
  while ((m = re.exec(sql))) {
    const tail = sql.slice(m.index);
    const opening = /\bAS\s+(\$[A-Za-z_0-9]*\$)/.exec(tail);
    if (!opening) continue;
    const bodyStart = opening.index + opening[0].length;
    const bodyEnd = tail.indexOf(opening[1], bodyStart);
    assert.ok(bodyEnd > bodyStart, `${m[4]} : fin de corps introuvable`);
    out.push({
      schema: m[2],
      name: m[4],
      header: tail.slice(0, opening.index),
      body: tail.slice(bodyStart, bodyEnd),
      securityDefiner: /\bSECURITY\s+DEFINER\b/i.test(tail.slice(0, opening.index)),
    });
    re.lastIndex = m.index + bodyEnd;
  }
  return out;
}

// Commentaires retirés, littéraux vidés (longueurs conservées).
function code(body) {
  let out = '';
  for (let i = 0; i < body.length;) {
    if (body[i] === "'") {
      let j = i + 1;
      while (j < body.length && !(body[j] === "'" && body[j + 1] !== "'")) j += body[j] === "'" ? 2 : 1;
      out += "'" + ' '.repeat(Math.max(0, j - i - 1)) + "'";
      i = j + 1;
    } else if (body[i] === '-' && body[i + 1] === '-') {
      while (i < body.length && body[i] !== '\n') { out += ' '; i++; }
    } else {
      out += body[i++];
    }
  }
  return out;
}

function until(text, from, stop) {
  let depth = 0;
  for (let j = from; j < text.length; j++) {
    if (text[j] === '(') depth++;
    else if (text[j] === ')') depth--;
    else if (depth === 0 && stop(text, j)) return j;
  }
  return text.length;
}

const isThen = (t, j) => /^THEN\b/i.test(t.slice(j, j + 5)) && !/\w/.test(t[j - 1] ?? ' ');

export function segments(body) {
  const text = code(body);
  const segs = [];
  for (const m of text.matchAll(/\b(ELSIF|IF)\b/gi)) {
    if (/\bEND\s+$/i.test(text.slice(Math.max(0, m.index - 8), m.index))) continue;
    const start = m.index + m[0].length;
    segs.push({ kind: 'IF', text: text.slice(start, until(text, start, isThen)) });
  }
  for (const m of text.matchAll(/([A-Za-z_][\w.]*)\s*:=/g)) {
    const start = m.index + m[0].length;
    segs.push({ kind: 'ASSIGN', target: m[1], text: text.slice(start, until(text, start, (t, j) => t[j] === ';')) });
  }
  return { text, segs };
}

function groups(text, pos) {
  const stack = [];
  for (let i = 0; i < pos; i++) {
    if (text[i] === '(') stack.push(i);
    else if (text[i] === ')') stack.pop();
  }
  return stack;
}

const MON = String.raw`(?:public\.)?mon_etablissement_id\(\)`;
const UID = String.raw`auth\.uid\(\)`;
const squash = s => s.replace(/\s+/g, ' ').trim();
const isNull = operande => new RegExp(String.raw`${operande}\s+IS\s+(?:NOT\s+)?NULL\b`, 'i');
const echapper = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const OPERANDE = String.raw`[A-Za-z_][\w.]*(?:\(\s*\))?`;

// Deux règles, un même défaut : la comparaison vaut NULL et une garde de refus
// `IF x != y THEN refus` / `IF NOT (… x = y …) THEN refus` / `IF NOT x = y THEN refus`
// (NOT lie moins fort que =) ne refuse pas.
//   * mon_etablissement_id : NULL pour un appelant sans établissement actif. Une
//     variable qui le reçoit exactement est suivie, sauf si elle est testée
//     IS [NOT] NULL quelque part dans le corps.
//   * auth.uid : la colonne comparée est nullable (mission non assignée,
//     soignant_assigne_id NULL) ; seul un test IS [NOT] NULL de l'autre opérande
//     dans la même condition exempte. Un test de auth.uid() lui-même n'exempte
//     pas : il ne rend pas la colonne non nulle.
// Choix conservateur, documenté (DOC §3) : le scanner ne suit pas le flot de
// données. Une affectation `ok := … = mon_etablissement_id()` est signalée même
// si chaque lecture de `ok` est ensuite sous COALESCE (forme sûre « COALESCE à
// l'usage », B5b et fix/scanner-code-sans-code-suivant) ; ces cas passent par
// REVUES avec une preuve exigée dans le corps.
const REGLES = [
  { regle: 'mon_etablissement_id', base: MON, suivreVariables: true, exempteSiCibleTestee: true },
  { regle: 'auth.uid', base: UID, suivreVariables: true, exempteSiCibleTestee: false },
];

function cibles(text, segs, r) {
  const vars = new Set();
  for (const m of text.matchAll(new RegExp(String.raw`\b([A-Za-z_]\w*)\s+uuid\s*:=\s*${r.base}\s*;`, 'gi'))) vars.add(m[1]);
  for (const s of segs) if (s.kind === 'ASSIGN' && new RegExp(String.raw`^\s*${r.base}\s*$`, 'i').test(s.text)) vars.add(s.target);
  return [r.base, ...[...vars]
    .filter(v => !r.exempteSiCibleTestee || !isNull(String.raw`\b${v}`).test(text))
    .map(v => String.raw`\b${v}\b(?!\s*\()`)];
}

export function scan(fn) {
  const { text, segs } = segments(fn.body);
  const hits = [];
  for (const r of REGLES) {
    const targets = cibles(text, segs, r);
    for (const s of segs) {
      for (const t of targets) {
        const re = new RegExp(String.raw`(!=|<>|(?<![:<>!=])=(?![>=]))\s*${t}|${t}\s*(!=|<>|=(?![>=]))`, 'gi');
        for (const m of s.text.matchAll(re)) {
          const op = m[1] || m[2];
          const g = groups(s.text, m.index);
          if (g.some(i => /^\(\s*SELECT\b/i.test(s.text.slice(i)))) continue; // WHERE : NULL exclut la ligne
          if (g.some(i => /\bCOALESCE\s*$/i.test(s.text.slice(0, i)))) continue;
          if (r.exempteSiCibleTestee && isNull(t).test(s.text)) continue;
          // Autre opérande de la comparaison : à gauche de l'opérateur, ou à droite de la cible.
          const debutGroupe = g.length ? g[g.length - 1] + 1 : 0;
          const avant = s.text.slice(debutGroupe, m.index);
          const autre = m[1]
            ? new RegExp(String.raw`(${OPERANDE})\s*$`).exec(avant)?.[1]
            : new RegExp(String.raw`^\s*(${OPERANDE})`).exec(s.text.slice(m.index + m[0].length))?.[1];
          if (!r.exempteSiCibleTestee && autre && isNull(echapper(autre)).test(s.text)) continue;
          const underNot = g.some(i => /\bNOT\s*$/i.test(s.text.slice(0, i)))
            // NOT sans parenthèses : `NOT x = cible` ou `NOT cible = x`.
            || (m[1] ? new RegExp(String.raw`\bNOT\s+${OPERANDE}\s*$`, 'i').test(avant) : /\bNOT\s*$/i.test(avant));
          if (s.kind === 'ASSIGN' || op === '!=' || op === '<>' || underNot) {
            hits.push({ fonction: fn.name, kind: s.kind, target: s.target ?? null, regle: r.regle, condition: squash(s.text) });
          }
        }
      }
    }
  }
  for (const s of segs) {
    if (s.kind !== 'IF') continue;
    for (const m of s.text.matchAll(/(?:public\.)?est_admin_etablissement\(\)/gi)) {
      const g = groups(s.text, m.index);
      if (g.some(i => /\bCOALESCE\s*$/i.test(s.text.slice(0, i)))) continue;
      const directNot = /\bNOT\s+$/i.test(s.text.slice(0, m.index));
      if (directNot || g.some(i => /\bNOT\s*$/i.test(s.text.slice(0, i)))) {
        hits.push({ fonction: fn.name, kind: s.kind, target: null, regle: 'NOT est_admin_etablissement', condition: squash(s.text) });
      }
    }
  }
  return hits;
}

const scanSql = sql => functions(sql).filter(f => f.securityDefiner).flatMap(scan);

// ── Liste revue (chaque entrée motivée ; voir DOC) ─────────────────────────
//
// Une entrée `preuve` n'est acceptée que si la preuve figure dans la définition
// versionnée la plus récente de la fonction : la migration `dependance` (et toute
// migration ultérieure qui la redéfinit) si elle est dans le dépôt, sinon le dump.
// Tant que la PR qui porte le correctif n'est pas mergée et cette branche rebasée,
// la garde échoue : l'ordre de merge est verrouillé (DOC §7), et main ne peut pas
// afficher une raison « corrigée » fausse.

const SCANNER_B9 = {
  dependance: '20261102205212_scanner_code_sans_code_suivant.sql',
  branche: 'fix/scanner-code-sans-code-suivant',
};
const B5B = {
  dependance: '20261102210943_visibilite_etablissement_par_permission.sql',
  branche: 'fix/visibilite-etablissement-par-permission',
};

const REVUES = [
  { fonction: 'fn_declarer_fin_retroactive', kind: 'ASSIGN', motif: 'v_caller_is_etab_admin', ...SCANNER_B9,
    preuve: 'OR COALESCE(v_caller_is_etab_admin, false)',
    raison: 'Corrigée par la PR B9 fix/scanner-code-sans-code-suivant (20261102205212) : variable lue sous COALESCE à l’usage ; non redéfinie ici pour ne pas réintroduire le code suivant.' },
  { fonction: 'fn_declarer_fin_retroactive', kind: 'ASSIGN', motif: 'v_caller_is_soignant', ...SCANNER_B9,
    preuve: 'NOT (COALESCE(v_caller_is_soignant, false)',
    raison: 'Même correctif (20261102205212) : v_caller_is_soignant lu sous COALESCE dans la garde ; le contexte système (auth.uid() NULL) y garde son comportement LIVE.' },
  { fonction: 'fn_etat_pointage_mission', kind: 'ASSIGN', motif: 'v_is_etab', ...B5B,
    preuve: 'IF NOT COALESCE(v_is_etab, false) AND NOT COALESCE(v_is_soignant, false) THEN',
    raison: 'Corrigée par la PR B9 fix/visibilite-etablissement-par-permission (B5b, 20261102210943) : COALESCE à l’usage, code réservé à la permission pointage ; retirée de ce lot pour ne pas entrer en collision.' },
  { fonction: 'fn_etat_pointage_mission', kind: 'ASSIGN', motif: 'v_is_soignant', ...B5B,
    preuve: 'IF NOT COALESCE(v_is_etab, false) AND NOT COALESCE(v_is_soignant, false) THEN',
    raison: 'Même correctif B5b : v_is_soignant (NULL sur une mission non assignée) n’est lu que sous COALESCE dans la garde ; est_etab reste null pour le soignant.' },
  { fonction: 'fn_creer_reclamation_score', kind: 'IF', motif: 'v_proprio_id != v_uid',
    raison: 'Branche SOIGNANT : v_uid testé IS NULL en tête, v_proprio_id lu dans evenements_score_soignant.soignant_id (NOT NULL) après le test v_event.id IS NULL : la comparaison ne vaut jamais NULL.' },
  { fonction: 'dec_valider_paiement_facture', kind: 'IF', motif: 'NEW.etablissement_id != mon_etablissement_id()', raison: 'Trigger factures : RLS UPDATE réservée à est_admin() ; le NULL est porteur pour le contexte système (webhook, cron sans auth.uid()) qui passe la facture PAYEE.' },
  { fonction: 'fn_ouvrir_litige_rate_limited', kind: 'IF', motif: 'v_mission.soignant_assigne_id = v_uid', raison: 'NULL seulement si la mission n’a pas de soignant assigné ; la lecture factures_honoraires (soignant_id = NULL) ne trouve alors rien et refuse.' },
  { fonction: 'fn_ouvrir_litige_rate_limited', kind: 'ASSIGN', motif: 'v_initie_par', raison: 'CASE calculé après la garde : sur une mission sans soignant assigné, seule la branche établissement a pu passer, et le ELSE « ETABLISSEMENT » est exact.' },
  { fonction: 'fn_invalider_preuves_identite_sur_changement', kind: 'ASSIGN', motif: 'CASE WHEN auth.uid() = NEW.id',
    raison: 'Faux positif : arguments nommés de fn_ecrire_audit_safe (p_type_acteur := CASE WHEN auth.uid() = NEW.id …) lus comme une affectation ; aucune garde. auth.uid() NULL (contexte système) donne l’acteur « SYSTEME », valeur exacte. Corps LIVE repris par 20261127100000.' },
  { fonction: 'fn_suivi_remboursements_connect_facture', kind: 'ASSIGN', motif: 'v_finance', raison: 'Conjonction avec fn_a_permission_etablissement(...) IS TRUE : sans établissement, ce terme vaut false et NULL AND false = false.' },
  ...['dec_proteger_mission_soignant', 'dec_proteger_presence_soignant', 'fn_protect_contrat_integrity', 'fn_protect_mission_financials', 'fn_protect_presence_integrity']
    .map(fonction => ({ fonction, kind: 'IF', motif: 'est_admin_etablissement()', raison: 'Volet 2 (helper) instruit dans la DOC : corriger réactiverait le revert pour tous les soignants et le contexte système (désistement, finances) ; écriture directe soignant fermée par la RLS.' })),
];

const revue = hit => REVUES.find(r => r.fonction === hit.fonction && r.kind === hit.kind
  && (hit.target === r.motif || hit.condition.includes(r.motif)));

const MIGRATIONS_DIR = new URL('../../supabase/migrations/', import.meta.url);
const migrationsDuDepot = () => readdirSync(MIGRATIONS_DIR).filter(name => /^\d{14}_.*\.sql$/.test(name)).sort();

// Définition versionnée la plus récente : migration `dependance` ou ultérieure qui
// redéfinit la fonction, sinon le dump.
export function corpsEffectif(r, { migrations = migrationsDuDepot(), lire = name => read(`supabase/migrations/${name}`), dump = read('supabase/schema/public.sql') } = {}) {
  const dependanceMergee = migrations.includes(r.dependance);
  if (dependanceMergee) {
    const definitions = migrations.filter(name => name >= r.dependance)
      .flatMap(name => functions(lire(name)).filter(f => f.schema === 'public' && f.name === r.fonction).map(f => ({ name, body: f.body })));
    if (definitions.length) return { source: definitions.at(-1).name, body: definitions.at(-1).body, dependanceMergee };
  }
  const enDump = functions(dump).filter(f => f.schema === 'public' && f.name === r.fonction);
  return { source: 'supabase/schema/public.sql', body: enDump.at(-1)?.body ?? '', dependanceMergee };
}

const preuveTenue = (r, options) => squash(code(corpsEffectif(r, options).body)).includes(squash(r.preuve));

// ── Manifeste de la migration (LIVE relu le 2026-11-03, puis le 2026-11-09) ──
//
// Aucune empreinte écrite en dur : la référence LIVE est la fixture
// pg_get_functiondef versionnée, comparée texte à texte.

const CORRECTIFS = [
  ['fn_valider_alerte_presence(uuid)',
    '    IF v_presence.etablissement_id != v_etab_id AND NOT est_admin() THEN',
    '    IF NOT COALESCE(v_presence.etablissement_id = v_etab_id, false) AND NOT est_admin() THEN'],
  ['fn_codes_pointage_mission(uuid)',
    '  IF NOT est_admin() AND v_mission.etablissement_id != mon_etablissement_id() THEN',
    '  IF NOT est_admin() AND NOT COALESCE(v_mission.etablissement_id = mon_etablissement_id(), false) THEN'],
  ['fn_generer_code_secours_mission(uuid,text)',
    '  IF NOT (est_admin() OR v_mission.etablissement_id = mon_etablissement_id()) THEN',
    '  IF NOT (est_admin() OR COALESCE(v_mission.etablissement_id = mon_etablissement_id(), false)) THEN'],
  ['fn_generer_qr_mission(uuid,text)',
    '  IF NOT (est_admin() OR v_mission.etablissement_id = mon_etablissement_id()) THEN',
    '  IF NOT (est_admin() OR COALESCE(v_mission.etablissement_id = mon_etablissement_id(), false)) THEN'],
  ['fn_soignants_urgence(uuid)',
    '  IF NOT (public.est_admin() OR v_mission.etablissement_id = public.mon_etablissement_id()) THEN',
    '  IF NOT (public.est_admin() OR COALESCE(v_mission.etablissement_id = public.mon_etablissement_id(), false)) THEN'],
  ['fn_generer_donnees_dpae(uuid)',
    '  IF NOT (est_admin() OR v_etab_id = mon_etablissement_id()) THEN',
    '  IF NOT (est_admin() OR COALESCE(v_etab_id = mon_etablissement_id(), false)) THEN'],
  ['fn_enregistrer_numero_dpae(uuid,text)',
    '  IF NOT (est_admin() OR v_etab_id = mon_etablissement_id()) THEN',
    '  IF NOT (est_admin() OR COALESCE(v_etab_id = mon_etablissement_id(), false)) THEN'],
  ['fn_rebooker_soignant(uuid,uuid,timestamp with time zone,timestamp with time zone)',
    '  IF v_m.etablissement_id <> public.mon_etablissement_id() AND NOT public.est_admin() THEN',
    '  IF NOT COALESCE(v_m.etablissement_id = public.mon_etablissement_id(), false) AND NOT public.est_admin() THEN'],
  ['fn_booster_mission(uuid)',
    '  IF v_m.etablissement_id <> public.mon_etablissement_id() AND NOT public.est_admin() THEN',
    '  IF NOT COALESCE(v_m.etablissement_id = public.mon_etablissement_id(), false) AND NOT public.est_admin() THEN'],
  ['fn_presences_detail_mission(uuid)',
    '    IF v_mission.etablissement_id != mon_etablissement_id() AND NOT est_admin() \n       AND v_mission.soignant_assigne_id != auth.uid() THEN',
    '    IF NOT COALESCE(v_mission.etablissement_id = mon_etablissement_id(), false) AND NOT est_admin()\n       AND NOT COALESCE(v_mission.soignant_assigne_id = auth.uid(), false) THEN'],
  ['fn_activer_garantie_mission(uuid,boolean)',
    '  IF v_m.etablissement_id != mon_etablissement_id() AND NOT est_admin() THEN',
    '  IF NOT COALESCE(v_m.etablissement_id = mon_etablissement_id(), false) AND NOT est_admin() THEN'],
  ['fn_deposer_chorus(uuid,text)',
    '    IF v_facture.etablissement_id != mon_etablissement_id() AND NOT est_admin() THEN',
    '    IF NOT COALESCE(v_facture.etablissement_id = mon_etablissement_id(), false) AND NOT est_admin() THEN'],
  ['fn_generer_facture(uuid)',
    '    IF NOT est_admin() AND v_mission.etablissement_id != mon_etablissement_id() THEN',
    '    IF NOT est_admin() AND NOT COALESCE(v_mission.etablissement_id = mon_etablissement_id(), false) THEN'],
  ['fn_diffuser_pool_urgence(uuid)',
    '    OR v_etablissement_id = public.mon_etablissement_id()\n  ) THEN',
    '    OR COALESCE(v_etablissement_id = public.mon_etablissement_id(), false)\n  ) THEN'],
  ['fn_etablissement_pour_mission(uuid)',
    '    ) AND mon_etablissement_id() != p_etablissement_id AND NOT est_admin() THEN',
    '    ) AND NOT COALESCE(mon_etablissement_id() = p_etablissement_id, false) AND NOT est_admin() THEN'],
  ['fn_annuler_serie(uuid)',
    '    IF NOT est_admin_etablissement() AND NOT est_admin() THEN',
    '    IF NOT COALESCE(est_admin_etablissement(), false) AND NOT est_admin() THEN'],
  ['fn_assigner_mission_admin(uuid,uuid,text)',
    '  IF NOT (public.est_admin() OR public.est_admin_etablissement()) THEN',
    '  IF NOT (public.est_admin() OR COALESCE(public.est_admin_etablissement(), false)) THEN'],
  ['fn_creer_reclamation_score(uuid,text,text,text,text)',
    "  IF p_evenement_type = 'ETAB' AND v_proprio_id != mon_etablissement_id() THEN",
    "  IF p_evenement_type = 'ETAB' AND NOT COALESCE(v_proprio_id = mon_etablissement_id(), false) THEN"],
  ['fn_declarer_honoraires_retrocession(uuid,numeric,text)',
    '  IF v_m.etablissement_id != mon_etablissement_id() AND NOT est_admin() THEN',
    '  IF NOT COALESCE(v_m.etablissement_id = mon_etablissement_id(), false) AND NOT est_admin() THEN'],
  ['fn_definir_retrocession_mission(uuid,numeric)',
    '  IF v_m.etablissement_id != mon_etablissement_id() AND NOT est_admin() THEN',
    '  IF NOT COALESCE(v_m.etablissement_id = mon_etablissement_id(), false) AND NOT est_admin() THEN'],
].map(([signature, garde, correctif]) => ({ signature, name: signature.split('(')[0], garde, correctif }));

// Redéfinitions des 20 fonctions par une migration postérieure à celle-ci. Chacune est déclarée ici avec ses seuls
// écarts depuis le corps précédent (texte à texte, chacun présent une fois) : une redéfinition non déclarée échoue.
// `rebaseline` est le marqueur de re-baseline du dump. Absent tant que le dump versionné date d'avant le déploiement
// de la redéfinition : le dump peut alors porter le corps précédent ou le nouveau, et la PR de la migration passe.
// Posé par la PR de re-baseline (« #<numéro de la PR> ») : seul le corps de cette redéfinition, ou d'une suivante,
// reste admis, et un retour du dump au corps d'avant échoue.
const CLE_VAULT = "(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)";
const REDEFINITIONS = {
  // Lot C des clés API (#1254) : paire 'apikey' devant 'Authorization' de l'appel à send-email, même clé.
  fn_enregistrer_numero_dpae: [{
    migration: '20261214090000_cles_api_lot_c_apikey_appels_base_edge.sql',
    rebaseline: '#1256',
    ecarts: [[
      `          'Authorization', 'Bearer ' || ${CLE_VAULT}\n`,
      `          'apikey', ${CLE_VAULT},\n          'Authorization', 'Bearer ' || ${CLE_VAULT}\n`,
    ]],
  }],
};

// Corps du dump pour une fonction du lot : celui de cette migration, puis celui de chaque redéfinition ultérieure.
// Les redéfinitions du dépôt sont exactement celles déclarées ; chacune garde l'en-tête, porte la garde corrigée une
// fois, jamais la garde LIVE, et ne diffère du corps précédent que par ses écarts déclarés. `admis` part du corps de
// la dernière redéfinition re-baselinée (de celui de cette migration si aucune ne l'est) ; `ecartes` porte les corps
// qui le précèdent, que le dump ne doit plus porter.
export function corpsAdmisDansLeDump(c, propose, { migrations = migrationsDuDepot(), lire = name => read(`supabase/migrations/${name}`), declarees = REDEFINITIONS } = {}) {
  const definitionsDe = name => functions(lire(name)).filter(f => f.schema === 'public' && f.name === c.name);
  const trouvees = migrations.filter(name => name > MIGRATION && definitionsDe(name).length > 0);
  const attendues = declarees[c.name] ?? [];
  assert.deepEqual(trouvees, attendues.map(r => r.migration), `${c.name} : redéfinitions ultérieures du dépôt différentes de REDEFINITIONS`);
  // Une clé mal orthographiée (`rebaseLine`, `ecart`) laisserait l'entrée sans marqueur ou sans écarts, sans rien dire
  // d'utile : seules ces clés existent, et le contrôle précède toute lecture de l'entrée.
  for (const r of attendues) {
    const inconnues = Object.keys(r).filter(cle => !['migration', 'ecarts', 'rebaseline'].includes(cle));
    assert.deepEqual(inconnues, [], `${r.migration} : clé inconnue dans REDEFINITIONS (${c.name}) — clés admises : migration, ecarts, rebaseline`);
  }
  const corps = [propose.body];
  for (const r of attendues) {
    const definitions = definitionsDe(r.migration);
    assert.equal(definitions.length, 1, `${r.migration} : une seule définition de ${c.name}`);
    const [{ header, body }] = definitions;
    assert.equal(header, propose.header, `${r.migration} : en-tête de ${c.name} modifié`);
    assert.equal(body.split(c.correctif).length, 2, `${r.migration} : garde corrigée unique (${c.name})`);
    assert.equal(body.split(c.garde).length, 1, `${r.migration} : garde LIVE revenue (${c.name})`);
    let derive = corps.at(-1);
    for (const [avant, apres] of r.ecarts) {
      assert.equal(derive.split(avant).length, 2, `${r.migration} : écart déclaré absent ou répété (${c.name})`);
      derive = derive.replace(avant, () => apres);
    }
    assert.equal(body, derive, `${r.migration} : autre différence que les écarts déclarés (${c.name})`);
    corps.push(body);
  }
  // Une re-baseline porte l'état de la production : elle couvre aussi les redéfinitions antérieures de la fonction.
  const derniere = attendues.findLastIndex(r => r.rebaseline !== undefined);
  for (const r of attendues.slice(0, derniere + 1)) {
    assert.notEqual(r.rebaseline, undefined, `${r.migration} : marqueur rebaseline absent alors qu’une redéfinition ultérieure de ${c.name} est re-baselinée`);
    assert.ok(typeof r.rebaseline === 'string' && /^#\d+$/.test(r.rebaseline), `${r.migration} : marqueur rebaseline mal formé (« #<numéro de la PR> » attendu, ${c.name})`);
  }
  return { admis: corps.slice(derniere + 1), ecartes: corps.slice(0, derniere + 1), rebaseline: attendues[derniere]?.rebaseline ?? null };
}

// Attributs d'en-tête comparables entre la forme pg_get_functiondef (cette migration, la fixture LIVE : un attribut
// par ligne, identifiants nus) et la forme pg_dump (identifiants cités, clauses regroupées et ordonnées autrement) :
// type de retour, volatilité, SECURITY DEFINER et réglages SET (dont search_path). Les mots-clés ne sont lus que hors
// arguments, littéraux, identifiants cités et commentaires, sans dépendre de l'ordre des clauses ; une forme non lue échoue au lieu
// d'être ignorée. Non comparés : arguments et valeurs par défaut, langage, STRICT, LEAKPROOF, PARALLEL, COST, ROWS.
// Limite du type de retour : le dump qualifie les types hors pg_catalog (« "public"."t" »), la migration non. Aucune
// des 20 fonctions n'en retourne, et la liste est fermée (toute redéfinition garde l'en-tête de cette migration).
const OPTION_ENTETE = /\b(?:LANGUAGE|TRANSFORM|WINDOW|IMMUTABLE|STABLE|VOLATILE|NOT|LEAKPROOF|CALLED|RETURNS|STRICT|EXTERNAL|SECURITY|PARALLEL|COST|ROWS|SUPPORT|SET)\b/i;
export function attributsEntete(header) {
  // Masque de même longueur : littéraux, identifiants cités, commentaires et groupes entre parenthèses (arguments,
  // TABLE(…)) à blanc. Un attribut déplacé dans un commentaire (`/* SECURITY DEFINER */`) ne compte donc pas.
  let masque = '';
  for (let i = 0, profondeur = 0; i < header.length; i++) {
    const ch = header[i];
    let finCommentaire = -1;
    if (ch === '-' && header[i + 1] === '-') {
      const finLigne = header.indexOf('\n', i);
      finCommentaire = finLigne === -1 ? header.length : finLigne;
    } else if (ch === '/' && header[i + 1] === '*') {
      // PostgreSQL imbrique les commentaires de bloc : « /* /* */ SECURITY DEFINER */ » est un seul commentaire.
      let j = i + 2;
      for (let imbrication = 1; imbrication > 0; j += 2) {
        const ouverture = header.indexOf('/*', j);
        const fermeture = header.indexOf('*/', j);
        assert.notEqual(fermeture, -1, `commentaire non fermé dans l’en-tête : ${squash(header)}`);
        if (ouverture !== -1 && ouverture < fermeture) { imbrication += 1; j = ouverture; } else { imbrication -= 1; j = fermeture; }
      }
      finCommentaire = j;
    }
    if (finCommentaire !== -1) {
      masque += ' '.repeat(finCommentaire - i);
      i = finCommentaire - 1;
    } else if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < header.length && !(header[j] === ch && header[j + 1] !== ch)) j += header[j] === ch ? 2 : 1;
      j = Math.min(j, header.length - 1);
      masque += ' '.repeat(j - i + 1);
      i = j;
    } else {
      if (ch === '(') profondeur += 1;
      masque += profondeur > 0 ? ' ' : ch;
      if (ch === ')') profondeur -= 1;
    }
  }
  const retourne = /\bRETURNS\b/i.exec(masque);
  assert.ok(retourne, `en-tête sans RETURNS : ${squash(header)}`);
  const debutType = retourne.index + retourne[0].length;
  const debutOptions = debutType + (OPTION_ENTETE.exec(masque.slice(debutType))?.index ?? masque.length - debutType);
  let options = masque.slice(debutOptions);
  // Clauses SET : nom et liste de valeurs lus dans le texte, puis mises à blanc avant la lecture des mots-clés.
  const reglages = {};
  for (let m; (m = /\bSET\b/i.exec(options));) {
    const debut = debutOptions + m.index;
    const clause = /^SET\s+("?)([A-Za-z_][\w.]*)\1\s*(?:TO\b|=)\s*/i.exec(header.slice(debut));
    assert.ok(clause, `clause SET non lue : ${squash(header)}`);
    const nom = clause[2].toLowerCase();
    assert.ok(!(nom in reglages), `réglage ${nom} posé deux fois : ${squash(header)}`);
    reglages[nom] = [];
    let fin = debut + clause[0].length;
    for (let suite = true; suite;) {
      const valeur = /^(?:'((?:[^']|'')*)'|"((?:[^"]|"")*)"|([A-Za-z_][\w$]*))\s*(,\s*)?/.exec(header.slice(fin));
      assert.ok(valeur, `valeur de ${nom} non lue : ${squash(header)}`);
      reglages[nom].push(valeur[1]?.replace(/''/g, "'") ?? valeur[2]?.replace(/""/g, '"') ?? valeur[3]);
      fin += valeur[0].length;
      suite = Boolean(valeur[4]);
    }
    options = options.slice(0, m.index) + ' '.repeat(fin - debut) + options.slice(fin - debutOptions);
  }
  const volatilites = options.match(/\b(?:IMMUTABLE|STABLE|VOLATILE)\b/gi) ?? [];
  assert.ok(volatilites.length <= 1, `volatilité posée deux fois : ${squash(header)}`);
  return {
    retour: squash(header.slice(debutType, debutOptions).replace(/"/g, '')),
    volatilite: (volatilites[0] ?? 'VOLATILE').toUpperCase(),
    securityDefiner: /\bSECURITY\s+DEFINER\b/i.test(options),
    reglages,
  };
}

// Fonction du lot dans le dump : une seule définition, les attributs d'en-tête de cette migration (toute redéfinition
// déclarée les garde à l'identique) et un corps admis.
export function controlerDansLeDump(c, propose, fonctionsDuDump, options) {
  const enDump = fonctionsDuDump.filter(f => f.schema === 'public' && f.name === c.name);
  assert.equal(enDump.length, 1, `${c.name} : définition absente du dump ou surcharge inattendue`);
  const [{ header, body }] = enDump;
  const attendu = attributsEntete(propose.header);
  assert.ok(attendu.securityDefiner && attendu.reglages.search_path?.length > 0, `${c.name} : SECURITY DEFINER et search_path attendus dans l’en-tête de la migration`);
  const recu = attributsEntete(header);
  assert.deepEqual(recu, attendu, `${c.name} : en-tête du dump ${JSON.stringify(recu)}, attendu ${JSON.stringify(attendu)}`);
  const { admis, ecartes, rebaseline } = corpsAdmisDansLeDump(c, propose, options);
  if (admis.includes(body)) return;
  assert.ok(!ecartes.includes(body), `${c.name} : le dump porte un corps antérieur à la re-baseline ${rebaseline} (retour en arrière, ou marqueur posé avant que le dump soit re-baseliné : il se pose dans la PR de re-baseline)`);
  assert.equal(body, admis.at(-1), `${c.name} : dump non aligné`);
}

// Les 20 fonctions du lot dans un texte de dump : le fichier versionné, ou une copie mutée en mémoire (preuve par
// mutation, le fichier suivi n'est jamais écrit).
export function controlerDump(dumpTexte, options) {
  const fonctionsDuDump = functions(dumpTexte);
  const proposes = functions(read(`supabase/migrations/${MIGRATION}`));
  for (const c of CORRECTIFS) {
    const propose = proposes.find(f => f.schema === 'public' && f.name === c.name);
    assert.ok(propose, `${c.name} : définition absente de ${MIGRATION}`);
    controlerDansLeDump(c, propose, fonctionsDuDump, options);
  }
}

// Règle auth.uid : appliquée à toutes les migrations à partir de celle-ci mais,
// dans le dump, seulement aux fonctions de ce lot et de REVUES (verrou de
// régression). Le reste du dump (34 occurrences dans 31 fonctions SECURITY
// DEFINER au 03/11, colonnes NOT NULL ou contexte système pour la plupart) est
// hors périmètre : DOC §3.
const PERIMETRE_UID = new Set([...CORRECTIFS.map(c => c.name), ...REVUES.map(r => r.fonction)]);
const dansPerimetre = hit => hit.regle !== 'auth.uid' || PERIMETRE_UID.has(hit.fonction);

// Branches B9 du 02/11 dont la migration précède celle-ci (DOC §7).
const FRERES = [
  ['fix/score-matching-inconnu-null', '20261102204820'],
  [SCANNER_B9.branche, SCANNER_B9.dependance.slice(0, 14)],
  ['fix/contestation-paiement-soignant', '20261102205808'],
  [B5B.branche, B5B.dependance.slice(0, 14)],
];

// ── Tests ──────────────────────────────────────────────────────────────────

test('le scanner reconnaît les formes NULL connues et leurs corrections', () => {
  const fn = body => ({ name: 'f', body, securityDefiner: true });
  const bad = [
    'BEGIN IF x.etablissement_id != mon_etablissement_id() AND NOT est_admin() THEN RETURN 1; END IF; END;',
    'BEGIN IF NOT (est_admin() OR x.etablissement_id = public.mon_etablissement_id()) THEN RETURN 1; END IF; END;',
    'DECLARE v uuid := mon_etablissement_id(); BEGIN IF x <> v AND NOT est_admin() THEN RETURN 1; END IF; END;',
    'BEGIN ok := est_admin() OR x = mon_etablissement_id(); IF NOT ok THEN RETURN 1; END IF; END;',
    'BEGIN IF NOT est_admin_etablissement() AND NOT est_admin() THEN RETURN 1; END IF; END;',
    'BEGIN IF NOT (est_admin() OR public.est_admin_etablissement()) THEN RETURN 1; END IF; END;',
    // NOT lie moins fort que = : `NOT x = y` vaut `NOT (x = y)`, donc NULL.
    'BEGIN IF NOT x.etablissement_id = mon_etablissement_id() THEN RETURN 1; END IF; END;',
    'BEGIN IF NOT mon_etablissement_id() = x.etablissement_id AND NOT est_admin() THEN RETURN 1; END IF; END;',
    // Colonne nullable comparée à auth.uid() (mission non assignée).
    'BEGIN IF NOT COALESCE(v_mission.etablissement_id = mon_etablissement_id(), false) AND NOT est_admin() AND v_mission.soignant_assigne_id != auth.uid() THEN RETURN 1; END IF; END;',
    'BEGIN IF NOT COALESCE(v_mission.etablissement_id = mon_etablissement_id(), false) AND v_mission.soignant_assigne_id <> auth.uid() THEN RETURN 1; END IF; END;',
    'BEGIN IF NOT (v_mission.soignant_assigne_id = auth.uid() OR est_admin()) THEN RETURN 1; END IF; END;',
    'BEGIN IF NOT v_mission.soignant_assigne_id = auth.uid() THEN RETURN 1; END IF; END;',
    'DECLARE v_uid uuid := auth.uid(); BEGIN IF v_uid IS NULL THEN RETURN 0; END IF; IF v_mission.soignant_assigne_id != v_uid THEN RETURN 1; END IF; END;',
    'BEGIN v_is_soignant := v_mission.soignant_assigne_id = auth.uid(); IF NOT v_is_soignant THEN RETURN 1; END IF; END;',
  ];
  const good = [
    'BEGIN IF NOT COALESCE(x.etablissement_id = mon_etablissement_id(), false) AND NOT est_admin() THEN RETURN 1; END IF; END;',
    'BEGIN IF x.etablissement_id IS DISTINCT FROM mon_etablissement_id() AND NOT est_admin() THEN RETURN 1; END IF; END;',
    'BEGIN IF mon_etablissement_id() IS NULL OR mon_etablissement_id() <> p THEN RETURN 1; END IF; END;',
    'BEGIN IF NOT EXISTS (SELECT 1 FROM m WHERE m.etablissement_id = mon_etablissement_id()) THEN RETURN 1; END IF; END;',
    'BEGIN IF x = mon_etablissement_id() THEN RETURN 1; END IF; END;',
    "BEGIN IF NOT COALESCE(est_admin_etablissement(), false) THEN RETURN 1; END IF; -- x != mon_etablissement_id()\n RAISE 'a != mon_etablissement_id()'; END;",
    'DECLARE v uuid := mon_etablissement_id(); BEGIN IF v IS NULL THEN RETURN 1; END IF; IF x <> v THEN RETURN 2; END IF; END;',
    // Formes corrigées de ce lot (fn_presences_detail_mission).
    'BEGIN IF NOT COALESCE(v_mission.etablissement_id = mon_etablissement_id(), false) AND NOT est_admin() AND NOT COALESCE(v_mission.soignant_assigne_id = auth.uid(), false) THEN RETURN 1; END IF; END;',
    'BEGIN IF v_mission.soignant_assigne_id IS DISTINCT FROM auth.uid() THEN RETURN 1; END IF; END;',
    'BEGIN IF v_mission.soignant_assigne_id IS NULL OR v_mission.soignant_assigne_id != auth.uid() THEN RETURN 1; END IF; END;',
    'BEGIN IF v_mission.soignant_assigne_id = auth.uid() THEN RETURN 1; END IF; END;',
    'BEGIN IF NOT EXISTS (SELECT 1 FROM p WHERE p.soignant_id = auth.uid()) THEN RETURN 1; END IF; END;',
  ];
  for (const body of bad) assert.ok(scan(fn(body)).length > 0, body);
  for (const body of good) assert.deepEqual(scan(fn(body)), [], body);
  // Choix conservateur (DOC §3) : la forme sûre « COALESCE à l'usage » reste
  // signalée, faute de suivi du flot de données ; elle passe par REVUES + preuve.
  const coalesceALUsage = 'BEGIN ok := x.etablissement_id = mon_etablissement_id(); IF NOT COALESCE(ok, false) THEN RETURN 1; END IF; END;';
  assert.deepEqual(scan(fn(coalesceALUsage)).map(h => [h.kind, h.target, h.regle]), [['ASSIGN', 'ok', 'mon_etablissement_id']]);
});

test('REVUES conditionnées : la preuve suit la redéfinition la plus récente (verrou d’ordre de merge)', () => {
  const r = { fonction: 'f', dependance: '20261102210943_b.sql', preuve: 'NOT COALESCE(ok, false)' };
  const def = corps => `CREATE OR REPLACE FUNCTION public.f() RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $x$ ${corps} $x$;`;
  const vuln = def('BEGIN ok := x = mon_etablissement_id(); IF NOT ok THEN RETURN; END IF; END;');
  const corrige = def('BEGIN ok := x = mon_etablissement_id(); IF NOT COALESCE(ok, false) THEN RETURN; END IF; END;');
  const commentaire = def('BEGIN -- NOT COALESCE(ok, false)\n ok := x = mon_etablissement_id(); IF NOT ok THEN RETURN; END IF; END;');
  const cas = (migrations, fichiers, dump) => preuveTenue(r, { migrations, lire: name => fichiers[name], dump });
  // PR B9 dépendante non mergée, dump LIVE vulnérable : refus.
  assert.equal(cas(['20261109010957_ce_lot.sql'], { '20261109010957_ce_lot.sql': '' }, vuln), false);
  // Preuve en commentaire seulement : refus.
  assert.equal(cas([], {}, commentaire), false);
  // PR B9 mergée (migration présente), dump pas encore re-baseliné : accepté.
  assert.equal(cas(['20261102210943_b.sql', '20261109010957_ce_lot.sql'], { '20261102210943_b.sql': corrige, '20261109010957_ce_lot.sql': '' }, vuln), true);
  // Une migration ultérieure redéfinit sans le correctif : refus.
  assert.equal(cas(['20261102210943_b.sql', '20261104000000_regression.sql'], { '20261102210943_b.sql': corrige, '20261104000000_regression.sql': vuln }, corrige), false);
  // Dump re-baseliné après déploiement : accepté.
  assert.equal(cas([], {}, corrige), true);
});

test('dump : aucune garde SECURITY DEFINER NULL hors liste revue, aucune entrée sans objet', () => {
  const hits = scanSql(read('supabase/schema/public.sql')).filter(dansPerimetre);
  const nonRevues = hits.filter(hit => !revue(hit));
  assert.deepEqual(nonRevues, [], `Gardes de refus NULL sur mon_etablissement_id()/auth.uid()/est_admin_etablissement() : ${JSON.stringify(nonRevues, null, 1)}`);
  for (const r of REVUES) {
    assert.ok(hits.some(hit => revue(hit) === r), `Entrée revue sans objet (gap fermé ?) : ${r.fonction} ${r.motif} — retirer de REVUES et mettre ${DOC} à jour`);
    assert.ok(r.raison.length > 40, r.fonction);
  }
  assert.deepEqual([...new Set(hits.map(h => h.fonction))].sort(), [...new Set(REVUES.map(r => r.fonction))].sort());
});

test('ordre de merge : les correctifs B9 dont dépendent les entrées revues sont mergés', () => {
  for (const r of REVUES.filter(entree => entree.preuve)) {
    const { source, dependanceMergee } = corpsEffectif(r);
    assert.ok(preuveTenue(r), `${r.fonction} (${r.motif}) : preuve « ${r.preuve} » absente de ${source}. `
      + (dependanceMergee
        ? 'La redéfinition la plus récente a perdu le correctif.'
        : `Merger d’abord ${r.branche} (${r.dependance}), puis rebaser cette branche : DOC §7.`));
  }
});

test('migrations à partir de celle-ci : aucune nouvelle garde NULL', () => {
  const recentes = migrationsDuDepot().filter(name => name >= MIGRATION);
  assert.ok(recentes.includes(MIGRATION));
  for (const name of recentes) {
    const nonRevues = scanSql(read(`supabase/migrations/${name}`)).filter(hit => !revue(hit));
    assert.deepEqual(nonRevues, [], `${name} : ${JSON.stringify(nonRevues, null, 1)}`);
  }
});

test('migration : une seule migration, postérieure au registre distant et à #1124, aucune empreinte en dur', () => {
  const fichiers = migrationsDuDepot().filter(name => name.endsWith('_gardes_null_security_definer.sql'));
  assert.deepEqual(fichiers, [MIGRATION]);
  const version = MIGRATION.slice(0, 14);
  assert.ok(version > DERNIERE_VERSION_DISTANTE, `${version} doit suivre la dernière version distante ${DERNIERE_VERSION_DISTANTE}`);
  assert.ok(version > MIGRATION_1124, `${version} doit suivre la migration de #1124 (${MIGRATION_1124})`);
  for (const chemin of FICHIERS_DU_LOT) {
    assert.doesNotMatch(read(chemin), /[0-9a-fA-F]{32,}/, `${chemin} : chaîne hexadécimale ≥ 32 (empreinte en dur)`);
  }
  assert.doesNotMatch(read(LIVE), /^\s*(?:BEGIN|COMMIT|ROLLBACK);\s*$/m);
});

test('migration : une seule différence (la garde) depuis chaque corps LIVE, dump aligné', () => {
  const migration = read(`supabase/migrations/${MIGRATION}`);
  const dump = functions(read('supabase/schema/public.sql'));
  const live = functions(read(LIVE));
  const bodies = functions(migration);
  assert.equal(CORRECTIFS.length, 20);
  assert.deepEqual(bodies.map(f => f.name), CORRECTIFS.map(c => c.name));
  assert.deepEqual(live.map(f => f.name), CORRECTIFS.map(c => c.name));
  CORRECTIFS.forEach((c, i) => {
    const propose = bodies[i];
    const avant = live[i];
    assert.ok(propose.securityDefiner && avant.securityDefiner, `${c.name} : SECURITY DEFINER`);
    // En-tête pg_get_functiondef identique (signature, résultat, langage, sécurité, search_path).
    assert.equal(propose.header, avant.header, `${c.name} : en-tête modifié`);
    assert.equal(avant.body.split(c.garde).length, 2, `${c.name} : garde LIVE unique`);
    assert.equal(avant.body.split(c.correctif).length, 1, `${c.name} : correctif déjà présent dans le LIVE`);
    assert.equal(propose.body.split(c.correctif).length, 2, `${c.name} : garde corrigée unique`);
    assert.equal(propose.body.split(c.garde).length, 1, `${c.name} : garde LIVE encore présente`);
    // Seule la garde diffère du LIVE (comparaison texte à texte, empreintes calculées).
    assert.equal(md5(propose.body.replace(c.correctif, c.garde)), md5(avant.body), `${c.name} : autre différence que la garde`);
    assert.equal(propose.body.replace(c.correctif, c.garde), avant.body);
    // Dump : attributs d'en-tête de cette migration ; corps de cette migration ou d'une redéfinition ultérieure
    // déclarée, et seulement le dernier corps déclaré une fois la redéfinition re-baselinée.
    controlerDansLeDump(c, propose, dump);
    // Manifeste du préflight : ordre, signature, garde LIVE et correctif en littéraux SQL.
    assert.ok(migration.includes(`      (${i + 1}, '${c.signature}',\n`), `${c.name} : ligne ${i + 1} du manifeste`);
    assert.ok(migration.includes(`       ${litteralSql(c.garde)},\n       ${litteralSql(c.correctif)})`), `${c.name} : garde et correctif du manifeste`);
  });
  const squelette = migration.replace(/--[^\n]*/g, '').replace(/\$fonction\$[\s\S]*?\$fonction\$/g, () => '$fonction$ $fonction$');
  // Seule table créée : la table temporaire du préflight (ON COMMIT DROP).
  assert.doesNotMatch(squelette.replace(/\) ON COMMIT DROP;/, ');'), /\b(?:GRANT|REVOKE|DROP|ALTER\s+FUNCTION|ALTER\s+TABLE|TRUNCATE|DELETE\s+FROM)\b/i);
  assert.deepEqual([...squelette.matchAll(/INSERT\s+INTO\s+([\w.]+)/gi)].map(m => m[1]), ['_gardes_null_avant']);
  assert.match(squelette, /CREATE TEMP TABLE _gardes_null_avant \([\s\S]*?\) ON COMMIT DROP;/);
  assert.doesNotMatch(migration, /^[ \t]*(?:BEGIN|COMMIT|ROLLBACK);[ \t]*$/m);
  assert.deepEqual([...squelette.matchAll(/UPDATE\s+([\w.]+)/gi)].map(m => m[1]), ['private.security_definer_inventory']);
  assert.ok(squelette.indexOf('$gardes_null_avant$;') < squelette.indexOf('CREATE OR REPLACE FUNCTION'));
  assert.ok(squelette.lastIndexOf('CREATE OR REPLACE FUNCTION') < squelette.indexOf('DO $gardes_null_apres$'));
  assert.equal([...squelette.matchAll(/CREATE OR REPLACE FUNCTION/g)].length, 20);
  // Préflight : garde LIVE exactement une fois, correctif absent, inventaire = md5 calculé du LIVE.
  assert.match(squelette, /pg_catalog\.replace\(p\.prosrc, r\.ancienne_garde, ''\)\)\)\s*\/ pg_catalog\.length\(r\.ancienne_garde\) <> 1/);
  assert.match(squelette, /pg_catalog\.strpos\(p\.prosrc, r\.nouvelle_garde\) > 0/);
  assert.match(squelette, /i\.definition_md5 = pg_catalog\.md5\(p\.prosrc\)\)/);
  assert.match(squelette, /SELECT pg_catalog\.count\(\*\) FROM _gardes_null_avant\) <> 20 THEN/);
  // Postflight : seule la garde diffère, inventaire suivi, rejeu impossible.
  assert.match(squelette, /pg_catalog\.md5\(pg_catalog\.replace\(r\.nouveau_prosrc, r\.nouvelle_garde, r\.ancienne_garde\)\)\s*IS DISTINCT FROM pg_catalog\.md5\(r\.ancien_prosrc\)/);
  assert.match(squelette, /r\.nouvelle_acl IS DISTINCT FROM r\.ancienne_acl/);
  assert.match(squelette, /SET definition_md5 = pg_catalog\.md5\(r\.nouveau_prosrc\)/);
  assert.match(squelette, /AND i\.definition_md5 = pg_catalog\.md5\(r\.ancien_prosrc\);/);
  assert.match(squelette, /IF n <> 20 THEN/);
  assert.doesNotMatch(squelette, /'fn_etat_pointage_mission\(/);
  // Hors périmètre volontaire : fin rétroactive (B9 scanner), état de pointage
  // (B5b), helpers d'identité, volet 2 du helper et fonctions de #1124.
  assert.doesNotMatch(squelette, /FUNCTION\s+public\.(?:fn_declarer_fin_retroactive|fn_etat_pointage_mission|est_admin_etablissement|mon_etablissement_id|dec_proteger_\w+|fn_protect_\w+|fn_mes_dpae|fn_rappel_dpae_quotidien|fn_pointer_arrivee|fn_annuler_candidature_soignant|dec_email_contrat_signe_complet)\(/);
});

test('dump aligné : une redéfinition ultérieure est déclarée, garde le correctif, ne diffère que par ses écarts, et son marqueur de re-baseline écarte le corps d’avant', () => {
  const c = { name: 'f', garde: 'IF a != b THEN', correctif: 'IF NOT COALESCE(a = b, false) THEN' };
  const def = (corps, entete = 'RETURNS void LANGUAGE plpgsql SECURITY DEFINER') => `CREATE OR REPLACE FUNCTION public.f() ${entete} AS $x$${corps}$x$;`;
  const corrige = ' BEGIN IF NOT COALESCE(a = b, false) THEN RETURN; END IF; PERFORM g(1); END; ';
  const suite = corrige.replace('g(1)', 'g(1, 2)');
  const encore = suite.replace('g(1, 2)', 'g(1, 2, 3)');
  const propose = functions(def(corrige))[0];
  const ulterieure = '20261214090000_suite.sql';
  const seconde = '20261220090000_encore.sql';
  const declarees = { f: [{ migration: ulterieure, ecarts: [['g(1)', 'g(1, 2)']] }] };
  const etat = (fichiers, declarations = declarees) => corpsAdmisDansLeDump(c, propose,
    { migrations: Object.keys(fichiers).sort(), lire: name => fichiers[name], declarees: declarations });
  const cas = (...args) => etat(...args).admis;
  // Aucune redéfinition : seul le corps de la migration est admis ; une définition antérieure ne compte pas.
  assert.deepEqual(cas({ [MIGRATION]: def(corrige) }, {}), [corrige]);
  assert.deepEqual(cas({ '20261102210943_avant.sql': def('x'), [MIGRATION]: def(corrige) }, {}), [corrige]);
  // Redéfinition déclarée, dérivée par son seul écart, dump pas encore re-baseliné (marqueur absent) : le corps
  // d'avant et le nouveau sont admis, rien d'autre.
  assert.deepEqual(etat({ [MIGRATION]: def(corrige), [ulterieure]: def(suite) }), { admis: [corrige, suite], ecartes: [], rebaseline: null });
  // Marqueur posé par la re-baseline : seul le dernier corps déclaré reste admis, celui d'avant est écarté.
  const marquees = (...marqueurs) => ({ f: [
    { migration: ulterieure, ecarts: [['g(1)', 'g(1, 2)']], ...marqueurs[0] },
    { migration: seconde, ecarts: [['g(1, 2)', 'g(1, 2, 3)']], ...marqueurs[1] },
  ].slice(0, marqueurs.length) });
  assert.deepEqual(etat({ [MIGRATION]: def(corrige), [ulterieure]: def(suite) }, marquees({ rebaseline: '#7' })),
    { admis: [suite], ecartes: [corrige], rebaseline: '#7' });
  // Deux redéfinitions : la re-baseline de la première laisse la fenêtre de la seconde ouverte ; celle de la seconde
  // couvre aussi la première, dont le marqueur est alors exigé ; un marqueur qui n'est pas « #<numéro> » est refusé.
  const deux = { [MIGRATION]: def(corrige), [ulterieure]: def(suite), [seconde]: def(encore) };
  assert.deepEqual(etat(deux, marquees({}, {})), { admis: [corrige, suite, encore], ecartes: [], rebaseline: null });
  assert.deepEqual(etat(deux, marquees({ rebaseline: '#7' }, {})), { admis: [suite, encore], ecartes: [corrige], rebaseline: '#7' });
  assert.deepEqual(etat(deux, marquees({ rebaseline: '#7' }, { rebaseline: '#9' })), { admis: [encore], ecartes: [corrige, suite], rebaseline: '#9' });
  assert.throws(() => etat(deux, marquees({}, { rebaseline: '#9' })), /marqueur rebaseline absent alors qu’une redéfinition ultérieure de f est re-baselinée/);
  for (const malForme of [1256, '1256', '#', true, null, '']) {
    assert.throws(() => etat(deux, marquees({ rebaseline: malForme }, {})), /marqueur rebaseline mal formé/, String(malForme));
  }
  // Clé mal orthographiée : l'entrée serait lue comme sans marqueur et le corps d'avant resterait admis sans rien dire.
  for (const faute of ['rebaseLine', 'rebase', 'ecart']) {
    assert.throws(() => etat(deux, marquees({ [faute]: '#7' }, {})), /clé inconnue dans REDEFINITIONS/, faute);
  }
  // `ecart` à la place de `ecarts` : même message, pas une erreur de lecture de l'entrée.
  assert.throws(() => etat(deux, { f: [{ migration: ulterieure, ecart: [['g(1)', 'g(1, 2)']] }, { migration: seconde, ecarts: [['g(1, 2)', 'g(1, 2, 3)']] }] }),
    /clé inconnue dans REDEFINITIONS/);
  // Redéfinition non déclarée, ou déclaration sans migration : refus.
  assert.throws(() => cas({ [MIGRATION]: def(corrige), [ulterieure]: def(suite) }, {}), /différentes de REDEFINITIONS/);
  assert.throws(() => cas({ [MIGRATION]: def(corrige) }), /différentes de REDEFINITIONS/);
  // Correctif perdu, garde LIVE revenue, en-tête modifié, autre différence, écart déclaré introuvable : refus.
  assert.throws(() => cas({ [ulterieure]: def(suite.replace(c.correctif, c.garde)) }), /garde corrigée unique/);
  assert.throws(() => cas({ [ulterieure]: def(suite + c.garde) }), /garde LIVE revenue/);
  assert.throws(() => cas({ [ulterieure]: def(suite, 'RETURNS void LANGUAGE plpgsql') }), /en-tête de f modifié/);
  assert.throws(() => cas({ [ulterieure]: def(suite.replace('RETURN;', 'RETURN ;')) }), /autre différence que les écarts déclarés/);
  assert.throws(() => cas({ [ulterieure]: def(corrige) }, { f: [{ migration: ulterieure, ecarts: [['g(9)', 'g(1)']] }] }), /écart déclaré absent ou répété/);
});

test('en-tête : mêmes attributs lus dans la forme pg_get_functiondef et la forme pg_dump, tout écart vu', () => {
  const attendu = { retour: 'TABLE(id uuid, stable boolean)', volatilite: 'STABLE', securityDefiner: true, reglages: { search_path: ['public', 'extensions'] } };
  // Mots-clés dans une valeur par défaut et dans un nom de colonne : jamais lus comme attributs.
  const migration = "CREATE OR REPLACE FUNCTION public.f(p_id uuid, p_type text DEFAULT 'SECURITY DEFINER SET (x'::text)\n RETURNS TABLE(id uuid, stable boolean)\n LANGUAGE plpgsql\n STABLE\n SECURITY DEFINER\n SET search_path TO 'public', 'extensions'\n";
  const dump = 'CREATE OR REPLACE FUNCTION "public"."f"("p_id" "uuid", "p_type" "text" DEFAULT \'SECURITY DEFINER SET (x\'::"text") RETURNS TABLE("id" "uuid", "stable" boolean)\n    LANGUAGE "plpgsql" STABLE SECURITY DEFINER\n    SET "search_path" TO \'public\', \'extensions\'\n    ';
  assert.deepEqual(attributsEntete(migration), attendu);
  assert.deepEqual(attributsEntete(dump), attendu);
  // Ordre des clauses, casse des mots-clés, « = » et valeurs nues : mêmes attributs.
  assert.deepEqual(attributsEntete('create or replace function public.f(p_id uuid) returns TABLE(id uuid, stable boolean) set search_path = public, extensions security definer stable language plpgsql '), attendu);
  // Défauts : VOLATILE sans mot-clé, SECURITY INVOKER sans SECURITY DEFINER, aucun réglage ; liste vide et second réglage lus.
  assert.deepEqual(attributsEntete('CREATE OR REPLACE FUNCTION public.g() RETURNS timestamp with time zone LANGUAGE sql '),
    { retour: 'timestamp with time zone', volatilite: 'VOLATILE', securityDefiner: false, reglages: {} });
  assert.deepEqual(attributsEntete('CREATE OR REPLACE FUNCTION "public"."g"() RETURNS SETOF "record"\n    LANGUAGE "plpgsql" IMMUTABLE STRICT SECURITY DEFINER PARALLEL SAFE\n    SET "search_path" TO \'\'\n    SET "statement_timeout" TO \'5s\'\n    '),
    { retour: 'SETOF record', volatilite: 'IMMUTABLE', securityDefiner: true, reglages: { search_path: [''], statement_timeout: ['5s'] } });
  // Chaque écart de la forme pg_dump change l'attribut correspondant, et lui seul.
  for (const [avant, apres, ecart] of [
    [' SECURITY DEFINER', '', { securityDefiner: false }],
    [' SECURITY DEFINER', ' SECURITY INVOKER', { securityDefiner: false }],
    ["'public', 'extensions'", "'extensions', 'public'", { reglages: { search_path: ['extensions', 'public'] } }],
    ["'public', 'extensions'", "'public'", { reglages: { search_path: ['public'] } }],
    ["'public', 'extensions'", "''", { reglages: { search_path: [''] } }],
    ['    SET "search_path" TO \'public\', \'extensions\'\n', '', { reglages: {} }],
    [' STABLE', '', { volatilite: 'VOLATILE' }],
    [' STABLE', ' IMMUTABLE', { volatilite: 'IMMUTABLE' }],
    ['"stable" boolean', '"stable" "text"', { retour: 'TABLE(id uuid, stable text)' }],
  ]) {
    assert.equal(dump.split(avant).length, 2, avant);
    assert.deepEqual(attributsEntete(dump.replace(avant, () => apres)), { ...attendu, ...ecart }, `${avant} → ${apres}`);
  }
  // Un attribut déplacé dans un commentaire n'est pas un attribut ; un commentaire ne masque rien d'autre.
  for (const commentaire of [' /* SECURITY DEFINER */', ' -- SECURITY DEFINER\n   ', ' /* /* */ SECURITY DEFINER */', ' /* a /* b /* c */ */ SECURITY DEFINER */']) {
    assert.deepEqual(attributsEntete(dump.replace(' SECURITY DEFINER', () => commentaire)), { ...attendu, securityDefiner: false }, commentaire);
  }
  assert.deepEqual(attributsEntete(dump.replace(' STABLE', () => ' /* IMMUTABLE */ STABLE -- VOLATILE\n   ')), attendu);
  assert.deepEqual(attributsEntete(dump.replace(' STABLE', () => ' /* /* IMMUTABLE */ VOLATILE */ STABLE /**/')), attendu);
  // Formes non lues : refus explicite, jamais un attribut ignoré.
  assert.throws(() => attributsEntete('CREATE OR REPLACE FUNCTION public.g() RETURNS void LANGUAGE sql SET search_path FROM CURRENT '), /clause SET non lue/);
  assert.throws(() => attributsEntete("CREATE OR REPLACE FUNCTION public.g() RETURNS void LANGUAGE sql SET search_path TO 'a' SET search_path TO 'b' "), /réglage search_path posé deux fois/);
  assert.throws(() => attributsEntete('CREATE OR REPLACE FUNCTION public.g() RETURNS void LANGUAGE sql STABLE IMMUTABLE '), /volatilité posée deux fois/);
  assert.throws(() => attributsEntete('CREATE OR REPLACE FUNCTION public.g() LANGUAGE sql '), /en-tête sans RETURNS/);
  for (const nonFerme of [' /* SECURITY DEFINER', ' /* /* */ SECURITY DEFINER', ' /*/ SECURITY DEFINER']) {
    assert.throws(() => attributsEntete(dump.replace(' SECURITY DEFINER', () => nonFerme)), /commentaire non fermé dans l’en-tête/, nonFerme);
  }
});

test('dump muté en mémoire : en-tête sans SECURITY DEFINER ou au search_path modifié et retour au corps d’avant une re-baseline échouent, dump intact accepté', () => {
  const dump = read('supabase/schema/public.sql');
  const enDump = functions(dump);
  const proposes = functions(read(`supabase/migrations/${MIGRATION}`));
  // Mutation d'un fragment présent une seule fois dans le texte du dump ; le fichier suivi n'est jamais écrit.
  const muter = (avant, apres) => {
    assert.notEqual(apres, avant, 'mutation sans effet');
    assert.equal(dump.split(avant).length, 2, 'fragment à muter absent ou répété dans le dump');
    return dump.replace(avant, () => apres);
  };
  // Le lot C des clés API a été re-baseliné par #1256 : son marqueur reste posé (le retirer rouvrirait le dump au
  // corps d'avant sans alerte), et la preuve du retour en arrière qui suit n'est pas vide.
  assert.equal(REDEFINITIONS.fn_enregistrer_numero_dpae[0].rebaseline, '#1256', 'lot C des clés API : marqueur de la re-baseline #1256 à conserver');
  // Dump intact : accepté.
  controlerDump(dump);
  let retours = 0;
  for (const c of CORRECTIFS) {
    const propose = proposes.find(f => f.name === c.name);
    const { header, body } = enDump.find(f => f.schema === 'public' && f.name === c.name);
    const controler = (texte, options) => controlerDansLeDump(c, propose, functions(texte), options);
    // En-tête : SECURITY DEFINER retiré, search_path vidé, allongé ou retiré, volatilité ou type de retour changés.
    for (const [motif, remplacement] of [
      [/\s+SECURITY\s+DEFINER\b/, ''],
      [/(\bSET\s+"?search_path"?\s+TO\s+)[^\n]*/, "$1''"],
      [/(\bSET\s+"?search_path"?\s+TO\s+)/, "$1'pg_temp', "],
      [/\s+SET\s+"?search_path"?\s+TO\s+[^\n]*/, ''],
      [/(\bLANGUAGE\s+"?plpgsql"?)/, '$1 STABLE'],
      [/\bRETURNS\s[^\n]*/, 'RETURNS "text"'],
    ]) {
      assert.throws(() => controler(muter(header, header.replace(motif, remplacement))),
        new RegExp(` ${c.name} : en-tête du dump \\{`), `${c.name} : ${motif}`);
    }
    // Corps : chaque corps admis est accepté ; un corps d'avant la dernière re-baseline est refusé, et de nouveau
    // admis si le marqueur est retiré (fenêtre entre le merge de la migration et la re-baseline).
    const { admis, ecartes } = corpsAdmisDansLeDump(c, propose);
    const sansMarqueur = { ...REDEFINITIONS, [c.name]: (REDEFINITIONS[c.name] ?? []).map(({ rebaseline, ...r }) => r) };
    assert.deepEqual(corpsAdmisDansLeDump(c, propose, { declarees: sansMarqueur }), { admis: [...ecartes, ...admis], ecartes: [], rebaseline: null });
    controler(dump, { declarees: sansMarqueur });
    for (const autre of admis.filter(corps => corps !== body)) controler(muter(body, autre));
    for (const ancien of ecartes.filter(corps => !admis.includes(corps))) {
      const texte = muter(body, ancien);
      assert.throws(() => controler(texte), new RegExp(` ${c.name} : le dump porte un corps antérieur à la re-baseline #\\d+ `));
      controler(texte, { declarees: sansMarqueur });
      retours += 1;
    }
    // Corps qui n'est celui d'aucune définition déclarée : refusé, avec ou sans marqueur.
    const inconnu = muter(body, `${body}-- dérive\n`);
    assert.throws(() => controler(inconnu), new RegExp(` ${c.name} : dump non aligné`));
    assert.throws(() => controler(inconnu, { declarees: sansMarqueur }), new RegExp(` ${c.name} : dump non aligné`));
  }
  assert.ok(retours > 0, 'aucun retour en arrière éprouvé : aucune redéfinition re-baselinée');
});

test('recette SQL sous ROLLBACK branchée dans validate-pr, documentation et ordre de merge présents', () => {
  const sql = read(SQL_SUITE);
  const workflow = read('.github/workflows/validate-pr.yml');
  assert.ok(workflow.includes(`            ${SQL_SUITE}\n`), 'suite SQL absente de SQL_TESTS');
  assert.ok(workflow.includes('node --test tests/node/gardes-null-security-definer.node.mjs'));
  assert.match(sql, /^BEGIN;$/m);
  assert.match(sql, /ROLLBACK;\s*$/);
  assert.match(sql, /RAISE EXCEPTION USING ERRCODE = 'JGN01'/);
  for (const c of CORRECTIFS) {
    assert.ok(sql.includes(`public.${c.name}(`), `${c.name} absente de la recette SQL`);
    // Contrôle d'installation de la recette : garde corrigée et garde LIVE en littéraux, aucune empreinte.
    assert.ok(sql.includes(`        ('${c.signature}',\n         ${litteralSql(c.garde)},\n         ${litteralSql(c.correctif)})`),
      `${c.name} : contrôle d'installation absent de la recette SQL`);
  }
  assert.match(sql, /AND i\.definition_md5 = pg_catalog\.md5\(p\.prosrc\)/);
  assert.match(sql, /public\.fn_regenerer_qr_mission\(/);
  assert.doesNotMatch(sql, /public\.fn_etat_pointage_mission\(/);
  const doc = read(DOC);
  const migration = read(`supabase/migrations/${MIGRATION}`);
  for (const r of REVUES) assert.ok(doc.includes(r.fonction), `${r.fonction} non instruite dans ${DOC}`);
  for (const [branche, version] of FRERES) {
    assert.ok(doc.includes(branche) && doc.includes(version), `${branche} (${version}) absente de l’ordre de merge de ${DOC}`);
    assert.ok(migration.includes(branche) && migration.includes(version), `${branche} (${version}) absente de l’en-tête de la migration`);
  }
});

test('PL/pgSQL : aucun CASE nu dans une condition IF des fichiers SQL du lot (le THEN du CASE clôturerait le IF)', () => {
  assert.deepEqual(casesNonParentheses("BEGIN IF x IS DISTINCT FROM CASE a WHEN 1 THEN 2 END THEN NULL; END IF; END;").length, 1);
  assert.deepEqual(casesNonParentheses("BEGIN IF x IS DISTINCT FROM (CASE a WHEN 1 THEN 2 END) THEN NULL; END IF; v := CASE WHEN b THEN 1 END; END;"), []);
  for (const chemin of FICHIERS_SQL_DU_LOT) {
    assert.deepEqual(casesNonParentheses(read(chemin)), [], chemin);
  }
});

test('verrou double facturation : seconde migration distincte, REVOKE exact, gardes calculées, dump aligné', () => {
  const sql = read(`supabase/migrations/${MIGRATION_VERROU}`);
  const verrous = migrationsDuDepot().filter(name => name.endsWith('_verrou_double_facturation_generer_facture.sql'));
  assert.deepEqual(verrous, [MIGRATION_VERROU]);
  assert.ok(MIGRATION_VERROU.slice(0, 14) > MIGRATION.slice(0, 14), 'le verrou suit la migration des gardes NULL');
  assert.ok(sql.replace(/\n-- /g, ' ').includes('Décision prise par Claude sur délégation explicite de Gabrielle du 08/11/2026'));
  const squelette = sql.replace(/--[^\n]*/g, '');
  assert.doesNotMatch(sql, /^[ \t]*(?:BEGIN|COMMIT|ROLLBACK);[ \t]*$/m);
  assert.doesNotMatch(squelette, /\bGRANT\b|CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION|\bDROP\b|\bTRUNCATE\b|DELETE\s+FROM|INSERT\s+INTO/i);
  assert.deepEqual([...squelette.matchAll(/^REVOKE[^;]*;/gm)].map(m => m[0]),
    ['REVOKE EXECUTE ON FUNCTION public.fn_generer_facture(uuid) FROM PUBLIC, anon, authenticated;']);
  assert.deepEqual([...squelette.matchAll(/UPDATE\s+([\w.]+)/gi)].map(m => m[1]), ['private.security_definer_inventory']);
  assert.ok(squelette.indexOf('$verrou_facture_avant$;') < squelette.indexOf('REVOKE EXECUTE'));
  assert.ok(squelette.indexOf('REVOKE EXECUTE') < squelette.indexOf('DO $verrou_facture_apres$'));
  for (const garde of ['VERROU_FACTURE_PREFLIGHT_SOURCE_DRIFT', 'VERROU_FACTURE_PREFLIGHT_ACL_DRIFT',
    'VERROU_FACTURE_PREFLIGHT_INVENTAIRE_DRIFT', 'VERROU_FACTURE_PREFLIGHT_APPELANT_INTERNE',
    'VERROU_FACTURE_PREFLIGHT_APPELANT_CRON', 'VERROU_FACTURE_POSTFLIGHT_CORPS', 'VERROU_FACTURE_POSTFLIGHT_ACL',
    'VERROU_FACTURE_POSTFLIGHT_INVENTAIRE']) assert.ok(squelette.includes(garde), garde);
  // Le préflight exige le corps corrigé par la première migration (ordre des deux migrations).
  const facture = CORRECTIFS.find(c => c.name === 'fn_generer_facture');
  assert.ok(squelette.includes(`'${facture.correctif.trim()}'`), 'garde NULL-safe exigée par le préflight');
  assert.match(squelette, /SET categorie = 'SERVICE_ONLY_REVOQUE'/);
  assert.match(squelette, /AND i\.definition_md5 = pg_catalog\.md5\(pr\.prosrc\);/);
  // Dump : plus de GRANT à authenticated, service_role conservé, commentaire identique.
  const dump = read('supabase/schema/public.sql');
  const sig = '"public"."fn_generer_facture"("p_mission_id" "uuid")';
  assert.ok(!dump.includes(`GRANT ALL ON FUNCTION ${sig} TO "authenticated";`));
  assert.ok(!dump.includes(`GRANT ALL ON FUNCTION ${sig} TO "anon";`));
  assert.ok(dump.includes(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC;`));
  assert.ok(dump.includes(`GRANT ALL ON FUNCTION ${sig} TO "service_role";`));
  const commentaire = /COMMENT ON FUNCTION public\.fn_generer_facture\(uuid\) IS ('[^']*');/.exec(sql)?.[1];
  assert.ok(commentaire && dump.includes(`COMMENT ON FUNCTION ${sig} IS ${commentaire};`), 'commentaire du dump aligné');
});

test('verrou double facturation : aucun appelant client (web, edge, iOS, mobile, scripts)', () => {
  const racine = new URL('../../', import.meta.url);
  const appel = /(?:rpc\(\s*['"`]|\.rpc\(\s*['"`])fn_generer_facture['"`]|['"`]fn_generer_facture['"`]/;
  const ignores = new Set(['src/integrations/supabase/types.ts']);
  const trouves = [];
  const parcourir = rel => {
    const abs = new URL(rel, racine);
    if (!existsSync(abs)) return;
    for (const nom of readdirSync(abs)) {
      if (nom === 'node_modules' || nom.startsWith('.')) continue;
      const chemin = `${rel}${nom}`;
      const st = statSync(new URL(chemin, racine));
      if (st.isDirectory()) parcourir(`${chemin}/`);
      else if (/\.(?:ts|tsx|js|mjs|cjs|swift|py|sql)$/.test(nom) && !ignores.has(chemin)
        && !/\.test\.|\.spec\./.test(nom) && appel.test(read(chemin))) trouves.push(chemin);
    }
  };
  for (const dossier of ['src/', 'supabase/functions/', 'ios-native/', 'mobile-native/', 'scripts/']) parcourir(dossier);
  assert.deepEqual(trouves, [], 'un appelant client de fn_generer_facture recevrait 42501 : retirer l’appel ou rouvrir la décision (DOC §5)');
});

test('bancs PostgreSQL 17 isolés : vraies migrations, variantes à demi corrigées, rejeu et corps dérivé, câblage CI', () => {
  assert.ok(existsSync(new URL(`../../${BANC_B5B}`, import.meta.url)), 'banc B5b réutilisé introuvable');
  const banc = read(BANC);
  const isole = read(ISOLE);
  const rejeu = read(REJEU);
  assert.match(banc, /^\\ir gardes-null-security-definer-live\.sql$/m);
  assert.equal([...read(LIVE).matchAll(/\$function\$;\n/g)].length, 20, 'fixture LIVE exécutable (20 définitions terminées)');
  for (const fichier of [isole, rejeu]) {
    assert.match(fichier, /^\\ir fixtures\/visibilite-etablissement-permission-banc\.sql$/m);
    assert.match(fichier, /^\\ir fixtures\/gardes-null-security-definer-banc\.sql$/m);
    assert.match(fichier, /GARDES_NULL_REQUIRES_EMPTY_ISOLATED_PG17/);
    assert.match(fichier, /^ROLLBACK;\s*$/m);
  }
  for (const m of [MIGRATION, MIGRATION_VERROU]) {
    assert.ok(isole.includes(`\\ir ../../supabase/migrations/${m}`), `${m} non exécutée par le banc isolé`);
    assert.ok(rejeu.includes(`\\ir ../../supabase/migrations/${m}`), `${m} non rejouée par le banc rejeu`);
  }
  for (const marqueur of ['$demi1$', '$demi2$', 'GARDES_NULL_VARIANTES_DEMI_CORRIGEES_NON_DISCRIMINANTES',
    'GARDES_NULL_VERROU_FACTURE_APPEL_ACCEPTE', 'GARDES_NULL_ISOLE_OK']) assert.ok(isole.includes(marqueur), marqueur);
  const workflow = read('.github/workflows/validate-pr.yml');
  const etape = /- name: Gardes NULL \(B9\) — [^\n]*PostgreSQL 17 isolé\n([\s\S]*?)\n\n/.exec(workflow)?.[1] ?? '';
  assert.match(etape, /PGOPTIONS: '-c jolene\.isolated_sql_test=on'/);
  assert.match(etape, /createdb gardes_null_isole/);
  assert.ok(etape.includes(`-f ${ISOLE}`) && etape.includes(`-f ${REJEU}`));
  assert.match(etape, /grep -Fq 'GARDES_NULL_ISOLE_OK'/);
  for (const [scenario, attendu] of [
    ['rejeu', 'GARDES_NULL_PREFLIGHT_SOURCE_DRIFT: fn_valider_alerte_presence(uuid)'],
    ['corps_derive', 'GARDES_NULL_POSTFLIGHT_CORPS_OU_ATTRIBUTS: fn_annuler_serie(uuid)'],
    ['rejeu_verrou', 'VERROU_FACTURE_PREFLIGHT_ACL_DRIFT: fn_generer_facture(uuid)'],
  ]) {
    assert.ok(etape.includes(`${scenario})`) && etape.includes(attendu), `${scenario} : ${attendu}`);
    assert.ok(rejeu.includes(`'${scenario}'`), `${scenario} absent du banc rejeu`);
  }
  // Les messages attendus sont ceux que lèvent réellement les migrations.
  assert.ok(read(`supabase/migrations/${MIGRATION}`).includes("'GARDES_NULL_PREFLIGHT_SOURCE_DRIFT: %'"));
  assert.ok(read(`supabase/migrations/${MIGRATION}`).includes("'GARDES_NULL_POSTFLIGHT_CORPS_OU_ATTRIBUTS: %'"));
  assert.ok(read(`supabase/migrations/${MIGRATION_VERROU}`).includes("'VERROU_FACTURE_PREFLIGHT_ACL_DRIFT: fn_generer_facture(uuid)'"));
});

test('recette SQL : second prédicat de fn_presences_detail_mission, contexte système, réponses positives et verrou facture', () => {
  const sql = read(SQL_SUITE);
  // M1 : mission sans soignant assigné, refus S, T, R, B, SYS ; A et ADM passent.
  assert.match(sql, /\(24, format\('SELECT to_jsonb\(public\.fn_presences_detail_mission\(%L::uuid\)\)', m_ouv\),\n\s+jsonb_build_object\('error', 'Accès refusé'\), ARRAY\['S','T','R','B','SYS'\], ARRAY\['A','ADM'\],/);
  // m1 : l'admin plateforme est refusé dans la branche établissement de la réclamation.
  assert.match(sql, /ARRAY\['S','T','R','B','ADM'\], ARRAY\['A'\],/);
  // m2 : contexte système refusé sur les quinze fonctions sans garde auth.uid() IS NULL.
  const lignes = [...sql.matchAll(/\((\d+), format\('SELECT [^\n]*?public\.(\w+)\(/g)].map(m => ({ ordre: +m[1], fonction: m[2] }));
  const blocs = sql.split(/\n      \((?=\d+, format\()/).slice(1);
  const sysRefuse = new Set();
  for (const bloc of blocs) {
    const fonction = /public\.(\w+)\(/.exec(bloc)?.[1];
    const refuses = /ARRAY\[([^\]]*)\], ARRAY\[/.exec(bloc)?.[1] ?? '';
    if (refuses.includes("'SYS'")) sysRefuse.add(fonction);
  }
  const quinze = ['fn_valider_alerte_presence', 'fn_codes_pointage_mission', 'fn_soignants_urgence', 'fn_rebooker_soignant',
    'fn_booster_mission', 'fn_presences_detail_mission', 'fn_activer_garantie_mission', 'fn_deposer_chorus', 'fn_generer_facture',
    'fn_diffuser_pool_urgence', 'fn_etablissement_pour_mission', 'fn_annuler_serie', 'fn_assigner_mission_admin',
    'fn_declarer_honoraires_retrocession', 'fn_definir_retrocession_mission'];
  assert.ok(lignes.length >= 24);
  assert.deepEqual([...sysRefuse].sort(), [...quinze].sort());
  // m3 : plus d'« exception quelconque = passage » ; une réponse positive par cas.
  assert.match(sql, /num_nonnulls\(attendu, contient, etat_attendu, reference\) <> 1/);
  assert.doesNotMatch(sql, /une exception levée après coup/);
  assert.match(sql, /IF n_refus <> 103 OR n_passe <> 52/);
  // M2 : appel authenticated et anon refusés en 42501.
  assert.match(sql, /EXECUTE format\('SET LOCAL ROLE %I', v_role\);/);
  assert.match(sql, /EXCEPTION WHEN insufficient_privilege THEN v_refus := true;/);
  assert.match(sql, /IF n_verrou <> 4 THEN/);
});
