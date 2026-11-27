import { formatIsoMonth, isIsoMonth, todayIsoDate } from '../../../../lib/dates.ts'
import { currentTenant } from '../../../../lib/tenant.ts'
import { requireClientAccount } from '../../../../modules/clients/session.ts'
import { loadMailBillingForAccounts } from '../../../../modules/courrier/facturation.ts'
import { mailBillingNotes } from '../../../../modules/courrier/facturation-regles.ts'
import { ClientExpenses } from '../../../../modules/crm/compte-depenses.tsx'
import { ClientReceivedInvoices } from '../../../../modules/crm/compte-factures.tsx'
import { monthRows } from '../../../../modules/crm/compte-mois.ts'
import { ClientMonthsOverview } from '../../../../modules/crm/compte-mois.tsx'
import { expenseMonths } from '../../../../modules/crm/depenses.ts'
import { expenseSettings, loadClientExpenses } from '../../../../modules/crm/depenses-queries.ts'
import {
  CLIENT_RECEIVED_INVOICE_LIMIT,
  invoicesFlowEnabled,
  listReceivedInvoicesForAccounts,
} from '../../../../modules/crm/factures-queries.ts'

export const metadata = { title: 'Dépenses et factures' }

/**
 * « Factures » de l'espace client (R17, ADR 081, ADR 093). D'abord une ligne
 * par mois — dépenses estimées, montant facturé, état —, puis, au clic, le
 * détail du mois :
 *
 * - **Mes dépenses** : ce que l'entreprise a consommé — frais fixes de ses
 *   contrats et prestations, selon les règles du registre des consommations
 *   (ADR 066) —, un total **estimé** : le site ne facture rien, le centre
 *   facture par son CRM. Réglable par le centre (Réglages > « Dépenses dans
 *   l'espace client ») ;
 * - **les factures émises ce mois-là** par le CRM, reçues par le flux
 *   « Factures » (`/api/dolibarr/factures`), en lecture, avec leur PDF.
 *
 * Jamais les données d'une autre entreprise : chaque requête filtre sur les
 * entreprises du compte (portée client, ADR 019).
 */
export default async function MesFacturesPage({ searchParams }: { searchParams: Promise<{ mois?: string }> }) {
  // Revérifié ici : la coque ne protège pas une page appelée seule.
  const { accounts } = await requireClientAccount()
  const [tenant, settings, invoices, flowEnabled, billing, params] = await Promise.all([
    currentTenant(),
    expenseSettings(),
    listReceivedInvoicesForAccounts(accounts),
    invoicesFlowEnabled(),
    loadMailBillingForAccounts(accounts),
    searchParams,
  ])
  const now = new Date()
  const today = todayIsoDate(tenant.timezone, now)
  const months = expenseMonths(today.slice(0, 7), settings.historyMonths)
  const expenses = settings.showExpenses
    ? await loadClientExpenses(accounts, {
        months,
        timeZone: tenant.timezone,
        now,
        estimateMailActs: settings.estimateMailActs,
      })
    : []
  const rows = monthRows({ months, currentMonth: today.slice(0, 7), expenses, invoices, today })
  const selected = isIsoMonth(params.mois) ? (rows.find((row) => row.month === params.mois) ?? null) : null
  const several = accounts.length > 1
  // La phrase sur la facturation du courrier, pour qui en a.
  const hasMail = expenses.some((month) => month.lines.some((line) => line.kind.startsWith('mail_')))

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-primary sm:text-3xl">Dépenses et factures</h1>
        <p className="mt-2 max-w-prose text-muted-foreground">
          {settings.showExpenses
            ? 'Ce que vous consommez au centre et les factures qu’il vous a émises, mois par mois.'
            : 'Les factures que le centre vous a émises, leur état et leur document.'}
        </p>
      </div>

      <ClientMonthsOverview
        rows={rows}
        selected={selected?.month ?? null}
        showExpenses={settings.showExpenses}
        invoices={invoices}
        today={today}
        billingNotes={hasMail ? mailBillingNotes(accounts, billing.modeOf, billing.monthlyDay) : []}
      />

      {selected && (
        <section
          id="detail"
          aria-labelledby="detail-titre"
          tabIndex={-1}
          className="flex scroll-mt-4 flex-col gap-6 rounded-xl border border-border p-4 sm:p-6"
        >
          <h2 id="detail-titre" className="text-xl font-semibold tracking-tight text-primary">
            Détail de {formatIsoMonth(selected.month)}
          </h2>
          {settings.showExpenses && selected.expenses && (
            <ClientExpenses months={expenses} selected={selected.month} note={settings.note} accounts={accounts} />
          )}
          <ClientReceivedInvoices
            invoices={selected.invoices}
            today={today}
            tenant={tenant}
            flowEnabled={flowEnabled}
            several={several}
            limit={CLIENT_RECEIVED_INVOICE_LIMIT}
            month={formatIsoMonth(selected.month)}
          />
        </section>
      )}

      {invoices.length >= CLIENT_RECEIVED_INVOICE_LIMIT && (
        <p className="max-w-prose text-sm text-muted-foreground">
          Seuls les {CLIENT_RECEIVED_INVOICE_LIMIT} documents les plus récents sont affichés. Pour un document plus
          ancien, contactez le centre{tenant.phone ? ` au ${tenant.phone}` : ''}.
        </p>
      )}
    </div>
  )
}
