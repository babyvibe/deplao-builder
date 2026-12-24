/**
 * products.ts: products of each sales software -> ShopProduct, one row per thing that can be sold. Pure.
 *
 * Stock is what can still be sold where the software says so (Nhanh `inventory.available`, KiotViet on hand minus reserved,
 * Haravan `qty_available`, Pancake `remain_quantity`), never below 0. An item whose stock is not tracked has `stock: null`.
 */
import type { ShopProduct } from './types';
import { amount, httpsUrl, list, text } from './values';

const sellable = (value: number | null): number | null => (value === null ? null : Math.max(0, value));

/** Price before the discount, only when it is really higher. */
const before = (original: number | null, price: number | null): number | null =>
  (original !== null && price !== null && original > price ? original : null);

/** Default variant titles say nothing: "Default Title", "Mặc định". */
const variantTitle = (title: unknown): string => (/^(default title|default|mặc định)$/i.test(text(title)) ? '' : text(title));

/** https://developers.nhanh.group/pos/product/list: status 3 = no longer sold; depots carry ids only, no names. */
function nhanhProduct(p: any): ShopProduct {
  const price = amount(p?.prices?.retail, p?.price);
  return {
    code: text(p?.code, p?.id),
    barcode: text(p?.barcode),
    name: text(p?.name),
    unit: text(p?.units?.name),
    price,
    original_price: before(amount(p?.prices?.old), price),
    stock: sellable(amount(p?.inventory?.available, p?.inventory?.remain)),
    stock_by_branch: [],
    on_sale: Number(p?.status) !== 3,
    image_url: httpsUrl(p?.images?.avatar),
  };
}

function kiotVietProduct(p: any): ShopProduct {
  const branches = list(p?.inventories);
  const left = (row: any) => (amount(row?.onHand) ?? 0) - (amount(row?.reserved) ?? 0);
  return {
    code: text(p?.code),
    barcode: text(p?.barCode, p?.barcode),
    name: text(p?.fullName, p?.name),
    unit: text(p?.unit),
    price: amount(p?.basePrice),
    original_price: null,
    stock: branches.length > 0 ? sellable(branches.reduce((sum, row) => sum + left(row), 0)) : null,
    stock_by_branch: branches.length > 1
      ? branches.map((row) => ({ branch: text(row?.branchName, row?.branchId), stock: Math.max(0, left(row)) }))
      : [],
    on_sale: p?.isActive !== false && p?.allowsSale !== false,
    image_url: httpsUrl(...list(p?.images)),
  };
}

function haravanProducts(p: any): ShopProduct[] {
  const images = list(p?.images);
  const variants = list(p?.variants);
  return (variants.length > 0 ? variants : [{}]).map((v) => {
    const price = amount(v?.price);
    const own = v?.image_id ? images.find((image) => image?.id === v.image_id) : undefined;
    const extra = variantTitle(v?.title);
    return {
      code: text(v?.sku),
      barcode: text(v?.barcode),
      name: extra ? `${text(p?.title)} - ${extra}` : text(p?.title),
      unit: '',
      price,
      original_price: before(amount(v?.compare_at_price), price),
      // No inventory_management: the shop does not count this item
      stock: v?.inventory_management ? sellable(amount(v?.inventory_advance?.qty_available, v?.inventory_quantity)) : null,
      stock_by_branch: [],
      on_sale: true,
      image_url: httpsUrl(own?.src, p?.image?.src, images[0]?.src),
    };
  });
}

/** Rows the Sapo adapter already split by variant (toSapoSellableItems). */
function sapoProduct(p: any): ShopProduct {
  const variant = list(p?.variants)[0];
  const price = amount(p?.price);
  const tracked = variant ? variant.inventory_management !== null && variant.inventory_management !== '' : true;
  return {
    code: text(p?.sku),
    barcode: text(p?.barcode),
    name: text(p?.name, p?.title),
    unit: text(variant?.unit),
    price,
    original_price: before(amount(p?.compare_at_price), price),
    stock: tracked ? sellable(amount(p?.inventory_quantity)) : null,
    stock_by_branch: [],
    on_sale: true,
    image_url: httpsUrl(p?.image?.src),
  };
}

function pancakeProduct(p: any): ShopProduct {
  const details = list(p?.fields).map((field) => text(field?.value)).filter(Boolean).join(' / ');
  const name = text(p?.product?.name, p?.name);
  return {
    code: text(p?.display_id, p?.custom_id, p?.product?.display_id),
    barcode: text(p?.barcode),
    name: details ? `${name} - ${details}` : name,
    unit: '',
    price: amount(p?.retail_price),
    original_price: null,
    stock: sellable(amount(p?.remain_quantity)),
    stock_by_branch: [],
    on_sale: p?.is_hidden !== true && p?.is_locked !== true,
    image_url: httpsUrl(...list(p?.images)),
  };
}

export function shopProducts(type: string, rows: any[]): ShopProduct[] {
  // Nhanh lists the parent product next to its sizes and colours: only those can be sold
  const parents = new Set(type === 'nhanh' ? rows.map((row) => text(row?.parentId)).filter(Boolean) : []);
  const all = rows.filter((row) => !parents.has(text(row?.id))).flatMap((row): ShopProduct[] => {
    if (!row || typeof row !== 'object') return [];
    switch (type) {
      case 'nhanh': return [nhanhProduct(row)];
      case 'kiotviet': return [kiotVietProduct(row)];
      case 'haravan': return haravanProducts(row);
      case 'sapo': return [sapoProduct(row)];
      case 'pancake': return [pancakeProduct(row)];
      default: return [];
    }
  });
  return all.filter((product) => product.name || product.code);
}
