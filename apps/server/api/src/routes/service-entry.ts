import type { FastifyInstance } from 'fastify';
import type { ServiceEntryResponseType } from '@xiaoshuyin/contracts';

/**
 * U01/U02 public projection. This version has no approved opening or general
 * entry-authorization scope. It cannot enable processing or replace a gate.
 * A future OPEN state requires its own authoritative contract and evidence.
 */
export function registerServiceEntryRoute(app: FastifyInstance): void {
  app.get('/api/v1/service-entry', async (_req, reply) => {
    const entry: ServiceEntryResponseType = {
      contentVersion: 'fe002-entry-v1',
      serviceScope: '围绕家庭当前的数字使用问题，提供信息整理、目标制定和行动支持。',
      aiDisclosure: '你正在与 AI 服务互动；AI 生成或实质改写的内容会显示相应标识。',
      availability: { status: 'UNAVAILABLE', reason: 'SERVICE_OPENING_NOT_VERIFIED' },
      necessaryAuthorization: { status: 'UNAVAILABLE', reason: 'ENTRY_AUTHORIZATION_SCOPE_NOT_APPROVED' },
    };
    return reply.header('Cache-Control', 'no-store').send(entry);
  });
}
