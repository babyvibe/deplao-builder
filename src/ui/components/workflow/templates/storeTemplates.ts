/** Every template of the template store, in the order the store lists them (also the list the template tests check). */
import { WORKFLOW_TEMPLATES, type WorkflowTemplate } from './workflowTemplates';
import { INTEGRATION_TEMPLATES } from './integrationTemplates';
import { TELEGRAM_BOT_TEMPLATES } from './telegramBotTemplates';
import { WHATSAPP_TEMPLATES } from './whatsappTemplates';
import { INSTAGRAM_TEMPLATES } from './instagramTemplates';
import { FACEBOOK_PAGE_TEMPLATES } from './facebookPageTemplates';

export const STORE_TEMPLATES: readonly WorkflowTemplate[] = [
  ...WORKFLOW_TEMPLATES,
  ...INTEGRATION_TEMPLATES,
  ...TELEGRAM_BOT_TEMPLATES,
  ...WHATSAPP_TEMPLATES,
  ...INSTAGRAM_TEMPLATES,
  ...FACEBOOK_PAGE_TEMPLATES,
];
