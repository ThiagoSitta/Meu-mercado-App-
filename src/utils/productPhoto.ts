export interface FetchedProductPhoto {
  ean: string;
  photoUrl: string | null;
  brand: string;
  productName: string;
  source: string | null;
  sourceUrl: string | null;
}

export interface EanLookupResult {
  ean: string;
  brand: string;
  photoUrl: string | null;
  productName: string;
  source: string | null;
  sourceUrl: string | null;
}

function normalizeLookupResponse(data: Partial<FetchedProductPhoto>): FetchedProductPhoto {
  return {
    ean: typeof data.ean === 'string' ? data.ean.replace(/\D/g, '').trim() : '',
    photoUrl:
      typeof data.photoUrl === 'string' && data.photoUrl.startsWith('https://')
        ? data.photoUrl
        : null,
    brand: typeof data.brand === 'string' ? data.brand.trim() : '',
    productName: typeof data.productName === 'string' ? data.productName.trim() : '',
    source: typeof data.source === 'string' ? data.source : null,
    sourceUrl:
      typeof data.sourceUrl === 'string' && data.sourceUrl.startsWith('https://')
        ? data.sourceUrl
        : null,
  };
}

export async function fetchProductPhotoFromWeb(input: {
  description: string;
  ean?: string;
}): Promise<FetchedProductPhoto> {
  const res = await fetch('/api/fetch-product-photo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      description: input.description,
      ean: input.ean || '',
    }),
  });
  if (!res.ok) {
    return {
      ean: '',
      photoUrl: null,
      brand: '',
      productName: '',
      source: null,
      sourceUrl: null,
    };
  }
  const data = (await res.json()) as Partial<FetchedProductPhoto>;
  return normalizeLookupResponse(data);
}

export async function lookupManufacturerByEan(
  ean: string,
  description = '',
): Promise<EanLookupResult> {
  const clean = ean.replace(/\D/g, '').trim();
  const cleanDesc = description.trim();
  if ((clean.length < 8 || clean.length > 14) && cleanDesc.length < 2) {
    return {
      ean: '',
      brand: '',
      photoUrl: null,
      productName: '',
      source: null,
      sourceUrl: null,
    };
  }
  const res = await fetch('/api/lookup-ean', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ean: clean, description: cleanDesc }),
  });
  if (!res.ok) {
    return {
      ean: '',
      brand: '',
      photoUrl: null,
      productName: '',
      source: null,
      sourceUrl: null,
    };
  }
  const data = (await res.json()) as Partial<EanLookupResult>;
  return normalizeLookupResponse(data);
}
