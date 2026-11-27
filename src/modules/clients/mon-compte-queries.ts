import { and, asc, eq, inArray, isNull } from 'drizzle-orm'

import type { Database } from '../../db/index.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { inClientSpace, type ClientAccount } from './comptes.ts'
import type { ProfileInput } from './mon-compte.ts'
import { splitFullName, type PersonName } from './prenom-nom.ts'
import { clientMembers } from './schema.ts'

/**
 * « Mon compte » en base (ADR 077, ADR 084) : le prénom, le nom et le téléphone de la personne
 * sont ceux de ses accès (`client_members`), un par entreprise. L'équipe les
 * voit sur la fiche du client. Lus et écrits sous la portée du compte : la
 * personne ne touche qu'à ses propres accès.
 */

const ownAccesses = (accounts: readonly ClientAccount[]) =>
  and(
    eq(clientMembers.tenantId, currentTenantId()),
    inArray(
      clientMembers.id,
      accounts.map((account) => account.memberId),
    ),
    inArray(
      clientMembers.clientId,
      accounts.map((account) => account.clientId),
    ),
    isNull(clientMembers.deletedAt),
  )

/**
 * Prénom, nom et téléphone de la personne : le premier renseigné de ses accès.
 * Un accès ouvert avant l'ADR 084 n'a que son nom complet : le prénom et le
 * nom en sont tirés (`splitFullName`), à corriger par la personne.
 */
export async function loadMemberProfile(
  accounts: readonly ClientAccount[],
  database?: Database,
): Promise<PersonName & { fullName: string | null; phone: string | null }> {
  if (accounts.length === 0) return { firstName: '', lastName: '', fullName: null, phone: null }
  const rows = await inClientSpace(
    accounts,
    (tx) =>
      tx
        .select({
          firstName: clientMembers.firstName,
          lastName: clientMembers.lastName,
          fullName: clientMembers.fullName,
          phone: clientMembers.phone,
        })
        .from(clientMembers)
        .where(ownAccesses(accounts))
        .orderBy(asc(clientMembers.createdAt), asc(clientMembers.id)),
    database,
  )
  const named = rows.find((row) => row.firstName || row.lastName)
  const fullName = rows.find((row) => row.fullName)?.fullName ?? null
  return {
    ...(named ? { firstName: named.firstName ?? '', lastName: named.lastName ?? '' } : splitFullName(fullName)),
    fullName,
    phone: rows.find((row) => row.phone)?.phone ?? null,
  }
}

/** Écrit le prénom, le nom (et le nom complet recomposé) et le téléphone sur chacun des accès de la personne. Rend le nombre d'accès mis à jour. */
export async function saveMemberProfile(
  accounts: readonly ClientAccount[],
  input: ProfileInput,
  database?: Database,
): Promise<number> {
  if (accounts.length === 0) return 0
  const [result] = (await inClientSpace(
    accounts,
    (tx) =>
      tx
        .update(clientMembers)
        .set({ firstName: input.firstName, lastName: input.lastName, fullName: input.fullName, phone: input.phone })
        .where(ownAccesses(accounts)),
    database,
  )) as unknown as [{ affectedRows?: number }]
  return Number(result?.affectedRows ?? 0)
}

/**
 * Téléphone saisi dans une demande par une personne connectée (ADR 087) :
 * enregistré sur ceux de ses accès qui n'en ont pas encore, pour pré-remplir
 * la prochaine. Un téléphone déjà enregistré dans « Mon compte » n'est jamais
 * remplacé. Rend le nombre d'accès complétés.
 */
export async function fillMissingMemberPhone(
  accounts: readonly ClientAccount[],
  phone: string,
  database?: Database,
): Promise<number> {
  const value = phone.trim()
  if (accounts.length === 0 || !value || value.length > 40) return 0
  const [result] = (await inClientSpace(
    accounts,
    (tx) =>
      tx
        .update(clientMembers)
        .set({ phone: value })
        .where(and(ownAccesses(accounts), isNull(clientMembers.phone), isNull(clientMembers.anonymizedAt))),
    database,
  )) as unknown as [{ affectedRows?: number }]
  return Number(result?.affectedRows ?? 0)
}
