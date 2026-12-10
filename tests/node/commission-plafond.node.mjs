// Commission d'une mission non terminée sans plafond générique (20261210210000), contrôle hors réseau. Ne remplace pas le
// banc PostgreSQL 17 / PGlite (tests/postgres/commission-plafond.pg17.mjs) ; verrouille :
//   * la forme de la migration (horodatage, aucun BEGIN/COMMIT, délimiteurs nommés, préflight avant le DDL,
//     post-condition en dernier) et les empreintes LIVE d'avant et installées ;
//   * le retour du plafond générique : aucune définition de fn_calculer_financier_mission postérieure à cette migration
//     (migrations, dump) ne lit rist_plafond_actif ni rist_taux_base_horaire, ni n'écrit le taux plafonné ; le seul
//     plafond reste dec_appliquer_plafond_rist (décision du 14/07/2026, 20260714000629) ;
//   * l'escrow : commission calculée sur le net avec le taux figé, jamais recopiée de montant_commission_ttc ;
//   * la correction des lignes : statuts non terminés seulement, tolérante, sans identifiant dans les NOTICE ;
//   * le câblage CI : ce contrôle et le banc PG17 sur dump épinglé.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const RACINE = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(join(RACINE, path), 'utf8');
const md5 = body => createHash('md5').update(body, 'utf8').digest('hex');

const MIGRATION = '20261210210000_commission_mission_sans_plafond_generique.sql';
const PRECEDENTE = '20261210110000'; // dernière version appliquée en production au 10/12/2026
const sql = read(`supabase/migrations/${MIGRATION}`);
const workflow = read('.github/workflows/validate-pr.yml');

const EMPREINTES = {
  fn_calculer_financier_mission: { live: '0c3fc9261f2a8dfe16c8f62fe3dfa635', apres: 'e5f331d1f986b88e27e87334d3727d35' },
  dec_calculer_commission: { live: '2767aab47df4d531744cd751a4faed95', apres: 'edc8b93134164873f5296f0ad87be617' },
  fn_trg_escrow_creer_a_confirmation: { live: '88a4ecdb05a9cde241be2725e48fe9db', apres: '101f4f7316e2708291777ef8ee3349ab' },
};

/** Corps (texte entre délimiteurs, comme pg_proc.prosrc) de la définition de `nom` dans `texte`, à partir de `depuis`. */
function corps(texte, nom, depuis = 0) {
  let i = texte.indexOf(`FUNCTION public.${nom}(`, depuis);
  if (i < 0) i = texte.indexOf(`CREATE OR REPLACE FUNCTION "public"."${nom}"(`, depuis);
  if (i < 0) return null;
  const tail = texte.slice(i);
  const ouverture = /\bAS\s+(\$[a-zA-Z_0-9]*\$)/.exec(tail);
  const debut = ouverture.index + ouverture[0].length;
  return tail.slice(debut, tail.indexOf(ouverture[1], debut));
}

/** Toutes les définitions de `nom` dans `texte`. */
function definitions(texte, nom) {
  const corpsListe = [];
  const motifs = [new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.|"public"\\.)?"?${nom}"?\\s*\\(`, 'gi')];
  for (const motif of motifs) {
    for (const m of texte.matchAll(motif)) {
      const tail = texte.slice(m.index);
      const ouverture = /\bAS\s+(\$[a-zA-Z_0-9]*\$)/.exec(tail);
      if (!ouverture) continue;
      const debut = ouverture.index + ouverture[0].length;
      corpsListe.push(tail.slice(debut, tail.indexOf(ouverture[1], debut)));
    }
  }
  return corpsListe;
}

const sansCommentaires = texte => texte.split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
const code = sansCommentaires(sql);

/** Le plafond générique (20260903203000) : lecture des colonnes de l'établissement ou écriture du taux plafonné. */
function plafondGenerique(corpsFonction) {
  return /rist_plafond_actif|rist_taux_base_horaire|NEW\.rist_plafond_applique\s*:=|NEW\.taux_rist_plafonne\s*:=/.test(corpsFonction);
}

test('migration : horodatage, transaction possédée par l’appelant, délimiteurs nommés', () => {
  const versions = readdirSync(join(RACINE, 'supabase/migrations')).filter(f => f.endsWith('.sql')).map(f => f.slice(0, 14)).sort();
  assert.match(MIGRATION, /^\d{14}_[a-z0-9_]+\.sql$/);
  assert.ok(versions.includes(PRECEDENTE));
  assert.ok(versions.indexOf(MIGRATION.slice(0, 14)) > versions.indexOf(PRECEDENTE), 'version postérieure à la précédente');
  assert.equal(new Set(versions).size, versions.length, 'version unique');
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
  assert.doesNotMatch(sql, /AS \$\$/, 'délimiteurs nommés seulement');
  const premierDdl = Math.min(...['CREATE OR REPLACE FUNCTION ', 'REVOKE ', 'GRANT ', 'INSERT INTO ', 'UPDATE public.']
    .map(mot => code.indexOf(mot)).filter(i => i >= 0));
  assert.ok(code.indexOf('$commission_plafond_avant$;') > 0 && code.indexOf('$commission_plafond_avant$;') < premierDdl,
    'préflight avant tout DDL');
  assert.ok(code.lastIndexOf('$commission_plafond_apres$;') > code.lastIndexOf('$commission_plafond_lignes$;'), 'post-condition en dernier');
});

test('empreintes : LIVE d’avant au préflight, corps installés à la post-condition', () => {
  for (const [nom, { live, apres }] of Object.entries(EMPREINTES)) {
    assert.equal(md5(corps(sql, nom)), apres, `${nom} : corps de la migration modifié sans mise à jour des empreintes`);
    assert.ok(sql.includes(`'public.${nom}()', '${live}', '${apres}'`), `${nom} : préflight`);
    assert.ok(sql.includes(`'public.${nom}()', '${nom}()', '${apres}'`), `${nom} : post-condition`);
  }
  // Dump courant : tout LIVE (pas encore re-baseliné) ou tout APRÈS.
  const dump = read('supabase/schema/public.sql');
  const etats = Object.entries(EMPREINTES).map(([nom, { live, apres }]) => {
    const e = md5(corps(dump, nom));
    return e === live ? 'AVANT' : e === apres ? 'APRES' : `AUTRE:${nom}`;
  });
  assert.equal(new Set(etats).size, 1, `dump courant incohérent : ${etats}`);
});

test('plafond générique : absent de la migration et de toute définition postérieure', () => {
  const financier = corps(sql, 'fn_calculer_financier_mission');
  assert.equal(plafondGenerique(financier), false);
  assert.match(financier, /v_taux_effectif := COALESCE\(NEW\.taux_rist_plafonne, NEW\.taux_horaire_base\);/);
  // Le garde se voit lui-même : la régression du 03/09/2026 est détectée.
  assert.equal(plafondGenerique(corps(read('supabase/migrations/20260903203000_resoudre_litiges_paie_salariee.sql'),
    'fn_calculer_financier_mission')), true);
  const posterieures = readdirSync(join(RACINE, 'supabase/migrations')).filter(f => f.endsWith('.sql') && f >= MIGRATION).sort();
  for (const f of posterieures) {
    for (const def of definitions(read(`supabase/migrations/${f}`), 'fn_calculer_financier_mission')) {
      assert.equal(plafondGenerique(def), false, `${f} réintroduit le plafond générique dans fn_calculer_financier_mission`);
    }
  }
  const dump = read('supabase/schema/public.sql');
  const duDump = corps(dump, 'fn_calculer_financier_mission');
  if (md5(duDump) !== EMPREINTES.fn_calculer_financier_mission.live) {
    assert.equal(plafondGenerique(duDump), false, 'dump re-baseliné avec le plafond générique');
  }
  // Le seul plafond reste celui du secteur public salarié.
  assert.match(corps(dump, 'dec_appliquer_plafond_rist'), /FROM public\.rist_plafonds rp/);
});

test('commission : même taux et même formule avant et à la facturation', () => {
  const commission = corps(sql, 'dec_calculer_commission');
  assert.match(commission, /ELSIF NEW\.statut IN \('OUVERTE', 'ASSIGNEE', 'EN_COURS'\)/);
  assert.match(commission, /NEW\.montant_commission_ht := ROUND\(NEW\.net_a_payer \* \(v_taux \/ 100\.0\), 2\);[\s\S]*NEW\.montant_commission_ht := ROUND\(NEW\.net_a_payer \* \(v_taux \/ 100\.0\), 2\);/);
  // Avant le gel : le taux que fn_geler_mission_a_assignation figera (établissement, groupe, 15), pas taux_commission.
  const branche = commission.slice(commission.indexOf("ELSIF NEW.statut IN ('OUVERTE'"));
  assert.match(branche, /COALESCE\(e\.taux_commission_negocie, g\.taux_commission_negocie, 15\)/);
  assert.match(branche, /LEFT JOIN groupes_sante g ON g\.id = e\.groupe_sante_id/);
  assert.doesNotMatch(sansCommentaires(branche), /NEW\.taux_commission,|commission_defaut_pct/);
  const gel = /Cascade taux commission : etab > groupe > 15[\s\S]*?v_taux_comm_resolved := 15;/.exec(read('supabase/schema/public.sql'));
  assert.ok(gel, 'cascade du gel introuvable dans le dump : la branche OUVERTE/ASSIGNEE/EN_COURS doit la suivre');
  const escrow = corps(sql, 'fn_trg_escrow_creer_a_confirmation');
  assert.doesNotMatch(sansCommentaires(escrow), /montant_commission_ttc/, 'escrow recopié de la commission stockée');
  assert.match(escrow, /NEW\.taux_commission_fige,\s*v_etab\.taux_commission_negocie,/);
  assert.match(escrow, /v_commission_ht := ROUND\(COALESCE\(NEW\.net_a_payer, 0\) \* \(v_taux_commission \/ 100\.0\), 2\);/);
});

test('lignes stockées : non terminées seulement, tolérant, NOTICE sans identifiant', () => {
  const bloc = sql.slice(sql.indexOf('DO $commission_plafond_lignes$'), sql.lastIndexOf('$commission_plafond_lignes$;'));
  assert.match(bloc, /m\.statut IN \('OUVERTE', 'ASSIGNEE', 'EN_COURS'\)/);
  assert.doesNotMatch(bloc, /'TERMINEE'|'EXPIREE'/);
  assert.match(bloc, /m\.facture_id IS NULL/);
  assert.match(bloc, /UPDATE public\.missions SET taux_horaire_base = taux_horaire_base WHERE id = v_ligne\.id;/);
  assert.match(bloc, /EXCEPTION WHEN OTHERS THEN\s+v_refusees := v_refusees \+ 1;/);
  assert.doesNotMatch(bloc, /UPDATE public\.paiements_escrow/);
  // Taux plafonné périmé hors de 6a : taux seul, ligne annulée si un montant bouge.
  assert.match(bloc, /UPDATE public\.missions SET taux_rist_plafonne = taux_rist_plafonne WHERE id = v_ligne\.id;/);
  assert.match(bloc, /RAISE EXCEPTION 'montant modifié' USING ERRCODE = 'P0C01';/);
  assert.match(bloc, /WHEN SQLSTATE 'P0C01' THEN\s+v_taux_annulees := v_taux_annulees \+ 1;/);
  assert.match(bloc, /% retenue\(s\), % corrigée\(s\)[^']*% inchangée\(s\), % refusée\(s\)/);
  for (const notice of bloc.matchAll(/RAISE NOTICE '(?:[^']|'')*'([^;]*);/g)) {
    assert.doesNotMatch(notice[1], /v_ligne\.id|\bid\b/, 'identifiant dans une NOTICE');
  }
});

test('CI : ce contrôle et le banc PG17 sur dump épinglé', () => {
  assert.match(workflow, /node --test tests\/node\/commission-plafond\.node\.mjs/);
  assert.match(workflow, /PGDATABASE=commission_plafond_banc node --test tests\/postgres\/commission-plafond\.pg17\.mjs/);
  assert.match(workflow, /CREATE DATABASE commission_plafond_banc/);
});
