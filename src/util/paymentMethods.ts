export const PAYMENT_METHODS = [
  { value: 'card' },
  { value: 'checkout' },
  { value: 'cash' },
  { value: 'card_external' },
  { value: 'twint_external' },
  { value: 'invoice' },
]

// What a client may choose comes from the server (GET
// /app/movements/arrivals/<key>/payment, functions/movements/domain/
// paymentOptions.js); these are the labels of the stored methods.
export const getLabel = (value, t: (key: string) => string) => {
  const method = PAYMENT_METHODS.find(method => method.value === value.method)

  if (!method) {
    return value.method
  }

  const label = t(`paymentMethods.${method.value}`)

  if (method.value === 'invoice') {
    return `${label} (${value.invoiceRecipientName})`
  }

  return label
}
