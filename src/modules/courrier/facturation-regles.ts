import { addMonthsToIsoMonth, monthRangeUtc, toIsoDate } from '../../lib/dates.ts'
import { mailBillingModes, type MailBillingMode } from './schema-facturation.ts'

/**
 * Facturation du courrier (ADR 093), règles pures : le mode d'un client, le
 * jour de l'envoi mensuel, et l'instant avant lequel les actes du courrier
 * d'un client au mois sont prêts à partir au CRM.
 */

export const DEFAULT_MAIL_BILLING_MODE: MailBillingMode = 'monthly'
export const DEFAULT_MONTHLY_DAY = 1
/** Jusqu'au 28 : tous les mois l'ont. */
export const MAX_MONTHLY_DAY = 28

export const mailBillingModeLabels: Record<MailBillingMode, string> = {
  per_item: 'Au pli',
  monthly: 'Mensuel',
}

export const mailBillingModeHints: Record<MailBillingMode, string> = {
  per_item: 'Chaque acte part au CRM dès qu’il est fait (réexpédition : dès l’affranchissement relevé).',
  monthly: 'Les actes du mois sont cumulés et partent ensemble au CRM, le jour choisi du mois suivant.',
}

/** Les mots du format CRM (`docs/integrations/dolibarr.md`). */
export const mailBillingModeWords: Record<MailBillingMode, string> = {
  per_item: 'pli',
  monthly: 'mensuel',
}

export type MailBillingSettings = { defaultMode: MailBillingMode; monthlyDay: number }

export const defaultMailBillingSettings: MailBillingSettings = {
  defaultMode: DEFAULT_MAIL_BILLING_MODE,
  monthlyDay: DEFAULT_MONTHLY_DAY,
}

export function isMailBillingMode(value: unknown): value is MailBillingMode {
  return typeof value === 'string' && (mailBillingModes as readonly string[]).includes(value)
}

/** Le réglage du centre ; sans ligne, les valeurs par défaut. */
export function resolveMailBillingSettings(row: Partial<MailBillingSettings> | undefined): MailBillingSettings {
  return {
    defaultMode: isMailBillingMode(row?.defaultMode) ? row.defaultMode : DEFAULT_MAIL_BILLING_MODE,
    monthlyDay:
      typeof row?.monthlyDay === 'number' && row.monthlyDay >= 1 && row.monthlyDay <= MAX_MONTHLY_DAY
        ? row.monthlyDay
        : DEFAULT_MONTHLY_DAY,
  }
}

/** Le mode d'un client : le sien s'il en a un, sinon celui du centre. */
export function effectiveMailBillingMode(clientMode: MailBillingMode | null | undefined, settings: MailBillingSettings) {
  return clientMode ?? settings.defaultMode
}

/**
 * Au mois : l'instant avant lequel les actes sont prêts. Les actes du mois M
 * partent le jour `monthlyDay` du mois M + 1 : avant ce jour, seuls ceux
 * d'avant M le sont. Le jour 1, c'est le début du mois en cours (le
 * « mois clos » de l'ADR 066).
 */
export function monthlyMailCutoff(input: { now: Date; timeZone: string; monthlyDay: number }): Date {
  const today = toIsoDate(input.now, input.timeZone)
  const month = today.slice(0, 7)
  const day = Number(today.slice(8, 10))
  const readyBefore = day >= input.monthlyDay ? month : addMonthsToIsoMonth(month, -1)
  return monthRangeUtc(readyBefore, input.timeZone).startsAt
}

export type MailBillingForm =
  | { ok: true; settings: MailBillingSettings }
  | { ok: false; fieldErrors: Record<string, string> }

/** Lit le formulaire du réglage du centre (`defaultMode`, `monthlyDay`). */
export function readMailBillingSettings(form: { get(name: string): unknown }): MailBillingForm {
  const fieldErrors: Record<string, string> = {}
  const mode = form.get('defaultMode')
  if (!isMailBillingMode(mode)) fieldErrors.defaultMode = 'Choisissez « au pli » ou « mensuel ».'
  const raw = String(form.get('monthlyDay') ?? '').trim()
  const day = /^\d{1,2}$/.test(raw) ? Number(raw) : NaN
  if (!(day >= 1 && day <= MAX_MONTHLY_DAY)) {
    fieldErrors.monthlyDay = `Indiquez un jour du mois entre 1 et ${MAX_MONTHLY_DAY}.`
  }
  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors }
  return { ok: true, settings: { defaultMode: mode as MailBillingMode, monthlyDay: day } }
}

/** Lit le mode d'un client : `centre` (celui du centre, nul) ou un mode. */
export function readClientMailBillingMode(value: unknown): { ok: true; mode: MailBillingMode | null } | { ok: false } {
  if (value === 'centre') return { ok: true, mode: null }
  return isMailBillingMode(value) ? { ok: true, mode: value } : { ok: false }
}

/** « le 1er », « le 5 » : le jour de l'envoi mensuel, en toutes lettres. */
export function monthlyDayWords(day: number): string {
  return day === 1 ? 'le 1er' : `le ${day}`
}

/** « mensuel, le 1er du mois », « au pli » : le mode effectif, dit en clair. */
export function describeMailBilling(mode: MailBillingMode, monthlyDay: number): string {
  return mode === 'per_item' ? 'au pli' : `mensuel, ${monthlyDayWords(monthlyDay)} du mois`
}

/**
 * Ce que l'espace client dit du mode de facturation du courrier : une phrase,
 * ou une par entreprise quand celles du compte n'ont pas le même mode.
 */
export function mailBillingNotes(
  accounts: readonly { clientId: string; clientName: string }[],
  modeOf: (clientId: string) => MailBillingMode,
  monthlyDay: number,
): string[] {
  const sentence = (mode: MailBillingMode) =>
    mode === 'per_item'
      ? 'votre courrier est facturé au pli : chaque acte et son affranchissement sont transmis au centre dès qu’ils sont faits.'
      : `votre courrier est facturé chaque mois : les actes d’un mois et leur affranchissement sont transmis au centre ${monthlyDayWords(monthlyDay)} du mois suivant.`
  const modes = new Set(accounts.map((account) => modeOf(account.clientId)))
  if (modes.size <= 1) {
    const [mode] = modes
    if (!mode) return []
    const text = sentence(mode)
    return [text.charAt(0).toUpperCase() + text.slice(1)]
  }
  return accounts.map((account) => `${account.clientName} : ${sentence(modeOf(account.clientId))}`)
}
