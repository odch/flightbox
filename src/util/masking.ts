export function maskEmail(email: string | null | undefined): string | null | undefined {
  if (!email) {
    return email
  }

  if (!email.includes('@')) {
    return maskText(email)
  }

  const [localPart, domain] = email.split('@')
  const maskedLocal = maskText(localPart)!
  const [domainName, tld] = domain.split('.')
  const maskedDomain = maskText(domainName)! + '.' + tld
  return `${maskedLocal}@${maskedDomain}`
}

export function maskPhone(phone: string | null | undefined): string | null | undefined {
  if (!phone) {
    return phone
  }

  const visibleDigits = 2
  // A single character used to throw ('*'.repeat(-1)) and break the list;
  // masked wholly, as nothing would be left to show (as the server does,
  // functions/movements/domain/masking.js).
  if (phone.length < visibleDigits) {
    return '*'.repeat(phone.length)
  }
  const maskedLength = phone.length - visibleDigits
  return '*'.repeat(maskedLength) + phone.slice(-visibleDigits)
}

export function maskText(text: string | null | undefined): string | null | undefined {
  if (!text) {
    return text
  }

  if (text.length < 3) {
    return '*'.repeat(text.length)
  }

  return text[0] + '*'.repeat(text.length - 2) + text.slice(-1)
}
