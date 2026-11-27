import { toIsoDate } from '../../lib/dates.ts'
import { dolibarrProductIdFor } from '../ressources/attributs.ts'
import type { ResourceType } from '../ressources/schema.ts'
import { bookableUnits, quoteBooking, type QuoteRules } from './devis.ts'
import { lineFromBooking, type LineDraft } from './propositions.ts'

/**
 * La ligne d'une réservation que la grille du site ne chiffre pas, au prix des
 * produits Dolibarr réglés sur la ressource (ADR 085). Module pur : le moteur
 * de devis fait le calcul, avec les produits pour grille ; l'unité, la quantité
 * et le multiplicateur suivent les mêmes règles qu'avec la grille du site.
 */
export type CrmProductPrice = { priceCents: number; vatRateBp: number }

export function lineFromCrmPrices(input: {
  booking: { startsAt: Date; endsAt: Date }
  resource: { id: string; name: string; resourceType: ResourceType; attributes?: unknown }
  /** Prix lus dans Dolibarr, par identifiant de produit. */
  prices: ReadonlyMap<string, CrmProductPrice>
  rules: QuoteRules
  timeZone: string
}): LineDraft | undefined {
  const { booking, resource, prices, rules, timeZone } = input
  const items = bookableUnits.flatMap((unit) => {
    const productId = dolibarrProductIdFor(resource.attributes, unit)
    const price = productId ? prices.get(productId) : undefined
    return price
      ? [{ id: unit, unit, resourceType: resource.resourceType, resourceId: resource.id, amountCents: price.priceCents, vatRateBp: price.vatRateBp }]
      : []
  })
  const day = toIsoDate(booking.startsAt, timeZone)
  const outcome = quoteBooking({
    resource,
    ...booking,
    timeZone,
    rules,
    plans: [{ plan: { id: 'dolibarr', name: 'Dolibarr', currency: 'EUR', validFrom: day, validTo: day, items }, source: { kind: 'default' } }],
  })
  if (!outcome.ok) return undefined
  const { quote } = outcome
  const line = lineFromBooking(
    {
      ...booking,
      quotedAt: booking.startsAt,
      quoteUnit: quote.unit,
      quoteQuantity: quote.quantity,
      quoteUnitPriceCents: quote.unitPriceCents,
      quoteDiscountBp: null,
      quoteDiscountAmountCents: null,
      quoteVatRateBp: items.find((item) => item.unit === quote.unit)!.vatRateBp,
      quoteRatePlanItemId: null,
      resource,
    },
    timeZone,
  )
  return line
}
