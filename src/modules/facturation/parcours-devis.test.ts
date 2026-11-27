import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  acceptanceRejection,
  canPrevalidate,
  proposalStage,
  proposalValidUntil,
  requestStage,
  requestStageLabels,
  visibleToClient,
} from './parcours-devis.ts'

const PARIS = 'Europe/Paris'
const prevalidatedAt = new Date('2026-11-27T10:00:00Z')
const pending = { status: 'pending' as const, confirmedAt: null, cancelledByStaffId: null }

describe('étapes d’une demande chiffrée (ADR 089)', () => {
  it('suit demande reçue → prévalidée → devis envoyé → devis accepté', () => {
    assert.equal(requestStage(pending, { status: 'ready', prevalidatedAt: null }), 'recue')
    assert.equal(requestStage(pending, { status: 'sent', prevalidatedAt: null }), 'recue')
    assert.equal(requestStage(pending, { status: 'ready', prevalidatedAt }), 'prevalidee')
    assert.equal(requestStage(pending, { status: 'sent', prevalidatedAt }), 'devis_envoye')
    assert.equal(
      requestStage({ status: 'confirmed', confirmedAt: prevalidatedAt, cancelledByStaffId: null }, { status: 'accepted', prevalidatedAt }),
      'devis_accepte',
    )
  })

  it('ne dit « Confirmée » que d’une réservation confirmée sans devis accepté', () => {
    assert.equal(requestStage({ status: 'confirmed', confirmedAt: prevalidatedAt, cancelledByStaffId: null }, null), 'confirmee')
    assert.equal(requestStageLabels.devis_envoye, 'Devis envoyé')
    // Un devis envoyé laisse la réservation en attente : jamais « Confirmée ».
    assert.notEqual(requestStage(pending, { status: 'sent', prevalidatedAt }), 'confirmee')
  })

  it('distingue la demande refusée de la réservation annulée', () => {
    const refusedByStaff = { status: 'cancelled' as const, confirmedAt: null, cancelledByStaffId: 'staff' }
    assert.equal(requestStage(refusedByStaff, { status: 'cancelled', prevalidatedAt: null }), 'refusee')
    const cancelledByClient = { status: 'cancelled' as const, confirmedAt: null, cancelledByStaffId: null }
    assert.equal(requestStage(cancelledByClient, null), 'annulee')
    const cancelledAfterConfirmation = { status: 'cancelled' as const, confirmedAt: prevalidatedAt, cancelledByStaffId: 'staff' }
    assert.equal(requestStage(cancelledAfterConfirmation, null), 'annulee')
    assert.equal(requestStage(cancelledByClient, { status: 'refused', prevalidatedAt }), 'refusee')
  })

  it('donne l’étape d’un devis seul (domiciliation)', () => {
    assert.equal(proposalStage({ status: 'draft', prevalidatedAt: null }), 'recue')
    assert.equal(proposalStage({ status: 'sent', prevalidatedAt }), 'devis_envoye')
    assert.equal(proposalStage({ status: 'refused', prevalidatedAt }), 'refusee')
  })
})

describe('remise et acceptation du devis', () => {
  const sent = { status: 'sent' as const, prevalidatedAt, clientId: 'client', createdAt: new Date('2026-11-27T09:00:00Z') }

  it('ne montre au client qu’un devis prévalidé, repris par Dolibarr, d’une entreprise', () => {
    assert.equal(visibleToClient(sent), true)
    assert.equal(visibleToClient({ ...sent, prevalidatedAt: null }), false)
    assert.equal(visibleToClient({ ...sent, status: 'ready' }), false)
    assert.equal(visibleToClient({ ...sent, clientId: null }), false)
    assert.equal(visibleToClient({ ...sent, status: 'accepted' }), true)
    assert.equal(visibleToClient({ ...sent, status: 'cancelled' }), false)
  })

  it('ne prévalide qu’un devis ouvert, chiffré, une seule fois', () => {
    assert.equal(canPrevalidate({ status: 'sent', prevalidatedAt: null, lineCount: 1 }), true)
    assert.equal(canPrevalidate({ status: 'ready', prevalidatedAt: null, lineCount: 1 }), true)
    assert.equal(canPrevalidate({ status: 'draft', prevalidatedAt: null, lineCount: 1 }), false)
    assert.equal(canPrevalidate({ status: 'sent', prevalidatedAt: null, lineCount: 0 }), false)
    assert.equal(canPrevalidate({ status: 'sent', prevalidatedAt, lineCount: 1 }), false)
  })

  it('est valable 90 jours à partir du jour de la demande, au fuseau du centre', () => {
    // 23 h 30 à Paris le 30/11 : la demande est du 1er décembre.
    assert.equal(proposalValidUntil(new Date('2026-11-30T23:30:00Z'), PARIS), '2027-03-01')
    assert.equal(proposalValidUntil(new Date('2026-11-27T09:00:00Z'), PARIS), '2027-02-25')
  })

  it('exige la case cochée et le nom, sur un devis encore à accepter et valable', () => {
    const base = { checked: true, name: 'Camille Martin', proposal: sent, today: '2026-11-28', timeZone: PARIS }
    assert.equal(acceptanceRejection(base), undefined)
    assert.equal(acceptanceRejection({ ...base, checked: false }), 'case-non-cochee')
    assert.equal(acceptanceRejection({ ...base, name: '   ' }), 'nom-manquant')
    assert.equal(acceptanceRejection({ ...base, name: 'x'.repeat(201) }), 'nom-trop-long')
    assert.equal(acceptanceRejection({ ...base, proposal: { ...sent, status: 'accepted' } }), 'pas-a-accepter')
    assert.equal(acceptanceRejection({ ...base, proposal: { ...sent, prevalidatedAt: null } }), 'pas-a-accepter')
    assert.equal(acceptanceRejection({ ...base, today: '2027-02-25' }), undefined)
    assert.equal(acceptanceRejection({ ...base, today: '2027-02-26' }), 'expire')
  })
})
