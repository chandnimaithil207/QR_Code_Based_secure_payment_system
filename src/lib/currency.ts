// Indian Rupee formatting — the single source of truth for money display.
// Uses the Indian numbering system (1,25,000.00) everywhere.
export function formatINR(amount: number | string): string {
  const n = typeof amount === 'string' ? parseFloat(amount.replace(/[₹,\s]/g, '')) : amount;
  if (isNaN(n)) return '₹0.00';
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
