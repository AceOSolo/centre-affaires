'use server'

import { requirePermission } from '../../lib/auth/staff.ts'
import { formatMinutes, isCalendarDate, wallClockToUtc } from '../../lib/dates.ts'
import { spansSeveralDays } from './devis.ts'
import { currentTenant } from '../../lib/tenant.ts'
import { quote } from './devis-queries.ts'
import { rateUnitLabels } from './labels.ts'
import { formatCents } from './tarifs.ts'
import { parseDurationInput, quoteReason, type TimeUnit } from './unites.ts'

/**
 * Simulateur de `/tarifs` (ADR 088) : une ressource, un début et une durée
 * donnent l'unité et le prix que le devis d'une réservation retiendrait. Il
 * passe par `quote()`, la seule fonction qui chiffre un créneau : ce qu'il
 * affiche est ce que la réservation coûterait, rien n'est enregistré.
 */

export type SimulationLine = { unit: string; quantity: number; unitPrice: string; gross: string; retained: boolean }

export type SimulationState = {
  values?: Record<string, string>
  fieldErrors?: Record<string, string>
  /** Le créneau n'a pas de prix : la raison, en clair. */
  failure?: string
  result?: {
    period: string
    unit: string
    quantity: number
    unitPrice: string
    net: string
    vat: string
    total: string
    reason: string
    options: SimulationLine[]
  }
} | null

/** Ajoute des minutes à une heure murale « 2026-11-03T08:00 », en heure murale. */
function addWallClockMinutes(wallClock: string, minutes: number): string {
  return new Date(Date.parse(`${wallClock}:00Z`) + minutes * 60_000).toISOString().slice(0, 16)
}

export async function simulateQuoteAction(_previous: SimulationState, formData: FormData): Promise<SimulationState> {
  await requirePermission('tarifs.gerer')
  const values = {
    resourceId: String(formData.get('resourceId') ?? ''),
    date: String(formData.get('date') ?? ''),
    start: String(formData.get('start') ?? ''),
    duration: String(formData.get('duration') ?? ''),
  }
  const fieldErrors: Record<string, string> = {}
  if (!values.resourceId) fieldErrors.resourceId = 'Choisissez une ressource.'
  if (!isCalendarDate(values.date)) fieldErrors.date = 'Choisissez un jour.'
  if (!/^\d{2}:\d{2}$/.test(values.start)) fieldErrors.start = 'Une heure de début. Exemple : 08:00'
  const duration = parseDurationInput(values.duration)
  if (!duration || duration > 366 * 24 * 60) fieldErrors.duration = 'Une durée lisible. Exemple : 4 h 10, 3,5 ou 45 min'
  if (Object.keys(fieldErrors).length > 0 || !duration) return { values, fieldErrors }

  const rules = await currentTenant()
  const startWall = `${values.date}T${values.start}`
  const endWall = addWallClockMinutes(startWall, duration)
  const startsAt = wallClockToUtc(startWall, rules.timezone)
  const endsAt = wallClockToUtc(endWall, rules.timezone)
  const outcome = await quote({ resourceId: values.resourceId, startsAt, endsAt })
  const period = `${formatMinutes(duration)}, du ${startWall.slice(8, 10)}/${startWall.slice(5, 7)} à ${values.start} au ${endWall.slice(8, 10)}/${endWall.slice(5, 7)} à ${endWall.slice(11)}`
  if (!outcome.ok) return { values, failure: `${period} : ${outcome.message}` }

  const { quote: q } = outcome
  const money = (cents: number) => formatCents(cents, q.currency)
  return {
    values,
    result: {
      period,
      unit: rateUnitLabels[q.unit],
      quantity: q.quantity,
      unitPrice: money(q.unitPriceCents),
      net: money(q.netCents),
      vat: money(q.vatCents),
      total: money(q.totalCents),
      reason: quoteReason({
        durationMinutes: q.durationMinutes,
        severalDays: spansSeveralDays(startsAt, endsAt, rules.timezone),
        unit: q.unit as TimeUnit,
        rules,
      }),
      options: q.options.map((option) => ({
        unit: rateUnitLabels[option.unit],
        quantity: option.quantity,
        unitPrice: money(option.unitPriceCents),
        gross: money(option.grossCents),
        retained: option.unit === q.unit,
      })),
    },
  }
}
