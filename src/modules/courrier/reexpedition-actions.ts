'use server'

import { revalidatePath } from 'next/cache'

import { requirePermission } from '../../lib/auth/staff.ts'
import { saveForwardModes } from './reexpedition.ts'
import { forwardModeFieldNames, readForwardModeSettings } from './reexpedition-regles.ts'
import { mailForwardModes } from './schema.ts'

export type ForwardModesFormState = {
  ok?: string
  error?: string
  fieldErrors?: Record<string, string>
  values?: Record<string, string>
} | null

/**
 * Enregistre les modes d'envoi proposés et leur prix indicatif (ADR 092).
 * Réglé par qui configure le centre (`centre.configurer`), comme les autres
 * réglages de la domiciliation.
 */
export async function saveForwardModesAction(
  _previous: ForwardModesFormState,
  formData: FormData,
): Promise<ForwardModesFormState> {
  await requirePermission('centre.configurer')
  const values: Record<string, string> = {}
  for (const mode of mailForwardModes) {
    const names = forwardModeFieldNames(mode)
    values[names.enabled] = formData.get(names.enabled) === 'on' ? 'on' : ''
    values[names.price] = String(formData.get(names.price) ?? '')
  }
  const read = readForwardModeSettings(values)
  if (!read.settings) return { fieldErrors: read.fieldErrors, values }
  try {
    await saveForwardModes(read.settings)
  } catch (error) {
    console.error('Réglage des modes de réexpédition non enregistré', error)
    return { error: 'Le serveur n’a pas pu enregistrer le réglage : rien n’a été modifié. Réessayez.', values }
  }
  revalidatePath('/reglages/reexpedition')
  revalidatePath('/compte/courrier', 'layout')
  return { ok: 'Réglage enregistré : les clients le voient dès leur prochaine demande de réexpédition.' }
}
