import { z } from 'zod';

export const emailSchema = z.string().trim().email().max(254).transform(v => v.toLowerCase());
export const passwordSchema = z.string().min(8).max(128);
export const authSchema = z.object({ email: emailSchema, password: passwordSchema }).strict();
export const ledgerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR')
}).strict();
export const renameLedgerSchema = ledgerSchema.pick({ name: true });
export const transactionSchema = z.object({
  amountMinor: z.number().int().safe().refine(v => v !== 0, 'Amount cannot be zero'),
  occurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v, 'Invalid date'),
  remark: z.string().max(2000).default('')
}).strict();
export const transactionPatchSchema = transactionSchema.partial().refine(v => Object.keys(v).length > 0);
export const shareSchema = z.object({ email: emailSchema }).strict();
export type LedgerInput = z.infer<typeof ledgerSchema>;
export type TransactionInput = z.infer<typeof transactionSchema>;
export type User = { id: string; email: string };
export type Ledger = { id: string; name: string; currency: string; role: 'owner' | 'viewer'; balanceMinor: string; createdAt: string };
export type Transaction = { id: string; ledgerId: string; amountMinor: string; occurredOn: string; remark: string; createdAt: string; updatedAt: string };
export type Attachment = { id: string; transactionId: string; fileName: string; contentType: string; sizeBytes: number; createdAt: string };
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const ACCEPTED_ATTACHMENT_TYPES = [
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf',
  'text/plain', 'text/csv', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
] as const;
export type Page<T> = { items: T[]; nextCursor: string | null };
export type AuthResponse = { token: string; user: User };

export function balanceTone(amountMinor: string | number): 'positive' | 'nonpositive' {
  return BigInt(amountMinor) > 0n ? 'positive' : 'nonpositive';
}

export function formatMoney(amountMinor: string | number, currency = 'INR'): string {
  const amount = BigInt(amountMinor);
  const sign = amount < 0n ? '-' : '';
  const abs = amount < 0n ? -amount : amount;
  const decimal = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return `${sign}${new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(Number(decimal))}`;
}
