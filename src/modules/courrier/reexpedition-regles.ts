import { formatCents, parseAmountToCents } from '../facturation/tarifs.ts'
import { mailForwardModes, type MailForwardMode } from './schema.ts'

/**
 * Modes d'envoi d'une réexpédition (ADR 092) : ce que le centre propose, le
 * prix indicatif qu'il annonce, et le choix du client.
 *
 * Règles pures : la lecture en base est dans `reexpedition.ts`.
 */

export const forwardModeLabels: Record<MailForwardMode, string> = {
  simple: 'Lettre simple',
  registered: 'Recommandé sans accusé de réception',
  registered_ar: 'Recommandé avec accusé de réception',
}

export type ForwardModeSetting = {
  mode: MailForwardMode
  enabled: boolean
  /** Nul : pas de prix annoncé. */
  indicativePriceCents: number | null
  currency: string
}

/**
 * Réglage d'un centre qui n'a encore rien enregistré : lettre simple et
 * recommandé avec accusé de réception, sans prix annoncé (choix par défaut du
 * lot 6, à confirmer en recette).
 */
export const defaultForwardModeEnabled: Record<MailForwardMode, boolean> = {
  simple: true,
  registered: false,
  registered_ar: true,
}

/** 1 000 € : au-delà, c'est une faute de frappe. Miroir du CHECK de `mail_forward_mode_settings`. */
export const MAX_INDICATIVE_PRICE_CENTS = 100_000

/**
 * Les trois modes, dans l'ordre d'affichage, avec le réglage du centre : une
 * ligne enregistrée l'emporte, un mode sans ligne suit le réglage par défaut.
 */
export function resolveForwardModes(
  rows: readonly (Omit<ForwardModeSetting, 'enabled'> & { enabled: boolean | number })[],
  currency = 'EUR',
): ForwardModeSetting[] {
  return mailForwardModes.map((mode) => {
    const row = rows.find((candidate) => candidate.mode === mode)
    return row
      ? { mode, enabled: Boolean(row.enabled), indicativePriceCents: row.indicativePriceCents, currency: row.currency }
      : { mode, enabled: defaultForwardModeEnabled[mode], indicativePriceCents: null, currency }
  })
}

/** Les modes que le client peut choisir. */
export function offeredForwardModes(settings: readonly ForwardModeSetting[]): ForwardModeSetting[] {
  return settings.filter((setting) => setting.enabled)
}

/** « Lettre simple — 1,52 € (prix indicatif) », ou le seul nom sans prix annoncé. */
export function forwardModeOptionText(setting: ForwardModeSetting): { label: string; price: string | null } {
  return {
    label: forwardModeLabels[setting.mode],
    price:
      setting.indicativePriceCents === null
        ? null
        : `${formatCents(setting.indicativePriceCents, setting.currency)} environ, prix indicatif`,
  }
}

/**
 * Le mode choisi par le client : obligatoire, et parmi ceux proposés au moment
 * de l'envoi — un mode retiré entre l'affichage et l'envoi est refusé.
 */
export function readForwardMode(
  value: string | null | undefined,
  offered: readonly ForwardModeSetting[],
): { mode: MailForwardMode; error?: undefined } | { mode?: undefined; error: string } {
  const choice = offered.find((setting) => setting.mode === value)
  if (choice) return { mode: choice.mode }
  return {
    error: value
      ? 'Ce mode d’envoi n’est plus proposé : choisissez-en un autre.'
      : 'Choisissez le mode d’envoi.',
  }
}

/** Noms des champs du formulaire de réglage, par mode. */
export const forwardModeFieldNames = (mode: MailForwardMode) => ({
  enabled: `propose-${mode}`,
  price: `prix-${mode}`,
})

/**
 * Le réglage saisi dans l'admin : chaque mode proposé ou non, son prix
 * indicatif en euros (vide : pas de prix annoncé). Au moins un mode reste
 * proposé, sinon le client ne pourrait plus demander de réexpédition.
 */
export function readForwardModeSettings(
  values: Readonly<Record<string, string | undefined>>,
): { settings: { mode: MailForwardMode; enabled: boolean; indicativePriceCents: number | null }[]; fieldErrors?: undefined } | {
  settings?: undefined
  fieldErrors: Record<string, string>
} {
  const fieldErrors: Record<string, string> = {}
  const settings = mailForwardModes.map((mode) => {
    const names = forwardModeFieldNames(mode)
    const enabled = values[names.enabled] === 'on'
    const raw = (values[names.price] ?? '').trim()
    let indicativePriceCents: number | null = null
    if (raw) {
      const cents = parseAmountToCents(raw)
      if (cents === undefined) fieldErrors[names.price] = 'Montant illisible : en euros, par exemple 4,35.'
      else if (cents > MAX_INDICATIVE_PRICE_CENTS) fieldErrors[names.price] = `${formatCents(MAX_INDICATIVE_PRICE_CENTS)} au plus.`
      else indicativePriceCents = cents
    }
    return { mode, enabled, indicativePriceCents }
  })
  if (!settings.some((setting) => setting.enabled)) {
    fieldErrors[forwardModeFieldNames(mailForwardModes[0]).enabled] =
      'Proposez au moins un mode d’envoi : sans lui, le client ne peut plus demander de réexpédition.'
  }
  return Object.keys(fieldErrors).length > 0 ? { fieldErrors } : { settings }
}
