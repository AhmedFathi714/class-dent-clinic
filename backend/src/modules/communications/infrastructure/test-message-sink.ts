import type { MessageProvider, MessageProviderSubmission } from '../contracts/message-provider'

export class TestMessageSink implements MessageProvider {
  readonly name = 'TEST_SINK'
  readonly configured = true
  readonly submissions: Array<{jobId:string;channel:string;recipient:string;templateCode:string}> = []
  constructor(environment=process.env.NODE_ENV){if(environment!=='test'||process.env.ALLOW_TEST_MESSAGE_SINK!=='true')throw new Error('Test message sink requires explicit test-only guard')}
  async submit(input:{jobId:string;channel:string;recipient:string;templateCode:string}):Promise<MessageProviderSubmission>{this.submissions.push(input);return{providerMessageId:`test-${input.jobId}`,state:'SUBMITTED'}}
}
