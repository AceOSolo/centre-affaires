import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'

import { withTenant, type Database, type Transaction } from '../../db/index.ts'
import { staffMembers, type StaffRole } from '../../db/staff.ts'
import { tenants } from '../../db/tenants.ts'
import { productOf, products } from '../ressources/produits.ts'
import type { ResourceType } from '../ressources/schema.ts'
import { notificationDeliveries, type NotificationDeliveryStatus, type NotificationEvent } from './schema.ts'
import { requestAlertRecipients, requestAlertTypes, type RequestAlertType } from './schema-alertes.ts'

/**
 * Destinataires du courriel « demande à valider » (recette du 27/11,
 * ADR 090) : par type de demande — un par produit, plus « Autres demandes » —,
 * les membres de l'équipe que l'on a cochés dans Réglages > Tous les services
 * > « Alertes des demandes ».
 *
 * Sans réglage pour un type, tous les exploitants le reçoivent ; sans
 * exploitant, la direction (recette du 11/12, ADR 107). Un membre retiré de
 * l'équipe ne reçoit plus rien ; si tous les cochés d'un type sont retirés, le
 * défaut reprend. Personne dans l'équipe : le moteur revient à l'adresse du
 * centre (`moteur.ts`). Et si malgré tout aucun courriel ne part, un bandeau
 * le dit à l'équipe (`demandeNonAnnoncee`).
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

/** À défaut d'exploitant, le second recours, avant l'adresse du centre (ADR 107). */
export const FALLBACK_ALERT_ROLE: StaffRole = 'super_admin'

/** Type de demande d'une réservation : le produit de sa ressource. */
export function alertTypeOfResource(type: ResourceType): RequestAlertType {
  return productOf(type).key
}

export type AlertMember = { id: string; email: string; fullName: string | null; role: StaffRole }

/**
 * D'où viennent les destinataires : le réglage, les exploitants par défaut, la
 * direction faute d'exploitant, ou personne — l'adresse du centre prend alors
 * le relais dans le moteur.
 */
export type AlertSource = 'reglage' | 'exploitants' | 'direction' | 'personne'

/**
 * La règle, seule : les membres cochés pour ce type s'il en reste, sinon tous
 * les exploitants, sinon la direction. `members` ne contient que les membres
 * actifs : un membre coché puis retiré de l'équipe n'y est plus.
 */
export function resolveAlertRecipients(
  members: readonly AlertMember[],
  chosenIds: readonly string[] | undefined,
): { members: AlertMember[]; source: AlertSource } {
  if (chosenIds && chosenIds.length > 0) {
    const chosen = new Set(chosenIds)
    const kept = members.filter((member) => chosen.has(member.id))
    if (kept.length > 0) return { members: kept, source: 'reglage' }
  }
  const operators = members.filter((member) => member.role === DEFAULT_ALERT_ROLE)
  if (operators.length > 0) return { members: operators, source: 'exploitants' }
  const direction = members.filter((member) => member.role === FALLBACK_ALERT_ROLE)
  if (direction.length > 0) return { members: direction, source: 'direction' }
  return { members: [], source: 'personne' }
}

/** Les seuls membres de `resolveAlertRecipients`. */
export function chooseAlertRecipients(
  members: readonly AlertMember[],
  chosenIds: readonly string[] | undefined,
): AlertMember[] {
  return resolveAlertRecipients(members, chosenIds).members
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
  /** Adresse du centre, dernier recours quand personne de l'équipe n'est à prévenir. */
  centreEmail: string | null
  types: {
    type: RequestAlertType
    label: string
    configured: boolean
    memberIds: string[]
    /** D'où viennent ceux qui reçoivent aujourd'hui (`memberIds`). */
    source: AlertSource
  }[]
}

/** Ce que l'écran de réglage montre : les membres actifs, et qui reçoit quoi aujourd'hui. */
export async function loadAlertSettings(
  tenantId: string,
  options: { database?: Database } = {},
): Promise<AlertSettings> {
  return withTenant(
    tenantId,
    async (tx) => {
      const [members, chosen, [tenant]] = await Promise.all([
        activeMembers(tx, tenantId),
        chosenByType(tx, tenantId),
        tx.select({ email: tenants.email }).from(tenants).where(eq(tenants.id, tenantId)),
      ])
      return {
        members,
        centreEmail: tenant?.email?.trim() || null,
        types: requestAlertTypes.map((type) => {
          const resolved = resolveAlertRecipients(members, chosen.get(type))
          return {
            type,
            label: requestAlertTypeLabels[type],
            configured: resolved.source === 'reglage',
            memberIds: resolved.members.map((member) => member.id),
            source: resolved.source,
          }
        }),
      }
    },
    options.database,
  )
}

/**
 * « Reçoivent aujourd'hui » d'une ligne de réglage, en clair : les noms, et
 * d'où ils viennent quand ce n'est pas le réglage.
 */
export function describeAlertReceivers(
  names: readonly string[],
  source: AlertSource,
  centreEmail: string | null,
): string {
  const list = names.join(', ')
  switch (source) {
    case 'reglage':
      return `Reçoit aujourd’hui : ${list}`
    case 'exploitants':
      return `Reçoit aujourd’hui : ${list} — par défaut, les exploitants`
    case 'direction':
      return `Reçoit aujourd’hui : ${list} — par défaut, la direction, faute d’exploitant`
    case 'personne':
      return centreEmail
        ? `Reçoit aujourd’hui : l’adresse du centre, ${centreEmail} — personne dans l’équipe`
        : 'Personne ne reçoit : l’équipe est vide et le centre n’a pas d’adresse'
  }
}

/**
 * Les messages « demande à valider » : ceux dont les destinataires sont
 * réglés dans « Alertes des demandes » (`alertAddresses`).
 */
export const requestAlertEvents = [
  'booking_request_submitted',
  'domiciliation_request_submitted',
  'mail_request_submitted',
  'offer_requested',
  'proposal_accepted',
  'client_document_received',
  'domiciliation_contract_signed',
] as const satisfies readonly NotificationEvent[]

/**
 * Un envoi du journal a-t-il prévenu quelqu'un ? Non s'il n'est pas parti
 * (pas d'adresse, modèle désactivé, SMTP non configuré) ou si toutes ses
 * adresses ont été refusées ; un refus partiel a prévenu les autres.
 */
export function announcedToNobody(delivery: {
  status: NotificationDeliveryStatus
  recipients: readonly string[]
  failedRecipients: readonly string[]
}): boolean {
  if (delivery.status === 'sent') return false
  if (delivery.status === 'failed') {
    const failed = new Set(delivery.failedRecipients)
    return delivery.recipients.every((recipient) => failed.has(recipient))
  }
  return true
}

/** La dernière alerte de demande, quand elle n'a prévenu personne. */
export type UnannouncedRequest = {
  event: NotificationEvent
  sentAt: Date
  status: NotificationDeliveryStatus
  error: string | null
}

/**
 * Bandeau « Une demande n'a pu être annoncée à personne » (ADR 107) : la
 * dernière alerte de demande du journal, si elle n'a prévenu personne. Il
 * disparaît dès qu'une alerte part de nouveau, puisqu'elle devient la
 * dernière. Lecture filtrée sur le centre (décision 1).
 */
export async function demandeNonAnnoncee(
  tenantId: string,
  options: { database?: Database } = {},
): Promise<UnannouncedRequest | null> {
  const [last] = await withTenant(
    tenantId,
    (tx) =>
      tx
        .select({
          event: notificationDeliveries.event,
          sentAt: notificationDeliveries.sentAt,
          status: notificationDeliveries.status,
          error: notificationDeliveries.error,
          recipients: notificationDeliveries.recipients,
          failedRecipients: notificationDeliveries.failedRecipients,
        })
        .from(notificationDeliveries)
        .where(
          and(
            eq(notificationDeliveries.tenantId, tenantId),
            inArray(notificationDeliveries.event, [...requestAlertEvents]),
          ),
        )
        .orderBy(desc(notificationDeliveries.sentAt), desc(notificationDeliveries.id))
        .limit(1),
    options.database,
  )
  if (!last || !announcedToNobody(last)) return null
  return { event: last.event, sentAt: last.sentAt, status: last.status, error: last.error }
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
