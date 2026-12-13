/**
 * Same-day (hoả tốc) delivery of Ship Nhanh: warehouse coordinates, carrier / warehouse normalization, quote filters.
 * Pure (shared by the adapter and the renderer).
 *
 * Nhanh rules (docs re-read 12-13):
 * - Instant = `serviceType: 5`, one rate request per carrier (`carrierIds` with exactly one of INSTANT_CARRIERS);
 * - receiver coordinates in `receiver.shippingLocation.latitude / longitude`;
 * - sender coordinates only come from the warehouse (`senderAddressId`): a warehouse without them cannot ship Instant;
 * - COD must be 0 (the rate answers code 1 with an empty list otherwise), so the receiver pays the driver.
 */
import { INSTANT_CARRIERS, SERVICE_TYPES } from './constants';
import { pointOf, type GeoPoint } from '../../maps/googleMapsLink';
import type { CarrierItem, CarrierService, RateQuote, SenderAddress } from './types';

export function warehousePoint(address: Pick<SenderAddress, 'latitude' | 'longitude'> | null | undefined): GeoPoint | null {
  if (!address) return null;
  return pointOf(address.latitude, address.longitude);
}

export function receiverPoint(receiver: { latitude?: unknown; longitude?: unknown } | null | undefined): GeoPoint | null {
  if (!receiver) return null;
  return pointOf(receiver.latitude, receiver.longitude);
}

/**
 * senderaddress/list sends numbers or numeric strings and 0 for "none": the app keeps numbers, or no field at all when
 * the warehouse has no location.
 */
export function normalizeSenderAddress(raw: unknown): SenderAddress {
  const item: Record<string, any> = { ...((raw && typeof raw === 'object') ? raw : {}) };
  const point = pointOf(item.latitude, item.longitude);
  if (point) {
    item.latitude = point.latitude;
    item.longitude = point.longitude;
  } else {
    delete item.latitude;
    delete item.longitude;
  }
  if (item.id !== undefined) item.id = Number(item.id);
  return item as SenderAddress;
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** carrier/list items use `id` (carrier and service) and `type` (service); the app reads carrierId / serviceId / serviceType. */
export function normalizeCarrier(raw: unknown): CarrierItem {
  const item: Record<string, any> = { ...((raw && typeof raw === 'object') ? raw : {}) };
  const services: CarrierService[] | undefined = Array.isArray(item.services)
    ? item.services.map((service: any) => ({
      ...service,
      serviceId: Number(service?.serviceId ?? service?.id ?? 0),
      name: String(service?.name ?? ''),
      serviceType: optionalNumber(service?.serviceType ?? service?.type),
    }))
    : undefined;
  return {
    ...item,
    carrierId: Number(item.carrierId ?? item.id ?? 0),
    name: String(item.name ?? ''),
    ...(services ? { services } : {}),
  } as CarrierItem;
}

export function isInstantCarrier(carrierId: number | null | undefined): boolean {
  return INSTANT_CARRIERS.includes(Number(carrierId));
}

/**
 * Instant carriers to ask for a quote: those of the loaded carrier list (with an instant service when services are
 * listed), else the documented three while the list is not loaded yet.
 */
export function instantCarrierIds(carriers: readonly CarrierItem[] | null | undefined): number[] {
  const list = carriers || [];
  if (!list.length) return [...INSTANT_CARRIERS];
  return list
    .filter((carrier) => isInstantCarrier(carrier.carrierId))
    .filter((carrier) => !carrier.services?.length
      || carrier.services.some((service) => service.serviceType === undefined || service.serviceType === SERVICE_TYPES.instant))
    .map((carrier) => carrier.carrierId);
}

export function isInstantQuote(quote: Pick<RateQuote, 'serviceType'> | null | undefined): boolean {
  return quote?.serviceType === SERVICE_TYPES.instant;
}
