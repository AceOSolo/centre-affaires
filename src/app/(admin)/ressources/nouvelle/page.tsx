import { LienRetour } from '../../../../components/ui/lien-retour.tsx'
import { requirePermission } from '../../../../lib/auth/staff.ts'
import { creationContext } from '../../../../modules/ressources/creation-contexte.ts'
import { ResourceForm } from '../../../../modules/ressources/resource-form.tsx'

export const metadata = { title: 'Nouvelle ressource' }

export default async function NewResourcePage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string | string[]; produit?: string | string[] }>
}) {
  await requirePermission('ressources.gerer')
  // Ouverte depuis le parc d'un rayon : ses seuls types, et retour à ce parc (ADR 096).
  const context = creationContext(await searchParams)
  return (
    <div className="flex flex-col gap-6">
      <div>
        <LienRetour href={context.retour} label="Ressources" />
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Nouvelle ressource</h1>
      </div>
      <ResourceForm creation={context} />
    </div>
  )
}
