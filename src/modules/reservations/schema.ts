import { sql } from 'drizzle-orm'
import {
  boolean,
  char,
  check,
  foreignKey,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  text,
  unique,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core'

import { instant, primaryKeyId, timestamps } from '../../db/columns.ts'
import { staffMembers } from '../../db/staff.ts'
import { tenantId } from '../../db/tenants.ts'
import { clientMembers, clients } from '../clients/schema.ts'
import { contractAmendments, contracts } from '../contrats/schema.ts'
import { lineNetAmountSql, rateUnitEnum, ratePlanItems } from '../facturation/schema.ts'
import { resources } from '../ressources/schema.ts'

/**
 * `pending` : demande à valider (portail client, tranche 4).
 * `confirmed` : occupe la ressource.
 * `cancelled` : libère le créneau, la ligne est conservée.
 *
 * Une réservation n'a pas de `deleted_at` : l'annulation est sa suppression
 * logique. Le trigger anti-chevauchement
 * (`src/db/regles/20-reservations.sql`) porte sur `status <> 'cancelled'` ; un second marqueur d'effacement laisserait des
 * créneaux bloqués par des lignes invisibles.
 */
export const bookingStatuses = ['pending', 'confirmed', 'cancelled'] as const
export type BookingStatus = (typeof bookingStatuses)[number]
export const bookingStatusEnum = (name: string) => mysqlEnum(name, bookingStatuses)

/**
 * Nature de la ligne.
 *
 * - `booking` : une réservation, horaire ou à la journée.
 * - `unavailability` : un blocage posé par l'équipe (entretien, travaux).
 * - `contract` : la période d'un contrat qui loue la ressource (ADR 018). Tenue
 *   par le trigger `contracts_sync_occupation` à partir du contrat : l'écrire
 *   directement est refusé par la base (code `CA001`).
 *
 * Les trois occupent la ressource sous le même garde anti-chevauchement : un
 * bureau loué au mois ne peut pas être réservé à l'heure.
 */
export const bookingKinds = ['booking', 'unavailability', 'contract'] as const
export type BookingKind = (typeof bookingKinds)[number]

/**
 * Par où la réservation est arrivée (R05, ADR 018).
 *
 * - `staff` : saisie par l'équipe dans le back-office, et occupations de contrat.
 * - `client` : déposée par une personne connectée à son espace client.
 * - `public` : demandée depuis la page publique, sans compte (ADR 005).
 *
 * Sans valeur par défaut : chaque chemin d'écriture dit d'où il vient, la base
 * refuse une réservation qui ne le dit pas.
 */
export const bookingChannels = ['staff', 'client', 'public'] as const
export type BookingChannel = (typeof bookingChannels)[number]
export const bookingChannelEnum = (name: string) => mysqlEnum(name, bookingChannels)

/**
 * Fin d'une occupation sans terme : un contrat à durée indéterminée (ADR 018).
 *
 * Un instant très lointain : MySQL n'a pas d'infini, et une `Date`
 * invalide casserait silencieusement tous les calculs de planning. C'est la
 * valeur que les routines de synchronisation d'occupation écrivent aussi.
 */
export const OPEN_ENDED_BOOKING_END = new Date('9999-12-31T00:00:00.000Z')

/** Vrai pour une occupation sans terme, à afficher « sans date de fin ». */
export function isOpenEndedBooking(booking: { endsAt: Date }): boolean {
  return booking.endsAt.getTime() >= OPEN_ENDED_BOOKING_END.getTime()
}

export const bookings = mysqlTable(
  'bookings',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    resourceId: char('resource_id', { length: 36 }).notNull(),
    /** Occurrences créées ensemble ; chacune reste déplaçable et annulable. */
    seriesId: char('series_id', { length: 36 }),
    kind: varchar('kind', { length: 20 }).$type<BookingKind>().notNull().default('booking'),
    channel: bookingChannelEnum('channel').notNull(),
    /** Bornes `[)` : une réservation qui finit à 10h00 n'entre pas en conflit
     * avec une qui commence à 10h00. */
    startsAt: instant('starts_at').notNull(),
    endsAt: instant('ends_at').notNull(),
    status: bookingStatusEnum('status').notNull().default('confirmed'),
    /** Objet de la réservation, affiché dans le calendrier. */
    title: text('title').notNull(),
    notes: text('notes'),
    /**
     * Identité du demandeur d'une réservation déposée depuis la page publique
     * (ADR 005). Nulle pour une réservation posée par le staff, qui n'a pas de
     * demandeur externe. Ce sont les premières données personnelles du produit :
     * elles appellent une durée de conservation, pas un stockage indéfini.
     */
    requesterName: text('requester_name'),
    requesterEmail: text('requester_email'),
    requesterPhone: text('requester_phone'),
    /**
     * Date à laquelle les coordonnées du demandeur ont été effacées, au terme
     * de la durée de conservation du centre (ADR 020). Posée par la routine
     * `anonymize_expired_public_requests()`, jamais par le code.
     */
    requesterAnonymizedAt: instant('requester_anonymized_at'),
    /**
     * Entreprise cliente pour laquelle la salle est réservée (ADR 015). Nulle
     * pour une indisponibilité, ou pour un visiteur qui n'est pas client. C'est
     * ce qui fait apparaître la réservation dans l'espace du client.
     */
    clientId: char('client_id', { length: 36 }),
    /**
     * Contrat au titre duquel la ressource est occupée (R05). Toujours posé sur
     * une occupation de contrat (`kind = 'contract'`) ; facultatif sinon.
     */
    contractId: char('contract_id', { length: 36 }),
    /**
     * Segment d'occupation d'un contrat (ADR 025) : l'avenant qui l'a ouvert,
     * nul pour le segment initial. Un avenant qui change la ressource en cours
     * de contrat laisse l'ancienne occupée jusqu'à la veille de sa date d'effet
     * et occupe la nouvelle ensuite : deux lignes, une par segment. Posé par
     * `apply_contract_occupation`, seulement sur `kind = 'contract'`.
     */
    contractAmendmentId: char('contract_amendment_id', { length: 36 }),
    /**
     * Réservation principale d'un appareil loué en option (ADR 062) : la
     * salle avec laquelle la télévision ou la climatisation est réservée.
     * L'option est une réservation à part entière — le trigger
     * anti-chevauchement la garde, son prix est figé sur elle — qui suit la
     * principale : même client, dans sa période, annulée avec elle. La base
     * tient ces règles (`25-reservations-liees.sql`, `CA018`) ; la cascade se
     * fait dans la transaction qui change la principale (`options-cascade.ts`).
     * Nulle pour toute autre réservation.
     */
    parentBookingId: char('parent_booking_id', { length: 36 }),

    /*
     * Devis retenu (R11, ADR 023) : le prix figé au moment de la réservation,
     * que la facture reprendra même si la grille change ensuite. Tout ou rien,
     * et seulement sur une réservation (`kind = 'booking'`) : nul pour une
     * indisponibilité, une occupation de contrat, ou une réservation non
     * chiffrée (antérieure à la vague 2, interne).
     */
    /** Unité facturée : heure, demi-journée, journée, semaine. */
    quoteUnit: rateUnitEnum('quote_unit'),
    /** Nombre d'unités dues, unité entamée comprise (règle du centre). */
    quoteQuantity: int('quote_quantity'),
    /** Prix unitaire HT retenu, en centimes. */
    quoteUnitPriceCents: int('quote_unit_price_cents'),
    quoteDiscountBp: int('quote_discount_bp'),
    quoteDiscountAmountCents: int('quote_discount_amount_cents'),
    /** Montant HT du devis, calculé par la base par la règle d'arrondi commune. */
    quoteAmountCents: int('quote_amount_cents').generatedAlwaysAs(
      lineNetAmountSql({
        quantity: 'quote_quantity',
        unitPrice: 'quote_unit_price_cents',
        discountBp: 'quote_discount_bp',
        discountCents: 'quote_discount_amount_cents',
      }),
      { mode: 'stored' },
    ),
    quoteVatRateBp: int('quote_vat_rate_bp'),
    quoteCurrency: char('quote_currency', { length: 3 }),
    /** Ligne de grille appliquée ; nulle pour un prix saisi à la main. */
    quoteRatePlanItemId: char('quote_rate_plan_item_id', { length: 36 }),
    /** Date du devis : l'instant où le prix a été figé. */
    quotedAt: instant('quoted_at'),

    /**
     * Personne qui a réservé depuis son espace client (R23, ADR 036) : une
     * personne de l'entreprise `client_id`. Posée, la réservation suit le
     * réglage de sa ressource (`resources.client_booking_mode`) : la base en
     * pose le statut — confirmée d'emblée (`instant`, devis figé), en attente
     * de l'accueil sinon — et refuse une ressource fermée au portail
     * (code `CA009`). Nulle pour l'équipe, la page publique et les
     * occupations de contrat.
     */
    bookedByMemberId: char('booked_by_member_id', { length: 36 }),

    /**
     * Confirmation (R24, ADR 041) : instant posé par la base quand la
     * réservation devient confirmée — à sa création, ou quand l'accueil
     * accepte la demande. Nulle pour une réservation confirmée avant la
     * introduction de cette colonne : l'étape reste connue, pas sa date.
     */
    confirmedAt: instant('confirmed_at'),
    /** Membre de l'équipe qui a accepté la demande ; nul à la création ou en confirmation immédiate. */
    confirmedByStaffId: char('confirmed_by_staff_id', { length: 36 }).references(() => staffMembers.id, {
      onDelete: 'restrict',
    }),

    /**
     * Créneau occupé dans l'agenda Google de la ressource (ADR 094) : une
     * indisponibilité « Occupé (Google) » tenue par la lecture des agendas,
     * posée et annulée par elle seule. Rien de l'événement Google n'est copié
     * (ni titre, ni participants) : seulement son début et sa fin.
     */
    fromGoogle: boolean('from_google').notNull().default(false),

    cancelledAt: instant('cancelled_at'),
    cancellationReason: text('cancellation_reason'),
    /**
     * Auteur de l'annulation (R24, ADR 036) : la personne de l'entreprise qui
     * a annulé depuis son espace — seulement une demande en attente, pas
     * commencée (`canClientCancel`, vérifié par la base, `CA009`) — ou le
     * membre de l'équipe. Nuls pour une annulation antérieure à la vague 3,
     * ou posée par la base (occupation de contrat).
     */
    cancelledByMemberId: char('cancelled_by_member_id', { length: 36 }),
    cancelledByStaffId: char('cancelled_by_staff_id', { length: 36 }).references(() => staffMembers.id, {
      onDelete: 'restrict',
    }),
    /**
     * Segment d'occupation de contrat (colonne générée) : l'avenant, ou l'UUID
     * nul pour le segment initial ; NULL pour toute autre ligne. Sert l'unicité
     * d'une occupation par contrat et par segment.
     */
    contractOccupationSegment: char('contract_occupation_segment', { length: 36 }).generatedAlwaysAs(
      sql`if(kind = 'contract', coalesce(contract_amendment_id, '00000000-0000-0000-0000-000000000000'), null)`,
      { mode: 'virtual' },
    ),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: 'bookings_resource_fk',
      columns: [table.tenantId, table.resourceId],
      foreignColumns: [resources.tenantId, resources.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'bookings_client_fk',
      columns: [table.tenantId, table.clientId],
      foreignColumns: [clients.tenantId, clients.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'bookings_contract_fk',
      columns: [table.tenantId, table.contractId],
      foreignColumns: [contracts.tenantId, contracts.id],
    }).onDelete('restrict'),
    // L'avenant est celui du contrat de l'occupation.
    foreignKey({
      name: 'bookings_contract_amendment_fk',
      columns: [table.tenantId, table.contractId, table.contractAmendmentId],
      foreignColumns: [
        contractAmendments.tenantId,
        contractAmendments.contractId,
        contractAmendments.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'bookings_quote_rate_plan_item_fk',
      columns: [table.tenantId, table.quoteRatePlanItemId],
      foreignColumns: [ratePlanItems.tenantId, ratePlanItems.id],
    }).onDelete('restrict'),
    // La personne est de l'entreprise de la réservation.
    foreignKey({
      name: 'bookings_booked_by_member_fk',
      columns: [table.tenantId, table.clientId, table.bookedByMemberId],
      foreignColumns: [clientMembers.tenantId, clientMembers.clientId, clientMembers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'bookings_cancelled_by_member_fk',
      columns: [table.tenantId, table.clientId, table.cancelledByMemberId],
      foreignColumns: [clientMembers.tenantId, clientMembers.clientId, clientMembers.id],
    }).onDelete('restrict'),
    // Cible de la clé étrangère composite des lignes de facture (R15).
    unique('bookings_tenant_id_id_key').on(table.tenantId, table.id),
    // L'option et sa réservation principale sont du même centre (ADR 062).
    // `restrict` : une réservation ne se supprime pas (décision 6), et une
    // action référentielle interdirait les CHECK sur la colonne.
    foreignKey({
      name: 'bookings_parent_fk',
      columns: [table.tenantId, table.parentBookingId],
      foreignColumns: [table.tenantId, table.id],
    }).onDelete('restrict'),
    // Les options d'une réservation : sa fiche, la cascade, le garde d'annulation.
    index('bookings_parent_idx').on(table.tenantId, table.parentBookingId),
    check(
      'bookings_parent_consistent',
      sql`${table.parentBookingId} is null or (${table.parentBookingId} <> ${table.id} and ${table.kind} = 'booking')`,
    ),
    // Cible des clés étrangères qui exigent le client de la réservation : un
    // état des lieux est celui du client qui occupe (ADR 039).
    unique('bookings_tenant_id_client_key').on(table.tenantId, table.id, table.clientId),
    check(
      'bookings_booked_by_member_consistent',
      sql`${table.bookedByMemberId} is null or (${table.channel} = 'client' and ${table.kind} = 'booking' and ${table.clientId} is not null)`,
    ),
    check(
      'bookings_confirmed_by_consistent',
      sql`${table.confirmedByStaffId} is null or ${table.confirmedAt} is not null`,
    ),
    check(
      'bookings_cancelled_by_consistent',
      sql`(${table.cancelledByMemberId} is not null) + (${table.cancelledByStaffId} is not null) = 0 or (${table.status} = 'cancelled' and (${table.cancelledByMemberId} is not null) + (${table.cancelledByStaffId} is not null) = 1 and (${table.cancelledByMemberId} is null or ${table.clientId} is not null))`,
    ),
    // « Mes réservations » : celles d'un client, par date.
    index('bookings_client_starts_at_idx').on(table.tenantId, table.clientId, table.startsAt),
    // Réservations rattachées à un contrat, depuis sa fiche.
    index('bookings_contract_idx').on(table.tenantId, table.contractId),
    // Une occupation par contrat et par segment : le trigger la déplace, la
    // prolonge ou l'annule, il n'en crée jamais une seconde pour le même
    // segment (ADR 018, segments de l'ADR 025). Sans avenant de changement de
    // ressource, un contrat n'a qu'un segment, donc qu'une occupation.
    // Index unique partiel (`kind = 'contract'`) : la colonne générée
    // `contract_occupation_segment` est nulle hors occupation de contrat, et un
    // index unique ignore les NULL.
    uniqueIndex('bookings_contract_occupation_key').on(
      table.tenantId,
      table.contractId,
      table.contractOccupationSegment,
    ),
    check('bookings_range_not_empty', sql`${table.endsAt} > ${table.startsAt}`),
    check(
      'bookings_kind_valid',
      sql`${table.kind} in ('booking', 'unavailability', 'contract')`,
    ),
    check(
      'bookings_contract_kind_consistent',
      sql`${table.kind} <> 'contract' or ${table.contractId} is not null`,
    ),
    check(
      'bookings_contract_amendment_kind_consistent',
      sql`${table.contractAmendmentId} is null or ${table.kind} = 'contract'`,
    ),
    // Le devis est complet ou absent, et réservé aux réservations.
    check(
      'bookings_quote_complete',
      sql`(${table.quoteUnit} is null) + (${table.quoteQuantity} is null) + (${table.quoteUnitPriceCents} is null) + (${table.quoteVatRateBp} is null) + (${table.quoteCurrency} is null) + (${table.quotedAt} is null) in (0, 6)`,
    ),
    check(
      'bookings_quote_kind_consistent',
      sql`${table.kind} = 'booking' or ${table.quotedAt} is null`,
    ),
    check(
      'bookings_quote_values_valid',
      sql`${table.quotedAt} is null or (${table.quoteQuantity} > 0 and ${table.quoteUnitPriceCents} >= 0 and ${table.quoteVatRateBp} between 0 and 10000 and ${table.quoteAmountCents} >= 0 and (${table.quoteDiscountBp} is not null) + (${table.quoteDiscountAmountCents} is not null) <= 1 and (${table.quoteDiscountBp} is null or ${table.quoteDiscountBp} between 0 and 10000) and (${table.quoteDiscountAmountCents} is null or ${table.quoteDiscountAmountCents} >= 0))`,
    ),
    check(
      'bookings_quote_extras_need_quote',
      sql`${table.quotedAt} is not null or (${table.quoteDiscountBp} is not null) + (${table.quoteDiscountAmountCents} is not null) + (${table.quoteRatePlanItemId} is not null) = 0`,
    ),
    index('bookings_series_idx').on(table.tenantId, table.seriesId),
    // Seule une indisponibilité vient de Google (ADR 094).
    check('bookings_from_google_kind', sql`${table.fromGoogle} = false or ${table.kind} = 'unavailability'`),
    check(
      'bookings_cancelled_at_consistent',
      sql`(${table.status} = 'cancelled') = (${table.cancelledAt} is not null)`,
    ),
    // Chargement du calendrier : les réservations d'une ressource sur une période.
    index('bookings_resource_starts_at_idx').on(table.resourceId, table.startsAt),
    index('bookings_tenant_starts_at_idx').on(table.tenantId, table.startsAt),
    // File d'attente de validation (ADR 005). MySQL n'a pas d'index partiel :
    // l'index ordinaire sert aussi les autres statuts.
    index('bookings_pending_idx').on(table.tenantId, table.status, table.startsAt),
  ],
)

export type Booking = typeof bookings.$inferSelect
export type NewBooking = typeof bookings.$inferInsert

/**
 * Identifiants Google Cloud du centre (ID client OAuth et son code secret),
 * réglés à l'écran des agendas plutôt que dans les variables du serveur
 * (ADR 069).
 *
 * Une ligne au plus par centre. Elle survit à la déconnexion du compte Google :
 * c'est l'application déclarée chez Google, pas l'accès d'un compte. Le code
 * secret est chiffré comme le jeton (`sealSecret`) et jamais réaffiché.
 */
export const googleOAuthClients = mysqlTable(
  'google_oauth_clients',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    clientId: varchar('client_id', { length: 255 }).notNull(),
    clientSecretSealed: text('client_secret_sealed').notNull(),
    updatedBy: char('updated_by', { length: 36 })
      .notNull()
      .references(() => staffMembers.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (table) => [uniqueIndex('google_oauth_clients_tenant_key').on(table.tenantId)],
)

export type GoogleOAuthClient = typeof googleOAuthClients.$inferSelect

/**
 * Compte Google du centre, dans lequel l'application crée un agenda par
 * ressource (ADR 014).
 *
 * Une connexion au plus par centre. Le jeton de rafraîchissement donne accès
 * aux agendas sans limite de durée : il est chiffré avant d'entrer en base
 * (`src/lib/chiffrement.ts`), et ne quitte jamais le serveur.
 *
 * Supprimée physiquement à la déconnexion, par exception à la décision 6 :
 * c'est un réglage, pas une entité métier, et garder le jeton — même révoqué —
 * garderait un secret sans usage.
 */
export const googleCalendarConnections = mysqlTable(
  'google_calendar_connections',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    /** Compte Google qui a donné l'accès, affiché pour que l'équipe sache où regarder. */
    googleEmail: varchar('google_email', { length: 255 }).notNull(),
    refreshTokenSealed: text('refresh_token_sealed').notNull(),
    connectedBy: char('connected_by', { length: 36 })
      .notNull()
      .references(() => staffMembers.id, { onDelete: 'restrict' }),
    /**
     * Dernière écriture réussie et dernier échec. L'écriture part après la
     * réponse à l'équipe (ADR 014) : c'est ici, et non dans le formulaire de
     * validation, qu'un échec se voit.
     */
    lastSyncedAt: instant('last_synced_at'),
    lastErrorAt: instant('last_error_at'),
    lastError: text('last_error'),
    /**
     * Dernière lecture des agendas reliés (ADR 094), réussie ou non : elle
     * espace les lectures faites à l'ouverture du planning et des formulaires.
     * Son dernier échec, s'il y en a un, est montré dans l'espace des agendas.
     */
    lastReadAt: instant('last_read_at'),
    lastReadErrorAt: instant('last_read_error_at'),
    lastReadError: text('last_read_error'),
    ...timestamps(),
  },
  (table) => [uniqueIndex('google_calendar_connections_tenant_key').on(table.tenantId)],
)

export type GoogleCalendarConnection = typeof googleCalendarConnections.$inferSelect

/**
 * Agenda Google d'une ressource : celui où s'écrivent ses réservations
 * confirmées (ADR 014). Depuis l'ADR 072, un agenda existant du compte, choisi
 * à l'écran, ou un agenda créé par l'application ; plusieurs ressources
 * peuvent partager le même agenda.
 *
 * Supprimé avec la connexion : ces agendas appartiennent à ce compte, un autre
 * compte ne pourrait pas y écrire. Une reconnexion du même compte garde les
 * liaisons.
 */
export const resourceGoogleCalendars = mysqlTable(
  'resource_google_calendars',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    resourceId: char('resource_id', { length: 36 }).notNull(),
    connectionId: char('connection_id', { length: 36 }).notNull(),
    calendarId: varchar('calendar_id', { length: 255 }).notNull(),
    ...timestamps(),
  },
  (table) => [
    // Nommée : le nom généré dépasserait les 64 caractères d'un identifiant
    // MySQL.
    foreignKey({
      name: 'resource_google_calendars_connection_fk',
      columns: [table.connectionId],
      foreignColumns: [googleCalendarConnections.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'resource_google_calendars_resource_fk',
      columns: [table.tenantId, table.resourceId],
      foreignColumns: [resources.tenantId, resources.id],
    }).onDelete('restrict'),
    // Un agenda par ressource : deux agendas recevraient chacun la moitié des
    // écritures, selon l'ordre de lecture.
    uniqueIndex('resource_google_calendars_resource_key').on(table.tenantId, table.resourceId),
  ],
)

export type ResourceGoogleCalendar = typeof resourceGoogleCalendars.$inferSelect

/**
 * Conflits entre l'agenda Google d'une ressource et ses réservations
 * (ADR 094) : un créneau occupé dans Google qui tombe sur une réservation du
 * site. La réservation n'est jamais touchée ; le conflit est montré à
 * l'équipe dans « Aujourd'hui ».
 *
 * L'état de la dernière lecture, pas une histoire : chaque lecture remplace
 * les conflits de la ressource lue, et les lignes résolues sont supprimées —
 * comme la connexion, c'est un reflet de Google, pas une entité métier
 * (exception assumée à la décision 6). Rien de l'événement Google n'y est
 * gardé, seulement la période qui chevauche la réservation.
 */
export const googleCalendarConflicts = mysqlTable(
  'google_calendar_conflicts',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    resourceId: char('resource_id', { length: 36 }).notNull(),
    bookingId: char('booking_id', { length: 36 }).notNull(),
    /** Partie de la réservation occupée dans Google, bornes `[)`. */
    startsAt: instant('starts_at').notNull(),
    endsAt: instant('ends_at').notNull(),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: 'google_calendar_conflicts_booking_fk',
      columns: [table.bookingId],
      foreignColumns: [bookings.id],
    }).onDelete('cascade'),
    index('google_calendar_conflicts_resource_idx').on(table.tenantId, table.resourceId),
    index('google_calendar_conflicts_booking_idx').on(table.tenantId, table.bookingId),
    check('google_calendar_conflicts_period_valid', sql`${table.endsAt} > ${table.startsAt}`),
  ],
)

export type GoogleCalendarConflict = typeof googleCalendarConflicts.$inferSelect

/**
 * En sommeil depuis l'ADR 072 : les réservations s'écrivent dans les agendas
 * Google existants des salles, le lien `.ics` est retiré. La table reste, sans
 * code qui la lise ni l'écrive ; une migration la supprimera.
 *
 * Lien d'agenda d'une ressource (ADR 071) : l'adresse `.ics` à laquelle Google
 * Agenda, Apple Calendrier ou Outlook s'abonnent.
 *
 * Le jeton de l'adresse n'est pas ici : il se recalcule à partir de `id` et
 * d'une clé du serveur (`agenda-ics.ts`). Régénérer remplace la ligne, donc
 * l'identifiant et le jeton ; désactiver la supprime. Un réglage, pas une
 * entité métier : supprimé physiquement, comme la connexion Google
 * (ADR 014).
 */
export const calendarFeeds = mysqlTable(
  'calendar_feeds',
  {
    id: primaryKeyId(),
    tenantId: tenantId(),
    resourceId: char('resource_id', { length: 36 }).notNull(),
    createdBy: char('created_by', { length: 36 })
      .notNull()
      .references(() => staffMembers.id, { onDelete: 'restrict' }),
    /** Dernière lecture du lien par une application d'agenda : l'abonnement marche. */
    lastFetchedAt: instant('last_fetched_at'),
    ...timestamps(),
  },
  (table) => [
    foreignKey({
      name: 'calendar_feeds_resource_fk',
      columns: [table.tenantId, table.resourceId],
      foreignColumns: [resources.tenantId, resources.id],
    }).onDelete('restrict'),
    // Un lien par ressource : deux liens actifs seraient deux portes à fermer.
    uniqueIndex('calendar_feeds_resource_key').on(table.tenantId, table.resourceId),
  ],
)

export type CalendarFeed = typeof calendarFeeds.$inferSelect
