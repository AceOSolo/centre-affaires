import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { DolibarrApiError, type DolibarrClient } from './dolibarr-api.ts'
import {
  buildInvoiceLines,
  monthlyInvoiceRef,
  perItemInvoiceRef,
  planDraftInvoices,
  sendDraftInvoice,
  type InvoiceClient,
  type InvoiceableConsumption,
} from './factures-brouillon.ts'

const timeZone = 'Europe/Paris'
const CLIENT_A = '0192f000-0000-7000-8000-00000000aaaa'
const CLIENT_B = '0192f000-0000-7000-8000-00000000bbbb'

let counter = 0
function consumption(overrides: Partial<InvoiceableConsumption> = {}): InvoiceableConsumption {
  counter += 1
  return {
    id: `0192f000-0000-7000-8000-${String(counter).padStart(12, '0')}`,
    clientId: CLIENT_A,
    nature: 'mail_opening',
    occurredAt: new Date('2026-11-10T09:00:00Z'),
    quantity: 1,
    productRef: 'courrier.ouverture',
    description: 'Ouverture du pli du 10/11/2026',
    unitPriceCents: null,
    discountBp: null,
    discountAmountCents: null,
    vatRateBp: null,
    feesCents: null,
    details: { facturation: 'monthly' },
    crmBatch: null,
    ...overrides,
  }
}

// Le 5 décembre, jour d'envoi le 1er : novembre est parti, décembre pas encore.
const cutoff = new Date('2026-11-30T23:00:00Z')
const plan = (rows: InvoiceableConsumption[], usedRefs: string[] = []) =>
  planDraftInvoices(rows, { timeZone, cutoff, usedRefs: new Set(usedRefs) })

describe('regroupement des consommations en factures brouillon', () => {
  it('une facture par client et par mois, toutes consommations confondues', () => {
    const rows = [
      consumption(),
      consumption({ nature: 'booking', productRef: 'tarif.salle.heure', unitPriceCents: 3000, vatRateBp: 2000, details: {} }),
      consumption({ clientId: CLIENT_B }),
      consumption({ occurredAt: new Date('2026-10-31T10:00:00Z') }),
    ]
    const plans = plan(rows)
    assert.deepEqual(
      plans.map((p) => [p.ref, p.consumptions.length]),
      [
        [monthlyInvoiceRef(CLIENT_A, '2026-10'), 1],
        [monthlyInvoiceRef(CLIENT_A, '2026-11'), 2],
        [monthlyInvoiceRef(CLIENT_B, '2026-11'), 1],
      ],
    )
    assert.equal(monthlyInvoiceRef(CLIENT_A, '2026-11'), 'CONSO-0000AAAA-2026-11')
    assert.ok(plans.every((p) => !p.perItem && p.unassignedIds.length === p.consumptions.length))
  })

  it('le mois se lit dans le fuseau du centre', () => {
    // 30/11 à 23 h 30 UTC = 1er décembre à Paris : mois en cours, pas encore facturé.
    const plans = plan([consumption({ occurredAt: new Date('2026-11-30T23:30:00Z') })])
    assert.equal(plans.length, 0)
  })

  it('le mois en cours attend le jour d’envoi', () => {
    assert.equal(plan([consumption({ occurredAt: new Date('2026-12-02T10:00:00Z') })]).length, 0)
  })

  it('au pli : une facture par consommation, tout de suite, même dans le mois en cours', () => {
    const rows = [
      consumption({ details: { facturation: 'per_item' }, occurredAt: new Date('2026-12-02T10:00:00Z') }),
      consumption({ details: { facturation: 'per_item' }, occurredAt: new Date('2026-12-03T10:00:00Z') }),
    ]
    const plans = plan(rows)
    assert.equal(plans.length, 2)
    assert.ok(plans.every((p) => p.perItem && p.consumptions.length === 1))
    assert.equal(plans[0]!.ref, perItemInvoiceRef(CLIENT_A, '2026-12', rows[0]!.id))
  })

  it('une réservation n’est jamais au pli', () => {
    const plans = plan([consumption({ nature: 'booking', details: { facturation: 'per_item' } })])
    assert.equal(plans[0]!.perItem, false)
  })

  it('une consommation qui porte déjà une référence la garde', () => {
    const pending = consumption({ crmBatch: 'CONSO-0000AAAA-2026-11', occurredAt: new Date('2026-11-20T10:00:00Z') })
    const plans = plan([pending, consumption()], ['CONSO-0000AAAA-2026-11'])
    assert.deepEqual(
      plans.map((p) => [p.ref, p.consumptions.length, p.unassignedIds.length]),
      [
        ['CONSO-0000AAAA-2026-11', 1, 0],
        // Arrivée après la première facture du mois : une seconde, jamais la même.
        ['CONSO-0000AAAA-2026-11-2', 1, 1],
      ],
    )
  })

  it('le rang suit les références déjà prises', () => {
    const plans = plan([consumption()], ['CONSO-0000AAAA-2026-11', 'CONSO-0000AAAA-2026-11-2'])
    assert.equal(plans[0]!.ref, 'CONSO-0000AAAA-2026-11-3')
  })
})

describe('lignes de la facture', () => {
  it('prix de la consommation, sinon du produit Dolibarr, sinon 0 et compté', () => {
    const rows = [
      consumption({ unitPriceCents: 4500, vatRateBp: 2000, quantity: 2, productRef: 'tarif.salle.heure', discountBp: 1000 }),
      consumption({ productRef: 'courrier.ouverture', feesCents: 312 }),
      consumption({ productRef: 'courrier.inconnu' }),
    ]
    const products = new Map([
      ['tarif.salle.heure', { id: '7' }],
      ['courrier.ouverture', { id: '9', price: { priceCents: 250, vatRateBp: 2000 } }],
      ['courrier.inconnu', undefined],
    ])
    const { lines, unpriced } = buildInvoiceLines(rows, products)
    assert.equal(unpriced, 1)
    assert.deepEqual(lines[0], {
      product_type: '1',
      qty: 2,
      subprice: '45.00',
      tva_tx: '20.000',
      desc: 'Ouverture du pli du 10/11/2026',
      fk_product: '7',
      label: 'Ouverture du pli du 10/11/2026',
      remise_percent: '10',
    })
    assert.equal(lines[1]!.subprice, '2.50')
    assert.equal(lines[2]!.subprice, '3.12')
    assert.match(String(lines[2]!.desc), /^Frais d’affranchissement/)
    assert.equal(lines[3]!.subprice, '0.00')
    assert.equal(lines[3]!.fk_product, undefined)
  })
})

/** Un client Dolibarr qui note ses appels et répond ce qu'on lui prépare. */
function fakeDolibarr(setup: Partial<DolibarrClient> = {}) {
  const calls: string[] = []
  const bodies: Record<string, unknown>[] = []
  const log =
    <T>(name: string, value: T) =>
    async (...args: unknown[]) => {
      calls.push(name)
      if (args[0] && typeof args[0] === 'object') bodies.push(args[0] as Record<string, unknown>)
      return value
    }
  const client = {
    findInvoiceByClientRef: log('findInvoice', undefined),
    findThirdparty: log('findThirdparty', undefined),
    createThirdparty: log('createThirdparty', '1173'),
    findProductId: log('findProduct', undefined),
    productPrice: log('productPrice', undefined),
    createInvoice: log('createInvoice', '880'),
    invoiceRef: log('invoiceRef', '(PROV880)'),
    ...setup,
  } as DolibarrClient
  return { client, calls, bodies }
}

const invoiceClient: InvoiceClient = {
  name: 'Atelier Nord',
  siret: '12345678900012',
  vatNumber: null,
  email: 'compta@atelier-nord.test',
  phone: null,
  addressLine1: '1 rue des Lilas',
  addressLine2: null,
  postalCode: '69001',
  city: 'Lyon',
  country: 'FR',
  linkedThirdpartyId: null,
}

describe('envoi d’une facture brouillon à Dolibarr', () => {
  const [monthly] = plan([consumption()])

  it('crée le tiers s’il n’existe pas, puis la facture brouillon, sans la valider', async () => {
    const { client, calls, bodies } = fakeDolibarr()
    const sent = await sendDraftInvoice(client, monthly!, { client: invoiceClient, today: '2026-12-05' })
    assert.deepEqual(calls, ['findInvoice', 'findThirdparty', 'createThirdparty', 'findProduct', 'createInvoice', 'invoiceRef'])
    assert.deepEqual(sent, { dolibarrId: '880', dolibarrRef: '(PROV880)', reused: false, unpriced: 1 })
    const thirdparty = bodies.find((body) => 'code_client' in body)!
    assert.equal(thirdparty.client, '1')
    assert.equal(thirdparty.idprof2, '12345678900012')
    const invoice = bodies.find((body) => 'ref_client' in body)!
    assert.equal(invoice.ref_client, 'CONSO-0000AAAA-2026-11')
    assert.equal(invoice.socid, '1173')
    assert.equal(invoice.type, '0')
    assert.equal(invoice.note_public, 'Prestations de novembre 2026')
    assert.equal((invoice.lines as unknown[]).length, 1)
    assert.ok(!calls.some((call) => /validate/i.test(call)))
  })

  it('reprend le tiers reçu de Dolibarr sans le chercher', async () => {
    const { client, calls } = fakeDolibarr()
    await sendDraftInvoice(client, monthly!, { client: { ...invoiceClient, linkedThirdpartyId: '42' }, today: '2026-12-05' })
    assert.ok(!calls.includes('findThirdparty') && !calls.includes('createThirdparty'))
  })

  it('un envoi interrompu retrouve sa facture au lieu d’en créer une seconde', async () => {
    const { client, calls } = fakeDolibarr({
      findInvoiceByClientRef: async () => ({ id: '880', ref: '(PROV880)' }),
    })
    const sent = await sendDraftInvoice(client, monthly!, { client: invoiceClient, today: '2026-12-05' })
    assert.equal(sent.reused, true)
    assert.equal(sent.dolibarrId, '880')
    assert.deepEqual(calls, [])
  })

  it('client sans tiers que Dolibarr refuse de créer : l’erreur remonte, aucune facture', async () => {
    const { client, calls } = fakeDolibarr({
      createThirdparty: async () => {
        throw new DolibarrApiError('Création du tiers : réponse 500 de Dolibarr.', 500, {}, 'POST /thirdparties')
      },
    })
    await assert.rejects(
      sendDraftInvoice(client, monthly!, { client: invoiceClient, today: '2026-12-05' }),
      (error: unknown) => error instanceof DolibarrApiError && error.endpoint === 'POST /thirdparties',
    )
    assert.ok(!calls.includes('createInvoice'))
  })

  it('au pli : pas de note « Prestations de … », une seule ligne', async () => {
    const [perItem] = plan([consumption({ details: { facturation: 'per_item' } })])
    const { client, bodies } = fakeDolibarr({ findThirdparty: async () => '9' })
    await sendDraftInvoice(client, perItem!, { client: invoiceClient, today: '2026-12-05' })
    const invoice = bodies.find((body) => 'ref_client' in body)!
    assert.equal(invoice.note_public, undefined)
    assert.match(String(invoice.ref_client), /^CONSO-0000AAAA-2026-11-P[0-9A-F]{8}$/)
  })
})
