'use client'

import { useState } from 'react'

/**
 * Une référence Dolibarr à recopier, avec son bouton « Copier » (recette du
 * 11/12). La référence reste du texte sélectionnable ; sans presse-papiers
 * (page en HTTP, navigateur qui refuse), l'écran dit de la copier au clavier,
 * comme le code d'un agenda Google (`agenda-google-copie.tsx`).
 */
export function CopierReference({ value }: { value: string }) {
  const [outcome, setOutcome] = useState<'copie' | 'manuel'>()

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setOutcome('copie')
    } catch {
      setOutcome('manuel')
    }
  }

  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {/* Pas de `<code>` : il passerait en police monospace, que la charte exclut. */}
      <span className="break-all font-medium text-foreground select-all">{value}</span>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copier la référence ${value}`}
        className="min-h-6 rounded-md border border-border bg-white px-2.5 py-0.5 text-xs font-medium transition-colors duration-150 ease-out hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Copier
      </button>
      {/* Toujours présent, vide au départ : le message est annoncé quand il change. */}
      <span role="status" className="text-xs text-muted-foreground">
        {outcome === 'copie' && 'Copiée.'}
        {outcome === 'manuel' && 'Copie impossible : sélectionnez la référence et faites Ctrl+C.'}
      </span>
    </span>
  )
}
