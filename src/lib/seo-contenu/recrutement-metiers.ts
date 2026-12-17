/**
 * Pages « Recruter un … » par métier recherché (`/recruter-soignants/<slug>`), côté établissement.
 *
 * Périmètre volontairement restreint (règle 5 de CLAUDE.md « Pages publiques et SEO » et §9 de
 * docs/SEO_STRATEGIE_ACQUISITION.md) : une page n'existe que si elle porte une donnée publique
 * propre à son métier. L'enquête BMO de France Travail publie une catégorie exacte pour les
 * aides-soignants et un agrégat « infirmiers et sages-femmes » : deux pages. Les médecins ont
 * aussi une catégorie exacte, mais leur remplacement relève de règles d'exercice propres
 * qu'une page ne pourrait pas décrire sans affirmer du droit (HARD STOP n°4) : pas de page.
 * Les autres métiers n'ont que des agrégats trop larges : pas de page.
 *
 * Règles de rédaction, gardées par `seo-contenus.test.ts` : vouvoiement ; des situations et des
 * conseils, pas de constats sur le secteur ; aucune promesse de délai ni de volume ; les seules
 * affirmations sur le produit sont celles déjà publiées sur le site ; aucun chiffre hors BMO
 * (ajouté par `seo-routes` avec sa source) et tarif publié ; rien sur l'intérim, aucune
 * comparaison, aucun exemple de prix ; aucun texte commun avec une autre page hors les blocs
 * partagés (étapes de publication, renvoi vers le pilier et les tarifs).
 * Module pur (aucun import React/DOM).
 */
import type { QuestionSEO } from './types';
import type { SituationSEO } from './etablissements';

export type MetierRecrutement = 'IDE' | 'AS';

export interface MetierRecrutementSEO {
  slug: string;
  /** Valeur de profession (`PROFESSIONS_SEO`) et catégorie BMO. */
  profession: MetierRecrutement;
  /** Nom au pluriel, pour les titres de section (« infirmiers »). */
  pluriel: string;
  title: string;
  description: string;
  h1: string;
  accroche: string;
  contexte: string;
  situations: SituationSEO[];
  /** Ce que l'établissement précise dans la mission, propre au métier. */
  aPreciser: string[];
  /** Ce qui est vérifié sur Jolene pour ce métier (textes déjà publiés). */
  verification: string;
  /** Types d'établissement (slugs) liés depuis la page. */
  types: string[];
  /** Guides établissement (slugs) liés depuis la page. */
  guides: string[];
  questions: QuestionSEO[];
}

export const METIERS_RECRUTEMENT_SEO: MetierRecrutementSEO[] = [
  {
    slug: 'infirmier',
    profession: 'IDE',
    pluriel: 'infirmiers',
    title: 'Recruter un infirmier remplaçant | Jolene Santé',
    description: 'Infirmier absent, renfort de week-end, congés, CDD court : publiez votre besoin et recevez les candidatures d’infirmiers vérifiés. Commission de 15 % HT.',
    h1: 'Recruter un infirmier pour un remplacement',
    accroche: 'Un infirmier absent, un week-end à couvrir, des congés à anticiper : publiez le poste et choisissez parmi les candidatures d’infirmiers dont l’identité et les qualifications ont été vérifiées.',
    contexte: 'Une nuit, un samedi, quelques semaines de congé : vous décrivez le service, la charge de soins et les horaires, vous fixez le taux horaire, et le contrat est généré à partir de la mission. L’infirmier voit tout cela avant de postuler.',
    situations: [
      { titre: 'Remplacer un infirmier absent', texte: 'Un arrêt annoncé la veille ou le matin même : publiez la mission dès que l’absence est connue. Indiquez si l’infirmier sera seul en poste, la nuit par exemple.' },
      { titre: 'Le renfort de week-end', texte: 'Samedi, dimanche, nuit du vendredi : renseignez les horaires réels de chaque poste, jour par jour ou sur tout le week-end.' },
      { titre: 'Les congés et les ponts', texte: 'Publiez à l’avance les journées à couvrir pendant les congés de l’équipe infirmière, une par une ou sur toute une période.' },
      { titre: 'Le CDD court', texte: 'Pour une mission salariée, le contrat à durée déterminée est prérempli à partir de la mission, puis signé électroniquement par l’établissement et l’infirmier.' },
    ],
    aPreciser: [
      'le service et sa spécialité ;',
      'le nombre de patients ou de résidents à la charge de l’infirmier, et la présence d’un autre infirmier ;',
      'le logiciel de soins et l’organisation du circuit du médicament ;',
      'les soins techniques attendus ;',
      'qui joindre en cas d’urgence, en particulier la nuit.',
    ],
    verification: 'Le numéro RPPS de l’infirmier est rapproché de l’Annuaire Santé officiel, puis les pièces requises selon le contrat sont contrôlées. L’assurance de responsabilité civile professionnelle est demandée pour les missions libérales. Pour un poste au bloc opératoire ou en anesthésie, choisissez les professions d’infirmier de bloc opératoire (IBODE) ou d’infirmier anesthésiste (IADE), qui se publient à part.',
    types: ['clinique', 'hopital', 'ehpad', 'soins-a-domicile'],
    guides: ['absence-derniere-minute-remplacer-soignant', 'renfort-week-end-soignants', 'verifier-documents-soignant-remplacant'],
    questions: [
      { q: 'Peut-on publier une mission d’infirmier de nuit ou de week-end ?', r: 'Oui. Vous renseignez la date et les horaires réels du poste, de nuit comme le week-end. L’infirmier voit ces horaires, le type de contrat et le taux horaire avant de postuler.' },
      { q: 'Quel contrat pour un infirmier remplaçant ?', r: 'Selon la mission : contrat salarié à durée déterminée, y compris de courte durée, ou exercice libéral lorsqu’il est explicitement proposé. Le type de contrat est affiché sur l’annonce.' },
    ],
  },
  {
    slug: 'aide-soignant',
    profession: 'AS',
    pluriel: 'aides-soignants',
    title: 'Recruter un aide-soignant remplaçant | Jolene Santé',
    description: 'Aide-soignant absent le matin, le soir ou la nuit, week-ends, congés : publiez votre besoin et recevez les candidatures d’aides-soignants vérifiés. Sans abonnement.',
    h1: 'Recruter un aide-soignant pour un remplacement',
    accroche: 'Un poste du matin découvert, une nuit à assurer, des congés à couvrir : publiez la mission et choisissez parmi les candidatures d’aides-soignants dont l’identité et le diplôme ont été vérifiés.',
    contexte: 'En hébergement, en unité de vie protégée, en service de soins ou à domicile : vous décrivez l’unité, le nombre de personnes accompagnées et l’équipe présente, pour que l’aide-soignant sache à quoi s’attendre avant de postuler.',
    situations: [
      { titre: 'Le poste du matin ou du soir', texte: 'Toilettes, aide au repas, couchers : indiquez les horaires exacts du poste et la relève prévue, pour que le remplaçant arrive à l’heure des transmissions.' },
      { titre: 'La nuit', texte: 'Précisez l’effectif de nuit, les rondes prévues et la personne à appeler en cas de besoin.' },
      { titre: 'Les week-ends et les congés', texte: 'Publiez les samedis, dimanches et journées de congé à couvrir dès qu’ils sont connus, une par une ou sur une période.' },
      { titre: 'Le contrat', texte: 'Le contrat est prérempli à partir de la mission et signé électroniquement. Pour une mission salariée, l’établissement transmet lui-même la déclaration préalable à l’embauche à l’URSSAF.' },
    ],
    aPreciser: [
      'l’unité : hébergement, unité de vie protégée, service de soins, tournée à domicile ;',
      'le nombre de résidents ou de patients accompagnés, et le binôme prévu ;',
      'les soins d’hygiène et de confort attendus, l’aide aux repas et aux déplacements ;',
      'l’outil de transmissions utilisé ;',
      'la tenue : fournie ou non.',
    ],
    verification: 'Pour un aide-soignant, la vérification porte sur la pièce d’identité et le diplôme d’État. Le numéro RPPS n’est demandé que pour les professions qui en disposent. Vous accueillez un public en situation de handicap ? Les accompagnants éducatifs et sociaux (AES) ont leur propre profession, à choisir lors de la publication.',
    types: ['ehpad', 'soins-a-domicile', 'handicap', 'hopital'],
    guides: ['accueillir-soignant-remplacant', 'constituer-vivier-remplacants', 'anticiper-remplacements-conges'],
    questions: [
      { q: 'Faut-il un numéro RPPS pour recruter un aide-soignant ?', r: 'Non. Le numéro RPPS n’est demandé que pour les professions qui en disposent. Pour un aide-soignant, la vérification porte sur la pièce d’identité et le diplôme.' },
      { q: 'Peut-on publier plusieurs journées d’un coup ?', r: 'Oui. Vous publiez les journées à couvrir une par une ou sur toute une période, avec les horaires de chaque poste.' },
    ],
  },
];

export function getMetierRecrutementBySlug(slug: string): MetierRecrutementSEO | undefined {
  return METIERS_RECRUTEMENT_SEO.find((m) => m.slug === slug);
}
