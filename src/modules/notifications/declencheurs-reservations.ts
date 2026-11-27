import { and, eq, isNull } from 'drizzle-orm'

import { withTenant } from '../../db/index.ts'
import { appUrl } from '../../lib/courriel.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { clientMembers, clients } from '../clients/schema.ts'
import { frozenQuoteDisplay } from '../facturation/devis.ts'
import { proposals } from '../facturation/schema-devis.ts'
import { formatCents } from '../facturation/tarifs.ts'
import { answersForDisplay, DOMICILIATION_KEYS, type Answers } from '../reservations/questionnaires.ts'
import { bookings } from '../reservations/schema.ts'
import { resources } from '../ressources/schema.ts'
import { alertAddresses, alertTypeOfResource } from './alertes.ts'
import { centreTimeZone, formatSlot, personName } from './faits.ts'
import { notify, type NotificationOutcome, type NotificationRequest, type NotifyOptions } from './moteur.ts'
import type { NotificationEvent } from './schema.ts'

/**
 * Déclencheurs des réservations (ADR 005, ADR 036, ADR 038). Chacun relit la
 * réservation et ne prévient que si elle est dans l'état que l'événement
 * annonce : un double clic, une action rejouée ou un état changé entre-temps
 * ne font pas partir un message faux. Ne lèvent jamais.
 *
 * Une demande anonyme de la page publique, sans entreprise, ne donne pas de
 * message au client : le journal exige l'entreprise d'un message au client,
 * et l'équipe répond elle-même au demandeur (ADR 005).
 */

async function guarded(
  label: string,
  run: () => Promise<NotificationOutcome | null>,
): Promise<NotificationOutcome | null> {
  try {
    return await run()
  } catch (error) {
    console.error(`Notification impossible : ${label}`, error)
    return null
  }
}

async function loadBooking(bookingId: string, options: NotifyOptions) {
  const tenantId = options.tenantId ?? currentTenantId()
  return withTenant(
    tenantId,
    async (tx) => {
      const [row] = await tx
        .select({
          booking: bookings,
          resourceName: resources.name,
          resourceType: resources.resourceType,
          clientName: clients.name,
        })
        .from(bookings)
        .innerJoin(resources, eq(resources.id, bookings.resourceId))
        .leftJoin(clients, eq(clients.id, bookings.clientId))
        .where(eq(bookings.id, bookingId))
      if (!row) return undefined

      // Qui prévenir : la personne qui a réservé depuis son espace ; sinon le
      // demandeur de la page publique — avec ses préférences s'il a un accès
      // de l'entreprise ; sinon toutes les personnes de l'entreprise.
      const { booking } = row
      let recipients: NotificationRequest['recipients']
      let bookedBy: { fullName: string | null; email: string } | undefined
      if (booking.clientId && booking.bookedByMemberId) {
        const [member] = await tx
          .select({ fullName: clientMembers.fullName, email: clientMembers.email, deletedAt: clientMembers.deletedAt })
          .from(clientMembers)
          .where(eq(clientMembers.id, booking.bookedByMemberId))
        bookedBy = member
        // Un accès retiré depuis : l'entreprise reste prévenue.
        if (member && !member.deletedAt) recipients = { memberIds: [booking.bookedByMemberId] }
      } else if (booking.clientId && booking.requesterEmail) {
        const email = booking.requesterEmail.trim().toLowerCase()
        const [member] = await tx
          .select({ id: clientMembers.id })
          .from(clientMembers)
          .where(
            and(
              eq(clientMembers.clientId, booking.clientId),
              eq(clientMembers.email, email),
              isNull(clientMembers.deletedAt),
            ),
          )
        recipients = { addresses: [{ email, memberId: member?.id ?? null }] }
      }
      return { ...row, recipients, bookedBy, timeZone: await centreTimeZone(tx, tenantId) }
    },
    options.database,
  )
}

type LoadedBooking = NonNullable<Awaited<ReturnType<typeof loadBooking>>>

function amount(booking: LoadedBooking['booking']): string | null {
  const quote = frozenQuoteDisplay(booking)
  return quote ? `${formatCents(quote.totalCents, quote.currency)} TTC` : null
}

function bookingValues(loaded: LoadedBooking) {
  const { booking } = loaded
  return {
    client: loaded.clientName,
    ressource: loaded.resourceName,
    creneau: formatSlot(booking.startsAt, booking.endsAt, loaded.timeZone),
    montant: amount(booking),
    motif: booking.cancellationReason,
    lien: appUrl('/compte/reservations'),
  }
}

/** Message au client sur une réservation de son entreprise, dans l'état attendu. */
function notifyClient(
  event: NotificationEvent,
  expected: 'confirmed' | 'cancelled',
  bookingId: string,
  options: NotifyOptions,
) {
  return guarded(event, async () => {
    const loaded = await loadBooking(bookingId, options)
    if (!loaded || loaded.booking.kind !== 'booking' || !loaded.booking.clientId) return null
    if (loaded.booking.status !== expected) return null
    return notify(
      {
        event,
        clientId: loaded.booking.clientId,
        related: { type: 'booking', id: loaded.booking.id },
        recipients: loaded.recipients,
        values: bookingValues(loaded),
      },
      options,
    )
  })
}

/**
 * Demande de réservation déposée — page publique, ou espace client sur une
 * ressource « accord de l'accueil » (ADR 036) : à l'adresse du centre. Elle
 * attend dans « Demandes », que la cloche compte (ADR 070).
 */
export function notifyBookingRequestSubmitted(bookingId: string, options: NotifyOptions = {}) {
  return guarded('demande de réservation déposée', async () => {
    const loaded = await loadBooking(bookingId, options)
    if (!loaded || loaded.booking.kind !== 'booking' || loaded.booking.status !== 'pending') return null
    const { booking } = loaded
    // Aux membres de l'équipe réglés pour ce produit (ADR 090).
    const type = alertTypeOfResource(loaded.resourceType)
    return notify(
      {
        event: 'booking_request_submitted',
        clientId: booking.clientId,
        related: { type: 'booking', id: booking.id },
        recipients: await alertAddresses(options.tenantId ?? currentTenantId(), type, options),
        values: {
          ...bookingValues(loaded),
          demandeur:
            personName(loaded.bookedBy?.fullName, loaded.bookedBy?.email) ??
            personName(booking.requesterName, booking.requesterEmail) ??
            loaded.clientName ??
            'Un visiteur',
          motif: null,
          // La demande elle-même, dans « Demandes » de son rayon.
          lien: appUrl(`/demandes?produit=${type}#demande-${booking.id}`),
        },
      },
      options,
    )
  })
}

/**
 * Demande de domiciliation déposée sur la page publique (ADR 043) : pas de
 * réservation, un devis brouillon que l'accueil relit. À l'adresse du centre,
 * tant que le devis attend : un devis déjà validé ou annulé, ou saisi par
 * l'équipe elle-même, ne prévient pas. Il attend dans « Demandes », que la
 * cloche compte (ADR 070).
 */
export function notifyDomiciliationRequestSubmitted(proposalId: string, options: NotifyOptions = {}) {
  return guarded('demande de domiciliation déposée', async () => {
    const tenantId = options.tenantId ?? currentTenantId()
    const [row] = await withTenant(
      tenantId,
      (tx) =>
        tx
          .select({ proposal: proposals, clientName: clients.name })
          .from(proposals)
          .leftJoin(clients, and(eq(clients.tenantId, proposals.tenantId), eq(clients.id, proposals.clientId)))
          .where(and(eq(proposals.tenantId, tenantId), eq(proposals.id, proposalId))),
      options.database,
    )
    if (!row) return null
    const { proposal } = row
    if (proposal.product !== 'domiciliation' || proposal.status !== 'draft' || proposal.channel === 'staff') return null
    // La raison sociale (ou le nom du projet) a sa variable : elle n'est pas
    // répétée dans les réponses, lues telles que le demandeur les a vues (ADR 074).
    const named = new Set<string>([DOMICILIATION_KEYS.companyName, DOMICILIATION_KEYS.projectName])
    const reponses = answersForDisplay({ ...proposal, answers: proposal.answers as Answers })
      .filter(({ name }) => !named.has(name))
      .map(({ label, value }) => `${label.replace(/\s*\?$/, '')} : ${value}`)
      .join('\n')
    return notify(
      {
        event: 'domiciliation_request_submitted',
        clientId: proposal.clientId,
        related: { type: 'proposal', id: proposal.id },
        recipients: await alertAddresses(tenantId, 'domiciliation', options),
        values: {
          client: row.clientName,
          demandeur: personName(proposal.requesterName, proposal.requesterEmail) ?? row.clientName ?? 'Un visiteur',
          societe: proposal.requesterCompany ?? row.clientName,
          courriel: proposal.requesterEmail,
          telephone: proposal.requesterPhone,
          reponses,
          message: proposal.message,
          numero: proposal.number,
          lien: appUrl(`/devis/${proposal.id}`),
        },
      },
      options,
    )
  })
}

/** Demande validée par l'équipe (`/demandes`). */
export function notifyBookingRequestAccepted(bookingId: string, options: NotifyOptions = {}) {
  return notifyClient('booking_request_accepted', 'confirmed', bookingId, options)
}

/** Demande refusée par l'équipe : le motif saisi accompagne le message. */
export function notifyBookingRequestRefused(bookingId: string, options: NotifyOptions = {}) {
  return notifyClient('booking_request_refused', 'cancelled', bookingId, options)
}

/**
 * Réservation enregistrée confirmée pour une entreprise : par l'équipe, ou
 * depuis l'espace client sur une ressource « confirmation immédiate ».
 */
export function notifyBookingConfirmed(bookingId: string, options: NotifyOptions = {}) {
  return notifyClient('booking_confirmed', 'confirmed', bookingId, options)
}

/** Réservation d'une entreprise annulée par l'équipe. */
export function notifyBookingCancelled(bookingId: string, options: NotifyOptions = {}) {
  return notifyClient('booking_cancelled', 'cancelled', bookingId, options)
}
