// Régime d'une mission rouverte (20261212120000), contrôle hors réseau. Ne remplace pas le banc PostgreSQL 17 / PGlite
// (tests/postgres/regime-mission-rouverte.pg17.mjs) ; verrouille :
//   * la forme de la migration (horodatage, aucun BEGIN/COMMIT, délimiteurs nommés, préflight avant le DDL,
//     post-condition en dernier) ;
//   * la fonction : non SECURITY DEFINER, search_path public, sans GRANT, la remise à NULL sous le seul prédicat
//     « titulaire libéré et mission OUVERTE » ;
//   * l'ordre (route) : dans le dump courant, tout déclencheur BEFORE UPDATE de missions dont la fonction lit
//     NEW.type_contrat_applique passe entre dec_0_regime_mission_rouverte et zzzz_0_regime_mission_rouverte, et toute
//     fonction qui libère le titulaire (NEW.soignant_assigne_id := NULL) passe avant le second ; un nouveau
//     déclencheur mal nommé fait échouer ce contrôle dès la re-baseline qui l'introduit ;
//   * l'unicité de la source : aucune autre migration postérieure ne remet type_contrat_applique à NULL ;
//   * le câblage CI : ce contrôle, le banc PG17 sur dump épinglé et la suite SQL du staging.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(join(RACINE, path), 'utf8');

const MIGRATION = '20261212120000_regime_mission_rouverte.sql';
const PRECEDENTE = '20261210210000'; // dernière version du dépôt au 12/12/2026
const PREMIER = 'dec_0_regime_mission_rouverte';
const SECOND = 'zzzz_0_regime_mission_rouverte';
const FONCTION = 'dec_reinitialiser_regime_mission_rouverte';
const sql = read(`supabase/migrations/${MIGRATION}`);
const code = sql.split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
const dump = read('supabase/schema/public.sql');
const workflow = read('.github/workflows/validate-pr.yml');
// Ordre des déclencheurs PostgreSQL : par nom, octet par octet (collation C).
const avant = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0;

/** Corps (texte entre délimiteurs) de public.<nom> dans le dump ; null si absent. */
function corps(nom) {
  const i = dump.indexOf(`CREATE OR REPLACE FUNCTION "public"."${nom}"(`);
  if (i < 0) return null;
  const tag = /AS (\$[A-Za-z0-9_]*\$)/.exec(dump.slice(i))?.[1];
  const debut = dump.indexOf(`AS ${tag}`, i) + tag.length + 3;
  return dump.slice(debut, dump.indexOf(tag, debut));
}

/** Déclencheurs BEFORE … UPDATE … ON missions du dump : nom, colonnes ciblées, fonction. */
function declencheursAvantMiseAJour() {
  const re = /^CREATE OR REPLACE TRIGGER "([^"]+)" BEFORE ([^\n]*?) ON "public"\."missions" FOR EACH ROW (?:WHEN \([^\n]*\) )?EXECUTE FUNCTION "([a-z]+)"\."([^"]+)"\(\);$/gm;
  return [...dump.matchAll(re)].filter(m => /\bUPDATE\b/.test(m[2]))
    .map(m => ({ nom: m[1], evenements: m[2], schema: m[3], fonction: m[4] }));
}

test('migration : horodatage, transaction possédée par l’appelant, délimiteurs nommés', () => {
  const versions = readdirSync(join(RACINE, 'supabase/migrations')).filter(f => f.endsWith('.sql')).map(f => f.slice(0, 14)).sort();
  assert.match(MIGRATION, /^\d{14}_[a-z0-9_]+\.sql$/);
  assert.ok(versions.includes(PRECEDENTE));
  assert.ok(versions.indexOf(MIGRATION.slice(0, 14)) > versions.indexOf(PRECEDENTE), 'version postérieure à la précédente');
  assert.equal(new Set(versions).size, versions.length, 'version unique');
  assert.doesNotMatch(code, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
  assert.doesNotMatch(code, /\$\$/, 'délimiteurs nommés seulement');
  const premierDdl = code.indexOf('CREATE OR REPLACE FUNCTION ');
  assert.ok(code.indexOf('$preflight$;') > 0 && code.indexOf('$preflight$;') < premierDdl, 'préflight avant tout DDL');
  assert.ok(code.lastIndexOf('$postcondition$;') > code.lastIndexOf('CREATE TRIGGER'), 'post-condition en dernier');
  assert.doesNotMatch(code, /\bUPDATE public\.missions\b|\bDELETE FROM\b|\bINSERT INTO\b/, 'aucune réparation de données');
});

test('fonction : non SECURITY DEFINER, search_path public, aucun droit accordé, prédicat de libération', () => {
  const definition = code.slice(code.indexOf(`CREATE OR REPLACE FUNCTION public.${FONCTION}()`), code.indexOf('$fn_regime_rouverte$;'));
  assert.ok(definition.length > 0);
  assert.doesNotMatch(definition, /SECURITY DEFINER/);
  assert.match(definition, /SET search_path TO 'public'/);
  assert.match(definition, /RETURNS trigger/);
  assert.doesNotMatch(code, /\bGRANT\b/);
  assert.match(code, new RegExp(`REVOKE ALL ON FUNCTION public\\.${FONCTION}\\(\\) FROM PUBLIC, anon, authenticated;`));
  assert.match(definition,
    /IF OLD\.soignant_assigne_id IS NOT NULL\s+AND NEW\.soignant_assigne_id IS NULL\s+AND NEW\.statut = 'OUVERTE' THEN\s+(?:--[^\n]*\n\s*)?NEW\.type_contrat_applique := NULL;/);
  assert.equal((definition.match(/NEW\.type_contrat_applique := NULL/g) ?? []).length, 1);
  assert.doesNotMatch(definition, /\b(UPDATE|INSERT|DELETE|SELECT|PERFORM)\b|(?<!DISTINCT )\bFROM\b/, 'ne lit ni n’écrit aucune table');
  for (const nom of [PREMIER, SECOND]) {
    assert.match(code, new RegExp(`DROP TRIGGER IF EXISTS ${nom} ON public\\.missions;\\nCREATE TRIGGER ${nom}\\n\\s+BEFORE UPDATE ON public\\.missions\\n\\s+FOR EACH ROW EXECUTE FUNCTION public\\.${FONCTION}\\(\\);`));
  }
});

test('route : lecteurs du régime entre les deux points d’accroche, libérations avant le second (dump courant)', () => {
  const liste = declencheursAvantMiseAJour();
  assert.ok(liste.length > 30, `déclencheurs BEFORE UPDATE de missions lus dans le dump : ${liste.length}`);
  const lecteurs = [];
  const liberateurs = [];
  for (const d of liste) {
    if (d.fonction === FONCTION) continue;
    const texte = d.schema === 'public' ? corps(d.fonction) : null;
    if (d.schema === 'public') assert.ok(texte !== null, `corps introuvable : ${d.fonction}`);
    if (!texte) continue; // fonctions private : aucune ne lit le régime ni ne libère le titulaire au 12/12/2026
    if (/NEW\.type_contrat_applique/.test(texte)) lecteurs.push(d);
    if (/NEW\.soignant_assigne_id\s*:=\s*NULL/.test(texte)) liberateurs.push(d);
  }
  assert.ok(lecteurs.some(d => d.nom === 'dec_mission_z_finance'), 'lecteur attendu absent : dec_mission_z_finance');
  assert.ok(liberateurs.some(d => d.nom === 'dec_penalite_annulation'), 'libération attendue absente : dec_penalite_annulation');
  for (const d of lecteurs) {
    // zzzz_calculer_financier ne se déclenche qu'avec une colonne financière dans le SET ; il lit alors la valeur déjà
    // remise à NULL par le premier point d'accroche (même exception dans la post-condition de la migration).
    if (d.nom === 'zzzz_calculer_financier') {
      assert.match(d.evenements, /UPDATE OF /);
      continue;
    }
    assert.ok(avant(PREMIER, d.nom) && avant(d.nom, SECOND), `lecteur du régime hors fenêtre : ${d.nom}`);
  }
  for (const d of liberateurs) assert.ok(avant(d.nom, SECOND), `libération après le second point d'accroche : ${d.nom}`);
  // Une fois la migration re-baselinée, les deux déclencheurs apparaissent dans le dump, sans colonne ciblée.
  const nos = liste.filter(d => d.fonction === FONCTION).map(d => [d.nom, d.evenements]);
  assert.ok(nos.length === 0 || JSON.stringify(nos) === JSON.stringify([[PREMIER, 'UPDATE'], [SECOND, 'UPDATE']]),
    `déclencheurs du dump inattendus : ${JSON.stringify(nos)}`);
});

test('source unique : aucune migration postérieure ne remet le régime à NULL ailleurs', () => {
  const posterieures = readdirSync(join(RACINE, 'supabase/migrations'))
    .filter(f => f.endsWith('.sql') && f.slice(0, 14) > MIGRATION.slice(0, 14));
  for (const f of posterieures) {
    const texte = read(`supabase/migrations/${f}`).split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
    assert.doesNotMatch(texte, /type_contrat_applique\s*(:=|=)\s*NULL/i, `${f} : remise à NULL hors de la source unique`);
    if (/DROP TRIGGER[^;]*(dec_0|zzzz_0)_regime_mission_rouverte/.test(texte)) {
      assert.match(texte, new RegExp(`CREATE TRIGGER (${PREMIER}|${SECOND})`), `${f} : déclencheur retiré sans être recréé`);
    }
  }
});

test('CI : ce contrôle, le banc PG17 sur dump épinglé et la suite SQL du staging', () => {
  assert.match(workflow, /node --test tests\/node\/regime-mission-rouverte\.node\.mjs/);
  assert.match(workflow, /PGDATABASE=regime_mission_rouverte_banc node --test tests\/postgres\/regime-mission-rouverte\.pg17\.mjs/);
  assert.match(workflow, /CREATE DATABASE regime_mission_rouverte_banc/);
  assert.match(workflow, /git fetch --no-tags --depth=1 origin 9cd7096e6825f0c60c9259bd71da90929c9436a9/);
  assert.match(workflow, /tests\/security\/regime-mission-rouverte\.test\.sql/);
});
