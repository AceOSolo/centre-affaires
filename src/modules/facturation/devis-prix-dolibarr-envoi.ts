import { and, eq, gt, isNull, ne, notExists, sql } from 'drizzle-orm'

import { withTenant } from '../../db/index.ts'
import { tenants } from '../../db/tenants.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import type { DolibarrClient } from '../crm/dolibarr-api.ts'
import { DolibarrApiError, resolveProductId } from '../crm/dolibarr-api.ts'
import { bookings } from '../reservations/schema.ts'
import { dolibarrProductIdFor } from '../ressources/attributs.ts'
import { resources } from '../ressources/schema.ts'
import { bookableUnits } from './devis.ts'
import { lineFromCrmPrices, type CrmProductPrice } from './devis-prix-dolibarr.ts'
import { proposalLines, proposals } from './schema-devis.ts'

/**
 * Avant l'envoi : les devis restés sans ligne faute de prix dans la grille du
 * site sont chiffrés au prix des produits Dolibarr de la ressource, puis
 * validés (ADR 085). Seulement les demandes (pas les devis de l'accueil), pour
 * un créneau à venir, et un devis qui n'a jamais eu de ligne : une ligne
 * retirée par l'accueil ne revient pas.
 *
 * Rend les erreurs de Dolibarr, une par devis resté « à compléter ». Une panne
 * du CRM (`CrmCallError`) remonte à l'appelant.
 */
export async function completeUnpricedProposals(client: DolibarrClient, limit = 25): Promise<string[]> {
  const tenantId = currentTenantId()
  const { tenant, pending } = await withTenant(tenantId, async (tx) => {
    const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, tenantId))
    const pending = await tx
      .select({
        proposalId: proposals.id,
        number: proposals.number,
        startsAt: bookings.startsAt,
        endsAt: bookings.endsAt,
        resource: { id: resources.id, name: resources.name, resourceType: resources.resourceType, attributes: resources.attributes },
      })
      .from(proposals)
      .innerJoin(bookings, and(eq(bookings.tenantId, proposals.tenantId), eq(bookings.id, proposals.bookingId)))
      .innerJoin(resources, and(eq(resources.tenantId, bookings.tenantId), eq(resources.id, bookings.resourceId)))
      .where(
        and(
          eq(proposals.tenantId, tenantId),
          eq(proposals.status, 'draft'),
          ne(proposals.channel, 'staff'),
          eq(proposals.currency, 'EUR'),
          ne(bookings.status, 'cancelled'),
          isNull(bookings.quotedAt),
          gt(bookings.startsAt, new Date()),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(proposalLines)
              .where(and(eq(proposalLines.tenantId, tenantId), eq(proposalLines.proposalId, proposals.id))),
          ),
        ),
      )
      .limit(limit)
    return { tenant, pending }
  })
  if (!tenant) return []

  const errors: string[] = []
  for (const row of pending) {
    const ids = bookableUnits.flatMap((unit) => dolibarrProductIdFor(row.resource.attributes, unit) ?? [])
    if (ids.length === 0) continue
    try {
      const prices = new Map<string, CrmProductPrice>()
      for (const id of new Set(ids)) {
        const productId = await resolveProductId(client, id)
        const price = productId ? await client.productPrice(productId) : undefined
        if (price) prices.set(id, price)
      }
      const line = lineFromCrmPrices({
        booking: { startsAt: row.startsAt, endsAt: row.endsAt },
        resource: row.resource,
        prices,
        rules: tenant,
        timeZone: tenant.timezone,
      })
      if (!line) {
        errors.push(`Devis ${row.number} : aucun prix dans Dolibarr pour les produits de « ${row.resource.name} ».`)
        continue
      }
      await withTenant(tenantId, async (tx) => {
        const byId = and(eq(proposals.tenantId, tenantId), eq(proposals.id, row.proposalId))
        const [locked] = await tx.select({ status: proposals.status }).from(proposals).where(byId).for('update')
        const [existing] = await tx
          .select({ id: proposalLines.id })
          .from(proposalLines)
          .where(and(eq(proposalLines.tenantId, tenantId), eq(proposalLines.proposalId, row.proposalId)))
          .limit(1)
        // L'accueil a pu le compléter pendant la lecture des prix.
        if (locked?.status !== 'draft' || existing) return
        await tx.insert(proposalLines).values({ ...line, proposalId: row.proposalId, position: 1 })
        await tx.update(proposals).set({ status: 'ready' }).where(byId)
      })
    } catch (error) {
      if (!(error instanceof DolibarrApiError)) throw error
      errors.push(`Devis ${row.number} : ${error.message}`)
    }
  }
  return errors
}
