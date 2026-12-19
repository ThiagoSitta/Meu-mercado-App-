import type { DraftReceiptItem, ParsedReceiptResult } from '../types';
import {
  normalizeEan,
  normalizeUnit,
  roundMoney,
  roundQty,
  sanitizeCnpj,
  todayISO,
} from './format';

function getFirstTagText(parent: Element | Document, tagNames: string[]): string {
  for (const name of tagNames) {
    const els = parent.getElementsByTagName(name);
    if (els.length > 0 && els[0].textContent) {
      return els[0].textContent.trim();
    }
    const localEls = parent.getElementsByTagNameNS('*', name);
    if (localEls.length > 0 && localEls[0].textContent) {
      return localEls[0].textContent.trim();
    }
  }
  return '';
}

function formatIsoFromNfceDate(raw: string): string {
  if (!raw) return todayISO();
  const isoMatch = raw.match(/(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const compactMatch = raw.match(/^(\d{4})(\d{2})(\d{2})/);
  if (compactMatch) return `${compactMatch[1]}-${compactMatch[2]}-${compactMatch[3]}`;
  return todayISO();
}

/**
 * Deterministic parser for Brazilian NFC-e, NF-e, and SAT CF-e XML receipts.
 * Extracts supermarket identity (name, legalName, CNPJ, address, city) and item EAN/barcodes.
 */
export function parseBrazilianReceiptXml(xmlText: string): ParsedReceiptResult {
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, 'application/xml');

  const parseError = xmlDoc.getElementsByTagName('parsererror');
  if (parseError.length > 0) {
    throw new Error('O arquivo XML não pôde ser lido. Verifique se é um cupom fiscal NFC-e / NF-e / SAT válido.');
  }

  // Extract Supermarket info (<emit>)
  const emitNode =
    xmlDoc.getElementsByTagName('emit')[0] ??
    xmlDoc.getElementsByTagNameNS('*', 'emit')[0] ??
    xmlDoc;

  const xFant = getFirstTagText(emitNode, ['xFant']).replace(/\s+/g, ' ').trim();
  const xNome = getFirstTagText(emitNode, ['xNome']).replace(/\s+/g, ' ').trim();
  const supermarket = (xFant || xNome || 'Supermercado (XML)').slice(0, 80);
  const legalName = xNome.slice(0, 120);
  const cnpj = sanitizeCnpj(getFirstTagText(emitNode, ['CNPJ']));

  const enderNode =
    emitNode.getElementsByTagName('enderEmit')[0] ??
    emitNode.getElementsByTagNameNS('*', 'enderEmit')[0] ??
    emitNode;
  const xLgr = getFirstTagText(enderNode, ['xLgr']).replace(/\s+/g, ' ').trim();
  const nro = getFirstTagText(enderNode, ['nro']).trim();
  const xBairro = getFirstTagText(enderNode, ['xBairro']).replace(/\s+/g, ' ').trim();
  const xMun = getFirstTagText(enderNode, ['xMun']).replace(/\s+/g, ' ').trim();
  const uf = getFirstTagText(enderNode, ['UF']).trim().toUpperCase();

  const addressParts = [
    xLgr ? (nro ? `${xLgr}, ${nro}` : xLgr) : '',
    xBairro,
  ].filter(Boolean);
  const address = addressParts.join(' - ').slice(0, 180);
  const city = (xMun ? (uf ? `${xMun} / ${uf}` : xMun) : '').slice(0, 80);

  // Extract Date (<ide><dhEmi> or <dEmi>)
  const ideNode =
    xmlDoc.getElementsByTagName('ide')[0] ??
    xmlDoc.getElementsByTagNameNS('*', 'ide')[0] ??
    xmlDoc;
  const rawDate = getFirstTagText(ideNode, ['dhEmi', 'dEmi']);
  const purchaseDate = formatIsoFromNfceDate(rawDate);

  // Extract all <det> -> <prod> items including <cEAN> / <cEANTrib>
  let detNodes = Array.from(xmlDoc.getElementsByTagName('det'));
  if (detNodes.length === 0) {
    detNodes = Array.from(xmlDoc.getElementsByTagNameNS('*', 'det'));
  }

  const items: DraftReceiptItem[] = [];
  detNodes.forEach((det, idx) => {
    const prod =
      det.getElementsByTagName('prod')[0] ??
      det.getElementsByTagNameNS('*', 'prod')[0] ??
      det;

    const description = getFirstTagText(prod, ['xProd'])
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    if (!description) return;

    const rawEan = getFirstTagText(prod, ['cEAN', 'cEANTrib']);
    const ean = normalizeEan(rawEan);

    const qComRaw = getFirstTagText(prod, ['qCom']).replace(',', '.');
    const vUnComRaw = getFirstTagText(prod, ['vUnCom']).replace(',', '.');
    const vProdRaw = getFirstTagText(prod, ['vProd']).replace(',', '.');
    const uComRaw = getFirstTagText(prod, ['uCom']);

    const quantity = roundQty(Number.parseFloat(qComRaw) || 1);
    let unitPrice = roundMoney(Number.parseFloat(vUnComRaw) || 0);
    const lineTotal = roundMoney(Number.parseFloat(vProdRaw) || 0);

    if (unitPrice === 0 && lineTotal > 0 && quantity > 0) {
      unitPrice = roundMoney(lineTotal / quantity);
    }

    items.push({
      tempId: `xml_${idx}_${Date.now()}`,
      description,
      ean,
      quantity,
      unit: normalizeUnit(uComRaw),
      unitPrice,
    });
  });

  if (items.length === 0) {
    throw new Error('Nenhum item encontrado neste XML. Verifique se o arquivo contém tags <det><prod>.');
  }

  return {
    supermarket,
    supermarketMeta: {
      name: supermarket,
      legalName,
      cnpj,
      address,
      city,
    },
    purchaseDate,
    items,
  };
}

export const SAMPLE_NFCE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe>
    <infNFe Id="NFe35261200000000000191650010000123451000123456" versao="4.00">
      <ide>
        <dhEmi>${todayISO()}T10:15:00-03:00</dhEmi>
      </ide>
      <emit>
        <CNPJ>06057223000171</CNPJ>
        <xNome>SENDAS DISTRIBUIDORA S/A</xNome>
        <xFant>Assaí Atacadista</xFant>
        <enderEmit>
          <xLgr>Av. Aricanduva</xLgr>
          <nro>5555</nro>
          <xBairro>Vila Matilde</xBairro>
          <xMun>São Paulo</xMun>
          <UF>SP</UF>
        </enderEmit>
      </emit>
      <det nItem="1">
        <prod>
          <cEAN>7893500024996</cEAN>
          <xProd>Arroz Tio João Tipo 1 5kg</xProd>
          <uCom>PCT</uCom>
          <qCom>2.000</qCom>
          <vUnCom>27.90</vUnCom>
          <vProd>55.80</vProd>
        </prod>
      </det>
      <det nItem="2">
        <prod>
          <cEAN>7896006711117</cEAN>
          <xProd>Feijão Carioca Camil 1kg</xProd>
          <uCom>PCT</uCom>
          <qCom>3.000</qCom>
          <vUnCom>8.49</vUnCom>
          <vProd>25.47</vProd>
        </prod>
      </det>
      <det nItem="3">
        <prod>
          <cEAN>7898215151784</cEAN>
          <xProd>Leite Integral Piracanjuba 1L</xProd>
          <uCom>L</uCom>
          <qCom>6.000</qCom>
          <vUnCom>5.29</vUnCom>
          <vProd>31.74</vProd>
        </prod>
      </det>
      <det nItem="4">
        <prod>
          <cEAN>7896089011357</cEAN>
          <xProd>Café Pilão Tradicional 500g</xProd>
          <uCom>PCT</uCom>
          <qCom>2.000</qCom>
          <vUnCom>19.90</vUnCom>
          <vProd>39.80</vProd>
        </prod>
      </det>
      <det nItem="5">
        <prod>
          <cEAN>5601252101015</cEAN>
          <xProd>Azeite Extra Virgem Gallo 500ml</xProd>
          <uCom>UN</uCom>
          <qCom>1.000</qCom>
          <vUnCom>38.50</vUnCom>
          <vProd>38.50</vProd>
        </prod>
      </det>
      <det nItem="6">
        <prod>
          <cEAN>SEM GTIN</cEAN>
          <xProd>Peito de Frango Sassami</xProd>
          <uCom>KG</uCom>
          <qCom>1.850</qCom>
          <vUnCom>21.90</vUnCom>
          <vProd>40.52</vProd>
        </prod>
      </det>
    </infNFe>
  </NFe>
</nfeProc>`;
