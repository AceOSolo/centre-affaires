import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'

import { tenantContext } from '../../db/contexte.ts'
import type { Transaction } from '../../db/index.ts'
import { DEFAULT_TENANT_ID } from '../../db/tenants.ts'
import { proposals } from '../facturation/schema-devis.ts'
import { bookings } from '../reservations/schema.ts'
import { clientMembers, clients } from './schema.ts'

/**
 * Le téléphone d'une demande du site suit la personne dans son espace
 * (recette du 11/12, lot 2).
 *
 * Avant, il n'était gardé que pour une personne déjà connectée (ADR 087) :
 * une demande faite sans compte, dont l'accès s'ouvrait ensuite — par le lien
 * de l'accusé de réception (`ensureSignupClient`), l'invitation de l'équipe
 * (`createInvitedClient`), le rattachement depuis « Comptes »
 * (`attachAccountToClient`) ou la première entrée dans un accès ouvert par
 * l'équipe (`resolveClientAccounts`) —, perdait le numéro.
 *
 * À chacune de ces ouvertures, le dernier téléphone donné dans une demande à
 * cette adresse est porté :
 *
 * - sur l'accès de la personne (`client_members.phone`, « Mon compte »),
 *   s'il n'en a pas ;
 * - sur la fiche de l'entreprise, si elle n'en a pas.
 *
 * Jamais d'écrasement : un numéro déjà saisi reste. Un demandeur anonymisé
 * (durée de conservation échue) ne donne plus rien.
 */

const currentTenant = () => tenantContext.getStore() ?? DEFAULT_TENANT_ID

/** Ce que peut porter un accès (`varchar(40)`) ; au-delà, le numéro est ignoré. */
const LONGUEUR_MAX = 40

/** Un numéro utilisable : sans blancs autour, non vide, pas trop long. */
export function usablePhone(phone: string | null | undefined): string | null {
  const value = phone?.trim() ?? ''
  return value && value.length <= LONGUEUR_MAX ? value : null
}

/** Dernier téléphone donné dans une demande du site (réservation ou devis) à cette adresse. */
export async function latestRequestPhone(tx: Transaction, email: string): Promise<string | null> {
  const tenantId = currentTenant()
  const address = email.trim().toLowerCase()
  const [booking] = await tx
    .select({ phone: bookings.requesterPhone, at: bookings.createdAt })
    .from(bookings)
    .where(
      and(
        eq(bookings.tenantId, tenantId),
        eq(bookings.requesterEmail, address),
        isNotNull(bookings.requesterPhone),
        sql`trim(${bookings.requesterPhone}) <> ''`,
        isNull(bookings.requesterAnonymizedAt),
      ),
    )
    .orderBy(desc(bookings.createdAt))
    .limit(1)
  const [proposal] = await tx
    .select({ phone: proposals.requesterPhone, at: proposals.createdAt })
    .from(proposals)
    .where(
      and(
        eq(proposals.tenantId, tenantId),
        eq(proposals.requesterEmail, address),
        isNotNull(proposals.requesterPhone),
        sql`trim(${proposals.requesterPhone}) <> ''`,
      ),
    )
    .orderBy(desc(proposals.createdAt))
    .limit(1)
  const latest = [booking, proposal]
    .filter((row) => row !== undefined)
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0]
  return usablePhone(latest?.phone)
}

/**
 * Porte le téléphone des demandes faites à cette adresse sur ses accès en
 * cours (tous, ou ceux d'une entreprise) et sur leurs fiches, là où il manque.
 * Rend le numéro porté, `null` quand aucune demande n'en donne.
 */
export async function carryRequestPhone(
  tx: Transaction,
  email: string,
  options: { clientId?: string } = {},
): Promise<string | null> {
  const phone = await latestRequestPhone(tx, email)
  if (!phone) return null
  const tenantId = currentTenant()
  const ofAddress = and(
    eq(clientMembers.tenantId, tenantId),
    eq(clientMembers.email, email.trim().toLowerCase()),
    isNull(clientMembers.deletedAt),
    options.clientId ? eq(clientMembers.clientId, options.clientId) : undefined,
  )
  const members = await tx.select({ clientId: clientMembers.clientId }).from(clientMembers).where(ofAddress)
  if (members.length === 0) return phone
  await tx
    .update(clientMembers)
    .set({ phone })
    .where(and(ofAddress, isNull(clientMembers.phone), isNull(clientMembers.anonymizedAt)))
  await tx
    .update(clients)
    .set({ phone })
    .where(
      and(
        eq(clients.tenantId, tenantId),
        inArray(clients.id, [...new Set(members.map((member) => member.clientId))]),
        isNull(clients.deletedAt),
        or(isNull(clients.phone), sql`trim(${clients.phone}) = ''`),
      ),
    )
  return phone
}
