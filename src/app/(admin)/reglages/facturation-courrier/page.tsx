import Link from 'next/link'

import { ArrowLeftIcon } from '../../../../components/ui/icons.tsx'
import { requirePermission } from '../../../../lib/auth/staff.ts'
import { loadMailBillingSettings } from '../../../../modules/courrier/facturation.ts'
import { MailBillingSettingsForm } from '../../../../modules/courrier/facturation-forms.tsx'

export const metadata = { title: 'Facturation du courrier' }

/**
 * « Facturation du courrier » (ADR 093) : quand les actes du courrier —
 * ouverture, pages, numérisation, réexpédition et son affranchissement —
 * partent au CRM, qui en fait la facture. Réglé par centre ; chaque client
 * peut avoir le sien, sur sa fiche.
 */
export default async function FacturationCourrierPage() {
  await requirePermission('centre.configurer')
  const settings = await loadMailBillingSettings()

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <Link
          href="/reglages?produit=domiciliation"
          className="inline-flex items-center gap-1.5 text-sm text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ArrowLeftIcon size={20} />
          Réglages
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Facturation du courrier</h1>
        <p className="mt-1 max-w-[70ch] text-sm text-muted-foreground">
          Le site ne fait pas les factures : il transmet au CRM (Dolibarr) les actes du courrier et les frais
          d’affranchissement relevés, et le CRM les facture. Ce réglage dit <strong>quand</strong> ils partent. Il
          vaut pour tout client qui n’a pas le sien, réglé sur sa fiche.
        </p>
      </div>
      <MailBillingSettingsForm defaultMode={settings.defaultMode} monthlyDay={settings.monthlyDay} />
      <p className="max-w-[70ch] text-xs text-muted-foreground">
        Les actes partent au passage du CRM, quand le flux « Consommations » est ouvert dans Réglages &gt; Connexion
        au CRM ; si la case « Le site crée les factures brouillon dans le CRM » y est cochée, le site en crée
        lui-même les factures brouillon, ce jour-là pour le mois écoulé. Un pli ouvert ou numérisé se corrige jusqu’à la fin de son mois : au pli, une correction annule
        l’acte transmis et en transmet un nouveau.
      </p>
    </div>
  )
}
