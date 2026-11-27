import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  capacityFieldName,
  criteriaAnswers,
  CRITERIA_FIELDS,
  defaultRoomLayouts,
  describeRoomCriteria,
  equipmentOptions,
  layoutKey,
  matchingRooms,
  parseCapacities,
  parseRoomCriteria,
  parseRoomLayouts,
  roomCapacities,
  roomLayoutsOf,
  roomMismatch,
  withoutCriteriaQuestions,
} from './capacites.ts'

const layouts = [...defaultRoomLayouts]

const horizon = { capacity: 12, attributes: { capacites: { reunion: 12, theatre: 30, 'en-u': 10 }, equipements: ['Visio', 'Écran'] } }
const atelier = { capacity: 8, attributes: { capacites: { reunion: 8, debout: 20 }, equipements: ['Paperboard', 'écran'] } }
// Fiche pas encore remplie : sa capacité générale vaut pour « Réunion ».
const ancienne = { capacity: 6, attributes: { equipements: ['visio'] } }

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

describe('capacités des salles par configuration', () => {
  it('lit les capacités de la fiche, pour les seules configurations du centre', () => {
    assert.deepEqual(roomCapacities(horizon, layouts), { reunion: 12, theatre: 30, 'en-u': 10 })
    assert.deepEqual(roomCapacities(horizon, [{ key: 'theatre', label: 'Théâtre' }]), { theatre: 30 })
  })

  it('sans capacité saisie, reprend la capacité générale en réunion', () => {
    assert.deepEqual(roomCapacities(ancienne, layouts), { reunion: 6 })
    assert.deepEqual(roomCapacities({ capacity: null, attributes: {} }, layouts), {})
  })

  it('dès qu’une capacité est saisie, la capacité générale ne compte plus', () => {
    assert.deepEqual(roomCapacities({ capacity: 40, attributes: { capacites: { debout: 25 } } }, layouts), { debout: 25 })
  })

  it('écarte les capacités illisibles', () => {
    assert.deepEqual(roomCapacities({ capacity: null, attributes: { capacites: { reunion: 0, theatre: 2.5, debout: '9' } } }, layouts), {})
  })
})

describe('choix d’une salle par ses critères', () => {
  it('croise configuration, capacité et équipements', () => {
    const criteria = { participants: 10, layout: 'reunion', equipment: ['écran'] }
    assert.deepEqual(matchingRooms([horizon, atelier, ancienne], criteria, layouts), [horizon])
    assert.equal(roomMismatch(atelier, criteria, layouts), 'capacite')
    assert.equal(roomMismatch(ancienne, criteria, layouts), 'capacite')
  })

  it('une salle sans capacité pour la configuration ne l’offre pas', () => {
    assert.equal(roomMismatch(horizon, { participants: 5, layout: 'debout', equipment: [] }, layouts), 'configuration')
    assert.equal(roomMismatch(ancienne, { participants: 2, layout: 'theatre', equipment: [] }, layouts), 'configuration')
  })

  it('exige chaque équipement demandé, sans tenir compte de la casse', () => {
    assert.equal(roomMismatch(horizon, { participants: 2, layout: 'reunion', equipment: ['VISIO', 'écran'] }, layouts), undefined)
    assert.equal(roomMismatch(horizon, { participants: 2, layout: 'reunion', equipment: ['Paperboard'] }, layouts), 'equipement')
  })

  it('une capacité égale au nombre de personnes suffit', () => {
    assert.equal(roomMismatch(horizon, { participants: 30, layout: 'theatre', equipment: [] }, layouts), undefined)
    assert.equal(roomMismatch(horizon, { participants: 31, layout: 'theatre', equipment: [] }, layouts), 'capacite')
  })

  it('propose les équipements des salles, sans doublon', () => {
    assert.deepEqual(equipmentOptions([horizon, atelier, ancienne]), ['Visio', 'Écran', 'Paperboard'])
  })
})

describe('critères envoyés par le formulaire', () => {
  const options = equipmentOptions([horizon, atelier])

  it('les relit', () => {
    const parsed = parseRoomCriteria(form({ [CRITERIA_FIELDS.participants]: '12', [CRITERIA_FIELDS.layout]: 'theatre', [CRITERIA_FIELDS.equipment]: ['visio', 'Visio'] }), layouts, options)
    assert.deepEqual(parsed, { ok: true, criteria: { participants: 12, layout: 'theatre', equipment: ['Visio'] } })
  })

  it('refuse ce qui manque ou n’est pas proposé', () => {
    const parsed = parseRoomCriteria(form({ [CRITERIA_FIELDS.participants]: '0', [CRITERIA_FIELDS.layout]: 'cabaret', [CRITERIA_FIELDS.equipment]: ['Piano'] }), layouts, options)
    assert.equal(parsed.ok, false)
    if (!parsed.ok) assert.deepEqual(Object.keys(parsed.errors).sort(), Object.values(CRITERIA_FIELDS).sort())
    const empty = parseRoomCriteria(form({}), layouts, options)
    assert.equal(empty.ok, false)
    if (!empty.ok) assert.match(empty.errors[CRITERIA_FIELDS.participants], /nombre de personnes/)
  })

  it('les décrit et les range sous les clés des anciennes questions', () => {
    const criteria = { participants: 12, layout: 'en-u', equipment: ['Visio'] }
    assert.deepEqual(describeRoomCriteria(criteria, layouts).map((answer) => `${answer.label} : ${answer.value}`), [
      'Nombre de personnes : 12',
      'Configuration : En U',
      'Équipements : Visio',
    ])
    assert.deepEqual(criteriaAnswers(criteria), { participants: 12, disposition: 'en-u', equipements: ['Visio'] })
  })

  it('retire du questionnaire les questions que les critères posent déjà', () => {
    const questionnaire = {
      questions: [
        { name: 'participants', label: 'Participants', kind: 'integer' as const },
        { name: 'usage', label: 'Usage', kind: 'text' as const },
        { name: 'disposition', label: 'Disposition', kind: 'choice' as const },
        { name: 'detail', label: 'Détail', kind: 'text' as const, showWhen: { question: 'disposition', values: ['u'] } },
      ],
    }
    assert.deepEqual(withoutCriteriaQuestions(questionnaire).questions.map((question) => question.name), ['usage'])
  })
})

describe('liste des configurations du centre', () => {
  it('sans réglage, la liste par défaut', () => {
    assert.deepEqual(roomLayoutsOf(null).map((layout) => layout.label), ['Réunion', 'Théâtre', 'En U', 'Debout'])
    assert.deepEqual(roomLayoutsOf([]), layouts)
  })

  it('une clé naît du libellé', () => {
    assert.equal(layoutKey('En U'), 'en-u')
    assert.equal(layoutKey('Théâtre'), 'theatre')
    assert.equal(layoutKey('!!!'), 'configuration')
  })

  it('renomme sans changer la clé, retire, ajoute', () => {
    const parsed = parseRoomLayouts(
      form({
        'layout.0.key': 'reunion', 'layout.0.label': 'Autour d’une table',
        'layout.1.key': 'theatre', 'layout.1.label': 'Théâtre', 'layout.1.remove': 'on',
        'layout.new': 'Cabaret',
      }),
      2,
    )
    assert.deepEqual(parsed, { ok: true, layouts: [{ key: 'reunion', label: 'Autour d’une table' }, { key: 'cabaret', label: 'Cabaret' }] })
  })

  it('refuse un doublon et une liste vide', () => {
    assert.equal(parseRoomLayouts(form({ 'layout.0.key': 'reunion', 'layout.0.label': 'Réunion', 'layout.new': 'réunion' }), 1).ok, false)
    assert.equal(parseRoomLayouts(form({ 'layout.0.key': 'reunion', 'layout.0.label': 'Réunion', 'layout.0.remove': 'on' }), 1).ok, false)
  })

  it('une nouvelle clé reste unique', () => {
    const parsed = parseRoomLayouts(form({ 'layout.0.key': 'debout', 'layout.0.label': 'Cocktail', 'layout.new': 'Debout' }), 1)
    assert.deepEqual(parsed, { ok: true, layouts: [{ key: 'debout', label: 'Cocktail' }, { key: 'debout-2', label: 'Debout' }] })
  })
})

describe('capacités saisies sur la fiche', () => {
  it('un entier par configuration, vide pour ne pas l’offrir', () => {
    assert.deepEqual(parseCapacities(form({ [capacityFieldName('reunion')]: '12', [capacityFieldName('theatre')]: '' }), layouts), { ok: true, capacities: { reunion: 12 } })
    const bad = parseCapacities(form({ [capacityFieldName('debout')]: '-3' }), layouts)
    assert.equal(bad.ok, false)
  })
})
