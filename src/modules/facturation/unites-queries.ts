import { resourceTypeLabels } from '../ressources/labels.ts'
import { findDefaultRatePlan } from './queries.ts'
import { formatCents } from './tarifs.ts'
import { timeUnits, type TimeUnit } from './unites.ts'

/**
 * Prix de la grille par défaut en vigueur ce jour-là, par unité de temps et
 * par type de ressource (ADR 088) : « Salle 25,00 € ». Les prix nominatifs
 * d'une ressource sont comptés à part, sans les détailler.
 */
export async function defaultPlanPricesByUnit(day: string): Promise<Record<TimeUnit, string[]>> {
  const plan = await findDefaultRatePlan(day)
  const prices = Object.fromEntries(timeUnits.map((unit) => [unit, [] as string[]])) as Record<TimeUnit, string[]>
  if (!plan) return prices
  for (const unit of timeUnits) {
    const items = plan.items.filter((item) => item.unit === unit)
    for (const item of items.filter((candidate) => candidate.resourceId === null)) {
      prices[unit].push(`${resourceTypeLabels[item.resourceType]} ${formatCents(item.amountCents, plan.currency)}`)
    }
    const nominative = items.filter((item) => item.resourceId !== null).length
    if (nominative > 0) prices[unit].push(nominative > 1 ? `+ ${nominative} prix par ressource` : '+ 1 prix par ressource')
  }
  return prices
}
