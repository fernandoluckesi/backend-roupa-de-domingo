/**
 * Embalagem de cada tipo de peca, ja com a peca dentro. Valores estimados (a loja absorve
 * pequenas diferencas para o frete real): ajuste aqui quando tiver as medidas de verdade.
 */
export interface PackageSpec {
  weightGrams: number;
  heightCm: number;
  widthCm: number;
  lengthCm: number;
}

const PACKAGES: Record<"camiseta" | "oversized" | "moletom" | "caneca", PackageSpec> = {
  camiseta: { weightGrams: 250, heightCm: 4, widthCm: 20, lengthCm: 28 },
  oversized: { weightGrams: 300, heightCm: 4, widthCm: 22, lengthCm: 30 },
  moletom: { weightGrams: 700, heightCm: 8, widthCm: 25, lengthCm: 32 },
  caneca: { weightGrams: 500, heightCm: 12, widthCm: 12, lengthCm: 15 },
};

/** Tipo de peca pelo slug do produto (camiseta-..., oversized-..., moletom-gola-careca-..., caneca-...). */
export function packageFor(productSlug: string | null | undefined): PackageSpec {
  const slug = productSlug ?? "";
  if (slug.startsWith("caneca")) return PACKAGES.caneca;
  if (slug.startsWith("moletom")) return PACKAGES.moletom;
  if (slug.startsWith("oversized")) return PACKAGES.oversized;
  return PACKAGES.camiseta;
}

/** Item a cotar: o tipo de peca sai do slug; o preco entra como valor declarado. */
export interface ShippingItem {
  productSlug: string | null;
  quantity: number;
  unitPriceCents: number;
}

export const itemsWeightGrams = (items: ShippingItem[]) =>
  items.reduce((sum, i) => sum + packageFor(i.productSlug).weightGrams * i.quantity, 0);
