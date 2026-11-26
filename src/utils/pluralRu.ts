/**
 * Russian plural form for `n`: [one, few, many].
 * `n % 100` in 11–14 always takes the "many" form (11 заметок, not 11 заметку).
 */
export function pluralRu(n: number, forms: [string, string, string]): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 14) return forms[2];
  const mod10 = n % 10;
  if (mod10 === 1) return forms[0];
  if (mod10 >= 2 && mod10 <= 4) return forms[1];
  return forms[2];
}
