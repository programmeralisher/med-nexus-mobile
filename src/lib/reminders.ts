import { balanceOf, monthKey, type Customer } from "./store";

/** Reminders start on this day of each month. */
export const REMINDER_DAY = 10;
const QUIET_DAYS = 30;

/**
 * A customer is due for a reminder when ALL of these are true: it is the 10th
 * or later, they owe money, this month is not marked paid, and they have paid
 * nothing for more than 30 days (or, if they never paid, their first item is
 * older than that). So someone who pays on the 20th or 29th is not chased.
 */
export function isReminderDue(c: Customer, now = new Date()): boolean {
  if (now.getDate() < REMINDER_DAY) return false;
  if (balanceOf(c) <= 0) return false;
  if (c.paidMonths.includes(monthKey(now.toISOString()))) return false;
  const times = (type: "item" | "payment") =>
    c.entries.filter((e) => e.type === type).map((e) => +new Date(e.date));
  const payments = times("payment");
  const since = payments.length ? Math.max(...payments) : Math.min(...times("item"));
  return +now - since > QUIET_DAYS * 24 * 60 * 60 * 1000;
}
