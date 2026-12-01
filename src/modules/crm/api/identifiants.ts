import { parseCrmBaseUrl } from '../adresse.ts'
import type { CrmApiConnector, CrmCredentials } from './commun.ts'

/**
 * Les identifiants d'un CRM en ligne (ADR 102), saisis à l'écran. Module pur.
 *
 * Tous les champs d'un CRM sont gardés ensemble, en JSON, dans la clé chiffrée
 * de la connexion (`crm_connections.outbound_key_sealed`, `sealSecret`) : la
 * base ne voit jamais un secret en clair, et aucune colonne nouvelle n'est
 * nécessaire d'un CRM à l'autre. Un champ secret laissé vide garde la valeur
 * déjà enregistrée : on ne la réaffiche jamais, on ne force pas à la ressaisir.
 */

const MAX_FIELD_LENGTH = 4000

export type CredentialsRead =
  | {
      ok: true
      credentials: Record<string, string>
      /** L'adresse de l'instance, si le CRM en a une : elle va aussi dans `crm_connections.base_url`. */
      baseUrl: string | null
    }
  | { ok: false; field: string; message: string }

export function readApiCredentials(
  api: CrmApiConnector,
  form: Readonly<Record<string, string | undefined>>,
  previous: CrmCredentials | null,
): CredentialsRead {
  const credentials: Record<string, string> = {}
  for (const field of api.credentialFields) {
    let value = (form[field.name] ?? '').trim()
    if (!value && field.secret && previous?.[field.name]) value = previous[field.name]!
    if (!value && field.defaultValue) value = field.defaultValue
    if (!value) {
      if (field.optional) continue
      return { ok: false, field: field.name, message: `« ${field.label} » est obligatoire.` }
    }
    if (value.length > MAX_FIELD_LENGTH) {
      return { ok: false, field: field.name, message: `« ${field.label} » : ${MAX_FIELD_LENGTH} caractères au plus.` }
    }
    if (field.kind === 'url') {
      const url = parseCrmBaseUrl(value)
      if (!url.ok) return { ok: false, field: field.name, message: `« ${field.label} » : ${url.message}` }
      value = url.url
    }
    if (field.kind === 'select' && field.options && !field.options.some((option) => option.value === value)) {
      return { ok: false, field: field.name, message: `« ${field.label} » : valeur inconnue.` }
    }
    credentials[field.name] = value
  }
  const urlField = api.credentialFields.find((field) => field.kind === 'url')
  return { ok: true, credentials, baseUrl: urlField ? (credentials[urlField.name] ?? null) : null }
}

/** Ce qui est chiffré et gardé. */
export function serializeCredentials(credentials: CrmCredentials): string {
  return JSON.stringify(credentials)
}

/** Les identifiants relus après déchiffrement ; `null` si ce n'est pas un objet de textes (clé d'un autre CRM). */
export function parseStoredCredentials(text: string | null | undefined): Record<string, string> | null {
  if (!text) return null
  try {
    const value: unknown = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const entries = Object.entries(value as Record<string, unknown>)
    if (!entries.every(([, item]) => typeof item === 'string')) return null
    return Object.fromEntries(entries) as Record<string, string>
  } catch {
    return null
  }
}

/** Les valeurs qu'on peut réafficher (jamais un champ secret). */
export function publicCredentialValues(api: CrmApiConnector, credentials: CrmCredentials | null): Record<string, string> {
  const values: Record<string, string> = {}
  if (!credentials) return values
  for (const field of api.credentialFields) {
    if (!field.secret && credentials[field.name]) values[field.name] = credentials[field.name]!
  }
  return values
}

/** Les champs obligatoires sont-ils tous là ? Sans eux, rien n'est appelé. */
export function credentialsComplete(api: CrmApiConnector, credentials: CrmCredentials | null): boolean {
  if (!credentials) return false
  return api.credentialFields.every((field) => field.optional || Boolean(credentials[field.name] || field.defaultValue))
}

/** Les identifiants complétés des valeurs par défaut, tels que le connecteur les lit. */
export function withDefaults(api: CrmApiConnector, credentials: CrmCredentials): Record<string, string> {
  const filled: Record<string, string> = { ...credentials }
  for (const field of api.credentialFields) {
    if (!filled[field.name] && field.defaultValue) filled[field.name] = field.defaultValue
  }
  return filled
}
