import { DocumentIntegrityError, DocumentKeyError, openDocument } from '../../lib/chiffrement-documents.ts'
import { readObjectBytes } from '../../lib/stockage.ts'
import type { PdfToServe } from './domiciliation-queries.ts'

const refusalHeaders = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
}

/**
 * Renvoie le PDF d'un contrat de domiciliation (ADR 091) à qui a le droit de
 * l'ouvrir — droit vérifié par l'appelant, qui l'a trouvé avec ses propres
 * filtres. Le fichier est déchiffré et authentifié : un PDF altéré, ou
 * chiffré avec une autre clé, n'est pas montré.
 */
export async function serveContractPdf(
  pdf: PdfToServe,
  read: (key: string) => Promise<Uint8Array> = readObjectBytes,
): Promise<Response> {
  let plain: Uint8Array
  try {
    plain = openDocument(await read(pdf.storageKey), pdf.encryptionKeyVersion, pdf.storageKey)
  } catch (error) {
    if (error instanceof DocumentIntegrityError || error instanceof DocumentKeyError) {
      console.error(`Contrat ${pdf.id} refusé à la lecture`, error)
      const message =
        error instanceof DocumentKeyError
          ? 'Contrat momentanément illisible : la clé de déchiffrement des documents n’est pas configurée sur ce serveur.'
          : 'Contrat refusé : son contenu ne correspond pas à celui qui a été remis. Il n’a pas été affiché.'
      return new Response(message, { status: 500, headers: refusalHeaders })
    }
    throw error
  }
  const filename = pdf.fileName.replace(/[^\w.\- ]+/g, '_')
  return new Response(new Uint8Array(plain), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  })
}
