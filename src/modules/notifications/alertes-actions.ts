'use server'

import { revalidatePath } from 'next/cache'

import { requirePermission } from '../../lib/auth/staff.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { requestAlertTypeLabels, requestAlertTypes, saveAlertSettings, type RequestAlertType } from './alertes.ts'

export type AlertSettingsState = { ok?: string; error?: string; empty?: RequestAlertType[] } | null

/**
 * Enregistre qui reçoit quelles demandes (ADR 090). Chaque case porte
 * `type:<type>` et l'identifiant du membre ; un type sans case cochée est
 * refusé — personne ne serait prévenu.
 */
export async function saveAlertSettingsAction(
  _previous: AlertSettingsState,
  formData: FormData,
): Promise<AlertSettingsState> {
  await requirePermission('equipe.gerer')
  const choice: Partial<Record<RequestAlertType, string[]>> = {}
  for (const type of requestAlertTypes) {
    choice[type] = formData.getAll(`type:${type}`).map(String)
  }
  const result = await saveAlertSettings(currentTenantId(), choice)
  if (!result.ok) {
    return {
      error: `Cochez au moins une personne pour : ${result.empty.map((type) => requestAlertTypeLabels[type]).join(', ')}. Sinon, personne ne serait prévenu.`,
      empty: result.empty,
    }
  }
  revalidatePath('/reglages/alertes')
  return { ok: 'Réglage enregistré : chaque nouvelle demande part aux personnes cochées.' }
}
