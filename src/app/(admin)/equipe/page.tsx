import { CheckIcon } from '../../../components/ui/icons.tsx'
import { staffRoleLabels, staffRoles, type StaffRole } from '../../../db/staff.ts'
import { assignableRoles, findTeamMember, listTeamMembers } from '../../../lib/auth/equipe.ts'
import { latestStaffInvitations } from '../../../lib/auth/equipe-invitation.ts'
import { can, inDolibarr, permissionLabels, permissions } from '../../../lib/auth/permissions.ts'
import { requirePermission } from '../../../lib/auth/staff.ts'
import { currentTimeZone } from '../../../lib/tenant.ts'
import { describeMemberAccess, memberAccessState } from '../../../modules/clients/invitation-etat.ts'
import { RemovedStaffSection } from '../../../modules/rgpd/staff-section.tsx'
import { ResendStaffInvitationForm } from './resend-staff-invitation-form.tsx'
import { TeamMemberForm } from './team-member-form.tsx'
import { TeamRowActions } from './team-row-actions.tsx'

export const metadata = { title: 'Équipe' }

/** Pastille du rôle : la teinte double le libellé, elle ne le remplace pas. */
const roleBadge: Record<StaffRole, string> = {
  super_admin: 'bg-primary text-primary-foreground',
  admin: 'border border-primary text-primary',
  staff: 'bg-accent/15 text-primary',
}

/**
 * L'équipe du centre (R27, ADR 019) : qui entre dans le back-office, avec quel
 * rôle. Ouvert à l'exploitant, qui inscrit et retire l'accueil, et à la
 * direction, qui seule nomme et retire les exploitants (ADR 054).
 *
 * Remplace l'usage courant de `infra/ajouter-membre-staff.mjs`, gardé pour
 * l'amorçage : la première direction ne peut pas s'inscrire elle-même.
 *
 * Ajouter un membre lui envoie un lien pour choisir son mot de passe
 * (ADR 068) ; la colonne « Accès » dit où en est l'invitation, et la
 * renvoie tant que la personne ne s'est pas connectée.
 */
export default async function EquipePage({
  searchParams,
}: {
  searchParams: Promise<{ retire?: string; anonymise?: string }>
}) {
  const { member: me } = await requirePermission('equipe.gerer')
  const { retire, anonymise } = await searchParams
  const [team, removed] = await Promise.all([
    listTeamMembers(),
    retire ? findTeamMember(retire) : undefined,
  ])
  const assignable = assignableRoles(me.role)
  const isDirection = can(me.role, 'equipe.exploitants')
  const roles = assignable.map((role) => ({ value: role, label: staffRoleLabels[role] }))
  const timeZone = await currentTimeZone()
  const invitations = await latestStaffInvitations(
    team.filter((member) => !member.authUserId).map((member) => member.id),
  )

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Équipe</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Les personnes qui ont accès au back-office et leur rôle. L’accueil tient le quotidien —
          planning, demandes, courrier, fiches clients ; l’exploitant fait tout, dont les tarifs,
          les contrats et la configuration du centre, et inscrit l’accueil ; la direction fait de
          même et seule nomme, rétrograde ou retire un exploitant.
        </p>
      </div>

      {removed?.deletedAt && (
        <p
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-md border border-primary/20 bg-primary/5 px-4 py-3 text-sm text-primary"
        >
          <CheckIcon size={20} />
          {removed.fullName ?? removed.email} n’a plus accès au back-office. Son passage reste dans
          l’historique.
        </p>
      )}

      <section aria-labelledby="membres" className="flex flex-col gap-3">
        <h2 id="membres" className="text-sm font-semibold tracking-tight">
          Membres <span className="font-normal text-muted-foreground">({team.length})</span>
        </h2>
        <div className="overflow-x-auto rounded-lg border border-border bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-3 font-medium">Nom</th>
                <th className="px-4 py-3 font-medium">Adresse</th>
                <th className="px-4 py-3 font-medium">Rôle</th>
                <th className="px-4 py-3 font-medium">Accès</th>
                <th className="px-4 py-3">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {team.map((member) => {
                const self = member.id === me.id
                // On n'a la main que sur un membre dont on peut donner le rôle.
                const inHand = assignable.includes(member.role)
                const otherRoles = roles.filter((role) => role.value !== member.role)
                const accessState = memberAccessState(member, invitations.get(member.id))
                const access = describeMemberAccess(accessState, timeZone)
                return (
                  <tr key={member.id}>
                    <td className="px-4 py-3">
                      {member.fullName ?? '—'}
                      {self && <span className="ml-2 text-xs text-muted-foreground">(vous)</span>}
                    </td>
                    <td className="px-4 py-3">{member.email}</td>
                    <td className="px-4 py-3">
                      {/* Libellé et couleur : le rôle ne se lit pas qu'à la teinte. */}
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${roleBadge[member.role]}`}
                      >
                        {staffRoleLabels[member.role]}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {/* L'état se lit en texte : la couleur ne fait que le doubler. */}
                      <span className={access.active ? 'text-primary' : 'font-medium text-foreground'}>
                        {access.label}
                      </span>
                      {access.detail && <p className="mt-0.5 text-xs text-muted-foreground">{access.detail}</p>}
                      {!access.active && !self && inHand && (
                        <ResendStaffInvitationForm memberId={member.id} email={member.email} />
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {self ? (
                        <span className="text-xs text-muted-foreground">
                          {isDirection
                            ? 'Votre compte : un autre membre de la direction le gère.'
                            : 'Votre compte : la direction le gère.'}
                        </span>
                      ) : !inHand ? (
                        <span className="text-xs text-muted-foreground">Géré par la direction.</span>
                      ) : (
                        <TeamRowActions
                          memberId={member.id}
                          name={member.fullName ?? member.email}
                          roles={otherRoles}
                        />
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Membres retirés et leur anonymisation (R29, ADR 040). */}
      <RemovedStaffSection
        canAnonymize={can(me.role, 'rgpd.anonymiser')}
        timeZone={timeZone}
        anonymized={anonymise === '1'}
      />

      <section aria-labelledby="inscrire" className="flex flex-col gap-3">
        <h2 id="inscrire" className="text-sm font-semibold tracking-tight">
          Ajouter un membre
        </h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Deux façons d’ouvrir l’accès. Par lien : la personne reçoit un courriel pour choisir
          son mot de passe, valable sept jours ; lien expiré, renvoyez l’invitation depuis la
          liste ci-dessus. Par mot de passe provisoire : vous le fixez et le lui remettez
          vous-même, elle en choisit un autre à sa première connexion. Dans les deux cas, elle
          entre depuis la page de connexion de l’équipe (
          <span className="font-medium text-foreground">/auth/equipe</span>).
          {!isDirection && ' Vous ajoutez l’accueil ; un exploitant est nommé par la direction.'}
        </p>
        <div className="rounded-lg border border-border bg-white px-5 py-4">
          <TeamMemberForm roles={roles} />
        </div>
      </section>

      <section aria-labelledby="droits" className="flex flex-col gap-3">
        <h2 id="droits" className="text-sm font-semibold tracking-tight">
          Ce que chaque rôle permet
        </h2>
        <div className="overflow-x-auto rounded-lg border border-border bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-3 font-medium">Droit</th>
                {staffRoles.map((role) => (
                  <th key={role} className="px-4 py-3 font-medium">
                    {staffRoleLabels[role]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {/* La facturation, dans Dolibarr, n'est plus un droit du site (ADR 046). */}
              {permissions.filter((permission) => !inDolibarr(permission)).map((permission) => (
                <tr key={permission}>
                  <td className="px-4 py-2">{permissionLabels[permission]}</td>
                  {staffRoles.map((role) => (
                    <td key={role} className="px-4 py-2">
                      {can(role, permission) ? (
                        <span className="inline-flex items-center gap-1 text-primary">
                          <CheckIcon size={16} />
                          Oui
                        </span>
                      ) : (
                        <span className="text-muted-foreground">Non</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
