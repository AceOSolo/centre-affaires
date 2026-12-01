import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { dayInRange, needsCalendar, quickDays } from './jours-proposes.ts'

describe('choix du jour (ADR 095)', () => {
  it('propose les six premiers jours permis', () => {
    assert.deepEqual(quickDays('2026-12-30', '2027-03-01'), [
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
    ])
  })

  it('ne propose rien au-delà du dernier jour permis', () => {
    assert.deepEqual(quickDays('2026-12-01', '2026-12-02'), ['2026-12-01', '2026-12-02'])
    assert.deepEqual(quickDays('2026-12-01', '2026-12-01'), ['2026-12-01'])
  })

  it('ne retient qu’un jour complet et dans les bornes', () => {
    assert.equal(dayInRange('2026-12-03', '2026-12-01', '2026-12-31'), true)
    assert.equal(dayInRange('2026-12-01', '2026-12-01', '2026-12-31'), true)
    assert.equal(dayInRange('2026-12-31', '2026-12-01', '2026-12-31'), true)
    // Saisie au clavier en cours : l'année passe par 0002, 0020, 0202…
    assert.equal(dayInRange('0002-12-15', '2026-12-01', '2026-12-31'), false)
    assert.equal(dayInRange('2027-01-01', '2026-12-01', '2026-12-31'), false)
    assert.equal(dayInRange('', '2026-12-01', '2026-12-31'), false)
    assert.equal(dayInRange('2026-02-30', '2026-01-01', '2026-12-31'), false)
  })

  it('n’affiche le calendrier que s’il reste des jours après les pastilles', () => {
    assert.equal(needsCalendar('2026-12-01', '2026-12-06'), false)
    assert.equal(needsCalendar('2026-12-01', '2026-12-07'), true)
    assert.equal(needsCalendar('2026-12-01', '2026-12-01'), false)
  })
})
