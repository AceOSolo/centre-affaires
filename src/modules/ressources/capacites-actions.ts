'use server'

import { and, eq, isNull } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'

import { withTenant } from '../../db/index.ts'
import { tenants } from '../../db/tenants.ts'
import { requirePermission } from '../../lib/auth/staff.ts'
import { currentTenant, currentTenantId } from '../../lib/tenant.ts'
import { isUuid } from '../../lib/uuid.ts'
import { parseCapacities, parseRoomLayouts, roomLayoutsOf } from './capacites.ts'
import { resources } from './schema.ts'

export type CapacitiesFormState = { ok?: string; error?: string; fieldErrors?: Record<string, string> } | null

/** Ce que voit le client change : la page publique et l'espace client. */
function revalidateBookingForms() {
  revalidatePath('/')
  revalidatePath('/compte/reservations', 'layout')
}

/**
 * Configurations des salles du centre (ADR 087) : renommer, retirer, ajouter.
 * Une capacité déjà saisie pour une configuration retirée reste sur la fiche,
 * sans effet : elle revient si la configuration revient sous la même clé.
 */
export async function saveRoomLayoutsAction(_previous: CapacitiesFormState, formData: FormData): Promise<CapacitiesFormState> {
  await requirePermission('ressources.gerer')
  const count = Math.min(Number(formData.get('count') ?? 0) || 0, 50)
  const parsed = parseRoomLayouts(formData, count)
  if (!parsed.ok) return { error: parsed.error }
  await withTenant(currentTenantId(), (tx) =>
    tx.update(tenants).set({ roomLayouts: parsed.layouts }).where(eq(tenants.id, currentTenantId())),
  )
  revalidatePath('/reglages/configurations-salles')
  revalidatePath('/ressources', 'layout')
  revalidateBookingForms()
  return { ok: `Configurations enregistrées : ${parsed.layouts.map((layout) => layout.label).join(', ')}.` }
}

/**
 * Capacités d'une salle par configuration, sur sa fiche : rangées dans
 * `attributes.capacites`, les autres attributs intacts. Tout vide : la salle
 * reprend sa capacité générale pour « Réunion ».
 */
export async function saveRoomCapacitiesAction(_previous: CapacitiesFormState, formData: FormData): Promise<CapacitiesFormState> {
  await requirePermission('ressources.gerer')
  const id = String(formData.get('id') ?? '')
  if (!isUuid(id)) return { error: 'Cette salle n’existe pas ou a été archivée.' }
  const layouts = roomLayoutsOf((await currentTenant()).roomLayouts)
  const parsed = parseCapacities(formData, layouts)
  if (!parsed.ok) return { error: 'Certaines capacités sont à corriger.', fieldErrors: parsed.errors }
  const tenantId = currentTenantId()

  const saved = await withTenant(tenantId, async (tx) => {
    const [resource] = await tx
      .select({ resourceType: resources.resourceType, attributes: resources.attributes })
      .from(resources)
      .where(and(eq(resources.tenantId, tenantId), eq(resources.id, id), isNull(resources.deletedAt)))
      .limit(1)
    if (!resource || resource.resourceType !== 'salle') return false
    const attributes = { ...((resource.attributes ?? {}) as Record<string, unknown>) }
    // Les capacités des configurations retirées par le centre restent : elles reviennent avec elles.
    const kept = Object.fromEntries(
      Object.entries((attributes.capacites ?? {}) as Record<string, unknown>).filter(([key]) => !layouts.some((layout) => layout.key === key)),
    )
    const capacities = { ...kept, ...parsed.capacities }
    if (Object.keys(capacities).length > 0) attributes.capacites = capacities
    else delete attributes.capacites
    await tx
      .update(resources)
      .set({ attributes: attributes as typeof resource.attributes })
      .where(and(eq(resources.tenantId, tenantId), eq(resources.id, id)))
    return true
  })
  if (!saved) return { error: 'Seule une salle se règle par capacités.' }

  revalidatePath(`/ressources/${id}`)
  revalidateBookingForms()
  return {
    ok:
      Object.keys(parsed.capacities).length > 0
        ? 'Capacités enregistrées.'
        : 'Aucune capacité saisie : la salle reprend sa capacité générale pour « Réunion ».',
  }
}
