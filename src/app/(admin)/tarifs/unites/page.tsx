import Link from 'next/link'

import { requirePermission } from '../../../../lib/auth/staff.ts'
import { todayIsoDate } from '../../../../lib/dates.ts'
import { currentTenant } from '../../../../lib/tenant.ts'
import { centreSettingsValues } from '../../../../modules/facturation/parametres.ts'
import { defaultUnitPhrase, timeUnits } from '../../../../modules/facturation/unites.ts'
import { TimeUnitsForm } from '../../../../modules/facturation/unites-form.tsx'
import { defaultPlanPricesByUnit } from '../../../../modules/facturation/unites-queries.ts'
import { PassageRule } from '../../../../modules/facturation/unites-tableau.tsx'

export const metadata = { title: 'Unités de temps' }

/**
 * Unités de temps (ADR 088, ADR 097) : la règle de passage enregistrée, puis
 * une ligne par unité (durée, seuil vers la suivante), les réglages rares
 * repliés. Réservé à l'exploitant (`centre.configurer`) : ces valeurs engagent
 * chaque prix.
 */
export default async function TimeUnitsPage() {
  await requirePermission('centre.configurer')
  const tenant = await currentTenant()
  const prices = await defaultPlanPricesByUnit(todayIsoDate(tenant.timezone))
  const defaultPhrases = Object.fromEntries(timeUnits.map((unit) => [unit, defaultUnitPhrase(unit, tenant)]))

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Unités de temps</h1>
        <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">
          Pour chaque unité, combien elle dure et au-delà de combien on passe à la suivante. Les
          prix se règlent dans les{' '}
          <Link href="/tarifs" className="underline underline-offset-2">
            grilles tarifaires
          </Link>
          , où le simulateur vérifie le résultat.
        </p>
      </div>
      <PassageRule rules={tenant} />
      <TimeUnitsForm values={centreSettingsValues(tenant)} defaultPhrases={defaultPhrases} prices={prices} />
    </div>
  )
}
