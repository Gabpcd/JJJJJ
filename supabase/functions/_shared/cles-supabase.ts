/**
 * cles-supabase.ts — lecture unique des clés d'API Supabase dans le runtime Edge.
 *
 * Plan : docs/MIGRATION_CLES_API_SUPABASE.md (§ 3, lot A ; § 4, retour arrière).
 *
 * Supabase injecte deux générations de variables dans chaque fonction :
 *   - `SUPABASE_SECRET_KEYS` et `SUPABASE_PUBLISHABLE_KEYS` : dictionnaires JSON
 *     `{ "<nom>": "<clé>" }` des clés publishable et secret du projet ;
 *   - `SUPABASE_SERVICE_ROLE_KEY` et `SUPABASE_ANON_KEY` : les noms d'origine.
 *
 * Toute fonction lit ses clés ici, jamais par `Deno.env.get` :
 *   - `cleSecrete()` : clé du client d'administration et des appels de service ;
 *   - `clePublique()` : clé du client qui vérifie ou porte un jeton d'utilisateur.
 *
 * Levier de retour arrière : le secret Edge `JOLENE_CLES_LEGACY=1` renvoie les
 * deux lectures aux variables d'origine, sans redéploiement. Il ne retire rien à
 * ce qui est accepté en entrée (`clesSecretesConnues`).
 *
 * Règle de confidentialité : ce module ne journalise jamais une clé, ni entière,
 * ni par fragment.
 */

const NOM_PAR_DEFAUT = 'default';

function lire(nom: string): string {
  const valeur = Deno.env.get(nom);
  return typeof valeur === 'string' ? valeur.trim() : '';
}

/**
 * Lit un dictionnaire de clés nommées. Une valeur absente, un JSON invalide ou
 * une forme inattendue donnent un dictionnaire vide : le contenu brut n'est
 * jamais interprété comme une clé.
 */
function dictionnaire(nom: string): Record<string, string> {
  const brut = lire(nom);
  if (!brut) return {};
  let analyse: unknown;
  try {
    analyse = JSON.parse(brut);
  } catch {
    return {};
  }
  if (!analyse || typeof analyse !== 'object' || Array.isArray(analyse)) return {};
  const cles: Record<string, string> = {};
  for (const [cle, valeur] of Object.entries(analyse as Record<string, unknown>)) {
    if (typeof valeur === 'string' && valeur.trim()) cles[cle] = valeur.trim();
  }
  return cles;
}

function uniques(valeurs: readonly string[]): string[] {
  return [...new Set(valeurs.filter(Boolean))];
}

/** Vrai quand le secret Edge `JOLENE_CLES_LEGACY=1` est posé (retour arrière, § 4 du plan). */
export function levierLegacyActif(): boolean {
  return lire('JOLENE_CLES_LEGACY') === '1';
}

/**
 * Clé secrète du projet : client d'administration et appels de service.
 * Chaîne vide si rien n'est configuré ; l'appelant échoue alors fermé.
 */
export function cleSecrete(): string {
  const origine = lire('SUPABASE_SERVICE_ROLE_KEY');
  if (levierLegacyActif()) return origine;
  return dictionnaire('SUPABASE_SECRET_KEYS')[NOM_PAR_DEFAUT] || origine;
}

/**
 * Clé publique du projet : client qui vérifie ou porte un jeton d'utilisateur.
 * Chaîne vide si rien n'est configuré.
 */
export function clePublique(): string {
  const origine = lire('SUPABASE_ANON_KEY');
  if (levierLegacyActif()) return origine;
  return dictionnaire('SUPABASE_PUBLISHABLE_KEYS')[NOM_PAR_DEFAUT] || origine;
}

/** Toutes les clés publiques connues du runtime, quelle que soit la génération. */
export function clesPubliquesConnues(): string[] {
  return uniques([
    ...Object.values(dictionnaire('SUPABASE_PUBLISHABLE_KEYS')),
    lire('SUPABASE_ANON_KEY'),
    lire('SUPABASE_PUBLISHABLE_KEY'),
    lire('SB_PUBLISHABLE_KEY'),
  ]);
}

function roleDuJeton(valeur: string): string {
  const segments = valeur.split('.');
  if (segments.length !== 3) return '';
  try {
    const base64 = segments[1].replace(/-/g, '+').replace(/_/g, '/');
    const contenu = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
    return typeof contenu?.role === 'string' ? contenu.role : '';
  } catch {
    return '';
  }
}

/**
 * Vrai pour une clé distribuée aux clients : préfixe `sb_publishable_`, clé
 * publique connue du runtime, ou jeton d'origine au rôle `anon`.
 *
 * Le contenu d'un jeton n'est lu ici que pour REFUSER : il n'accorde jamais rien.
 */
export function estClePublique(valeur: string): boolean {
  const cle = (valeur || '').trim();
  if (!cle) return false;
  if (cle.startsWith('sb_publishable_')) return true;
  if (clesPubliquesConnues().includes(cle)) return true;
  return roleDuJeton(cle) === 'anon';
}

/**
 * Clés secrètes qui prouvent un appel de service, lues dans l'environnement.
 * Tous les noms du dictionnaire comptent (le Vault peut porter une autre clé
 * secrète que `default`). Une clé publique n'y entre jamais : les clients
 * l'envoient dans `apikey` à chaque requête.
 */
export function clesSecretesConnues(): string[] {
  return uniques([
    ...Object.values(dictionnaire('SUPABASE_SECRET_KEYS')),
    lire('SUPABASE_SERVICE_ROLE_KEY'),
    lire('SUPABASE_SECRET_KEY'),
    lire('SB_SECRET_KEY'),
  ]).filter((cle) => !estClePublique(cle));
}

/**
 * Le Bearer de service accompagne encore `apikey` : `deploy-supabase` déploie les
 * fonctions une par une, et une cible pas encore redéployée ne connaît que lui.
 * À passer à `false` une fois toutes les cibles déployées avec le contrôle par
 * `apikey` (docs/MIGRATION_CLES_API_SUPABASE.md, § 3, lot B).
 */
const BEARER_DE_SERVICE_EN_TRANSITION = true;

/**
 * En-têtes d'un appel de service d'une fonction vers une autre.
 * Sans clé configurée : aucun en-tête, la cible répond 401.
 */
export function enTetesAppelService(
  supplementaires: Record<string, string> = {},
): Record<string, string> {
  const cle = cleSecrete();
  if (!cle) return { ...supplementaires };
  return {
    ...supplementaires,
    apikey: cle,
    ...(BEARER_DE_SERVICE_EN_TRANSITION ? { Authorization: `Bearer ${cle}` } : {}),
  };
}

/**
 * Fonctions dont la passerelle exige un JWT (`verify_jwt = true`), relevées en
 * production le 10/12/2026 et tenues égales à `supabase/config.toml` par
 * `tests/node/cles-supabase-edge.node.mjs`. Une clé secrète n'est pas un JWT :
 * un appel de service y est rejeté en 401 avant le code de la fonction.
 */
export const FONCTIONS_JETON_OBLIGATOIRE: readonly string[] = Object.freeze([
  'admin-invoke',
  'chorus-pro-verify',
  'copies-bulletins',
  'finalize-etablissement-proof-upload',
  'verify-justificatif-fonction',
  'verify-piece-identite-etab',
]);

/** Vrai si un appel de service par clé secrète ne peut pas atteindre cette fonction. */
export function cibleExigeUnJeton(fonction: string): boolean {
  return FONCTIONS_JETON_OBLIGATOIRE.includes(fonction);
}
