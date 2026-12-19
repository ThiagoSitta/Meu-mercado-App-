export interface FetchedProductPhoto {
  photoUrl: string | null;
  brand: string;
  source: string | null;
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
    return { photoUrl: null, brand: '', source: null };
  }
  const data = (await res.json()) as Partial<FetchedProductPhoto>;
  return {
    photoUrl: typeof data.photoUrl === 'string' && data.photoUrl.startsWith('https://')
      ? data.photoUrl
      : null,
    brand: typeof data.brand === 'string' ? data.brand : '',
    source: typeof data.source === 'string' ? data.source : null,
  };
}
