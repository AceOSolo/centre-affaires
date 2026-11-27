import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  checkContractPdf,
  clientTodos,
  contractFileName,
  dossierSteps,
  parseSignature,
  parseWithdrawalReason,
  remitRefusal,
  signerUserAgent,
  validateRefusal,
} from './domiciliation-regles.ts'

/**
 * Parcours de la domiciliation après la demande (ADR 091) : remise du
 * contrat, signature par le client, validation par l'accueil, étapes lues par
 * le client et rappels de sa cloche.
 */

describe('remise du contrat', () => {
  const ready = { proposalAccepted: true, openAgreement: false, hasPdf: true }

  it('se fait une fois le devis accepté, avec un PDF', () => {
    assert.equal(remitRefusal(ready), null)
  })

  it('attend le devis accepté', () => {
    assert.match(remitRefusal({ ...ready, proposalAccepted: false }) ?? '', /devis/)
  })

  it('refuse un second contrat tant que le premier est ouvert', () => {
    assert.match(remitRefusal({ ...ready, openAgreement: true }) ?? '', /retirez-le/)
  })

  it('demande un modèle ou un PDF joint', () => {
    assert.match(remitRefusal({ ...ready, hasPdf: false }) ?? '', /modèle/)
  })
})

describe('validation du contrat', () => {
  it('demande la signature du client', () => {
    assert.match(validateRefusal({ status: 'remitted', pieces: ['accepted'] }) ?? '', /signé/)
  })

  it('demande toutes les pièces validées', () => {
    assert.match(validateRefusal({ status: 'signed', pieces: ['accepted', 'received'] }) ?? '', /Une pièce/)
    assert.match(validateRefusal({ status: 'signed', pieces: ['missing', 'refused'] }) ?? '', /2 pièces/)
  })

  it('passe quand le contrat est signé et les pièces validées', () => {
    assert.equal(validateRefusal({ status: 'signed', pieces: ['accepted', 'accepted'] }), null)
    assert.equal(validateRefusal({ status: 'signed', pieces: [] }), null)
  })
})

describe('signature', () => {
  it('demande la case cochée et le prénom et le nom', () => {
    const refused = parseSignature({ consent: null, name: 'Martin' })
    assert.equal(refused.ok, false)
    if (!refused.ok) {
      assert.ok(refused.errors.consent)
      assert.ok(refused.errors.name)
    }
  })

  it('garde le nom débarrassé de ses espaces en trop', () => {
    assert.deepEqual(parseSignature({ consent: 'on', name: '  Camille   Martin ' }), { ok: true, name: 'Camille Martin' })
  })

  it('refuse un nom trop long', () => {
    const refused = parseSignature({ consent: 'on', name: `Camille ${'x'.repeat(130)}` })
    assert.equal(refused.ok, false)
  })

  it('garde le navigateur tronqué, sans caractère de contrôle', () => {
    assert.equal(signerUserAgent('Mozilla\n/5.0'), 'Mozilla/5.0')
    assert.equal(signerUserAgent('a'.repeat(400))?.length, 300)
    assert.equal(signerUserAgent('  '), null)
  })
})

describe('retrait', () => {
  it('accepte un motif vide ou court, refuse au-delà de 500 caractères', () => {
    assert.deepEqual(parseWithdrawalReason('  '), { ok: true, reason: null })
    assert.deepEqual(parseWithdrawalReason(' Erreur  de nom '), { ok: true, reason: 'Erreur de nom' })
    assert.equal(parseWithdrawalReason('x'.repeat(501)).ok, false)
  })
})

describe('le PDF', () => {
  const pdf = new TextEncoder().encode('%PDF-1.7\n…')

  it('accepte un PDF, refuse le reste', () => {
    assert.equal(checkContractPdf(pdf), null)
    assert.match(checkContractPdf(new TextEncoder().encode('bonjour')) ?? '', /PDF/)
    assert.match(checkContractPdf(new Uint8Array()) ?? '', /Choisissez/)
  })

  it('garde un nom de fichier sans chemin', () => {
    assert.equal(contractFileName('C:\\Users\\x\\contrat Durand.pdf'), 'contrat Durand.pdf')
    assert.equal(contractFileName(''), 'contrat-de-domiciliation.pdf')
  })
})

describe('étapes lues par le client', () => {
  const states = (facts: Parameters<typeof dossierSteps>[0]) => dossierSteps(facts).map((step) => step.state)

  it('devis à accepter : le reste attend', () => {
    assert.deepEqual(states({ proposal: 'sent', pieces: ['missing'], agreement: null }), [
      'current',
      'current',
      'upcoming',
      'upcoming',
    ])
  })

  it('devis accepté, pièces en vérification : le centre prépare le contrat', () => {
    assert.deepEqual(states({ proposal: 'accepted', pieces: ['received', 'accepted'], agreement: null }), [
      'done',
      'waiting',
      'waiting',
      'upcoming',
    ])
  })

  it('contrat remis : à signer ; signé : au centre ; validé : tout est fait', () => {
    assert.equal(states({ proposal: 'accepted', pieces: ['accepted'], agreement: 'remitted' })[2], 'current')
    assert.equal(states({ proposal: 'accepted', pieces: ['accepted'], agreement: 'signed' })[2], 'waiting')
    assert.deepEqual(states({ proposal: 'accepted', pieces: ['accepted'], agreement: 'validated' }), [
      'done',
      'done',
      'done',
      'done',
    ])
  })
})

describe('rappels de la cloche du client', () => {
  it('rappelle les pièces à déposer, tant qu’il en manque', () => {
    const todos = clientTodos([{ clientId: 'a', clientName: 'Atelier', pieces: ['missing', 'refused', 'accepted'], agreement: null }], false)
    assert.deepEqual(
      todos.map((todo) => [todo.label, todo.summary, todo.href]),
      [['Déposez vos pièces justificatives', '2 pièces à déposer', '/compte/pieces']],
    )
  })

  it('se tait quand tout est déposé', () => {
    assert.deepEqual(clientTodos([{ clientId: 'a', clientName: 'Atelier', pieces: ['received', 'accepted'], agreement: null }], false), [])
  })

  it('rappelle le contrat à signer, avec le nom de la société s’il y en a plusieurs', () => {
    const todos = clientTodos([{ clientId: 'a', clientName: 'Atelier', pieces: ['accepted'], agreement: 'remitted' }], true)
    assert.deepEqual(
      todos.map((todo) => [todo.key, todo.summary, todo.href]),
      [['contrat', 'Contrat à lire et signer en ligne — Atelier', '/compte/pieces#contrat-a']],
    )
  })
})
