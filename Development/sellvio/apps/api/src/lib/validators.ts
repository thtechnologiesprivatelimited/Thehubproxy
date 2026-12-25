import { z } from "zod";

export const gstNumberSchema = z.string()
  .length(15, "GST number must be 15 characters")
  .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/, "Invalid GST number format")
  .optional()
  .or(z.literal(""))
  .transform(v => v || undefined);

export const phoneSchema = z.string()
  .regex(/^[6-9]\d{9}$/, "Invalid Indian phone number")
  .optional()
  .or(z.literal(""))
  .transform(v => v || undefined);

export const pincodeSchema = z.string()
  .regex(/^[1-9]\d{5}$/, "Invalid pincode")
  .optional()
  .or(z.literal(""))
  .transform(v => v || undefined);

export const emailSchema = z.string()
  .email("Invalid email address")
  .toLowerCase();

export const panSchema = z.string()
  .length(10, "PAN must be 10 characters")
  .regex(/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/, "Invalid PAN format")
  .optional()
  .or(z.literal(""))
  .transform(v => v || undefined);
