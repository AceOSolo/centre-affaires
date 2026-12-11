import { and, asc, eq, isNull, notInArray, sql } from 'drizzle-orm'

import { maintenant } from '../../db/columns.ts'
import { DB_UNIQUE_VIOLATION, dbErrorCode } from '../../db/errors.ts'
import { tenantContext } from '../../db/contexte.ts'
import { withClientScope, withTenant, type Database, type Transaction } from '../../db/index.ts'
import type { AuthenticatedUser } from '../../lib/auth/membre.ts'
import { currentTenantId } from '../../lib/tenant.ts'
import { clientMembers, clients, type ClientMember } from './schema.ts'
import { carryRequestPhone } from './telephone-demande.ts'

/**
 * Accès des personnes à l'espace client (ADR 015).
 *
 * Même séparation que pour l'équipe (ADR 008) : ce fichier ne connaît ni Next
 * ni la session, ce qui permet d'éprouver la résolution contre une vraie base.
 * `session.ts` fait la jonction.
 */

/**
 * Centre de la transaction en cours (celui de `withTenant()`) : la base ne
 * filtre plus les lectures par centre.
 */
const transactionTenantId = () => tenantContext.getStore() ?? currentTenantId()

/** Une entreprise à laquelle le compte connecté a accès. */
export type ClientAccount = {
  memberId: string
  clientId: string
  clientName: string
}

/**
 * Entreprises accessibles au compte connecté, dans une transaction déjà placée
 * dans le contexte d'un centre.
 *
 * Au passage, rattache le compte aux inscriptions faites à son adresse et pas
 * encore réclamées — y compris celles ajoutées depuis sa dernière connexion :
 * une seconde société domiciliée apparaît sans que la personne ait rien à
 * faire.
 *
 * Tableau vide quand le compte n'a accès à rien.
 */
export async function resolveClientAccounts(
  tx: Transaction,
  user: AuthenticatedUser,
  options: { emailVerified?: boolean } = {},
): Promise<ClientAccount[]> {
  // Le rattachement se fait sur l'adresse : sans vérification, quiconque la
  // contrôle lirait le courrier de l'entreprise. Même règle que pour l'équipe.
  if (options.emailVerified !== false) {
    // Lues avant l'`update` : MySQL refuse une sous-requête sur la table
    // qu'on met à jour (erreur 1093), là où PostgreSQL l'acceptait.
    const alreadyLinked = (
      await tx
        .select({ clientId: clientMembers.clientId })
        .from(clientMembers)
        .where(and(eq(clientMembers.authUserId, user.id), isNull(clientMembers.deletedAt)))
    ).map((row) => row.clientId)

    const [claimed] = (await tx
      .update(clientMembers)
      .set({
        authUserId: user.id,
        fullName: sql`coalesce(${clientMembers.fullName}, ${user.name})`,
      })
      .where(
        and(
          eq(clientMembers.tenantId, transactionTenantId()),
          eq(clientMembers.email, user.email),
          isNull(clientMembers.authUserId),
          isNull(clientMembers.deletedAt),
          // Un compte déjà rattaché à l'entreprise par une autre adresse ne
          // l'est pas une seconde fois.
          alreadyLinked.length > 0 ? notInArray(clientMembers.clientId, alreadyLinked) : undefined,
        ),
      )) as unknown as [{ affectedRows?: number }]
    // Première entrée dans un accès ouvert par l'équipe : le téléphone donné
    // dans une demande du site suit (recette du 11/12). Une seule fois, au
    // rattachement, pas à chaque page.
    if (Number(claimed?.affectedRows ?? 0) > 0) await carryRequestPhone(tx, user.email)
  }

  return tx
    .select({
      memberId: clientMembers.id,
      clientId: clients.id,
      clientName: clients.name,
    })
    .from(clientMembers)
    .innerJoin(
      clients,
      and(eq(clients.tenantId, clientMembers.tenantId), eq(clients.id, clientMembers.clientId)),
    )
    .where(
      and(
        eq(clientMembers.tenantId, transactionTenantId()),
        eq(clientMembers.authUserId, user.id),
        isNull(clientMembers.deletedAt),
        // Une fiche archivée ferme l'accès à ses personnes.
        isNull(clients.deletedAt),
      ),
    )
    .orderBy(asc(clients.name))
}

/**
 * Transaction de l'espace client : le centre courant **et** la portée des
 * entreprises du compte (R28, ADR 019).
 *
 * Toute lecture ou écriture faite pour une personne connectée à son espace
 * passe par ici, après la résolution de ses entreprises
 * (`resolveClientAccounts`, seule requête de l'espace faite sous
 * `withTenant()`). Les triggers de garde (`30-clients.sql`) refusent
 * d'écrire hors de ces entreprises ; **les lectures, elles, ne sont plus
 * filtrées par la base** (pas de RLS en MySQL, ADR 042) : chaque requête
 * passée à `inClientSpace` filtre elle-même sur les `clientId` du compte.
 *
 * Une liste vide ne voit rien : les appelants la refusent en amont.
 */
export function inClientSpace<T>(
  accounts: readonly Pick<ClientAccount, 'clientId'>[],
  run: (tx: Transaction) => Promise<T>,
  database?: Database,
): Promise<T> {
  return withClientScope(
    currentTenantId(),
    accounts.map((account) => account.clientId),
    run,
    database,
  )
}

/** Personnes inscrites sur une fiche, retirées exclues. */
export async function listClientMembers(clientId: string): Promise<ClientMember[]> {
  return withTenant(currentTenantId(), (tx) =>
    tx
      .select()
      .from(clientMembers)
      .where(and(eq(clientMembers.clientId, clientId), isNull(clientMembers.deletedAt)))
      .orderBy(asc(clientMembers.createdAt)),
  )
}

/** Levée quand l'adresse est déjà inscrite sur cette fiche. */
export class DuplicateClientMemberError extends Error {
  constructor(email: string) {
    super(`${email} a déjà accès à l’espace de ce client.`)
    this.name = 'DuplicateClientMemberError'
  }
}

export async function addClientMember(input: {
  clientId: string
  email: string
  fullName: string | null
}): Promise<void> {
  try {
    await withTenant(currentTenantId(), (tx) =>
      tx.insert(clientMembers).values({
        clientId: input.clientId,
        email: input.email.trim().toLowerCase(),
        fullName: input.fullName,
      }),
    )
  } catch (error) {
    // L'unicité est tenue par un index partiel : la vérifier avant laisserait
    // passer deux inscriptions simultanées.
    if (dbErrorCode(error) === DB_UNIQUE_VIOLATION) {
      throw new DuplicateClientMemberError(input.email)
    }
    throw error
  }
}

/** Retrait de l'accès : effet immédiat, la personne reste dans l'historique. */
export async function removeClientMember(id: string, clientId: string): Promise<void> {
  await withTenant(currentTenantId(), (tx) =>
    tx
      .update(clientMembers)
      .set({ deletedAt: maintenant() })
      .where(
        and(
          eq(clientMembers.id, id),
          eq(clientMembers.clientId, clientId),
          isNull(clientMembers.deletedAt),
        ),
      ),
  )
}

/** Adresses des personnes inscrites sur une fiche, pour les prévenir d'un courrier. */
export async function listClientMemberEmails(clientId: string): Promise<string[]> {
  const rows = await withTenant(currentTenantId(), (tx) =>
    tx
      .select({ email: clientMembers.email })
      .from(clientMembers)
      .where(and(eq(clientMembers.clientId, clientId), isNull(clientMembers.deletedAt))),
  )
  return rows.map((row) => row.email)
}
