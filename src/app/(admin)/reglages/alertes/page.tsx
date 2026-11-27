import Link from 'next/link'

import { ArrowLeftIcon } from '../../../../components/ui/icons.tsx'
import { staffRoleLabels } from '../../../../db/staff.ts'
import { requirePermission } from '../../../../lib/auth/staff.ts'
import { currentTenantId } from '../../../../lib/tenant.ts'
import { loadAlertSettings } from '../../../../modules/notifications/alertes.ts'
import { AlertSettingsForm } from '../../../../modules/notifications/alertes-form.tsx'

export const metadata = { title: 'Alertes des demandes' }

/**
 * Qui reçoit le courriel « demande à valider » (recette du 27/11, ADR 090) :
 * pour chaque type de demande — un par produit, plus « Autres demandes » —,
 * les membres de l'équipe cochés. Réglé par qui gère l'équipe.
 */
export default async function AlertesPage() {
  await requirePermission('equipe.gerer')
  const settings = await loadAlertSettings(currentTenantId())
  const members = settings.members.map((member) => ({
    id: member.id,
    name: member.fullName?.trim() || member.email,
    roleLabel: staffRoleLabels[member.role],
  }))

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <div>
        <Link
          href="/reglages"
          className="inline-flex items-center gap-1.5 text-sm text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ArrowLeftIcon size={20} />
          Réglages
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Alertes des demandes</h1>
        <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">
          À chaque nouvelle demande — réservation, domiciliation, courrier, offre —, un courriel part aux
          personnes cochées sur sa ligne, avec le lien direct vers la demande. Tant qu’une ligne n’a jamais
          été réglée, tous les exploitants la reçoivent. Un membre retiré de l’équipe ne reçoit plus rien ;
          un membre ajouté ensuite ne reçoit rien tant que vous ne l’avez pas coché.
        </p>
      </div>

      <section
        aria-labelledby="alertes-reglage"
        className="flex flex-col gap-3 rounded-lg border border-border bg-white px-5 py-4"
      >
        <h2 id="alertes-reglage" className="text-lg font-semibold tracking-tight">
          Qui reçoit quoi
        </h2>
        {members.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            L’équipe est vide : ajoutez ses membres depuis{' '}
            <Link href="/equipe" className="font-medium text-primary underline-offset-2 hover:underline">
              Équipe
            </Link>
            . En attendant, les demandes partent à l’adresse du centre.
          </p>
        ) : (
          <AlertSettingsForm members={members} types={settings.types} />
        )}
      </section>

      <p className="max-w-[70ch] text-sm text-muted-foreground">
        Personne à prévenir pour un type (aucun exploitant, par exemple) : le courriel part à l’adresse du
        centre, réglée dans{' '}
        <Link href="/configuration" className="font-medium text-primary underline-offset-2 hover:underline">
          Configuration
        </Link>
        .
      </p>
    </div>
  )
}
