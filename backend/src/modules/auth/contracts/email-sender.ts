export interface EmailSender {
  sendInvitation(input: { email: string; name: string; token: string }): Promise<void>;
  sendPasswordReset(input: { email: string; name: string; token: string }): Promise<void>;
  sendPasswordChanged(input: { email: string; name: string }): Promise<void>;
}
