import { AppError } from '../../../shared/errors/appError'
import type { MessageProvider } from '../contracts/message-provider'

export class DisabledMessageProvider implements MessageProvider {
  readonly name = 'DISABLED'
  readonly configured = false
  async submit(): Promise<never> { throw new AppError('Message provider is not configured', 503, 'MESSAGE_PROVIDER_NOT_CONFIGURED') }
}
