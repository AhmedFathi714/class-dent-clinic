export async function completeCheckoutFlow(input: {
  paymentAlreadyPosted: boolean
  postPayment?: () => Promise<unknown>
  checkout: () => Promise<unknown>
  onPaymentPosted: () => void
}) {
  let paymentPosted = input.paymentAlreadyPosted
  if (!paymentPosted && input.postPayment) {
    await input.postPayment()
    paymentPosted = true
    input.onPaymentPosted()
  }
  await input.checkout()
  return { paymentPosted }
}
