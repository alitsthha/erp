export function normalizeWhatsappNumber(value: string): string {
  const digitsOnly = value.replace(/\D/g, "");
  const number = digitsOnly.startsWith("0") ? digitsOnly.slice(1) : digitsOnly;
  // WhatsApp links require the country code for locally entered Nepal numbers.
  return /^9[78][0-9]{8}$/.test(number) ? `977${number}` : number;
}
