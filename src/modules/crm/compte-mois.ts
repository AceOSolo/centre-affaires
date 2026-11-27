import type { ExpenseMonth } from './depenses.ts'
import { receivedInvoiceState, type ReceivedInvoiceTone } from './factures.ts'

/**
 * « Dépenses et factures » de l'espace client, mois par mois (ADR 093) :
 * d'abord une ligne par mois — dépenses estimées, montant facturé, état —, le
 * détail au clic. Règles pures : la page les affiche.
 *
 * Une facture se range au **mois de son émission** : la facture mensuelle du
 * courrier de novembre, émise début décembre, est sur la ligne de décembre.
 */

type InvoiceForMonth = {
  kind: 'invoice' | 'credit_note'
  status: 'unpaid' | 'paid' | 'cancelled'
  issuedOn: string
  dueOn: string | null
  totalInclTaxCents: number
  amountDueCents: number | null
  currency: string
}

/** L'état d'un mois : celui de ses factures, sinon « en cours » ou « clos ». */
export type MonthStateTone = ReceivedInvoiceTone | 'open' | 'closed'

export type MonthRow<I extends InvoiceForMonth> = {
  month: string
  current: boolean
  /** Les dépenses calculées du mois ; nulles hors de la période montrée ou dépenses masquées. */
  expenses: ExpenseMonth | null
  invoices: I[]
  /** Facturé TTC, par devise, avoirs déduits ; vide sans facture. */
  invoiced: { currency: string; cents: number }[]
  state: { tone: MonthStateTone; label: string }
}

/** Ordre de gravité : le plus pressant l'emporte dans l'état du mois. */
const toneRank: Record<ReceivedInvoiceTone, number> = { overdue: 0, partial: 1, due: 2, paid: 3, credit: 4, cancelled: 5 }

export function monthState(
  invoices: readonly InvoiceForMonth[],
  current: boolean,
  today: string,
): { tone: MonthStateTone; label: string } {
  const states = invoices.map((invoice) => receivedInvoiceState(invoice, today))
  if (states.length === 0) return current ? { tone: 'open', label: 'En cours' } : { tone: 'closed', label: 'Pas de facture' }
  const worst = states.reduce((a, b) => (toneRank[b.tone] < toneRank[a.tone] ? b : a))
  if (worst.tone === 'overdue') return { tone: 'overdue', label: 'Échue' }
  if (worst.tone === 'partial' || worst.tone === 'due') return { tone: 'due', label: 'À payer' }
  if (worst.tone === 'paid') return { tone: 'paid', label: 'Payée' }
  return { tone: worst.tone, label: worst.label }
}

/**
 * Les lignes, du mois le plus récent au plus ancien : les mois des dépenses
 * montrées (`months`, du plus récent au plus ancien) et ceux où une facture a
 * été émise.
 */
export function monthRows<I extends InvoiceForMonth>(input: {
  months: readonly string[]
  currentMonth: string
  expenses: readonly ExpenseMonth[]
  invoices: readonly I[]
  today: string
}): MonthRow<I>[] {
  const byMonth = new Map<string, I[]>()
  for (const invoice of input.invoices) {
    const month = invoice.issuedOn.slice(0, 7)
    byMonth.set(month, [...(byMonth.get(month) ?? []), invoice])
  }
  const months = [...new Set([...input.months, ...byMonth.keys()])].sort().reverse()
  return months.map((month) => {
    const invoices = byMonth.get(month) ?? []
    const totals = new Map<string, number>()
    for (const invoice of invoices) {
      if (invoice.status === 'cancelled') continue
      const sign = invoice.kind === 'credit_note' ? -1 : 1
      totals.set(invoice.currency, (totals.get(invoice.currency) ?? 0) + sign * invoice.totalInclTaxCents)
    }
    const current = month === input.currentMonth
    return {
      month,
      current,
      expenses: input.expenses.find((expense) => expense.month === month) ?? null,
      invoices,
      invoiced: [...totals].map(([currency, cents]) => ({ currency, cents })),
      state: monthState(invoices, current, input.today),
    }
  })
}
