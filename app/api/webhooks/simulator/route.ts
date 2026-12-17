import { handleWebhook } from '@/lib/webhook-route'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  return handleWebhook(request, 'simulator')
}
