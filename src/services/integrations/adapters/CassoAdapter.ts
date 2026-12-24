import axios from 'axios';
import { IntegrationAdapter, TestResult } from '../IntegrationAdapter';
import {
  ParsedPayment, WebhookAuthResult, WebhookCapableAdapter, WebhookRequest, parseCassoPayload, parseWebhookBody,
  verifyCassoWebhook,
} from '../paymentWebhook';
import { tr } from '../../../shared/i18n';

const V2_BASE = 'https://oauth.casso.vn/v2';
const V3_BASE = 'https://openapi.casso.vn/flow/v3';
const V3_TOKEN_URL = 'https://openapi.casso.vn/oauth/token';

/**
 * Casso payment adapter (bank transfers into the shop's accounts).
 * Credentials, one of:
 *   - appId + appSecret: API V3. An app made on https://open.casso.vn with the scopes flow:transaction:read, flow:user:read and
 *     flow:account:read; the pair is traded for a token that lives about 15 minutes.
 *   - apiKey: API V2, which Casso serves until 31/12/2026 (https://flow.casso.vn/docs/). Webhooks are not affected by that date.
 * With both, V3 is used.
 * Optional: secretKey = the "Key bảo mật" (security key) of the Webhook V2 integration (or the old Webhook). With a key → webhooks must have a valid signature.
 */
export class CassoAdapter extends IntegrationAdapter implements WebhookCapableAdapter {
  readonly type = 'casso';
  readonly name = 'Casso';

  private token?: { value: string; expiresAt: number };

  hasWebhookSecret(): boolean {
    return !!String(this.config.credentials.secretKey || '').trim();
  }

  verifyWebhook(req: WebhookRequest): WebhookAuthResult {
    return verifyCassoWebhook(req, this.config.credentials.secretKey);
  }

  parseWebhook(body: any): ParsedPayment[] {
    return parseCassoPayload(body);
  }

  private credential(key: string): string {
    return String(this.config.credentials[key] || '').trim();
  }

  private get usesV3(): boolean {
    return !!(this.credential('appId') && this.credential('appSecret'));
  }

  /** V3 access token, asked for again when less than a minute is left (Casso's advice). */
  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) return this.token.value;
    const res = await axios.post(
      V3_TOKEN_URL,
      { app_id: this.credential('appId'), app_secret: this.credential('appSecret') },
      { headers: { 'Content-Type': 'application/json' }, timeout: 10000 },
    );
    const value = String(res.data?.access_token || '');
    if (!value) throw new Error(tr('Casso không cấp token, kiểm tra lại App ID và App Secret'));
    this.token = { value, expiresAt: Date.now() + (Number(res.data?.expires_in ?? 900) - 60) * 1000 };
    return value;
  }

  private async apiGet(path: { v2: string; v3: string }, params?: Record<string, any>): Promise<any> {
    if (!this.usesV3 && !this.credential('apiKey')) throw new Error(tr('Thiếu App ID + App Secret (hoặc API Key cũ) của Casso'));
    const headers = this.usesV3
      ? { Authorization: `Bearer ${await this.accessToken()}` }
      : { Authorization: `apikey ${this.credential('apiKey')}` };
    const url = this.usesV3 ? `${V3_BASE}${path.v3}` : `${V2_BASE}${path.v2}`;
    const res = await axios.get(url, { headers, params, timeout: 10000 });
    return res.data;
  }

  async testConnection(): Promise<TestResult> {
    try {
      const data = (await this.apiGet({ v2: '/userInfo', v3: '/userInfo' }))?.data;
      const name = data?.business?.name || data?.user?.email || data?.fullname || data?.business_name || 'Casso';
      return { success: true, message: tr('Kết nối Casso thành công - tài khoản: {{name}}', { name }) };
    } catch (e: any) {
      const answer = e.response?.data;
      const reason = typeof answer?.message === 'string' && answer.message ? answer.message : typeof answer?.error === 'string' ? answer.error : '';
      return { success: false, message: tr('Lỗi kết nối Casso: {{v1}}', { v1: reason || e.message }) };
    }
  }

  async executeAction(action: string, params: Record<string, any>): Promise<any> {
    switch (action) {
      case 'getTransactions': {
        const data = (await this.apiGet({ v2: '/transactions', v3: '/transactions' }, {
          page: params.page || 1,
          pageSize: Math.min(Number(params.pageSize ?? params.limit) || 20, 100),
          fromDate: params.fromDate,
          toDate: params.toDate,
          // Casso lists the oldest first by default: page 1 of a busy week never reached today's transfers
          sort: params.sort || 'DESC',
        }))?.data;
        return { transactions: data?.records || [], total: data?.totalRecords ?? data?.totalCount ?? 0 };
      }

      case 'getBankAccounts': {
        // V3 lists the bank accounts with the user info
        const data = (await this.apiGet({ v2: '/bank-acc/list', v3: '/userInfo' }))?.data;
        return { accounts: data?.records || data?.bankAccs || [] };
      }

      case 'handleWebhook': {
        // Same as the webhook server: params.headers + params.rawBody (the original body string); if a key is set, a valid signature is required.
        const rawBody = Buffer.from(typeof params.rawBody === 'string' ? params.rawBody : JSON.stringify(params.body ?? {}), 'utf8');
        const body = parseWebhookBody(rawBody);
        const auth = this.verifyWebhook({ headers: params.headers || {}, rawBody, body });
        if (auth.ok === false) throw new Error(tr('Webhook Casso không hợp lệ: {{message}}', { message: auth.message }));
        return { valid: true, verified: auth.method !== 'none', transactions: this.parseWebhook(body).map(p => p.raw) };
      }

      default:
        throw new Error(tr('Casso không hỗ trợ action: {{action}}', { action }));
    }
  }
}

