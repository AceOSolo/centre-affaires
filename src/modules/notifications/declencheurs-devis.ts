import { and, asc, eq, isNull } from 'drizzle-orm'

import { withTenant } from '../../db/index.ts'
import { appUrl } from '../../lib/courriel.ts'
import { formatLongDate } from '../../lib/dates.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { clientMembers, clients } from '../clients/schema.ts'
import { proposalValidUntil, remittanceNoticeDue } from '../facturation/parcours-devis.ts'
import { describeSlot, proposalTotals } from '../facturation/propositions.ts'
import { proposalLines, proposals } from '../facturation/schema-devis.ts'
import { formatCents } from '../facturation/tarifs.ts'
import { bookings } from '../reservations/schema.ts'
import { resources } from '../ressources/schema.ts'
import { alertAddresses, alertTypeOfResource } from './alertes.ts'
import { centreTimeZone } from './faits.ts'
import { notify, type NotificationOutcome, type NotificationRequest, type NotifyOptions } from './moteur.ts'

/**
 * Déclencheurs du parcours devis (ADR 089). Chacun relit le devis et ne
 * prévient que s'il est dans l'état annoncé ; ne lèvent jamais.
 */

async function guarded(label: string, run: () => Promise<NotificationOutcome | null>): Promise<NotificationOutcome | null> {
  try {
    return await run()
  } catch (error) {
    console.error(`Notification impossible : ${label}`, error)
    return null
  }
}

async function loadProposal(proposalId: string, options: NotifyOptions) {
  const tenantId = options.tenantId ?? currentTenantId()
  return withTenant(
    tenantId,
    async (tx) => {
      const [row] = await tx
        .select({
          proposal: proposals,
          clientName: clients.name,
          booking: { startsAt: bookings.startsAt, endsAt: bookings.endsAt, bookedByMemberId: bookings.bookedByMemberId },
          resourceName: resources.name,
          resourceType: resources.resourceType,
        })
        .from(proposals)
        .leftJoin(clients, and(eq(clients.tenantId, proposals.tenantId), eq(clients.id, proposals.clientId)))
        .leftJoin(bookings, and(eq(bookings.tenantId, proposals.tenantId), eq(bookings.id, proposals.bookingId)))
        .leftJoin(resources, and(eq(resources.tenantId, bookings.tenantId), eq(resources.id, bookings.resourceId)))
        .where(and(eq(proposals.tenantId, tenantId), eq(proposals.id, proposalId)))
      if (!row) return undefined
      const lines = await tx
        .select()
        .from(proposalLines)
        .where(and(eq(proposalLines.tenantId, tenantId), eq(proposalLines.proposalId, proposalId), isNull(proposalLines.deletedAt)))
        .orderBy(asc(proposalLines.position))

      // Qui prévenir : la personne qui a fait la demande depuis son espace,
      // sinon l'adresse du demandeur, sinon toute l'entreprise.
      let recipients: NotificationRequest['recipients']
      const { proposal } = row
      if (row.booking?.bookedByMemberId) {
        recipients = { memberIds: [row.booking.bookedByMemberId] }
      } else if (proposal.clientId && proposal.requesterEmail) {
        const email = proposal.requesterEmail.trim().toLowerCase()
        const [member] = await tx
          .select({ id: clientMembers.id })
          .from(clientMembers)
          .where(and(eq(clientMembers.clientId, proposal.clientId), eq(clientMembers.email, email), isNull(clientMembers.deletedAt)))
        recipients = { addresses: [{ email, memberId: member?.id ?? null }] }
      }
      return { ...row, lines, recipients, timeZone: await centreTimeZone(tx, tenantId) }
    },
    options.database,
  )
}

type Loaded = NonNullable<Awaited<ReturnType<typeof loadProposal>>>

function proposalValues(loaded: Loaded) {
  const { proposal, booking } = loaded
  const totals = proposalTotals(loaded.lines)
  const objet =
    booking?.startsAt && booking.endsAt
      ? `${loaded.resourceName ?? 'Réservation'}, ${describeSlot(booking.startsAt, booking.endsAt, loaded.timeZone)}`
      : proposal.product === 'domiciliation'
        ? `domiciliation${proposal.requesterCompany ? ` de ${proposal.requesterCompany}` : ''}`
        : 'votre demande'
  return {
    client: loaded.clientName,
    numero: proposal.number,
    objet,
    montant: `${formatCents(totals.totalCents, proposal.currency)} TTC`,
    validite: formatLongDate(proposalValidUntil(proposal.createdAt, loaded.timeZone), loaded.timeZone),
  }
}

/**
 * Devis remis au client : prévalidé par l'accueil et dans Dolibarr. Appelé à
 * la prévalidation d'un devis déjà transmis, et à la transmission d'un devis
 * déjà prévalidé : l'un des deux, une fois. Ou remis sans attendre le CRM
 * (ADR 106) : le courriel part à la remise, pas une seconde fois à l'arrivée
 * dans le CRM.
 */
export function notifyProposalRemitted(proposalId: string, options: NotifyOptions = {}) {
  return guarded('devis remis au client', async () => {
    const loaded = await loadProposal(proposalId, options)
    // Une fois : à la remise sans le CRM, ou à l'arrivée dans le CRM d'un devis pas encore remis (ADR 106).
    if (!loaded || !remittanceNoticeDue(loaded.proposal)) return null
    return notify(
      {
        event: 'proposal_remitted',
        clientId: loaded.proposal.clientId,
        related: { type: 'proposal', id: loaded.proposal.id },
        recipients: loaded.recipients,
        values: { ...proposalValues(loaded), lien: appUrl(`/compte/devis/${loaded.proposal.id}`) },
      },
      options,
    )
  })
}

/**
 * Devis accepté par le client dans son espace : à l'accueil, aux membres
 * réglés pour les demandes de son produit (Réglages > Alertes des demandes,
 * ADR 090).
 */
export function notifyProposalAccepted(proposalId: string, options: NotifyOptions = {}) {
  return guarded('devis accepté par le client', async () => {
    const loaded = await loadProposal(proposalId, options)
    if (!loaded || loaded.proposal.status !== 'accepted' || !loaded.proposal.acceptedByName) return null
    const alertType = loaded.resourceType ? alertTypeOfResource(loaded.resourceType) : 'domiciliation'
    return notify(
      {
        event: 'proposal_accepted',
        clientId: loaded.proposal.clientId,
        related: { type: 'proposal', id: loaded.proposal.id },
        recipients: await alertAddresses(options.tenantId ?? currentTenantId(), alertType, options),
        values: {
          ...proposalValues(loaded),
          signataire: loaded.proposal.acceptedByName,
          lien: appUrl(`/devis/${loaded.proposal.id}`),
        },
      },
      options,
    )
  })
}
