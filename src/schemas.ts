import { z } from "zod";

export const paymentMethod = z
  .enum(["already_paid", "card_on_receipt", "postpay"])
  .describe("already_paid = prepaid; card_on_receipt / postpay = recipient pays on receipt (cash on delivery)");

export const tariff = z
  .enum(["time_interval", "self_pickup"])
  .describe("time_interval = courier to the door in a time window; self_pickup = to a pickup point or parcel locker");

export const placeDims = z.object({
  dx: z.number().int().positive().describe("Length, cm"),
  dy: z.number().int().positive().describe("Width, cm"),
  dz: z.number().int().positive().describe("Height, cm"),
  weight_gross: z.number().int().positive().describe("Gross weight, grams"),
});

export const interval = z
  .object({
    from: z.string().describe("ISO 8601 UTC, e.g. 2026-12-10T09:00:00Z"),
    to: z.string().describe("ISO 8601 UTC"),
  })
  .describe("Time window in UTC");

export const address = z
  .object({
    full_address: z.string().describe("City, street, house, e.g. 'Санкт-Петербург, Невский проспект, 1'"),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
    geo_id: z.number().int().optional().describe("City geo_id from yd_detect_location"),
    room: z.string().optional().describe("Apartment / office; required when the building has them"),
    porch: z.string().optional(),
    floor: z.string().optional(),
    intercom: z.string().optional(),
    postal_code: z.string().optional(),
    comment: z.string().optional(),
  })
  .describe("Door delivery address");

export const recipient = z.object({
  first_name: z.string(),
  last_name: z.string(),
  patronymic: z.string().optional(),
  phone: z.string().describe("International format, e.g. +79001234567"),
  email: z.string().optional(),
});

export const item = z.object({
  name: z.string(),
  article: z.string().describe("SKU / article"),
  count: z.number().int().positive().default(1),
  unit_price: z.number().int().min(0).describe("Price per unit, kopecks (charged to recipient on postpay)"),
  assessed_unit_price: z.number().int().min(0).describe("Declared value per unit, kopecks"),
  nds: z
    .number()
    .int()
    .optional()
    .describe("VAT rate: 0, 5, 7, 10, 22, or -1 for no VAT"),
  inn: z.string().optional().describe("Supplier INN, if different from yours"),
  place_barcode: z.string().optional().describe("Barcode of the box this item is in; defaults to the first place"),
  marking_code: z.string().optional(),
  cargo_types: z.array(z.string()).optional().describe("Special handling codes, e.g. '80' for jewellery"),
  fitting: z.boolean().optional(),
});

export const place = z.object({
  barcode: z.string().optional().describe("Box barcode; generated when omitted (custom barcodes need manager approval)"),
  ...placeDims.shape,
});

export const requestRef = {
  request_id: z.string().optional().describe("Request id in Yandex Delivery, e.g. 77241d80...-udp"),
  request_code: z.string().optional().describe("Your own order number (info.operator_request_id)"),
};
