import { and, eq, isNull } from 'drizzle-orm'

import { withTenant, type Database } from '../../db/index.ts'
import { staffMembers } from '../../db/staff.ts'
import { clientMembers } from '../../modules/clients/schema.ts'
import { currentTenantId } from '../tenant.ts'

/**
 * « Mot de passe oublié » pour une personne invitée qui n'a encore aucun
 * compte (recette du 27/11, ADR 090).
 *
 * Une personne à qui l'équipe a ouvert l'accès d'une entreprise, ou une place
 * dans l'équipe, est inscrite par son adresse ; son compte ne naît qu'avec le
 * lien de l'invitation. Tant qu'il n'existe pas, « Mot de passe oublié »
 * n'envoyait rien : Better Auth ne prépare de lien que pour un compte. La
 * personne restait sans moyen d'entrer.
 *
 * Appelée avant la demande de lien (`server.ts`) : si l'adresse a un accès en
 * cours dans ce centre et pas de compte, le compte est créé, sans mot de
 * passe, comme le ferait l'invitation. Better Auth envoie ensuite le lien.
 * La réponse reste la même que l'adresse soit connue ou non.
 */

/** Ce dont la création a besoin, tiré du contexte de Better Auth. */
export type AccountAdapter = {
  findUserByEmail(email: string): Promise<unknown>
  createUser(
    user: { email: string; name: string; emailVerified: boolean },
    source: { method: 'admin' },
  ): Promise<unknown>
}

/** Rend `true` quand le compte vient d'être créé. Ne lève pas : au pire, rien ne part, comme avant. */
export async function ensureInvitedAccount(
  rawEmail: unknown,
  adapter: AccountAdapter,
  options: { database?: Database; tenantId?: string } = {},
): Promise<boolean> {
  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : ''
  if (!email || email.length > 255) return false
  try {
    if (await adapter.findUserByEmail(email)) return false
    const tenantId = options.tenantId ?? currentTenantId()
    const invited = await withTenant(
      tenantId,
      async (tx) => {
        const [member] = await tx
          .select({ fullName: clientMembers.fullName })
          .from(clientMembers)
          .where(and(eq(clientMembers.tenantId, tenantId), eq(clientMembers.email, email), isNull(clientMembers.deletedAt)))
          .limit(1)
        if (member) return member
        const [staff] = await tx
          .select({ fullName: staffMembers.fullName })
          .from(staffMembers)
          .where(and(eq(staffMembers.tenantId, tenantId), eq(staffMembers.email, email), isNull(staffMembers.deletedAt)))
          .limit(1)
        return staff
      },
      options.database,
    )
    if (!invited) return false
    await adapter.createUser({ email, name: invited.fullName?.trim() ?? '', emailVerified: false }, { method: 'admin' })
    return true
  } catch (error) {
    console.error('Compte de la personne invitée non créé : « Mot de passe oublié » ne lui envoie rien', error)
    return false
  }
}
