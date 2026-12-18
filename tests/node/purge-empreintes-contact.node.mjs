// Durée annoncée des empreintes du formulaire de contact : trois nombres liés, aucun ne bouge seul.
//
//   - durée affichée par la politique de confidentialité (§ 2.7) : DUREE_MAX_EMPREINTES_RAPPEL_HEURES (24 h, texte
//     validé le 18/12/2026 : « 24 heures au plus ») ;
//   - fenêtre demandée à fn_verifier_rate_limit et au quota en mémoire par contact-form : FENETRE_QUOTA_CONTACT_SECONDES ;
//   - seuil de purge des lignes edge_contact_email / edge_contact_ip par la tâche nettoyage-rate-limits (migration
//     20261223090000), toutes les heures.
//
// Règles : fenêtre ≤ seuil de purge (une ligne n'est jamais purgée pendant que son quota s'applique, et
// fn_verifier_rate_limit ne repousse pas premiere_tentative) ; seuil de purge + période de la tâche (1 h) < durée
// affichée ; la page n'écrit la durée que par la constante. Sans base (lecture des sources).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lire = chemin => readFileSync(join(RACINE, chemin), 'utf8');
const sansCommentaires = texte => texte.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const rappel = lire('src/lib/seo-contenu/rappel.ts');
const page = lire('src/pages/PageConfidentialite.tsx');
const edge = sansCommentaires(lire('supabase/functions/contact-form/index.ts'));
const migration = lire('supabase/migrations/20261223090000_purge_empreintes_contact.sql');
const ACTIONS = ['edge_contact_email', 'edge_contact_ip'];

const dureeAffichee = () => {
  const m = rappel.match(/export const DUREE_MAX_EMPREINTES_RAPPEL_HEURES = (\d+);/);
  assert.ok(m, 'constante DUREE_MAX_EMPREINTES_RAPPEL_HEURES introuvable');
  return Number(m[1]);
};

const fenetreEdgeSecondes = () => {
  const m = edge.match(/const FENETRE_QUOTA_CONTACT_SECONDES = (\d+) \* 3600;/);
  assert.ok(m, 'constante FENETRE_QUOTA_CONTACT_SECONDES introuvable (forme « N * 3600 » attendue)');
  return Number(m[1]) * 3600;
};

const appelsRpc = () => [...edge.matchAll(/rpc\('fn_verifier_rate_limit',\s*\{([\s\S]*?)\}\)/g)].map(([, corps]) => ({
  action: corps.match(/p_action:\s*'([^']+)'/)?.[1],
  fenetre: corps.match(/p_fenetre_secondes:\s*([^,\n}]+)/)?.[1]?.trim(),
}));

const seuilPurgeHeures = () => {
  const commande = migration.match(/\$commande_apres\$([\s\S]*?)\$commande_apres\$/)?.[1];
  assert.ok(commande, 'commande de la tâche introuvable dans 20261223090000');
  const m = commande.match(/CASE WHEN action IN \(([^)]*)\) THEN interval '(\d+) hours' ELSE interval '(\d+) hours' END/);
  assert.ok(m, `forme de la commande inattendue : ${commande}`);
  const actions = m[1].split(',').map(s => s.trim().replace(/^'|'$/g, '')).sort();
  return { actions, formulaire: Number(m[2]), autres: Number(m[3]) };
};

const periodeTacheHeures = () => {
  assert.match(migration, /c_horaire CONSTANT text := '15 \* \* \* \*';/, 'tâche horaire attendue (minute 15 de chaque heure)');
  return 1;
};

test('durée affichée : 24 h, texte validé', () => {
  assert.equal(dureeAffichee(), 24);
});

test('contact-form : les deux appels à fn_verifier_rate_limit portent la fenêtre de la constante, en littéral', () => {
  const appels = appelsRpc();
  assert.deepEqual(appels.map(a => a.action).sort(), ACTIONS);
  for (const a of appels) assert.equal(Number(a.fenetre), fenetreEdgeSecondes(), `${a.action} : fenêtre ${a.fenetre}`);
  assert.match(edge, /appliquerQuotaMemoire\('contact-form-email', contactEmpreinte, \{ max: 3, fenetreMs: FENETRE_QUOTA_CONTACT_SECONDES \* 1000 \}\)/);
  assert.doesNotMatch(edge, /applyRateLimit\(/, 'quotas en mémoire bornés seulement (_shared/quota-memoire.ts)');
  assert.doesNotMatch(edge, /86400|24 \* 60 \* 60/, 'aucune fenêtre de 24 h restante');
});

test('migration : purge des deux clés du formulaire seulement, à un seuil plus court que les autres', () => {
  const { actions, formulaire, autres } = seuilPurgeHeures();
  assert.deepEqual(actions, ACTIONS);
  assert.equal(autres, 25, 'les autres clés gardent la conservation de 20261220090000');
  assert.ok(formulaire < autres);
});

test('liaison : fenêtre ≤ seuil de purge ; seuil + période de la tâche < durée affichée', () => {
  const fenetreH = fenetreEdgeSecondes() / 3600;
  const { formulaire } = seuilPurgeHeures();
  assert.ok(fenetreH <= formulaire, `fenêtre ${fenetreH} h > purge ${formulaire} h`);
  assert.ok(formulaire + periodeTacheHeures() < dureeAffichee(), `purge ${formulaire} h + 1 h ≥ ${dureeAffichee()} h affichées`);
});

test('page : la durée du § 2.7 ne s\'écrit que par la constante', () => {
  const debut = page.indexOf('id="demandes-rappel"');
  const fin = page.indexOf('</ul>', debut);
  assert.ok(debut > 0 && fin > debut, '§ 2.7 introuvable');
  const bloc = page.slice(debut, fin);
  assert.match(bloc, /pendant \{DUREE_MAX_EMPREINTES_RAPPEL_HEURES\} heures au plus/);
  assert.doesNotMatch(bloc, /\d+\s*heures|\d+\s*h\b/, 'aucune durée en chiffres dans le § 2.7 hormis la constante');
  assert.match(page, /import \{[^}]*DUREE_MAX_EMPREINTES_RAPPEL_HEURES[^}]*\} from '@\/lib\/seo-contenu\/rappel'/);
});
