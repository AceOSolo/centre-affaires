import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  forwardModeOptionText,
  offeredForwardModes,
  readForwardMode,
  readForwardModeSettings,
  resolveForwardModes,
} from './reexpedition-regles.ts'

describe('modes d’envoi d’une réexpédition (ADR 092)', () => {
  it('propose par défaut la lettre simple et le recommandé avec accusé de réception, sans prix', () => {
    const settings = resolveForwardModes([])
    assert.deepEqual(
      settings.map((setting) => [setting.mode, setting.enabled, setting.indicativePriceCents]),
      [
        ['simple', true, null],
        ['registered', false, null],
        ['registered_ar', true, null],
      ],
    )
    assert.deepEqual(
      offeredForwardModes(settings).map((setting) => setting.mode),
      ['simple', 'registered_ar'],
    )
  })

  it('applique le réglage enregistré du centre, mode par mode', () => {
    const settings = resolveForwardModes([
      { mode: 'registered', enabled: 1, indicativePriceCents: 520, currency: 'EUR' },
      { mode: 'simple', enabled: 0, indicativePriceCents: null, currency: 'EUR' },
    ])
    assert.deepEqual(
      offeredForwardModes(settings).map((setting) => setting.mode),
      ['registered', 'registered_ar'],
    )
    assert.equal(settings[1].indicativePriceCents, 520)
  })

  it('annonce le prix indicatif quand il est réglé', () => {
    const [simple] = resolveForwardModes([{ mode: 'simple', enabled: true, indicativePriceCents: 152, currency: 'EUR' }])
    const text = forwardModeOptionText(simple)
    assert.equal(text.label, 'Lettre simple')
    assert.match(text.price ?? '', /^1,52\s€ environ, prix indicatif$/)
    assert.equal(forwardModeOptionText(resolveForwardModes([])[2]).price, null)
  })

  it('exige un mode parmi ceux proposés', () => {
    const offered = offeredForwardModes(resolveForwardModes([]))
    assert.deepEqual(readForwardMode('registered_ar', offered), { mode: 'registered_ar' })
    assert.match(readForwardMode('', offered).error ?? '', /Choisissez/)
    assert.match(readForwardMode('registered', offered).error ?? '', /plus proposé/)
    assert.match(readForwardMode('colis', offered).error ?? '', /plus proposé/)
  })

  it('lit le réglage de l’admin : prix en euros, au moins un mode proposé', () => {
    const read = readForwardModeSettings({ 'propose-simple': 'on', 'prix-simple': '1,52', 'prix-registered_ar': '' })
    assert.deepEqual(read.settings, [
      { mode: 'simple', enabled: true, indicativePriceCents: 152 },
      { mode: 'registered', enabled: false, indicativePriceCents: null },
      { mode: 'registered_ar', enabled: false, indicativePriceCents: null },
    ])
    assert.match(readForwardModeSettings({}).fieldErrors?.['propose-simple'] ?? '', /au moins un mode/)
    assert.match(
      readForwardModeSettings({ 'propose-simple': 'on', 'prix-simple': 'cher' }).fieldErrors?.['prix-simple'] ?? '',
      /illisible/,
    )
    assert.match(
      readForwardModeSettings({ 'propose-simple': 'on', 'prix-simple': '2000' }).fieldErrors?.['prix-simple'] ?? '',
      /au plus/,
    )
  })
})
