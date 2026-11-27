import Link from 'next/link'

import { ArrowLeftIcon } from '../../../../components/ui/icons.tsx'
import { requirePermission } from '../../../../lib/auth/staff.ts'
import { centsToInput } from '../../../../modules/facturation/tarifs.ts'
import { loadForwardModes } from '../../../../modules/courrier/reexpedition.ts'
import { forwardModeFieldNames, forwardModeLabels } from '../../../../modules/courrier/reexpedition-regles.ts'
import { ForwardModesForm } from '../../../../modules/courrier/reexpedition-reglages-form.tsx'

export const metadata = { title: 'Réexpédition du courrier' }

/**
 * « Réexpédition du courrier » (ADR 092) : les modes d'envoi que le client
 * choisit en demandant une réexpédition, et leur prix indicatif. Réglé par
 * centre, par qui configure le centre (`centre.configurer`).
 */
export default async function ReexpeditionReglagesPage() {
  await requirePermission('centre.configurer')
  const modes = await loadForwardModes()

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <div>
        <Link
          href="/reglages?produit=domiciliation"
          className="inline-flex items-center gap-1.5 text-sm text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ArrowLeftIcon size={20} />
          Réglages
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Réexpédition du courrier</h1>
        <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">
          Le client choisit le mode d’envoi en demandant la réexpédition d’un pli, parmi ceux proposés ici. Le prix
          est <strong>indicatif</strong> : il est annoncé au client ; les frais réels sont ceux que l’accueil relève à
          l’envoi, avec le numéro de suivi et la preuve de dépôt.
        </p>
      </div>
      <ForwardModesForm
        rows={modes.map((setting) => {
          const names = forwardModeFieldNames(setting.mode)
          return {
            mode: setting.mode,
            label: forwardModeLabels[setting.mode],
            enabledName: names.enabled,
            priceName: names.price,
            enabled: setting.enabled,
            price: setting.indicativePriceCents === null ? '' : centsToInput(setting.indicativePriceCents),
          }
        })}
      />
    </div>
  )
}
