import Link from 'next/link'

import { CheckIcon, ClockIcon, CreditCardIcon, FileTextIcon } from '../../components/ui/icons.tsx'
import { formatIsoMonth } from '../../lib/dates.ts'
import { formatCents } from '../facturation/tarifs.ts'
import { formatTotals } from './compte-depenses.tsx'
import type { MonthRow, MonthStateTone } from './compte-mois.ts'
import type { ClientReceivedInvoice } from './factures-queries.ts'
import { outstandingReceived, receivedInvoiceToneStyles } from './factures.ts'

/**
 * « Dépenses et factures », d'abord une ligne par mois (ADR 093) : dépenses
 * estimées, montant facturé, état ; le détail du mois s'ouvre au clic
 * (`?mois=AAAA-MM#detail`). Mobile d'abord (R25) : un vrai tableau dans une
 * enveloppe qui défile de côté, liens de 44 px.
 */

const stateStyles: Record<MonthStateTone, string> = {
  ...receivedInvoiceToneStyles,
  open: 'border border-border bg-white text-foreground',
  closed: 'bg-white text-muted-foreground',
}

const stateIcons: Record<MonthStateTone, typeof CheckIcon> = {
  due: ClockIcon,
  overdue: ClockIcon,
  partial: CreditCardIcon,
  paid: CheckIcon,
  cancelled: FileTextIcon,
  credit: FileTextIcon,
  open: ClockIcon,
  closed: FileTextIcon,
}

const monthLabel = (month: string) => {
  const label = formatIsoMonth(month)
  return label.charAt(0).toUpperCase() + label.slice(1)
}

export function ClientMonthsOverview({
  rows,
  selected,
  showExpenses,
  invoices,
  today,
  billingNotes,
}: {
  rows: readonly MonthRow<ClientReceivedInvoice>[]
  selected: string | null
  showExpenses: boolean
  /** Toutes les factures montrées : le reste à payer se dit en tête. */
  invoices: readonly ClientReceivedInvoice[]
  today: string
  /** Comment le courrier est facturé, une phrase par cas. */
  billingNotes: readonly string[]
}) {
  const outstanding = outstandingReceived(invoices, today)

  return (
    <section aria-labelledby="mois" className="flex max-w-3xl flex-col gap-3">
      <div>
        <h2 id="mois" className="text-xl font-semibold tracking-tight text-primary">
          Mois par mois
        </h2>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">
          {showExpenses
            ? 'Vos dépenses estimées et ce que le centre vous a facturé, mois par mois. Le détail s’ouvre au clic.'
            : 'Ce que le centre vous a facturé, mois par mois. Le détail s’ouvre au clic.'}
        </p>
        <p aria-live="polite" className="mt-2 text-sm font-medium text-primary empty:hidden">
          {outstanding
            .map(
              (total) =>
                `Reste à payer : ${formatCents(total.dueCents, total.currency)} sur ${total.count} facture${total.count > 1 ? 's' : ''}` +
                (total.overdueCents > 0 ? `, dont ${formatCents(total.overdueCents, total.currency)} à échéance dépassée` : ''),
            )
            .join(' · ')}
        </p>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border bg-white">
        <table className="w-full text-sm">
          <caption className="sr-only">Total de chaque mois et état de ses factures</caption>
          <thead className="bg-muted text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                Mois
              </th>
              {showExpenses && (
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Dépenses estimées HT
                </th>
              )}
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Facturé TTC
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                État
              </th>
              <th scope="col" className="px-3 py-2">
                <span className="sr-only">Détail</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const Icon = stateIcons[row.state.tone]
              const isSelected = row.month === selected
              return (
                <tr
                  key={row.month}
                  className={`border-t border-border ${isSelected ? 'bg-accent/10' : ''}`}
                  aria-current={isSelected ? 'true' : undefined}
                >
                  <th scope="row" className="px-3 py-1 text-left font-medium whitespace-nowrap">
                    {monthLabel(row.month)}
                  </th>
                  {showExpenses && (
                    <td className="px-3 py-1 text-right whitespace-nowrap tabular">
                      {row.expenses ? (
                        <>
                          {formatTotals(row.expenses.totals, (total) => total.totalCents)}
                          {row.expenses.unpriced > 0 && (
                            <>
                              <span aria-hidden="true" className="text-muted-foreground"> +</span>
                              <span className="sr-only">, plus des prestations chiffrées sur la facture</span>
                            </>
                          )}
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  )}
                  <td className="px-3 py-1 text-right whitespace-nowrap tabular">
                    {row.invoiced.length === 0 ? (
                      <span className="text-muted-foreground">
                        —<span className="sr-only"> (aucune facture)</span>
                      </span>
                    ) : (
                      row.invoiced.map((total) => formatCents(total.cents, total.currency)).join(' + ')
                    )}
                  </td>
                  <td className="px-3 py-1">
                    {/* L'état se lit au libellé et à l'icône, pas à la seule couleur. */}
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap ${stateStyles[row.state.tone]}`}
                    >
                      <Icon size={16} />
                      {row.state.label}
                    </span>
                  </td>
                  <td className="px-3 py-1 text-right">
                    <Link
                      href={isSelected ? '/compte/factures#mois' : `/compte/factures?mois=${row.month}#detail`}
                      aria-expanded={isSelected}
                      className="inline-flex min-h-11 items-center px-1 text-sm font-medium whitespace-nowrap text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {isSelected ? 'Fermer' : 'Détail'}
                      <span className="sr-only"> de {formatIsoMonth(row.month)}</span>
                    </Link>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
        {showExpenses && <li>« + » : des prestations du mois sont chiffrées sur la facture, en plus de l’estimation.</li>}
        <li>Une facture est rangée au mois où le centre l’émet.</li>
        {billingNotes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </section>
  )
}
