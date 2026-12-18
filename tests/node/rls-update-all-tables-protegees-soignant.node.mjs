// Policies UPDATE et ALL de missions, presences et contrats_mission face à un compte soignant : la RLS en est la
// protection. Portée : UPDATE et ALL seulement (les déclencheurs de protection de ces tables sont tous BEFORE UPDATE) ;
// les policies INSERT et DELETE ne sont pas épinglées ici.
//
// Contexte (docs/GARDES_NULL_SECURITY_DEFINER.md §4) : est_admin_etablissement() vaut NULL pour un compte sans rôle
// d'établissement, soignant compris ; les cinq déclencheurs de protection de ces trois tables qui testent
// `NOT est_admin_etablissement()` ne s'appliquent donc pas à un soignant. Décision : ces déclencheurs ne sont pas
// modifiés ici (lot dédié, B9). Ce qui protège ces tables contre un UPDATE direct d'un soignant, c'est la RLS
// activée et forcée, et des policies UPDATE (et ALL) qui n'admettent que l'administration ou un membre habilité de
// l'établissement. Ce test, statique et sans réseau, lit le relevé versionné supabase/schema/public.sql et échoue si
// l'une des trois tables perd ENABLE ou FORCE ROW LEVEL SECURITY, ou si une policy UPDATE ou ALL ouverte à un rôle
// client (authenticated, anon, public) change de texte, apparaît ou disparaît.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DUMP = readFileSync(join(RACINE, 'supabase/schema/public.sql'), 'utf8');
const TABLES = ['missions', 'presences', 'contrats_mission'];
const ROLES_CLIENTS = new Set(['authenticated', 'anon', 'public']);
const POURQUOI = 'La protection de missions, presences et contrats_mission contre un UPDATE direct d\'un compte '
  + 'soignant repose sur la RLS forcée et sur leurs policies UPDATE et ALL : les déclencheurs de protection qui testent '
  + '`NOT est_admin_etablissement()` ne s\'appliquent pas à un soignant (la fonction vaut NULL pour lui, '
  + 'docs/GARDES_NULL_SECURITY_DEFINER.md §4). Faire relire le changement avec ce point en tête (B9) avant de '
  + 'mettre à jour cet épinglage.';

// Texte exact, dans le relevé, des policies UPDATE et ALL de ces tables ouvertes à un rôle client. Aucune n'admet un
// soignant : administration (est_admin()) ou membre de l'établissement avec la permission missions / pointage ; la
// policy RESTRICTIVE ne fait que restreindre.
const EPINGLEES = new Map([
  ['contrats_mission.pol_compte_auth_actif_restrictive', `CREATE POLICY "pol_compte_auth_actif_restrictive" ON "public"."contrats_mission" AS RESTRICTIVE TO "authenticated" USING (( SELECT "public"."fn_compte_auth_actif"() AS "fn_compte_auth_actif")) WITH CHECK (( SELECT "public"."fn_compte_auth_actif"() AS "fn_compte_auth_actif"));`],
  ['missions.pol_compte_auth_actif_restrictive', `CREATE POLICY "pol_compte_auth_actif_restrictive" ON "public"."missions" AS RESTRICTIVE TO "authenticated" USING (( SELECT "public"."fn_compte_auth_actif"() AS "fn_compte_auth_actif")) WITH CHECK (( SELECT "public"."fn_compte_auth_actif"() AS "fn_compte_auth_actif"));`],
  ['presences.pol_compte_auth_actif_restrictive', `CREATE POLICY "pol_compte_auth_actif_restrictive" ON "public"."presences" AS RESTRICTIVE TO "authenticated" USING (( SELECT "public"."fn_compte_auth_actif"() AS "fn_compte_auth_actif")) WITH CHECK (( SELECT "public"."fn_compte_auth_actif"() AS "fn_compte_auth_actif"));`],
  ['contrats_mission.pol_contrat_update', `CREATE POLICY "pol_contrat_update" ON "public"."contrats_mission" FOR UPDATE TO "authenticated" USING ("public"."est_admin"());`],
  ['missions.pol_mission_update', `CREATE POLICY "pol_mission_update" ON "public"."missions" FOR UPDATE TO "authenticated" USING ((( SELECT "public"."est_admin"() AS "est_admin") OR (("etablissement_id" = ( SELECT "public"."mon_etablissement_id"() AS "mon_etablissement_id")) AND ( SELECT "public"."fn_a_permission_etablissement"('missions'::"text", "missions"."etablissement_id") AS "fn_a_permission_etablissement")))) WITH CHECK ((( SELECT "public"."est_admin"() AS "est_admin") OR (("etablissement_id" = ( SELECT "public"."mon_etablissement_id"() AS "mon_etablissement_id")) AND ( SELECT "public"."fn_a_permission_etablissement"('missions'::"text", "missions"."etablissement_id") AS "fn_a_permission_etablissement"))));`],
  ['presences.pol_pres_update', `CREATE POLICY "pol_pres_update" ON "public"."presences" FOR UPDATE TO "authenticated" USING ((( SELECT "public"."est_admin"() AS "est_admin") OR (EXISTS ( SELECT 1
   FROM "public"."missions" "m"
  WHERE (("m"."id" = "presences"."mission_id") AND ("m"."etablissement_id" = ( SELECT "public"."mon_etablissement_id"() AS "mon_etablissement_id")) AND ( SELECT "public"."fn_a_permission_etablissement"('pointage'::"text", "m"."etablissement_id") AS "fn_a_permission_etablissement")))))) WITH CHECK ((( SELECT "public"."est_admin"() AS "est_admin") OR (EXISTS ( SELECT 1
   FROM "public"."missions" "m"
  WHERE (("m"."id" = "presences"."mission_id") AND ("m"."etablissement_id" = ( SELECT "public"."mon_etablissement_id"() AS "mon_etablissement_id")) AND ( SELECT "public"."fn_a_permission_etablissement"('pointage'::"text", "m"."etablissement_id") AS "fn_a_permission_etablissement"))))));`],
]);

const occurrences = (texte, motif) => texte.split(motif).length - 1;

/** Policies d'une des trois tables : nom, table, commande (ALL sans clause FOR), rôles (public sans clause TO). */
function policies() {
  const motif = /^CREATE POLICY "([^"]+)" ON "public"\."([a-z_]+)"[\s\S]*?;$/gm;
  const lues = [];
  for (const m of DUMP.matchAll(motif)) {
    if (!TABLES.includes(m[2])) continue;
    const texte = m[0];
    const entete = texte.split(/ (?:USING|WITH CHECK) \(/)[0];
    const commande = (/ FOR (SELECT|INSERT|UPDATE|DELETE|ALL)\b/.exec(entete) ?? [null, 'ALL'])[1];
    const to = / TO (.+)$/.exec(entete);
    const roles = to ? to[1].split(',').map(r => r.trim().replace(/^"|"$/g, '')) : ['public'];
    lues.push({ cle: `${m[2]}.${m[1]}`, texte, commande, roles, restrictive: /\bAS RESTRICTIVE\b/.test(entete) });
  }
  return lues;
}

test('RLS activée et forcée sur missions, presences et contrats_mission', () => {
  for (const table of TABLES) {
    assert.equal(occurrences(DUMP, `ALTER TABLE "public"."${table}" ENABLE ROW LEVEL SECURITY;`), 1,
      `${table} : ENABLE ROW LEVEL SECURITY absent du relevé. ${POURQUOI}`);
    assert.equal(occurrences(DUMP, `ALTER TABLE ONLY "public"."${table}" FORCE ROW LEVEL SECURITY;`), 1,
      `${table} : FORCE ROW LEVEL SECURITY absent du relevé. ${POURQUOI}`);
    for (const retrait of ['DISABLE ROW LEVEL SECURITY', 'NO FORCE ROW LEVEL SECURITY']) {
      assert.ok(!new RegExp(`ALTER TABLE (ONLY )?"public"\\."${table}" ${retrait}`).test(DUMP), `${table} : ${retrait}. ${POURQUOI}`);
    }
  }
});

test('policies UPDATE et ALL ouvertes à un rôle client : exactement celles épinglées, au texte près', () => {
  const lues = policies();
  assert.ok(lues.length > 0, 'aucune policy lue pour ces tables : lecture du relevé à revoir');
  const ouvertes = lues.filter(p => (p.commande === 'UPDATE' || p.commande === 'ALL') && p.roles.some(r => ROLES_CLIENTS.has(r)));
  assert.deepEqual(ouvertes.map(p => p.cle).sort(), [...EPINGLEES.keys()].sort(),
    `policies UPDATE ou ALL ouvertes à un rôle client ajoutées ou retirées. ${POURQUOI}`);
  for (const p of ouvertes) {
    assert.equal(p.texte, EPINGLEES.get(p.cle), `${p.cle} : texte de la policy modifié. ${POURQUOI}`);
  }
});

test('policies épinglées : aucune n\'admet un compte par son identité de soignant', () => {
  // Redondant avec l'épinglage, mais lisible : une policy permissive UPDATE ou ALL de ces tables ne s'ouvre ni sur
  // l'identité du compte (auth.uid(), soignant_id, soignant_assigne_id) ni sur le rôle soignant.
  for (const [cle, texte] of EPINGLEES) {
    if (/\bAS RESTRICTIVE\b/.test(texte)) continue;
    for (const motif of ['"auth"."uid"()', 'auth.uid()', '"soignant_id"', '"soignant_assigne_id"', 'est_soignant']) {
      assert.ok(!texte.includes(motif), `${cle} : la policy cite ${motif}. ${POURQUOI}`);
    }
    assert.ok(texte.includes('est_admin'), `${cle} : administration attendue. ${POURQUOI}`);
  }
});

test('câblage : lancé par validate-pr', () => {
  const ci = readFileSync(join(RACINE, '.github/workflows/validate-pr.yml'), 'utf8');
  assert.equal(occurrences(ci, 'node --test tests/node/rls-update-all-tables-protegees-soignant.node.mjs'), 1);
});
