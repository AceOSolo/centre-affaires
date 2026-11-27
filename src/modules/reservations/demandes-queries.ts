import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/mysql-core'

import { withTenant } from '../../db/index.ts'
import { staffMembers } from '../../db/staff.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { clientMembers, clients } from '../clients/schema.ts'
import { resources, type ResourceType } from '../ressources/schema.ts'
import { notPendingOption, type BookingWithResource } from './queries.ts'
import { bookings } from './schema.ts'

/**
 * File des demandes à valider (« Demandes », ADR 005), toutes origines : la
 * page publique et l'espace client (ADR 036). Chaque demande dit son canal,
 * son entreprise, et — depuis l'espace client — la personne qui l'a faite.
 */
export type PendingRequest = BookingWithResource & {
  clientName: string | null
  /** Personne de l'entreprise qui a réservé depuis son espace. */
  bookedBy: { name: string | null; email: string } | null
}

/**
 * Demandes en attente de validation, la plus proche d'abord ; limitées aux
 * types de ressource d'un produit quand `types` est donné (ADR 046). La
 * lecture porte son filtre `tenant_id` (décision 1). Le matériel en option
 * d'une demande en attente n'en est pas une de plus : il figure sur sa carte
 * (ADR 062). Une demande dont l'accueil a prévalidé le devis attend le client,
 * plus l'accueil (ADR 089) : elle quitte la file et la cloche.
 */
export async function listPendingRequests(types?: readonly ResourceType[]): Promise<PendingRequest[]> {
  const tenantId = currentTenantId()
  const rows = await withTenant(tenantId, (tx) =>
    tx
      .select({
        booking: bookings,
        resource: resources,
        clientName: clients.name,
        memberName: clientMembers.fullName,
        memberEmail: clientMembers.email,
      })
      .from(bookings)
      .innerJoin(resources, and(eq(resources.tenantId, bookings.tenantId), eq(resources.id, bookings.resourceId)))
      .leftJoin(clients, and(eq(clients.tenantId, bookings.tenantId), eq(clients.id, bookings.clientId)))
      .leftJoin(
        clientMembers,
        and(
          eq(clientMembers.tenantId, bookings.tenantId),
          eq(clientMembers.clientId, bookings.clientId),
          eq(clientMembers.id, bookings.bookedByMemberId),
        ),
      )
      .where(
        and(
          eq(bookings.tenantId, tenantId),
          eq(bookings.status, 'pending'),
          isNull(resources.deletedAt),
          types ? inArray(resources.resourceType, [...types]) : undefined,
          notPendingOption(),
          sql`not exists (select 1 from proposals as remitted where remitted.tenant_id = ${bookings.tenantId} and remitted.booking_id = ${bookings.id} and remitted.status <> 'cancelled' and remitted.prevalidated_at is not null)`,
        ),
      )
      .orderBy(asc(bookings.startsAt)),
  )
  return rows.map(({ booking, resource, clientName, memberName, memberEmail }) => ({
    ...booking,
    resource,
    clientName,
    bookedBy: memberEmail ? { name: memberName, email: memberEmail } : null,
  }))
}

/** Qui a fait, confirmé et annulé une réservation (ADR 036, 041), pour la fiche du back-office. */
export type BookingAuthors = {
  bookedBy: string | null
  /** Le membre de l'équipe qui a accepté la demande. */
  confirmedByStaff: string | null
  cancelledByMember: string | null
  cancelledByStaff: string | null
}

const bookedBy = alias(clientMembers, 'booked_by_members')
const cancelledByMember = alias(clientMembers, 'cancelled_by_members')
const confirmedBy = alias(staffMembers, 'confirmed_by_staff')

/** Noms (ou adresses) des auteurs ; tout à `null` pour une réservation sans trace. */
export async function findBookingAuthors(id: string): Promise<BookingAuthors> {
  const [row] = await withTenant(currentTenantId(), (tx) =>
    tx
      .select({
        bookedBy: sql<string | null>`coalesce(${bookedBy.fullName}, ${bookedBy.email})`,
        confirmedByStaff: sql<string | null>`coalesce(${confirmedBy.fullName}, ${confirmedBy.email})`,
        cancelledByMember: sql<string | null>`coalesce(${cancelledByMember.fullName}, ${cancelledByMember.email})`,
        cancelledByStaff: sql<string | null>`coalesce(${staffMembers.fullName}, ${staffMembers.email})`,
      })
      .from(bookings)
      .leftJoin(bookedBy, eq(bookedBy.id, bookings.bookedByMemberId))
      .leftJoin(confirmedBy, eq(confirmedBy.id, bookings.confirmedByStaffId))
      .leftJoin(cancelledByMember, eq(cancelledByMember.id, bookings.cancelledByMemberId))
      .leftJoin(staffMembers, eq(staffMembers.id, bookings.cancelledByStaffId))
      .where(eq(bookings.id, id))
      .limit(1),
  )
  return row ?? { bookedBy: null, confirmedByStaff: null, cancelledByMember: null, cancelledByStaff: null }
}
