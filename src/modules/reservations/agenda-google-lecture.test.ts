import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  busyIntervalOf,
  isSiteEvent,
  mergeIntervals,
  planBusySlots,
  readHorizon,
  resourcesForEvent,
  subtractIntervals,
  type Interval,
} from './agenda-google-lecture.ts'
import { googleEventId } from './agenda-google.ts'

const at = (hour: number, minute = 0) => new Date(Date.UTC(2026, 11, 1, hour, minute))
const span = (from: number, to: number): Interval => ({ startsAt: at(from), endsAt: at(to) })
const hours = (intervals: Interval[]) => intervals.map((i) => [i.startsAt.getUTCHours(), i.endsAt.getUTCHours()])
const PARIS = 'Europe/Paris'

describe('lecture des agendas Google : ce qu’un événement bloque', () => {
  it('un événement ordinaire bloque son créneau', () => {
    const interval = busyIntervalOf(
      { id: 'abc123def456ghi789', start: { dateTime: '2026-12-01T09:00:00+01:00' }, end: { dateTime: '2026-12-01T11:00:00+01:00' } },
      PARIS,
    )
    assert.deepEqual(interval, { startsAt: at(8), endsAt: at(10) })
  })

  it('un événement « Disponible » (transparent) ne bloque rien', () => {
    assert.equal(
      busyIntervalOf(
        { id: 'abc', transparency: 'transparent', start: { dateTime: '2026-12-01T09:00:00Z' }, end: { dateTime: '2026-12-01T10:00:00Z' } },
        PARIS,
      ),
      undefined,
    )
  })

  it('un événement annulé ne bloque rien', () => {
    assert.equal(
      busyIntervalOf({ id: 'abc', status: 'cancelled', start: { dateTime: '2026-12-01T09:00:00Z' }, end: { dateTime: '2026-12-01T10:00:00Z' } }, PARIS),
      undefined,
    )
  })

  it('un événement écrit par le site est ignoré : c’est déjà une réservation', () => {
    const id = googleEventId('0193a0b2-7c4e-7a1b-9f00-123456789abc')
    assert.equal(isSiteEvent(id), true)
    assert.equal(busyIntervalOf({ id, start: { dateTime: '2026-12-01T09:00:00Z' }, end: { dateTime: '2026-12-01T10:00:00Z' } }, PARIS), undefined)
    // Les identifiants de Google (base32hex, occurrence de série suffixée) ne sont pas confondus.
    assert.equal(isSiteEvent('7kd3ltq0m1v9s6b2op4e8n5r3c'), false)
    assert.equal(isSiteEvent('7kd3ltq0m1v9s6b2op4e8n5r3c_20261201T090000Z'), false)
  })

  it('un événement « toute la journée » bloque de minuit à minuit, heure du centre', () => {
    const interval = busyIntervalOf({ id: 'abc', start: { date: '2026-12-01' }, end: { date: '2026-12-02' } }, PARIS)
    assert.deepEqual(interval, { startsAt: new Date('2026-11-30T23:00:00Z'), endsAt: new Date('2026-12-01T23:00:00Z') })
  })

  it('un événement sans fin lisible, ou de durée nulle, ne bloque rien', () => {
    assert.equal(busyIntervalOf({ id: 'abc', start: { dateTime: '2026-12-01T09:00:00Z' } }, PARIS), undefined)
    assert.equal(
      busyIntervalOf({ id: 'abc', start: { dateTime: '2026-12-01T09:00:00Z' }, end: { dateTime: '2026-12-01T09:00:00Z' } }, PARIS),
      undefined,
    )
  })

  it('la lecture porte sur les 6 prochains mois', () => {
    assert.deepEqual(readHorizon(new Date('2026-11-27T10:00:00Z')), new Date('2027-05-27T10:00:00Z'))
  })
})

describe('agenda partagé par plusieurs ressources', () => {
  const salles = [
    { id: 'a', name: 'Salle Éverest' },
    { id: 'b', name: 'Salle K2' },
  ]

  it('un agenda d’une seule ressource : l’événement l’occupe, quel que soit son lieu', () => {
    assert.deepEqual(resourcesForEvent('ailleurs', [salles[0]]), [salles[0]])
  })

  it('un lieu qui nomme une ressource n’occupe qu’elle, accents et casse ignorés', () => {
    assert.deepEqual(resourcesForEvent('salle everest, 2e étage', salles), [salles[0]])
  })

  it('sans ressource nommée, l’événement les occupe toutes', () => {
    assert.deepEqual(resourcesForEvent(undefined, salles), salles)
    assert.deepEqual(resourcesForEvent('Réunion', salles), salles)
  })
})

describe('créneaux : réunion et soustraction, bornes [)', () => {
  it('réunit ce qui se chevauche ou se touche', () => {
    assert.deepEqual(hours(mergeIntervals([span(9, 10), span(14, 15), span(10, 11), span(9, 10)])), [
      [9, 11],
      [14, 15],
    ])
  })

  it('retire les occupations, en gardant ce qui dépasse de part et d’autre', () => {
    assert.deepEqual(hours(subtractIntervals([span(8, 13)], [span(9, 10), span(11, 12)])), [
      [8, 9],
      [10, 11],
      [12, 13],
    ])
    assert.deepEqual(hours(subtractIntervals([span(9, 10)], [span(8, 12)])), [])
    // Une réservation qui finit à 10h ne retire rien d'un créneau qui commence à 10h.
    assert.deepEqual(hours(subtractIntervals([span(10, 11)], [span(9, 10)])), [[10, 11]])
  })
})

describe('ce qu’une lecture change sur une ressource', () => {
  const reservation = { id: 'resa', kind: 'booking', fromGoogle: false, ...span(10, 11) }
  const blocage = { id: 'blocage', kind: 'unavailability', fromGoogle: false, ...span(14, 15) }

  it('pose les créneaux Google qui manquent, autour des occupations du site', () => {
    const plan = planBusySlots([span(9, 12)], [reservation])
    assert.deepEqual(hours(plan.toInsert), [
      [9, 10],
      [11, 12],
    ])
    assert.deepEqual(plan.toCancel, [])
  })

  it('une réservation du site sous un créneau Google n’est jamais touchée : elle est en conflit', () => {
    const plan = planBusySlots([span(9, 12)], [reservation])
    assert.deepEqual(plan.conflicts, [{ bookingId: 'resa', ...span(10, 11) }])
    assert.ok(!plan.toCancel.includes('resa'))
  })

  it('une indisponibilité posée à la main n’est pas un conflit', () => {
    const plan = planBusySlots([span(14, 16)], [blocage])
    assert.deepEqual(plan.conflicts, [])
    assert.deepEqual(hours(plan.toInsert), [[15, 16]])
  })

  it('un contrat sous un créneau Google est en conflit', () => {
    const contrat = { id: 'contrat', kind: 'contract', fromGoogle: false, ...span(0, 23) }
    assert.deepEqual(planBusySlots([span(9, 10)], [contrat]).conflicts, [{ bookingId: 'contrat', ...span(9, 10) }])
  })

  it('garde un créneau Google inchangé, libère celui qui a disparu de Google', () => {
    const garde = { id: 'g1', kind: 'unavailability', fromGoogle: true, ...span(9, 10) }
    const disparu = { id: 'g2', kind: 'unavailability', fromGoogle: true, ...span(16, 17) }
    const plan = planBusySlots([span(9, 10)], [garde, disparu])
    assert.deepEqual(plan.toInsert, [])
    assert.deepEqual(plan.toCancel, ['g2'])
  })

  it('un événement déplacé dans Google : l’ancien créneau est libéré, le nouveau posé', () => {
    const ancien = { id: 'g1', kind: 'unavailability', fromGoogle: true, ...span(9, 10) }
    const plan = planBusySlots([span(9, 11)], [ancien])
    assert.deepEqual(plan.toCancel, ['g1'])
    assert.deepEqual(hours(plan.toInsert), [[9, 11]])
  })
})
