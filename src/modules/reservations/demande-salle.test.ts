import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { CRITERIA_FIELDS, defaultRoomLayouts } from '../ressources/capacites.ts'
import { askedQuestionnaire, LICENCE_REFUSAL, licenceQuestion, readRequestAnswers, requestTitle, ROOM_MISMATCH_MESSAGE } from './demande-salle.ts'
import { defaultQuestionnaires } from './questionnaires.ts'

const layouts = [...defaultRoomLayouts]
const salle = { resourceType: 'salle' as const, capacity: 10, attributes: { capacites: { reunion: 10, theatre: 25 }, equipements: ['Visio'] } }
const today = '2026-11-27'

function form(entries: Record<string, string | string[]>) {
  return {
    get: (name: string) => {
      const value = entries[name]
      return Array.isArray(value) ? value[0] : value
    },
    getAll: (name: string) => {
      const value = entries[name]
      return value === undefined ? [] : Array.isArray(value) ? value : [value]
    },
  }
}

const usage = { 'q.usage': 'reunion' }

describe('réponses d’une demande de salle', () => {
  it('range les critères avec les réponses, sans reposer leurs questions', () => {
    const read = readRequestAnswers({
      resource: salle,
      questionnaire: defaultQuestionnaires.salle,
      formData: form({ ...usage, [CRITERIA_FIELDS.participants]: '20', [CRITERIA_FIELDS.layout]: 'theatre', [CRITERIA_FIELDS.equipment]: 'visio' }),
      layouts,
      today,
    })
    assert.equal(read.ok, true)
    if (!read.ok) return
    assert.deepEqual(read.answers, { participants: 20, disposition: 'theatre', equipements: ['Visio'], usage: 'reunion' })
    assert.deepEqual(read.describedAnswers.slice(0, 3).map((answer) => answer.value), ['20', 'Théâtre', 'Visio'])
    // La question « Nombre de participants » du questionnaire n'est pas exigée une seconde fois.
    assert.ok(!read.describedAnswers.some((answer) => answer.label === 'Nombre de participants'))
  })

  it('refuse une salle qui ne convient pas', () => {
    const read = readRequestAnswers({
      resource: salle,
      questionnaire: defaultQuestionnaires.salle,
      formData: form({ ...usage, [CRITERIA_FIELDS.participants]: '12', [CRITERIA_FIELDS.layout]: 'reunion' }),
      layouts,
      today,
    })
    assert.deepEqual(read.ok ? undefined : read.mismatch, ROOM_MISMATCH_MESSAGE)
    const absent = readRequestAnswers({
      resource: salle,
      questionnaire: defaultQuestionnaires.salle,
      formData: form({ ...usage, [CRITERIA_FIELDS.participants]: '2', [CRITERIA_FIELDS.layout]: 'reunion', [CRITERIA_FIELDS.equipment]: 'Paperboard' }),
      layouts,
      today,
    })
    assert.deepEqual(absent.ok ? undefined : absent.mismatch, ROOM_MISMATCH_MESSAGE)
  })

  it('exige les critères d’une salle', () => {
    const read = readRequestAnswers({ resource: salle, questionnaire: defaultQuestionnaires.salle, formData: form(usage), layouts, today })
    assert.equal(read.ok, false)
    if (!read.ok) assert.ok(read.criteriaErrors?.[CRITERIA_FIELDS.participants])
  })

  it('un camion n’a pas de critères de salle', () => {
    const read = readRequestAnswers({
      resource: { resourceType: 'vehicule', capacity: null, attributes: {} },
      questionnaire: defaultQuestionnaires.vehicule,
      formData: form({ 'q.usage': 'livraison', 'q.trajet': 'Lyon – Paris', 'q.permis': 'oui' }),
      layouts,
      today,
    })
    assert.equal(read.ok, true)
  })
})

describe('permis du camion', () => {
  const camion = { resourceType: 'vehicule' as const, capacity: null, attributes: {} }
  const reponses = { 'q.usage': 'livraison', 'q.trajet': 'Lyon – Paris' }

  it('« non » arrête la demande, même si le reste est incomplet', () => {
    const read = readRequestAnswers({ resource: camion, questionnaire: defaultQuestionnaires.vehicule, formData: form({ 'q.permis': 'non' }), layouts, today })
    assert.equal(read.ok ? undefined : read.blocked, LICENCE_REFUSAL)
  })

  it('reste exigé, et posé à part de l’étape « Votre besoin »', () => {
    const read = readRequestAnswers({ resource: camion, questionnaire: defaultQuestionnaires.vehicule, formData: form(reponses), layouts, today })
    assert.ok(!read.ok && read.answerErrors?.permis)
    assert.ok(!askedQuestionnaire('vehicule', defaultQuestionnaires.vehicule).questions.some((question) => question.name === 'permis'))
    assert.ok(licenceQuestion('vehicule', defaultQuestionnaires.vehicule))
    assert.equal(licenceQuestion('salle', defaultQuestionnaires.vehicule), undefined)
  })
})

describe('intitulé déduit des réponses', () => {
  it('l’usage, sinon le service, puis le demandeur', () => {
    assert.equal(requestTitle([{ name: 'usage', label: 'Type', value: 'Formation' }], 'Salle de réunion', 'ACME'), 'Formation — ACME')
    assert.equal(requestTitle([], 'Camion ou utilitaire', 'Jeanne Martin'), 'Camion ou utilitaire — Jeanne Martin')
    assert.equal(requestTitle([], 'Bureau', ''), 'Bureau')
  })
})
