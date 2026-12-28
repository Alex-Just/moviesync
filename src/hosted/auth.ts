export interface AuthUser {
  id: string;
  email?: string;
  name?: string;
}

export interface WebhookEvent {
  type: string;
  userId?: string;
}

export interface AuthService {
  authenticate(request: Request): Promise<{ userId: string } | null>;
  getUser(userId: string): Promise<AuthUser>;
  verifyWebhook(request: Request): Promise<WebhookEvent | null>;
}
