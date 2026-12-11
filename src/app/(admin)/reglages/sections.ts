import type { Permission } from '../../../lib/auth/permissions.ts'
import { resourceTypeLabels } from '../../../modules/ressources/labels.ts'
import { products, type ProductKey } from '../../../modules/ressources/produits.ts'

/**
 * Ce que la page « Réglages » réunit (ADR 048) : les écrans qu'on ouvre pour
 * paramétrer le centre, pas pour traiter une demande. Ils sortent du menu, qui
 * ne garde que ce qui se traite au quotidien (ADR 053).
 *
 * Rangés comme l'exploitant cherche (ADR 100, après l'ADR 082) : un groupe par
 * produit de `produits.ts` (Salles, Bureaux, Domiciliation, Véhicule,
 * Matériel), puis trois groupes communs nommés par leur sujet — « Prix et
 * offres », « Horaires et réservation », « Courriels et espace client » — et
 * « Le centre ».
 *
 * **Ajouter un réglage** : une ligne dans `reglagesLinks`, avec son `service`,
 * un libellé court, une phrase courte et, au besoin, des `motsCles` que la
 * recherche de la page lit aussi. Rien d'autre à toucher : la page le range
 * sous son groupe et l'entrée « Réglages » du menu s'allume sur son écran. Un
 * réglage qui ne vaut que pour un produit va sous ce produit.
 *
 * Chaque lien porte le droit de sa page (ADR 019) : la page n'affiche que ceux
 * du rôle, et le menu ne montre « Réglages » qu'à qui en a au moins un.
 */
export type ReglagesService = ProductKey | 'prix' | 'reservation' | 'clients' | 'centre'

/** Les groupes de la page : les rayons du menu, puis les sujets communs, puis le centre. */
export const reglagesServices: readonly { key: ReglagesService; title: string }[] = [
  ...products.map((product) => ({ key: product.key, title: product.label })),
  { key: 'prix', title: 'Prix et offres' },
  { key: 'reservation', title: 'Horaires et réservation' },
  { key: 'clients', title: 'Courriels et espace client' },
  { key: 'centre', title: 'Le centre' },
]

export type ReglagesLink = {
  /** Le groupe sous lequel le réglage se range : un produit ou un sujet commun. */
  service: ReglagesService
  href: string
  label: string
  /** Une phrase courte : ce qu'on y règle. */
  description: string
  /** Mots que l'exploitant pourrait taper sans qu'ils soient dans le libellé ni la phrase. */
  motsCles?: readonly string[]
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
    description: 'Les points à relever à l’entrée et à la sortie.',
    motsCles: ['edl', 'inventaire', 'check-list', 'photos'],
    permission: 'etats-des-lieux.modeles' as const,
  })),
)

export const reglagesLinks: readonly ReglagesLink[] = [
  // — Un seul produit : sous son rayon. —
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
    description: 'Les questions posées au client sur le site.',
    motsCles: ['questionnaire', 'questions', 'site public', 'champs'],
    permission: 'formulaires.gerer' as const,
  })),
  // Configurations des salles et capacités par configuration (ADR 087).
  {
    service: 'salles',
    href: '/reglages/configurations-salles',
    label: 'Dispositions des salles',
    description: 'Réunion, théâtre, en U… et la capacité de chaque salle.',
    motsCles: ['configurations', 'capacité', 'places', 'personnes'],
    permission: 'ressources.gerer',
  },
  // Expéditeurs proposés à la saisie du courrier (ADR 079).
  {
    service: 'domiciliation',
    href: '/courrier/expediteurs',
    label: 'Expéditeurs du courrier',
    description: 'Les expéditeurs suggérés à la saisie d’un pli.',
    motsCles: ['urssaf', 'impôts', 'banque', 'saisie'],
    permission: 'centre.configurer',
  },
  // Catégories du courrier proposées aux clients (ADR 078).
  {
    service: 'domiciliation',
    href: '/courrier/categories',
    label: 'Catégories du courrier',
    description: 'Les catégories où le client range son courrier.',
    motsCles: ['classement', 'dossiers', 'ranger'],
    permission: 'centre.configurer',
  },
  // Modes d'envoi d'une réexpédition et leur prix indicatif (ADR 092).
  {
    service: 'domiciliation',
    href: '/reglages/reexpedition',
    label: 'Réexpédition du courrier',
    description: 'Les modes d’envoi proposés et leur prix indicatif.',
    motsCles: ['recommandé', 'accusé de réception', 'lettre suivie', 'poste', 'envoi'],
    permission: 'centre.configurer',
  },
  // Quand les actes du courrier partent au CRM : au pli ou au mois (ADR 093).
  {
    service: 'domiciliation',
    href: '/reglages/facturation-courrier',
    label: 'Facturation du courrier',
    description: 'Au pli ou au mois, et le jour d’envoi au CRM.',
    motsCles: ['dolibarr', 'mensuelle', 'cumul', 'affranchissement', 'facture'],
    permission: 'centre.configurer',
  },
  // Pièces justificatives demandées au domicilié (ADR 075).
  {
    service: 'domiciliation',
    href: '/reglages/pieces',
    label: 'Pièces justificatives',
    description: 'Les pièces demandées au client selon sa situation.',
    motsCles: ['kbis', 'identité', 'justificatif', 'documents', 'dossier'],
    permission: 'centre.configurer',
  },
  // Modèle du contrat remis et signé en ligne (ADR 091).
  {
    service: 'domiciliation',
    href: '/reglages/contrat-domiciliation',
    label: 'Contrat de domiciliation',
    description: 'Le modèle de contrat en PDF, signé en ligne par le client.',
    motsCles: ['signature', 'pdf', 'modèle'],
    permission: 'centre.configurer',
  },

  // — Prix et offres. —
  {
    service: 'prix',
    href: '/tarifs',
    label: 'Tarifs',
    description: 'Les prix des salles, bureaux, véhicules et matériel.',
    motsCles: ['grilles tarifaires', 'prix', 'ht', 'ttc', 'tva', 'montant'],
    permission: 'tarifs.gerer',
  },
  // Unités de temps, seuils de passage et phrases au client (ADR 088).
  {
    service: 'prix',
    href: '/tarifs/unites',
    label: 'Unités de temps',
    description: 'Heure, demi-journée, journée, semaine, mois : durée et seuils.',
    motsCles: ['durée', 'forfait'],
    permission: 'centre.configurer',
  },
  {
    service: 'prix',
    href: '/offres',
    label: 'Offres',
    description: 'Les formules vendues et ce qu’elles comprennent.',
    motsCles: ['formules', 'forfaits', 'abonnement', 'domiciliation', 'bureau au mois'],
    permission: 'services.gerer',
  },
  {
    service: 'prix',
    href: '/services',
    label: 'Services à la carte',
    description: 'Ce qui se vend à part : numérisation, standard, options.',
    motsCles: ['options', 'prestations', 'produits'],
    permission: 'services.gerer',
  },

  // — Horaires et réservation. —
  {
    service: 'reservation',
    href: '/disponibilites',
    label: 'Horaires et fermetures',
    description: 'Heures d’ouverture et jours fermés, par ressource.',
    motsCles: ['ouverture', 'fermeture', 'jours fériés', 'congés', 'vacances', 'disponibilités'],
    permission: 'horaires.gerer',
  },
  // Règles de réservation en ligne : plafonds, délai de modification (ADR 076).
  {
    service: 'reservation',
    href: '/disponibilites#regles-reservation',
    label: 'Règles de réservation en ligne',
    description: 'Préavis, horizon, durée maximale, délai pour annuler.',
    motsCles: ['délai', 'annulation', 'modification', 'site public', 'portail'],
    permission: 'horaires.gerer',
  },
  // Chaque ressource se relie à un agenda, les véhicules compris (ADR 072, ADR 064).
  {
    service: 'reservation',
    href: '/ressources/agendas',
    label: 'Agendas Google',
    description: 'Le planning de chaque ressource relié à un agenda Google.',
    motsCles: ['calendrier', 'google calendar', 'synchronisation'],
    permission: 'agenda-google.gerer',
  },

  // — Courriels et espace client. —
  // Qui reçoit le courriel d'une nouvelle demande, par type (ADR 090).
  {
    service: 'clients',
    href: '/reglages/alertes',
    label: 'Alertes des demandes',
    description: 'Qui, dans l’équipe, reçoit le courriel d’une nouvelle demande.',
    motsCles: ['mail', 'email', 'e-mail', 'notification', 'destinataires', 'alerte', 'essai', 'prévenir'],
    permission: 'equipe.gerer',
  },
  // Logo et signature des courriels (ADR 080).
  {
    service: 'clients',
    href: '/configuration#identite-courriels',
    label: 'Logo et signature des courriels',
    description: 'L’en-tête et la signature des courriels envoyés.',
    motsCles: ['mail', 'email', 'e-mail', 'image', 'coordonnées'],
    permission: 'centre.configurer',
  },
  // Cloche de l'espace client (ADR 077).
  {
    service: 'clients',
    href: '/notifications/cloche-client',
    label: 'Cloche de l’espace client',
    description: 'Ce que la cloche annonce au client, et combien de temps.',
    motsCles: ['notifications', 'portail', 'nouveautés'],
    permission: 'notifications.gerer',
  },
  // Dépenses montrées aux clients dans leur espace (ADR 081).
  {
    service: 'clients',
    href: '/reglages/depenses',
    label: 'Dépenses dans l’espace client',
    description: 'Ce que le client voit de ses dépenses du mois.',
    motsCles: ['portail', 'consommations', 'estimation', 'montant'],
    permission: 'centre.configurer',
  },

  // — Le centre. —
  {
    service: 'centre',
    href: '/configuration',
    label: 'Identité du centre',
    description: 'Coordonnées, mentions de facture, calcul des prix, conservation.',
    motsCles: ['configuration', 'adresse', 'siret', 'tva', 'mail', 'email', 'rgpd', 'conservation des données', 'vendeur'],
    permission: 'centre.configurer',
  },
  {
    service: 'centre',
    href: '/equipe',
    label: 'Équipe',
    description: 'Les membres de l’équipe et leur rôle.',
    motsCles: ['utilisateurs', 'comptes', 'droits', 'accueil', 'exploitant', 'inviter'],
    permission: 'equipe.gerer',
  },
  // Réservé à la direction (ADR 065).
  {
    service: 'centre',
    href: '/reglages/crm',
    label: 'Connexion au CRM',
    description: 'Le CRM du centre, son jeton, ses flux et son journal.',
    motsCles: ['dolibarr', 'api', 'synchronisation', 'factures'],
    permission: 'crm.gerer',
  },
  {
    service: 'centre',
    href: '/indicateurs',
    label: 'Indicateurs',
    description: 'Occupation des ressources et activité du centre.',
    motsCles: ['statistiques', 'chiffres', 'taux d’occupation'],
    permission: 'indicateurs.consulter',
  },
]

/** Les réglages d'un groupe, dans l'ordre de `reglagesLinks`. */
export function reglagesOf(service: ReglagesService): ReglagesLink[] {
  return reglagesLinks.filter((link) => link.service === service)
}

/** La page, groupe par groupe ; un groupe sans réglage n'y paraît pas. */
export const reglagesSections: readonly { key: ReglagesService; title: string; links: readonly ReglagesLink[] }[] =
  reglagesServices
    .map((service) => ({ ...service, links: reglagesOf(service.key) }))
    .filter((section) => section.links.length > 0)

/** Adresse des réglages d'un produit. */
export const reglagesHref = (product: ProductKey) => `/reglages?produit=${product}`

/** Les droits qui ouvrent au moins un des réglages donnés ; tous par défaut. */
export function permissionsOf(links: readonly ReglagesLink[] = reglagesLinks): Permission[] {
  return [...new Set(links.map((link) => link.permission))]
}

/** Les droits qui ouvrent au moins un réglage : ceux qui font paraître l'entrée du menu. */
export const reglagesPermissions: readonly Permission[] = permissionsOf()
