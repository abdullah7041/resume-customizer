// Geidea's supported card numbers use a Luhn check digit.
export function validCardNumber(digits: string) {
  if (!/^\d{15,19}$/.test(digits) || /^(\d)\1+$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[i]);
    if ((digits.length - i) % 2 === 0) digit *= 2;
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}
