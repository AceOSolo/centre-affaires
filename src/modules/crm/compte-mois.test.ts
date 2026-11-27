import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { monthRows, monthState } from './compte-mois.ts'
import type { ExpenseMonth } from './depenses.ts'

/** « Dépenses et factures » de l'espace client, une ligne par mois (ADR 093). */

const TODAY = '2026-11-27'

type Facture = Parameters<typeof monthState>[0][number]
const facture = (overrides: Partial<Facture> = {}): Facture => ({
  kind: 'invoice',
  status: 'unpaid',
  issuedOn: '2026-11-01',
  dueOn: '2026-11-30',
  totalInclTaxCents: 12_000,
  amountDueCents: null,
  currency: 'EUR',
  ...overrides,
})
const depenses = (month: string): ExpenseMonth => ({
  month,
  current: month === '2026-11',
  lines: [],
  totals: [{ currency: 'EUR', fixedCents: 10_000, servicesCents: 0, totalCents: 10_000 }],
  unpriced: 0,
  feesPending: 0,
})

describe('espace client : l’état d’un mois', () => {
  it('sans facture : en cours, ou pas de facture pour un mois passé', () => {
    assert.deepEqual(monthState([], true, TODAY), { tone: 'open', label: 'En cours' })
    assert.deepEqual(monthState([], false, TODAY), { tone: 'closed', label: 'Pas de facture' })
  })

  it('la facture la plus pressante l’emporte : échue, puis à payer, puis payée', () => {
    const payee = facture({ status: 'paid' })
    const echue = facture({ dueOn: '2026-11-10' })
    assert.equal(monthState([payee], false, TODAY).label, 'Payée')
    assert.equal(monthState([payee, facture()], false, TODAY).label, 'À payer')
    assert.equal(monthState([facture(), echue, payee], false, TODAY).label, 'Échue')
    assert.equal(monthState([facture({ amountDueCents: 2_000 })], false, TODAY).label, 'À payer', 'payée en partie')
    assert.equal(monthState([facture({ kind: 'credit_note' })], false, TODAY).label, 'Avoir')
  })
})

describe('espace client : les lignes par mois', () => {
  it('une ligne par mois, de dépenses ou de factures, la plus récente d’abord', () => {
    const rows = monthRows({
      months: ['2026-11', '2026-10'],
      currentMonth: '2026-11',
      expenses: [depenses('2026-11'), depenses('2026-10')],
      invoices: [facture(), facture({ issuedOn: '2026-06-01', status: 'paid' })],
      today: TODAY,
    })
    assert.deepEqual(
      rows.map((row) => row.month),
      ['2026-11', '2026-10', '2026-06'],
    )
    assert.equal(rows[0]!.current, true)
    assert.equal(rows[0]!.state.label, 'À payer')
    assert.equal(rows[1]!.state.label, 'Pas de facture')
    assert.equal(rows[2]!.expenses, null, 'hors de la période des dépenses')
    assert.equal(rows[2]!.state.label, 'Payée')
  })

  it('le facturé du mois : avoirs déduits, annulées écartées, par devise', () => {
    const [row] = monthRows({
      months: ['2026-11'],
      currentMonth: '2026-11',
      expenses: [],
      invoices: [
        facture(),
        facture({ kind: 'credit_note', totalInclTaxCents: 2_000 }),
        facture({ status: 'cancelled', totalInclTaxCents: 99_900 }),
        facture({ currency: 'CHF', totalInclTaxCents: 500 }),
      ],
      today: TODAY,
    })
    assert.deepEqual(row!.invoiced, [
      { currency: 'EUR', cents: 10_000 },
      { currency: 'CHF', cents: 500 },
    ])
    assert.equal(row!.invoices.length, 4)
  })
})
