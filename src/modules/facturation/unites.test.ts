import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { parseTimeUnitRules } from './parametres.ts'
import { DEFAULT_QUANTITY_RULES, thresholdUnit } from './tarifs.ts'
import {
  defaultUnitPhrase,
  durationToInput,
  parseDurationInput,
  passageRuleLines,
  quoteReason,
  rareUnitFields,
  timeUnits,
  unitDurationText,
  unitPhrase,
  unitRowFields,
  unitRowNote,
} from './unites.ts'

const SEUILS = { ...DEFAULT_QUANTITY_RULES, halfDayFromMinutes: 120, dayFromMinutes: 240 }

describe('durées saisies (ADR 088)', () => {
  it('lit les durées comme on les dit', () => {
    assert.equal(parseDurationInput('4 h'), 240)
    assert.equal(parseDurationInput('4h'), 240)
    assert.equal(parseDurationInput('4 h 10'), 250)
    assert.equal(parseDurationInput('4h05'), 245)
    assert.equal(parseDurationInput('4:30'), 270)
    assert.equal(parseDurationInput('45 min'), 45)
    assert.equal(parseDurationInput('3,5'), 210)
    assert.equal(parseDurationInput('3.25'), 195)
    assert.equal(parseDurationInput('50 h'), 3000)
  })

  it('refuse ce qui ne se lit pas', () => {
    for (const text of ['', 'quatre heures', '4 h 75', '-2', '3,33']) {
      assert.equal(parseDurationInput(text), undefined, text)
    }
  })

  it('rend une durée au format de saisie, relu à l’identique', () => {
    assert.equal(durationToInput(270), '4 h 30')
    assert.equal(durationToInput(null), '')
    assert.equal(parseDurationInput(durationToInput(245)), 245)
  })
})

describe('description des unités (ADR 088)', () => {
  it('dit la règle de passage avec les seuils', () => {
    const lines = passageRuleLines(SEUILS)
    assert.equal(lines[0], 'Jusqu’à 2 h : à l’heure.')
    assert.equal(lines[1], 'Au-delà de 2 h et jusqu’à 4 h : une demi-journée.')
    assert.equal(lines[2], 'Au-delà de 4 h : une journée.')
    assert.match(lines.at(-1)!, /Aucune tolérance/)
  })

  it('dit qu’à défaut de seuils, le moins cher est retenu', () => {
    assert.match(passageRuleLines(DEFAULT_QUANTITY_RULES)[0], /moins chère/)
    assert.match(passageRuleLines({ ...SEUILS, startedUnitToleranceMinutes: 10 }).at(-1)!, /10 premières minutes/)
  })

  it('donne la durée que le calcul compte', () => {
    assert.equal(unitDurationText('half_day', { ...SEUILS, halfDayMinutes: 270 }), '4 h 30')
    assert.equal(unitDurationText('day', SEUILS), 'Le jour entier')
  })

  it('prend la phrase du centre, sinon celle par défaut', () => {
    assert.equal(unitPhrase('day', { ...SEUILS, rateUnitPhrases: { day: 'De 8 h à 19 h.' } }), 'De 8 h à 19 h.')
    assert.equal(unitPhrase('day', { ...SEUILS, rateUnitPhrases: { day: '   ' } }), defaultUnitPhrase('day', SEUILS))
    assert.match(defaultUnitPhrase('half_day', SEUILS), /jusqu’à 4 h/)
  })

  it('explique l’unité retenue par le devis', () => {
    assert.match(quoteReason({ durationMinutes: 250, severalDays: false, unit: 'day', rules: SEUILS }), /Au-delà de 4 h : une journée/)
    assert.match(quoteReason({ durationMinutes: 240, severalDays: false, unit: 'half_day', rules: SEUILS }), /demi-journée/)
    assert.match(quoteReason({ durationMinutes: 250, severalDays: false, unit: 'half_day', rules: SEUILS }), /n’a pas de prix/)
    assert.match(quoteReason({ durationMinutes: 250, severalDays: false, unit: 'day', rules: DEFAULT_QUANTITY_RULES }), /moins chère/)
    assert.match(quoteReason({ durationMinutes: 3000, severalDays: true, unit: 'day', rules: SEUILS }), /plusieurs jours/)
  })
})

describe('formulaire des unités, une ligne par unité (ADR 097)', () => {
  it('chaque valeur enregistrée a sa place : sur une ligne ou sous « Plus d’options »', () => {
    const lues = new Set<string>()
    const saisie = new Proxy({} as Record<string, string | undefined>, {
      get: (_cible, nom) => {
        if (typeof nom === 'string') lues.add(nom)
        return undefined
      },
    })
    parseTimeUnitRules(saisie)
    const surLesLignes = timeUnits.flatMap((unit) => Object.values(unitRowFields[unit]))
    assert.deepEqual([...surLesLignes, ...rareUnitFields].sort(), [...lues].sort())
    assert.equal(new Set([...surLesLignes, ...rareUnitFields]).size, lues.size)
  })

  it('les seuils sont sur la ligne de l’unité qu’on quitte, la tolérance et les phrases repliées', () => {
    assert.deepEqual(unitRowFields.hour, { next: 'halfDayFromMinutes' })
    assert.deepEqual(unitRowFields.half_day, { duration: 'halfDayMinutes', next: 'dayFromMinutes' })
    assert.ok(rareUnitFields.includes('startedUnitToleranceMinutes'))
    assert.equal(unitRowNote('hour'), undefined)
    assert.match(unitRowNote('month') ?? '', /formule de location au mois/)
  })

  it('« demi-journée de 4 h, au-delà de 4 h une journée » se saisit et se calcule comme avant', () => {
    const result = parseTimeUnitRules({
      halfDayMinutes: '4 h',
      halfDayFromMinutes: '1 h',
      dayFromMinutes: '4 h',
      startedUnitToleranceMinutes: '0',
    })
    assert.equal(result.ok, true)
    const regles = { ...DEFAULT_QUANTITY_RULES, halfDayFromMinutes: 60, dayFromMinutes: 240 }
    assert.equal(thresholdUnit(240, regles), 'half_day')
    assert.equal(thresholdUnit(241, regles), 'day')
    assert.equal(thresholdUnit(60, regles), 'hour')
  })

  it('un seul « au-delà de » rempli : le message dit quoi ajouter', () => {
    const result = parseTimeUnitRules({ halfDayMinutes: '4 h', dayFromMinutes: '4 h', startedUnitToleranceMinutes: '0' })
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.fieldErrors.halfDayFromMinutes ?? '', /l’heure passe à la demi-journée/)
  })
})
