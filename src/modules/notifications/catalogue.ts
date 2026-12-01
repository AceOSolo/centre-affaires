import type {
  NotificationAudience,
  NotificationCategory,
  NotificationDeliveryStatus,
  NotificationEvent,
  NotificationRelatedType,
} from './schema.ts'

/**
 * Catalogue des messages (R26, ADR 038) : pour chaque événement, son nom à
 * l'écran, les variables que son modèle peut citer et son texte par défaut.
 *
 * Module pur, sans base ni Next : l'éditeur des modèles l'importe côté
 * navigateur pour l'aperçu, le moteur côté serveur pour l'envoi, et les tests
 * le vérifient seul (`catalogue.test.ts`).
 *
 * Les textes par défaut s'appliquent tant que le centre n'a pas écrit son
 * modèle : un centre neuf prévient ses clients sans rien configurer. Ils
 * préviennent, ils ne transportent pas : ni document, ni contenu de pli, ni
 * expéditeur (ADR 015).
 */

/** Une variable citable dans un modèle, sous la forme `{{nom}}`. */
export type TemplateVariable = {
  name: string
  /** Ce qu'elle contient, tel que l'éditeur le montre. */
  label: string
  /** Valeur de l'aperçu. Fictive : jamais une donnée réelle (`CLAUDE.md`, RGPD). */
  example: string
  /**
   * Peut manquer : un lien quand l'adresse de l'application n'est pas
   * configurée, un motif que l'équipe n'a pas saisi. La ligne du corps qui la
   * cite n'est alors pas envoyée.
   */
  optional?: boolean
}

/** Variables communes, réutilisées d'un événement à l'autre. */
const centre: TemplateVariable = { name: 'centre', label: 'Nom du centre', example: 'Centre Horizon' }
const client: TemplateVariable = {
  name: 'client',
  label: 'Entreprise cliente',
  example: 'Atelier Exemple',
}
const lienEspace = (label: string): TemplateVariable => ({
  name: 'lien',
  label: `Lien vers ${label}`,
  example: 'https://centre.exemple/compte',
  optional: true,
})
const lienCentre = (label: string): TemplateVariable => ({
  name: 'lien',
  label: `Lien vers ${label} (back-office)`,
  example: 'https://centre.exemple/demandes',
  optional: true,
})
const natureCourrier: TemplateVariable = {
  name: 'nature',
  label: 'Nature du pli : lettre, recommandé, colis',
  example: 'recommandé',
}
const dateCourrier: TemplateVariable = {
  name: 'date',
  label: 'Date et heure de réception du pli, à l’heure du centre',
  example: '1 oct. 2026 à 09:30',
}
const jourTournee: TemplateVariable = {
  name: 'jour',
  label: 'Jour de la tournée du courrier, à l’heure du centre',
  example: 'mardi 20 octobre 2026',
}
const demandeCourrier: TemplateVariable = {
  name: 'demande',
  label: 'Nature de la demande : ouverture et numérisation, numérisation, réexpédition',
  example: 'réexpédition',
}
const ressource: TemplateVariable = {
  name: 'ressource',
  label: 'Ressource réservée',
  example: 'Salle Atlas',
}
const creneau: TemplateVariable = {
  name: 'creneau',
  label: 'Jour et horaires, à l’heure du centre',
  example: 'lundi 5 octobre 2026, de 09:00 à 11:00',
}
const montantReservation: TemplateVariable = {
  name: 'montant',
  label: 'Montant du devis figé sur la réservation',
  example: '96,00 € TTC',
  optional: true,
}
const motif: TemplateVariable = {
  name: 'motif',
  label: 'Motif saisi par l’équipe',
  example: 'Salle fermée pour travaux ce jour-là.',
  optional: true,
}
const demandeur: TemplateVariable = {
  name: 'demandeur',
  label: 'Personne qui a fait la demande',
  example: 'Camille Martin',
}
const natureEtatDesLieux: TemplateVariable = {
  name: 'nature',
  label: 'Nature de l’état des lieux : d’entrée, de sortie',
  example: 'd’entrée',
}
const dateEtatDesLieux: TemplateVariable = {
  name: 'date',
  label: 'Date de l’état des lieux, à l’heure du centre',
  example: '2 oct. 2026 à 10:00',
}

const signature = '\n\n—\n{{centre}}'

/** Variables du parcours devis (ADR 089). */
const devisNumero: TemplateVariable = { name: 'numero', label: 'Numéro du devis', example: 'DV-2026-0012' }
const devisObjet: TemplateVariable = {
  name: 'objet',
  label: 'Ce que le devis chiffre : la ressource et le créneau, ou la domiciliation',
  example: 'Salle Horizon, mardi 3 novembre 2026, 9 h 00 – 12 h 00',
}
const devisMontant: TemplateVariable = { name: 'montant', label: 'Montant du devis, TTC', example: '180,00 € TTC' }
const sansDocument = '\n\nPar confidentialité, ce message ne contient pas le document.'

/** Ce que l'éditeur montre et ce que le moteur accepte, événement par événement. */
export const eventVariables: Record<NotificationEvent, readonly TemplateVariable[]> = {
  mail_received: [centre, client, natureCourrier, dateCourrier, lienEspace('la boîte aux lettres de l’espace client')],
  mail_scanned: [centre, client, natureCourrier, dateCourrier, lienEspace('la boîte aux lettres de l’espace client')],
  mail_batch_received: [
    centre,
    client,
    jourTournee,
    { name: 'nombre', label: 'Nombre de plis reçus, avec leur unité', example: '3 courriers' },
    { name: 'detail', label: 'Plis par nature', example: '2 lettres et 1 recommandé' },
    {
      name: 'numerises',
      label: 'Plis déjà ouverts et numérisés par l’accueil',
      example: 'dont 1 déjà ouvert et numérisé',
      optional: true,
    },
    lienEspace('la boîte aux lettres de l’espace client'),
  ],
  mail_none: [centre, client, jourTournee, lienEspace('la boîte aux lettres de l’espace client')],
  mail_request_submitted: [
    centre,
    client,
    demandeCourrier,
    demandeur,
    natureCourrier,
    dateCourrier,
    lienCentre('la fiche du courrier'),
  ],
  mail_request_done: [
    centre,
    client,
    demandeCourrier,
    natureCourrier,
    dateCourrier,
    {
      name: 'suivi',
      label: 'Numéro de suivi de la réexpédition',
      example: '6A12345678901',
      optional: true,
    },
    lienEspace('la boîte aux lettres de l’espace client'),
  ],
  mail_request_started: [
    centre,
    client,
    demandeCourrier,
    natureCourrier,
    dateCourrier,
    lienEspace('la boîte aux lettres de l’espace client'),
  ],
  mail_request_refused: [
    centre,
    client,
    demandeCourrier,
    natureCourrier,
    dateCourrier,
    motif,
    lienEspace('la boîte aux lettres de l’espace client'),
  ],
  booking_request_submitted: [
    centre,
    { ...client, optional: true, label: 'Entreprise cliente, quand la demande lui est rattachée' },
    demandeur,
    ressource,
    creneau,
    { ...montantReservation, label: 'Montant annoncé au demandeur' },
    lienCentre('la file des demandes'),
  ],
  booking_request_accepted: [centre, client, ressource, creneau, montantReservation, lienEspace('« Mes réservations »')],
  booking_request_refused: [centre, client, ressource, creneau, motif, lienEspace('« Mes réservations »')],
  booking_confirmed: [centre, client, ressource, creneau, montantReservation, lienEspace('« Mes réservations »')],
  booking_cancelled: [centre, client, ressource, creneau, motif, lienEspace('« Mes réservations »')],
  invoice_issued: [
    centre,
    client,
    { name: 'document', label: 'Nature du document : facture, avoir', example: 'facture' },
    { name: 'numero', label: 'Numéro de la facture ou de l’avoir', example: 'FA-2026-0042' },
    { name: 'montant', label: 'Montant TTC', example: '1 260,00 €' },
    { name: 'date', label: 'Date d’émission', example: '01/10/2026' },
    { name: 'echeance', label: 'Date d’échéance', example: '31/10/2026', optional: true },
    lienEspace('« Mes factures » de l’espace client'),
  ],
  invoice_reminder: [
    centre,
    client,
    { name: 'numero', label: 'Numéro de la facture relancée', example: 'FA-2026-0042' },
    { name: 'montant', label: 'Reste dû', example: '1 260,00 €' },
    { name: 'echeance', label: 'Date d’échéance dépassée', example: '31/10/2026' },
    {
      name: 'objet',
      label: 'Objet de la relance, selon son palier',
      example: 'Relance — facture FA-2026-0042 échue le 31/10/2026',
    },
    {
      name: 'lettre',
      label: 'Texte complet de la relance : palier, reste dû, coordonnées bancaires, mentions légales',
      example:
        'Madame, Monsieur,\n\nSauf erreur de notre part, la facture FA-2026-0042, échue le 31/10/2026, reste impayée…',
    },
  ],
  contract_activated: [
    centre,
    client,
    { name: 'reference', label: 'Référence du contrat', example: 'CT-2026-0007' },
    { name: 'debut', label: 'Date de prise d’effet', example: '01/11/2026' },
    { name: 'ressource', label: 'Ressource du contrat', example: 'Bureau 12', optional: true },
    lienEspace('l’espace client'),
  ],
  inspection_to_sign: [
    centre,
    client,
    natureEtatDesLieux,
    { ...ressource, label: 'Ressource inspectée' },
    dateEtatDesLieux,
    lienEspace('l’état des lieux dans l’espace client'),
  ],
  inspection_signed: [
    centre,
    client,
    natureEtatDesLieux,
    { ...ressource, label: 'Ressource inspectée' },
    dateEtatDesLieux,
    { name: 'signataire', label: 'Personne qui a validé', example: 'Camille Martin' },
    {
      name: 'remarques',
      label: 'Mention des remarques du client, sans leur texte',
      example: 'Le client a ajouté des remarques.',
      optional: true,
    },
    lienCentre('l’état des lieux'),
  ],
  member_invited: [
    centre,
    client,
    { name: 'adresse', label: 'Adresse de la personne invitée', example: 'camille@exemple.fr' },
    // Le lien de l'invitation (ADR 059) : il ouvre le choix du mot de passe.
    {
      name: 'lien',
      label: 'Lien pour choisir son mot de passe, valable une fois',
      example: 'https://centre.exemple/api/auth/reset-password/…',
      optional: true,
    },
    {
      name: 'echeance',
      label: 'Fin de validité du lien, à l’heure du centre',
      example: 'mercredi 11 novembre 2026 à 10:00',
      optional: true,
    },
    {
      name: 'connexion',
      label: 'Lien vers la page de connexion de l’espace client',
      example: 'https://centre.exemple/auth/connexion',
      optional: true,
    },
  ],
  offer_requested: [
    centre,
    client,
    { name: 'offre', label: 'Offre demandée', example: 'Domiciliation et bureau à la journée' },
    demandeur,
    { name: 'message', label: 'Message du client', example: 'Disponible à partir de novembre ?', optional: true },
    lienCentre('la fiche du client'),
  ],
  domiciliation_request_submitted: [
    centre,
    { ...client, optional: true, label: 'Entreprise cliente, quand la demande vient de son espace client' },
    demandeur,
    { name: 'societe', label: 'Raison sociale ou nom du projet à domicilier', example: 'Atelier Exemple' },
    { name: 'courriel', label: 'Adresse électronique du demandeur', example: 'camille@exemple.fr' },
    { name: 'telephone', label: 'Téléphone du demandeur', example: '06 12 34 56 78' },
    {
      name: 'reponses',
      label: 'Réponses au questionnaire, une par ligne : situation, forme juridique, début, courrier, services, durée',
      example:
        'Votre société : Est en cours de création\nForme juridique : SAS ou SASU\nÀ partir de quand : 2 novembre 2026\n' +
        'Que faire de votre courrier : Le numériser et me l’envoyer par courriel\nDurée envisagée : 12 mois',
    },
    { name: 'message', label: 'Message du demandeur', example: 'Je peux passer signer la semaine prochaine.', optional: true },
    { name: 'numero', label: 'Numéro du devis né de la demande', example: 'DV-2026-0012' },
    { ...lienCentre('le devis à relire'), example: 'https://centre.exemple/devis' },
  ],
  // Message libre de l'équipe (ADR 060) : le modèle l'entoure, il ne le réécrit pas.
  client_broadcast: [
    centre,
    client,
    { name: 'objet', label: 'Objet saisi par l’équipe', example: 'Fermeture du centre le 11 novembre' },
    {
      name: 'message',
      label: 'Texte saisi par l’équipe',
      example:
        'Le centre sera fermé le mercredi 11 novembre. Le courrier reçu ce jour-là sera distribué le lendemain.',
    },
    {
      name: 'lien',
      label: 'Lien vers les préférences des messages de l’espace client',
      example: 'https://centre.exemple/compte/preferences',
      optional: true,
    },
  ],
  // Invitation dans l'équipe (ADR 068) : le lien de l'invitation, comme pour
  // l'espace client, mais vers le back-office.
  staff_invited: [
    centre,
    { name: 'role', label: 'Rôle donné : Accueil, Exploitant ou Direction', example: 'Accueil' },
    { name: 'adresse', label: 'Adresse de la personne invitée', example: 'camille@exemple.fr' },
    {
      name: 'lien',
      label: 'Lien pour choisir son mot de passe, valable une fois ; absent si la personne a déjà un mot de passe',
      example: 'https://centre.exemple/api/auth/reset-password/…',
      optional: true,
    },
    {
      name: 'echeance',
      label: 'Fin de validité du lien, à l’heure du centre',
      example: 'mercredi 11 novembre 2026 à 10:00',
      optional: true,
    },
    {
      name: 'connexion',
      label: 'Lien vers la page de connexion de l’équipe',
      example: 'https://centre.exemple/auth/equipe',
      optional: true,
    },
  ],
  // Demande déposée sur la page publique par un visiteur (ADR 068).
  request_received: [
    centre,
    {
      name: 'demande',
      label: 'Ce qui est demandé : ressource et créneau, ou domiciliation et raison sociale',
      example: 'Salle Horizon, mardi 10 novembre 2026, 09:00 – 12:00',
    },
    { name: 'numero', label: 'Numéro du devis né de la demande', example: 'DV-2026-0012', optional: true },
    { name: 'adresse', label: 'Adresse du demandeur', example: 'camille@exemple.fr' },
    {
      name: 'lien',
      label:
        'Lien pour créer son espace en choisissant son mot de passe, valable une fois ; absent si l’adresse a déjà un compte',
      example: 'https://centre.exemple/api/auth/reset-password/…',
      optional: true,
    },
    {
      name: 'echeance',
      label: 'Fin de validité du lien, à l’heure du centre',
      example: 'mercredi 11 novembre 2026 à 10:00',
      optional: true,
    },
    {
      name: 'connexion',
      label: 'Lien vers la page de connexion, seulement quand l’adresse a déjà un compte',
      example: 'https://centre.exemple/auth/connexion',
      optional: true,
    },
    // Recette du 17/11 (ADR 075) : l'accusé part aussi au demandeur connecté
    // à son espace, et dit les pièces à préparer pour une domiciliation.
    {
      name: 'espace',
      label: 'Lien vers l’espace client, quand la demande y est déjà rattachée (demandeur connecté)',
      example: 'https://centre.exemple/compte/pieces',
      optional: true,
    },
    {
      name: 'pieces',
      label: 'Pièces justificatives à préparer, pour une domiciliation (liste réglée dans Réglages)',
      example: 'pièce d’identité du dirigeant, extrait Kbis et justificatif de domicile du dirigeant',
      optional: true,
    },
  ],
  // Pièces justificatives de la domiciliation (ADR 075).
  client_document_received: [
    centre,
    client,
    { name: 'piece', label: 'Pièce déposée', example: 'Extrait Kbis' },
    { ...demandeur, label: 'Personne qui a déposé la pièce' },
    lienCentre('le dossier du client dans Domiciliation > Pièces et contrats'),
  ],
  client_document_refused: [
    centre,
    client,
    { name: 'piece', label: 'Pièce refusée', example: 'Extrait Kbis' },
    { ...motif, optional: false, label: 'Motif du refus saisi par l’équipe', example: 'L’extrait date de plus de trois mois.' },
    lienEspace('la page « Pièces justificatives » de l’espace client'),
  ],
  // Modification et annulation par le client depuis son espace (ADR 076).
  booking_changed_by_client: [
    centre,
    client,
    demandeur,
    ressource,
    { ...creneau, label: 'Nouveau jour et nouveaux horaires, à l’heure du centre' },
    {
      name: 'ancien',
      label: 'Jour et horaires d’avant la modification',
      example: 'lundi 5 octobre 2026, de 09:00 à 11:00',
    },
    { ...montantReservation, label: 'Nouveau montant annoncé au client' },
    lienCentre('la file des demandes'),
  ],
  booking_cancelled_by_client: [
    centre,
    client,
    demandeur,
    ressource,
    creneau,
    {
      name: 'etat',
      label: 'Ce qui est annulé : la demande en attente ou la réservation confirmée',
      example: 'la réservation confirmée',
    },
    lienCentre('la fiche de la réservation'),
  ],
  // Parcours devis (ADR 089).
  proposal_remitted: [
    centre,
    client,
    devisNumero,
    devisObjet,
    devisMontant,
    { name: 'validite', label: 'Date jusqu’à laquelle le devis est valable', example: '25 février 2027' },
    lienEspace('le devis dans l’espace client'),
  ],
  proposal_accepted: [
    centre,
    client,
    devisNumero,
    devisObjet,
    devisMontant,
    { name: 'signataire', label: 'Nom écrit par le client sous « J’accepte ce devis »', example: 'Camille Martin' },
    lienCentre('le devis'),
  ],
  // Contrat de domiciliation remis, signé en ligne, validé (ADR 091).
  domiciliation_contract_remitted: [centre, client, lienEspace('la page « Pièces justificatives & contrat » de l’espace client')],
  domiciliation_contract_signed: [
    centre,
    client,
    { name: 'signataire', label: 'Nom écrit par le client sous « Je signe »', example: 'Camille Martin' },
    lienCentre('le dossier du client dans Domiciliation > Pièces et contrats'),
  ],
  domiciliation_contract_validated: [centre, client, lienEspace('le courrier dans l’espace client')],
}

export type DefaultTemplate = { subject: string; body: string }

/**
 * Textes par défaut. *À valider par le centre* (ADR 038) : ils reprennent ceux
 * de l'ADR 015 pour le courrier et l'invitation.
 */
export const defaultTemplates: Record<NotificationEvent, DefaultTemplate> = {
  mail_received: {
    subject: 'Nouveau courrier pour {{client}}',
    body:
      'Bonjour,\n\nUn courrier ({{nature}}) est arrivé au centre pour {{client}}, le {{date}}.\n\n' +
      'Vous pouvez le voir dans votre espace client et, si vous le souhaitez, en demander l’ouverture et la numérisation.' +
      '\n\nVotre boîte aux lettres : {{lien}}' +
      sansDocument +
      signature,
  },
  mail_scanned: {
    subject: 'Votre courrier a été numérisé — {{client}}',
    body:
      'Bonjour,\n\nLe courrier ({{nature}}) reçu le {{date}} pour {{client}} a été ouvert et numérisé. ' +
      'Vous pouvez le lire dans votre espace client.' +
      '\n\nVotre boîte aux lettres : {{lien}}' +
      sansDocument +
      signature,
  },
  mail_batch_received: {
    subject: 'Courrier du {{jour}} pour {{client}} : {{nombre}}',
    body:
      'Bonjour,\n\nLa tournée du courrier du {{jour}} est terminée : {{nombre}} pour {{client}} ({{detail}}).' +
      '\n\n{{numerises}}' +
      '\n\nDans votre espace client, demandez pour chaque pli son ouverture et sa numérisation, ou sa réexpédition.' +
      '\n\nVotre boîte aux lettres : {{lien}}' +
      sansDocument +
      signature,
  },
  mail_none: {
    subject: 'Pas de courrier le {{jour}} pour {{client}}',
    body:
      'Bonjour,\n\nLa tournée du courrier du {{jour}} est terminée : aucun courrier n’est arrivé pour {{client}}.' +
      '\n\nVotre boîte aux lettres : {{lien}}' +
      '\n\nVous pouvez ne plus recevoir cet avis depuis les préférences de votre espace client.' +
      signature,
  },
  mail_request_submitted: {
    subject: 'Demande de courrier ({{demande}}) — {{client}}',
    body:
      '{{demandeur}} demande pour {{client}} : {{demande}} du courrier ({{nature}}) reçu le {{date}}.' +
      '\n\nTraiter la demande : {{lien}}' +
      signature,
  },
  mail_request_done: {
    subject: 'Demande de courrier traitée ({{demande}}) — {{client}}',
    body:
      'Bonjour,\n\nVotre demande ({{demande}}) pour le courrier ({{nature}}) reçu le {{date}} a été traitée.' +
      '\n\nNuméro de suivi : {{suivi}}' +
      '\n\nLe détail est dans votre espace client : {{lien}}' +
      sansDocument +
      signature,
  },
  mail_request_started: {
    subject: 'Demande de courrier prise en charge ({{demande}}) — {{client}}',
    body:
      'Bonjour,\n\nVotre demande ({{demande}}) pour le courrier ({{nature}}) reçu le {{date}} est prise en charge par le centre.' +
      ' Vous serez prévenu dès qu’elle sera faite.' +
      '\n\nLe suivi est dans votre espace client : {{lien}}' +
      signature,
  },
  mail_request_refused: {
    subject: 'Demande de courrier non traitée ({{demande}}) — {{client}}',
    body:
      'Bonjour,\n\nVotre demande ({{demande}}) pour le courrier ({{nature}}) reçu le {{date}} n’a pas pu être traitée.' +
      '\n\nMotif : {{motif}}' +
      '\n\nVotre boîte aux lettres : {{lien}}' +
      signature,
  },
  booking_request_submitted: {
    subject: 'Demande de réservation — {{ressource}}, {{creneau}}',
    body:
      '{{demandeur}} demande à réserver {{ressource}} le {{creneau}}.' +
      '\n\nEntreprise : {{client}}' +
      '\nMontant annoncé : {{montant}}' +
      '\n\nValider ou refuser la demande : {{lien}}' +
      signature,
  },
  booking_request_accepted: {
    subject: 'Réservation confirmée — {{ressource}}, {{creneau}}',
    body:
      'Bonjour,\n\nVotre demande de réservation de {{ressource}} le {{creneau}} est confirmée : devis accepté, la réservation est ferme.' +
      '\n\nMontant : {{montant}}' +
      '\n\nVos réservations : {{lien}}' +
      signature,
  },
  booking_request_refused: {
    subject: 'Demande de réservation non retenue — {{ressource}}, {{creneau}}',
    body:
      'Bonjour,\n\nVotre demande de réservation de {{ressource}} le {{creneau}} n’a pas pu être acceptée : le créneau est libéré.' +
      '\n\nMotif : {{motif}}' +
      '\n\nVos réservations : {{lien}}' +
      signature,
  },
  booking_confirmed: {
    subject: 'Réservation confirmée — {{ressource}}, {{creneau}}',
    body:
      'Bonjour,\n\nLa réservation de {{ressource}} le {{creneau}} pour {{client}} est confirmée.' +
      '\n\nMontant : {{montant}}' +
      '\n\nVos réservations : {{lien}}' +
      signature,
  },
  booking_cancelled: {
    subject: 'Réservation annulée — {{ressource}}, {{creneau}}',
    body:
      'Bonjour,\n\nLa réservation de {{ressource}} le {{creneau}} pour {{client}} est annulée.' +
      '\n\nMotif : {{motif}}' +
      '\n\nVos réservations : {{lien}}' +
      signature,
  },
  invoice_issued: {
    subject: 'Votre {{document}} {{numero}} — {{centre}}',
    body:
      'Bonjour,\n\nVotre {{document}} {{numero}} du {{date}} est disponible dans votre espace client.' +
      '\n\nMontant TTC : {{montant}}' +
      '\nÉchéance : {{echeance}}' +
      '\n\nVos factures : {{lien}}' +
      '\n\nPar confidentialité, ce message ne contient pas le document : il reste consultable dans votre espace.' +
      signature,
  },
  invoice_reminder: {
    // La lettre est celle qui s'affiche, s'imprime et s'inscrit au journal des
    // relances (ADR 030, ADR 034) : le modèle l'entoure, il ne la réécrit pas.
    subject: '{{objet}}',
    body: '{{lettre}}',
  },
  contract_activated: {
    subject: 'Votre contrat {{reference}} est en vigueur — {{centre}}',
    body:
      'Bonjour,\n\nLe contrat {{reference}} de {{client}} est activé. Il prend effet le {{debut}}.' +
      '\n\nRessource : {{ressource}}' +
      '\n\nVotre espace client : {{lien}}' +
      signature,
  },
  inspection_to_sign: {
    subject: 'État des lieux à valider — {{ressource}}',
    body:
      'Bonjour,\n\nL’état des lieux {{nature}} de {{ressource}}, fait le {{date}}, est disponible dans votre espace client. ' +
      'Merci de le relire et de le valider, en ajoutant vos remarques si besoin.' +
      '\n\nValider l’état des lieux : {{lien}}' +
      '\n\nPar confidentialité, ce message ne contient ni le document ni ses photos.' +
      signature,
  },
  inspection_signed: {
    subject: 'État des lieux validé — {{client}}, {{ressource}}',
    body:
      '{{signataire}} a validé pour {{client}} l’état des lieux {{nature}} de {{ressource}}, fait le {{date}}.' +
      '\n\n{{remarques}}' +
      '\n\nVoir l’état des lieux : {{lien}}' +
      signature,
  },
  member_invited: {
    subject: 'Votre espace client {{centre}}',
    body:
      'Bonjour,\n\n{{centre}} vous a ouvert un accès à l’espace client de {{client}} : le courrier reçu à son nom, et ses réservations.' +
      '\n\nPour y entrer, choisissez votre mot de passe en ouvrant ce lien, valable une fois, jusqu’au {{echeance}} :' +
      '\n{{lien}}' +
      '\n\nVotre identifiant est votre adresse : {{adresse}}.' +
      '\nEnsuite, connectez-vous depuis {{connexion}}' +
      '\n\nVous avez déjà un mot de passe pour {{centre}} ? Connectez-vous simplement avec lui : l’espace de {{client}} s’y ajoute.' +
      '\n\nLien expiré ? Demandez à {{centre}} de vous renvoyer l’invitation, ou choisissez « Mot de passe oublié » sur la page de connexion.' +
      '\n\nSi vous n’attendiez pas ce message, ignorez-le : rien n’est ouvert tant qu’aucun mot de passe n’est choisi.' +
      signature,
  },
  offer_requested: {
    subject: 'Offre demandée — {{offre}}, {{client}}',
    body:
      '{{demandeur}} ({{client}}) s’intéresse à l’offre « {{offre}} » depuis son espace client.' +
      '\n\nMessage : {{message}}' +
      '\n\nFiche du client : {{lien}}' +
      signature,
  },
  domiciliation_request_submitted: {
    subject: 'Demande de domiciliation — {{societe}}',
    body:
      '{{demandeur}} demande une domiciliation pour {{societe}}.' +
      '\n\nEntreprise cliente : {{client}}' +
      '\nCourriel : {{courriel}}' +
      '\nTéléphone : {{telephone}}' +
      '\n\n{{reponses}}' +
      '\n\nMessage : {{message}}' +
      '\n\nDevis à relire et valider : {{numero}}' +
      '\n{{lien}}' +
      signature,
  },
  client_broadcast: {
    subject: '{{objet}}',
    body:
      'Bonjour,\n\n{{message}}' +
      signature +
      '\n\nVous recevez ce message en tant que client de {{centre}}. Pour ne plus recevoir ses informations, ' +
      'décochez « Informations du centre » dans les préférences de votre espace client.' +
      '\n{{lien}}',
  },
  staff_invited: {
    subject: 'Votre accès au back-office {{centre}}',
    body:
      'Bonjour,\n\n{{centre}} vous a ajouté à son équipe, avec le rôle {{role}}.' +
      '\n\nPour entrer dans le back-office, choisissez votre mot de passe en ouvrant ce lien, valable une fois, jusqu’au {{echeance}} :' +
      '\n{{lien}}' +
      '\n\nVotre identifiant est votre adresse : {{adresse}}.' +
      '\nEnsuite, connectez-vous depuis {{connexion}}' +
      '\n\nVous avez déjà un mot de passe pour {{centre}} ? Connectez-vous avec lui : le back-office s’y ajoute.' +
      '\n\nLien expiré ? Demandez à la personne qui vous a ajouté de vous renvoyer l’invitation, ou choisissez « Mot de passe oublié » sur la page de connexion.' +
      '\n\nSi vous n’attendiez pas ce message, ignorez-le.' +
      signature,
  },
  request_received: {
    subject: 'Votre demande à {{centre}} est bien reçue',
    body:
      'Bonjour,\n\nNous avons bien reçu votre demande : {{demande}}.' +
      '\nRéférence : {{numero}}' +
      '\n\nL’équipe de {{centre}} l’étudie et revient vers vous rapidement.' +
      '\n\nPour votre domiciliation, préparez ces pièces justificatives : {{pieces}}. Vous les déposerez dans votre espace client, en PDF ou en photo.' +
      '\n\nVotre espace client : {{espace}}' +
      '\n\nPour la suivre en ligne, créez votre espace : choisissez votre mot de passe en ouvrant ce lien, valable une fois, jusqu’au {{echeance}}. Votre identifiant sera votre adresse, {{adresse}}.' +
      '\n{{lien}}' +
      '\n\nVous avez déjà un compte chez {{centre}} : l’équipe vous répond par courriel. Pour vos prochaines demandes, connectez-vous d’abord à votre espace, elles y apparaîtront : {{connexion}}' +
      '\n\nSi vous n’êtes pas à l’origine de cette demande, ignorez ce message ou prévenez {{centre}}.' +
      signature,
  },
  client_document_received: {
    subject: 'Pièce déposée — {{piece}}, {{client}}',
    body:
      '{{demandeur}} a déposé pour {{client}} : {{piece}}.' +
      '\n\nVérifier la pièce, puis la valider ou la refuser : {{lien}}' +
      '\n\nPar confidentialité, ce message ne contient pas le document.' +
      signature,
  },
  client_document_refused: {
    subject: 'Pièce à déposer de nouveau — {{piece}}',
    body:
      'Bonjour,\n\nLa pièce « {{piece}} » déposée pour {{client}} n’a pas pu être validée.' +
      '\n\nMotif : {{motif}}' +
      '\n\nDéposez-en une nouvelle depuis votre espace client : {{lien}}' +
      sansDocument +
      signature,
  },
  booking_changed_by_client: {
    subject: 'Réservation modifiée par le client — {{ressource}}, {{creneau}}',
    body:
      '{{demandeur}} ({{client}}) a modifié sa réservation de {{ressource}} depuis son espace client.' +
      '\n\nAvant : {{ancien}}' +
      '\nDésormais : {{creneau}}' +
      '\nMontant annoncé : {{montant}}' +
      '\n\nLa réservation attend de nouveau votre validation : {{lien}}' +
      signature,
  },
  booking_cancelled_by_client: {
    subject: 'Réservation annulée par le client — {{ressource}}, {{creneau}}',
    body:
      '{{demandeur}} ({{client}}) a annulé depuis son espace client {{etat}} de {{ressource}} le {{creneau}}.' +
      '\n\nLe créneau est libéré. Voir la réservation : {{lien}}' +
      signature,
  },
  proposal_remitted: {
    subject: 'Votre devis {{numero}} — {{objet}}',
    body:
      'Bonjour,\n\nVotre devis {{numero}} est prêt : {{objet}}.' +
      '\n\nMontant : {{montant}}' +
      '\nValable jusqu’au {{validite}}' +
      '\n\nPour le consulter et l’accepter depuis votre espace client : {{lien}}' +
      '\n\nVotre demande sera confirmée dès l’acceptation du devis.' +
      signature,
  },
  proposal_accepted: {
    subject: 'Devis accepté par le client — {{numero}}, {{client}}',
    body:
      '{{signataire}} ({{client}}) a accepté le devis {{numero}} depuis son espace client : {{objet}}.' +
      '\n\nMontant : {{montant}}' +
      '\n\nLa demande est confirmée. Voir le devis : {{lien}}' +
      signature,
  },
  domiciliation_contract_remitted: {
    subject: 'Votre contrat de domiciliation est prêt à signer',
    body:
      'Bonjour,\n\nLe contrat de domiciliation de {{client}} est prêt.' +
      '\n\nLisez-le, puis signez-le en ligne depuis votre espace client : {{lien}}' +
      '\n\nUne fois votre signature validée par l’équipe, votre espace courrier s’ouvre.' +
      sansDocument +
      signature,
  },
  domiciliation_contract_signed: {
    subject: 'Contrat de domiciliation signé — {{client}}',
    body:
      '{{signataire}} a signé en ligne le contrat de domiciliation de {{client}}.' +
      '\n\nVérifier les pièces et valider le contrat, ce qui ouvre la domiciliation : {{lien}}' +
      sansDocument +
      signature,
  },
  domiciliation_contract_validated: {
    subject: 'Votre domiciliation est ouverte',
    body:
      'Bonjour,\n\nLe contrat de domiciliation de {{client}} est validé : votre domiciliation est ouverte.' +
      '\n\nVotre courrier vous attend dans votre espace client : {{lien}}' +
      signature,
  },
}

/** Nom de l'événement à l'écran. */
export const notificationEventLabels: Record<NotificationEvent, string> = {
  mail_received: 'Arrivée d’un courrier',
  mail_scanned: 'Courrier numérisé',
  mail_batch_received: 'Courrier du jour reçu',
  mail_none: 'Pas de courrier aujourd’hui',
  mail_request_submitted: 'Demande de courrier déposée',
  mail_request_done: 'Demande de courrier traitée',
  mail_request_refused: 'Demande de courrier refusée',
  mail_request_started: 'Demande de courrier prise en charge',
  booking_request_submitted: 'Demande de réservation déposée',
  booking_request_accepted: 'Devis accepté, réservation confirmée',
  booking_request_refused: 'Demande de réservation refusée',
  booking_confirmed: 'Réservation confirmée',
  booking_cancelled: 'Réservation annulée',
  invoice_issued: 'Facture ou avoir émis',
  invoice_reminder: 'Relance d’impayé',
  contract_activated: 'Contrat activé',
  inspection_to_sign: 'État des lieux à valider',
  inspection_signed: 'État des lieux validé par le client',
  member_invited: 'Accès à l’espace client ouvert',
  offer_requested: 'Offre demandée depuis l’espace client',
  domiciliation_request_submitted: 'Demande de domiciliation déposée',
  client_broadcast: 'Message du centre aux clients',
  staff_invited: 'Invitation dans l’équipe',
  request_received: 'Demande du site bien reçue',
  client_document_received: 'Pièce justificative déposée',
  client_document_refused: 'Pièce justificative refusée',
  booking_changed_by_client: 'Réservation modifiée par le client',
  booking_cancelled_by_client: 'Réservation annulée par le client',
  proposal_remitted: 'Devis envoyé au client',
  proposal_accepted: 'Devis accepté par le client',
  domiciliation_contract_remitted: 'Contrat de domiciliation à signer',
  domiciliation_contract_signed: 'Contrat de domiciliation signé',
  domiciliation_contract_validated: 'Domiciliation ouverte',
}

/** Quand le message part, et à qui : l'aide de l'écran des modèles. */
export const notificationEventDescriptions: Record<NotificationEvent, string> = {
  mail_received:
    'Plus envoyé depuis les tournées (ADR 044) : l’arrivée du courrier est annoncée en fin de tournée.',
  mail_scanned: 'À l’ouverture d’un pli demandée par le client.',
  mail_batch_received:
    'À la fin de la tournée du courrier, une fois par entreprise qui a reçu au moins un pli : leur nombre et leur nature.',
  mail_none:
    'À la fin de la première tournée de la journée, aux domiciliés (contrat de domiciliation en cours) qui n’ont reçu aucun pli.',
  mail_request_submitted: 'Quand un client demande l’ouverture, la numérisation ou la réexpédition d’un pli.',
  mail_request_done: 'Quand l’accueil a traité une demande de numérisation ou de réexpédition.',
  mail_request_refused: 'Quand l’accueil refuse une demande de courrier, ou que le pli est retiré.',
  mail_request_started: 'Quand l’accueil prévient le client qu’il prend en charge sa demande de courrier.',
  booking_request_submitted: 'Quand une demande de réservation est déposée, depuis la page publique ou l’espace client.',
  booking_request_accepted:
    'Quand une demande de réservation d’un client est confirmée : devis accepté par le client, ou confirmation directe de l’équipe.',
  booking_request_refused: 'Quand l’équipe refuse une demande de réservation d’un client.',
  booking_confirmed: 'Quand une réservation est enregistrée confirmée pour un client.',
  booking_cancelled: 'Quand l’équipe annule une réservation d’un client.',
  invoice_issued: 'À l’émission d’une facture ou d’un avoir. Le document reste dans l’espace client.',
  invoice_reminder: 'Quand l’équipe envoie une relance par courriel, aux contacts « factures » du client.',
  contract_activated: 'À l’activation d’un contrat.',
  inspection_to_sign: 'À la clôture d’un état des lieux, pour que le client le valide.',
  inspection_signed: 'Quand le client valide un état des lieux depuis son espace.',
  member_invited:
    'Quand l’équipe ouvre un accès à l’espace client, ou renvoie l’invitation : le lien pour choisir son mot de passe.',
  offer_requested: 'Quand un client demande une offre depuis son espace.',
  domiciliation_request_submitted:
    'Quand une demande de domiciliation est déposée sur la page publique : son devis attend la relecture de l’accueil.',
  client_broadcast:
    'Quand l’équipe envoie un message libre aux domiciliés, aux clients des bureaux ou à une sélection (« Messages aux domiciliés ») : une fermeture, des travaux, un nouveau service.',
  staff_invited:
    'Quand la direction ou un exploitant ajoute une personne à l’équipe, ou renvoie son invitation : le lien pour choisir son mot de passe et entrer dans le back-office.',
  request_received:
    'Quand une demande est déposée sur la page publique (salle, bureau, véhicule, matériel, domiciliation), demandeur connecté ou non : l’accusé de réception, le lien pour créer son espace ou y retrouver sa demande, et les pièces à préparer pour une domiciliation.',
  client_document_received:
    'Quand un client dépose une pièce justificative de sa domiciliation depuis son espace : à l’accueil, pour la vérifier.',
  client_document_refused:
    'Quand l’équipe refuse une pièce justificative : au client, avec le motif, pour qu’il en dépose une autre.',
  booking_changed_by_client:
    'Quand un client change les dates, les heures ou la formule d’une demande ou d’une réservation depuis son espace : elle repasse en attente de validation.',
  booking_cancelled_by_client:
    'Quand un client annule une demande ou une réservation depuis son espace, dans le délai réglé par le centre.',
  proposal_remitted:
    'Quand l’accueil prévalide une demande : son devis paraît dans l’espace client, à accepter. Part dès que le devis est dans Dolibarr.',
  proposal_accepted:
    'Quand un client accepte son devis depuis son espace : la demande est confirmée, l’acceptation est passée à Dolibarr.',
  domiciliation_contract_remitted:
    'Quand l’accueil remet le contrat de domiciliation : au client, pour qu’il le lise et le signe en ligne.',
  domiciliation_contract_signed:
    'Quand un client signe en ligne son contrat de domiciliation : aux destinataires des alertes « Domiciliation », pour le valider.',
  domiciliation_contract_validated:
    'Quand l’accueil valide le contrat signé : au client, son espace courrier est ouvert.',
}

export const notificationAudienceLabels: Record<NotificationAudience, string> = {
  client: 'Client',
  centre: 'Centre',
  person: 'Personne invitée ou demandeur',
}

/** Catégories auxquelles une personne de l'espace client peut renoncer. */
export const notificationCategoryLabels: Record<NotificationCategory, string> = {
  mail: 'Courrier',
  bookings: 'Réservations',
  invoices: 'Factures',
  contracts: 'Contrats',
  inspections: 'États des lieux',
  mail_none: 'Avis « pas de courrier »',
  centre_info: 'Informations du centre',
}

/** Ce que chaque catégorie couvre, dit à la personne qui règle ses préférences. */
export const notificationCategoryDescriptions: Record<NotificationCategory, string> = {
  mail: 'Courrier reçu en fin de tournée, numérisation, suite donnée à vos demandes de courrier.',
  bookings: 'Réservations confirmées ou annulées, réponse à vos demandes de réservation.',
  invoices: 'Facture ou avoir disponible dans votre espace.',
  contracts: 'Activation d’un contrat.',
  inspections: 'État des lieux à valider.',
  mail_none: 'Un avis les jours où aucun courrier n’est arrivé pour vous.',
  centre_info: 'Messages de l’équipe du centre : fermeture, travaux, nouveau service.',
}

export const notificationDeliveryStatusLabels: Record<NotificationDeliveryStatus, string> = {
  sent: 'Envoyé',
  failed: 'Échec',
  not_configured: 'Non envoyé : SMTP non configuré',
  skipped: 'Non envoyé',
}

export const notificationRelatedTypeLabels: Record<NotificationRelatedType, string> = {
  mail_item: 'Courrier',
  mail_request: 'Demande de courrier',
  booking: 'Réservation',
  invoice: 'Facture',
  contract: 'Contrat',
  inspection: 'État des lieux',
  client_member: 'Accès à l’espace client',
  offer: 'Offre',
  mail_batch: 'Tournée du courrier',
  proposal: 'Devis',
  client_broadcast: 'Message aux clients',
  staff_member: 'Membre de l’équipe',
  client_document: 'Pièce justificative',
  domiciliation_agreement: 'Contrat de domiciliation',
}
