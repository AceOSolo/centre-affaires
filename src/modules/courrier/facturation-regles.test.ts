import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  describeMailBilling,
  effectiveMailBillingMode,
  mailBillingNotes,
  monthlyMailCutoff,
  readClientMailBillingMode,
  readMailBillingSettings,
  resolveMailBillingSettings,
} from './facturation-regles.ts'

/** Facturation du courrier, au pli ou au mois (ADR 093). */

const PARIS = 'Europe/Paris'
const form = (values: Record<string, string>) => ({ get: (name: string) => values[name] ?? null })

describe('facturation du courrier : le réglage', () => {
  it('sans réglage : mensuel, le 1er du mois, pour tous', () => {
    assert.deepEqual(resolveMailBillingSettings(undefined), { defaultMode: 'monthly', monthlyDay: 1 })
    assert.equal(effectiveMailBillingMode(null, resolveMailBillingSettings(undefined)), 'monthly')
  })

  it('le mode du client l’emporte sur celui du centre', () => {
    const centre = { defaultMode: 'monthly' as const, monthlyDay: 1 }
    assert.equal(effectiveMailBillingMode('per_item', centre), 'per_item')
    assert.equal(effectiveMailBillingMode(undefined, { ...centre, defaultMode: 'per_item' }), 'per_item')
  })

  it('le jour de l’envoi va de 1 à 28', () => {
    assert.deepEqual(readMailBillingSettings(form({ defaultMode: 'per_item', monthlyDay: '28' })), {
      ok: true,
      settings: { defaultMode: 'per_item', monthlyDay: 28 },
    })
    for (const day of ['0', '29', '31', '', '1,5', 'cinq']) {
      const read = readMailBillingSettings(form({ defaultMode: 'monthly', monthlyDay: day }))
      assert.equal(read.ok, false, day)
    }
    assert.equal(readMailBillingSettings(form({ defaultMode: 'annuel', monthlyDay: '1' })).ok, false)
  })

  it('le client suit le centre, ou a son mode', () => {
    assert.deepEqual(readClientMailBillingMode('centre'), { ok: true, mode: null })
    assert.deepEqual(readClientMailBillingMode('per_item'), { ok: true, mode: 'per_item' })
    assert.deepEqual(readClientMailBillingMode('autre'), { ok: false })
  })
})

describe('facturation du courrier : le jour de l’envoi mensuel', () => {
  it('le 1er : le début du mois en cours', () => {
    const cutoff = monthlyMailCutoff({ now: new Date('2026-11-04T10:00:00Z'), timeZone: PARIS, monthlyDay: 1 })
    assert.equal(cutoff.toISOString(), '2026-10-31T23:00:00.000Z')
  })

  it('le 5 : avant, le mois précédent n’est pas encore parti', () => {
    const avant = monthlyMailCutoff({ now: new Date('2026-11-04T10:00:00Z'), timeZone: PARIS, monthlyDay: 5 })
    assert.equal(avant.toISOString(), '2026-09-30T22:00:00.000Z')
    // Le 5 à 0 h 30 à Paris, encore le 4 en UTC : le jour du centre compte.
    const le5 = monthlyMailCutoff({ now: new Date('2026-11-04T23:30:00Z'), timeZone: PARIS, monthlyDay: 5 })
    assert.equal(le5.toISOString(), '2026-10-31T23:00:00.000Z')
  })

  it('en janvier, le mois précédent est décembre de l’année d’avant', () => {
    const cutoff = monthlyMailCutoff({ now: new Date('2027-01-02T10:00:00Z'), timeZone: PARIS, monthlyDay: 10 })
    assert.equal(cutoff.toISOString(), '2026-11-30T23:00:00.000Z')
  })
})

describe('facturation du courrier : ce que lit le client', () => {
  const a = { clientId: 'a', clientName: 'Atelier Martin' }
  const b = { clientId: 'b', clientName: 'Bureau Durand' }

  it('une phrase pour un mode commun, une par entreprise sinon', () => {
    assert.deepEqual(mailBillingNotes([a, b], () => 'monthly', 5), [
      'Votre courrier est facturé chaque mois : les actes d’un mois et leur affranchissement sont transmis au centre le 5 du mois suivant.',
    ])
    const notes = mailBillingNotes([a, b], (id) => (id === 'a' ? 'per_item' : 'monthly'), 1)
    assert.equal(notes.length, 2)
    assert.match(notes[0]!, /^Atelier Martin : votre courrier est facturé au pli/)
    assert.match(notes[1]!, /le 1er du mois suivant\.$/)
    assert.deepEqual(mailBillingNotes([], () => 'monthly', 1), [])
  })

  it('le mode dit en clair', () => {
    assert.equal(describeMailBilling('monthly', 1), 'mensuel, le 1er du mois')
    assert.equal(describeMailBilling('per_item', 1), 'au pli')
  })
})
