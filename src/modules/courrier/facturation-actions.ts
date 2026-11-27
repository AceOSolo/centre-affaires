'use server'

import { revalidatePath } from 'next/cache'

import { requirePermission } from '../../lib/auth/staff.ts'
import { isUuid } from '../../lib/uuid.ts'
import { saveClientMailBillingMode, saveMailBillingSettings } from './facturation.ts'
import { mailBillingModeLabels, readClientMailBillingMode, readMailBillingSettings } from './facturation-regles.ts'

/*
 * Facturation du courrier (ADR 093). Chaque action revérifie son droit : une
 * action serveur s'invoque par son identifiant, depuis n'importe quel chemin
 * (ADR 008, ADR 019).
 */

export type MailBillingFormState = {
  ok?: string
  error?: string
  fieldErrors?: Record<string, string>
  values?: Record<string, string>
} | null

/** Le réglage du centre : mode par défaut et jour de l'envoi mensuel. */
export async function saveMailBillingSettingsAction(
  _previous: MailBillingFormState,
  formData: FormData,
): Promise<MailBillingFormState> {
  const { member } = await requirePermission('centre.configurer')
  const values = {
    defaultMode: String(formData.get('defaultMode') ?? ''),
    monthlyDay: String(formData.get('monthlyDay') ?? ''),
  }
  const read = readMailBillingSettings(formData)
  if (!read.ok) return { fieldErrors: read.fieldErrors, values }
  try {
    await saveMailBillingSettings(read.settings, member.id)
  } catch (error) {
    console.error('Réglage de la facturation du courrier non enregistré', error)
    return { error: 'Le serveur n’a pas pu enregistrer le réglage : rien n’a été modifié. Réessayez.', values }
  }
  revalidatePath('/reglages/facturation-courrier')
  revalidatePath('/compte/factures')
  return { ok: 'Réglage enregistré : il s’applique aux prochains actes transmis au CRM.' }
}

/** Le mode d'un client : celui du centre, au pli ou mensuel. */
export async function saveClientMailBillingAction(
  _previous: MailBillingFormState,
  formData: FormData,
): Promise<MailBillingFormState> {
  const { member } = await requirePermission('clients.gerer')
  const clientId = String(formData.get('clientId') ?? '')
  const value = formData.get('mode')
  const read = readClientMailBillingMode(value)
  if (!isUuid(clientId) || !read.ok) return { fieldErrors: { mode: 'Choisissez un mode de facturation.' } }
  try {
    await saveClientMailBillingMode(clientId, read.mode, member.id)
  } catch (error) {
    console.error('Mode de facturation du courrier non enregistré', error)
    return { error: 'Le serveur n’a pas pu enregistrer le mode : rien n’a été modifié. Réessayez.' }
  }
  revalidatePath(`/clients/${clientId}`)
  return {
    ok: read.mode
      ? `Enregistré : courrier facturé « ${mailBillingModeLabels[read.mode].toLowerCase()} ».`
      : 'Enregistré : le client suit le réglage du centre.',
  }
}
