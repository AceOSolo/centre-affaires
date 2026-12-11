import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { readDolibarrProductEvent } from '../facturation/produits-dolibarr.ts'
import { rateUnits } from '../facturation/schema.ts'
import {
  offeredTariffUnits,
  resourceTariffPrefix,
  resourceTariffRef,
  showsMediaOnResource,
  tariffLines,
  tariffRefProblem,
  tariffSourceNotice,
  tariffStateText,
  typeTariffRef,
  typeTariffStateText,
} from './fiche-ressource.ts'
import { resourceTypes } from './schema.ts'

/** Ce que Dolibarr enverrait pour un produit de cette référence (ADR 049). */
const envoi = (ref: string) =>
  readDolibarrProductEvent({ triggercode: 'PRODUCT_MODIFY', object: { ref, type: '1', price: '90.00000000' } })

const SALLE = { id: '01a00000-0000-7000-8000-0000000000a1', resourceType: 'salle' as const, code: 'SAL-MB' }
const AUTRE = '01a00000-0000-7000-8000-0000000000a2'

describe('référence Dolibarr d’une ressource (ADR 049, ADR 082)', () => {
  it('se déduit du type, du code en minuscules et de l’unité', () => {
    assert.equal(resourceTariffRef('salle', 'SAL-MB', 'day'), 'tarif.salle.sal-mb.journee')
    assert.equal(resourceTariffRef('bureau', ' B-201 ', 'half_day'), 'tarif.bureau.b-201.demi-journee')
    assert.equal(typeTariffRef('vehicule', 'week'), 'tarif.vehicule.semaine')
    assert.equal(resourceTariffPrefix('materiel', 'TV-55'), 'tarif.materiel.tv-55.')
  })

  it('est celle que la route des produits relit, pour chaque type et chaque unité', () => {
    for (const type of resourceTypes) {
      for (const unit of rateUnits) {
        // Dolibarr garde la casse saisie : la route la remet en minuscules.
        const decision = envoi(resourceTariffRef(type, 'Code-1', unit).toUpperCase())
        assert.equal(decision.kind, 'tarif', `${type} ${unit}`)
        if (decision.kind !== 'tarif') continue
        assert.deepEqual([decision.resourceType, decision.resourceCode, decision.unit], [type, 'code-1', unit])

        const shared = envoi(typeTariffRef(type, unit))
        assert.equal(shared.kind === 'tarif' && shared.resourceCode, null)
      }
    }
  })

  it('signale un code inutilisable : un point casse la référence', () => {
    assert.equal(tariffRefProblem('SAL-MB'), undefined)
    assert.match(tariffRefProblem('S.101') ?? '', /contient un point/)
    // Et la route la refuserait bien.
    assert.equal(envoi(resourceTariffRef('salle', 'S.101', 'day')).kind, 'invalid')
  })
})

describe('prix d’une ressource sur sa fiche (recette du 11/12)', () => {
  it('donne le prix propre, sinon celui du type, unité par unité, de l’heure au mois', () => {
    const lines = tariffLines(SALLE, [
      { resourceType: 'salle', resourceId: null, unit: 'day', amountCents: 13000 },
      { resourceType: 'salle', resourceId: SALLE.id, unit: 'day', amountCents: 15000 },
      { resourceType: 'salle', resourceId: null, unit: 'half_day', amountCents: 9000 },
      // Le prix propre d'une autre salle, et un autre type : ignorés.
      { resourceType: 'salle', resourceId: AUTRE, unit: 'week', amountCents: 50000 },
      { resourceType: 'bureau', resourceId: null, unit: 'month', amountCents: 40000 },
    ])
    assert.deepEqual(lines, [
      { unit: 'hour', resourceRef: 'tarif.salle.sal-mb.heure', typeRef: 'tarif.salle.heure', resourceCents: null, typeCents: null, state: 'none' },
      {
        unit: 'half_day',
        resourceRef: 'tarif.salle.sal-mb.demi-journee',
        typeRef: 'tarif.salle.demi-journee',
        resourceCents: null,
        typeCents: 9000,
        state: 'type',
      },
      {
        unit: 'day',
        resourceRef: 'tarif.salle.sal-mb.journee',
        typeRef: 'tarif.salle.journee',
        resourceCents: 15000,
        typeCents: 13000,
        state: 'own',
      },
    ])
    assert.deepEqual(lines.map((line) => tariffStateText(line)), [
      'Pas encore de prix',
      'Prix du type appliqué : 90,00\u00a0€ HT',
      'Prix reçu : 150,00\u00a0€ HT',
    ])
    assert.deepEqual(lines.map((line) => typeTariffStateText(line)), [
      'Pas encore de prix',
      'Prix reçu : 90,00\u00a0€ HT',
      'Prix reçu : 130,00\u00a0€ HT',
    ])
  })

  it('montre les unités du type même sans aucun prix reçu', () => {
    assert.deepEqual(
      tariffLines(SALLE, []).map((line) => [line.resourceRef, line.state]),
      [
        ['tarif.salle.sal-mb.heure', 'none'],
        ['tarif.salle.sal-mb.demi-journee', 'none'],
        ['tarif.salle.sal-mb.journee', 'none'],
      ],
    )
    const camion = { id: AUTRE, resourceType: 'vehicule' as const, code: 'CAM-1' }
    assert.deepEqual(offeredTariffUnits(camion, []), ['day', 'week'])
  })

  it('n’en cache aucune qui a déjà un prix, pour elle ou pour son type', () => {
    const units = offeredTariffUnits(SALLE, [
      { resourceType: 'salle', resourceId: null, unit: 'week', amountCents: 50000 },
      { resourceType: 'salle', resourceId: SALLE.id, unit: 'month', amountCents: 150000 },
    ])
    assert.deepEqual(units, ['hour', 'half_day', 'day', 'week', 'month'])
  })

  it('suit les formules d’un bureau qui en a (ADR 076)', () => {
    const bureau = { id: AUTRE, resourceType: 'bureau' as const, code: 'B-201', attributes: { formules: ['mois', 'journee'] } }
    // Le prix du type à l'heure ne concerne pas ce bureau : il ne se loue qu'à la journée ou au mois.
    assert.deepEqual(
      offeredTariffUnits(bureau, [{ resourceType: 'bureau', resourceId: null, unit: 'hour', amountCents: 1500 }]),
      ['day', 'month'],
    )
    const libre = { ...bureau, attributes: {} }
    assert.deepEqual(offeredTariffUnits(libre, []), ['hour', 'half_day', 'day', 'week', 'month'])
  })
})

describe('connexion au CRM, en tête des prix', () => {
  const base = { configured: true, crm: 'Dolibarr', productsEnabled: true, lastReceivedAt: new Date('2026-12-10T09:00:00Z') }
  it('ne dit rien de plus quand des produits arrivent', () => {
    assert.deepEqual(tariffSourceNotice(base), { kind: 'ok', lastReceivedAt: base.lastReceivedAt })
  })
  it('dit pourquoi aucun prix ne peut venir', () => {
    assert.equal(tariffSourceNotice({ ...base, configured: false }).kind, 'not_connected')
    assert.equal(tariffSourceNotice({ ...base, productsEnabled: false }).kind, 'flow_off')
    assert.equal(tariffSourceNotice({ ...base, lastReceivedAt: undefined }).kind, 'never')
  })
})

describe('photos et vidéos sur la fiche', () => {
  it('pour les salles, bureaux, camion et matériel vivants', () => {
    for (const type of ['salle', 'bureau', 'vehicule', 'materiel'] as const) {
      assert.equal(showsMediaOnResource(type, false, false), true, type)
    }
    assert.equal(showsMediaOnResource('casier', false, false), false)
    assert.equal(showsMediaOnResource('boite_aux_lettres', false, false), false)
  })

  it('aussi pour une ressource qui a déjà une annonce, jamais pour une archivée', () => {
    assert.equal(showsMediaOnResource('casier', true, false), true)
    assert.equal(showsMediaOnResource('salle', true, true), false)
  })
})
