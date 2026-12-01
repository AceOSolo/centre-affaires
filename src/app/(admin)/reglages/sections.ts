import type { Permission } from '../../../lib/auth/permissions.ts'
import { resourceTypeLabels } from '../../../modules/ressources/labels.ts'
import { products, type ProductKey } from '../../../modules/ressources/produits.ts'

/**
 * Ce que la page « Réglages » réunit (ADR 048) : les écrans qu'on ouvre pour
 * paramétrer le centre, pas pour traiter une demande. Ils sortent du menu, qui
 * ne garde que ce qui se traite au quotidien (ADR 053).
 *
 * Rangés par service vendu (ADR 082), comme le menu : un groupe par produit de
 * `produits.ts` (Salles, Bureaux, Domiciliation, Véhicule, Matériel), puis
 * « Tous les services » et « Le centre ».
 *
 * **Ajouter un réglage** : une ligne dans `reglagesLinks`, avec son `service`.
 * Rien d'autre à toucher : la page le range sous son service, le rayon du
 * menu gagne sa ligne « Réglages » (`/reglages?produit=…`) et s'allume sur
 * l'écran du réglage. Un réglage qui ne vaut que pour un produit (un
 * questionnaire, des formules, des expéditeurs, des pièces…) va sous ce
 * produit ; ce qui vaut pour tous sous `tous` ; ce qui règle le centre
 * lui-même (équipe, identité, CRM) sous `centre`.
 *
 * Chaque lien porte le droit de sa page (ADR 019) : la page n'affiche que ceux
 * du rôle, et le menu ne montre « Réglages » qu'à qui en a au moins un.
 */
export type ReglagesService = ProductKey | 'tous' | 'centre'

/** Les groupes de la page, dans l'ordre du menu : les rayons, puis ce qui sert à tous, puis le centre. */
export const reglagesServices: readonly { key: ReglagesService; title: string }[] = [
  ...products.map((product) => ({ key: product.key, title: product.label })),
  { key: 'tous', title: 'Tous les services' },
  { key: 'centre', title: 'Le centre' },
]

export type ReglagesLink = {
  /** Le service sous lequel le réglage se range : un produit, `tous` ou `centre`. */
  service: ReglagesService
  href: string
  label: string
  description: string
  permission: Permission
}

/**
 * Modèles d'état des lieux, un par type de ressource (ADR 039) : chacun sous
 * le produit de son type, tiré de `produits.ts` — un type ajouté à un produit
 * y amène son modèle.
 */
const inspectionTemplates: ReglagesLink[] = products.flatMap((product) =>
  product.types.map((type) => ({
    service: product.key,
    href: `/etats-des-lieux/modeles/${type}`,
    label: `Modèle d’état des lieux : ${resourceTypeLabels[type].toLocaleLowerCase('fr-FR')}`,
    description: 'Les champs à relever à l’entrée et à la sortie, et leurs versions publiées.',
    permission: 'etats-des-lieux.modeles' as const,
  })),
)

export const reglagesLinks: readonly ReglagesLink[] = [
  // — Un seul service : sous son produit. —
  ...inspectionTemplates,
  // Formulaire de demande du site, un par service (ADR 074).
  ...([
    ['salles', 'salle'],
    ['bureaux', 'bureau'],
    ['domiciliation', 'domiciliation'],
    ['vehicules', 'vehicule'],
    ['materiel', 'materiel'],
  ] as const).map(([service, formulaire]) => ({
    service,
    href: `/reglages/formulaires/${formulaire}`,
    label: 'Formulaire de demande',
    description: 'Les questions posées sur le site, leur ordre, ce qui est obligatoire et ce qui s’affiche selon les réponses.',
    permission: 'formulaires.gerer' as const,
  })),
  // Configurations des salles et capacités par configuration (ADR 087).
  {
    service: 'salles',
    href: '/reglages/configurations-salles',
    label: 'Configurations des salles',
    description: 'Réunion, théâtre, en U, debout… : les dispositions proposées au client, dont chaque salle donne sa capacité.',
    permission: 'ressources.gerer',
  },
  // Expéditeurs proposés à la saisie du courrier (ADR 079).
  {
    service: 'domiciliation',
    href: '/courrier/expediteurs',
    label: 'Expéditeurs proposés',
    description: 'La liste des expéditeurs suggérés à la saisie du courrier, dans l’ordre choisi.',
    permission: 'centre.configurer',
  },
  // Catégories du courrier proposées aux clients (ADR 078).
  {
    service: 'domiciliation',
    href: '/courrier/categories',
    label: 'Catégories du courrier',
    description: 'Les catégories proposées aux clients pour ranger leur courrier : nom, ordre, catégories masquées.',
    permission: 'centre.configurer',
  },
  // Modes d'envoi d'une réexpédition et leur prix indicatif (ADR 092).
  {
    service: 'domiciliation',
    href: '/reglages/reexpedition',
    label: 'Réexpédition du courrier',
    description: 'Les modes d’envoi proposés au client — lettre simple, recommandé avec ou sans accusé de réception — et leur prix indicatif.',
    permission: 'centre.configurer',
  },
  // Quand les actes du courrier partent au CRM : au pli ou au mois (ADR 093).
  {
    service: 'domiciliation',
    href: '/reglages/facturation-courrier',
    label: 'Facturation du courrier',
    description: 'Au pli ou mensuelle, et le jour de l’envoi : quand les actes du courrier et l’affranchissement partent au CRM pour la facture.',
    permission: 'centre.configurer',
  },
  // Pièces justificatives demandées au domicilié (ADR 075).
  {
    service: 'domiciliation',
    href: '/reglages/pieces',
    label: 'Pièces justificatives',
    description: 'Les pièces que le client dépose dans son espace, selon la situation de sa société.',
    permission: 'centre.configurer',
  },
  // Modèle du contrat remis et signé en ligne (ADR 091).
  {
    service: 'domiciliation',
    href: '/reglages/contrat-domiciliation',
    label: 'Contrat de domiciliation',
    description: 'Le modèle de contrat, en PDF, que l’accueil remet au client et qu’il signe en ligne.',
    permission: 'centre.configurer',
  },

  // — Tous les services. —
  {
    service: 'tous',
    href: '/offres',
    label: 'Offres',
    description: 'Les formules vendues : domiciliation, bureau au mois, et ce qu’elles comprennent.',
    permission: 'services.gerer',
  },
  {
    service: 'tous',
    href: '/services',
    label: 'Services',
    description: 'Ce qui se vend à part : numérisation, réexpédition, standard, options.',
    permission: 'services.gerer',
  },
  {
    service: 'tous',
    href: '/tarifs',
    label: 'Tarifs',
    description: 'Les prix des salles, bureaux et véhicules, à l’heure, à la demi-journée, à la journée.',
    permission: 'tarifs.gerer',
  },
  // Unités de temps, seuils de passage et phrases au client (ADR 088).
  {
    service: 'tous',
    href: '/tarifs/unites',
    label: 'Unités de temps',
    description: 'Heure, demi-journée, journée, semaine, mois : leur durée, quand chacune s’applique, la phrase lue par le client.',
    permission: 'centre.configurer',
  },
  // Chaque ressource se relie à un agenda, les véhicules compris (ADR 072, ADR 064).
  {
    service: 'tous',
    href: '/ressources/agendas',
    label: 'Agendas Google',
    description: 'Le planning de chaque ressource recopié dans un agenda Google.',
    permission: 'agenda-google.gerer',
  },
  // Règles de réservation en ligne : plafonds, délai de modification (ADR 076).
  {
    service: 'tous',
    href: '/disponibilites#regles-reservation',
    label: 'Règles de réservation en ligne',
    description: 'Préavis, horizon, durées maximales (jours, semaines, mois) et délai pour modifier ou annuler depuis l’espace client.',
    permission: 'horaires.gerer',
  },
  // Dépenses montrées aux clients dans leur espace (ADR 081).
  {
    service: 'tous',
    href: '/reglages/depenses',
    label: 'Dépenses dans l’espace client',
    description: 'Ce que le client voit de ses dépenses du mois : affichage, estimation des actes du courrier, mois passés, phrase d’explication.',
    permission: 'centre.configurer',
  },
  // Qui reçoit le courriel d'une nouvelle demande, par type (ADR 090).
  {
    service: 'tous',
    href: '/reglages/alertes',
    label: 'Alertes des demandes',
    description: 'Pour chaque type de demande, les membres de l’équipe qui reçoivent le courriel « demande à valider ».',
    permission: 'equipe.gerer',
  },
  // Cloche de l'espace client (ADR 077).
  {
    service: 'tous',
    href: '/notifications/cloche-client',
    label: 'Cloche de l’espace client',
    description: 'Les nouveautés que la cloche annonce aux clients dans leur espace, et combien de jours elle les garde.',
    permission: 'notifications.gerer',
  },

  // — Le centre. —
  {
    service: 'centre',
    href: '/disponibilites',
    label: 'Horaires et fermetures',
    description: 'Les heures d’ouverture et les jours fermés, par ressource.',
    permission: 'horaires.gerer',
  },
  {
    service: 'centre',
    href: '/indicateurs',
    label: 'Indicateurs',
    description: 'Occupation des ressources et activité du centre.',
    permission: 'indicateurs.consulter',
  },
  {
    service: 'centre',
    href: '/equipe',
    label: 'Équipe',
    description: 'Les membres de l’équipe et leur rôle : exploitant ou accueil.',
    permission: 'equipe.gerer',
  },
  {
    service: 'centre',
    href: '/configuration',
    label: 'Configuration',
    description: 'Identité du centre, règles de réservation, durées de conservation.',
    permission: 'centre.configurer',
  },
  // Logo et signature des courriels (ADR 080).
  {
    service: 'centre',
    href: '/configuration#identite-courriels',
    label: 'Logo et signature des courriels',
    description: 'Le logo en tête des courriels envoyés, la signature et les coordonnées du centre, avec un aperçu.',
    permission: 'centre.configurer',
  },
  // Réservé à la direction (ADR 065).
  {
    service: 'centre',
    href: '/reglages/crm',
    label: 'Connexion au CRM',
    description: 'Le CRM du centre, son jeton d’accès, les flux échangés et le journal des échanges.',
    permission: 'crm.gerer',
  },
]

/** Les réglages d'un service, dans l'ordre de `reglagesLinks`. */
export function reglagesOf(service: ReglagesService): ReglagesLink[] {
  return reglagesLinks.filter((link) => link.service === service)
}

/** La page, groupe par groupe ; un groupe sans réglage n'y paraît pas. */
export const reglagesSections: readonly { key: ReglagesService; title: string; links: readonly ReglagesLink[] }[] =
  reglagesServices
    .map((service) => ({ ...service, links: reglagesOf(service.key) }))
    .filter((section) => section.links.length > 0)

/** Adresse des réglages d'un produit, celle de la ligne « Réglages » de son rayon. */
export const reglagesHref = (product: ProductKey) => `/reglages?produit=${product}`

/** Les droits qui ouvrent au moins un des réglages donnés ; tous par défaut. */
export function permissionsOf(links: readonly ReglagesLink[] = reglagesLinks): Permission[] {
  return [...new Set(links.map((link) => link.permission))]
}

/** Les droits qui ouvrent au moins un réglage : ceux qui font paraître l'entrée du menu. */
export const reglagesPermissions: readonly Permission[] = permissionsOf()
