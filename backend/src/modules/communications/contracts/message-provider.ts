export interface MessageProviderSubmission {
  providerMessageId: string
  state: 'SUBMITTED' | 'UNKNOWN_RECONCILIATION'
}

export interface MessageProvider {
  readonly name: string
  readonly configured: boolean
  submit(input: { jobId: string; channel: string; recipient: string; templateCode: string }): Promise<MessageProviderSubmission>
}
