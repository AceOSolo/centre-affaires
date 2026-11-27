import { and, asc, eq, isNull } from 'drizzle-orm'

import { withTenant, type Database, type Transaction } from '../../db/index.ts'
import { staffMembers, type StaffRole } from '../../db/staff.ts'
import { productOf, products } from '../ressources/produits.ts'
import type { ResourceType } from '../ressources/schema.ts'
import { requestAlertRecipients, requestAlertTypes, type RequestAlertType } from './schema-alertes.ts'

/**
 * Destinataires du courriel « demande à valider » (recette du 27/11,
 * ADR 090) : par type de demande — un par produit, plus « Autres demandes » —,
 * les membres de l'équipe que l'on a cochés dans Réglages > Tous les services
 * > « Alertes des demandes ».
 *
 * Choix par défaut, à confirmer en recette : sans réglage pour un type, tous
 * les exploitants le reçoivent. Un membre retiré de l'équipe ne reçoit plus
 * rien. Personne à prévenir (aucun exploitant, par exemple) : le moteur
 * revient à l'adresse du centre, comme avant (`moteur.ts`).
 */

export { requestAlertTypes, type RequestAlertType }

/** Libellés, dans l'ordre du menu : les rayons, puis « Autres demandes ». */
export const requestAlertTypeLabels: Record<RequestAlertType, string> = {
  ...(Object.fromEntries(products.map((product) => [product.key, product.label])) as Record<
    (typeof products)[number]['key'],
    string
  >),
  autres: 'Autres demandes',
}

/** Le rôle qui reçoit tout, faute de réglage. */
export const DEFAULT_ALERT_ROLE: StaffRole = 'admin'

/** Type de demande d'une réservation : le produit de sa ressource. */
export function alertTypeOfResource(type: ResourceType): RequestAlertType {
  return productOf(type).key
}

export type AlertMember = { id: string; email: string; fullName: string | null; role: StaffRole }

/**
 * La règle, seule : les membres cochés pour ce type s'il y en a, sinon tous
 * les exploitants. `members` ne contient que les membres actifs : un membre
 * coché puis retiré de l'équipe n'y est plus.
 */
export function chooseAlertRecipients(
  members: readonly AlertMember[],
  chosenIds: readonly string[] | undefined,
): AlertMember[] {
  if (chosenIds && chosenIds.length > 0) {
    const chosen = new Set(chosenIds)
    return members.filter((member) => chosen.has(member.id))
  }
  return members.filter((member) => member.role === DEFAULT_ALERT_ROLE)
}

/** Membres actifs de l'équipe du centre, la direction d'abord. */
async function activeMembers(tx: Transaction, tenantId: string): Promise<AlertMember[]> {
  return tx
    .select({ id: staffMembers.id, email: staffMembers.email, fullName: staffMembers.fullName, role: staffMembers.role })
    .from(staffMembers)
    .where(and(eq(staffMembers.tenantId, tenantId), isNull(staffMembers.deletedAt)))
    .orderBy(asc(staffMembers.role), asc(staffMembers.email))
}

/** Les membres cochés, type par type ; un type absent n'est pas réglé. */
async function chosenByType(tx: Transaction, tenantId: string): Promise<Map<RequestAlertType, string[]>> {
  const rows = await tx
    .select({ type: requestAlertRecipients.requestType, memberId: requestAlertRecipients.staffMemberId })
    .from(requestAlertRecipients)
    .where(eq(requestAlertRecipients.tenantId, tenantId))
  const byType = new Map<RequestAlertType, string[]>()
  for (const row of rows) byType.set(row.type, [...(byType.get(row.type) ?? []), row.memberId])
  return byType
}

/**
 * Qui prévenir d'une nouvelle demande de ce type, dans ce centre. Sert aux
 * déclencheurs des demandes (réservation, domiciliation, courrier, offre) ;
 * le lot 5 s'en sert pour « pièces reçues ».
 */
export async function destinatairesAlerte(
  tenantId: string,
  typeDemande: RequestAlertType,
  options: { database?: Database } = {},
): Promise<AlertMember[]> {
  return withTenant(
    tenantId,
    async (tx) => {
      const [members, chosen] = await Promise.all([activeMembers(tx, tenantId), chosenByType(tx, tenantId)])
      return chooseAlertRecipients(members, chosen.get(typeDemande))
    },
    options.database,
  )
}

/**
 * Les destinataires sous la forme qu'attend le moteur pour un message au
 * centre (`recipients.addresses`). Une lecture qui échoue n'empêche pas
 * l'alerte : elle part alors à l'adresse du centre.
 */
export async function alertAddresses(
  tenantId: string,
  typeDemande: RequestAlertType,
  options: { database?: Database } = {},
): Promise<{ addresses: { email: string }[] }> {
  try {
    const members = await destinatairesAlerte(tenantId, typeDemande, options)
    return { addresses: members.map((member) => ({ email: member.email })) }
  } catch (error) {
    console.error(`Destinataires de l’alerte « ${typeDemande} » illisibles : l’adresse du centre est prévenue`, error)
    return { addresses: [] }
  }
}

export type AlertSettings = {
  members: AlertMember[]
  types: { type: RequestAlertType; label: string; configured: boolean; memberIds: string[] }[]
}

/** Ce que l'écran de réglage montre : les membres actifs, et qui reçoit quoi. */
export async function loadAlertSettings(
  tenantId: string,
  options: { database?: Database } = {},
): Promise<AlertSettings> {
  return withTenant(
    tenantId,
    async (tx) => {
      const [members, chosen] = await Promise.all([activeMembers(tx, tenantId), chosenByType(tx, tenantId)])
      return {
        members,
        types: requestAlertTypes.map((type) => {
          const ids = chosen.get(type)
          return {
            type,
            label: requestAlertTypeLabels[type],
            configured: Boolean(ids?.length),
            memberIds: chooseAlertRecipients(members, ids).map((member) => member.id),
          }
        }),
      }
    },
    options.database,
  )
}

/**
 * Enregistre le réglage complet : pour chaque type, les membres cochés.
 * Rend les types restés sans personne, que l'écran refuse ; rien n'est alors
 * écrit. Seuls des membres actifs du centre sont retenus.
 */
export async function saveAlertSettings(
  tenantId: string,
  choice: Partial<Record<RequestAlertType, readonly string[]>>,
  options: { database?: Database } = {},
): Promise<{ ok: true } | { ok: false; empty: RequestAlertType[] }> {
  return withTenant(
    tenantId,
    async (tx) => {
      const active = new Set((await activeMembers(tx, tenantId)).map((member) => member.id))
      const kept = requestAlertTypes.map((type) => ({
        type,
        ids: [...new Set(choice[type] ?? [])].filter((id) => active.has(id)),
      }))
      const empty = kept.filter((entry) => entry.ids.length === 0).map((entry) => entry.type)
      if (empty.length > 0) return { ok: false as const, empty }
      await tx.delete(requestAlertRecipients).where(eq(requestAlertRecipients.tenantId, tenantId))
      await tx
        .insert(requestAlertRecipients)
        .values(kept.flatMap((entry) => entry.ids.map((staffMemberId) => ({ requestType: entry.type, staffMemberId }))))
      return { ok: true as const }
    },
    options.database,
  )
}
