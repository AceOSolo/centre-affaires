import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { wallClockToUtc } from '../../lib/dates.ts'
import { dayInRange, daysFromTo, monthWeeks, needsCalendar, nextFreeDay, quickDays, unavailableDays } from './jours-proposes.ts'
import { periodAvailability } from './periode.ts'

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

describe('jours fermés ou complets (recette du 11/12, lot 1)', () => {
  const PARIS = 'Europe/Paris'
  const at = (wallClock: string) => wallClockToUtc(wallClock, PARIS)
  // Une salle ouverte du lundi au vendredi, 9 h – 18 h.
  const rules = [1, 2, 3, 4, 5].map((weekday) => ({ resourceId: 'salle', weekday, opensAt: '09:00', closesAt: '18:00' }))
  const policy = { bookingLeadHours: 0, bookingHorizonDays: 90 }
  // Lundi 14 décembre 2026, 8 h : du lundi 14 au dimanche 20.
  const now = at('2026-12-14T08:00')
  const week = (busy: { startsAt: Date; endsAt: Date }[]) =>
    periodAvailability({ firstDate: '2026-12-14', dayCount: 7, timeZone: PARIS, resourceId: 'salle', rules, closures: [], busy })

  it('les pastilles sautent les jours indisponibles et montrent les prochains jours libres', () => {
    const unavailable = { '2026-12-01': 'complet', '2026-12-05': 'ferme', '2026-12-06': 'ferme' } as const
    assert.deepEqual(quickDays('2026-12-01', '2027-03-01', 6, unavailable), [
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
    ])
  })

  it('le calendrier reste proposé tant qu’il y a des jours après la dernière pastille', () => {
    const unavailable = { '2026-12-02': 'complet' } as const
    assert.equal(needsCalendar('2026-12-01', '2026-12-07', 6, unavailable), false)
    assert.equal(needsCalendar('2026-12-01', '2026-12-08', 6, unavailable), true)
  })

  it('le prochain jour libre saute les jours indisponibles, sans dépasser la date limite', () => {
    const unavailable = { '2026-12-05': 'ferme', '2026-12-06': 'ferme' } as const
    assert.equal(nextFreeDay('2026-12-04', '2026-12-31', unavailable), '2026-12-07')
    assert.equal(nextFreeDay('2026-12-04', '2026-12-06', unavailable), undefined)
    assert.equal(nextFreeDay('2026-12-04', '2026-12-31'), '2026-12-05')
  })

  it('un jour sans ouverture est fermé, un jour tout pris est complet', () => {
    const unavailable = unavailableDays(week([{ startsAt: at('2026-12-15T09:00'), endsAt: at('2026-12-15T18:00') }]), policy, now)
    assert.deepEqual(unavailable, { '2026-12-15': 'complet', '2026-12-19': 'ferme', '2026-12-20': 'ferme' })
  })

  it('un jour pris en partie reste libre', () => {
    const unavailable = unavailableDays(week([{ startsAt: at('2026-12-15T09:00'), endsAt: at('2026-12-15T17:00') }]), policy, now)
    assert.equal(unavailable['2026-12-15'], undefined)
  })

  it('le jour même, une fois la fermeture passée, est fermé', () => {
    const unavailable = unavailableDays(week([]), policy, at('2026-12-14T17:45'))
    assert.equal(unavailable['2026-12-14'], 'ferme')
    assert.equal(unavailable['2026-12-16'], undefined)
  })

  it('le préavis du centre rend fermé ce qui ne peut plus se demander', () => {
    const unavailable = unavailableDays(week([]), { bookingLeadHours: 48, bookingHorizonDays: 90 }, now)
    assert.equal(unavailable['2026-12-14'], 'ferme')
    assert.equal(unavailable['2026-12-15'], 'ferme')
    assert.equal(unavailable['2026-12-16'], undefined)
  })

  it('compte les jours d’une fenêtre, les deux bouts compris', () => {
    assert.equal(daysFromTo('2026-12-14', '2026-12-14'), 1)
    assert.equal(daysFromTo('2026-12-14', '2027-03-14'), 91)
  })

  it('range un mois en semaines du lundi au dimanche', () => {
    const weeks = monthWeeks('2026-12')
    // Le 1er décembre 2026 est un mardi.
    assert.deepEqual(weeks[0], [null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'])
    assert.equal(weeks.at(-1)?.filter(Boolean).at(-1), '2026-12-31')
    assert.ok(weeks.every((row) => row.length === 7))
  })
})
