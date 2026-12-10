// Commission d'une mission non terminée sans plafond générique (migration 20261210210000), sur une vraie base chargée
// avec supabase/schema/public.sql :
//   1. constat avant la migration, sur les corps LIVE : la commission stockée d'une mission ouverte à 30 €/h est calculée
//      sur 25 €/h, l'escrow fige une commission périmée, la rectification d'un litige salarié à heures inchangées baisse
//      brut, net et commission (privé) ou remplace le plafond public par 25 €/h ;
//   2. lignes enregistrées avant la migration (OUVERTE, ASSIGNEE, EN_COURS, TERMINEE, EXPIREE ; une ligne refusée par un
//      déclencheur de banc), puis la migration : seules les non terminées sont recalculées, la ligne refusée reste en
//      l'état sans bloquer, aucune notification, aucun courriel, aucun SMS, aucune ligne d'audit, aucun escrow ;
//   3. les mêmes parcours après : à chaque étape (création, modification d'un créneau, assignation, début, pointage,
//      fin) la commission stockée vaut taux × net stocké ; les montants TERMINEE sont ceux d'avant ; le plafond public
//      de dec_appliquer_plafond_rist est conservé ; l'escrow fige la commission facturée sur le même net ; le litige à
//      heures inchangées ne change rien.
// Schéma chargé : le dump épinglé d'avant la migration (tests/postgres/schema-avant-migration.mjs).
// Moteurs : PostgreSQL 17 éphémère de la CI (base dédiée commission_plafond_banc) ou PGlite local
// (`JOLENE_PGLITE_MODULES=<dossier node_modules contenant @electric-sql/pglite>`). Aucun réseau.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { charger, moteurPglite, moteurPsql, parametresRequis, RACINE } from '../../scripts/mobile/staging-lot5-banc-sql.mjs';
import { DUMP_AVANT_COMMISSION_PLAFOND, etatDuDumpCourant, racineAvant } from './schema-avant-migration.mjs';

export const MIGRATION = 'supabase/migrations/20261210210000_commission_mission_sans_plafond_generique.sql';
export const BASE_CI = 'commission_plafond_banc';

async function moteur() {
  if (process.env.JOLENE_PGLITE_MODULES) return moteurPglite(process.env.JOLENE_PGLITE_MODULES);
  assert.equal(process.env.JOLENE_PG_CONCURRENCY, 'CI_EPHEMERE', 'PostgreSQL éphémère de la CI seulement');
  assert.equal(process.env.PGHOST, '127.0.0.1');
  assert.equal(process.env.PGDATABASE, BASE_CI, 'base dédiée, jamais partagée avec les autres étapes');
  return { ...moteurPsql({ spawn: spawnSync }), fermer: async () => {} };
}

// Identifiants : c0a1f0<p>-… ; p distingue les lots, car les lignes du lot « lignes enregistrées » sont validées.
const id = (p, n) => `c0a1f0${p}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ETAB_PRIVE = 1, ETAB_PUBLIC = 2, SAL = 3, LIB = 4, ADMIN = 5;

/** Deux établissements (privé, public), un soignant salarié (IDE), un libéral (sage-femme), un administrateur. */
const fixtures = p => `
BEGIN;
SET LOCAL row_security = on;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('jolene.admin_seed_override_reason', 'Banc commission plafond : fixtures', true);
INSERT INTO public.regles_exercice_profession (profession, types_exercice_autorises)
SELECT 'SAGE_FEMME', ARRAY['SALARIE','LIBERAL'] WHERE NOT EXISTS (SELECT 1 FROM public.regles_exercice_profession WHERE profession = 'SAGE_FEMME');
INSERT INTO public.rist_plafonds (profession, type_contrat, taux_horaire_brut_fph, coefficient_plafond)
SELECT 'IDE', 'CDD', 18.50, 1.30 WHERE NOT EXISTS (SELECT 1 FROM public.rist_plafonds WHERE profession = 'IDE');
INSERT INTO auth.users (id, instance_id, email, role, aud, raw_app_meta_data, email_confirmed_at) VALUES
 ('${id(p, ETAB_PRIVE)}','00000000-0000-0000-0000-000000000000','banc-cp${p}-prive@example.invalid','authenticated','authenticated','{"role":"ADMIN_ETABLISSEMENT","is_test_playwright":true}',now()),
 ('${id(p, ETAB_PUBLIC)}','00000000-0000-0000-0000-000000000000','banc-cp${p}-public@example.invalid','authenticated','authenticated','{"role":"ADMIN_ETABLISSEMENT","is_test_playwright":true}',now()),
 ('${id(p, SAL)}','00000000-0000-0000-0000-000000000000','banc-cp${p}-sal@example.invalid','authenticated','authenticated','{"role":"SOIGNANT","is_test_playwright":true}',now()),
 ('${id(p, LIB)}','00000000-0000-0000-0000-000000000000','banc-cp${p}-lib@example.invalid','authenticated','authenticated','{"role":"SOIGNANT","is_test_playwright":true}',now()),
 ('${id(p, ADMIN)}','00000000-0000-0000-0000-000000000000','banc-cp${p}-admin@example.invalid','authenticated','authenticated','{"role":"ADMIN_PLATEFORME","is_test_playwright":true}',now());
INSERT INTO public.etablissements (id, nom, siret, type, adresse_rue, adresse_ville, adresse_code_postal, email_contact, est_compte_test)
VALUES ('${id(p, ETAB_PRIVE)}','Banc CP privé','9929310000${p}01','CLINIQUE_PRIVEE','1 rue du Banc','Paris','75001','banc-cp${p}-prive@example.invalid',true),
       ('${id(p, ETAB_PUBLIC)}','Banc CP public','9929310000${p}02','CLINIQUE_PRIVEE','2 rue du Banc','Paris','75001','banc-cp${p}-public@example.invalid',true);
UPDATE public.etablissements SET est_secteur_public = true WHERE id = '${id(p, ETAB_PUBLIC)}';
INSERT INTO public.soignants (id, email, prenom, nom, profession, type_exercice, est_compte_test) VALUES
 ('${id(p, SAL)}','banc-cp${p}-sal@example.invalid','CPBanc','Sal','IDE','SALARIE',true),
 ('${id(p, LIB)}','banc-cp${p}-lib@example.invalid','CPBanc','Lib','SAGE_FEMME','LIBERAL',true);
UPDATE public.soignants SET rpps_verifie = true WHERE id IN ('${id(p, SAL)}', '${id(p, LIB)}');
UPDATE public.soignants SET statut_liberal = 'ACTIF', siret_liberal = '9929310000${p}99', siret_liberal_verifie = true,
  siret_liberal_verifie_le = now(), siret_liberal_coherence_identite = true, mandat_facturation_signe = true
 WHERE id = '${id(p, LIB)}';
DO $docs$
DECLARE t text; s uuid;
BEGIN
  FOREACH s IN ARRAY ARRAY['${id(p, SAL)}', '${id(p, LIB)}']::uuid[] LOOP
    FOR t IN SELECT unnest(enum_range(NULL::public.type_document))::text LOOP
      BEGIN
        INSERT INTO public.documents_soignants (soignant_id, type_document, libelle, s3_cle, nom_fichier, type_mime,
          statut_verification, verifie_le, valide_depuis, valide_jusqua)
        VALUES (s, t::public.type_document, 'banc', 'banc-cp/' || s || '/' || t || '.pdf', t || '.pdf', 'application/pdf',
          'VERIFIE', now(), current_date - 30, current_date + 3650);
      EXCEPTION WHEN OTHERS THEN NULL; -- type refusé par un garde de stockage : sans objet pour ce banc
      END;
    END LOOP;
  END LOOP;
END $docs$;
INSERT INTO public.equipe_admin (user_id, nom, prenom, email, actif, acces_groupes)
VALUES ('${id(p, ADMIN)}', 'Fixture', 'Admin', 'banc-cp${p}-admin@example.invalid', true,
        ARRAY['Dashboard', 'Utilisateurs', 'Missions', 'Litiges & contrats', 'Finances', 'Messagerie',
              'Conformité & Technique', 'Fondateur']::text[]);
SELECT set_config('jolene.admin_seed_override_reason', '', true);
-- Paiement rapide actif et mandat SEPA de l'établissement privé : l'escrow se crée à l'assignation d'un libéral.
INSERT INTO public.parametres_systeme (cle, valeur, label) VALUES ('feature_paiement_rapide_actif', 1, 'banc')
ON CONFLICT (cle) DO UPDATE SET valeur = 1;
UPDATE public.etablissements SET mode_paiement_commission = 'SEPA_DEBIT', stripe_sepa_payment_method_id = 'pm_banc_${p}',
  stripe_customer_id = 'cus_banc_${p}' WHERE id = '${id(p, ETAB_PRIVE)}';`;

/** Mission (id n) : intitulé, établissement, profession, jour de juin 2035, heures, taux, régime recherché. */
const mission = (p, n, intitule, etab, profession, debut, fin, taux, regime) =>
  `('${id(p, n)}','${id(p, etab)}','${intitule}','${profession}','${debut}','${fin}',` +
  `extract(epoch FROM ('${fin}'::timestamptz - '${debut}'::timestamptz)) / 3600,${taux},'OUVERTE','${regime}')`;
const INSERT_MISSIONS = 'INSERT INTO public.missions (id, etablissement_id, intitule, profession_requise, debut_le, fin_le, ' +
  'duree_heures, taux_horaire_base, statut, type_contrat_recherche) VALUES ';
const assigner = (p, filtre) => `
SELECT public.fn_test_update_mission(m.id, jsonb_build_object('statut', 'ASSIGNEE',
  'soignant_assigne_id', CASE WHEN m.profession_requise = 'SAGE_FEMME' THEN '${id(p, LIB)}' ELSE '${id(p, SAL)}' END,
  'type_contrat_applique', CASE WHEN m.profession_requise = 'SAGE_FEMME' THEN 'LIBERAL' ELSE 'SALARIE' END,
  'type_paiement_soignant', CASE WHEN m.profession_requise = 'SAGE_FEMME' THEN 'NOTE_HONORAIRES' ELSE 'BULLETIN_PAIE' END))
FROM public.missions m WHERE ${filtre};
INSERT INTO public.contrats_mission (mission_id, etablissement_id, soignant_id, type_contrat, numero_contrat, contenu_html, statut,
  signature_etablissement, signature_etablissement_le, signature_soignant, signature_soignant_le, mode_signature)
SELECT m.id, m.etablissement_id, m.soignant_assigne_id,
  CASE WHEN m.type_contrat_applique = 'LIBERAL' THEN 'REMPLACEMENT_LIBERAL' ELSE 'CDD' END,
  'BANC-CP-' || right(m.id::text, 6), '<p>Contrat fictif de banc.</p>', 'SIGNE_COMPLET', true, now(), true, now(), 'JOLENE_OTP'
FROM public.missions m WHERE ${filtre};`;
// Taux attendu : le taux figé, sinon celui que fn_geler_mission_a_assignation figera (établissement, groupe, 15).
const TAUX_ATTENDU = `COALESCE(m.taux_commission_fige, (SELECT COALESCE(e.taux_commission_negocie, g.taux_commission_negocie, 15)
  FROM public.etablissements e LEFT JOIN public.groupes_sante g ON g.id = e.groupe_sante_id WHERE e.id = m.etablissement_id))`;
const ETAT = p => `SELECT m.intitule, m.statut::text AS statut, m.taux_rist_plafonne::text AS tp, m.total_brut::text AS brut,
  m.net_a_payer::text AS net, m.montant_commission_ht::text AS ht,
  round(m.net_a_payer * ${TAUX_ATTENDU} / 100.0, 2)::text AS attendu
  FROM public.missions m WHERE m.id::text LIKE 'c0a1f0${p}%'`;

/** Parcours complet (transaction annulée) : la ligne de chaque mission après chaque étape, et l'escrow créé. */
const PARCOURS = (p = '11') => `${fixtures(p)}
${INSERT_MISSIONS}
 ${mission(p, 11, 'P30 salarie', ETAB_PRIVE, 'IDE', '2035-06-19 09:00+02', '2035-06-19 17:00+02', 30, 'SALARIE')},
 ${mission(p, 12, 'P20 salarie', ETAB_PRIVE, 'IDE', '2035-06-20 09:00+02', '2035-06-20 17:00+02', 20, 'SALARIE')},
 ${mission(p, 13, 'P30 liberal', ETAB_PRIVE, 'SAGE_FEMME', '2035-06-19 09:00+02', '2035-06-19 17:00+02', 30, 'LIBERAL')},
 ${mission(p, 14, 'U30 public salarie', ETAB_PUBLIC, 'IDE', '2035-06-21 09:00+02', '2035-06-21 17:00+02', 30, 'SALARIE')},
 ${mission(p, 15, 'P30 nuit dimanche', ETAB_PRIVE, 'IDE', '2035-06-16 21:00+02', '2035-06-17 07:00+02', 30, 'SALARIE')};
CREATE TEMP TABLE banc_etapes (n serial, etape text, ligne jsonb);
INSERT INTO banc_etapes (etape, ligne) SELECT '1 creation', to_jsonb(e) FROM (${ETAT(p)}) e;
UPDATE public.mission_creneaux SET fin = fin + interval '1 hour' WHERE mission_id::text LIKE 'c0a1f0${p}%' AND type_creneau = 'PREVISIONNEL';
INSERT INTO banc_etapes (etape, ligne) SELECT '2 creneau modifie', to_jsonb(e) FROM (${ETAT(p)}) e;
${assigner(p, `m.id::text LIKE 'c0a1f0${p}%'`)}
INSERT INTO banc_etapes (etape, ligne) SELECT '3 assignee', to_jsonb(e) FROM (${ETAT(p)}) e;
UPDATE public.missions SET statut = 'EN_COURS', modifie_le = now() WHERE id::text LIKE 'c0a1f0${p}%';
INSERT INTO banc_etapes (etape, ligne) SELECT '4 en cours', to_jsonb(e) FROM (${ETAT(p)}) e;
INSERT INTO public.mission_creneaux (mission_id, debut, fin, est_pause, ordre, type_creneau)
SELECT id, debut_le - interval '30 minutes', fin_le, false, 2, 'EFFECTIF' FROM public.missions WHERE id::text LIKE 'c0a1f0${p}%';
INSERT INTO banc_etapes (etape, ligne) SELECT '5 pointage', to_jsonb(e) FROM (${ETAT(p)}) e;
UPDATE public.missions SET statut = 'TERMINEE', modifie_le = now() WHERE id::text LIKE 'c0a1f0${p}%';
INSERT INTO banc_etapes (etape, ligne) SELECT '6 terminee', to_jsonb(e) FROM (${ETAT(p)}) e;
SELECT (SELECT jsonb_agg(ligne || jsonb_build_object('etape', etape) ORDER BY n) FROM banc_etapes) AS etapes,
  (SELECT jsonb_agg(jsonb_build_object('commission_cents', pe.commission_cents, 'honoraires_cents', pe.honoraires_cents))
     FROM public.paiements_escrow pe WHERE pe.mission_id::text LIKE 'c0a1f0${p}%') AS escrow;`;

/** Escrow d'une mission dont la commission stockée est périmée (plafonnée) au moment de l'assignation. */
const ESCROW_PERIME = (p = '12') => `${fixtures(p)}
${INSERT_MISSIONS} ${mission(p, 21, 'X liberal', ETAB_PRIVE, 'SAGE_FEMME', '2035-06-19 09:00+02', '2035-06-19 17:00+02', 30, 'LIBERAL')};
SET LOCAL session_replication_role = replica;
UPDATE public.missions SET montant_commission_ht = 30.00, montant_commission_tva = 6.00, montant_commission_ttc = 36.00,
  taux_rist_plafonne = 25, rist_plafond_applique = true WHERE id = '${id(p, 21)}';
SET LOCAL session_replication_role = origin;
${assigner(p, `m.id = '${id(p, 21)}'`)}
SELECT pe.commission_cents, pe.honoraires_cents, m.net_a_payer::text AS net,
  round((round(m.net_a_payer * m.taux_commission_fige / 100, 2)
    + round(round(m.net_a_payer * m.taux_commission_fige / 100, 2) * 0.20, 2)) * 100)::int AS attendu_cents
FROM public.missions m LEFT JOIN public.paiements_escrow pe ON pe.mission_id = m.id WHERE m.id = '${id(p, 21)}';`;

/** Rectification d'un litige salarié à heures inchangées par la vraie RPC administrateur. */
const LITIGE = (p = '13') => `${fixtures(p)}
${INSERT_MISSIONS}
 ${mission(p, 31, 'L1 prive', ETAB_PRIVE, 'IDE', '2035-06-19 09:00+02', '2035-06-19 17:00+02', 30, 'SALARIE')},
 ${mission(p, 32, 'L2 public', ETAB_PUBLIC, 'IDE', '2035-06-20 09:00+02', '2035-06-20 17:00+02', 30, 'SALARIE')};
${assigner(p, `m.id::text LIKE 'c0a1f0${p}%'`)}
UPDATE public.missions SET statut = 'EN_COURS', modifie_le = now() WHERE id::text LIKE 'c0a1f0${p}%';
UPDATE public.missions SET statut = 'TERMINEE', modifie_le = now() WHERE id::text LIKE 'c0a1f0${p}%';
INSERT INTO public.presences (mission_id, soignant_id, heures_reelles)
SELECT id, soignant_assigne_id, duree_heures FROM public.missions WHERE id::text LIKE 'c0a1f0${p}%';
INSERT INTO public.litiges (mission_id, soignant_id, etablissement_id, initie_par, motif, statut)
SELECT id, soignant_assigne_id, etablissement_id, 'ETABLISSEMENT', 'Banc : contestation fictive', 'OUVERT'
  FROM public.missions WHERE id::text LIKE 'c0a1f0${p}%';
CREATE TEMP TABLE banc_avant AS SELECT * FROM public.missions WHERE id::text LIKE 'c0a1f0${p}%';
CREATE TEMP TABLE banc_resultats (mission_id uuid, r jsonb);
GRANT SELECT ON banc_avant TO authenticated;
GRANT ALL ON banc_resultats TO authenticated;
SELECT set_config('request.jwt.claim.sub', '${id(p, ADMIN)}', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', '{"sub":"${id(p, ADMIN)}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
INSERT INTO banc_resultats SELECT a.id, public.fn_admin_resoudre_litige_salarie(l.id,
  'Résolution de banc à heures inchangées', 'NEUTRE', a.duree_heures, NULL, 'AUTO')
FROM banc_avant a JOIN public.litiges l ON l.mission_id = a.id;
RESET ROLE;
SELECT jsonb_agg(jsonb_build_object('intitule', a.intitule, 'succes', r.r->>'success', 'erreur', r.r->>'error',
  'avant', jsonb_build_object('tp', a.taux_rist_plafonne::text, 'brut', a.total_brut::text, 'net', a.net_a_payer::text,
    'ht', a.montant_commission_ht::text),
  'apres', jsonb_build_object('tp', m.taux_rist_plafonne::text, 'brut', m.total_brut::text, 'net', m.net_a_payer::text,
    'ht', m.montant_commission_ht::text)) ORDER BY a.intitule) AS lignes
FROM banc_resultats r JOIN banc_avant a ON a.id = r.mission_id JOIN public.missions m ON m.id = a.id;`;

/** Taux à l'assignation : établissement rattaché à un groupe (taux de groupe), et taux négocié modifié entre la
 *  création et l'assignation. Commission stockée en ASSIGNEE, escrow et commission TERMINEE. */
const TAUX_ASSIGNATION = (p = '14') => `${fixtures(p)}
INSERT INTO public.groupes_sante (id, nom, taux_commission_negocie) VALUES ('${id(p, 90)}', 'Banc CP groupe', 12);
UPDATE public.etablissements SET taux_commission_negocie = NULL, groupe_sante_id = '${id(p, 90)}' WHERE id = '${id(p, ETAB_PRIVE)}';
UPDATE public.etablissements SET taux_commission_negocie = 15, mode_paiement_commission = 'SEPA_DEBIT',
  stripe_sepa_payment_method_id = 'pm_banc_${p}_b', stripe_customer_id = 'cus_banc_${p}_b' WHERE id = '${id(p, ETAB_PUBLIC)}';
${INSERT_MISSIONS}
 ${mission(p, 51, 'T groupe', ETAB_PRIVE, 'SAGE_FEMME', '2035-06-19 09:00+02', '2035-06-19 17:00+02', 30, 'LIBERAL')},
 ${mission(p, 52, 'T taux modifie', ETAB_PUBLIC, 'SAGE_FEMME', '2035-06-20 09:00+02', '2035-06-20 17:00+02', 30, 'LIBERAL')};
UPDATE public.etablissements SET taux_commission_negocie = 10 WHERE id = '${id(p, ETAB_PUBLIC)}';
${assigner(p, `m.id::text LIKE 'c0a1f0${p}%'`)}
CREATE TEMP TABLE banc_assignee AS SELECT id, intitule, montant_commission_ht, montant_commission_ttc, net_a_payer, taux_commission_fige
  FROM public.missions WHERE id::text LIKE 'c0a1f0${p}%';
UPDATE public.missions SET statut = 'EN_COURS', modifie_le = now() WHERE id::text LIKE 'c0a1f0${p}%';
UPDATE public.missions SET statut = 'TERMINEE', modifie_le = now() WHERE id::text LIKE 'c0a1f0${p}%';
SELECT jsonb_agg(jsonb_build_object('intitule', a.intitule, 'fige', a.taux_commission_fige::text,
  'ttc_assignee_cents', round(a.montant_commission_ttc * 100)::int, 'escrow_cents', pe.commission_cents,
  'ttc_terminee_cents', round(m.montant_commission_ttc * 100)::int,
  'ht_assignee', a.montant_commission_ht::text, 'ht_terminee', m.montant_commission_ht::text) ORDER BY a.intitule) AS lignes
FROM banc_assignee a JOIN public.missions m ON m.id = a.id LEFT JOIN public.paiements_escrow pe ON pe.mission_id = a.id;`;

// Lot « lignes enregistrées » : validé avant la migration, relu après.
const PL = '21';
const LIGNES_AVANT = `${fixtures(PL)}
${INSERT_MISSIONS}
 ${mission(PL, 41, 'A ouverte 30', ETAB_PRIVE, 'IDE', '2035-06-19 09:00+02', '2035-06-19 17:00+02', 30, 'SALARIE')},
 ${mission(PL, 42, 'B assignee 30', ETAB_PRIVE, 'IDE', '2035-06-20 09:00+02', '2035-06-20 17:00+02', 30, 'SALARIE')},
 ${mission(PL, 43, 'C en cours liberal 30', ETAB_PRIVE, 'SAGE_FEMME', '2035-06-21 09:00+02', '2035-06-21 17:00+02', 30, 'LIBERAL')},
 ${mission(PL, 44, 'D terminee 30', ETAB_PRIVE, 'IDE', '2035-06-22 09:00+02', '2035-06-22 17:00+02', 30, 'SALARIE')},
 ${mission(PL, 45, 'E expiree 30', ETAB_PRIVE, 'IDE', '2035-06-23 09:00+02', '2035-06-23 17:00+02', 30, 'SALARIE')},
 ${mission(PL, 46, 'F ouverte 20', ETAB_PRIVE, 'IDE', '2035-06-25 09:00+02', '2035-06-25 17:00+02', 20, 'SALARIE')},
 ${mission(PL, 47, 'G public assignee 30', ETAB_PUBLIC, 'IDE', '2035-06-26 09:00+02', '2035-06-26 17:00+02', 30, 'SALARIE')},
 ${mission(PL, 48, 'H ouverte refusee 30', ETAB_PRIVE, 'IDE', '2035-06-27 09:00+02', '2035-06-27 17:00+02', 30, 'SALARIE')},
 ${mission(PL, 49, 'I en cours facturee taux perime', ETAB_PRIVE, 'IDE', '2035-06-28 09:00+02', '2035-06-28 17:00+02', 30, 'SALARIE')},
 ${mission(PL, 50, 'J en cours facturee taux et commission perimes', ETAB_PRIVE, 'IDE', '2035-06-29 09:00+02', '2035-06-29 17:00+02', 30, 'SALARIE')};
${assigner(PL, `m.id IN ('${id(PL, 42)}', '${id(PL, 43)}', '${id(PL, 44)}', '${id(PL, 47)}', '${id(PL, 49)}', '${id(PL, 50)}')`)}
UPDATE public.missions SET statut = 'EN_COURS', modifie_le = now() WHERE id IN ('${id(PL, 43)}', '${id(PL, 44)}', '${id(PL, 49)}', '${id(PL, 50)}');
-- I et J : commission déjà facturée (hors étape 6a), taux plafonné à 25 €/h laissé par l'ancien zzzz. I a une commission
-- égale au calcul sur son net ; J garde celle de l'ancien zzzz sur 25 €/h : reposer son taux ferait bouger sa commission,
-- J doit rester en l'état.
SET LOCAL session_replication_role = replica;
UPDATE public.missions SET taux_rist_plafonne = 25, rist_plafond_applique = true, commission_facturee = true
 WHERE id IN ('${id(PL, 49)}', '${id(PL, 50)}');
UPDATE public.missions SET montant_commission_ht = round(net_a_payer * taux_commission_fige / 100, 2),
  montant_commission_tva = round(round(net_a_payer * taux_commission_fige / 100, 2) * 0.20, 2),
  montant_commission_ttc = round(net_a_payer * taux_commission_fige / 100, 2) + round(round(net_a_payer * taux_commission_fige / 100, 2) * 0.20, 2)
 WHERE id = '${id(PL, 49)}';
UPDATE public.missions SET montant_commission_ht = 36.30, montant_commission_tva = 7.26, montant_commission_ttc = 43.56
 WHERE id = '${id(PL, 50)}';
SET LOCAL session_replication_role = origin;
UPDATE public.missions SET statut = 'TERMINEE', modifie_le = now() WHERE id = '${id(PL, 44)}';
SELECT public.fn_test_update_mission('${id(PL, 45)}', '{"statut":"EXPIREE"}'::jsonb);
CREATE TABLE public.banc_cp_lignes_avant AS SELECT * FROM public.missions WHERE id::text LIKE 'c0a1f0${PL}%';
CREATE TABLE public.banc_cp_compteurs AS SELECT 'avant'::text AS quand,
  (SELECT count(*)::int FROM public.notifications) AS notifications, (SELECT count(*)::int FROM public.email_queue) AS emails,
  (SELECT count(*)::int FROM public.sms_envoyes) AS sms, (SELECT count(*)::int FROM public.journaux_audit) AS audit,
  (SELECT count(*)::int FROM public.paiements_escrow) AS escrow;
-- Déclencheur de banc : toute mise à jour de H échoue, pour prouver que la correction reste tolérante.
CREATE FUNCTION public.banc_cp_refus() RETURNS trigger LANGUAGE plpgsql AS $banc_refus$
BEGIN
  IF NEW.id = '${id(PL, 48)}' THEN RAISE EXCEPTION 'banc : refus simulé'; END IF;
  RETURN NEW;
END $banc_refus$;
CREATE TRIGGER aaaa_banc_cp_refus BEFORE UPDATE ON public.missions FOR EACH ROW EXECUTE FUNCTION public.banc_cp_refus();
COMMIT;
SELECT jsonb_agg(to_jsonb(e) ORDER BY e.intitule) AS lignes FROM (${ETAT(PL)}) e;`;

const LIGNES_APRES = `
DROP TRIGGER aaaa_banc_cp_refus ON public.missions;
DROP FUNCTION public.banc_cp_refus();
INSERT INTO public.banc_cp_compteurs SELECT 'apres',
  (SELECT count(*)::int FROM public.notifications), (SELECT count(*)::int FROM public.email_queue),
  (SELECT count(*)::int FROM public.sms_envoyes), (SELECT count(*)::int FROM public.journaux_audit),
  (SELECT count(*)::int FROM public.paiements_escrow);
SELECT
  (SELECT jsonb_agg(to_jsonb(c) - 'quand' ORDER BY c.quand DESC) FROM public.banc_cp_compteurs c) AS compteurs,
  (SELECT jsonb_agg(jsonb_build_object('intitule', a.intitule, 'statut', m.statut::text,
     'ht_avant', a.montant_commission_ht::text, 'ht_apres', m.montant_commission_ht::text,
     'attendu', round(m.net_a_payer * ${TAUX_ATTENDU} / 100.0, 2)::text,
     'tp', m.taux_rist_plafonne::text, 'applique', m.rist_plafond_applique,
     'montants_avant', jsonb_build_array(a.total_brut, a.net_a_payer, a.montant_commission_ht, a.montant_commission_ttc, a.commission_facturee),
     'montants_apres', jsonb_build_array(m.total_brut, m.net_a_payer, m.montant_commission_ht, m.montant_commission_ttc, m.commission_facturee),
     'ligne_identique', to_jsonb(m) = to_jsonb(a)) ORDER BY a.intitule)
     FROM public.banc_cp_lignes_avant a JOIN public.missions m ON m.id = a.id) AS lignes;`;

/** Fonctions redéfinies par la migration : corps LIVE (dump d'avant) et corps installés. */
export const REDEFINITIONS = [
  { schema: 'public', nom: 'fn_calculer_financier_mission', avant: '0c3fc9261f2a8dfe16c8f62fe3dfa635', apres: 'e5f331d1f986b88e27e87334d3727d35' },
  { schema: 'public', nom: 'dec_calculer_commission', avant: '2767aab47df4d531744cd751a4faed95', apres: 'edc8b93134164873f5296f0ad87be617' },
  { schema: 'public', nom: 'fn_trg_escrow_creer_a_confirmation', avant: '88a4ecdb05a9cde241be2725e48fe9db', apres: '101f4f7316e2708291777ef8ee3349ab' },
];

const parIntitule = lignes => Object.fromEntries((lignes ?? []).map(l => [l.intitule, l]));

test('dump épinglé AVANT la migration ; dump courant AVANT ou APRÈS (sans base)', () => {
  const avant = racineAvant(DUMP_AVANT_COMMISSION_PLAFOND);
  try {
    assert.equal(etatDuDumpCourant(REDEFINITIONS, readFileSync(join(avant.racine, 'supabase/schema/public.sql'), 'utf8')).etat, 'AVANT');
  } finally {
    avant.nettoyer();
  }
  const courant = etatDuDumpCourant(REDEFINITIONS);
  assert.ok(['AVANT', 'APRES'].includes(courant.etat), `dump courant incohérent avec la migration : ${JSON.stringify(courant.fonctions)}`);
});

test('commission sans plafond générique : constat sur le LIVE, corrigé par la migration', { timeout: 900_000 }, async () => {
  const m = await moteur();
  const executer = m.executer;
  const avant = racineAvant(DUMP_AVANT_COMMISSION_PLAFOND);
  const lire = async sql => {
    try {
      return (await executer(sql)).at(-1);
    } finally {
      await executer('ROLLBACK;').catch(() => {});
    }
  };
  try {
    const { instructions, passe } = await charger(executer, { racine: avant.racine, lot: m.lot, journal: console.log });
    assert.ok(passe > instructions * 0.98, `schéma chargé : ${passe}/${instructions}`);
    for (const instr of parametresRequis(RACINE, ['inscriptions_publiques_actives', 'taux_horaire_minimum_salarie'])) await executer(instr);

    // 1. Constat sur les corps LIVE.
    const parcoursAvant = await lire(PARCOURS());
    const creation = parcoursAvant.etapes.find(e => e.intitule === 'P30 salarie' && e.etape === '1 creation');
    assert.deepEqual([creation.tp, creation.brut, creation.ht], ['25.00', '200.00', '36.30'],
      'constat non reproduit : mission ouverte à 30 €/h non plafonnée à 25 €/h');
    assert.ok(parcoursAvant.etapes.some(e => e.ht !== e.attendu), 'constat non reproduit : commission stockée toujours égale au calcul');
    assert.deepEqual(parcoursAvant.escrow, [{ commission_cents: 4050, honoraires_cents: 27000 }],
      'constat non reproduit : escrow figé sur la commission périmée');
    assert.deepEqual(await lire(ESCROW_PERIME()), { commission_cents: 3600, honoraires_cents: 24000, net: '240.00', attendu_cents: 4320 });
    const litigeAvant = parIntitule((await lire(LITIGE())).lignes);
    assert.deepEqual(litigeAvant['L1 prive'].apres, { tp: '25.00', brut: '200.00', net: '242.00', ht: '36.30' },
      'constat non reproduit : litige privé à heures inchangées');
    assert.deepEqual(litigeAvant['L1 prive'].avant, { tp: '30.00', brut: '240.00', net: '290.40', ht: '43.56' });
    assert.equal(litigeAvant['L2 public'].apres.tp, '25.00', 'constat non reproduit : plafond public remplacé par 25 €/h');

    // 2. Lignes enregistrées avant la migration, puis la migration.
    const lignesAvant = parIntitule((await executer(LIGNES_AVANT)).at(-1).lignes);
    assert.equal(lignesAvant['A ouverte 30'].ht, '36.30');
    assert.notEqual(lignesAvant['B assignee 30'].ht, lignesAvant['B assignee 30'].attendu);
    await executer(readFileSync(join(RACINE, MIGRATION), 'utf8'));
    const { compteurs, lignes } = (await executer(LIGNES_APRES)).at(-1);
    assert.deepEqual(compteurs[0], compteurs[1], `notification, courriel, SMS, audit ou escrow créés par la migration : ${JSON.stringify(compteurs)}`);
    const apres = parIntitule(lignes);
    for (const intitule of ['A ouverte 30', 'B assignee 30', 'F ouverte 20', 'G public assignee 30', 'C en cours liberal 30']) {
      assert.equal(apres[intitule].ht_apres, apres[intitule].attendu, `${intitule} : commission non recalculée`);
    }
    assert.equal(apres['A ouverte 30'].ht_apres, '43.56');
    assert.equal(apres['G public assignee 30'].tp, '24.05', 'plafond public perdu');
    const i = apres['I en cours facturee taux perime'];
    assert.deepEqual([lignesAvant['I en cours facturee taux perime'].tp, i.tp, i.applique], ['25.00', '30.00', false],
      'taux plafonné périmé non reposé');
    assert.deepEqual(i.montants_apres, i.montants_avant, 'montant facturé modifié en reposant le taux');
    assert.equal(apres['J en cours facturee taux et commission perimes'].ligne_identique, true,
      'J : taux reposé alors que la commission facturée aurait bougé');
    for (const intitule of ['D terminee 30', 'E expiree 30', 'H ouverte refusee 30', 'C en cours liberal 30']) {
      assert.equal(apres[intitule].ligne_identique, true, `${intitule} modifiée par la migration`);
    }
    assert.equal(apres['E expiree 30'].ht_apres, '36.30', 'mission EXPIREE corrigée malgré la consigne');

    // 3. Les mêmes parcours après.
    const parcoursApres = await lire(PARCOURS('31'));
    for (const e of parcoursApres.etapes) {
      assert.equal(e.ht, e.attendu, `${e.intitule}, étape ${e.etape} : commission ${e.ht} au lieu de ${e.attendu}`);
      if (e.intitule === 'U30 public salarie' && e.etape >= '3') assert.equal(e.tp, '24.05', `plafond public perdu à l'étape ${e.etape}`);
      if (e.intitule !== 'U30 public salarie') assert.notEqual(e.tp, '25.00', `${e.intitule} : plafond générique à l'étape ${e.etape}`);
    }
    const terminees = p => Object.fromEntries(p.etapes.filter(e => e.etape === '6 terminee')
      .map(e => [e.intitule, [e.brut, e.net, e.ht]]));
    assert.deepEqual(terminees(parcoursApres), terminees(parcoursAvant), 'montants TERMINEE modifiés');
    const assigneeLib = parcoursApres.etapes.find(e => e.intitule === 'P30 liberal' && e.etape === '3 assignee');
    const htLib = Number(assigneeLib.ht);
    assert.deepEqual(parcoursApres.escrow, [{ commission_cents: Math.round((htLib + Math.round(htLib * 20) / 100) * 100),
      honoraires_cents: Math.round(Number(assigneeLib.net) * 100) }], 'escrow différent de la commission facturée sur le même net');
    assert.deepEqual(await lire(ESCROW_PERIME('32')), { commission_cents: 4320, honoraires_cents: 24000, net: '240.00', attendu_cents: 4320 });
    const litigeApres = parIntitule((await lire(LITIGE('33'))).lignes);
    for (const [intitule, l] of Object.entries(litigeApres)) {
      assert.equal(l.succes, 'true', `${intitule} : ${l.erreur}`);
      assert.deepEqual(l.apres, l.avant, `${intitule} : rectification à heures inchangées non neutre`);
    }
    assert.equal(litigeApres['L2 public'].apres.tp, '24.05');
    const taux = parIntitule((await lire(TAUX_ASSIGNATION('34'))).lignes);
    assert.deepEqual(taux['T groupe'], { intitule: 'T groupe', fige: '12', ttc_assignee_cents: 3456, escrow_cents: 3456,
      ttc_terminee_cents: 3456, ht_assignee: '28.80', ht_terminee: '28.80' }, 'taux de groupe : ASSIGNEE, escrow et TERMINEE divergent');
    assert.deepEqual(taux['T taux modifie'], { intitule: 'T taux modifie', fige: '10.00', ttc_assignee_cents: 2880, escrow_cents: 2880,
      ttc_terminee_cents: 2880, ht_assignee: '24.00', ht_terminee: '24.00' }, 'taux modifié : ASSIGNEE, escrow et TERMINEE divergent');
    console.log('Banc commission plafond : constat reproduit, lignes non terminées recalculées sans effet de bord, parcours, escrow et litige conformes.');
  } finally {
    avant.nettoyer();
    await m.fermer?.();
  }
});
