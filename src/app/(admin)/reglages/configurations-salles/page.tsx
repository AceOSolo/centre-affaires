import { LienRetour } from '../../../../components/ui/lien-retour.tsx'
import { requirePermission } from '../../../../lib/auth/staff.ts'
import { currentTenant } from '../../../../lib/tenant.ts'
import { roomLayoutsOf } from '../../../../modules/ressources/capacites.ts'
import { RoomLayoutsForm } from '../../../../modules/ressources/capacites-form.tsx'

export const metadata = { title: 'Configurations des salles' }

/**
 * Configurations des salles proposées au client (ADR 087) : le formulaire de
 * demande d'une salle commence par le nombre de personnes, la configuration
 * et les équipements, et ne propose que les salles dont la capacité dans
 * cette configuration suffit. Chaque salle donne sa capacité sur sa fiche.
 */
export default async function RoomLayoutsPage() {
  await requirePermission('ressources.gerer')
  const tenant = await currentTenant()
  const layouts = roomLayoutsOf(tenant.roomLayouts)

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <LienRetour href="/reglages" label="Réglages" />
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Configurations des salles</h1>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">
          Les dispositions que le client choisit en demandant une salle. Chaque salle indique, sur sa fiche (« Capacités
          par configuration »), combien de personnes elle reçoit dans chacune ; une salle sans capacité pour une
          configuration n’y est pas proposée. Renommer une configuration garde les capacités déjà saisies.
        </p>
        {!Array.isArray(tenant.roomLayouts) && (
          <p className="mt-2 max-w-prose text-sm text-foreground">C’est la liste par défaut : elle s’applique tant que vous n’y touchez pas.</p>
        )}
      </div>
      <RoomLayoutsForm layouts={layouts} />
    </div>
  )
}
