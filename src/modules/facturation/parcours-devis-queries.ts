import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'

import { maintenant } from '../../db/columns.ts'
import { DB_PROPOSAL_ACCEPTANCE_REFUSED, DB_PROPOSAL_REFUSED, DB_PROPOSAL_REMITTANCE_REFUSED } from '../../db/errors.ts'
import { withTenant, type Transaction } from '../../db/index.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { inClientSpace, type ClientAccount } from '../clients/comptes.ts'
import { dbRefusalMessage } from '../contrats/erreurs.ts'
import { cancelOptionsInTransaction, confirmOptionsInTransaction } from '../reservations/options-cascade.ts'
import { bookings, type BookingStatus } from '../reservations/schema.ts'
import { resources } from '../ressources/schema.ts'
import { awaitingClient, canPrevalidate, visibleToClient } from './parcours-devis.ts'
import { proposalLines, proposals, type ProposalLine, type ProposalProduct, type ProposalStatus } from './schema-devis.ts'

/**
 * Parcours devis (ADR 089) : prévalidation par l'accueil, devis de l'espace
 * client, acceptation, issue passée à Dolibarr. Les règles sont dans
 * `parcours-devis.ts` (pures) et `53-acceptation-devis.sql` (`CA031`).
 */

/** Refus d'une règle du devis par la base (`CA016`, `CA031`), en message. */
function refusalMessage(error: unknown): string | undefined {
  return dbRefusalMessage(error, [DB_PROPOSAL_REFUSED, DB_PROPOSAL_ACCEPTANCE_REFUSED, DB_PROPOSAL_REMITTANCE_REFUSED])
}

const lineCount = (tx: Transaction, tenantId: string, proposalId: string) =>
  tx
    .select({ count: sql<number>`count(*)` })
    .from(proposalLines)
    .where(and(eq(proposalLines.tenantId, tenantId), eq(proposalLines.proposalId, proposalId), isNull(proposalLines.deletedAt)))

export type PrevalidationResult =
  | { result: 'ok'; status: ProposalStatus; bookingId: string | null }
  | { result: 'refuse'; message: string }

/**
 * L'accueil prévalide : le devis est remis au client. Il paraît dans son
 * espace (et part par courriel) dès qu'il est dans Dolibarr — tout de suite
 * s'il y est déjà, au prochain envoi sinon.
 */
export async function prevalidateProposal(proposalId: string, staffId: string): Promise<PrevalidationResult> {
  const tenantId = currentTenantId()
  try {
    return await withTenant(tenantId, async (tx) => {
      const [current] = await tx
        .select({ status: proposals.status, prevalidatedAt: proposals.prevalidatedAt, bookingId: proposals.bookingId })
        .from(proposals)
        .where(and(eq(proposals.tenantId, tenantId), eq(proposals.id, proposalId)))
        .for('update')
      if (!current) return { result: 'refuse' as const, message: 'Devis introuvable.' }
      const [{ count }] = await lineCount(tx, tenantId, proposalId)
      if (!canPrevalidate({ ...current, lineCount: Number(count) })) {
        return {
          result: 'refuse' as const,
          message: current.prevalidatedAt
            ? 'Ce devis est déjà prévalidé.'
            : current.status === 'draft'
              ? 'Complétez et validez le devis avant de le remettre au client.'
              : 'Ce devis n’est plus ouvert.',
        }
      }
      await tx
        .update(proposals)
        .set({ prevalidatedByStaffId: staffId })
        .where(and(eq(proposals.tenantId, tenantId), eq(proposals.id, proposalId)))
      return { result: 'ok' as const, status: current.status, bookingId: current.bookingId }
    })
  } catch (error) {
    const message = refusalMessage(error)
    if (message) return { result: 'refuse', message }
    throw error
  }
}

export type RemittanceResult = { result: 'ok'; bookingId: string | null } | { result: 'refuse'; message: string }

/**
 * Remettre au client sans attendre le CRM (ADR 106) : le devis prévalidé,
 * encore « prêt », paraît dans l'espace client ; il garde sa place dans la
 * file vers le CRM. Qui et quand sont posés ici (date de la base, `CA047`).
 */
export async function remitProposalWithoutCrm(proposalId: string, staffId: string): Promise<RemittanceResult> {
  const tenantId = currentTenantId()
  try {
    return await withTenant(tenantId, async (tx) => {
      const [current] = await tx
        .select({
          status: proposals.status,
          prevalidatedAt: proposals.prevalidatedAt,
          remittedAt: proposals.remittedAt,
          clientId: proposals.clientId,
          bookingId: proposals.bookingId,
        })
        .from(proposals)
        .where(and(eq(proposals.tenantId, tenantId), eq(proposals.id, proposalId)))
        .for('update')
      if (!current) return { result: 'refuse' as const, message: 'Devis introuvable.' }
      if (current.remittedAt) return { result: 'refuse' as const, message: 'Ce devis est déjà remis au client.' }
      if (current.status !== 'ready') {
        return {
          result: 'refuse' as const,
          message:
            current.status === 'sent'
              ? 'Ce devis est déjà dans le CRM : il est remis au client par la prévalidation.'
              : 'Ce devis n’est pas prêt : validez-le et prévalidez-le d’abord.',
        }
      }
      if (!current.prevalidatedAt) return { result: 'refuse' as const, message: 'Prévalidez le devis avant de le remettre au client.' }
      if (!current.clientId) {
        return {
          result: 'refuse' as const,
          message: 'Ce demandeur n’a pas d’espace client : le devis ne peut lui être remis que par le CRM.',
        }
      }
      await tx
        .update(proposals)
        .set({ remittedByStaffId: staffId })
        .where(and(eq(proposals.tenantId, tenantId), eq(proposals.id, proposalId)))
      return { result: 'ok' as const, bookingId: current.bookingId }
    })
  } catch (error) {
    const message = refusalMessage(error)
    if (message) return { result: 'refuse', message }
    throw error
  }
}

/**
 * L'issue du devis s'applique à sa demande, dans la transaction qui la pose :
 * signé, la réservation en attente est confirmée avec son matériel (service
 * ouvert) ; refusé, elle est annulée et le créneau libéré. Rend les
 * réservations changées, pour l'agenda Google après la réponse.
 */
export async function applyOutcomeToBooking(
  tx: Transaction,
  bookingId: string | null,
  outcome: 'accepted' | 'refused',
): Promise<string[]> {
  if (!bookingId) return []
  const tenantId = currentTenantId()
  const [booking] = await tx
    .select({ status: bookings.status })
    .from(bookings)
    .where(and(eq(bookings.tenantId, tenantId), eq(bookings.id, bookingId)))
    .for('update')
  if (booking?.status !== 'pending') return []
  if (outcome === 'accepted') {
    await tx
      .update(bookings)
      .set({ status: 'confirmed', confirmedByStaffId: null })
      .where(and(eq(bookings.tenantId, tenantId), eq(bookings.id, bookingId), eq(bookings.status, 'pending')))
    const options = await confirmOptionsInTransaction(tx, bookingId, null)
    return [bookingId, ...options.map((option) => option.id)]
  }
  const cancellation = { cancelledAt: maintenant(), cancellationReason: 'Devis refusé.' }
  const options = await cancelOptionsInTransaction(tx, [bookingId], cancellation)
  await tx
    .update(bookings)
    .set({ status: 'cancelled', ...cancellation })
    .where(and(eq(bookings.tenantId, tenantId), eq(bookings.id, bookingId), eq(bookings.status, 'pending')))
  return [bookingId, ...options.map((option) => option.id)]
}

// --- Espace client -----------------------------------------------------------

export type PortalProposal = {
  id: string
  number: string
  product: ProposalProduct
  status: ProposalStatus
  prevalidatedAt: Date | null
  remittedAt: Date | null
  clientId: string | null
  createdAt: Date
  outcomeAt: Date | null
  acceptedByName: string | null
  currency: string
  bookingId: string | null
  bookingStartsAt: Date | null
  bookingEndsAt: Date | null
  bookingStatus: BookingStatus | null
  resourceName: string | null
  requesterCompany: string | null
}

const portalColumns = {
  id: proposals.id,
  number: proposals.number,
  product: proposals.product,
  status: proposals.status,
  prevalidatedAt: proposals.prevalidatedAt,
  remittedAt: proposals.remittedAt,
  clientId: proposals.clientId,
  createdAt: proposals.createdAt,
  outcomeAt: proposals.outcomeAt,
  acceptedByName: proposals.acceptedByName,
  currency: proposals.currency,
  bookingId: proposals.bookingId,
  bookingStartsAt: bookings.startsAt,
  bookingEndsAt: bookings.endsAt,
  bookingStatus: bookings.status,
  resourceName: resources.name,
  requesterCompany: proposals.requesterCompany,
}

/**
 * Devis remis aux entreprises du compte, les plus récents d'abord. Le filtre
 * sur `client_id` est obligatoire : la base ne filtre pas les lectures sous
 * `inClientSpace` (ADR 019). Un devis non prévalidé, ou pas encore dans
 * Dolibarr, n'y figure pas (`visibleToClient`).
 */
export async function listPortalProposals(
  accounts: readonly Pick<ClientAccount, 'clientId'>[],
): Promise<(PortalProposal & { lines: ProposalLine[] })[]> {
  if (accounts.length === 0) return []
  const tenantId = currentTenantId()
  return inClientSpace(accounts, async (tx) => {
    const rows = await tx
      .select(portalColumns)
      .from(proposals)
      .leftJoin(bookings, and(eq(bookings.tenantId, proposals.tenantId), eq(bookings.id, proposals.bookingId)))
      .leftJoin(resources, and(eq(resources.tenantId, bookings.tenantId), eq(resources.id, bookings.resourceId)))
      .where(
        and(
          eq(proposals.tenantId, tenantId),
          inArray(
            proposals.clientId,
            accounts.map((account) => account.clientId),
          ),
          isNotNull(proposals.prevalidatedAt),
          // Remis sans attendre le CRM : encore « prêt » (ADR 106).
          or(
            inArray(proposals.status, ['sent', 'accepted', 'refused']),
            and(eq(proposals.status, 'ready'), isNotNull(proposals.remittedAt)),
          ),
        ),
      )
      .orderBy(desc(proposals.createdAt))
      .limit(100)
    const visible = rows.filter(visibleToClient)
    if (visible.length === 0) return []
    const lines = await tx
      .select()
      .from(proposalLines)
      .where(
        and(
          eq(proposalLines.tenantId, tenantId),
          inArray(
            proposalLines.proposalId,
            visible.map((row) => row.id),
          ),
          isNull(proposalLines.deletedAt),
        ),
      )
      .orderBy(asc(proposalLines.position))
    return visible.map((row) => ({ ...row, lines: lines.filter((line) => line.proposalId === row.id) }))
  })
}

export async function findPortalProposal(
  accounts: readonly Pick<ClientAccount, 'clientId'>[],
  proposalId: string,
): Promise<(PortalProposal & { lines: ProposalLine[] }) | undefined> {
  const all = await listPortalProposals(accounts)
  return all.find((proposal) => proposal.id === proposalId)
}

/** Devis remis, encore à accepter : la pastille de « Devis » et l'accueil de l'espace. */
export function proposalsToAccept<T extends { status: ProposalStatus; prevalidatedAt: Date | null; remittedAt?: Date | null }>(
  rows: readonly T[],
): T[] {
  return rows.filter(awaitingClient)
}

export type ClientAcceptanceResult =
  | { result: 'ok'; bookingIds: string[] }
  | { result: 'refuse'; message: string }

/**
 * Le client accepte son devis (ADR 089) : le devis passe « signé » avec la
 * personne et le nom écrits, horodaté par la base, et la demande est
 * confirmée dans la même transaction.
 *
 * L'appartenance est vérifiée ici, sur les entreprises du compte (la lecture
 * passe par `findPortalProposal`) ; l'écriture se fait hors portée client,
 * comme l'issue venue de Dolibarr, parce que la confirmation de la
 * réservation n'est pas une écriture que l'espace client peut faire seul
 * (`CA015`). La base tient le reste (`CA031`).
 */
export async function acceptProposalAsClient(input: {
  accounts: readonly ClientAccount[]
  proposalId: string
  name: string
}): Promise<ClientAcceptanceResult> {
  const proposal = await findPortalProposal(input.accounts, input.proposalId)
  const account = input.accounts.find((candidate) => candidate.clientId === proposal?.clientId)
  if (!proposal || !account) return { result: 'refuse', message: 'Devis introuvable.' }
  const tenantId = currentTenantId()
  try {
    return await withTenant(tenantId, async (tx) => {
      const [current] = await tx
        .select({
          status: proposals.status,
          bookingId: proposals.bookingId,
          prevalidatedAt: proposals.prevalidatedAt,
          remittedAt: proposals.remittedAt,
        })
        .from(proposals)
        .where(and(eq(proposals.tenantId, tenantId), eq(proposals.id, proposal.id)))
        .for('update')
      // Envoyé par le CRM, ou remis sans lui (ADR 106) : il entrera dans le CRM déjà signé.
      if (!current || !awaitingClient(current)) {
        return { result: 'refuse' as const, message: 'Ce devis n’est plus à accepter.' }
      }
      await tx
        .update(proposals)
        .set({ status: 'accepted', acceptedByMemberId: account.memberId, acceptedByName: input.name.trim() })
        .where(and(eq(proposals.tenantId, tenantId), eq(proposals.id, proposal.id)))
      const bookingIds = await applyOutcomeToBooking(tx, current.bookingId, 'accepted')
      return { result: 'ok' as const, bookingIds }
    })
  } catch (error) {
    const message = refusalMessage(error)
    if (message) return { result: 'refuse', message }
    throw error
  }
}

// --- Dolibarr ----------------------------------------------------------------

export type OutcomeToPush = {
  id: string
  number: string
  status: 'accepted' | 'refused'
  dolibarrId: string
  outcomeAt: Date | null
  acceptedByName: string | null
}

/** Issues pas encore passées à Dolibarr : devis signés ou refusés qu'il connaît. */
export async function listOutcomesToPush(limit = 25): Promise<OutcomeToPush[]> {
  const tenantId = currentTenantId()
  const rows = await withTenant(tenantId, (tx) =>
    tx
      .select({
        id: proposals.id,
        number: proposals.number,
        status: proposals.status,
        dolibarrId: proposals.dolibarrId,
        outcomeAt: proposals.outcomeAt,
        acceptedByName: proposals.acceptedByName,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.tenantId, tenantId),
          inArray(proposals.status, ['accepted', 'refused']),
          isNotNull(proposals.dolibarrId),
          isNull(proposals.outcomePushedAt),
        ),
      )
      .orderBy(asc(proposals.outcomeAt))
      .limit(limit),
  )
  return rows.flatMap((row) =>
    row.dolibarrId && (row.status === 'accepted' || row.status === 'refused')
      ? [{ ...row, status: row.status, dolibarrId: row.dolibarrId }]
      : [],
  )
}

/** L'issue est dans Dolibarr : ne plus la renvoyer. La date est posée par la base. */
export async function markOutcomePushed(proposalId: string): Promise<void> {
  const tenantId = currentTenantId()
  await withTenant(tenantId, (tx) =>
    tx
      .update(proposals)
      .set({ outcomePushedAt: maintenant() })
      .where(and(eq(proposals.tenantId, tenantId), eq(proposals.id, proposalId), isNull(proposals.outcomePushedAt))),
  )
}

/** Devis remis au client, en attente de son accord, que Dolibarr connaît : leur issue peut y avoir été posée. */
export async function listRemittedInDolibarr(limit = 25): Promise<{ id: string; number: string; dolibarrId: string }[]> {
  const tenantId = currentTenantId()
  const rows = await withTenant(tenantId, (tx) =>
    tx
      .select({ id: proposals.id, number: proposals.number, dolibarrId: proposals.dolibarrId })
      .from(proposals)
      .where(and(eq(proposals.tenantId, tenantId), eq(proposals.status, 'sent'), isNotNull(proposals.dolibarrId)))
      .orderBy(asc(proposals.sentAt))
      .limit(limit),
  )
  return rows.flatMap((row) => (row.dolibarrId ? [{ ...row, dolibarrId: row.dolibarrId }] : []))
}
