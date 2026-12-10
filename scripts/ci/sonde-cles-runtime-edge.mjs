// Sonde en lecture seule : nature des variables de clés que le runtime Edge reçoit.
//
// Question posée par docs/MIGRATION_CLES_API_SUPABASE.md (§ 2.2) : que contiennent
// `SUPABASE_SERVICE_ROLE_KEY` et `SUPABASE_ANON_KEY` dans les Edge Functions — le JWT
// legacy, la nouvelle clé (`sb_secret_`, `sb_publishable_`), rien ?
//
// Méthode : aucune fonction n'est déployée et aucune valeur n'est lue dans le runtime.
// L'API de gestion publie, pour chaque secret Edge du projet (variables par défaut
// comprises), son nom et l'empreinte SHA-256 de sa valeur
// (`GET /v1/projects/{ref}/secrets`). On calcule la même empreinte pour chaque clé
// d'API du projet (`GET /v1/projects/{ref}/api-keys?reveal=true`) et on compare.
// Deux lectures, zéro écriture. Limite : c'est la vue de l'API de gestion sur les
// secrets du projet, pas une lecture faite depuis l'intérieur d'une fonction.
//
// Les journaux GitHub Actions du dépôt sont publics : ce script ne publie que des
// catégories prises dans un vocabulaire fermé, des entiers et des noms de clés au
// format restreint. Jamais une valeur, un extrait, une empreinte, une URL ni un
// message d'exception.
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CIBLES = Object.freeze({
  staging: Object.freeze({
    ref: 'mejpriaetwgtcstbgfid', variableRef: 'STAGING_SUPABASE_PROJECT_REF', variableJeton: 'STAGING_SUPABASE_ACCESS_TOKEN',
  }),
  production: Object.freeze({
    ref: 'flripxtsyegjshnhzjkz', variableRef: 'SUPABASE_PROJECT_REF', variableJeton: 'SUPABASE_ACCESS_TOKEN',
  }),
});

/** Variables observées : celles que lisent `supabase/functions` et le levier de retour. */
export const VARIABLES = Object.freeze([
  'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY', 'SUPABASE_SECRET_KEYS', 'SUPABASE_PUBLISHABLE_KEYS',
  'SUPABASE_SECRET_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'SB_SECRET_KEY', 'SB_PUBLISHABLE_KEY',
  'CRON_AUTOMATIONS_SECRET', 'CRON_SECRET', 'JOLENE_CLES_LEGACY',
]);

const TYPES = Object.freeze(['legacy', 'publishable', 'secret']);
const DICTIONNAIRES = Object.freeze({ SUPABASE_SECRET_KEYS: 'secret', SUPABASE_PUBLISHABLE_KEYS: 'publishable' });
const EMPREINTE = /^[a-f0-9]{64}$/;
const NOM_PUBLIABLE = /^[A-Za-z0-9_-]{1,40}$/;

class SondeError extends Error {
  constructor(libelle) {
    super(libelle);
    this.libelle = libelle;
  }
}
const echec = libelle => { throw new SondeError(libelle); };

const empreinte = valeur => createHash('sha256').update(valeur).digest('hex');
const nomPubliable = nom => (typeof nom === 'string' && NOM_PUBLIABLE.test(nom) ? nom : 'nom non publiable');

/** Clés du projet dont la valeur est lisible : type connu, valeur textuelle non masquée. */
function clesLisibles(cles) {
  if (!Array.isArray(cles)) return [];
  return cles.filter(cle => cle && typeof cle === 'object' && TYPES.includes(cle.type)
    && typeof cle.api_key === 'string' && cle.api_key.length >= 20 && !/[·•*…]/.test(cle.api_key));
}

/** Inventaire publiable : type, nom au format restreint, état. Jamais une valeur. */
export function inventaireCles(cles) {
  const liste = Array.isArray(cles) ? cles.filter(cle => cle && typeof cle === 'object') : [];
  const lisibles = new Set(clesLisibles(liste));
  return liste.map(cle => ({
    type: TYPES.includes(cle.type) ? cle.type : 'autre',
    nom: nomPubliable(cle.name),
    desactivee: cle.disabled === true,
    lisible: lisibles.has(cle),
  })).sort((a, b) => `${a.type}:${a.nom}`.localeCompare(`${b.type}:${b.nom}`));
}

/**
 * Sérialisations plausibles d'un dictionnaire `{ nom: clé }`. La plateforme ne documente
 * pas la forme exacte du JSON : on essaie les ordres et espacements courants, avec et
 * sans les clés désactivées. Sans correspondance, la variable est dite « non identifiée ».
 */
function candidatsDictionnaire(cles) {
  const jeux = [cles.filter(cle => cle.disabled !== true), cles];
  const candidats = [];
  for (const jeu of jeux) {
    if (jeu.length === 0) continue;
    const ordres = [
      jeu,
      [...jeu].sort((a, b) => String(a.name).localeCompare(String(b.name))),
      [...jeu].sort((a, b) => (a.name === 'default' ? -1 : b.name === 'default' ? 1 : 0)),
      [...jeu].reverse(),
    ];
    for (const ordre of ordres) {
      const objet = Object.fromEntries(ordre.map(cle => [String(cle.name), cle.api_key]));
      const noms = ordre.map(cle => nomPubliable(cle.name));
      const compact = JSON.stringify(objet);
      const formes = [
        compact,
        JSON.stringify(objet, null, 2),
        compact.replace(/":"/g, '": "').replace(/","/g, '", "'),
        compact.replace(/":"/g, '": "'),
      ];
      for (const forme of formes) candidats.push({ empreinte: empreinte(forme), noms });
    }
  }
  return candidats;
}

/**
 * Classe chaque variable observée. `secrets` est la réponse de `/secrets`
 * (`[{ name, value }]`, `value` étant l'empreinte SHA-256), `cles` celle de
 * `/api-keys?reveal=true`. Le résultat ne contient ni valeur ni empreinte.
 */
export function classerVariablesEdge({ secrets, cles }) {
  const lignes = Array.isArray(secrets) ? secrets.filter(ligne => ligne && typeof ligne === 'object') : [];
  const lisibles = clesLisibles(cles);
  const parEmpreinte = new Map();
  for (const cle of lisibles) {
    const marque = empreinte(cle.api_key);
    // Deux clés de même valeur : on ne tranche pas, la catégorie reste le type.
    parEmpreinte.set(marque, parEmpreinte.has(marque) ? { ...parEmpreinte.get(marque), ambigue: true } : cle);
  }

  return VARIABLES.map((variable) => {
    const trouvees = lignes.filter(ligne => ligne.name === variable);
    if (trouvees.length === 0) return { variable, categorie: 'absente' };
    if (trouvees.length > 1) return { variable, categorie: 'présente plusieurs fois (liste incohérente)' };
    const observee = [trouvees[0].digest, trouvees[0].value].find(valeur => typeof valeur === 'string' && EMPREINTE.test(valeur));
    if (!observee) return { variable, categorie: 'présente, empreinte non fournie par l’API de gestion' };

    const cle = parEmpreinte.get(observee);
    if (cle) {
      const etat = cle.disabled === true ? ', désactivée' : '';
      return {
        variable,
        categorie: cle.ambigue
          ? `clé ${cle.type} (plusieurs clés de même valeur)`
          : `clé ${cle.type} « ${nomPubliable(cle.name)} »${etat}`,
      };
    }

    const typeDictionnaire = DICTIONNAIRES[variable];
    if (typeDictionnaire) {
      const duType = lisibles.filter(candidat => candidat.type === typeDictionnaire);
      const dictionnaire = candidatsDictionnaire(duType).find(candidat => candidat.empreinte === observee);
      return {
        variable,
        categorie: dictionnaire
          ? `dictionnaire des clés ${typeDictionnaire} (noms : ${dictionnaire.noms.join(', ')})`
          : `présente, dictionnaire ${typeDictionnaire} non identifié par empreinte`,
      };
    }
    if (variable === 'JOLENE_CLES_LEGACY') {
      return { variable, categorie: observee === empreinte('1') ? 'levier de retour posé (valeur 1)' : 'présente, autre valeur que 1' };
    }
    return { variable, categorie: 'présente, aucune clé lisible du projet ne correspond' };
  });
}

export function rapportMarkdown(cible, classement, inventaire) {
  const lignes = [
    `### Sonde des clés du runtime Edge — ${cible}`,
    '',
    'Vue de l’API de gestion (empreintes des secrets Edge comparées aux clés du projet). Aucune valeur ni empreinte publiée.',
    '',
    '| Variable | Catégorie |',
    '|---|---|',
    ...classement.map(ligne => `| \`${ligne.variable}\` | ${ligne.categorie} |`),
    '',
    '| Clé du projet | Nom | État |',
    '|---|---|---|',
    ...inventaire.map(cle => `| ${cle.type} | ${cle.nom} | ${cle.desactivee ? 'désactivée' : 'active'}${cle.lisible ? '' : ', valeur non lisible'} |`),
    '',
  ];
  return lignes.join('\n');
}

export async function sonder({ env = process.env, fetcher = (...args) => globalThis.fetch(...args) } = {}) {
  const nomCible = env.SONDE_CIBLE;
  const cible = Object.hasOwn(CIBLES, nomCible) ? CIBLES[nomCible] : echec('SONDE_CIBLE doit valoir staging ou production');
  if (env[cible.variableRef] !== cible.ref) echec(`secret ${cible.variableRef} absent ou différent du projet ${nomCible} attendu`);
  const jeton = env[cible.variableJeton];
  if (typeof jeton !== 'string' || !jeton.trim()) echec(`secret ${cible.variableJeton} absent`);

  const lire = async (chemin, nature) => {
    let reponse;
    try {
      reponse = await fetcher(`https://api.supabase.com/v1/projects/${cible.ref}${chemin}`, {
        method: 'GET', headers: { Authorization: `Bearer ${jeton}` }, signal: AbortSignal.timeout(30_000),
      });
    } catch {
      echec(`${nature} : API de gestion injoignable (réseau ou délai de 30 s)`);
    }
    if (!reponse.ok) echec(`${nature} : HTTP ${Number.isInteger(reponse.status) ? reponse.status : 0}`);
    let corps;
    try {
      corps = await reponse.json();
    } catch {
      echec(`${nature} : réponse illisible`);
    }
    if (!Array.isArray(corps)) echec(`${nature} : réponse inattendue (pas une liste)`);
    return corps;
  };

  const cles = await lire('/api-keys?reveal=true', 'clés du projet');
  // Ceinture et bretelles : rien n'imprime une clé, mais GitHub la masquerait.
  if (env.GITHUB_ACTIONS === 'true') {
    for (const cle of clesLisibles(cles)) {
      if (!/[\r\n]/.test(cle.api_key)) console.log(`::add-mask::${cle.api_key}`);
    }
  }
  const secrets = await lire('/secrets', 'secrets Edge');
  const classement = classerVariablesEdge({ secrets, cles });
  const inventaire = inventaireCles(cles);
  return { cible: nomCible, classement, inventaire, secretsListes: secrets.length };
}

export async function main({ env = process.env, fetcher, ecrire = ligne => console.log(ligne) } = {}) {
  const { cible, classement, inventaire, secretsListes } = await sonder({ env, fetcher });
  ecrire(`Sonde ${cible} : ${secretsListes} secrets Edge listés, ${inventaire.length} clés de projet.`);
  for (const ligne of classement) ecrire(`SONDE_CLES ${cible} ${ligne.variable} : ${ligne.categorie}`);
  for (const cle of inventaire) {
    ecrire(`SONDE_CLES ${cible} clé ${cle.type} « ${cle.nom} » : ${cle.desactivee ? 'désactivée' : 'active'}${cle.lisible ? '' : ', valeur non lisible'}`);
  }
  if (env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${rapportMarkdown(cible, classement, inventaire)}\n`);
    } catch {
      echec('écriture du résumé impossible');
    }
  }
  return { cible, classement, inventaire };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    // Seuls les libellés fixes écrits ici sont publiés, jamais le message d'une autre erreur.
    console.error(error instanceof SondeError ? `SONDE_CLES_ECHEC : ${error.libelle}` : 'SONDE_CLES_ECHEC');
    process.exitCode = 1;
  });
}
