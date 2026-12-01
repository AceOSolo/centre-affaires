import { centsToDecimal, type CrmProductRecord } from './commun.ts'

/**
 * Un produit d'un CRM en ligne (ADR 102), lu comme un produit Dolibarr
 * (ADR 049) : le site lui applique les mêmes règles (`readDolibarrProductEvent`),
 * la référence fait tout. Module pur.
 */
export function productAsDolibarrEvent(product: CrmProductRecord): unknown {
  return {
    triggercode: product.removed ? 'PRODUCT_DELETE' : 'PRODUCT_MODIFY',
    object: {
      ref: product.ref,
      label: product.label,
      description: product.description ?? '',
      type: product.isService ? '1' : '0',
      price: product.priceCents === null ? undefined : centsToDecimal(product.priceCents),
      tva_tx: product.vatRateBp === null ? undefined : (product.vatRateBp / 100).toFixed(3),
      status: product.active ? '1' : '0',
      duration_unit: product.monthly ? 'm' : '',
    },
  }
}
